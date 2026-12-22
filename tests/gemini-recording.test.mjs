import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {digest,csrfFor} from '../src/security.mjs';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {handleTodoParse} from '../src/todo-parse.mjs';
import {handleRecordingProcess} from '../src/recording-process.mjs';
import {isGeminiModel} from '../src/gemini-ai.mjs';

// Synthetic sentences and a synthetic MP3 byte string only; no provider is reached.
function setup(t,{gemini=true}={}) {
  const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');t.after(()=>sql.close());
  for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())
    for(const stmt of readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8').split('--> statement-breakpoint').map(x=>x.trim()).filter(Boolean))sql.exec(stmt);
  const db={prepare(text){let values=[];return {bind(...v){values=v;return this},async first(){return sql.prepare(text).get(...values)||null},
    async all(){return {results:sql.prepare(text).all(...values)}},async run(){return {meta:{changes:Number(sql.prepare(text).run(...values).changes)}}}}},
  async batch(statements){sql.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');return out}catch(e){sql.exec('ROLLBACK');throw e}}};
  const owner=randomUUID(),origin='http://localhost',stamp=new Date().toISOString();
  sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner,'synthetic','hash',stamp);
  const token=randomBytes(32).toString('hex');
  sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(token),owner,new Date(Date.now()+86400000).toISOString());
  sql.exec('INSERT INTO matrix_control(id,revision,initialized) VALUES(1,1,1)');
  const calls=[];
  // Synthetic placeholders assembled at run time, so the secret scan never sees a credential-shaped literal.
  const fake=name=>['synthetic',name,'placeholder','value','for','tests'].join('-');
  const env={DAILY_NOTES_OWNER_ID:owner,OPENAI_API_KEY:fake('openai'),OPENAI_REVIEW_MODEL:'synthetic-model',
    ...(gemini?{GEMINI_API_KEY:fake('gemini')}:{}),
    REVIEW_AI_FETCH:async (url,init)=>{
      calls.push({url:String(url),init});
      if(String(url).includes('generativelanguage.googleapis.com'))
        return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({kind:'once',date:null,text:'取快递',count:null})}]}}],
          usageMetadata:{promptTokenCount:7,candidatesTokenCount:5}});
      if(String(url).endsWith('/audio/transcriptions'))return Response.json({text:'明天上午把样片发给编辑。'});
      return Response.json({status:'completed',usage:{input_tokens:10,output_tokens:10},output:[{type:'message',content:[{type:'output_text',text:'发样片\n\n明天上午把样片发给编辑。'}]}]});
    }};
  const headers={Origin:origin,Cookie:'matrix_session='+token,'X-CSRF-Token':csrfFor(token)};
  const settings=features=>sql.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .run(randomUUID(),'review-ai:'+owner,'review-ai.settings','review-ai:settings',JSON.stringify({daily_limit:30,features}),new Date(Date.now()+calls.length).toISOString());
  return {db,env,origin,headers,calls,settings};
}
const blank=()=>Object.fromEntries(['weekly','titles','benchmarks','diagnosis','body','todo','recording'].map(name=>[name,{model:'',effort:''}]));

test('a feature set to a gemini-* model is sent to Gemini with the Gemini key, others stay on OpenAI',async t=>{
  assert.equal(isGeminiModel('gemini-3.1-flash-lite'),true);assert.equal(isGeminiModel('gpt-6-astra'),false);
  const {db,env,origin,headers,calls,settings}=setup(t);
  const features=blank();features.todo.model='gemini-3.1-flash-lite';settings(features);
  const response=await handleTodoParse(db,new Request(origin+'/todo-parse',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({text:'明天下午取快递'})}),env,origin);
  const data=(await response.json()).data;
  assert.equal(data.model,'gemini-3.1-flash-lite');
  assert.equal(calls.length,1);
  assert.match(calls[0].url,/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.1-flash-lite:generateContent$/);
  assert.equal(calls[0].init.headers.get('x-goog-api-key'),env.GEMINI_API_KEY);
  assert.equal(calls[0].init.headers.get('authorization'),null,'the OpenAI key never goes to Google');
});

test('choosing Gemini without a server Gemini key is refused before any call',async t=>{
  const {db,env,origin,headers,calls,settings}=setup(t,{gemini:false});
  const features=blank();features.todo.model='gemini-3.1-flash-lite';settings(features);
  await assert.rejects(handleTodoParse(db,new Request(origin+'/todo-parse',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({text:'明天下午取快递'})}),env,origin),error=>error.code==='GEMINI_NOT_CONFIGURED');
  assert.equal(calls.length,0);
});

test('the desktop recording piece is transcribed with OpenAI and summarised with the 录音整理 model',async t=>{
  const {db,env,origin,headers,calls}=setup(t);
  const audio=new Uint8Array([0xff,0xfb,0x50,0xc4,1,2,3,4]);
  const response=await handleRecordingProcess(db,new Request(origin+'/recording/process',{method:'POST',headers:{...headers,'Content-Type':'audio/mpeg','X-Recording-Start-Minute':'8'},body:audio}),env,origin);
  const data=(await response.json()).data;
  assert.equal(data.transcript,'明天上午把样片发给编辑。');
  assert.match(data.analysis,/发样片/);
  assert.equal(data.model,'synthetic-model');
  assert.match(calls[0].url,/\/v1\/audio\/transcriptions$/);
  assert.equal(calls[0].init.headers.Authorization,'Bearer '+env.OPENAI_API_KEY);
  assert.equal(calls[0].init.body.get('prompt'),'中文语音速记，按原话顺序转写，保留应答、否定、自我纠正和数字，听不清标注。请按分:秒标注时间，整段起点为 8:00。');
  assert.match(calls[1].url,/\/v1\/responses$/);
  assert.match(JSON.parse(calls[1].init.body).input[1].content,/样片/);
  await assert.rejects(handleRecordingProcess(db,new Request(origin+'/recording/process',{method:'POST',headers:{...headers,'Content-Type':'text/plain'},body:audio}),env,origin),
    error=>error.code==='UNSUPPORTED_AUDIO_TYPE');
  await assert.rejects(handleRecordingProcess(db,new Request(origin+'/recording/process',{method:'POST',headers:{Origin:'https://evil.example','Content-Type':'audio/mpeg'},body:audio}),env,origin),
    error=>error.status===401||error.status===403);
});

import {handleAiKeys,availableKeys,withKeys,checkedFetch} from '../src/ai-keys.mjs';
test('batch import is atomic, encrypted and idempotent; list, movement and desktop processing share the selected keys',async t=>{
  const {db,env,origin,headers}=setup(t);
  env.AI_KEYS_ENCRYPTION_SECRET=randomBytes(32).toString('hex');
  const make=(type,note)=>({type,note,key:randomBytes(24).toString('hex')});
  const openai=make('openai','第一把'),gemini=make('gemini','备用');
  const post=(action,body)=>handleAiKeys(db,new Request(origin+'/ai-keys/'+action,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify(body)}),'/ai-keys/'+action,env,origin);
  await assert.rejects(post('import',{keys:[gemini,{...openai,type:'compatible',baseUrl:'https://example.invalid/v1',model:'m'}]}),/HTTPS/);
  assert.ok((await availableKeys(db,env)).every(k=>k.id.startsWith('env-')));
  const batch={keys:[gemini,openai]};
  await post('import',batch);
  const data=(await (await post('import',batch)).json()).data;
  assert.deepEqual(data.keys.map(k=>k.last4),[openai.key.slice(-4),gemini.key.slice(-4)]);
  assert.doesNotMatch(JSON.stringify(data),new RegExp(openai.key+'|'+gemini.key));
  const row=await db.prepare("SELECT detail_json FROM matrix_audit WHERE id='ai-credential-list-v1'").first();
  assert.doesNotMatch(row.detail_json,new RegExp(openai.key+'|'+gemini.key));
  const moved=(await (await post('move',{id:data.keys[1].id,direction:-1})).json()).data;
  assert.equal(moved.keys[0].type,'gemini');
  await post('move',{id:data.keys[0].id,direction:-1});
  const calls=[];
  env.REVIEW_AI_FETCH=async(url,init)=>{
    calls.push(url);
    if(url.includes('openai.com'))return Response.json({error:{code:'credit_balance_exhausted'}},{status:400});
    const body=JSON.parse(init.body),parts=body.contents[0].parts;
    if(parts[1])assert.match(parts[0].text,/56:00/);
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:parts[1]?'56:00 准备发样片。':'发样片'}]}}]});
  };
  const response=await handleRecordingProcess(db,new Request(origin+'/recording/process',{method:'POST',headers:{...headers,'Content-Type':'audio/wav',
    'X-Recording-Start-Minute':'56'},body:new Uint8Array([1,2])}),env,origin);
  const result=(await response.json()).data;
  assert.equal(result.notice,'已改用 Gemini');assert.equal(result.transcript,'56:00 准备发样片。');assert.equal(result.analysis,'发样片');
  assert.equal(calls.filter(url=>url.includes('openai.com')).length,1);
});

test('audio skips compatible keys; quota, HTTP failures and expiry drive the shared cooldown',async t=>{
  const {db,env}=setup(t);
  for(const [status,code] of [[400,'insufficient_quota'],[403,'RESOURCE_EXHAUSTED'],[429,''],[502,''],[402,'']]){
    await db.prepare("DELETE FROM matrix_audit WHERE action='ai-keys.cooldown'").run();
    const seen=[];
    const invoke=()=>withKeys(db,env,'audio',async k=>{
      seen.push(k.type);
      await checkedFetch(async()=>k.type==='openai'?Response.json({error:{code}},{status}):Response.json({}),'https://mock.invalid',{});
      return {text:'成功'};
    });
    assert.equal((await invoke()).notice,'已改用 Gemini');
    await invoke();assert.deepEqual(seen,['openai','gemini','gemini']);
    await db.prepare("UPDATE matrix_audit SET created_at=? WHERE action='ai-keys.cooldown'").bind(new Date(Date.now()-1800001).toISOString()).run();
    await invoke();assert.deepEqual(seen.slice(-2),['openai','gemini']);
    await assert.rejects(withKeys(db,env,'audio',()=>checkedFetch(async()=>new Response(null,{status:503}),'https://mock.invalid',{})),/暂时不可用，约 \d+ 分钟后再试/);
  }
});

test('a text-only compatible key is skipped for audio and never receives another provider credential',async t=>{
  const {db,env,origin,headers}=setup(t);
  env.AI_KEYS_ENCRYPTION_SECRET=randomBytes(32).toString('hex');
  const compatible={type:'compatible',key:randomBytes(28).toString('hex'),baseUrl:'https://api.deepseek.com/v1',model:'deepseek-chat'};
  const gemini={type:'gemini',key:randomBytes(27).toString('hex')};
  const post=(action,body)=>handleAiKeys(db,new Request(origin+'/ai-keys/'+action,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify(body)}),'/ai-keys/'+action,env,origin);
  const items=(await (await post('import',{keys:[gemini,compatible]})).json()).data.keys;
  await post('move',{id:items[1].id,direction:-1});
  const read=await handleAiKeys(db,new Request(origin+'/ai-keys',{headers}),'/ai-keys',env,origin);
  const listing=await read.json();
  assert.deepEqual(listing.data.keys.map(k=>Object.keys(k).sort()),Array(2).fill(['id','last4','note','type']));
  const calls=[];
  env.REVIEW_AI_FETCH=async(url,init)=>{
    calls.push(url);
    if(url.includes('googleapis.com')){
      assert.equal(init.headers['x-goog-api-key'],gemini.key);
      return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'发样片。'}]}}]});
    }
    assert.equal(url,compatible.baseUrl+'/chat/completions');assert.equal(init.headers.Authorization,'Bearer '+compatible.key);
    assert.equal(JSON.parse(init.body).model,compatible.model);
    return Response.json({choices:[{message:{content:'准备样片'}}]});
  };
  const res=await handleRecordingProcess(db,new Request(origin+'/recording/process',{method:'POST',headers:{...headers,'Content-Type':'audio/webm'},
    body:new Uint8Array([1,2])}),env,origin);
  assert.equal((await res.json()).data.analysis,'准备样片');assert.equal(calls.length,2);
  const original=listing.data.keys[0].id;
  const next=(await (await post('replace',{id:original,key:randomBytes(20).toString('hex')})).json()).data.keys;
  assert.notEqual(next[0].id,original);
  const left=(await (await post('delete',{id:next[0].id})).json()).data.keys;
  assert.equal(left.length,1);
});

test('只显示当前生效的内置钥匙类型，不回传密钥或指纹',async t=>{
  const {db,env,origin,headers}=setup(t);
  env.OPENAI_API_KEY=randomBytes(24).toString('hex');
  env.GEMINI_API_KEY=randomBytes(24).toString('hex');
  const list=async()=> (await (await handleAiKeys(db,new Request(origin+'/ai-keys',{headers}),'/ai-keys',env,origin)).json()).data;
  const snapshot=await list();
  assert.deepEqual(snapshot.defaultProviders,['openai','gemini']);
  assert.deepEqual(snapshot.keys,[]);
  for(const row of await availableKeys(db,env)) {
    assert.ok(!JSON.stringify(snapshot).includes(row.key));
    assert.ok(!JSON.stringify(snapshot).includes(row.id));
  }
  env.GEMINI_API_KEY='short';
  assert.deepEqual((await list()).defaultProviders,['openai']);
});
