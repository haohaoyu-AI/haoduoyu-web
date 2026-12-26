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
