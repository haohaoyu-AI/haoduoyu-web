// 合成的旧 MCP 连接。所有请求都经过 Worker 的真实入口；不使用外部网站。
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {digest} from '../src/security.mjs';

export async function recordingClient(env,permissions=['mcp']) {
  const token='hdy_'+randomBytes(32).toString('hex'),id=randomUUID();
  await env.DB.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(id,'合成连接',digest(token),'[]',JSON.stringify(permissions),new Date().toISOString()).run();
  const rpc=async(name,args,settings=env)=>{
    const response=await worker.fetch(new Request(env.SITE_ORIGIN+'/mcp',{method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),settings);
    if(response.status===401)return {error:'revoked'};
    assert.equal(response.status,200);
    const {result}=await response.json();
    if(result.isError)return {error:result.content[0].text};
    return {...JSON.parse(result.content[0].text),audio:result.content[1]};
  };
  return {rpc,work:(body,settings)=>rpc('api_request',{method:'POST',path:'/assistant/recording-work',body},settings),
    revoke:()=>env.DB.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),id).run()};
}

// 用真实的网页登录入口创建「已经存好」的随手记，再由旧连接另存版本。只写各测试的临时库。
export async function savedRecordingNote(env,cookie,id,transcript='明早九点去公园南门集合。') {
  const started_at=Date.now()-2500,note_entry_id=randomUUID();
  const date=new Date(started_at+8*3600000).toISOString().slice(0,10),stamp=new Date(started_at).toISOString();
  await env.DB.prepare(`INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at)
    VALUES(?,?,'life',?,?,1,1,?,?)`).bind(env.DAILY_NOTES_OWNER_ID,note_entry_id,date,transcript,stamp,stamp).run();
  const response=await worker.fetch(new Request(env.SITE_ORIGIN+'/api/v1/recordings',{method:'POST',
    headers:{cookie,'Content-Type':'application/json',Origin:env.SITE_ORIGIN,'X-Public-Business':'1'},
    body:JSON.stringify({id,mode:'note',source:'web',started_at,duration_ms:2500,title:'周末骑行路线',note_entry_id,transcript})}),env);
  assert.equal(response.status,200);
  const {data}=await response.json();
  assert.equal(data.id,id);
  assert.equal(data.status,'done');
  const client=await recordingClient(env),target={kind:'site',id};
  const save=async(operation,text)=>{
    const read=await client.work({...target,action:'read'});
    const result=await client.work({...target,action:'save',operation,text,save_id:randomUUID(),expected_hash:read.content_hash});
    assert.ok(result.committed,result.error);
    return result;
  };
  return {date,note_entry_id,client,target,save};
}
