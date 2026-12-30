import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture,ORIGIN} from './harness.mjs';
import {privateDiary} from './private-diary.mjs';
import {digest} from '../src/security.mjs';
import {cleanupClaudeEditions} from '../src/recording-edition-cleanup.mjs';

const date='2026-01-02',stamp='2026-12-26T15:42:52.324Z';

async function setup(t) {
  const {db}=await fixture(t),{bindings,cookie}=await privateDiary(db),owner=bindings.DAILY_NOTES_OWNER_ID;
  const env={...bindings,DB:db,SITE_ORIGIN:ORIGIN,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',
    DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
  const add=async transcript=>{
    const id=randomUUID();
    await db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,business_day,day_basis,status,transcript,
      audio_store,audio_type,drive_state,version,created_at,updated_at)
      VALUES(?,?,'diary','web','合成日记',?,?,?,'done',?,'buffer','audio/wav','pending',1,123,123)`)
      .bind(id,owner,Date.parse(date),date,'recording',transcript).run();
    return {kind:'site',id};
  };
  const client=async name=>{
    const token='hdy_'+randomBytes(32).toString('hex'),id=randomUUID();
    await db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(id,name,digest(token),'[]',JSON.stringify(['mcp']),new Date().toISOString()).run();
    return token;
  };
  return {env,db,owner,cookie,add,client};
}

async function work(env,token,body) {
  const response=await worker.fetch(new Request(ORIGIN+'/mcp',{method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'api_request',arguments:{method:'POST',path:'/assistant/recording-work',body}}})}),env);
  assert.equal(response.status,200);
  const {result}=await response.json();
  assert.equal(result.isError,undefined,result.content?.[0]?.text);
  return JSON.parse(result.content[0].text);
}

async function saveAs(env,token,target,operation,text) {
  const read=await work(env,token,{...target,action:'read'});
  const saved=await work(env,token,{...target,action:'save',operation,text,expected_hash:read.content_hash,save_id:randomUUID()});
  assert.ok(saved.committed,JSON.stringify(saved));
}

async function backdate(db,owner) {
  const actor='diary-input:'+owner;
  const rows=await db.prepare('SELECT key,response_json FROM matrix_idempotency WHERE actor=?').bind(actor).all();
  for(const row of rows.results) {
    let data;try{data=JSON.parse(row.response_json);}catch{data=null;}
    if(data&&typeof data==='object'&&data.at)data.at=stamp;
    await db.prepare('UPDATE matrix_idempotency SET created_at=?,response_json=? WHERE actor=? AND key=?')
      .bind(stamp,data?JSON.stringify(data):row.response_json,actor,row.key).run();
  }
}

test('清理只删窗口内 Claude 助理稿，别人的稿、原转写和碎碎念都不动',async t=>{
  const {env,db,owner,cookie,add,client}=await setup(t);
  const claude=await client('Claude 连接器'),other=await client('Grok Bot（Cursor） 连接器');
  const claudeTarget=await add('Claude 这条的原转写，清理后还要在。');
  const otherTarget=await add('另一位助理写过稿，这条要留下。');
  await saveAs(env,claude,claudeTarget,'edit','Claude 改过的全文');
  await saveAs(env,claude,claudeTarget,'summary','Claude 写的总结');
  await saveAs(env,other,otherTarget,'summary','别人留下的总结');
  await backdate(db,owner);
  await db.prepare("DELETE FROM matrix_idempotency WHERE actor=? AND key=?")
    .bind('diary-input:'+owner,'recording-edition-cleanup:claude-20261226').run();
  const before=await db.prepare('SELECT transcript FROM matrix_recordings WHERE id=?').bind(claudeTarget.id).first();
  const result=await cleanupClaudeEditions(db,owner);
  assert.equal(result.done,true);
  assert.ok(result.removed>=2);
  const gone=await worker.fetch(new Request(ORIGIN+'/api/v1/recordings/'+claudeTarget.id,{headers:{cookie}}),env);
  const kept=await worker.fetch(new Request(ORIGIN+'/api/v1/recordings/'+otherTarget.id,{headers:{cookie}}),env);
  assert.equal(gone.status,200);
  const goneData=(await gone.json()).data,keptData=(await kept.json()).data;
  assert.equal(goneData.transcript,before.transcript);
  assert.equal(goneData.recording_copy,undefined);
  assert.equal(keptData.recording_copy.summary,'别人留下的总结');
  assert.equal((await cleanupClaudeEditions(db,owner)).replayed,true);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM matrix_note_entries').first()).n,0);
});
