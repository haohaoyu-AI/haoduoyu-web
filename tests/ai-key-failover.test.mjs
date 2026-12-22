import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {digest,csrfFor} from '../src/security.mjs';
import {handleAiKeys,withKeys,checkedFetch} from '../src/ai-keys.mjs';
import {askOpenAi,runReviewAi} from '../src/review-ai.mjs';
import {reviewTransport} from '../src/review-key-transport.mjs';
import {handleSpeechRealtime} from '../src/speech-realtime.mjs';
import {handleSpeechTranscribe,clearSpeechTokenCache} from '../src/speech-transcribe.mjs';
import {handleNoteSuggest} from '../src/todo-assist.mjs';
import {transcribeAudio} from '../src/ai-transcribe.mjs';
import {transcribedMinutes,vocabularyWords,wordsLine} from '../src/speech-extras.mjs';

// 全部是合成钥匙和合成回答，不连任何服务商。
function setup(t) {
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
  for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())
    for(const stmt of readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8').split('--> statement-breakpoint').map(x=>x.trim()).filter(Boolean))sql.exec(stmt);
  const db={prepare(text){let values=[];return {bind(...v){values=v;return this},async first(){return sql.prepare(text).get(...values)||null},
    async all(){return {results:sql.prepare(text).all(...values)}},async run(){return {meta:{changes:Number(sql.prepare(text).run(...values).changes)}}}}},
  async batch(statements){sql.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');return out}catch(e){sql.exec('ROLLBACK');throw e}}};
  const owner=randomUUID(),origin='http://localhost',stamp=new Date().toISOString(),token=randomBytes(32).toString('hex');
  sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner,'synthetic','hash',stamp);
  sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(token),owner,new Date(Date.now()+86400000).toISOString());
  sql.exec('INSERT INTO matrix_control(id,revision,initialized) VALUES(1,1,1)');
  const env={DAILY_NOTES_OWNER_ID:owner,AI_KEYS_ENCRYPTION_SECRET:randomBytes(32).toString('hex')};
  const headers={Origin:origin,Cookie:'matrix_session='+token,'X-CSRF-Token':csrfFor(token)};
  const post=async(action,body,extra=headers)=>(await (await handleAiKeys(db,new Request(origin+'/ai-keys/'+action,{method:'POST',
    headers:{...extra,'Content-Type':'application/json'},body:JSON.stringify(body)}),'/ai-keys/'+action,env,origin)).json()).data;
  const list=async()=>(await (await handleAiKeys(db,new Request(origin+'/ai-keys',{headers}),'/ai-keys',env,origin)).json()).data.keys;
  const settings=value=>sql.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .run(randomUUID(),'review-ai:'+owner,'review-ai.settings','review-ai:settings',JSON.stringify(value),new Date().toISOString());
  const rests=()=>sql.prepare("SELECT id,detail_json,created_at FROM matrix_audit WHERE action='ai-keys.cooldown'").all()
    .map(row=>({id:row.id,left:Date.parse(row.created_at)+1800000-Date.now(),reason:JSON.parse(row.detail_json).reason}));
  const clear=()=>sql.exec("DELETE FROM matrix_audit WHERE action='ai-keys.cooldown'");
  return {sql,db,env,origin,headers,owner,post,list,settings,rests,clear};
}
const key=(type,extra={})=>({type,note:type,key:randomBytes(24).toString('hex'),...extra});
const compatible=extra=>key('compatible',{baseUrl:'https://api.deepseek.com/v1',model:'deepseek-chat',...extra});
const minutes=(value,low,high)=>assert.ok(value>low*60000&&value<=high*60000,String(value/60000));

test('限流和服务出错只歇一两分钟，额度用完、钥匙无效歇半小时；旧记录照常认，报错说大概多久',async t=>{
  const {sql,db,env,post,list,rests,clear}=setup(t);
  await post('import',{keys:[key('openai')]});
  const cases=[
    [429,{},{error:{code:'rate_limit_exceeded'}},'busy',1,2],
    [429,{'Retry-After':'240'},{},'busy',3.9,4],
    [429,{'Retry-After':'86400'},{},'busy',9.9,10],
    [503,{},{},'busy',1,2],
    [429,{},{error:{status:'RESOURCE_EXHAUSTED',details:[{retryDelay:'37s'}]}},'busy',0.5,0.7],
    [429,{},{error:{status:'RESOURCE_EXHAUSTED',details:[{violations:[{quotaId:'GenerateRequestsPerDayPerProject'}]}]}},'quota',29,30],
    [429,{},{error:{code:'insufficient_quota'}},'quota',29,30],
    [402,{},{},'quota',29,30],
    [401,{},{error:{code:'invalid_api_key'}},'invalid',29,30],
    [400,{},{error:{status:'INVALID_ARGUMENT',details:[{reason:'API_KEY_INVALID'}]}},'invalid',29,30],
    [403,{},{error:{code:'unsupported_country_region_territory'}},'denied',1,2],
    [401,{},{error:{code:'missing_scope'}},'denied',1,2],
  ];
  for(const [status,headers,body,reason,low,high] of cases) {
    clear();
    const failed=withKeys(db,env,'text',()=>checkedFetch(async()=>Response.json(body,{status,headers}),'https://mock.invalid',{}));
    await assert.rejects(failed,error=>error.code==='AI_KEYS_UNAVAILABLE'&&error.status===503&&
      (['invalid','denied'].includes(reason)?/在设置里/:/约 \d+ 分钟后再试/).test(error.message),status+reason);
    const [row]=rests();assert.equal(row.reason,reason);minutes(row.left,low,high);
    let called=0;await assert.rejects(withKeys(db,env,'text',()=>{called++;}));assert.equal(called,0,'歇着的时候不再打扰这把钥匙');
  }
  // 普通的请求错误不算钥匙的问题。
  clear();
  assert.equal((await checkedFetch(async()=>Response.json({error:{code:'bad'}},{status:400}),'https://mock.invalid',{})).status,400);
  // 旧版本写的记录没有原因：满 30 分钟才到期。
  const [{id}]=await list();
  const old=age=>sql.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .run('ai-cooldown:'+id,'ai-settings','ai-keys.cooldown','ai-cooldown:'+id,'{}',new Date(Date.now()-age).toISOString());
  old(20*60000);await assert.rejects(withKeys(db,env,'text',async()=>({})),/额度不足或服务暂时不可用，约 10 分钟/);
  clear();old(31*60000);assert.deepEqual(await withKeys(db,env,'text',async()=>({ok:1})),{ok:1});
});

test('钥匙无效、没连上、超时都换下一把；次数有上限，等太久不再重来，设置里看得出哪把坏了',async t=>{
  const {db,env,post,list,rests,clear,sql}=setup(t);
  await post('import',{keys:[key('openai'),key('gemini'),compatible()]});
  const [first]=await list();
  const by=answers=>k=>checkedFetch(async()=>{const value=answers[k.type];if(value instanceof Error)throw value;return Response.json({},{status:value});},'https://mock.invalid',{}).then(()=>({used:k.type}));
  assert.deepEqual(await withKeys(db,env,'text',by({openai:401,gemini:200})),{used:'gemini',notice:'已改用 Gemini'});
  assert.equal((await list())[0].state,'invalid');assert.equal((await list())[1].state,undefined);
  assert.doesNotMatch(JSON.stringify(await list()),/ai-cooldown|created_at/);
  clear();
  assert.equal((await withKeys(db,env,'text',by({openai:new TypeError('reset'),gemini:200}))).used,'gemini');
  assert.deepEqual(rests(),[],'没连上不怪钥匙，不用歇');
  // 两把都不行就停，不去试第三把。
  await assert.rejects(withKeys(db,env,'text',by({openai:new TypeError('reset'),gemini:new TypeError('again'),compatible:200})),/again/);
  // 只许试一把的（录音）不换。
  await assert.rejects(withKeys(db,env,'audio',by({openai:new TypeError('reset'),gemini:200}),'openai',1),/reset/);
  await assert.rejects(withKeys(db,env,'text',by({openai:new TypeError('reset'),gemini:200}),'openai',2,{failover:false}),/reset/);
  // 已经等了 40 秒以上，不让人再等一轮。
  const real=Date.now;t.after(()=>{Date.now=real;});
  await assert.rejects(withKeys(db,env,'text',async k=>{const now=real()+60000;Date.now=()=>now;return by({openai:new TypeError('slow'),gemini:200})(k);}),/slow/);
  Date.now=real;
  // 真正的文字调用也一样：第一把没连上，第二把答上来。
  const hosts=[];
  env.REVIEW_AI_FETCH=async url=>{hosts.push(new URL(url).hostname);if(url.includes('openai'))throw new TypeError('reset');
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'好'}]}}]});};
  const answer=await runReviewAi(db,env.DAILY_NOTES_OWNER_ID,env,'todo',{},choice=>askOpenAi({env,...choice,system:'',user:'',maxTokens:9}));
  assert.equal(answer.text,'好');assert.deepEqual(hosts,['api.openai.com','generativelanguage.googleapis.com']);
  // 无效的钥匙歇满后再次能用，标记就消失。
  await assert.rejects(withKeys(db,env,'text',by({openai:401}),'openai',1));
  sql.exec("UPDATE matrix_audit SET created_at='2020-01-01T00:00:00.000Z' WHERE action='ai-keys.cooldown'");
  assert.equal((await list()).find(k=>k.id===first.id).state,'invalid');
  await withKeys(db,env,'text',by({openai:200}));assert.equal((await list())[0].state,undefined);
});

test('点名选的模型先用对得上的钥匙，记录写实际用到的模型；没点名的照钥匙顺序',async t=>{
  const {db,env,post,settings,sql,owner}=setup(t);
  await post('import',{keys:[key('openai'),key('gemini'),compatible()]});
  const blank=Object.fromEntries(['weekly','titles','benchmarks','diagnosis','body','todo','recording'].map(name=>[name,{model:'',effort:''}]));
  const run=async(fail={})=>{
    const used=[];
    const result=await runReviewAi(db,owner,env,'todo',{},async choice=>{
      used.push([choice.type,choice.model]);
      await checkedFetch(async()=>new Response(null,{status:fail[choice.type]||200}),'https://mock.invalid',{});
      return {text:'x'};
    }).catch(error=>error);
    const log=sql.prepare("SELECT detail_json FROM matrix_audit WHERE action='review-ai.run' ORDER BY rowid DESC LIMIT 1").get();
    sql.exec("DELETE FROM matrix_audit WHERE action IN ('ai-keys.cooldown','review-ai.settings')");
    return {used,result,log:JSON.parse(log.detail_json)};
  };
  const none=await run();assert.deepEqual(none.used,[['openai','gpt-4o-mini']]);assert.equal(none.log.model,'gpt-4o-mini');
  settings({daily_limit:30,features:{...blank,todo:{model:'gemini-3.1-flash-lite',effort:''}}});
  const gemini=await run();assert.deepEqual(gemini.used,[['gemini','gemini-3.1-flash-lite']]);assert.equal(gemini.log.model,'gemini-3.1-flash-lite');
  assert.equal(gemini.result.notice,undefined);
  settings({daily_limit:30,features:{...blank,todo:{model:'deepseek-chat',effort:''}}});
  const other=await run({compatible:429});
  assert.deepEqual(other.used,[['compatible','deepseek-chat'],['openai','gpt-4o-mini']],'兼容服务的模型名不会发给 OpenAI');
  assert.equal(other.log.model,'gpt-4o-mini');assert.equal(other.result.model,'gpt-4o-mini');
  settings({daily_limit:30,features:{...blank,todo:{model:'gemini-3.1-flash-lite',effort:''}}});
  const failed=await run({gemini:503,openai:503});
  assert.equal(failed.log.status,'failed');assert.equal(failed.log.model,'gpt-4o-mini');assert.match(failed.log.message,/再试一次/,'还有一把没试过');
});

test('兼容服务的报错说得出原因',async()=>{
  const ask=answer=>askOpenAi({env:{REVIEW_AI_FETCH:async()=>{if(answer instanceof Error)throw answer;return answer;}},key:'k'.repeat(20),model:'m',baseUrl:'https://api.deepseek.com/v1',system:'',user:'',maxTokens:9});
  await assert.rejects(ask(new Response('',{status:404})),/接口地址和模型名/);
  await assert.rejects(ask(new Response('{}',{status:400})),/检查模型名/);
  await assert.rejects(ask(new Response('<html>')),/读不懂/);
  await assert.rejects(ask(Response.json({choices:[{finish_reason:'length',message:{content:''}}]})),/截断/);
  await assert.rejects(ask(Response.json({choices:[]})),/没有返回可用内容/);
  await assert.rejects(ask(new TypeError('dns')),error=>/连不上兼容服务/.test(error.message)&&error.status===504&&error.aiNext);
  await assert.rejects(ask(Object.assign(new Error('t'),{name:'TimeoutError'})),/等太久/);
  assert.equal((await ask(Response.json({choices:[{message:{content:' 好 '}}]}))).text,'好');
});

test('内容报告没连上时只发一次；钥匙不对仍按验证失败报告',async t=>{
  const {db,env,post}=setup(t);
  await post('import',{keys:[key('openai'),key('gemini')]});
  let calls=0;
  const init={method:'POST',headers:{},body:JSON.stringify({input:'x',max_output_tokens:9})};
  await assert.rejects(reviewTransport(db,env,async()=>{calls++;throw new TypeError('reset');})('https://api.openai.com/v1/responses',init),/reset/);
  assert.equal(calls,1);
  assert.equal((await reviewTransport(db,env,async()=>new Response('',{status:401}))('https://api.openai.com/v1/responses',init)).status,401);
  assert.equal((await reviewTransport(db,env,async()=>assert.fail('两把都歇着'))('https://api.openai.com/v1/responses',init)).status,401);
});

test('测试钥匙只读元数据，分得清几种情况，回答和记录里都没有钥匙；要登录和同源',async t=>{
  const {db,env,post,list,rests,clear,headers,sql}=setup(t);
  const secrets=[key('openai'),key('gemini'),compatible(),compatible({baseUrl:'https://openrouter.ai/api/v1',model:'any/model'})];
  await post('import',{keys:secrets});
  const [openai,gemini,deepseek,router]=await list();
  const seen=[];let answer;
  env.REVIEW_AI_FETCH=async(url,init)=>{seen.push({url,method:init.method,auth:init.headers.Authorization||init.headers['x-goog-api-key']});return answer(url,init);};
  const state=async(id,reply)=>{answer=reply;const data=await post('test',{id});
    for(const secret of secrets)assert.ok(!JSON.stringify(data).includes(secret.key));return data.test.state;};
  assert.equal(await state(openai.id,()=>Response.json({data:[]})),'ok');
  assert.deepEqual(seen.at(-1),{url:'https://api.openai.com/v1/models',method:'GET',auth:'Bearer '+secrets[0].key});
  assert.equal(await state(gemini.id,()=>Response.json({error:{status:'INVALID_ARGUMENT',details:[{reason:'API_KEY_INVALID'}]}},{status:400})),'invalid');
  assert.match(seen.at(-1).url,/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\?pageSize=1$/);
  assert.equal((await list())[1].state,'invalid');
  assert.equal(await state(gemini.id,()=>Response.json({models:[]})),'ok');assert.equal((await list())[1].state,undefined);
  assert.equal(await state(openai.id,()=>Response.json({error:{code:'insufficient_quota'}},{status:429})),'quota');
  const topped=await (answer=()=>Response.json({data:[]}),post('test',{id:openai.id}));
  assert.equal(topped.test.state,'quota');assert.match(topped.test.message,/钥匙有效/);assert.equal((await list())[0].state,undefined,'充值后马上能再试');
  assert.equal(rests().length,1,'用成了才算恢复');clear();
  assert.equal(await state(openai.id,()=>Response.json({error:{message:'Missing scopes: api.model.read'}},{status:403})),'ok');
  assert.equal(await state(openai.id,()=>new Response('',{status:403})),'denied');
  assert.equal(await state(openai.id,()=>{throw new TypeError('dns');}),'unreachable');
  assert.equal(await state(openai.id,()=>{throw Object.assign(new Error('t'),{name:'TimeoutError'});}),'timeout');
  assert.equal(await state(openai.id,()=>new Response('',{status:500})),'busy');
  assert.equal(await state(deepseek.id,(url,init)=>init.headers.Authorization?Response.json({data:[]}):new Response('',{status:401})),'ok');
  assert.equal(await state(deepseek.id,()=>Response.json({data:[]})),'unknown','不带钥匙也能看的列表说明不了钥匙');
  assert.equal(await state(deepseek.id,()=>new Response('',{status:404})),'unknown');
  assert.equal(await state(router.id,()=>Response.json({data:{limit_remaining:0}})),'quota');
  assert.equal(seen.at(-1).url,'https://openrouter.ai/api/v1/key');
  assert.equal(await state(router.id,()=>Response.json({data:{limit_remaining:null}})),'quota','刚才额度不足，如实说');
  assert.equal(await state(router.id,()=>Response.json({data:{limit_remaining:3}})),'ok','这家查得到剩多少');
  assert.ok(seen.every(call=>call.method==='GET'));
  clear();const before=seen.length;
  await assert.rejects(post('test',{id:'other'}),error=>error.code==='KEY_CHANGED');
  await assert.rejects(post('test',{type:'openai'}),error=>error.code==='KEY_CHANGED','有自己的钥匙时，内置的不测');
  await assert.rejects(post('test',{id:openai.id},{...headers,'X-CSRF-Token':'wrong'}),error=>error.status===403);
  await assert.rejects(post('test',{id:openai.id},{...headers,Origin:'https://evil.example'}),error=>error.status===403);
  await assert.rejects(post('test',{id:openai.id},{Origin:'http://localhost'}),error=>error.status===401);
  assert.equal(seen.length,before);
  for(const row of sql.prepare('SELECT detail_json FROM matrix_audit').all())for(const secret of secrets)assert.ok(!row.detail_json.includes(secret.key));
});

test('内置钥匙按类型测试，不给出编号',async t=>{
  const {env,post}=setup(t);
  env.OPENAI_API_KEY=randomBytes(24).toString('hex');env.REVIEW_AI_FETCH=async()=>Response.json({data:[]});
  const data=await post('test',{type:'openai'});
  assert.deepEqual(data.test,{id:null,type:'openai',state:'ok',message:'正常'});assert.doesNotMatch(JSON.stringify(data),/env-/);
});

const OFFER='v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
test('实时字幕失败不连累其他功能；钥匙不对或没连上会换下一把；常用词带进去',async t=>{
  const {db,env,origin,headers,post,settings,rests}=setup(t);
  const keys=[key('openai'),key('openai')];
  await post('import',{keys});
  settings({daily_limit:30,features:{},vocabulary:'小黑、观鸟'});
  const call=()=>handleSpeechRealtime(db,new Request(origin+'/speech/realtime',{method:'POST',headers:{...headers,'Content-Type':'application/sdp'},body:OFFER}),env,origin);
  const sent=[];
  const answer=first=>async(url,init)=>{
    sent.push({auth:init.headers.Authorization,body:init.body});
    if(init.headers.Authorization==='Bearer '+keys[0].key)return first();
    return url.endsWith('client_secrets')?Response.json({value:'ek_synthetic_value'}):new Response(OFFER,{status:201});
  };
  env.SPEECH_FETCH=answer(()=>{throw new TypeError('reset');});
  assert.equal((await call()).status,201);assert.deepEqual(rests(),[]);
  assert.match(JSON.parse(sent[0].body).session.audio.input.transcription.prompt,/小黑、观鸟/);
  env.SPEECH_FETCH=answer(()=>new Response('',{status:500}));
  assert.equal((await call()).status,201);
  assert.match(rests()[0].id,/^ai-cooldown:realtime:/);
  assert.equal((await withKeys(db,env,'text',async k=>({used:k.key}))).used,keys[0].key,'文字功能照样先用第一把');
});

test('短语音：Google 没转成就用自己的钥匙再转一次，仍不行才报 Google 的原因；常用词按各家的方式带上，时长记到本月',async t=>{
  clearSpeechTokenCache();
  const {db,env,origin,headers,settings}=setup(t);
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  env.GCP_SPEECH_SERVICE_ACCOUNT=JSON.stringify({project_id:'p',private_key:privateKey,client_email:'x@example.invalid',token_uri:'https://oauth2.googleapis.com/token'});
  env.OPENAI_API_KEY=randomBytes(24).toString('hex');
  const google=[],files=[];let googleAnswer,fileAnswer=()=>Response.json({text:'约小黑见面'});
  env.SPEECH_FETCH=async(url,init)=>{
    if(url.includes('oauth2'))return Response.json({access_token:'t',expires_in:3600});
    if(url.includes('speech.googleapis')){google.push(JSON.parse(init.body));return googleAnswer();}
    files.push(init.body);return fileAnswer();
  };
  const send=(type='audio/webm',duration='30000')=>handleSpeechTranscribe(db,new Request(origin+'/speech/transcribe',{method:'POST',body:'audio',
    headers:{...headers,'Content-Type':type,'X-Audio-Duration-Ms':duration}}),env,origin).then(r=>r.json());
  googleAnswer=()=>Response.json({results:[{alternatives:[{transcript:'你好'}]}]});
  assert.equal((await send()).data.text,'你好');assert.equal(files.length,0);assert.equal(google[0].config.adaptation,undefined);
  googleAnswer=()=>new Response('',{status:503});
  assert.deepEqual((await send()).data,{text:'约小黑见面',model:'gpt-4o-transcribe'});assert.equal(files.length,1);
  assert.equal((await transcribedMinutes(db)).minutes,1);
  fileAnswer=()=>new Response('',{status:500});
  await assert.rejects(send(),error=>error.code==='SPEECH_UPSTREAM_ERROR'&&/HTTP 503/.test(error.message));assert.equal(files.length,2);
  await assert.rejects(send('audio/aac'),/HTTP 503/);assert.equal(files.length,2);
  fileAnswer=()=>Response.json({text:'谢谢观看！'});
  await assert.rejects(send(),/HTTP 503/,'没说话时的片尾套话不写进碎碎念，原声留着重试');
  // 常用词：Google 不收就去掉再试一次。
  settings({daily_limit:30,features:{},vocabulary:'小黑\n观鸟，小黑'});
  let refused=true;googleAnswer=()=>refused?(refused=false,new Response('',{status:400})):Response.json({results:[{alternatives:[{transcript:'去观鸟'}]}]});
  assert.equal((await send()).data.text,'去观鸟');
  assert.deepEqual(google.at(-2).config.adaptation,{phraseSets:[{inlinePhraseSet:{phrases:[{value:'小黑'},{value:'观鸟'}]}}]});
  assert.equal(google.at(-1).config.adaptation,undefined);
});

test('常用词拆成词、去掉标点，照抄出来的不算话',async t=>{
  assert.deepEqual(vocabularyWords('小黑、「观鸟」, <b>x</b>\n'+'长'.repeat(31)+'；小黑'),['小黑','观鸟','bx/b']);
  assert.equal(wordsLine([]),'');assert.ok(vocabularyWords(Array.from({length:200},(_,i)=>'词'+i).join('、')).length<=60);
  const {db,env,settings}=setup(t);env.OPENAI_API_KEY=randomBytes(24).toString('hex');
  settings({daily_limit:30,features:{},vocabulary:'小黑、观鸟协会、湿地公园'});
  let body,reply='小黑、观鸟协会、湿地公园。';
  const send=()=>transcribeAudio(db,env,new Uint8Array([1,2]),async(url,init)=>{body=await new Response(init.body).text();return Response.json({text:reply});},undefined,{recordingType:'audio/webm'});
  assert.equal((await send()).text,'');assert.match(body,/name="prompt"\r\n\r\n可能出现的词.*小黑、观鸟协会/);
  reply='明天和小黑去湿地公园';assert.equal((await send()).text,reply);
  // 本人真的只说了一个常用词，不能当成照抄丢掉；连说明一起照抄的才算。
  settings({daily_limit:30,features:{},vocabulary:'好多鱼工作台、小黑'});
  const short=()=>transcribeAudio(db,env,new Blob(['x'],{type:'audio/webm'}),async()=>Response.json({text:reply}));
  for(const said of ['好多鱼工作台','好多鱼工作台，小黑。'])
    for(const run of [send,short]){reply=said;assert.equal((await run()).text,said);}
  for(const echo of ['可能出现的词（只用来核对写法，没听到就不写）：好多鱼工作台、小黑。','只用来核对写法，没听到就不写'])
    for(const run of [send,short]){reply=echo;assert.equal((await run()).text,'');}
});

test('GET /note-suggest 只说开没开，不问 AI',async t=>{
  const {db,env,origin,headers,settings}=setup(t);
  env.REVIEW_AI_FETCH=async()=>assert.fail('不该问 AI');
  const enabled=async()=>(await (await handleNoteSuggest(db,new Request(origin+'/note-suggest',{headers}),env,origin)).json()).data.enabled;
  assert.equal(await enabled(),false);
  env.OPENAI_API_KEY=randomBytes(24).toString('hex');assert.equal(await enabled(),true);
  settings({daily_limit:30,features:{todo:{model:'off',effort:''}}});assert.equal(await enabled(),false);
  await assert.rejects(handleNoteSuggest(db,new Request(origin+'/note-suggest'),env,origin),error=>error.status===401);
});
