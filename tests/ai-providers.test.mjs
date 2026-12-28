import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {digest,csrfFor} from '../src/security.mjs';
import {handleAiKeys,withKeys,checkedFetch} from '../src/ai-keys.mjs';
import {handleAiProviders} from '../src/ai-providers.mjs';
import {accountView,audioSeconds,estimatedMicros,modelPrice,usageSince} from '../src/ai-usage.mjs';
import {currentPeriod} from '../src/ai-provider-settings.mjs';
import {askOpenAi,runReviewAi,reviewAiSettings,handleReviewAi} from '../src/review-ai.mjs';
import {transcribeAudio} from '../src/ai-transcribe.mjs';
import {handleSpeechRealtime} from '../src/speech-realtime.mjs';
import {handleBodySummary,bodySummaryWeeks} from '../src/body-summary.mjs';
import {handleTodoParse} from '../src/todo-parse.mjs';
import {handleTodoCommand} from '../src/todo-assist.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';
import {reviewTransport} from '../src/review-key-transport.mjs';
import {storeFor} from '../src/storage.mjs';

// 全部是合成钥匙和合成回答，不连任何服务商。
function setup(t,{empty=false}={}) {
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
  for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())
    for(const stmt of readFileSync(new URL('../drizzle/'+name,import.meta.url),
      'utf8').split('--> statement-breakpoint').map(x=>x.trim()).filter(Boolean))sql.exec(stmt);
  const db={prepare(text){let values=[];return {bind(...v){values=v;return this},async first(){return sql.prepare(text).get(...values)||null},
    async all(){return {results:sql.prepare(text).all(...values)}},async run(){
      // 和真 D1 一样，查询放进 batch 也会带回行。
      return /^\s*SELECT/i.test(text)?this.all():{meta:{changes:Number(sql.prepare(text).run(...values).changes)}}}}},
  async batch(statements){sql.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');
  return out}catch(e){sql.exec('ROLLBACK');throw e}}};
  const owner=randomUUID(),origin='http://localhost',stamp=new Date().toISOString(),token=randomBytes(32).toString('hex');
  if(!empty) {
    sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner,'synthetic','hash',stamp);
    sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(token),owner,
      new Date(Date.now()+86400000).toISOString());
    sql.exec('INSERT INTO matrix_control(id,revision,initialized) VALUES(1,1,1)');
  }
  const env={DAILY_NOTES_OWNER_ID:owner,AI_KEYS_ENCRYPTION_SECRET:randomBytes(32).toString('hex')};
  const headers={Origin:origin,Cookie:'matrix_session='+token,'X-CSRF-Token':csrfFor(token)};
  const send=async(handler,method,path,body,extra=headers)=>(await (await handler(db,new Request(origin+path,{method,
    headers:{...extra,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}),path.split('?')[0],env,origin)).json()).data;
  const api=(method,path,body,extra)=>send(handleAiProviders,method,'/ai-providers'+path,body,extra);
  const old=(method,path,body)=>send(handleAiKeys,method,'/ai-keys'+path,body);
  const save=async patch=>api('PUT','/settings',{expected_version:(await api('GET','')).version,...patch});
  const calls=[],answer={};
  env.REVIEW_AI_FETCH=async(url,init)=>{
    const type=/anthropic/.test(url)?'claude':/googleapis/.test(url)?'gemini':/openai/.test(url)?'openai':'compatible';
    calls.push({type,url,init,headers:new Headers(init.headers)});
    const reply=answer[type]?.(url,init,calls.length);if(reply)return reply;
    if(type==='claude')return claude('好');
    if(type==='gemini')return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'好'}]}}],usageMetadata:{promptTokenCount:1000,
      candidatesTokenCount:100}});
    if(url.endsWith('/transcriptions'))return Response.json({text:'明天取快递'});
    if(type==='compatible')return Response.json({choices:[{message:{content:'好'}}],usage:{prompt_tokens:10,completion_tokens:5}});
    return Response.json({status:'completed',usage:{input_tokens:1000,output_tokens:100},output:[{type:'message',content:[{type:'output_text',text:'好'}]}]});
  };
  const run=(feature='todo')=>runReviewAi(db,owner,env,feature,{},choice=>askOpenAi({env,type:choice.type,baseUrl:choice.baseUrl,key:choice.key,
    model:choice.model,effort:choice.effort,system:'说明',user:'内容',maxTokens:500}));
  const used=async work=>{const from=calls.length;const result=await work().catch(error=>error);return {types:calls.slice(from).map(call=>call.type),result};};
  const age=()=>sql.exec("UPDATE matrix_audit SET created_at='2020-01-01T00:00:00.000Z' WHERE action='ai-keys.cooldown'");
  const add=async(...names)=>{const made={};for(const provider of names){made[provider]=randomBytes(24).toString('hex');
    await api('POST','/keys/add',{provider,key:made[provider],note:provider+' 备注',
      ...(provider==='compatible'?{baseUrl:'https://api.deepseek.com/v1',model:'deepseek-chat'}:{})});}
  return made;};
  return {sql,db,env,origin,headers,owner,token,api,old,save,calls,answer,run,used,age,add};
}
const claude=(text,extra={})=>Response.json({type:'message',content:[{type:'thinking',thinking:'…'},{type:'text',text}],stop_reason:'end_turn',
  usage:{input_tokens:1000,output_tokens:100},...extra});
const problem=(status,type,details)=>()=>Response.json({type:'error',error:{type,message:'credit balance quota 余额不足 insufficient_quota',
  ...(details?{details}:{})}},{status});
const list=(...names)=>({providers:names.map(name=>({provider:name,model:''})),effort:''});
const feature=(view,id)=>view.features.find(item=>item.id===id);
const provider=(view,id)=>view.providers.find(item=>item.id===id);

test('加了 Claude 钥匙不会自己开始用；旧接口的形状不变，也看不到它；两份钥匙分开加密',async t=>{
  const {sql,api,old,add,run,used,calls}=setup(t);
  const made=await add('openai','gemini','claude');
  const legacy=await old('GET','');
  assert.deepEqual(Object.keys(legacy).sort(),['defaultProviders','keys','serverDefaultOpenAi']);
  assert.deepEqual(legacy.keys.map(key=>[key.type,Object.keys(key).sort()]),[['openai',['id','last4','note','type']],['gemini',['id','last4','note','type']]]);
  const imported=await old('POST','/import',{keys:[{type:'gemini',note:'桌面端',key:randomBytes(24).toString('hex')}]});
  assert.deepEqual(imported.keys.map(key=>key.type),['openai','gemini','gemini']);
  await assert.rejects(old('POST','/import',{keys:[{type:'claude',note:'',key:made.claude}]}),error=>error.code==='INVALID_KEY');
  const id=provider(await api('GET',''),'claude').keys[0].id;
  await assert.rejects(old('POST','/delete',{id}),error=>error.code==='KEY_CHANGED');
  const rows=Object.fromEntries(sql.prepare("SELECT id,detail_json FROM matrix_audit WHERE id LIKE 'ai-credential%'").all().map(row=>[row.id,row.detail_json]));
  assert.deepEqual(Object.keys(rows).sort(),['ai-credential-claude-v1','ai-credential-list-v1']);
  assert.deepEqual((await used(()=>run())).types,['openai']);
  assert.ok(!calls.some(call=>call.type==='claude'));
  const shown=JSON.stringify(await api('GET',''));
  for(const secret of Object.values(made)){assert.ok(!shown.includes(secret));
  for(const row of sql.prepare('SELECT detail_json FROM matrix_audit').all())assert.ok(!row.detail_json.includes(secret));}
});

test('页面读到的默认样子：照原来的钥匙顺序，每个功能能不能选、为什么不能选',async t=>{
  const {api,add,save}=setup(t);
  await add('openai','gemini','claude');
  const view=await api('GET','');
  assert.equal(view.version,0);
  assert.deepEqual(view.providers.map(item=>[item.id,item.state,item.state_text]),[['openai','ok','可用'],['claude','ok','可用'],['gemini','ok','可用']]);
  assert.deepEqual(view.features.map(item=>item.id),['realtime','transcribe','todo','recording','diary','body','diagnosis']);
  assert.deepEqual(view.features.filter(item=>item.live).map(item=>item.id),['realtime','transcribe','todo','recording','diary','body'],'没有入口的功能不列出来');
  const todo=feature(view,'todo');
  assert.deepEqual([todo.custom,todo.off,todo.providers.map(item=>[item.provider,item.effective_model]),todo.now],
    [false,false,[['openai','gpt-4o-mini'],['gemini','gemini-3.1-flash-lite'],['claude','claude-opus-5-6']],{provider:'openai',model:'gpt-4o-mini',effort:''}]);
  const speech=feature(view,'transcribe');
  assert.deepEqual(speech.providers.map(item=>item.provider),['openai','gemini'],'Claude 听不了语音，不当它的备用');
  assert.deepEqual(speech.now,{provider:'openai',model:'gpt-4o-transcribe',effort:''});
  assert.deepEqual(speech.choices.filter(item=>!item.allowed).map(item=>[item.provider,item.reason]),[['claude','Claude 不支持语音输入'],
    ['compatible','这类服务只用来处理文字']]);
  const live=feature(view,'realtime');
  assert.equal(live.fixed,true);assert.equal(live.now.model,'gpt-4o-mini-transcribe');
  assert.deepEqual(live.choices.filter(item=>item.allowed).map(item=>item.provider),['openai']);
  assert.equal(feature(view,'diagnosis').live,false);assert.ok(view.info.some(item=>item.id==='widget'));
  for(const [routes,words] of [[{realtime:list('openai')},/只能用 OpenAI/],[{transcribe:list('claude')},/不支持语音/],[{todo:list()},/至少选一家/],
    [{todo:list('openai','openai')},/只能选一次/],[{weekly:list('openai')},/没有这个功能/],[{todo:{providers:[{provider:'openai',model:'claude-opus-5-6'}]}},/不能用这个模型/],
    [{todo:{providers:[{provider:'claude',model:'gpt-6-luna'}]}},/不能用这个模型/],[{transcribe:{providers:[{provider:'openai',model:'gpt-6-luna'}]}},/不能用这个模型/],
    [{transcribe:{...list('openai'),effort:'low'}},/强度/]])
    await assert.rejects(save({routes}),error=>error.status===400&&words.test(error.message),JSON.stringify(routes));
  assert.equal((await api('GET','')).version,0);
});

test('Claude 的请求照文档写，回答和各种停法都认得',async t=>{
  const {add,save,run,used,calls,answer,sql,db,api}=setup(t);
  const made=await add('claude','openai');
  await save({routes:{todo:list('claude'),recording:{providers:[{provider:'claude',model:'claude-sonnet-5-6'}],effort:'high'},body:list('claude')}});
  const {result}=await used(()=>run());
  assert.deepEqual([result.text,result.model,result.effort],['好','claude-opus-5-6','low']);
  const {url,init,headers}=calls.at(-1);
  assert.equal(url,'https://api.anthropic.com/v1/messages');assert.equal(init.redirect,'manual');
  assert.equal(headers.get('x-api-key'),made.claude);assert.equal(headers.get('anthropic-version'),'2026-10-21');assert.equal(headers.get('authorization'),
    null);
  assert.deepEqual(JSON.parse(init.body),{model:'claude-opus-5-6',max_tokens:4096,system:'说明',messages:[{role:'user',content:'内容'}],
    output_config:{effort:'low'}});
  await run('recording');assert.equal(JSON.parse(calls.at(-1).init.body).output_config.effort,'high');assert.equal(JSON.parse(calls.at(-1).init.body).model,
    'claude-sonnet-5-6');
  await run('body');assert.equal(JSON.parse(calls.at(-1).init.body).output_config.effort,'medium');
  // 截断：算失败，不再花第二份钱，用掉的 token 照记。
  await save({routes:{todo:list('claude','openai')}});
  const before=(await usageSince(storeFor(db),'2020-01')).reduce((sum,row)=>sum+row.c,0);
  answer.claude=()=>claude('半句',{stop_reason:'max_tokens'});
  let step=await used(()=>run());assert.deepEqual(step.types,['claude']);assert.equal(step.result.code,'REVIEW_AI_INCOMPLETE');
  assert.equal((await usageSince(storeFor(db),'2020-01')).reduce((sum,row)=>sum+row.c,0),before+1);
  // 不肯回答、不收请求（也可能是到了自己设的花费上限）：换下一家，不怪钥匙，也不当成 Claude 出了故障。
  answer.claude=()=>claude('',{stop_reason:'refusal'});
  step=await used(()=>run());assert.deepEqual(step.types,['claude','openai']);assert.equal(step.result.notice,'Claude 没有回答这次内容，已改用 OpenAI');
  answer.claude=problem(400,'invalid_request_error');
  step=await used(()=>run());assert.deepEqual(step.types,['claude','openai'],'这几个模型都认强度，不用去掉再试');
  assert.equal(step.result.notice,'Claude 没接受这次请求，已改用 OpenAI');assert.equal((await api('GET','/notices')).notices.length,0);
  await save({routes:{todo:{providers:[{provider:'claude',model:'claude-next'},{provider:'openai',model:''}],effort:''}}});
  assert.deepEqual((await used(()=>run())).types,['claude','claude','openai'],'不认识的模型去掉强度再试一次');
  assert.equal(sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='ai-keys.cooldown'").get().n,0);
});

test('Claude 的报错只看状态码和类型，不看那句话',async t=>{
  const {add,save,run,used,answer,api,sql}=setup(t);
  await add('claude','openai');await save({routes:{todo:list('claude','openai')}});
  for(const [reply,state,text] of [[problem(401,'authentication_error'),'invalid','钥匙无效'],[problem(402,'billing_error'),'quota','额度用完，约 30 分钟后再试'],
    [problem(403,'permission_error'),'denied','钥匙没有权限，约 2 分钟后再试'],[problem(429,'rate_limit_error'),'busy','暂时限流，约 2 分钟后再试'],
    [problem(429,'rate_limit_error',{error_code:'enforced_spend_limit_reached'}),'quota','额度用完，约 30 分钟后再试'],
    [problem(500,'api_error'),'busy','暂时限流，约 2 分钟后再试'],[problem(529,'overloaded_error'),'busy','暂时限流，约 2 分钟后再试']]) {
    sql.exec("DELETE FROM matrix_audit WHERE action='ai-keys.cooldown'");answer.claude=reply;
    assert.deepEqual((await used(()=>run())).types,['claude','openai']);
    const card=provider(await api('GET',''),'claude');
    assert.deepEqual([card.state,card.state_text,card.exhausted],[state,text,state==='quota']);
  }
});

test('Claude 额度用完改用 OpenAI：只说一次，运行记录写真正用的那家，恢复后回到 Claude，再出事再说',async t=>{
  const {add,save,run,used,answer,api,age,env,sql}=setup(t);
  const toasts=[];env.onAiFallback=name=>toasts.push(name);
  await add('claude','openai');await save({routes:{todo:list('claude','openai')}});
  answer.claude=problem(402,'billing_error');
  let step=await used(()=>run());
  assert.deepEqual(step.types,['claude','openai']);assert.equal(step.result.notice,'Claude 额度已用完，已改用 OpenAI');
  step=await used(()=>run());assert.deepEqual(step.types,['openai'],'歇着的时候不再打扰 Claude');
  assert.deepEqual(toasts,['openai'],'弹一次就够');
  let {notices}=await api('GET','/notices');
  assert.deepEqual(notices.map(item=>[item.text,item.from,item.to,item.reason,item.feature]),[['Claude 额度已用完，已改用 OpenAI','claude','openai','quota','todo']]);
  assert.deepEqual((await api('POST','/notices/seen',{ids:[notices[0].id]})).notices,[]);
  const log=JSON.parse(sql.prepare("SELECT detail_json FROM matrix_audit WHERE action='review-ai.run' ORDER BY rowid DESC LIMIT 1").get().detail_json);
  assert.deepEqual([log.provider,log.model,log.status,log.notice],['openai','gpt-4o-mini','succeeded','Claude 额度已用完，已改用 OpenAI']);
  // 还没恢复：再试一次仍不行，不重复提醒。
  age();assert.equal(provider(await api('GET',''),'claude').state_text,'额度用完，下次用时会再试');
  assert.deepEqual((await used(()=>run())).types,['claude','openai']);assert.equal((await api('GET','/notices')).notices.length,0);
  age();delete answer.claude;
  assert.deepEqual((await used(()=>run())).types,['claude']);assert.equal(provider(await api('GET',''),'claude').state,'ok');
  answer.claude=problem(402,'billing_error');await run();
  assert.equal((await api('GET','/notices')).notices.length,1);assert.equal(toasts.length,2);
  // 限流来来回回，六小时内只说一次。
  sql.exec("DELETE FROM matrix_audit WHERE action IN ('ai-keys.cooldown','ai-providers.notices')");
  for(let i=0;i<3;i++){answer.claude=problem(529,'overloaded_error');await run();age();delete answer.claude;await run();}
  assert.equal((await api('GET','/notices')).notices.length,1);
});

test('全都用不了时说清每一家，什么都没生成；没钥匙的也说清',async t=>{
  const {add,save,run,used,answer,api}=setup(t);
  await save({routes:{recording:list('claude','openai')}});
  assert.match((await used(()=>run('recording'))).result.message,/选中的服务还没有钥匙/);
  await add('claude','openai','gemini');
  answer.claude=problem(402,'billing_error');answer.openai=()=>Response.json({error:{code:'insufficient_quota'}},{status:429});
  const {types,result}=await used(()=>run('recording'));
  assert.deepEqual(types,['claude','openai'],'主人没选 Gemini，就不用它');
  assert.equal(result.status,503);assert.equal(result.code,'AI_KEYS_UNAVAILABLE');assert.equal(result.exhausted,true);
  assert.equal(result.message,'Claude 额度已用完，OpenAI 额度已用完。录音和文字都还在，约 30 分钟后再试');
  assert.equal((await api('GET','/notices')).notices.length,0,'没有换成，就不说换了');
});

test('录音转文字：选的那家和模型真的用上；分段请求被当场拒绝才换一家，没连上不重发；时间不超总时限',async t=>{
  const {db,env,add,save,calls,used,answer,age}=setup(t);
  await add('openai','gemini');
  const segment=()=>transcribeAudio(db,env,new Uint8Array([1,2]),env.REVIEW_AI_FETCH,undefined,{recordingType:'audio/webm',seconds:60});
  assert.deepEqual((await used(segment)).types,['openai']);
  await save({routes:{transcribe:{providers:[{provider:'gemini',model:'gemini-3.1-flash-lite'},{provider:'openai',model:'gpt-4o-mini-transcribe'}],
    effort:''}}});
  let step=await used(segment);assert.deepEqual(step.types,['gemini']);assert.deepEqual(step.result,{text:'好',model:'gemini-3.1-flash-lite'});
  answer.gemini=()=>new Response('',{status:429});
  step=await used(segment);assert.deepEqual(step.types,['gemini','openai']);
  assert.deepEqual(step.result,{text:'明天取快递',model:'gpt-4o-mini-transcribe',notice:'Gemini 暂时用不了，已改用 OpenAI'});
  assert.match(await new Response(calls.at(-1).init.body).text(),/gpt-4o-mini-transcribe/);
  await save({routes:{transcribe:list('openai','gemini')}});
  answer.openai=()=>{throw new TypeError('reset');};delete answer.gemini;age();
  step=await used(segment);assert.deepEqual(step.types,['openai']);assert.match(step.result.message,/reset/);
  step=await used(segment);assert.deepEqual(step.types,['gemini'],'刚没连上的那家先绕开，重试直接用备用的');
  assert.equal(step.result.notice,'OpenAI 暂时用不了，已改用 Gemini');
  answer.gemini=()=>new Response('',{status:503});await used(segment);
  assert.deepEqual((await used(segment)).types,['openai'],'别家都歇着，就还是用它');
  delete answer.gemini;age();
  // 模型没了：当场拒绝、没花钱，同一次就换。
  answer.openai=()=>Response.json({error:{code:'model_not_found'}},{status:404});
  step=await used(segment);assert.deepEqual(step.types,['openai','gemini']);assert.equal(step.result.notice,'OpenAI 选的模型用不了，已改用 Gemini');
  // 答了却用不上：可能已经花了钱，不发第二份。
  answer.openai=()=>Response.json({});
  step=await used(segment);assert.deepEqual(step.types,['openai']);assert.equal(step.result.code,'SPEECH_UPSTREAM_ERROR');
  // 第一家拖了很久才拒绝：不再让人多等一轮。
  const real=Date.now;t.after(()=>{Date.now=real;});
  answer.openai=()=>{const now=real()+20000;Date.now=()=>now;return new Response('',{status:503});};
  step=await used(segment);Date.now=real;assert.deepEqual(step.types,['openai']);assert.equal(step.result.code,'AI_KEYS_UNAVAILABLE');
});

test('用量按月按天累加，价目不知道的写未计价，记不上也不影响结果',async t=>{
  const {db,env,add,run,save,api,sql}=setup(t);
  await add('openai','claude','compatible');
  await save({routes:{todo:list('claude'),body:list('compatible'),recording:{providers:[{provider:'openai',model:'gpt-6.1-terra'}],effort:''}}});
  await run();await run();await run('body');await run('recording');
  await transcribeAudio(db,env,new Uint8Array([1]),env.REVIEW_AI_FETCH,undefined,{recordingType:'audio/webm',seconds:90});
  await transcribeAudio(db,env,new Uint8Array([1]),env.REVIEW_AI_FETCH,undefined,{recordingType:'audio/webm'});
  const view=await api('GET',''),usage=id=>provider(view,id).account.usage;
  assert.equal(sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='ai-usage.month'").get().n,4,'同一把钥匙同一个模型，一个月一行');
  assert.deepEqual([usage('claude').calls,usage('claude').input_tokens,usage('claude').estimated_usd],[2,2000,0.012]);
  assert.deepEqual([usage('openai').calls,usage('openai').minutes,usage('openai').unpriced_calls,usage('openai').estimated_usd],[3,1.5,0,0.0105],
    '不知道多长的按文件大小估，只算进金额，不当成真的分钟数');
  assert.deepEqual(usage('compatible:api.deepseek.com').models.map(item=>[item.model,item.calls,item.estimated_usd,item.unpriced_calls]),
    [['deepseek-chat',1,null,1]]);
  assert.equal(provider(view,'claude').account.remaining_usd,null,'没填额度只看用量');
  assert.equal(provider(view,'claude').keys[0].usage.calls,2);
  const broken={prepare(text){if(/ai-usage/.test(text)||/json_set/.test(text))throw new Error('synthetic');return db.prepare(text);},batch:x=>db.batch(x)};
  assert.equal((await transcribeAudio(broken,env,new Uint8Array([1]),env.REVIEW_AI_FETCH,undefined,{recordingType:'audio/webm',seconds:9})).text,'明天取快递');
  // 价目。
  assert.equal(modelPrice('openai','no-such-model'),null);assert.deepEqual(modelPrice('claude','claude-opus-5-6'),{input_per_million:4,output_per_million:20});
  assert.equal(estimatedMicros('claude',{model:'claude-haiku-5-5',input_tokens:100000,output_tokens:1000}),10500);
  assert.equal(estimatedMicros('claude',{model:'claude-haiku-5-5',input_tokens:100001,output_tokens:0}),50001);
  assert.equal(estimatedMicros('gemini',{model:'gemini-3.1-flash-lite',input_tokens:1000,audio_tokens:800,output_tokens:0}),450);
  assert.equal(estimatedMicros('compatible',{model:'gpt-6-luna',input_tokens:9}),null);assert.equal(estimatedMicros('openai',{model:'gpt-4o-transcribe'}),null);
  const wav=new Uint8Array(44+32000);wav.set([0x52,0x49,0x46,0x46]);wav.set([0,0x7d,0],28);assert.equal(audioSeconds(wav,'audio/wav'),1);
  assert.equal(audioSeconds(new Uint8Array([0xff,0xfb,0x50,0xc4,...Array(60).fill(0)]),'audio/mpeg',80000),10);assert.equal(audioSeconds(wav,'audio/webm'),
    undefined);
});

test('每月额度、重置日、校准和 20% 提醒',async t=>{
  const at=day=>Date.parse(day+'T04:00:00Z');
  assert.deepEqual(currentPeriod(null,at('2026-12-22')),{start:'2026-12-01',end:'2026-12-31',resets_on:'2027-01-01'});
  assert.deepEqual(currentPeriod(25,at('2026-12-22')),{start:'2026-11-25',end:'2026-12-24',resets_on:'2026-12-25'});
  assert.deepEqual(currentPeriod(31,at('2026-03-15')),{start:'2026-02-28',end:'2026-03-30',resets_on:'2026-03-31'});
  const row=(day,usd,account='claude')=>({account,key:'k',model:'m',day,c:1,i:0,o:0,s:0,u:usd*1e6,n:0});
  const rows=[row('2026-11-20',50),row('2026-12-10',3),row('2026-12-22',2),row('2026-12-22',9,'openai')];
  const view=saved=>accountView('claude',saved&&{quota_usd:null,reset_day:null,cap_usd:null,calibration:null,...saved},rows,at('2026-12-22'));
  assert.deepEqual([view().remaining_usd,view().low],[null,false]);
  assert.deepEqual([view({quota_usd:20}).remaining_usd,view({quota_usd:20}).remaining_percent,view({quota_usd:20}).low],[15,75,false]);
  assert.equal(view({quota_usd:6}).low,true);assert.equal(view({quota_usd:4}).remaining_usd,0);
  // 校准那天已经花掉的 1.5 不再扣。
  const calibration={balance_usd:10,at:'2026-12-22T01:00:00Z',day:'2026-12-22',day_micros:1.5e6};
  assert.equal(view({quota_usd:20,calibration}).remaining_usd,9.5);assert.equal(view({calibration}).remaining_usd,9.5);
  assert.equal(view({calibration:{...calibration,day:'2026-11-20',day_micros:0}}).remaining_usd,0);
  const expired=view({quota_usd:20,calibration:{...calibration,day:'2026-11-20'}});
  assert.equal(expired.remaining_usd,15,'到了重置日，校准作废');assert.equal(expired.calibration.in_use,false);
  const {api,add,save,run}=setup(t);
  await add('claude');await save({routes:{todo:list('claude')},accounts:{claude:{quota_usd:100,reset_day:15,cap_usd:null}}});
  await run();
  let saved=await api('POST','/calibrate',{expected_version:(await api('GET','')).version,account:'claude',balance_usd:1});
  assert.equal(provider(saved,'claude').account.remaining_usd,1);assert.equal(provider(saved,'claude').account.low,true);
  await run();assert.equal(provider(await api('GET',''),'claude').account.remaining_usd,0.994);
  saved=await save({accounts:{claude:{quota_usd:50,reset_day:1,cap_usd:null}}});
  assert.equal(provider(saved,'claude').account.calibration.balance_usd,1,'改额度不丢校准');
  saved=await api('POST','/calibrate',{expected_version:saved.version,account:'claude',balance_usd:null});
  assert.equal(provider(saved,'claude').account.remaining_usd,49.988);
  for(const body of [{account:'claude',balance_usd:-1},{account:'x',balance_usd:1},{account:'claude',balance_usd:'1'}])
    await assert.rejects(api('POST','/calibrate',{expected_version:saved.version,...body}),error=>error.status===400);
  await assert.rejects(save({accounts:{claude:{quota_usd:-1}}}),/每月额度/);await assert.rejects(save({accounts:{claude:{reset_day:32}}}),/重置日/);
});

test('到了主人设的上限就换下一家；没有顺序的功能也守上限；实时字幕没有别家可换就说清楚',async t=>{
  const {db,env,origin,headers,add,save,run,used,api}=setup(t);
  await add('claude','openai','gemini');
  await save({routes:{todo:list('claude','openai')},accounts:{claude:{quota_usd:null,reset_day:1,cap_usd:0.01}}});
  assert.deepEqual((await used(()=>run())).types,['claude']);assert.deepEqual((await used(()=>run())).types,['claude']);
  const {types,result}=await used(()=>run());
  assert.deepEqual(types,['openai']);assert.equal(result.notice,'Claude 到了每月上限，已改用 OpenAI');
  assert.equal(provider(await api('GET',''),'claude').state,'cap');assert.equal(feature(await api('GET',''),'todo').now.provider,'openai');
  await save({accounts:{openai:{quota_usd:null,reset_day:null,cap_usd:0}}});
  assert.equal((await used(()=>run())).result.message,'Claude 到了每月上限，OpenAI 到了每月上限。请到设置的「API 管理」里处理');
  assert.deepEqual((await used(()=>run('body'))).types,['gemini'],'没排过顺序的也不超');
  env.SPEECH_FETCH=async()=>assert.fail('到了上限不该再连');
  await assert.rejects(handleSpeechRealtime(db,new Request(origin+'/speech/realtime',{method:'POST',headers:{...headers,'Content-Type':'application/sdp'},
    body:'v=0\r\n'}),env,origin),
    error=>error.status===503&&/OpenAI 到了每月上限/.test(error.message));
});

test('实时字幕成功后记一次，时长不知道就不计价',async t=>{
  const {db,env,origin,headers,add,api}=setup(t);
  await add('openai');
  env.SPEECH_FETCH=async url=>url.endsWith('client_secrets')?Response.json({value:'ek_synthetic_value'}):new Response('v=0\r\n',{status:201});
  const response=await handleSpeechRealtime(db,new Request(origin+'/speech/realtime',{method:'POST',headers:{...headers,'Content-Type':'application/sdp'},
    body:'v=0\r\n'}),env,origin);
  assert.equal(response.status,201);
  const {usage}=provider(await api('GET',''),'openai').account;
  assert.deepEqual([usage.calls,usage.unpriced_calls,usage.estimated_usd,usage.models[0].model],[1,1,null,'gpt-4o-mini-transcribe']);
});

test('旧页面保存不会冲掉新设置；旧设置里留一份旧代码能用的选择，从不写 Claude 的模型；还原后回到原样',async t=>{
  const {db,env,owner,origin,headers,add,save,run,used,api}=setup(t);
  await add('openai','gemini','claude');
  const put=body=>handleReviewAi({db,request:new Request(origin+'/review/ai/settings',{method:'PUT',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify(body)}),
    route:'/review/ai/settings',env,origin,owner,actorFor:async()=>({}),writeLimit(){} }).then(async response=>(await response.json()).data.settings);
  await put({daily_limit:40,features:{todo:{model:'gemini-3.1-flash-lite',effort:'low'}},vocabulary:'小黑'});
  await save({routes:{todo:{providers:[{provider:'claude',model:''},{provider:'openai',model:'gpt-6-luna'}],effort:'medium'},recording:list('claude')}});
  const mirrored=await reviewAiSettings(db,owner);
  assert.deepEqual([mirrored.features.todo,mirrored.features.recording,mirrored.daily_limit,mirrored.vocabulary],[{model:'gpt-6-luna',effort:'medium'},
    {model:'',effort:''},40,'小黑']);
  // 旧页面只认识旧字段，不带的都留着。
  const kept=await put({daily_limit:50,features:{todo:{model:'gpt-6-luna',effort:'medium'}}});
  assert.equal(kept.vocabulary,'小黑');
  assert.deepEqual((await put({daily_limit:50})).features,kept.features);
  assert.deepEqual((await used(()=>run())).types,['claude']);assert.equal(feature(await api('GET',''),'todo').custom,true);
  await assert.rejects(put({daily_limit:50,features:{todo:{model:'claude-opus-5-6',effort:''}}}),/API 管理/);
  const view=await save({routes:{todo:null,recording:null}});
  assert.equal(feature(view,'todo').custom,false);
  assert.deepEqual((await reviewAiSettings(db,owner)).features.todo,{model:'gemini-3.1-flash-lite',effort:'low'});
  assert.deepEqual((await used(()=>run())).types,['gemini']);
});

test('「全部关闭」只有一个开关，新旧页面都认；重新打开回到选好的那几家',async t=>{
  const {db,env,origin,headers,owner,add,save,calls,api,run,used}=setup(t);
  await add('claude');await save({routes:{todo:list('claude')},todo_off:true});
  assert.equal((await reviewAiSettings(db,owner)).features.todo.model,'off');
  const ask=()=>handleTodoParse(db,new Request(origin+'/todo-parse',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({text:'明天取快递'})}),env,origin)
    .then(async response=>(await response.json()).data);
  assert.deepEqual(await ask(),{needs_model:false,off:true});assert.equal(calls.length,0);
  const row=feature(await api('GET',''),'todo');assert.deepEqual([row.off,row.now,row.providers[0].effective_model],[true,null,'claude-opus-5-6']);
  await save({todo_off:false});assert.equal((await reviewAiSettings(db,owner)).features.todo.model,'');
  assert.deepEqual((await used(()=>run())).types,['claude']);
});

test('钥匙的增删换和先后；同时改两处会提醒；测试 Claude 只读模型列表',async t=>{
  const {api,add,old,calls,answer,save}=setup(t);
  await add('openai','gemini','claude','claude','openai');
  const ids=async(id)=>provider(await api('GET',''),id).keys.map(key=>key.id),order=async()=>(await old('GET','')).keys.map(key=>key.type);
  const [first,second]=await ids('openai');
  await api('POST','/keys/move',{id:second,direction:-1});assert.deepEqual(await ids('openai'),[second,first]);
  assert.deepEqual(await order(),['openai','openai','gemini'],'各家之间的顺序不动');
  const [one,two]=await ids('claude');await api('POST','/keys/move',{id:one,direction:1});assert.deepEqual(await ids('claude'),[two,one]);
  const fresh=randomBytes(24).toString('hex');
  const replaced=await api('POST','/keys/replace',{id:two,key:fresh});assert.equal(provider(replaced,'claude').keys[0].last4,fresh.slice(-4));
  await assert.rejects(api('POST','/keys/add',{provider:'claude',key:fresh}),error=>error.code==='KEY_EXISTS');
  await assert.rejects(api('POST','/keys/delete',{id:two}),error=>error.code==='KEY_CHANGED');
  await api('POST','/keys/delete',{id:one});assert.equal((await ids('claude')).length,1);
  answer.claude=()=>Response.json({data:[{id:'claude-opus-5-6'}]});
  const {test:result}=await api('POST','/keys/test',{id:(await ids('claude'))[0]});
  assert.deepEqual([result.provider,result.state,result.message],['claude','ok','正常']);
  assert.deepEqual([calls.at(-1).url,calls.at(-1).init.method],['https://api.anthropic.com/v1/models?limit=1','GET']);
  answer.claude=problem(401,'authentication_error');
  assert.equal((await api('POST','/keys/test',{id:(await ids('claude'))[0]})).test.message,'钥匙无效');
  await save({todo_off:false});
  await assert.rejects(api('PUT','/settings',{expected_version:0,todo_off:false}),error=>error.status===409&&error.code==='VERSION_CONFLICT');
});

test('模型列表带价目，读不到时给认识的几个；内置钥匙不给编号和尾号',async t=>{
  const {api,env,answer}=setup(t);
  env.OPENAI_API_KEY=randomBytes(24).toString('hex');
  answer.openai=()=>Response.json({data:['gpt-6-luna','gpt-9-new','gpt-4o-transcribe','text-embedding-3'].map(id=>({id}))});
  const openai=await api('GET','/models?provider=openai');
  assert.deepEqual([openai.live,openai.text,openai.audio.map(item=>item.id)],
    [true,[{id:'gpt-9-new',price:null},{id:'gpt-6-luna',price:{input_per_million:0.1,output_per_million:0.5}}],
    ['gpt-4o-transcribe','gpt-4o-mini-transcribe']]);
  const claudeModels=await api('GET','/models?provider=claude');
  assert.equal(claudeModels.live,false);assert.equal(claudeModels.text[0].id,'claude-opus-5-6');assert.deepEqual(claudeModels.audio,[]);
  await assert.rejects(api('GET','/models?provider=x'),error=>error.status===400);
  const card=provider(await api('GET',''),'openai');
  assert.deepEqual(card.builtin,{configured:true,active:true});assert.deepEqual([card.keys[0].id,card.keys[0].last4,card.keys[0].builtin],[null,null,true]);
  assert.equal((await api('POST','/keys/test',{provider:'openai'})).test.state,'ok');
});

test('只有主人能看能改：没登录、来源不对、口令不对都不行',async t=>{
  const {api,headers,add,sql}=setup(t);
  await add('claude');
  const rows=()=>sql.prepare('SELECT count(*) AS n FROM matrix_audit').get().n,before=rows();
  for(const path of ['','/notices','/models?provider=claude'])await assert.rejects(api('GET',path,undefined,{}),error=>error.status===401);
  for(const [method,path] of [['PUT','/settings'],['POST','/calibrate'],['POST','/keys/add'],['POST','/keys/test'],['POST','/notices/seen']]) {
    await assert.rejects(api(method,path,{},{Origin:'http://localhost'}),error=>error.status===401);
    await assert.rejects(api(method,path,{},{...headers,'X-CSRF-Token':'wrong'}),error=>error.status===403);
    await assert.rejects(api(method,path,{},{...headers,Origin:'https://evil.example'}),error=>error.status===403);
  }
  assert.equal(rows(),before);
  await assert.rejects(api('POST','/keys/nothing',{}),error=>error.status===404);
});

test('看不懂的设置当作没设过，别的照常',async t=>{
  const {sql,add,run,used,api}=setup(t);
  await add('openai','claude');
  const put=value=>sql.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at)
    VALUES('ai-providers:settings','a','ai-providers.settings','x',?,'2026-01-01')
    ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json`).run(value);
  put('{坏');assert.deepEqual((await used(()=>run())).types,['openai']);
  put(JSON.stringify({version:3,routes:{todo:{providers:[{provider:'nobody'}]},body:list('claude')},accounts:{claude:{quota_usd:'x'}}}));
  assert.deepEqual((await used(()=>run())).types,['openai']);assert.deepEqual((await used(()=>run('body'))).types,['claude']);
  assert.equal((await api('GET','')).version,3);
});

test('没连上、模型不对时按主人的顺序换；临时重试有次数上限',async t=>{
  const {db,env,add,save,used,run,answer}=setup(t);
  await add('openai','gemini','claude');await save({routes:{todo:list('openai','gemini','claude')}});
  answer.openai=()=>Response.json({error:{}},{status:404});
  assert.deepEqual((await used(()=>run())).types,['openai','gemini']);
  answer.openai=()=>{throw new TypeError('reset');};answer.gemini=()=>new Response('',{status:503});
  assert.deepEqual((await used(()=>run())).types,['openai','gemini','claude']);
  assert.deepEqual((await used(()=>run())).types,['claude'],'刚没连上的和限流的都先绕开');
  assert.deepEqual((await used(()=>run('body'))).types,['openai','claude'],'没连上只记在那个功能名下；没排过顺序的功能最后也用 Claude');
  let calls=0;
  await add('claude','claude','claude');
  await assert.rejects(withKeys(db,env,'text',()=>{calls++;return checkedFetch(async()=>new Response('',{status:503}),'https://mock.invalid',{});},'openai',2,
    {feature:'todo'}));
  assert.equal(calls,4,'Gemini 还歇着，最多试四把');
});

test('备份里钥匙仍是加密的；恢复到空库后，钥匙、顺序、额度和用量都接着用',async t=>{
  const source=setup(t),made=await source.add('openai','claude');
  await source.save({routes:{todo:list('claude')},accounts:{claude:{quota_usd:20,reset_day:1,cap_usd:null}}});
  await source.run();
  const backup=await exportBackup(source.db,{todoUserId:source.owner});
  for(const secret of Object.values(made))assert.ok(!JSON.stringify(backup).includes(secret));
  const target=setup(t,{empty:true});
  await restoreIntoEmptyDatabase(target.db,backup,{allowEmptyRestore:true});
  // 恢复后要重新登录；加密密钥在服务器配置里，不在备份里。
  target.sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
    .run(digest(target.token),source.owner,new Date(Date.now()+86400000).toISOString());
  Object.assign(target.env,{DAILY_NOTES_OWNER_ID:source.owner,AI_KEYS_ENCRYPTION_SECRET:source.env.AI_KEYS_ENCRYPTION_SECRET});
  const view=await target.api('GET','');
  assert.equal(provider(view,'claude').keys[0].last4,made.claude.slice(-4));assert.equal(provider(view,'claude').account.remaining_usd,19.994);
  assert.deepEqual(feature(view,'todo').now,{provider:'claude',model:'claude-opus-5-6',effort:'low'});
});

test('放错栏的钥匙存不进去：添加、替换、兼容服务和旧接口都拦；Claude 的钥匙绝不进原来那份列表',async t=>{
  const {api,old,add,calls}=setup(t);
  await add('openai','gemini','claude','compatible');
  const mark={claude:'sk-ant-'+'x'.repeat(24),gemini:'AIza'+'x'.repeat(30),openai:'sk-proj-'+'x'.repeat(24)};
  const site={baseUrl:'https://api.deepseek.com/v1',model:'deepseek-chat'},view=await api('GET','');
  const idOf=id=>provider(view,id).keys[0].id;
  const wrong=(work,name)=>assert.rejects(work,error=>error.code==='INVALID_KEY'&&error.message.includes(name+' 的钥匙')&&!error.message.includes('xxxx'));
  for(const [to,key,name] of [['openai','claude','Claude'],['gemini','claude','Claude'],['openai','gemini','Gemini'],['gemini','openai','OpenAI'],
    ['claude','openai','OpenAI'],['claude','gemini','Gemini']]) {
    await wrong(api('POST','/keys/add',{provider:to,key:mark[key]}),name);
    await wrong(api('POST','/keys/replace',{id:idOf(to),key:mark[key]}),name);
  }
  await wrong(api('POST','/keys/add',{provider:'compatible',key:mark.claude,...site}),'Claude');
  await wrong(api('POST','/keys/replace',{id:idOf('compatible:api.deepseek.com'),key:mark.claude}),'Claude');
  for(const type of ['openai','gemini'])await wrong(old('POST','/import',{keys:[{type,note:'',key:mark.claude}]}),'Claude');
  await wrong(old('POST','/import',{keys:[{type:'compatible',note:'',key:mark.claude,...site}]}),'Claude');
  await wrong(old('POST','/replace',{id:idOf('openai'),key:mark.claude}),'Claude');
  // 旧接口别的照旧收，对的也都收。
  assert.equal((await old('POST','/import',{keys:[{type:'gemini',note:'桌面端',key:mark.gemini}]})).keys.length,4);
  await api('POST','/keys/add',{provider:'openai',key:mark.openai});await api('POST','/keys/add',{provider:'claude',key:mark.claude});
  assert.equal(calls.length,0);
});

test('花了钱却用不上的回答照样记账：每一家都会到上限停下来',async t=>{
  const cases={
    gemini:()=>Response.json({candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:'半句'}]}}],usageMetadata:{promptTokenCount:100000,
      candidatesTokenCount:60000}}),
    openai:()=>Response.json({status:'completed',output:[],usage:{input_tokens:100000,output_tokens:60000}}),
    claude:()=>claude('',{usage:{input_tokens:100000,output_tokens:60000}}),
  };
  for(const name of Object.keys(cases)) {
    const {add,save,run,used,answer,api}=setup(t);
    await add(name);await save({routes:{todo:list(name)},accounts:{[name]:{cap_usd:0.01}}});answer[name]=cases[name];
    assert.deepEqual((await used(()=>run())).types,[name]);assert.deepEqual((await used(()=>run())).types,[],name+' 到了上限就停');
    const {usage}=provider(await api('GET',''),name).account;assert.deepEqual([usage.calls,usage.output_tokens],[1,60000]);
  }
  const {db,env,add,save,run,used,answer,api}=setup(t);
  await add('openai','gemini','compatible');
  await save({routes:{todo:list('compatible'),transcribe:list('gemini')},accounts:{gemini:{cap_usd:0.01}}});
  answer.compatible=()=>Response.json({choices:[{message:{content:''},finish_reason:'length'}],usage:{prompt_tokens:7,completion_tokens:9}});
  await used(()=>run());
  let usage=provider(await api('GET',''),'compatible:api.deepseek.com').account.usage;
  assert.deepEqual([usage.calls,usage.input_tokens,usage.output_tokens,usage.unpriced_calls],[1,7,9,1]);
  const listen=(more={})=>transcribeAudio(db,env,new Uint8Array(90000),env.REVIEW_AI_FETCH,undefined,{recordingType:'audio/webm',...more});
  answer.gemini=cases.gemini;
  assert.deepEqual((await used(listen)).types,['gemini']);assert.deepEqual((await used(listen)).types,[]);
  // OpenAI 转文字：不知道多长，也不能当成没花钱；带回来的 token 也看得到。
  await save({routes:{transcribe:list('openai')},accounts:{openai:{cap_usd:0.01}}});
  answer.openai=()=>Response.json({text:'好',usage:{type:'tokens',input_tokens:300,output_tokens:20,input_token_details:{audio_tokens:280}}});
  let sent=0;for(let i=0;i<20;i++)sent+=(await used(listen)).types.length;
  assert.equal(sent,4,'30 秒约 0.003 美元，四次到一分钱');
  usage=provider(await api('GET',''),'openai').account.usage;
  assert.deepEqual([usage.input_tokens,usage.output_tokens,usage.minutes,usage.unpriced_calls],[1200,80,0,0]);
});

test('旧的 AI 报告接口也记用量，回答原样交回去',async t=>{
  const {db,env,add,api,answer}=setup(t);
  await add('openai');
  const send=reviewTransport(db,env,env.REVIEW_AI_FETCH),init={method:'POST',headers:{},body:JSON.stringify({model:'gpt-5.4',input:'x'})};
  assert.equal((await (await send('https://api.openai.com/v1/responses',init)).json()).usage.input_tokens,1000);
  answer.openai=()=>new Response('',{status:400});assert.equal((await send('https://api.openai.com/v1/responses',init)).status,400);
  assert.deepEqual([provider(await api('GET',''),'openai').account.usage.calls,provider(await api('GET',''),'openai').account.usage.input_tokens],[1,1000]);
});

test('一次操作同一家只付一次钱：不肯回答、答不好就换下一家，不拿另一把钥匙再问一遍',async t=>{
  const {add,save,used,run,answer}=setup(t);
  await add('claude','claude','claude','openai');await save({routes:{todo:list('claude','openai')}});
  answer.claude=()=>claude('',{stop_reason:'refusal'});
  assert.deepEqual((await used(()=>run())).types,['claude','openai']);
  answer.claude=()=>claude('');
  const {types,result}=await used(()=>run());assert.deepEqual(types,['claude','openai']);assert.equal(result.notice,'Claude 这次的回答没法用，已改用 OpenAI');
  // 两家都没成：说清每一家。
  answer.claude=()=>claude('',{stop_reason:'refusal'});answer.openai=problem(429,'insufficient_quota');
  assert.equal((await used(()=>run())).result.message,'Claude 没有回答这次内容，OpenAI 额度已用完。请再试一次');
});

test('一家有好几把坏钥匙，也轮得到备用的那家',async t=>{
  const {add,save,used,run,answer}=setup(t);
  await add('claude','claude','claude','claude','claude','openai');await save({routes:{todo:list('claude','openai')}});
  answer.claude=problem(402,'billing_error');
  const {types,result}=await used(()=>run());
  assert.deepEqual(types,['claude','claude','claude','openai']);assert.equal(result.notice,'Claude 额度已用完，已改用 OpenAI');
});

test('测试查不出余额：上次额度不足的，测完还写着用完，下次用时马上再试；同一件事不提醒第二次',async t=>{
  const {add,save,used,run,answer,api}=setup(t);
  await add('claude','openai');await save({routes:{todo:list('claude','openai')}});
  answer.claude=(url,init)=>init.method==='GET'?Response.json({data:[]}):problem(402,'billing_error')();
  await run();
  const id=provider(await api('GET',''),'claude').keys[0].id,after=await api('POST','/keys/test',{id}),card=provider(after,'claude');
  assert.match(after.test.message,/刚才额度不足/);assert.deepEqual([card.state,card.exhausted,card.state_text],['quota',true,'额度用完，下次用时会再试']);
  assert.deepEqual((await used(()=>run())).types,['claude','openai']);assert.equal((await api('GET','/notices')).notices.length,1);
  delete answer.claude;await api('POST','/keys/test',{id});
  assert.deepEqual((await used(()=>run())).types,['claude']);assert.equal(provider(await api('GET',''),'claude').state,'ok');
});

test('额度只改交上来的那几项；太小的上限不悄悄变成 0；OpenAI 官网填成兼容服务也算同一个账号',async t=>{
  const {api,add,save,used,run}=setup(t);
  const kept=async()=>{const {quota_usd,reset_day,cap_usd}=provider(await api('GET',''),'claude').account;return [quota_usd,reset_day,cap_usd];};
  await save({accounts:{claude:{cap_usd:1,reset_day:5}}});await save({accounts:{claude:{quota_usd:30}}});assert.deepEqual(await kept(),[30,5,1]);
  await save({accounts:{claude:{cap_usd:null}}});assert.deepEqual(await kept(),[30,5,null]);
  await assert.rejects(save({accounts:{claude:{cap_usd:0.004}}}),/最少填 0\.01/);
  await add('openai');
  await api('POST','/keys/add',{provider:'compatible',key:randomBytes(24).toString('hex'),baseUrl:'https://api.openai.com/v1',model:'gpt-4o-mini'});
  const view=await save({routes:{todo:list('compatible')},accounts:{'compatible:api.openai.com':{cap_usd:0}}});
  assert.equal(provider(view,'openai').account.cap_usd,0);
  const twin=provider(view,'compatible:api.openai.com');assert.deepEqual([twin.keys.length,twin.state,twin.account.id],[1,'cap','openai']);
  assert.equal(provider(view,'openai').keys.length,1);
  assert.deepEqual((await used(()=>run())).types,[]);
});

test('剩余里没算上的未计价次数要说出来；全都没价目时不给百分比',async t=>{
  const {api,add,save,run}=setup(t);
  await add('openai');
  await save({routes:{todo:{providers:[{provider:'openai',model:'gpt-9-new'}]},body:{providers:[{provider:'openai',model:'gpt-6-luna'}]}},
    accounts:{openai:{quota_usd:20}}});
  await run();await run();
  const now=async()=>{const {remaining_usd:left,remaining_percent:percent,remaining_excludes:missing}=provider(await api('GET',''),'openai').account;return [left,percent,missing];};
  assert.deepEqual(await now(),[20,null,2]);
  await run('body');assert.deepEqual(await now(),[19.9999,100,2]);
  await api('POST','/calibrate',{expected_version:(await api('GET','')).version,account:'openai',balance_usd:5});
  assert.deepEqual(await now(),[5,25,0],'校准以前的不再算');await run();assert.deepEqual(await now(),[5,null,1]);
});

test('读一次设置页不按功能反复读库',async t=>{
  const {db,api,add,save}=setup(t);
  await add('openai','claude','gemini');
  const count=async()=>{let n=0;const prepare=db.prepare;db.prepare=text=>{n++;return prepare(text);};await api('GET','');db.prepare=prepare;return n;};
  const before=await count();
  await save({routes:Object.fromEntries(['todo','recording','body','diagnosis'].map(name=>[name,list('claude','openai','gemini')])),
    accounts:{claude:{cap_usd:5}}});
  const after=await count();assert.equal(after,before,'排了多少个功能都一样');assert.ok(after<=12,String(after));
});

test('没排过顺序的功能：原来的钥匙都用不了时接着用 Claude，只有 Claude 时也能用；语音和主人排过的不受影响',async t=>{
  const {api,add,save,used,run,answer}=setup(t);
  await add('gemini','claude');
  answer.gemini=()=>Response.json({error:{code:429,status:'RESOURCE_EXHAUSTED',message:'quota'}},{status:429});
  assert.deepEqual((await used(()=>run())).types,['gemini','claude']);
  const view=await api('GET',''),todo=feature(view,'todo');
  assert.deepEqual([todo.custom,todo.providers.map(item=>item.provider),todo.now.provider],[false,['gemini','claude'],'claude']);
  assert.equal(feature(view,'transcribe').now,null,'录音转文字没有别家可换');
  await save({routes:{todo:list('gemini')}});
  await assert.rejects(run(),error=>error.code==='AI_KEYS_UNAVAILABLE');
  const only=setup(t);await only.add('claude');
  assert.deepEqual((await only.used(()=>only.run())).types,['claude']);
});
test('自动接上的 Claude：自己的两把同时用不了，这一次就轮到它；同一家不拿第二把钥匙再付一遍',async t=>{
  const quota=()=>Response.json({error:{code:'insufficient_quota',status:'RESOURCE_EXHAUSTED',message:'quota'}},{status:429});
  for(const names of [['openai','gemini','claude'],['openai','openai','claude'],['openai','openai','gemini','claude']]) {
    const {add,used,run,answer}=setup(t);await add(...names);answer.openai=answer.gemini=quota;
    const {types,result}=await used(()=>run());
    assert.deepEqual(types,[...names.slice(0,2),'claude'],names.join());assert.equal(result.text,'好');
  }
  // 两家都连不上也一样，不会一直停在前两家。
  const lost=setup(t);await lost.add('openai','gemini','claude');lost.answer.openai=lost.answer.gemini=()=>{throw new TypeError('reset');};
  for(let i=0;i<2;i++)assert.deepEqual((await lost.used(()=>lost.run())).types,['openai','gemini','claude']);
  const twice=setup(t);await twice.add('claude','claude');twice.answer.claude=()=>claude('',{stop_reason:'refusal'});
  const {types,result}=await twice.used(()=>twice.run());
  assert.deepEqual(types,['claude'],'不肯回答的不拿另一把钥匙再问');assert.equal(result.code,'REVIEW_AI_REFUSED');
  // 一把没额度，还能用第二把：没花钱的失败照旧换。
  const spare=setup(t);await spare.add('claude','claude');let first=true;spare.answer.claude=()=>first?(first=false,problem(402,'billing_error')()):undefined;
  assert.deepEqual((await spare.used(()=>spare.run())).types,['claude','claude']);
});

// 只有测试里的服务端核对器能给出这些合成结果。每次调用都走真实设置、选路、计数和解析。
function syntheticResources(t) {
  const app=setup(t),{db,owner,env,origin,headers}=app;
  const state={items:[],checks:[],sent:[]};
  const source=(provider,extra={})=>({owner,kind:'api',provider,sourceId:randomUUID(),features:['todo','body','diary'],
    model:{openai:'gpt-test',claude:'claude-test',gemini:'gemini-test'}[provider],verified:true,authorized:true,hardLimit:true,noExtraCharge:true,
    remainingUsd:3.25,checkedAt:Date.now(),expiresAt:Date.now()+3600000,...extra});
  const cli=(provider,extra={})=>source(provider,{kind:'cli',remainingUsd:undefined,remainingUnits:7,...extra});
  env.aiResourceBridge={
    async list(input) {
      state.checks.push(input);
      return state.items.map(row=>({keyId:input.keys.find(item=>item.provider===row.provider)?.keyId,...row}));
    },
    async run(input) {
      state.sent.push(input);
      const {requestId,owner,sourceId,model}=input;
      return {requestId,owner,sourceId,model,text:'{"text":"合成待办"}',...state.reply};
    },
  };
  const parse=async text=>(await (await handleTodoParse(db,new Request(origin+'/todo-parse',{method:'POST',
    headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({text})}),env,origin)).json()).data;
  const send=(feature='todo',user='仅用于测试的文字',options={})=>runReviewAi(db,owner,env,feature,{},
    choice=>askOpenAi({env,...choice,system:'合成请求',user,maxTokens:500}),{actor:{kind:'session',id:owner},...options});
  return {...app,state,source,cli,parse,send};
}

test('单独存每家赠额参考，手输、校准和网站预算都不能给自动选用授权，也不扣每日次数',async t=>{
  const {save,api,sql,add,send,parse,calls,state}=syntheticResources(t);
  await add('openai');
  let page=await save({automatic:{todo:true},accounts:{openai:{gift_usd:37.5,quota_usd:5,cap_usd:6},gemini:{gift_usd:2}}});
  assert.equal(provider(page,'openai').account.remaining_usd,5);
  assert.equal(provider(page,'gemini').account.remaining_usd,null);
  page=await api('POST','/calibrate',{account:'openai',balance_usd:4,expected_version:page.version});
  page=await save({accounts:{openai:{reset_day:8}}});
  assert.equal(provider(page,'openai').account.gift_usd,37.5);
  const stored=JSON.parse(sql.prepare("SELECT detail_json FROM matrix_audit WHERE id='ai-providers:settings'").get().detail_json);
  assert.deepEqual(Object.keys(stored.accounts.openai).sort(),['calibration','cap_usd','quota_usd','reset_day']);
  assert.equal(stored.accounts.openai.cap_usd,6);assert.equal(stored.gifts.openai,37.5);
  assert.equal(provider(page,'openai').account.remaining_usd,4);
  assert.equal(provider(page,'gemini').account.gift_usd,2);
  assert.equal(feature(page,'todo').now,null);
  assert.match(feature(page,'todo').automatic.reason,/没有核实/);
  for(const patch of [{accounts:{openai:{verified:true}}},{accounts:{openai:{gift_usd:-1}}},{automatic:{todo:'yes'}},
    {automatic:{recording:true}},{automatic:{realtime:true}},{automatic:{transcribe:true}},{automatic:{diagnosis:true}},
    {automatic:{todo:{remainingUsd:9}}},{resources:[{hardLimit:true}]}])await assert.rejects(save(patch),{status:400});
  await assert.rejects(send(),{code:'AI_AUTO_PAUSED'});
  const local=await parse('明天领取样品');
  assert.equal(local.local,true);assert.equal(local.text,'领取样品');assert.equal(local.when,'day');
  assert.match(local.notice,/未发送/);
  await assert.rejects(parse('明天和后天都领取样品'),{code:'AI_AUTO_PAUSED'});
  assert.equal(sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='review-ai.run'").get().n,0);
  assert.equal(calls.length+state.sent.length,0);
});

test('自动选用对每个来源严格核对本人、钥匙、型号、功能、余额、时效和费用硬限制，未知即停',async t=>{
  const {add,save,send,calls,env,state,source,cli}=syntheticResources(t);
  await add('openai');await save({automatic:{todo:true}});
  for(const bad of [{owner:randomUUID()},{keyId:randomUUID()},{model:'gemini-test'},{model:'gpt-live-transcribe'},{verified:false},
    {features:['body']},{features:'todo'},{authorized:1},{hardLimit:false},{hardLimit:'true'},{noExtraCharge:undefined},
    {remainingUsd:0},{remainingUsd:'5'},{remainingUsd:-1},{remainingUsd:Infinity},{expiresAt:Date.now()-1},
    {expiresAt:null},{checkedAt:Date.now()-360000},{checkedAt:Date.now()+360000}]) {
    state.items=[source('openai',bad)];
    await assert.rejects(send(),{code:'AI_AUTO_PAUSED'},JSON.stringify(bad));
  }
  for(const bad of [{hardLimit:undefined},{noExtraCharge:false},{authorized:false},{remainingUnits:0},{remainingUnits:null},
    {model:'claude-live'},{reported:'true'},{features:['diary']},{expiresAt:Date.now()-5}]) {
    state.items=[cli('claude',bad)];await assert.rejects(send(),{code:'AI_AUTO_PAUSED'});
  }
  state.items=[cli('gemini')];delete env.aiResourceBridge.run;
  await assert.rejects(send(),/CLI 未接通/);
  env.aiResourceBridge.list=async()=>{throw new Error('private error');};
  await assert.rejects(send(),/没有核实/);
  delete env.aiResourceBridge;await assert.rejects(send(),{code:'AI_AUTO_PAUSED'});
  assert.equal(calls.length+state.sent.length,0);
});

test('优先用快到期的 API，尊重手动范围、网站上限和每日限制，订阅不计入 API 估算',async t=>{
  const {save,api,send,add,calls,source,cli,state,sql,db}=syntheticResources(t);
  const made=await add('openai','gemini');
  state.items=[cli('claude',{expiresAt:Date.now()+60000}),source('openai'),source('gemini',{expiresAt:Date.now()+120000})];
  let page=await save({automatic:{todo:true}});
  assert.equal(feature(page,'todo').now.provider,'gemini');
  assert.equal(feature(page,'body').now.provider,'openai');
  assert.ok(provider(page,'gemini').resources[0].verified);
  const shown=JSON.stringify(page);
  for(const item of state.items)assert.ok(!shown.includes(item.sourceId));
  for(const key of Object.values(made))assert.ok(!JSON.stringify(state.checks).includes(key));
  assert.equal((await send()).model,'gemini-test');
  await save({accounts:{gemini:{cap_usd:0}}});
  assert.equal((await send('todo','第二次')).model,'gpt-test');
  page=await save({accounts:{openai:{cap_usd:0}}});
  assert.equal(feature(page,'todo').now.kind,'cli');
  const reply=await send('todo','第三次');
  assert.equal(reply.model,'claude-test');assert.match(reply.notice,/CLI 订阅/);
  assert.deepEqual(calls.map(call=>call.type),['gemini','openai']);
  assert.equal(state.sent.length,1);assert.equal(state.sent[0].user,'第三次');
  assert.deepEqual(Object.keys(state.sent[0]).sort(),['owner','sourceId','provider','model','feature','requestId','system','user',
    'maxTokens','effort','timeoutMs'].sort());
  assert.equal((await usageSince(storeFor(db),'2020-01')).reduce((sum,row)=>sum+row.c,0),2);
  page=await save({routes:{todo:list('openai')}});
  assert.equal(feature(page,'todo').now,null);
  await assert.rejects(send('todo','第四次'),/网站上限/);
  await save({routes:{todo:{providers:[{provider:'claude',model:'claude-other'}]}}});
  await assert.rejects(send('todo','第五次'),/已选服务或模型/);
  await save({routes:{todo:list('claude')}});
  await assert.rejects(send('diary','普通模式'),{code:'AI_KEYS_UNAVAILABLE'});
  assert.equal(sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE detail_json LIKE '%第三次%'").get().n,0);
  await save({automatic:{diary:true}});
  await assert.rejects(send('diary','日记模拟稿'),/不转给 CLI/);
  await assert.rejects(send('todo','模拟录音待办',{apiOnly:true}),/不转给 CLI/);
  assert.equal(state.sent.length,1);
  await save({automatic:{todo:false},routes:{todo:list('gemini')},accounts:{gemini:{cap_usd:null}}});
  assert.equal((await send('todo','原选择')).model,'gemini-3.1-flash-lite');
  assert.equal(feature(await api('GET',''),'todo').automatic.enabled,false);
});

test('无 API 钥匙时本人可用已核实的 CLI，旧回包、错人和重复请求都不能进入待办',async t=>{
  const {save,parse,state,cli,calls,env,send}=syntheticResources(t);
  state.items=[cli('openai')];
  await save({automatic:{todo:true}});
  assert.equal((await parse('下周一领取样品')).text,'合成待办');
  await assert.rejects(parse('下周一领取样品'),{code:'AI_AUTO_DUPLICATE'});
  for(const key of ['owner','sourceId','requestId','model']){
    state.reply={[key]:randomUUID()};
    await assert.rejects(send('todo','错配 '+key),{code:'AI_AUTO_UNCERTAIN'});
  }
  await assert.rejects(send('todo','其他人',{actor:{kind:'session',id:randomUUID()}}),{code:'AI_AUTO_PAUSED'});
  env.verifiedLoginUserId=randomUUID();
  await assert.rejects(send('todo','已切换身份'),{code:'AI_AUTO_PAUSED'});
  assert.equal(calls.length,0);assert.equal(state.sent.length,5);
});

test('强度被拒、服务出错、断线和并发重复提交都只发送一次，不自动改发备用或 CLI',async t=>{
  const {add,save,answer,state,source,cli,calls,send,sql}=syntheticResources(t);
  await add('claude','openai','gemini');
  state.items=[source('openai'),source('gemini'),source('claude'),cli('claude')];
  for(const provider of ['openai','gemini','claude']){
    await save({automatic:{todo:true},routes:{todo:{...list(provider),effort:'high'}}});
    answer[provider]=()=>new Response('',{status:400});
    await assert.rejects(send('todo',provider),{code:'AI_AUTO_UNCERTAIN'});
    await assert.rejects(send('todo',provider),{code:'AI_AUTO_DUPLICATE'});
  }
  await save({routes:{todo:list('openai','gemini','claude')}});
  answer.openai=()=>new Response('',{status:503});
  await assert.rejects(send('todo','服务出错'),{code:'AI_AUTO_UNCERTAIN'});
  answer.gemini=()=>{throw new Error('internal');};
  const results=await Promise.allSettled([send('todo','没回应'),send('todo','没回应')]);
  assert.deepEqual(results.map(r=>r.reason.code).sort(),['AI_AUTO_DUPLICATE','AI_AUTO_UNCERTAIN']);
  assert.deepEqual(calls.map(item=>item.type),['openai','gemini','claude','openai','gemini']);assert.equal(state.sent.length,0);
  const started=sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='review-ai.run' AND json_extract(detail_json,'$.phase')='started'").get().n;
  assert.equal(started,5,'重复提交不多扣每天的次数');
});

test('途中改设置时旧回答不再采用，换钥匙后旧凭据也不能授权新钥匙',async t=>{
  const {save,add,api,state,source,answer,send,calls}=syntheticResources(t);
  await add('openai');
  const keyId=provider(await api('GET',''),'openai').keys[0].id;
  state.items=[source('openai',{keyId})];await save({automatic:{todo:true}});
  let ready,finish;
  const waiting=new Promise(resolve=>{ready=resolve;});
  answer.openai=()=>new Promise(resolve=>{finish=resolve;ready();});
  const first=send();await waiting;
  await save({automatic:{todo:false}});
  finish(Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'迟到'}]}]}));
  await assert.rejects(first,{code:'AI_AUTO_CHANGED'});
  await api('POST','/keys/replace',{id:keyId,key:randomBytes(24).toString('hex')});
  await save({automatic:{todo:true}});
  await assert.rejects(send('todo','换了钥匙'),{code:'AI_AUTO_PAUSED'});
  assert.equal(calls.length,1);
});

test('同一家多模型的直聊报到只显示在线，不准据此自动选用或泄露余额',async t=>{
  const {save,send,cli,state,calls}=syntheticResources(t);
  const live=cli('openai',{model:'cli-test',reported:true,features:[],verified:false});
  state.items=[live,{...live,model:'cli-second'},cli('openai',{reported:true}),cli('claude',{reported:true,owner:randomUUID()}),
    cli('gemini',{reported:true,checkedAt:Date.now()-120000})];
  const page=await save({automatic:{todo:true}});
  const rows=provider(page,'openai').resources;
  assert.equal(rows.length,3);
  for(const row of rows){
    assert.equal(row.reported,true);assert.equal(row.verified,false);assert.deepEqual(row.features,[]);
    assert.equal(row.remaining,undefined);assert.equal(row.expires_at,undefined);assert.equal(row.sourceId,undefined);
  }
  assert.deepEqual(provider(page,'claude').resources,[]);assert.deepEqual(provider(page,'gemini').resources,[]);
  assert.equal(feature(page,'todo').now,null);
  await assert.rejects(send(),/费用凭据/);
  assert.equal(state.sent.length+calls.length,0);
});

test('同一入口的录音找待办不能转 CLI，碎碎念在已有授权内识别，关闭后不再投递',async t=>{
  const {db,owner,env,headers,origin,save,state,cli,calls}=syntheticResources(t);
  const {handleNoteSuggest}=await import('../src/todo-assist.mjs');
  const post=async body=>(await (await handleNoteSuggest(db,new Request(origin+'/note-suggest',{method:'POST',
    headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)}),env,origin)).json()).data;
  state.items=[cli('claude')];state.reply={text:'{"todos":[{"text":"合成计划"}]}'};
  await save({automatic:{todo:true}});
  await assert.rejects(post({text:'模拟录音原文',labels:[]}),/不转给 CLI/);
  assert.equal((await post({text:'模拟碎碎念',labels:[],current:[]})).todo.text,'合成计划');
  await save({todo_off:true});
  assert.equal((await post({text:'模拟关闭后',labels:[],current:[]})).off,true);
  await save({todo_off:false});
  await handleReviewAi({db,request:new Request(origin+'/review/ai/settings',{method:'PUT',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({daily_limit:1})}),route:'/review/ai/settings',env,origin,owner,actorFor:async()=>({}),writeLimit(){}});
  await assert.rejects(post({text:'用完每日次数',labels:[],current:[]}),{code:'REVIEW_AI_LIMIT'});
  assert.equal(calls.length,0);assert.equal(state.sent.length,1);
  assert.ok(!JSON.stringify(state.checks).includes('模拟录音原文'));
});

test('发前再次核准，换来源或失去费用保护时整件停止，未调用也不记次数',async t=>{
  const {env,save,state,cli,calls,send,sql}=syntheticResources(t);
  const original=cli('claude');
  await save({automatic:{todo:true}});
  for(const [replacement,code] of [[cli('openai'),'AI_AUTO_CHANGED'],[{...original,hardLimit:false},'AI_AUTO_PAUSED']]) {
    let n=0;
    env.aiResourceBridge.list=async()=>[n++?replacement:original];
    await assert.rejects(send(),{code});
    assert.equal(n,2);
  }
  assert.equal(sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='review-ai.run'").get().n,0);
  assert.equal(state.sent.length+calls.length,0);
});

test('CLI 迟到的回答作废，同一件事不再发送，未确认登录身份不能开关自动选用',async t=>{
  const {env,owner,origin,db,api,save,state,cli}=syntheticResources(t);
  env.PUBLIC_BUSINESS_MODE='1';
  const publicHeaders={Origin:origin,'X-Public-Business':'1'};
  await assert.rejects(api('PUT','/settings',{expected_version:0,automatic:{todo:true}},publicHeaders),{status:403});
  state.items=[cli('claude')];
  await save({automatic:{todo:true}});
  let complete;
  env.aiResourceBridge.run=request=>new Promise(resolve=>{
    state.sent.push(request);
    complete=()=>resolve({...request,text:'不应采用'});
  });
  const send=()=>runReviewAi(db,owner,env,'todo',{},choice=>askOpenAi({env,...choice,system:'测试',user:'合成',maxTokens:100,timeoutMs:10}),
    {actor:{kind:'session',id:owner}});
  await assert.rejects(send(),{code:'AI_AUTO_UNCERTAIN'});
  complete();
  await assert.rejects(send(),{code:'AI_AUTO_DUPLICATE'});
  assert.equal(state.sent.length,1);
});

for(const status of [200,400,503])test('手动调用尚未返回就打开自动模式，停止本次等待、降强度重发和备用服务 '+status,async t=>{
  const {save,add,send,env,calls,answer}=syntheticResources(t);
  delete env.aiResourceBridge;
  await add('openai','gemini');
  await save({routes:{todo:{...list('openai','gemini'),effort:'high'}}});
  const sent=Promise.withResolvers(),reply=Promise.withResolvers();
  answer.openai=()=>{sent.resolve();return reply.promise;};
  const pending=assert.rejects(send(),{code:'AI_AUTO_CHANGED'});
  await sent.promise;
  await save({automatic:{todo:true}});
  reply.resolve(status===200?Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'迟到的结果'}]}]}):
    new Response('',{status}));
  await pending;
  assert.deepEqual(calls.map(c=>c.type),['openai']);
});

test('并发调用只允许一次领取当日最后一个名额',async t=>{
  const {owner,db,env,origin,headers,save,state,cli,send}=syntheticResources(t);
  state.items=[cli('openai')];
  await save({automatic:{todo:true}});
  const route='/review/ai/settings';
  const request=new Request(origin+route,{method:'PUT',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({daily_limit:1})});
  await handleReviewAi({db,request,route,env,origin,owner,actorFor:async()=>({}),writeLimit(){}});
  const results=await Promise.allSettled([send('todo','甲'),send('todo','乙')]);
  assert.equal(state.sent.length,1);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.find(x=>x.status==='rejected').reason.code,'REVIEW_AI_LIMIT');
});

test('只收到模型响应头并不算完成，超时后不接纳迟到的正文',async t=>{
  const {save,env,db,owner,state,source,answer,add}=syntheticResources(t);
  await add('openai');state.items=[source('openai')];await save({automatic:{todo:true}});
  let signal;
  answer.openai=(_url,init)=>{
    signal=init.signal;
    const value={status:'completed',output:[{type:'message',content:[{type:'output_text',text:'迟到'}]}]};
    return new Response(new ReadableStream({start(controller){
      setTimeout(()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify(value)));controller.close();},80);
    }}));
  };
  await assert.rejects(runReviewAi(db,owner,env,'todo',{},choice=>askOpenAi({env,...choice,system:'合成',user:'文字',maxTokens:100,timeoutMs:10}),
    {actor:{kind:'session',id:owner}}),{code:'AI_AUTO_UNCERTAIN'});
  assert.ok(signal.aborted);
});

test('同一动作的未决状态跨过五分钟也不换投，成功后仍能主动再用',async t=>{
  const {add,save,answer,send,cli,source,calls,state,env,sql}=syntheticResources(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  await add('openai');state.items=[source('openai')];await save({automatic:{todo:true,body:true}});
  answer.openai=()=>{throw new Error('模拟连接中断');};
  await assert.rejects(send(),{code:'AI_AUTO_UNCERTAIN'});
  t.mock.timers.tick(301000);state.items=[cli('claude')];
  await assert.rejects(send(),{code:'AI_AUTO_DUPLICATE'});
  const run=env.aiResourceBridge.run;
  env.aiResourceBridge.run=async input=>{state.sent.push(input);throw new Error('未收到回答');};
  await assert.rejects(send('body','同一周的小结'),{code:'AI_AUTO_UNCERTAIN'});
  env.aiResourceBridge.run=run;
  const actionKey='合成的同一次待办动作';
  await send('todo','清单指令',{actionKey});
  await assert.rejects(send('todo','识别句子',{actionKey}),{code:'AI_AUTO_DUPLICATE'});
  t.mock.timers.tick(301000);state.items[0].checkedAt=Date.now();
  await assert.rejects(send('body','同一周的小结'),{code:'AI_AUTO_DUPLICATE'});
  await send('todo','识别句子',{actionKey});
  assert.equal(calls.length,1);assert.equal(state.sent.length,3);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE detail_json LIKE ?").get('%'+actionKey+'%').n,0);
});

test('旧防重记录只有在能核实成功时才允许主动再用',async t=>{
  const {save,send,cli,state,env,sql}=syntheticResources(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  state.items=[cli('claude')];await save({automatic:{todo:true}});
  await send('todo','有凭据的完成');
  const run=env.aiResourceBridge.run;
  env.aiResourceBridge.run=async()=>{throw new Error('合成中断');};
  await assert.rejects(send('todo','没有完成'),{code:'AI_AUTO_UNCERTAIN'});
  sql.exec("UPDATE matrix_audit SET detail_json=json_remove(detail_json,'$.state') WHERE action='ai-auto.claim'");
  env.aiResourceBridge.run=run;t.mock.timers.tick(301000);state.items[0].checkedAt=Date.now();
  await assert.rejects(send('todo','没有完成'),{code:'AI_AUTO_DUPLICATE'});
  await send('todo','有凭据的完成');
  assert.equal(state.sent.length,2);
});

test('等待每日名额期间权限、设置或有效期变化不投递，未发送信号与认领释放可供调用方撤销预占',async t=>{
  const {db,save,send,cli,state}=syntheticResources(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const item=cli('openai');
  state.items=[item];await save({automatic:{todo:true}});
  const prepare=db.prepare.bind(db);
  for(const cause of ['expired','settings','revoked']) {
    const starting=Promise.withResolvers(),resume=Promise.withResolvers();
    db.prepare=text=>{
      const stmt=prepare(text),run=stmt.run.bind(stmt);
      if(text.includes('INSERT INTO matrix_audit')&&!text.includes('ON CONFLICT'))stmt.run=async()=>{
        const value=await run();starting.resolve();await resume.promise;return value;
      };
      return stmt;
    };
    const pending=assert.rejects(send('todo',cause),error=>error.aiNotSent===true&&['AI_AUTO_CHANGED','AI_AUTO_PAUSED'].includes(error.code));
    await starting.promise;db.prepare=prepare;
    if(cause==='expired')item.expiresAt=Date.now();
    if(cause==='settings')await save({todo_off:true});
    if(cause==='revoked')item.authorized=false;
    resume.resolve();await pending;
    assert.equal(state.sent.filter(req=>req.user===cause).length,0);
    item.expiresAt=Date.now()+3600000;item.authorized=true;
    if(cause==='settings')await save({todo_off:false});
    await send('todo',cause);
    assert.equal(state.sent.filter(req=>req.user===cause).length,1);
  }
});

test('回包前核验同一来源的本人、代次、能力和费用保护，正常用完最后额度仍可采用',async t=>{
  const {state,cli,env,save,send,owner,add,source,answer,calls}=syntheticResources(t);
  await save({automatic:{todo:true}});
  const run=env.aiResourceBridge.run;
  for(const patch of [{authorized:false},{noExtraCharge:false},{hardLimit:false},{generation:2},{sourceId:randomUUID()},
    {features:['body']},{owner:randomUUID()},{verified:false},{expiresAt:Date.now()-1}]) {
    const item=cli('claude',{generation:1});
    state.items=[item];
    env.aiResourceBridge.run=async input=>{Object.assign(item,patch);return run(input);};
    await assert.rejects(send('todo',Object.keys(patch)[0]),{code:'AI_AUTO_CHANGED'});
  }
  state.items=[cli('claude',{remainingUnits:1})];
  env.aiResourceBridge.run=async input=>{state.items[0].remainingUnits=0;return run(input);};
  assert.equal((await send('todo','最后一份')).model,'claude-test');
  await add('openai');state.items=[source('openai')];
  answer.openai=()=>{env.verifiedLoginUserId=randomUUID();};
  await assert.rejects(send('todo','换登录'),{code:'AI_AUTO_CHANGED'});
  env.verifiedLoginUserId=owner;
  answer.openai=()=>{state.items[0].features=[];};
  await assert.rejects(send('todo','已撤销 API 能力'),{code:'AI_AUTO_CHANGED'});
  assert.equal(calls.length,2);
});

test('自动只暂缓找不到的模型，同一把钥匙还能用于别的型号，单条被拒不封整家',async t=>{
  const {save,add,answer,state,source,send,api,calls}=syntheticResources(t);
  await add('openai','gemini');
  const first=source('openai',{model:'gpt-first',expiresAt:Date.now()+1200000}),second={...first,model:'gpt-second'};
  state.items=[first,second,source('gemini')];await save({automatic:{todo:true}});
  answer.openai=()=>new Response('',{status:404});
  await assert.rejects(send('todo','找不到'),{code:'AI_AUTO_UNCERTAIN'});
  assert.equal(feature(await api('GET',''),'todo').now.model,'gpt-second');
  answer.openai=()=>new Response('',{status:400});
  await assert.rejects(send('todo','单条拒绝'),{code:'AI_AUTO_UNCERTAIN'});
  delete answer.openai;
  assert.equal((await send('todo','另一条')).model,'gpt-second');
  state.items.splice(1,1);
  assert.equal((await send('todo','只剩别家')).model,'gemini-test');
  assert.deepEqual(calls.map(c=>c.type),['openai','openai','openai','gemini']);
});

test('自动文字能力与模型菜单相符，更窄的强度、接口和长度限制不试发',async t=>{
  const {add,api,save,answer,state,source,send,calls}=syntheticResources(t);
  await add('openai','gemini');await save({automatic:{todo:true}});
  const ids=['gpt-example-instruct','gpt-example-codex','gpt-test','gpt-image-1','gpt-live-transcribe','gpt-audio'];
  answer.openai=()=>Response.json({data:ids.map(id=>({id}))});
  const menu=await api('GET','/models?provider=openai');
  delete answer.openai;
  for(const model of ids) {
    state.items=[source('openai',{model})];
    if(menu.text.some(item=>item.id===model))assert.equal((await send('todo',model)).model,model);
    else await assert.rejects(send('todo',model),{code:'AI_AUTO_PAUSED'});
  }
  assert.deepEqual(menu.text.map(item=>item.id),['gpt-test']);
  state.items=[source('gemini',{supportedGenerationMethods:['embedContent']})];
  await assert.rejects(send(),{code:'AI_AUTO_PAUSED'});
  await save({routes:{todo:{...list('openai'),effort:'high'}}});
  for(const restriction of [{efforts:['low']},{maxInputChars:1},{maxOutputTokens:1}]) {
    state.items=[source('openai',restriction)];await assert.rejects(send(),{code:'AI_AUTO_PAUSED'});
  }
  assert.equal(calls.length,2);
});

test('只选 Claude 的旧设置读不懂时保持暂停，单独改上限不清掉选择，重新指定后才放行',async t=>{
  const {sql,add,save,send,calls,state,source,api}=syntheticResources(t);
  await add('claude','gemini');state.items=[source('gemini')];
  await save({automatic:{todo:true},routes:{todo:list('claude')}});
  sql.prepare("UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.routes.todo.effort','unknown') WHERE id='ai-providers:settings'").run();
  assert.match(feature(await api('GET',''),'todo').automatic.reason,/无法识别/);
  await assert.rejects(send(),{code:'AI_AUTO_PAUSED'});
  await save({accounts:{gemini:{cap_usd:5}}});
  await assert.rejects(send(),{code:'AI_AUTO_PAUSED'});
  assert.equal(calls.length,0);
  const raw=JSON.parse(sql.prepare("SELECT detail_json FROM matrix_audit WHERE id='ai-providers:settings'").get().detail_json);
  assert.equal(raw.routes.todo.providers[0].provider,'claude');assert.equal(raw.routes.todo.effort,'unknown');
  await save({routes:{todo:list('gemini')}});
  assert.equal((await send()).model,'gemini-test');
});

test('同一句话从待办指令走到日期解析，换提示词也不能另算一次动作',async t=>{
  const {state,cli,parse,env,db,save,origin,headers}=syntheticResources(t);
  state.items=[cli('claude')];
  await save({automatic:{todo:true}});
  const text='取消明天寄书',items=[{id:'a',text:'寄书',where:'today'}];
  state.reply={text:'{"action":"none"}'};
  const response=await handleTodoCommand(db,new Request(origin+'/todo-command',{method:'POST',
    headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({text,items})}),env,origin);
  assert.equal((await response.json()).data.action,'none');
  delete state.reply;
  await assert.rejects(parse(text),{code:'AI_AUTO_DUPLICATE'});
  assert.equal(state.sent.length,1);
});

test('预占当天次数后来源过期，未投递即退回，恢复后再试只占一次',async t=>{
  const {db,sql,state,cli,save,send}=syntheticResources(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-12T03:00:00Z')});
  const source=cli('openai',{expiresAt:Date.now()+1000});
  state.items=[source];
  await save({automatic:{todo:true}});
  const prepare=db.prepare.bind(db);
  db.prepare=text=>{
    const stmt=prepare(text),run=stmt.run.bind(stmt);
    if(text.includes('INSERT INTO matrix_audit')&&!text.includes('ON CONFLICT'))stmt.run=async()=>{
      const result=await run();
      t.mock.timers.tick(1200);
      return result;
    };
    return stmt;
  };
  const used=()=>sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='review-ai.run' AND json_extract(detail_json,'$.phase')='started'").get().n;
  await assert.rejects(send(),{code:'AI_AUTO_PAUSED'});
  db.prepare=prepare;
  assert.equal(state.sent.length,0);
  assert.equal(used(),0);
  source.expiresAt=Date.now()+3600000;
  source.checkedAt=Date.now();
  await send();
  assert.equal(state.sent.length,1);
  assert.equal(used(),1);
});

const ok=text=>Response.json({status:'completed',usage:{input_tokens:10,output_tokens:5},output:[{type:'message',content:[{type:'output_text',text}]}]});
const outcome=p=>p.then(x=>x.text||x).catch(e=>e.code||e.message);
function body(t){
 const a=syntheticResources(t),{owner,headers,sql,db,env,origin}=a,dt=bodySummaryWeeks().last.end;
 sql.prepare("INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at) VALUES(?,?,'life',?,?,1,1,?,?)")
   .run(owner,randomUUID(),dt,'合成复验：肚子',dt+'T03:00:00.000Z',dt+'T03:00:00.000Z');
 const call=async (input,path='/body-summary')=>(await (await handleBodySummary(db,new Request(origin+path,{method:input?(path.endsWith('context')?'PUT':'POST'):'GET',headers:{...headers,'Content-Type':'application/json'},body:input?JSON.stringify(input):undefined}),path,owner,env,origin)).json()).data;
 const good=JSON.stringify({headline:'synthetic',stats:{bowel:5,normal:3,loose:1,hard:1,accidents:1,discomfort:2},previous:null,sections:[{title:'合成',points:['合成']}],alerts:[]});
 return {...a,call,good};
}
async function during(pending,signal,change,release){
 let timer;
 try {
  await Promise.race([signal.promise,pending.then(()=>{throw new Error('operation finished before observation')}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('observation not reached')),1500)})]);
  await change();
 }finally{clearTimeout(timer);release.resolve()}
 return pending;
}
function barrier(db,shouldHold){
 const signal=Promise.withResolvers(),release=Promise.withResolvers(),before=db.prepare.bind(db);
 db.prepare=text=>{
  const stmt=before(text),bind=stmt.bind.bind(stmt);let args=[];
  stmt.bind=(...v)=>{args=v;return bind(...v)};
  for(const method of ['all','run','first']){
   const call=stmt[method].bind(stmt);stmt[method]=async()=>{
    const result=await call();
    if(shouldHold(method,text,args)){
      db.prepare=before;signal.resolve();await release.promise;
    }
    return result;
   };
  }return stmt;
 };
 return (pending,fn)=>during(pending,signal,fn,release);
}
test('R01 手动投递前读取设置期间切到自动，停止发送',async t=>{
 const {env,db,save,add,parse,calls,answer}=syntheticResources(t);delete env.aiResourceBridge;
 await add('openai');answer.openai=()=>ok('{"text":"late"}');
 let admitted=false;
 const pause=barrier(db,(method,text,args)=>{
   if(method==='run'&&args[2]==='review-ai.run'&&JSON.parse(args[4]).phase==='started')admitted=true;
   return admitted&&method==='all'&&args[0]==='review-ai:settings';
 });
 const result=await pause(outcome(parse('下周一领取合成样本')),async()=>{const page=await save({automatic:{todo:true}});assert.equal(feature(page,'todo').now,null);assert.equal(calls.length,0)});
 assert.equal(result,'AI_AUTO_CHANGED');assert.equal(calls.length,0);
});
for(const automatic of [false,true])test('R02 '+(automatic?'自动转手动':'手动转自动')+'，成功日志写入期间切换，旧摘要不返回也不保存',async t=>{
 const {call,db,save,add,env,state,cli,answer,good}=body(t);
 if(automatic){state.items=[cli('openai')];state.reply={text:good};await save({automatic:{body:true}})}
 else {delete env.aiResourceBridge;await add('openai');answer.openai=()=>ok(good)}
 const pause=barrier(db,(method,_text,args)=>method==='run'&&args[2]==='review-ai.run'&&JSON.parse(args[4]).status==='succeeded');
 const result=await pause(outcome(call({week:'last'})),async()=>{await save({automatic:{body:!automatic}});assert.equal((await call()).last,null)});
 const persisted=(await call()).last?.headline??null;
 assert.equal(result,'AI_AUTO_CHANGED');assert.equal(persisted,null);
});
test('R03 等待首家时删除备用钥匙，不再转投',async t=>{
 const {env,sql,save,add,parse,calls,answer,api}=syntheticResources(t);delete env.aiResourceBridge;
 await add('openai','gemini');const view=await save({routes:{todo:list('openai','gemini')}});
 const oldId=provider(view,'gemini').keys[0].id,signal=Promise.withResolvers(),release=Promise.withResolvers();
 answer.openai=async()=>{signal.resolve();await release.promise;return new Response('',{status:503})};
 answer.gemini=()=>Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'{"text":"old source"}'}]}}]});
 const result=await during(outcome(parse('下周一领取合成样本')),signal,async()=>{
  const page=await api('POST','/keys/delete',{id:oldId});assert.equal(provider(page,'gemini').keys.length,0);assert.equal(calls.length,1);
 },release);
 assert.equal(result,'AI_AUTO_CHANGED');assert.equal(calls.length,1);
 assert.equal(startedRuns(sql),1);
});
test('R04 预占后被拦，确认未投递才退回当日次数',async t=>{
 const {env,db,save,add,parse,calls,answer,sql}=syntheticResources(t);delete env.aiResourceBridge;
 await add('openai');answer.openai=()=>ok('{"text":"sample"}');
 const pause=barrier(db,(method,_text,args)=>method==='run'&&args[2]==='review-ai.run'&&JSON.parse(args[4]).phase==='started');
 const result=await pause(outcome(parse('下周一领取合成样本')),()=>save({automatic:{todo:true}}));
 const use=startedRuns(sql);
 assert.equal(result,'AI_AUTO_CHANGED');assert.equal(calls.length,0);assert.equal(use,0);
});
function startedRuns(sql) {
 return sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='review-ai.run' AND json_extract(detail_json,'$.phase')='started'").get().n;
}
test('R04 手动请求已交给网络，结果不明仍计一次',async t=>{
 const {add,answer,parse,calls,sql}=syntheticResources(t);
 await add('openai');
 answer.openai=()=>{throw new Error('合成连接中断');};
 await assert.rejects(parse('下周一领取合成样本'));
 assert.equal(calls.length,1);
 assert.equal(startedRuns(sql),1);
});

for(const change of ['退出登录','切换模式'])test('R02 摘要保存语句执行前才'+change+'，仍不写入',async t=>{
  const {call,db,sql,save,add,answer,good,token}=body(t);
  await add('openai');
  answer.openai=()=>ok(good);
  const prepare=db.prepare.bind(db);
  db.prepare=text=>{
    const statement=prepare(text),bind=statement.bind.bind(statement);
    statement.bind=(...args)=>{
      const bound=bind(...args);
      if(args[2]==='body-summary.saved') {
        const run=bound.run.bind(bound);
        bound.run=async()=>{
          db.prepare=prepare;
          if(change==='退出登录')sql.prepare('DELETE FROM matrix_sessions WHERE token_hash=?').run(digest(token));
          else await save({automatic:{body:true}});
          return run();
        };
      }
      return bound;
    };
    return statement;
  };
  await assert.rejects(call({week:'last'}),{code:'AI_AUTO_CHANGED'});
  assert.equal(sql.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='body-summary.saved'").get().n,0);
});

for(const change of ['每月上限','字幕开关','其他功能','自动模式','模型','服务顺序','删除所用钥匙'])test('手动小结等待回答期间改'+change,async t=>{
  const {add,save,api,answer,call,calls,good}=body(t);
  await add('openai','gemini');
  const route=list('openai','gemini'),view=await save({routes:{body:route}});
  const keyId=provider(view,'openai').keys[0].id;
  const update={
    每月上限:()=>save({accounts:{openai:{cap_usd:50}}}),
    字幕开关:()=>save({cloud_captions:true}),
    其他功能:()=>save({todo_off:true,routes:{diary:list('gemini')}}),
    自动模式:()=>save({automatic:{body:true}}),
    模型:()=>save({routes:{body:{...route,providers:[{provider:'openai',model:'gpt-test'},route.providers[1]]}}}),
    服务顺序:()=>save({routes:{body:list('gemini','openai')}}),
    删除所用钥匙:()=>api('POST','/keys/delete',{id:keyId}),
  };
  const sent=Promise.withResolvers(),resume=Promise.withResolvers();
  answer.openai=async()=>{sent.resolve();await resume.promise;return ok(good);};
  const result=await during(outcome(call({week:'last'})),sent,update[change],resume);
  assert.equal(calls.length,1);
  if(['每月上限','字幕开关','其他功能'].includes(change)) {
    assert.equal(result.headline,'synthetic');
    assert.equal((await call()).last.headline,'synthetic');
  }else {
    assert.equal(result,'AI_AUTO_CHANGED');
    assert.equal((await call()).last,null);
  }
});
