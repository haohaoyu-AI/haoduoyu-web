// Independent, append-only diary records. Never source them from, or copy them into, diary originals.
import {bodyFor,digest,fail,now} from './security.mjs';
import {storeFor,mutate} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {beijingDay} from './lib/time.mjs';
import {validDate} from '../shared/drive-archive.mjs';

// 与打字日记复用按账号备份的持久存储，键与日记原文、补记投递队列完全分开。
// 正文只保留一份，另一个键在同一事务内登记保存编号，防止跨日期重用。
const records='heart-entry:',saves='heart-save:',authors='heart-author:';
const insert='INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)';
const range=(actor,date)=>[actor,records+date+':',records+date+';'];
const hashOf=({date,id,title,text})=>digest(JSON.stringify([date,id,title,text]));
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const HEART_DIALOGUE_DAILY_LIMIT=100;
const invalid=(message)=>fail(400,'VALIDATION_ERROR',message);
const reply=(data,status=200)=>Response.json({data},{status,headers:{'Cache-Control':'private, no-store'}});
const day=(date)=>{
  if(!validDate(date)||date>beijingDay(Date.now()))throw invalid('请填写不晚于今天的北京时间日期（YYYY-MM-DD）');
  return date;
};
export function heartDialogueInput(date,title,text,id) {
  if(typeof id!=='string'||!uuid.test(id))throw invalid('save_id 必须是小写 UUID');
  if(typeof title!=='string'||!title.isWellFormed()||title.length>80||/[\x00-\x1F\x7F]/.test(title))throw invalid('标题最多 80 字，不换行');
  if(typeof text!=='string'||!text.isWellFormed()||text.length>8000||!text.trim()||/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text))
    throw invalid('请输入不超过 8000 字的正文');
  return {id,date:day(date),title:title.trim(),text:text.trim()};
}
// 作者只是可见署名；账户和连接归属由服务端核验，与这个文本无关。
export function heartAuthor(value) {
  if(typeof value!=='string'||!value.isWellFormed()||value.length>40||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
    throw invalid('作者最多 40 字，不能换行或含控制符');
  return value.trim();
}
const suffix=({date,id})=>date+':'+id;
const display=(entry,attribution)=>attribution?{...entry,author:JSON.parse(attribution).author}:entry;
const privateAuthor=(store,actor,entry,author,source,connection=null)=>{
  store.queue(insert,actor,authors+suffix(entry),hashOf(entry),JSON.stringify({author,source,connection}),now());
};
const lookupAuthor=(store,actor,entry)=>store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor,authors+suffix(entry));
function defaultAuthor(grant) {
  if(!grant.mcp)return '';
  try {return heartAuthor(grant.name);} catch {return '';}
}
export async function addHeartAuthor(db,request,grant) {
  if(!grant.session)throw fail(403,'FORBIDDEN','只有主人网页可以补署名');
  if(new URL(request.url).searchParams.size)throw invalid('请在正文内填写条目信息');
  const input=await bodyFor(request);
  if(Object.keys(input).some(field=>!['date','id','author'].includes(field)))throw invalid('补署名不能改原记录');
  const date=day(input.date),id=input.id,author=heartAuthor(input.author);
  if(typeof id!=='string'||!uuid.test(id)||!author)throw invalid('需要有效的条目编号及作者');
  const actor='diary-input:'+grant.userId;
  const result=await mutate(db,async store=>{
    const saved=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor,records+suffix({date,id}));
    if(!saved)throw fail(404,'NOT_FOUND','这一天没有该条心灵交流');
    const entry=JSON.parse(saved.response_json);
    const existing=await lookupAuthor(store,actor,entry);
    if(existing) {
      const row=display(entry,existing.response_json);
      if(row.author!==author)throw fail(409,'AUTHOR_EXISTS','已经有署名，未改动原记录');
      return {entry:row,replayed:true};
    }
    privateAuthor(store,actor,entry,author,'backfill');
    return {entry:{...entry,author},actor:diaryActor(grant)};
  });
  return reply(result.entry);
}
export async function heartDialogue(db,request,grant) {
  const actor='diary-input:'+grant.userId,params=new URL(request.url).searchParams;
  if(request.method==='GET') {
    const store=storeFor(db);
    if(params.size===1&&params.get('index')==='1') {
      if(!grant.session)throw fail(403,'FORBIDDEN','请在日记页面查看日期索引');
      // 只读取复合主键，不在日历中读取交流正文。
      const rows=await store.all(`SELECT DISTINCT substr(key,?,10) AS date FROM idempotency
        WHERE actor=? AND key>=? AND key<? ORDER BY date DESC`,records.length+1,actor,records,records+'~');
      return reply({dates:rows.map(row=>row.date)});
    }
    if(params.size!==1)throw invalid('请填写一个日期');
    const date=day(params.get('date'));
    const rows=await store.all(`SELECT r.response_json,a.response_json AS attribution FROM idempotency r
      LEFT JOIN idempotency a ON a.actor=r.actor AND a.key=?||substr(r.key,?)
      WHERE r.actor=? AND r.key>=? AND r.key<? ORDER BY r.created_at,r.key`,authors,records.length+1,...range(actor,date));
    return reply({date,items:rows.map(row=>display(JSON.parse(row.response_json),row.attribution))});
  }
  if(params.size)throw invalid('请在正文内填写日期');
  const input=await bodyFor(request);
  if(Object.keys(input).some(field=>!['date','title','text','save_id','author'].includes(field)))throw invalid('存在不支持的字段');
  const draft=heartDialogueInput(input.date,input.title===undefined?'':input.title,input.text,input.save_id);
  const explicit=input.author===undefined?'':heartAuthor(input.author),author=explicit||defaultAuthor(grant);
  const hash=hashOf(draft),key=records+draft.date+':'+draft.id,alias=saves+draft.id;
  const result=await mutate(db,async store=>{
    const used=await store.get('SELECT request_hash FROM idempotency WHERE actor=? AND key=?',actor,alias);
    if(used) {
      if(used.request_hash!==hash)throw fail(409,'SAVE_ID_CONFLICT','这次保存编号已经用过，原记录没有被修改');
      const saved=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor,key);
      if(!saved)throw fail(503,'SAVE_UNCONFIRMED','未能核对这条记录，请保留原文');
      const entry=JSON.parse(saved.response_json),existing=await lookupAuthor(store,actor,entry);
      const row=display(entry,existing?.response_json);
      if(explicit&&row.author!==explicit)throw fail(409,'SAVE_ID_CONFLICT','这次保存编号已经用过，署名未改动');
      return {entry:row,replayed:true};
    }
    const count=await store.get('SELECT count(*) AS n FROM idempotency WHERE actor=? AND key>=? AND key<?',
      ...range(actor,draft.date));
    if(count.n>=HEART_DIALOGUE_DAILY_LIMIT)throw fail(409,'DAY_LIMIT','这一天的心灵交流已满');
    const entry={...draft,created_at:now()};
    store.queue(insert,actor,key,hash,JSON.stringify(entry),entry.created_at);
    store.queue(insert,actor,alias,hash,'{}',entry.created_at);
    if(author)privateAuthor(store,actor,entry,author,grant.mcp?'mcp':'web',grant.mcp?grant.id:null);
    return {entry:author?{...entry,author}:entry,actor:diaryActor(grant)};
  });
  return reply(result.entry,result.replayed?200:201);
}

// 在恢复程序向空库写入前，确保编号和条目成对存在。它们都是持久数据，不能单独清理。
export function validateHeartBackup({users,idempotency}) {
  const owners=new Set(users.map(row=>'diary-input:'+row.id));
  const entries=new Map(),byDate=new Map(),receipts=new Map(),attributions=new Map(),counts=new Map();
  try {
    for(const row of idempotency) {
      const {actor,key,request_hash:hash,response_json:json,created_at:time}=row;
      if(typeof actor!=='string'||!actor.startsWith('diary-input:')||typeof key!=='string'||(!key.startsWith(records)&&!key.startsWith(saves)&&!key.startsWith(authors)))continue;
      if(!owners.has(actor)||row.status!==200||typeof time!=='string'||new Date(time).toISOString()!==time)throw Error();
      if(key.startsWith(saves)) {
        const id=key.slice(saves.length),ref=actor+':'+id;
        if(!uuid.test(id)||json!=='{}'||receipts.has(ref))throw Error();
        receipts.set(ref,row);
        continue;
      }
      if(key.startsWith(authors)) {
        const tail=key.slice(authors.length),ref=actor+':'+tail;
        const data=JSON.parse(json),source=data?.source;
        if(Object.keys(data).sort().join(',')!=='author,connection,source'||!data.author||
          heartAuthor(data.author)!==data.author||
          (source==='mcp'? !uuid.test(data.connection??''): !['web','backfill'].includes(source)||data.connection!==null)||
          attributions.has(ref))throw Error();
        attributions.set(ref,row);
        continue;
      }
      const entry=JSON.parse(json);
      const checked=heartDialogueInput(entry.date,entry.title,entry.text,entry.id);
      const ref=actor+':'+entry.id,dayKey=actor+':'+entry.date,n=(counts.get(dayKey)??0)+1;
      if(key!==records+entry.date+':'+entry.id||entries.has(ref)||n>HEART_DIALOGUE_DAILY_LIMIT||
        checked.title!==entry.title||checked.text!==entry.text||entry.created_at!==time||
        Object.keys(entry).length!==5||hash!==hashOf(checked))throw Error();
      entries.set(ref,row);byDate.set(actor+':'+suffix(entry),row);
      counts.set(dayKey,n);
    }
    for(const [ref,row] of attributions) {
      const original=byDate.get(ref);
      if(!original||original.request_hash!==row.request_hash||original.created_at>row.created_at)throw Error();
    }
    if(entries.size!==receipts.size)throw Error();
    for(const [ref,row] of entries) {
      const receipt=receipts.get(ref);
      if(!receipt||receipt.request_hash!==row.request_hash||receipt.created_at!==row.created_at)throw Error();
    }
  } catch {throw fail(400,'INVALID_BACKUP','心灵交流备份内容或保存编号不完整');}
}
