// 清掉 2026-12-26 夜里 Claude 连接器误写入的录音助理稿。
// 稿件存在 matrix_idempotency，不在日记、原转写、原声或录音总结表里。
// 生产库不跑 drizzle 迁移，所以上线后由 Worker 在首次用到数据库时做一次可重复的清理。
import {statement,storeFor} from './storage.mjs';
import {now} from './security.mjs';

const START='2026-12-26T15:37:00.000Z';
const END='2026-12-28T00:00:00.000Z';
const MARK='recording-edition-cleanup:claude-20261226';
const actor=owner=>'diary-input:'+owner;
const editionKey=/^recording-edition:(site|dedao|history):(.+):(\d{10})$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ready=new WeakMap();

export function ensureClaudeEditionCleanup(db,owner) {
  if(!db||typeof owner!=='string'||!uuid.test(owner))return Promise.resolve({skipped:true});
  const id=owner.toLowerCase();
  if(!ready.has(db))ready.set(db,cleanupClaudeEditions(db,id).then(result=>{
    if(!result.done)ready.delete(db);
    return result;
  },error=>{ready.delete(db);throw error;}));
  return ready.get(db);
}

async function claudeGrantIds(store,editionRows) {
  const named=await store.all("SELECT id,name FROM api_keys WHERE instr(lower(name),'claude')>0");
  if(named.length)return new Set(named.map(row=>row.id));
  const writers=new Set(editionRows.filter(row=>row.revision>=1&&inWindow(row.created_at)).map(row=>row.data?.by).filter(Boolean));
  if(writers.size!==1)return new Set();
  const only=[...writers][0];
  const key=await store.get('SELECT id FROM api_keys WHERE id=?',only);
  return key?new Set([only]):new Set();
}

function parseEdition(row) {
  const match=editionKey.exec(row.key);
  if(!match)return null;
  let data;try{data=JSON.parse(row.response_json);}catch{return null;}
  return {key:row.key,kind:match[1],id:match[2],revision:Number(match[3]),created_at:row.created_at,data};
}

function inWindow(stamp) {
  return typeof stamp==='string'&&stamp>=START&&stamp<END;
}

function chainRemovable(rows,claude) {
  const edits=rows.filter(row=>row.revision>=1);
  if(!edits.length||!claude.size)return false;
  return edits.every(row=>claude.has(row.data?.by)&&inWindow(row.created_at)&&(row.data.at==null||inWindow(row.data.at)));
}

async function deleteKeys(db,who,keys) {
  for(let i=0;i<keys.length;i+=40) {
    const slice=keys.slice(i,i+40);
    await db.batch(slice.map(key=>statement(db,'DELETE FROM idempotency WHERE actor=? AND key=?',who,key)));
  }
}

function textHashes(rows) {
  const hashes=new Set();
  for(const row of rows) {
    for(const field of ['transcript','summary']) {
      const value=row.data?.[field];
      if(typeof value==='string'&&/^[a-f0-9]{64}$/.test(value))hashes.add(value);
    }
  }
  return hashes;
}

export async function cleanupClaudeEditions(db,owner) {
  const store=storeFor(db),who=actor(owner);
  if(await store.get('SELECT 1 FROM idempotency WHERE actor=? AND key=?',who,MARK))return {done:true,replayed:true};
  const editionRows=(await store.all(
    "SELECT key,response_json,created_at FROM idempotency WHERE actor=? AND key>='recording-edition:' AND key<'recording-edition;'",
    who)).map(parseEdition).filter(Boolean);
  const claude=await claudeGrantIds(store,editionRows);
  const windowEdits=editionRows.filter(row=>row.revision>=1&&inWindow(row.created_at));
  if(windowEdits.length&&!claude.size)return {done:false,unresolved:true};
  const chains=new Map();
  for(const row of editionRows) {
    const id=row.kind+':'+row.id;
    (chains.get(id)??chains.set(id,[]).get(id)).push(row);
  }
  const drop=[],siteIds=[];
  for(const rows of chains.values())if(chainRemovable(rows,claude)) {
    drop.push(...rows);
    if(rows[0].kind==='site')siteIds.push(rows[0].id);
  }
  const dropKeys=drop.map(row=>row.key);
  const kept=editionRows.filter(row=>!dropKeys.includes(row.key));
  const keepHash=textHashes(kept),dropHash=[...textHashes(drop)].filter(hash=>!keepHash.has(hash));
  const textRows=dropHash.length?await store.all(
    "SELECT key FROM idempotency WHERE actor=? AND key>='recording-text:' AND key<'recording-text;'",who):[];
  const textKeys=textRows.map(row=>row.key).filter(key=>dropHash.some(hash=>key.startsWith('recording-text:'+hash+':')));
  const saveKeys=[];
  if(claude.size) {
    const saves=await store.all(
      "SELECT key,created_at FROM idempotency WHERE actor=? AND key>='recording-save:' AND key<'recording-save;'",who);
    for(const row of saves) {
      const grant=row.key.slice('recording-save:'.length).split(':')[0];
      if(claude.has(grant)&&inWindow(row.created_at))saveKeys.push(row.key);
    }
  }
  const noteKeys=[];
  if(siteIds.length) {
    const notes=await store.all(
      "SELECT key FROM idempotency WHERE actor=? AND key>='recording-note:' AND key<'recording-note;'",who);
    const wanted=new Set(siteIds);
    for(const row of notes)if(wanted.has(row.key.slice(-36)))noteKeys.push(row.key);
  }
  await deleteKeys(db,who,[...dropKeys,...textKeys,...saveKeys,...noteKeys]);
  const stamp=now();
  await statement(db,'INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)',
    who,MARK,MARK,JSON.stringify({removed:drop.length,chains:[...chains.values()].filter(rows=>chainRemovable(rows,claude)).length,
      started:START,ended:END}),stamp).run();
  return {done:true,removed:drop.length};
}
