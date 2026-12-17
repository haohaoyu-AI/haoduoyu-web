import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ISOLATED_RUN,SEGMENT_RESERVE,chunkNeed,CHUNK_CHARS,FREE_DAILY_NEURONS,FREE_TOMORROW,FREE_WAIT,LECTURE_SUMMARY_RETRY,LECTURE_TRANSCRIBE_RETRY,
  freeBudgetLeft,organizeChunks,organizeLong,parseSections,transcribeLong,transcriptPrint} from '../src/native-lecture.mjs';
import {webm,mp4} from './audio-fixtures.mjs';

// 只建记账要用的审计表，接口和 D1 一样（prepare/bind/first/run）。
function auditDb() {
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE matrix_audit (id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, entity_id TEXT, detail_json TEXT NOT NULL, created_at TEXT NOT NULL)');
  const hooks={afterFirst:null};
  const prepare=sql=>{
    const stmt=db.prepare(sql);
    const bound=args=>({
      bind:(...next)=>bound(next),
      first:async()=>{const row=stmt.get(...args)??null;hooks.afterFirst?.(sql);return row;},
      run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}}),
    });
    return bound([]);
  };
  const used=day=>{
    const row=day?db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').get('recording-free-ai:'+day)
      :db.prepare("SELECT detail_json FROM matrix_audit WHERE id LIKE 'recording-free-ai:%' ORDER BY id DESC").get();
    return row?JSON.parse(row.detail_json):null;
  };
  // 直接摆好某一天的账（模拟当天别的调用已经花掉多少）。
  const seed=(day,used,stop=0)=>db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at)
    VALUES(?,'recording-free-ai','recording.free-ai','recording-free-ai',?,'x')`).run('recording-free-ai:'+day,JSON.stringify({used,calls:0,stop}));
  return {prepare,used,seed,hooks};
}
const env=run=>({RECORDING_AI_HARD_FREE:'1',RECORDING_FREE_AI:{[ISOLATED_RUN]:run}});
const reply=sections=>({choices:[{message:{content:JSON.stringify({title:'供求',sections})},finish_reason:'stop'}],
  usage:{prompt_tokens:6000,completion_tokens:300}});
const keep=()=>{const saved=[];return {saved,save:async state=>{saved.push(structuredClone(state));}};};

test('三小时、每分钟 200 字的逐字稿按行切成每块不超过 6000 字，一块问一次，合起来一个字不少',async()=>{
  const lines=Array.from({length:180},(_,i)=>'['+String(i).padStart(2,'0')+':00] '+'学'.repeat(200));
  const source=lines.join('\n');
  const chunks=organizeChunks(source);
  assert.ok(chunks.every(chunk=>chunk.length<=CHUNK_CHARS));
  assert.equal(chunks.join('\n'),source);
  const db=auditDb(),seen=[],{saved,save}=keep();
  const result=await organizeLong(db,env(async(model,input)=>{
    assert.equal(model,'@cf/zai-org/glm-4.7-flash');
    assert.equal(input.chat_template_kwargs.enable_thinking,false);
    assert.equal(input.response_format.type,'json_object');
    assert.ok(input.max_completion_tokens<=2000);
    const chunk=input.messages.at(-1).content.replace(/^逐字稿：\n/u,'');
    seen.push(chunk);
    const at=chunk.match(/^\[([^\]]+)\]/u)[1];
    return reply([{title:'第'+seen.length+'块',at,points:['讲到 '+at]},{title:'编的时间',at:'99:99',points:['不跳转']}]);
  }),source,null,{save,more:()=>true});
  assert.equal(result.done,true);
  assert.deepEqual(seen,chunks);
  assert.equal(result.organized.title,'供求');
  assert.equal(result.organized.sections.length,chunks.length*2);
  assert.deepEqual(result.organized.sections.filter(s=>s.at).map(s=>s.at),chunks.map(chunk=>chunk.match(/^\[([^\]]+)\]/u)[1]));
  // 每块调用前先存「这一块第几次试」，整理完马上存进度（最后一块也存），中途被掐断也知道试过几次、做到哪。
  assert.equal(saved.length,chunks.length*2);
  assert.deepEqual(saved.slice(-2).map(state=>[state.next,state.fails]),[[chunks.length-1,1],[chunks.length,0]]);
  // 旧版网页认得的格式也写一份：一句话、要点、提纲。
  assert.equal(result.organized.one_line,'供求');
  assert.deepEqual(result.organized.points.slice(0,2),['讲到 00:00','不跳转']);
  assert.deepEqual(result.organized.outline[0],{at:'00:00',text:'第1块'});
  assert.deepEqual(result.organized.quotes,[]);
  // 记账：每块按 token 对账（6000 进、300 出，约 44）。
  assert.equal(db.used().calls,chunks.length);
  assert.equal(db.used().used,chunks.reduce((sum,c)=>sum+Math.ceil(chunkNeed(c)),0));
});

test('一行特别长也照样切开，不切坏表情，结尾不丢',()=>{
  const source='[00:00] '+'课堂体验🎶'.repeat(18000)+'\n[2:59:56] 结尾作业';
  const chunks=organizeChunks(source);
  assert.ok(chunks.length>2);
  assert.ok(chunks.every(chunk=>chunk.isWellFormed()&&chunk.length<=CHUNK_CHARS));
  assert.equal(chunks.join(''),source.replace('\n',''));
  assert.equal(chunks.at(-1),'[2:59:56] 结尾作业');
});

test('中途断了从存下的进度接着整理，不重做已整理的块；逐字稿变了就从头来',async()=>{
  const source=Array.from({length:40},(_,i)=>'[00:'+String(i).padStart(2,'0')+'] '+'讲'.repeat(400)).join('\n');
  const chunks=organizeChunks(source);
  assert.ok(chunks.length>=3);
  let asked=0;
  const run=env(async()=>{asked++;return reply([{title:'块'+asked,points:['要点'+asked]}]);});
  const first=keep();
  const part=await organizeLong(auditDb(),run,source,null,{save:first.save,more:()=>false});
  assert.equal(part.done,false);
  assert.deepEqual(part.progress,{v:2,title:'供求',sections:[{title:'块1',points:['要点1']}],next:1,fp:transcriptPrint(source),fails:0});
  const rest=await organizeLong(auditDb(),run,source,part.progress,{save:async()=>{},more:()=>true});
  assert.equal(asked,chunks.length);
  assert.deepEqual(rest.organized.sections.map(s=>s.title),chunks.map((_,i)=>'块'+(i+1)));
  asked=0;
  const changed=await organizeLong(auditDb(),run,source+'\n[01:00] 补上的结尾',part.progress,{save:async()=>{},more:()=>true});
  assert.equal(changed.organized.sections[0].title,'块1');
  assert.equal(asked,organizeChunks(source+'\n[01:00] 补上的结尾').length);
});

test('只调专用的免费绑定，而且要明确打开；没开时一次也不调用、不记账',async()=>{
  let calls=0;
  const run=async()=>{calls++;throw Error('unexpected invocation');};
  for(const e of [{RECORDING_AI_HARD_FREE:'1',RECORDING_FREE_AI:{run}},{RECORDING_AI_HARD_FREE:'0',RECORDING_FREE_AI:{run}},{},{RECORDING_AI_HARD_FREE:'1',AI:{run}}]) {
    const db=auditDb();
    await assert.rejects(organizeLong(db,e,'[00:00] 课堂内容',null,{save:async()=>{},more:()=>true}),{message:FREE_WAIT});
    await assert.rejects(transcribeLong(db,e,Buffer.alloc(128),{start_ms:0,duration_ms:60000}),{message:FREE_WAIT});
    assert.equal(db.used(),null);
    assert.equal(await freeBudgetLeft(db,e),0);
  }
  assert.equal(calls,0);
});

test('每天的免费额度：3036 当天停下不再调用，429 只是稍后再试，明天自动换新的一天；坏输入报转写未完成',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-17T23:59:00Z')});
  const db=auditDb(),minute=webm(60);
  let calls=0;
  const fails=error=>env(async()=>{calls++;throw error;});
  await assert.rejects(transcribeLong(db,fails({status:429}),minute,{duration_ms:60000}),{message:FREE_WAIT});
  await assert.rejects(transcribeLong(db,fails(Object.assign(Error('3040: Capacity temporarily exceeded'),{code:3040})),minute,{duration_ms:60000}),{message:FREE_WAIT});
  assert.equal(await freeBudgetLeft(db,fails({})),FREE_DAILY_NEURONS-2*SEGMENT_RESERVE);
  await assert.rejects(transcribeLong(db,fails(Error('3036: You have used up your daily free allocation of 10,000 neurons.')),minute,{duration_ms:60000}),{message:FREE_TOMORROW});
  assert.equal(calls,3);
  // 今天不再去问模型。
  await assert.rejects(transcribeLong(db,fails(Error('never')),minute,{duration_ms:60000}),{message:FREE_TOMORROW});
  await assert.rejects(organizeLong(db,fails(Error('never')),'[00:00] 课',null,{save:async()=>{},more:()=>true}),{message:FREE_TOMORROW});
  assert.equal(calls,3);
  assert.equal(await freeBudgetLeft(db,fails({})),0);
  // 过了 UTC 零点（北京时间早上 8 点）：新的一天。
  t.mock.timers.setTime(Date.parse('2026-12-18T00:00:01Z'));
  assert.equal(await freeBudgetLeft(db,fails({})),FREE_DAILY_NEURONS);
  await assert.rejects(transcribeLong(db,fails(Error('bad format')),minute,{duration_ms:60000}),{message:LECTURE_TRANSCRIBE_RETRY});
  assert.equal(calls,4);
  // 读不出时长（不是录音文件、文件坏了）或者一段超过 15 分钟：算不出上界，不调用、不记账，等待核对。
  const before=db.used('2026-12-18');
  for(const bytes of [Buffer.alloc(128),webm(16*60),mp4(16*60)])
    await assert.rejects(transcribeLong(db,fails(Error('never')),bytes,{duration_ms:60000}),{code:'AUDIO_WAIT'});
  assert.equal(calls,4);
  assert.deepEqual(db.used('2026-12-18'),before);
  // 上界放不下就不调用：今天已经记到 8900，按整段上限预扣，等明天。
  db.seed('2026-12-19',8900);
  t.mock.timers.setTime(Date.parse('2026-12-19T03:00:00Z'));
  await assert.rejects(transcribeLong(db,fails(Error('never')),webm(180),{duration_ms:180000}),{message:FREE_TOMORROW});
  assert.equal(calls,4);
  assert.equal(db.used('2026-12-19').used,8900);
});

test('9000 真封顶：按整段上限预扣，报的时长偏短也不放行；模型报的比上界还长就停掉当天；两个请求同时来只放得下一个',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-17T03:00:00Z')});
  let calls=0;
  const heard=seconds=>env(async()=>{calls++;return {text:'课',segments:[{start:0,text:'课'}],transcription_info:{duration:seconds}};});
  // 客户端说只有 1 分钟，文件其实 10 分钟：按 15 分钟上限预扣，8750 加上去超了，不调用。
  const short=auditDb();
  short.seed('2026-12-17',8750);
  await assert.rejects(transcribeLong(short,heard(600),webm(600,{size:1_200_000}),{duration_ms:60000}),{message:FREE_TOMORROW});
  assert.equal(calls,0);
  assert.equal(short.used().used,8750);
  // 8200 时放得下：调完仍占整段，不超 9000。
  const fits=auditDb();
  fits.seed('2026-12-17',8200);
  await transcribeLong(fits,heard(600),webm(600),{duration_ms:60000});
  assert.equal(calls,1);
  assert.equal(fits.used().used,8200+SEGMENT_RESERVE);
  // 即使文件时间戳本身偏短，按模型听到的完整 15 分钟计也放得下。
  const misleading=auditDb();
  misleading.seed('2026-12-17',8500);
  await assert.rejects(transcribeLong(misleading,heard(900),webm(60),{duration_ms:60000}),{message:FREE_TOMORROW});
  assert.equal(calls,1);
  // 模型回报甚至超出支持的整段上限：不改预扣，这一天到此为止。
  const over=auditDb();
  await transcribeLong(over,heard(960),webm(600),{duration_ms:600000});
  assert.deepEqual(over.used(),{used:SEGMENT_RESERVE,calls:1,stop:1});
  await assert.rejects(transcribeLong(over,heard(60),webm(60),{duration_ms:60000}),{message:FREE_TOMORROW});
  assert.equal(calls,2);
  // 两个请求同时来：8200 只剩一段 10 分钟的位置，只有一个调得到模型。
  const both=auditDb();
  both.seed('2026-12-17',8200);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const slow=env(async()=>{calls++;await gate;return {text:'课',segments:[],transcription_info:{duration:600}};});
  const results=Promise.allSettled([transcribeLong(both,slow,webm(600),{duration_ms:600000}),transcribeLong(both,slow,webm(600),{duration_ms:600000})]);
  await new Promise(resolve=>setImmediate(resolve));
  release();
  const settled=await results;
  assert.deepEqual(settled.map(item=>item.status).sort(),['fulfilled','rejected']);
  assert.equal(settled.find(item=>item.status==='rejected').reason.message,FREE_TOMORROW);
  assert.equal(calls,3);
  assert.ok(both.used().used<=FREE_DAILY_NEURONS);
  const full=auditDb();
  full.seed('2026-12-17',8200);
  await transcribeLong(full,heard(900),webm(60),{duration_ms:60000});
  assert.equal(full.used().used,8200+SEGMENT_RESERVE);
});

test('跨北京时间早上 8 点：领票后跨了日界就退旧票、按新的一天重领；旧一天的 3036 迟到也只停旧的一天，新的一天接着转',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-17T23:59:59.900Z')});
  const db=auditDb();
  // 领票那一下刚好跨过 UTC 零点：旧一天退回 0，账记在新的一天。
  db.hooks.afterFirst=sql=>{if(/RETURNING id/.test(sql)&&Date.now()<Date.parse('2026-12-18T00:00:00Z'))t.mock.timers.setTime(Date.parse('2026-12-18T00:00:00.100Z'));};
  await transcribeLong(db,env(async()=>({text:'课',segments:[],transcription_info:{duration:60}})),webm(60),{duration_ms:60000});
  db.hooks.afterFirst=null;
  assert.equal(db.used('2026-12-17').used,0);
  assert.equal(db.used('2026-12-18').used,SEGMENT_RESERVE);
  // 07:59:59 发出、旧一天额度用完的 3036 在 08:00:01 才回来：只停旧的一天，这次当普通等待，新的一天照常。
  t.mock.timers.setTime(Date.parse('2026-12-18T23:59:59.500Z'));
  const late=env(async()=>{t.mock.timers.setTime(Date.parse('2026-12-19T00:00:01Z'));throw Error('3036: daily free allocation used up');});
  await assert.rejects(transcribeLong(db,late,webm(60),{duration_ms:60000}),{message:FREE_WAIT});
  assert.equal(db.used('2026-12-18').stop,1);
  assert.equal(db.used('2026-12-19'),null);
  assert.equal(await freeBudgetLeft(db,env(async()=>({}))),FREE_DAILY_NEURONS);
  // 同一天里回来的 3036 照旧停当天，说「每天早上 8 点刷新后接着转」。
  const same=env(async()=>{throw Error('3036: daily free allocation used up');});
  await assert.rejects(transcribeLong(db,same,webm(60),{duration_ms:60000}),{message:FREE_TOMORROW});
  assert.equal(db.used('2026-12-19').stop,1);
  assert.doesNotMatch(FREE_TOMORROW,/明早|明天/);
  assert.match(FREE_TOMORROW,/每天早上 8 点/);
});

test('转文字：每句换成整条录音里的时间，夹在中间的片尾话和提示词回显扔掉，整条只有片尾话的留着等确认',async()=>{
  const db=auditDb();
  const said=segments=>env(async(model,input)=>{
    assert.equal(model,'@cf/openai/whisper-large-v3-turbo');
    assert.equal(input.language,'zh');assert.equal(input.vad_filter,true);
    assert.equal(Buffer.from(input.audio,'base64').length,100);
    return {text:segments.map(s=>s.text).join(''),segments,transcription_info:{duration:600}};
  });
  const seg={start_ms:3_600_000,duration_ms:600_000};
  const got=await transcribeLong(db,said([
    {start:0,text:'以下是普通话的句子，使用简体中文和标点。'},
    {start:1.2,text:'今天讲需求曲线。'},
    {start:61,text:'请不吝点赞订阅转发打赏支持明镜与点点栏目'},
    {start:62,text:'没声音时编出来的', no_speech_prob:0.9,avg_logprob:-1.5},
    {start:125.4,text:' 价格上升，需求下降。 '},
  ]),webm(600,{size:100}),seg);
  assert.deepEqual(got,{text:'[1:00:01] 今天讲需求曲线。\n[1:02:05] 价格上升，需求下降。',model:'@cf/openai/whisper-large-v3-turbo'});
  assert.equal((await transcribeLong(db,said([{start:3,text:'谢谢观看'}]),webm(600,{size:100}),{start_ms:0})).text,'[00:03] 谢谢观看');
  assert.equal((await transcribeLong(db,said([{start:0,text:'以下是普通话的句子。'}]),webm(600,{size:100}),{start_ms:0})).text,'');
  // 每次按模型报的 10 分钟对账（46.63 × 10 ≈ 467）。
  assert.deepEqual(db.used(),{used:3*SEGMENT_RESERVE,calls:3,stop:0});
});

test('整理结果只认小标题 + 要点：时间不在这一块里的不拿去跳转，空的去掉',()=>{
  const chunk='[03:15] 开场\n[12:40] 供给';
  assert.deepEqual(parseSections(JSON.stringify({title:'经济学',sections:[
    {title:'开场',at:'03:15',points:['讲了开场',' ']},
    {title:'编的',at:'[12:40]',points:['时间带方括号也认']},
    {title:'没要点',at:'12:40',points:[]},
    {title:'越界',at:'99:99',points:['不跳转']},
  ]}),chunk),{title:'经济学',sections:[
    {title:'开场',at:'03:15',points:['讲了开场']},
    {title:'编的',at:'12:40',points:['时间带方括号也认']},
    {title:'越界',points:['不跳转']},
  ]});
  for(const bad of ['', 'invalid', '{}', '{"sections":[]}', '{"sections":[{"title":"空","points":[]}]}'])assert.equal(parseSections(bad,chunk),null);
});

test('整理被截断或读不出来都算没整理好：记下这一块错了几次，进度不前进',async()=>{
  const source='[00:00] 记录';
  for(const response of [{error:{code:400}},{choices:[{message:{content:'{}'}}]},
    {choices:[{message:{content:JSON.stringify({sections:[{title:'要点',points:['半截']}]})},finish_reason:'length'}]},
    {response:{sections:[{title:'要点',points:['半截']}]},finish_reason:'length'},{response:'invalid'}]) {
    const {saved,save}=keep();
    await assert.rejects(organizeLong(auditDb(),env(async()=>response),source,{v:2,title:'',sections:[],next:0,fp:transcriptPrint(source),fails:1},
      {save,more:()=>true}),error=>error.message===LECTURE_SUMMARY_RETRY&&error.fails===2);
    assert.deepEqual(saved.map(state=>[state.next,state.fails]),[[0,2]]);
  }
  // JSON 模式下有的绑定直接回解析好的对象。
  const parsed=await organizeLong(auditDb(),env(async()=>({response:{sections:[{title:'要点',points:['好了']}]}})),source,null,
    {save:async()=>{},more:()=>true});
  assert.deepEqual(parsed.organized.sections,[{title:'要点',points:['好了']}]);
});

test('整理被运行时掐断也算一次：调用前先存「第几次试」，三次后不再自动调，本人点重试从头计次；等额度那次还回去',async()=>{
  const source=Array.from({length:40},(_,i)=>'[00:'+String(i).padStart(2,'0')+'] '+'讲'.repeat(400)).join('\n');
  let progress=null,asked=0;
  const save=async state=>{progress=structuredClone(state);};
  // 模型一直不回来（请求被掐断时就是这样，catch 也进不去）：只看调用前存下的进度。
  const hang=env(async()=>{asked++;return new Promise(()=>{});});
  for(let kill=1;kill<=3;kill++) {
    void organizeLong(auditDb(),hang,source,progress,{save,more:()=>true});
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual([progress.next,progress.fails],[0,kill]);
  }
  assert.equal(asked,3);
  // 第四回：不再调模型，直接停在能点重试的失败。
  await assert.rejects(organizeLong(auditDb(),hang,source,progress,{save,more:()=>true}),
    error=>error.message===LECTURE_SUMMARY_RETRY&&error.fails===3);
  assert.equal(asked,3);
  // 等额度没真调到模型：次数还回去。
  const busy=env(async()=>{throw {status:429};});
  await assert.rejects(organizeLong(auditDb(),busy,source,progress,{save,more:()=>true,manual:true}),{message:FREE_WAIT});
  assert.deepEqual([progress.next,progress.fails],[0,0]);
  // 本人点重试：从头计次，接着整理完；最后一块整理完也先存进度。
  const ok=env(async()=>reply([{title:'块',points:['要点']}]));
  const states=[];
  const done=await organizeLong(auditDb(),ok,source,{...progress,fails:3},{save:async state=>{states.push(state);},more:()=>true,manual:true});
  assert.equal(done.done,true);
  assert.deepEqual([states.at(-1).next,states.at(-1).fails],[organizeChunks(source).length,0]);
  // 收尾写入前被掐断：拿最后存下的进度再来，一次模型也不调就整理好。
  let again=0;
  const final=await organizeLong(auditDb(),env(async()=>{again++;return reply([]);}),source,states.at(-1),{save:async()=>{},more:()=>true});
  assert.equal(again,0);
  assert.deepEqual(final.organized.sections,done.organized.sections);
});

test('签名任务领票期间授权到期，不发请求，未使用的票退回当天',async t=>{
  const {signedEnvironment,subscriptionDigest}=await import('../src/recording-free-plan.mjs');
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-17T12:00:00Z')});
  const page={success:true,result_info:{page:1,count:0,total_count:0},result:[]};
  const version='11111111-1111-4111-8111-111111111111',account='a'.repeat(32),now=Date.now();
  const grant={allow:true,account,script:'fixture',keyid:'fixture',plan:'Workers Free',
    subscriptions:subscriptionDigest(page),verifiedAt:now,expiresAt:now+20};
  let calls=0;
  const signed=signedEnvironment({RECORDING_AI_HARD_FREE:'1',RECORDING_SIGNED_TRANSCRIBE:'1',
    RECORDING_TRANSCRIBE_KEY_ID:'fixture',RECORDING_FREE_AI:{run:()=>{calls++;}},
    RECORDING_CF_ACCOUNT:account,RECORDING_CF_SCRIPT:'fixture',CF_VERSION_METADATA:{id:version},
    RECORDING_FREE_APPROVAL:JSON.stringify(grant),RECORDING_CF_READ_TOKEN:'synthetic'},'fixture');
  t.mock.method(globalThis,'fetch',async url=>Response.json(url.endsWith('/subscriptions')?page:{success:true,
    result:{id:version,resources:{bindings:[
      {type:'secret_text',name:'RECORDING_FREE_APPROVAL'},{type:'secret_text',name:'RECORDING_CF_READ_TOKEN'},
      {type:'ai',name:'RECORDING_FREE_AI'},{type:'version_metadata',name:'CF_VERSION_METADATA'}]}}}));
  const db=auditDb();
  db.hooks.afterFirst=sql=>{if(sql.includes('RETURNING id'))t.mock.timers.tick(20);};
  await assert.rejects(organizeLong(db,signed,'第一段课堂。',null,{save:async()=>{},more:()=>true}),{message:FREE_WAIT});
  assert.equal(calls,0);
  assert.deepEqual(db.used(),{used:0,calls:0,stop:0});
});
