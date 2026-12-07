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
  const response=await handleRecordingProcess(db,new Request(origin+'/recording/process',{method:'POST',headers:{...headers,'Content-Type':'audio/mpeg'},body:audio}),env,origin);
  const data=(await response.json()).data;
  assert.equal(data.transcript,'明天上午把样片发给编辑。');
  assert.match(data.analysis,/发样片/);
  assert.equal(data.model,'synthetic-model');
  assert.match(calls[0].url,/\/v1\/audio\/transcriptions$/);
  assert.equal(calls[0].init.headers.Authorization,'Bearer '+env.OPENAI_API_KEY);
  assert.match(calls[1].url,/\/v1\/responses$/);
  assert.match(JSON.parse(calls[1].init.body).input[1].content,/样片/);
  await assert.rejects(handleRecordingProcess(db,new Request(origin+'/recording/process',{method:'POST',headers:{...headers,'Content-Type':'audio/wav'},body:audio}),env,origin),
    error=>error.code==='UNSUPPORTED_AUDIO_TYPE');
  await assert.rejects(handleRecordingProcess(db,new Request(origin+'/recording/process',{method:'POST',headers:{Origin:'https://evil.example','Content-Type':'audio/mpeg'},body:audio}),env,origin),
    error=>error.status===401||error.status===403);
});
