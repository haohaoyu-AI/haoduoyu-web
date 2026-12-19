import {bodyFor,fail,now} from './security.mjs';
import {storeFor,mutate} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {beijingDay,shift} from './lib/time.mjs';
import {validDate} from '../shared/drive-archive.mjs';
import {markdownSections} from '../shared/diary-voice.mjs';

const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const invalid=()=>fail(400,'INVALID_DIARY_CHANGE','请核对日期和内容，周总结最多 6000 字');
const stale=()=>fail(409,'VERSION_CONFLICT','内容已更新，请刷新后再改');
const monday=date=>validDate(date)&&new Date(date).getUTCDay()===1&&date<=beijingDay(Date.now());

// Like voice summaries, keep immutable revisions in the backed-up audit table.
// The primary key prefix bounds reads to this owner's weeks, even on a large site.
export async function weekly(db,request,grant) {
  const prefix='weekly:'+grant.userId+':';
  const query=new URL(request.url).searchParams;
  const read=request.method==='GET';
  if(read&&!query.size) {
    const items=await storeFor(db).all(`SELECT entity_id AS week,COUNT(*) AS version FROM audit
      WHERE id>=? AND id<? GROUP BY entity_id ORDER BY entity_id DESC`,prefix,prefix+'~');
    return reply({items});
  }
  // 日记列表一次取齐一段时间里各周的最新一版（from、to 是周一的范围，最多跨 366 天），不用每周问一次。
  if(read&&(query.has('from')||query.has('to'))) {
    const from=query.get('from'),to=query.get('to');
    if(query.size!==2||!validDate(from)||!validDate(to)||from>to||shift(from,366)<to)throw invalid();
    const rows=await storeFor(db).all(`SELECT detail_json FROM audit WHERE id IN
      (SELECT MAX(id) FROM audit WHERE id>=? AND id<? GROUP BY entity_id) ORDER BY id DESC`,prefix+from+':',prefix+to+':~');
    return reply({items:rows.map(row=>JSON.parse(row.detail_json))});
  }
  const body=read?Object.fromEntries(query):await bodyFor(request);
  const {week,markdown,version}=body;
  if(!monday(week)||(read?query.size!==1:query.size||Object.keys(body).sort().join()!=='markdown,version,week'||
      !Number.isSafeInteger(version)||version<0||!markdownSections(markdown)))throw invalid();
  const key=prefix+week+':';
  async function latest(store) {
    const row=await store.get('SELECT detail_json FROM audit WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1',key,key+'~');
    return row?JSON.parse(row.detail_json):{week,markdown:'',version:0};
  }
  if(read)return reply(await latest(storeFor(db)));
  const result=await mutate(db,async store=>{
    const current=await latest(store);
    if(current.markdown===markdown)return {replayed:true,data:current};
    if(current.version!==version)throw stale();
    const data={week,markdown,version:version+1};
    store.queue("INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,'diary.weekly',?,?,?)",
      key+String(data.version).padStart(12,'0'),'user:'+grant.userId,week,JSON.stringify(data),now());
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
