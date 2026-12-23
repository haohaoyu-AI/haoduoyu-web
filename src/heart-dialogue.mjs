// Independent diary records with immutable identity. Never source them from, or copy them into, diary originals.
import {bodyFor,digest,fail,now} from './security.mjs';
import {storeFor,mutate} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {beijingDay} from './lib/time.mjs';
import {validDate} from '../shared/drive-archive.mjs';

// 与打字日记复用按账号备份的持久存储，键与日记原文、补记投递队列完全分开。
// 正文只保留一份，另一个键在同一事务内登记保存编号，防止跨日期重用。
const records='heart-entry:',saves='heart-save:';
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
const withHash=entry=>({...entry,content_hash:hashOf(entry)});

// 只折叠文末连续重复的同名 Markdown 署名。保留最先一份的格式和正文内的引用。
function singleSignature(text) {
  const signature=/[（(][ \t]*via[ \t]+\*\*([^*\r\n]+)\*\*[ \t]*[）)]$/iu;
  let last=signature.exec(text);
  while(last) {
    const prior=text.slice(0,last.index).trimEnd();
    const previous=signature.exec(prior);
    if(!previous||previous[1].trim()!==last[1].trim())break;
    text=prior;
    last=previous;
  }
  return text;
}

async function updateHeartDialogue(db,grant,actor,input) {
  if(!grant.mcp)throw fail(403,'FORBIDDEN','仅限主人已授权的 MCP 连接');
  const {date,id,expected_hash:expected}=input;
  if(Object.keys(input).some(field=>!['date','id','expected_hash','text'].includes(field)))
    throw invalid('只能更新正文，请提供 date、id、expected_hash 和 text');
  if(typeof id!=='string'||!uuid.test(id))throw invalid('请填写原记录的 id');
  if(typeof expected!=='string'||!/^[0-9a-f]{64}$/.test(expected))throw invalid('请先回读并提供 expected_hash');
  const text=singleSignature(heartDialogueInput(date,'',input.text,id).text);
  const key=records+date+':'+id,alias=saves+id;
  const result=await mutate(db,async store=>{
    const row=await store.get(`SELECT e.response_json,e.request_hash,e.created_at,s.request_hash AS receipt,
      s.created_at AS saved_at FROM idempotency e LEFT JOIN idempotency s ON s.actor=e.actor AND s.key=?
      WHERE e.actor=? AND e.key=?`,alias,actor,key);
    if(!row)throw fail(404,'HEART_NOT_FOUND','当天没有这条心灵交流，请核对日期和原编号');
    const current=JSON.parse(row.response_json),hash=hashOf(current);
    if(current.date!==date||current.id!==id||current.created_at!==row.created_at||row.saved_at!==row.created_at||
      row.request_hash!==hash||row.receipt!==hash)
      throw fail(503,'HEART_INCONSISTENT','记录与保存编号不一致，已停止修改');
    // 响应丢失时，原请求可以直接重放。任何不同内容都必须通过版本核对。
    if(current.text===text)return {entry:current,replayed:true};
    if(expected!==hash)throw fail(409,'HEART_CHANGED','心灵交流已变化，请重新读取核对，不要自动覆盖');
    const entry={...current,text},next=hashOf(entry);
    store.queue('UPDATE idempotency SET response_json=?,request_hash=? WHERE actor=? AND key=? AND request_hash=?',
      JSON.stringify(entry),next,actor,key,hash);
    store.expectChange();
    store.queue('UPDATE idempotency SET request_hash=? WHERE actor=? AND key=? AND request_hash=?',next,actor,alias,hash);
    store.expectChange();
    return {entry,actor:diaryActor(grant)};
  });
  return reply(withHash(result.entry));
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
    const rows=await store.all(`SELECT response_json FROM idempotency WHERE actor=? AND key>=? AND key<?
      ORDER BY created_at,key`,...range(actor,date));
    return reply({date,items:rows.map(row=>{
      const entry=JSON.parse(row.response_json);
      return grant.mcp?withHash(entry):entry;
    })});
  }
  if(params.size)throw invalid('请在正文内填写日期');
  const input=await bodyFor(request);
  if(request.method==='PATCH')return updateHeartDialogue(db,grant,actor,input);
  if(Object.keys(input).some(field=>!['date','title','text','save_id'].includes(field)))throw invalid('存在不支持的字段');
  const draft=heartDialogueInput(input.date,input.title===undefined?'':input.title,input.text,input.save_id);
  const hash=hashOf(draft),key=records+draft.date+':'+draft.id,alias=saves+draft.id;
  const result=await mutate(db,async store=>{
    const used=await store.get('SELECT request_hash FROM idempotency WHERE actor=? AND key=?',actor,alias);
    if(used) {
      if(used.request_hash!==hash)throw fail(409,'SAVE_ID_CONFLICT','这次保存编号已经用过，原记录没有被修改');
      const saved=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor,key);
      if(!saved)throw fail(503,'SAVE_UNCONFIRMED','未能核对这条记录，请保留原文');
      return {entry:JSON.parse(saved.response_json),replayed:true};
    }
    const count=await store.get('SELECT count(*) AS n FROM idempotency WHERE actor=? AND key>=? AND key<?',
      ...range(actor,draft.date));
    if(count.n>=HEART_DIALOGUE_DAILY_LIMIT)throw fail(409,'DAY_LIMIT','这一天的心灵交流已满');
    const entry={...draft,created_at:now()};
    const insert='INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)';
    store.queue(insert,actor,key,hash,JSON.stringify(entry),entry.created_at);
    store.queue(insert,actor,alias,hash,'{}',entry.created_at);
    return {entry,actor:diaryActor(grant)};
  });
  return reply(grant.mcp?withHash(result.entry):result.entry,result.replayed?200:201);
}

// 在恢复程序向空库写入前，确保编号和条目成对存在。它们都是持久数据，不能单独清理。
export function validateHeartBackup({users,idempotency}) {
  const owners=new Set(users.map(row=>'diary-input:'+row.id));
  const entries=new Map(),receipts=new Map(),counts=new Map();
  try {
    for(const row of idempotency) {
      const {actor,key,request_hash:hash,response_json:json,created_at:time}=row;
      if(typeof actor!=='string'||!actor.startsWith('diary-input:')||typeof key!=='string'||(!key.startsWith(records)&&!key.startsWith(saves)))continue;
      if(!owners.has(actor)||row.status!==200||typeof time!=='string'||new Date(time).toISOString()!==time)throw Error();
      if(key.startsWith(saves)) {
        const id=key.slice(saves.length),ref=actor+':'+id;
        if(!uuid.test(id)||json!=='{}'||receipts.has(ref))throw Error();
        receipts.set(ref,row);
        continue;
      }
      const entry=JSON.parse(json);
      const checked=heartDialogueInput(entry.date,entry.title,entry.text,entry.id);
      const ref=actor+':'+entry.id,dayKey=actor+':'+entry.date,n=(counts.get(dayKey)??0)+1;
      if(key!==records+entry.date+':'+entry.id||entries.has(ref)||n>HEART_DIALOGUE_DAILY_LIMIT||
        checked.title!==entry.title||checked.text!==entry.text||entry.created_at!==time||
        Object.keys(entry).length!==5||hash!==hashOf(checked))throw Error();
      entries.set(ref,row);
      counts.set(dayKey,n);
    }
    if(entries.size!==receipts.size)throw Error();
    for(const [ref,row] of entries) {
      const receipt=receipts.get(ref);
      if(!receipt||receipt.request_hash!==row.request_hash||receipt.created_at!==row.created_at)throw Error();
    }
  } catch {throw fail(400,'INVALID_BACKUP','心灵交流备份内容或保存编号不完整');}
}
