import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import test from 'node:test';
import worker from '../dist/server/index.js';
import {fixture,PASSWORD,USERNAME} from './harness.mjs';

async function site(t,more) {
  const app=await fixture(t),origin=app.origin,owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',...more};
  const call=async(path,{method='GET',body,raw,headers={}}={})=>{
    const h=new Headers(headers);if(body!==undefined||raw!==undefined)h.set('Content-Type','application/json');
    const r=await worker.fetch(new Request(origin+path,{method,headers:h,redirect:'manual',body:raw??(body===undefined?undefined:JSON.stringify(body))}),env);
    const text=await r.text();let json;try {json=JSON.parse(text);} catch {}
    return {status:r.status,headers:r.headers,json,data:json?.data,code:json?.error?.code,text};
  };
  const device=async()=>{
    const r=await call('/api/v1/auth/login',{method:'POST',headers:{Origin:origin},body:{username:USERNAME,password:PASSWORD}});assert.equal(r.status,200,r.text);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    const web=(method,path,body,extra={})=>call('/api/v1'+path,{method,body,headers:{Origin:origin,Cookie:cookie,'X-Public-Business':'1',...extra}});
    return {web};
  };
  return {app,owner,env,device};
}
async function waitAtStep(wait, result) {
 let timer;
 try {await Promise.race([wait.promise, result.then(r=>{throw new Error('unexpected early result '+r.status+' '+(r.code||'-'))}),
 new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('test step not reached')),5000)})]);}
 finally {clearTimeout(timer)}
}
test('W02–04 网页退出后拦住旧请求的备用投递、自动投递和摘要保存',async t=>{
 const calls=[];
 const s=await site(t,{OPENAI_API_KEY:randomBytes(23).toString('hex'),GEMINI_API_KEY:randomBytes(23).toString('hex')});
 const signOut=async me=>{
   const out=await me.web('POST','/auth/sign-out');assert.equal(out.status,200);assert.equal(out.data?.signed_out,true);
   const confirmation=await me.web('GET','/ai-providers');assert.equal(confirmation.status,401);
 };
 await t.test('W02 首家等待时退出，拒绝转投',async()=>{
  const me=await s.device(),start=Promise.withResolvers(),resume=Promise.withResolvers();
  const save=await me.web('PUT','/ai-providers/settings',{expected_version:0,routes:{todo:{providers:[{provider:'openai'},{provider:'gemini'}]}}});
  assert.equal(save.status,200);
  s.env.REVIEW_AI_FETCH=async url=>{
    const provider=/googleapis/.test(url)?'gemini':'openai';calls.push(provider);
    if(provider==='openai'){start.resolve();return resume.promise;}
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'{"text":"sample"}'}]}}]});
  };
  const result=me.web('POST','/todo-parse',{text:'下周一合成样本甲'});await waitAtStep(start,result);
  try{await signOut(me)}finally{resume.resolve(new Response('',{status:503}))}
  const r=await result;assert.equal(r.code,'AI_AUTO_CHANGED');assert.equal(calls.length,1);
 });
 const sent=[];
 const source={owner:s.owner,kind:'cli',provider:'claude',sourceId:randomUUID(),model:'claude-test',verified:true,
    authorized:true,noExtraCharge:true,hardLimit:true,checkedAt:Date.now(),expiresAt:Date.now()+3600000,remainingUnits:2,features:['todo','body']};
 s.env.aiResourceBridge={list:async()=>[source],run:async req=>{
    sent.push(req.feature);return {...req,text:'{"text":"sample"}'};
 }};
 await t.test('W03 核对费用期间退出，拦住投递',async()=>{
  const me=await s.device(),start=Promise.withResolvers(),resume=Promise.withResolvers(),curr=await me.web('GET','/ai-providers');
  const save=await me.web('PUT','/ai-providers/settings',{expected_version:curr.data.version,routes:{todo:null},automatic:{todo:true,body:true}});
  assert.equal(save.status,200);let checks=0;
  s.env.aiResourceBridge.list=async()=>{if(++checks===2){start.resolve();await resume.promise}return [source]};
  const result=me.web('POST','/todo-parse',{text:'下周一合成样本乙'});await waitAtStep(start,result);
  try{await signOut(me)}finally{resume.resolve()}
  const r=await result;assert.equal(r.code,'AI_AUTO_CHANGED');assert.equal(sent.length,0);
 });
 await t.test('W04 等待摘要时退出，拦住采纳和保存',async()=>{
  const me=await s.device(),start=Promise.withResolvers(),resume=Promise.withResolvers(),view=await me.web('GET','/body-summary');
  assert.equal(view.status,200);const dt=view.data.weeks.last.end;
  await s.app.db.prepare("INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at) VALUES(?,?,'life',?,?,1,1,?,?)")
   .bind(s.owner,randomUUID(),dt,'合成复验：肚子',dt+'T03:00:00.000Z',dt+'T03:00:00.000Z').run();
  s.env.aiResourceBridge.run=async req=>{start.resolve();await resume.promise;return {...req,text:JSON.stringify({headline:'sample',stats:{bowel:1,normal:1,loose:0,hard:0,accidents:0,discomfort:0},previous:null,sections:[{title:'合成',points:['合成']}],alerts:[]})}};
  const result=me.web('POST','/body-summary',{week:'last'});await waitAtStep(start,result);
  try{await signOut(me)}finally{resume.resolve()}
  const r=await result, stored=await s.app.db.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='body-summary.saved'").first();
  assert.equal(r.code,'AI_AUTO_CHANGED');assert.equal(stored.n,0);
 });
});
