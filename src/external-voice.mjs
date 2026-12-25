// External assistants use the same owner, session and source visibility as the diary.
// Only an on-demand claim returns a transcript. Never persist a second copy of the source.
import {randomUUID} from 'node:crypto';
import {bodyFor,digest,fail,now} from './security.mjs';
import {storeFor,mutate} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {visibleDiary} from './muse-week.mjs';
import {beijingDay} from './lib/time.mjs';
import {validDate,inputRisks,sensitiveTypes} from '../shared/drive-archive.mjs';
import {cleanSections,voiceKey,voiceParts,markdownSections,summaryMarkdown} from '../shared/diary-voice.mjs';
import {saved,voiceMap} from './diary-voice.mjs';
import {touchCatalog} from './diary-catalog.mjs';

const bad=()=>fail(400,'INVALID_VOICE_SUMMARY','请核对日期、录音编号和总结格式，Markdown 最多 6000 字');
const stale=()=>fail(409,'VOICE_CHANGED','原文或任务状态已变化，请刷新核对');
const busy=()=>fail(409,'VOICE_CLAIMED','已有助理在整理，请稍后刷新');
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const scope=grant=>'diary-input:'+grant.userId;
const claimant=grant=>digest('voice:'+(grant.session?'session:'+grant.session:'assistant:'+grant.id));
const leaseKey=key=>'external-voice:'+key;
const ttl=30*60000;

function validate(value) {
  const sections=cleanSections(value);
  if(!sections||value.length!==sections.length)throw bad();
  for(const [i,{title,points}] of sections.entries()) {
    const part=value[i];
    if(!title||part.title!==title||Object.keys(part).sort().join(',')!=='points,title'||
      JSON.stringify(part.points)!==JSON.stringify(points))throw bad();
  }
  const text=sections.flatMap(part=>[part.title,...part.points]).join('\n');
  checkText(text);
  return sections;
}
function checkText(text) {
  if(inputRisks(text).length||sensitiveTypes(text).length||/<!--|\bhdys?_[a-f0-9]{64}/i.test(text))
    throw fail(400,'SENSITIVE_SUMMARY','总结可能含敏感信息，未保存，请核对');
}
function submission(body) {
  if(!Object.hasOwn(body,'markdown'))return validate(body.sections);
  const sections=markdownSections(body.markdown);
  if(!sections)throw bad();
  checkText(body.markdown);
  return sections;
}
const HASH=/^[a-f0-9]{64}$/;
export const summaryHash=sections=>sections?digest(JSON.stringify(sections)):null;
function summaryFields(sections) {
  const markdown=summaryMarkdown(sections);
  const hash=summaryHash(sections);
  const base=markdown===null?{sections}:{sections,markdown};
  return hash?{...base,summary_hash:hash}:base;
}

async function tasks(store,env,grant,date) {
  const parts=new Map();
  function add(text,source,row=null) {
    const key=voiceKey(text);
    if(!key)return;
    let part=parts.get(key);
    if(!part) {
      const id=digest(JSON.stringify([grant.userId,date,text.normalize('NFC').replace(/\s+/gu,'')]));
      part={key,id,text,source,rows:[],sections:null};
      parts.set(key,part);
    }
    if(row) {
      part.rows.push(row);
      part.sections??=cleanSections(voiceMap(row.organized)?.[key]);
    }
  }
  const diaries=await store.all('SELECT id,body,title,fingerprint,organized FROM matrix_drive_archive WHERE '+
    visibleDiary(env)+' AND date=? ORDER BY id LIMIT 101',date);
  const recordings=await store.all("SELECT transcript FROM matrix_recordings WHERE user_id=? AND business_day=? "+
    "AND mode='diary' AND status='done' AND deleted_at IS NULL ORDER BY started_at,id LIMIT 101",grant.userId,date);
  const archives=await store.all("SELECT transcript FROM matrix_drive_archive WHERE kind='recording' AND source='dedao' "+
    "AND category='01-语音速记' AND visibility='public' AND date=? ORDER BY id LIMIT 101",date);
  if([diaries,recordings,archives].some(rows=>rows.length>100))throw fail(413,'VOICE_SIZE','当天记录过多，请人工核对');
  for(const row of diaries)for(const {text} of voiceParts(row.body,row.title))add(text,'diary',row);
  // Only collapse identical spoken text. Fuzzy player matching must never suppress
  // a separate summary if two versions differ in numbers, punctuation or signs.
  for(const row of recordings)add(row.transcript,'recording');
  for(const row of archives)add(row.transcript,'archive');
  const found=await saved(store,[...parts.keys()]);
  const client=claimant(grant);
  const leases=parts.size?await store.all(
    'SELECT key,request_hash,created_at FROM idempotency WHERE actor=? AND key IN (SELECT value FROM json_each(?))',
    scope(grant),JSON.stringify([...parts.keys()].map(leaseKey))):[];
  for(const part of parts.values()) {
    part.sections??=found.get(part.key);
    const hold=leases.find(row=>row.key===leaseKey(part.key));
    part.until=hold?Date.parse(hold.created_at)+ttl:0;
    part.status=part.sections?'done':part.until<=Date.now()?'available':hold.request_hash===client?'mine':'busy';
  }
  return [...parts.values()];
}
function metadata({id,source,status,until,text,sections}) {
  return {id,source,status,length:Array.from(text).length,
    expires_at:['mine','busy'].includes(status)?new Date(until).toISOString():null,
    ...(sections?{summary_hash:summaryHash(sections)}:{})};
}
function parseOrganizedObject(raw) {
  if(typeof raw!=='string'||!raw)return null;
  try {
    const parsed=JSON.parse(raw);
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:null;
  } catch {return null;}
}
async function writeSummary(store,part,sections,grant,{overwrite=false}={}) {
  const id='diary-voice:'+part.key,stamp=now();
  if(overwrite&&part.sections) {
    const prevHash=summaryHash(part.sections);
    const snapshot=JSON.stringify({id:part.id,key:part.key,previous_hash:prevHash,sections:part.sections,
      replaced_at:stamp,by:grant.session?'browser':grant.id});
    store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)',
      scope(grant),'voice-history:'+part.key+':'+stamp+':'+randomUUID().slice(0,8),prevHash,snapshot,stamp);
  }
  const data=JSON.stringify({v:1,sections,model:'external',by:grant.session?'browser':grant.id});
  if(overwrite) {
    store.queue(`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,'diary-voice','diary-voice.summary',?,?,?)
      ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at`,id,id,data,stamp);
  } else {
    store.queue("INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,'diary-voice','diary-voice.summary',?,?,?)",
      id,id,data,stamp);
  }
  for(const row of part.rows) {
    const prevObj=parseOrganizedObject(row.organized);
    const voices={...voiceMap(row.organized),[part.key]:sections};
    const rev=overwrite?(Number.isSafeInteger(prevObj?.rev)&&prevObj.rev>=1?prevObj.rev:1)+1:prevObj?.rev;
    const nextOrg=JSON.stringify({v:1,voices,...(rev?{rev}:{})});
    store.queue("UPDATE matrix_drive_archive SET organized=? WHERE id=? AND fingerprint=? AND kind='diary' AND visibility='public'",
      nextOrg,row.id,row.fingerprint);
    store.expectChange();
  }
  if(part.rows.length)await touchCatalog(store,part.rows.map(row=>row.id));
}
export async function voiceSummaries(db,request,env,grant) {
  if(!grant?.userId||env.RECORDING_LIBRARY!=='1'||env.DRIVE_ARCHIVE_PRIVATE_READ!=='1'||
    !(env.DRIVE_ARCHIVE_SYNC_TOKEN?.length>=32))throw fail(403,'FORBIDDEN','未开放录音总结');
  const query=new URL(request.url).searchParams;
  const read=request.method==='GET',body=read?Object.fromEntries(query):await bodyFor(request);
  const {date,id,action}=body;
  if(!validDate(date)||date>beijingDay(Date.now()))throw bad();
  if(read) {
    if(query.size!==(id?2:1))throw bad();
    const entries=await tasks(storeFor(db),env,grant,date);
    if(!id)return reply({date,items:entries.map(metadata)});
    const part=entries.find(p=>p.id===id);
    if(!part)throw stale();
    return reply({...metadata(part),date,...summaryFields(part.sections??null),...(part.status==='mine'?{text:part.text}:{})});
  }
  const next=action==='next';
  if(next&&(query.size||Object.keys(body).sort().join(',')!=='action,date'))throw bad();
  const payload=Object.hasOwn(body,'markdown')?'markdown':'sections';
  const hasExpected=Object.hasOwn(body,'expected_hash');
  const submitKeys=hasExpected?['action','date','expected_hash','id',payload].sort().join(','):['action','date','id',payload].sort().join(',');
  if(!next&&(query.size||!['claim','release','submit'].includes(action)||
    Object.keys(body).sort().join(',')!==(action==='submit'?submitKeys:'action,date,id')||
    typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)||
    hasExpected&&(action!=='submit'||typeof body.expected_hash!=='string'||!HASH.test(body.expected_hash))))throw bad();
  if(hasExpected&&!grant.mcp&&!grant.session)throw fail(403,'FORBIDDEN','仅限主人登录或已授权的 MCP 连接覆盖录音总结');
  const sections=action==='submit'?submission(body):null;
  const result=await mutate(db,async store=>{
    const entries=await tasks(store,env,grant,date);
    const part=next?(entries.find(p=>p.status==='mine')||entries.find(p=>p.status==='available')):entries.find(p=>p.id===body.id);
    if(next&&!part)return {replayed:true,data:{date,status:entries.some(p=>p.status==='busy')?'busy':'empty'}};
    const id=part?.id;
    if(!part)throw stale();
    const key=leaseKey(part.key),actor=diaryActor(grant);
    if(part.sections) {
      if(action==='submit'&&JSON.stringify(part.sections)===JSON.stringify(sections))
        return {replayed:true,data:{id,date,status:'done',...summaryFields(sections)}};
      if(action==='submit'&&hasExpected) {
        if(body.expected_hash!==summaryHash(part.sections))
          throw fail(409,'VOICE_CHANGED','原总结已变化或 expected_hash 不匹配，请先用 get_voice_summary 回读最新 summary_hash 再覆盖');
        await writeSummary(store,part,sections,grant,{overwrite:true});
        return {actor,data:{id,date,status:'done',overwritten:true,...summaryFields(sections)}};
      }
      throw fail(409,'VOICE_EXISTS','这段已有总结，请刷新核对；如需覆盖请先回读并带上 expected_hash');
    }
    if(hasExpected)throw fail(409,'VOICE_CHANGED','这段还没有录音总结，请先领取后提交（不要传 expected_hash）');
    if(part.status==='busy')throw busy();
    if(next||action==='claim') {
      if(part.status==='mine')return {replayed:true,data:{...metadata(part),date,text:part.text}};
      const stamp=now();
      store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,'{}',200,?)
        ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,created_at=excluded.created_at`,
        scope(grant),key,claimant(grant),stamp);
      return {actor,data:{id,date,status:'mine',text:part.text,expires_at:new Date(Date.parse(stamp)+ttl).toISOString()}};
    }
    if(part.status!=='mine')throw stale();
    store.queue('DELETE FROM idempotency WHERE actor=? AND key=? AND request_hash=?',scope(grant),key,claimant(grant));
    store.expectChange();
    if(action==='release')return {actor,data:{id,date,status:'available'}};
    await writeSummary(store,part,sections,grant);
    return {actor,data:{id,date,status:'done',...summaryFields(sections)}};
  });
  return reply(result.data);
}
