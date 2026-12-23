// 与站内日记采用相同的、随备份保存的回执机制。独立用户前缀，复用 (actor,key) 主键。
// 每条新工作记录一个回执，每个候选独立编号。原文保留在碎碎念里。
import {randomUUID} from 'node:crypto';
import {digest,fail,now} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {readCommitments,validTarget} from './followup-reading.mjs';

export const scope=owner=>'followup:'+owner;
export const sourceKey=id=>'note:'+id;
export async function receipt(store,owner,key) {
  const row=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',scope(owner),key);
  return row?JSON.parse(row.response_json):null;
}
export function save(store,owner,key,data) {
  const json=JSON.stringify(data);
  store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)
    ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json`,
    scope(owner),key,digest(json),json,now());
}
export const prefs=async(store,owner)=>await receipt(store,owner,'prefs')||{enabled:false,version:0};
export const asActor=session=>({id:session.userId,kind:'session',tokenHash:session.hash,actor:'user:'+session.userId});
export const stale=()=>{throw fail(409,'FOLLOWUP_STALE','原话或跟进状态已变，请核对最新结果。');};
export const sourceRow=(store,owner,id)=>store.get(
  'SELECT id,text,date,version,deleted_at FROM matrix_note_entries WHERE user_id=? AND id=?',owner,id);
export const current=(entry,note)=>Boolean(note&&!note.deleted_at&&note.version===entry.version&&entry.hash===digest(note.text));
export const isWork=(note,labels)=>labels.includes('工作')||note.category==='work'&&!labels.includes('生活');

// 在原文同一事务中登记。没开功能、旧记录、非本人会话都不会启动分析。
export async function stageFollowup(store,owner,note,prior,labels,session,originalDay) {
  const key=sourceKey(note.id);
  const old=prior?await receipt(store,owner,key):null;
  if(prior&&!old)return;
  if(note.deleted_at||!isWork(note,labels)||!session||session.userId!==owner) {
    if(old)store.queue('DELETE FROM idempotency WHERE actor=? AND key=?',scope(owner),key);
    return;
  }
  const setting=await prefs(store,owner);
  if(!setting.enabled)return;
  if(old&&old.hash===digest(note.text)&&old.phase==='ready') {
    save(store,owner,key,{...old,version:note.version});
    return;
  }
  const date=old?old.date:originalDay===null?note.date:validTarget(note.date,originalDay)?originalDay:null;
  const entry={source:note.id,version:note.version,hash:digest(note.text),generation:setting.version,
    date,started:now(),phase:'reading',items:old?.items.filter(i=>i.state!=='pending'&&note.text.includes(i.quote))||[]};
  save(store,owner,key,entry);
  return entry;
}
export async function finishReading(db,env,session,entry) {
  const actor=asActor(session),owner=actor.id,key=sourceKey(entry.source);
  const first=storeFor(db),note=await sourceRow(first,owner,entry.source);
  if(!current(entry,note)||(await prefs(first,owner)).version!==entry.generation)return;
  const result=await readCommitments(db,env,owner,note.text,entry.date);
  const items=result.items.map(item=>entry.items.find(i=>i.quote===item.quote)||{...item,id:randomUUID(),state:'pending'});
  await mutate(db,async store=>{
    const live=await receipt(store,owner,key),setting=await prefs(store,owner);
    if(!setting.enabled||setting.version!==entry.generation||live?.started!==entry.started||
       live?.phase!=='reading'||!current(entry,await sourceRow(store,owner,entry.source)))return {replayed:true};
    save(store,owner,key,{...entry,phase:'ready',mode:result.mode,items});
    return {actor};
  });
}

// 待办改期会换编号。只为已关联编号保存去向，不按文字猜测关联。
export async function transferFollowups(store,owner,moves) {
  if(!moves.length)return;
  const mapping=new Map(moves.map(({from,to})=>[from,to]));
  const rows=await store.all(`SELECT key,response_json FROM idempotency r
    WHERE actor=? AND key>='note:' AND key<'note;' AND EXISTS
    (SELECT 1 FROM json_each(r.response_json,'$.items') i
     WHERE json_extract(i.value,'$.todo') IN (SELECT value FROM json_each(?)))`,scope(owner),JSON.stringify([...mapping.keys()]));
  for(const row of rows) {
    const entry=JSON.parse(row.response_json);
    for(const item of entry.items)if(mapping.has(item.todo)) {
      item.todo=mapping.get(item.todo);
      delete item.ack;
    }
    save(store,owner,row.key,entry);
  }
}
