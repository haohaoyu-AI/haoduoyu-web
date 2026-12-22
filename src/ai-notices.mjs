// 「Claude 额度已用完，已改用 OpenAI」：同一件事只告诉主人一次，直到那一家恢复。只占一行，读写失败都不影响正事。
import {randomUUID} from 'node:crypto';
import {storeFor} from './storage.mjs';
import {PROVIDER_NAMES} from './ai-provider-settings.mjs';

const rowId='ai-providers:notices',KEEP=20,REPEAT_MS=6*3600000,FORGET_MS=31*86400000;
export const REASON_WORDS={quota:'额度已用完',invalid:'钥匙无效',denied:'钥匙没有权限',busy:'暂时用不了',lost:'暂时用不了',cap:'到了每月上限',
  model:'选的模型用不了',refused:'没有回答这次内容',rejected:'没接受这次请求',failed:'这次的回答没法用'};
async function read(db) {
  const row=await storeFor(db).get('SELECT detail_json FROM audit WHERE id=?',rowId);
  try{const items=JSON.parse(row.detail_json).items;return Array.isArray(items)?items:[];}catch{return [];}
}
const write=(db,items)=>db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json`).bind(rowId,'ai-settings','ai-providers.notices',rowId,
  JSON.stringify({items:items.slice(0,KEEP)}),new Date().toISOString()).run();
const view=({id,text,from,to,reason,feature,at,seen})=>({id,text,from,to,reason,feature:feature||null,at,seen:Boolean(seen)});

export const switchText=(from,to,reason)=>`${PROVIDER_NAMES[from]} ${REASON_WORDS[reason]||REASON_WORDS.busy}，已改用 ${PROVIDER_NAMES[to]}`;
/** 换了一家：记下来。这件事是头一次说才返回 true。限流、没连上这类说好就好的，六小时内只说一次。 */
export async function noteSwitch(db,{from,to,reason,feature,until},now=Date.now()) {
  try {
    const passing=['busy','lost','model'].includes(reason),kind=['busy','lost'].includes(reason)?'failing':reason;
    const key=from+':'+kind+(reason==='cap'?':'+until:''),items=await read(db);
    if(items.some(item=>item.key===key&&(!item.closed||passing)&&now-Date.parse(item.at)<(passing?REPEAT_MS:FORGET_MS)))return false;
    await write(db,[{id:randomUUID(),key,text:switchText(from,to,reason),from,to,reason,feature,at:new Date(now).toISOString()},...items]);
    return true;
  }catch{return false;}
}
/** 这一家又能用了：下次再出事可以再说一次。 */
export async function closeNotices(db,from) {
  try {
    const items=await read(db);
    if(items.some(item=>item.from===from&&!item.closed&&item.reason!=='cap'))
      await write(db,items.map(item=>item.from===from&&item.reason!=='cap'?{...item,closed:true}:item));
  }catch { /* 少提醒一次不影响使用。 */ }
}
export const listNotices=async(db,unseenOnly=false)=>(await read(db)).filter(item=>!unseenOnly||!item.seen).map(view);
export async function markNoticesSeen(db,ids) {
  const items=(await read(db)).map(item=>ids.includes(item.id)?{...item,seen:true}:item);
  await write(db,items);
  return items.map(view);
}
