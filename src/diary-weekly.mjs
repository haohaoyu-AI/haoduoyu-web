import {bodyFor,fail,now} from './security.mjs';
import {storeFor,mutate} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {beijingDay,shift} from './lib/time.mjs';
import {validDate} from '../shared/drive-archive.mjs';
import {markdownSections} from '../shared/diary-voice.mjs';
import {createTimepostState,mergeTimepostStates,normalizeNotificationPrefs} from '../shared/diary-timepost.mjs';

const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const stale=()=>fail(409,'VERSION_CONFLICT','内容已更新，请刷新后再改');
const monday=date=>validDate(date)&&new Date(date).getUTCDay()===1&&date<=beijingDay(Date.now());

const validMonth=value=>typeof value==='string'&&/^(?!0000)\d{4}-(0[1-9]|1[012])$/.test(value);
const monthNumber=value=>Number(value.slice(0,4))*12+Number(value.slice(5));
const monthRange=(from,to)=>validMonth(from)&&validMonth(to)&&from<=to&&monthNumber(to)-monthNumber(from)<12;
const weekRange=(from,to)=>validDate(from)&&validDate(to)&&from<=to&&shift(from,366)>=to;
const thisMonth=value=>validMonth(value)&&value<=beijingDay(Date.now()).slice(0,7);
const weekSpec={kind:'weekly',field:'week',label:'周总结',valid:monday,range:weekRange};
const monthSpec={kind:'monthly',field:'month',label:'月小结',valid:thisMonth,range:monthRange,history:true};
// 年份与日历可选范围一致。年稿只按单年读取，不提供跨年正文查询。
const yearSpec={kind:'yearly',field:'year',label:'年度总结',history:true,
  valid:value=>typeof value==='string'&&/^[1-9]\d{3}$/.test(value)&&value<=beijingDay(Date.now()).slice(0,4)};
export const weekly=(db,request,grant)=>summary(db,request,grant,weekSpec);
export const monthly=(db,request,grant)=>summary(db,request,grant,monthSpec);
export const yearly=(db,request,grant)=>summary(db,request,grant,yearSpec);

// Keep immutable revisions in the backed-up audit table. The period kind and owner
// bound every read. A calendar range fetches just the newest revision per period.
async function summary(db,request,grant,{kind,field,label,valid,range,history}) {
  const prefix=kind+':'+grant.userId+':';
  const invalid=()=>fail(400,'INVALID_DIARY_CHANGE','请核对日期和内容，'+label+'最多 6000 字');
  const query=new URL(request.url).searchParams;
  const read=request.method==='GET';
  const unpack=row=>{
    const {[field]:period,markdown,version}=JSON.parse(row.detail_json);
    return {[field]:period,markdown,version};
  };
  if(read&&!query.size) {
    const rows=await storeFor(db).all(`SELECT entity_id,COUNT(*) AS version FROM audit
      WHERE id>=? AND id<? GROUP BY entity_id ORDER BY entity_id DESC`,prefix,prefix+'~');
    return reply({items:rows.map(row=>({[field]:row.entity_id,version:row.version}))});
  }
  if(read&&(query.has('from')||query.has('to'))) {
    const from=query.get('from'),to=query.get('to');
    if(query.size!==2||!range?.(from,to))throw invalid();
    const rows=await storeFor(db).all(`SELECT detail_json FROM audit WHERE id IN
      (SELECT MAX(id) FROM audit WHERE id>=? AND id<? GROUP BY entity_id) ORDER BY id DESC`,prefix+from+':',prefix+to+':~');
    return reply({items:rows.map(unpack)});
  }
  const body=read?Object.fromEntries(query):await bodyFor(request);
  const {[field]:period,markdown,version}=body;
  if(!valid(period))throw invalid();
  const key=prefix+period+':';
  const revision=id=>key+String(id).padStart(12,'0');
  if(read&&history&&version!==undefined) {
    if(query.size!==2||!/^[1-9]\d{0,11}$/.test(version))throw invalid();
    const row=await storeFor(db).get('SELECT detail_json FROM audit WHERE id=?',revision(version));
    if(!row)throw fail(404,'NOT_FOUND','找不到这版'+label);
    return reply(unpack(row));
  }
  if(read?query.size!==1:query.size||Object.keys(body).length!==3||
      !Number.isSafeInteger(version)||version<0||!markdownSections(markdown))throw invalid();
  async function latest(store) {
    const row=await store.get('SELECT detail_json FROM audit WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1',key,key+'~');
    return row?unpack(row):{[field]:period,markdown:'',version:0};
  }
  if(read)return reply(await latest(storeFor(db)));
  const result=await mutate(db,async store=>{
    const current=await latest(store);
    if(current.markdown===markdown)return {replayed:true,data:current};
    if(current.version!==version)throw stale();
    const data={[field]:period,markdown,version:version+1};
    const detail=history?{...data,by:grant.mcp?grant.id:'owner'}:data;
    store.queue('INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)',
      revision(data.version),'user:'+grant.userId,'diary.'+kind,period,JSON.stringify(detail),now());
    return {actor:diaryActor(grant),data};
  });
  return reply(result.data);
}

export async function recordingDate(db,request,grant) {
  const body=await bodyFor(request);
  const {id,date,version}=body;
  if(Object.keys(body).sort().join()!=='date,id,version'||typeof id!=='string'||!Number.isSafeInteger(version)||
      !validDate(date)||date>beijingDay(Date.now()))throw fail(400,'INVALID_RECORDING_DATE','请核对录音编号、版本和归属日期');
  const result=await mutate(db,async store=>{
    const row=await store.get(`SELECT version,business_day,started_at FROM matrix_recordings
      WHERE id=? AND user_id=? AND mode='diary' AND deleted_at IS NULL`,id,grant.userId);
    if(!row||!row.started_at)throw fail(404,'NOT_FOUND','找不到日记录音');
    const recorded=beijingDay(row.started_at);
    // 和录音时、录音库里改日期的规则一样：只能是开录那天或前一天。美国服务器归档也只认这两天，
    // 放开成任意日期，那条录音的文字和原声就都进不了 Drive。
    if(date!==recorded&&date!==shift(recorded,-1))throw fail(400,'INVALID_RECORDING_DATE','只能记在开录那天，或前一天');
    if(row.business_day===date)return {replayed:true,data:{id,date,recorded,version:row.version}};
    if(row.version!==version)throw stale();
    store.queue(`UPDATE matrix_recordings SET business_day=?,day_basis=?,version=version+1,updated_at=?
      WHERE id=? AND user_id=? AND version=? AND deleted_at IS NULL`,
      date,date===recorded?'recording':'manual',Date.now(),id,grant.userId,version);
    store.expectChange();
    store.audit('user:'+grant.userId,'diary.recording-date',id,{from:row.business_day,date,recorded});
    return {actor:diaryActor(grant),data:{id,date,recorded,version:version+1}};
  });
  return reply(result.data);
}

// 时间来信跨端状态同步（已读/已提醒去重与提醒开关）：复用已有 audit 表，零迁移、按账号隔离、幂等合并防旧状态覆盖。
export async function timepostState(db,request,grant) {
  const prefix='timepost:'+grant.userId+':';
  const load=async store=>{
    const row=await store.get('SELECT detail_json FROM audit WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1',prefix,prefix+'~');
    if(!row)return {state:createTimepostState(),prefs:normalizeNotificationPrefs(),prefsUpdatedAt:0,version:0};
    const parsed=JSON.parse(row.detail_json);
    return {
      state:createTimepostState(parsed.state),
      prefs:normalizeNotificationPrefs(parsed.prefs),
      prefsUpdatedAt:Number(parsed.prefsUpdatedAt)||0,
      version:Number(parsed.version)||0,
    };
  };
  if(request.method==='GET')return reply(await load(storeFor(db)));
  const body=await bodyFor(request);
  if(!body||typeof body!=='object')throw fail(400,'INVALID_TIMEPOST_STATE','请核对时间来信同步数据');
  const incomingState=createTimepostState(body.state);
  const incomingPrefs=body.prefs?normalizeNotificationPrefs(body.prefs):null;
  const incomingPrefsAt=Number(body.prefsUpdatedAt)||0;
  const result=await mutate(db,async store=>{
    const current=await load(store);
    const newlyNotified=Object.entries(incomingState.notified)
      .filter(([k,v])=>!(current.state.notified[k]?.version>=v.version)).map(([k])=>k);
    const mergedState=mergeTimepostStates(current.state,incomingState);
    const useIncomingPrefs=Boolean(incomingPrefs&&(incomingPrefsAt>=current.prefsUpdatedAt||current.version===0));
    const mergedPrefs=useIncomingPrefs?incomingPrefs:current.prefs;
    const mergedPrefsAt=useIncomingPrefs?Math.max(incomingPrefsAt,current.prefsUpdatedAt):current.prefsUpdatedAt;
    const unchanged=JSON.stringify(mergedState)===JSON.stringify(current.state)&&
      JSON.stringify(mergedPrefs)===JSON.stringify(current.prefs)&&mergedPrefsAt===current.prefsUpdatedAt;
    if(unchanged)return {replayed:true,data:{...current,newlyNotified:[]}};
    const next={state:mergedState,prefs:mergedPrefs,prefsUpdatedAt:mergedPrefsAt,version:current.version+1};
    const id=prefix+String(next.version).padStart(12,'0');
    store.queue('INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)',
      id,'user:'+grant.userId,'diary.timepost-state',String(grant.userId),JSON.stringify(next),now());
    return {actor:diaryActor(grant),data:{...next,newlyNotified}};
  });
  return reply(result.data);
}
