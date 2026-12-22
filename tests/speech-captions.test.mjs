import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {digest,csrfFor} from '../src/security.mjs';
import {handleSpeechCaptions} from '../src/speech-captions.mjs';
import {handleSpeechRealtime} from '../src/speech-realtime.mjs';
import {handleAiProviders} from '../src/ai-providers.mjs';
import {recordUsage,usageSince} from '../src/ai-usage.mjs';
import {readProviderSettings} from '../src/ai-provider-settings.mjs';
import {storeFor} from '../src/storage.mjs';
import {beijingDay} from '../src/lib/time.mjs';

// 全部是合成钥匙和合成回答，不连任何服务商。
const OFFER='v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n',MONTH=beijingDay(Date.now()).slice(0,7);
function setup(t) {
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
  for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())
    for(const stmt of readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8').split('--> statement-breakpoint').map(x=>x.trim()).filter(Boolean))sql.exec(stmt);
  const db={prepare(text){let values=[];return {bind(...v){values=v;return this},async first(){return sql.prepare(text).get(...values)||null},
    async all(){return {results:sql.prepare(text).all(...values)}},async run(){return {meta:{changes:Number(sql.prepare(text).run(...values).changes)}}}}},
  async batch(statements){sql.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');return out}catch(e){sql.exec('ROLLBACK');throw e}}};
  const owner=randomUUID(),origin='http://localhost',token=randomBytes(32).toString('hex'),stamp=new Date().toISOString();
  sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner,'synthetic','hash',stamp);
  sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(token),owner,new Date(Date.now()+86400000).toISOString());
  sql.exec('INSERT INTO matrix_control(id,revision,initialized) VALUES(1,1,1)');
  const upstream=[],state={refuse:0,status:400};
  const env={DAILY_NOTES_OWNER_ID:owner,OPENAI_API_KEY:'sk-synthetic-'+'x'.repeat(30),AI_KEYS_ENCRYPTION_SECRET:randomBytes(32).toString('hex'),
    SPEECH_FETCH:async(url,init)=>{
      upstream.push({url,body:init.body});
      if(url.endsWith('/client_secrets'))return state.refuse-->0?Response.json({error:{message:'no',code:'x'}},{status:state.status}):Response.json({value:'ek_synthetic_'+'y'.repeat(20)});
      return new Response('v=0\r\nanswer',{status:201});
    }};
  const headers={Origin:origin,Cookie:'matrix_session='+token,'X-CSRF-Token':csrfFor(token)};
  const call=(handler,method,path,body,extra=headers)=>handler(db,new Request(origin+'/api/v1'+path,{method,headers:{...extra,
    ...(body?{'Content-Type':typeof body==='string'?'application/sdp':'application/json'}:{})},...(body?{body:typeof body==='string'?body:JSON.stringify(body)}:{})}),path,env,origin);
  const captions=(method,path='',body,extra)=>call(handleSpeechCaptions,method,'/speech/captions'+path,body,extra);
  const data=async promise=>(await (await promise).json()).data;
  const providers=(method,path,body)=>data(call(handleAiProviders,method,'/ai-providers'+path,body));
  const save=async patch=>providers('PUT','/settings',{expected_version:(await providers('GET','')).version,...patch});
  const connect=async()=>{const response=await captions('POST','',OFFER);return {response,session:response.headers.get('X-Haoduoyu-Caption-Session')};};
  const report=(session,seconds)=>data(captions('POST','/usage',{session,seconds}));
  /** 让这次连接看着早就开始了。 */
  const started=(session,ago)=>sql.prepare(`UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.live."'||?||'".at',?) WHERE id=?`)
    .run(session,Date.now()-ago*1000,'ai-captions:'+session.slice(0,7));
  const used=async()=>(await usageSince(storeFor(db),MONTH)).filter(row=>row.model==='gpt-live-transcribe').map(({c,s,u,n,account})=>({c,s,u,n,account}));
  return {sql,db,env,upstream,state,headers,captions,data,providers,save,connect,report,started,used,call};
}
const realtime=view=>view.features.find(item=>item.id==='realtime').cloud_captions;
const refused=code=>error=>{assert.equal(error.code,code);return true;};

test('默认关着：看得到开关，不给连，一次都不找 OpenAI；没登录的看不了也连不了',async t=>{
  const {captions,data,providers,upstream}=setup(t);
  assert.deepEqual(realtime(await providers('GET','')),{on:false,hours:30,used_minutes:0,price_per_minute:0.017});
  assert.deepEqual(await data(captions('GET')),{on:false,stop:'off',remaining_seconds:0});
  await assert.rejects(captions('POST','',OFFER),refused('CAPTIONS_OFF'));
  await assert.rejects(captions('GET','',undefined,{}),refused('UNAUTHORIZED'));
  await assert.rejects(captions('POST','',OFFER,{Origin:'http://localhost'}),refused('UNAUTHORIZED'));
  await assert.rejects(captions('PUT'),refused('NOT_FOUND'));await assert.rejects(captions('GET','/usage'),refused('NOT_FOUND'));
  assert.equal(upstream.length,0);
});

test('打开后直接建成边说边出字的会话，常用词一起带上；不收就一级级退，只退写法的错',async t=>{
  const {sql,env,save,connect,upstream,state,captions}=setup(t);
  await save({cloud_captions:true});
  const {response,session}=await connect();
  assert.equal(response.status,201);assert.equal(await response.text(),'v=0\r\nanswer');assert.match(session,new RegExp('^'+MONTH+'\\.[0-9a-f-]{36}$'));
  assert.equal(response.headers.get('X-Haoduoyu-Caption-Remaining'),String(30*3600));assert.equal(response.headers.get('X-Haoduoyu-Speech-Session'),'full');
  assert.deepEqual(JSON.parse(upstream[0].body).session,{type:'transcription',audio:{input:{transcription:{model:'gpt-live-transcribe',languages:['zh-cn']},turn_detection:null}}});
  assert.equal(upstream[1].body,OFFER);
  sql.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)').run('words','review-ai:'+env.DAILY_NOTES_OWNER_ID,
    'review-ai.settings','review-ai:settings',JSON.stringify({vocabulary:'阿雅，好多鱼'}),new Date().toISOString());
  upstream.length=0;state.refuse=3;
  const basic=await connect();assert.equal(basic.response.headers.get('X-Haoduoyu-Speech-Session'),'basic');
  const tried=upstream.filter(one=>one.url.endsWith('client_secrets')).map(one=>JSON.parse(one.body).session.audio.input.transcription);
  assert.deepEqual(tried[0].keywords,['阿雅','好多鱼']);assert.equal(tried[1].keywords,undefined);assert.deepEqual(tried[2],{model:'gpt-live-transcribe'});assert.equal(tried[3].model,'gpt-4o-mini-transcribe');
  upstream.length=0;Object.assign(state,{refuse:9,status:429});
  assert.equal((await connect()).response.status,502);assert.equal(upstream.length,1,'限流不是写法的错，不接着试');
  await assert.rejects(captions('POST','',{a:1}),refused('UNSUPPORTED_MEDIA_TYPE'));
});

test('时长报的是累计：重发、乱序、同时到都不多算；比真的连着的还长就不认；按 0.017 美元一分钟估',async t=>{
  const {save,connect,report,started,used,captions,providers}=setup(t);
  await save({cloud_captions:true});
  const {session}=await connect();
  assert.deepEqual(await used(),[],'还没用就不记');
  assert.ok((await report(session,5000)).remaining_seconds>=30*3600-7,'刚连上，最多认几秒');
  started(session,130);
  await Promise.all([report(session,60),report(session,60),report(session,60)]);
  assert.equal((await report(session,120)).remaining_seconds,30*3600-120);await report(session,60);await report(session,120);
  assert.deepEqual(await used(),[{c:1,s:120,u:34000,n:0,account:'openai'}]);
  assert.equal(realtime(await providers('GET','')).used_minutes,2);
  // 每分钟报的和关掉时报的一起到：记大的那个，一秒不丢。
  for(const order of [[60,118],[118,60]]) {
    const both=(await connect()).session,before=(await used())[0].s;started(both,130);
    await Promise.all(order.map(seconds=>report(both,seconds)));assert.equal((await used())[0].s-before,118);
  }
  started(session,9000);assert.equal((await report(session,9000)).remaining_seconds,30*3600-3600-236,'一次会话最多一小时');
  for(const body of [{session,seconds:-1},{session,seconds:1.5},{session},{session,seconds:1,more:1}])
    await assert.rejects(captions('POST','/usage',body),refused('VALIDATION_ERROR'));
  await assert.rejects(report('2026-01.'+randomUUID(),5),refused('NOT_FOUND'));await assert.rejects(report('x"]',5),refused('NOT_FOUND'));
});

test('到了每月小时数、OpenAI 的每月上限、或关掉开关：下一次报时长就说停，也不再给连；调大了又能用',async t=>{
  const {db,save,connect,report,started,captions,data,upstream}=setup(t);
  await save({cloud_captions:true,cloud_captions_hours:1});
  const {session}=await connect();started(session,3600);
  assert.deepEqual(await report(session,3600),{on:true,stop:'minutes',remaining_seconds:0});
  await assert.rejects(captions('POST','',OFFER),refused('CAPTIONS_MINUTES'));
  await save({cloud_captions_hours:2});assert.equal((await data(captions('GET'))).remaining_seconds,3600);
  await save({accounts:{openai:{cap_usd:1.5}}});assert.equal((await data(captions('GET'))).stop,null);
  await recordUsage(db,{type:'openai',id:'env-x'},{model:'gpt-live-transcribe',seconds:3600});
  assert.equal((await data(captions('GET'))).stop,'cap');const before=upstream.length;
  await assert.rejects(captions('POST','',OFFER),refused('CAPTIONS_CAP'));assert.equal(upstream.length,before);
  await save({cloud_captions:false});assert.equal((await report(session,3600)).stop,'off');
});

test('设置：只认合理的小时数；别处存设置不会动它；看不懂的当关着；按住说话那条路不受影响',async t=>{
  const {sql,db,save,providers,call,used}=setup(t);
  await save({cloud_captions:true,cloud_captions_hours:12.5});
  for(const patch of [{cloud_captions_hours:0},{cloud_captions_hours:'9'},{cloud_captions_hours:301},{cloud_captions:1}])
    await assert.rejects(save(patch),refused('VALIDATION_ERROR'));
  await save({auto_organize:true});await save({routes:{todo:{providers:[{provider:'openai'}]}}});
  assert.deepEqual((await readProviderSettings(db)).cloud_captions,{on:true,hours:12.5});
  await save({cloud_captions:false});assert.deepEqual(realtime(await providers('GET','')),{on:false,hours:12.5,used_minutes:0,price_per_minute:0.017});
  sql.exec(`UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.cloud_captions',json('{"on":"yes","hours":-3}')) WHERE id='ai-providers:settings'`);
  assert.deepEqual((await readProviderSettings(db)).cloud_captions,{on:false,hours:30});
  const talk=await call((base,request,path,...rest)=>handleSpeechRealtime(base,request,...rest),'POST','/speech/realtime',OFFER);
  assert.equal(talk.status,201);assert.equal(talk.headers.get('X-Haoduoyu-Caption-Session'),null);assert.deepEqual(await used(),[]);
});
