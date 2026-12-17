import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {CHUNK_CHARS,FREE_DAILY_NEURONS,FREE_TOMORROW,FREE_WAIT,LECTURE_SUMMARY_RETRY,LECTURE_TRANSCRIBE_RETRY,
  freeBudgetLeft,organizeChunks,organizeLong,parseSections,transcribeLong,transcriptPrint} from '../src/native-lecture.mjs';

// 只建记账要用的审计表，接口和 D1 一样（prepare/bind/first/run）。
function auditDb() {
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE matrix_audit (id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, entity_id TEXT, detail_json TEXT NOT NULL, created_at TEXT NOT NULL)');
  const prepare=sql=>{
    const stmt=db.prepare(sql);
    const bound=args=>({
      bind:(...next)=>bound(next),
      first:async()=>stmt.get(...args)??null,
      run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}}),
    });
    return bound([]);
  };
  const used=()=>{
    const row=db.prepare("SELECT detail_json FROM matrix_audit WHERE id LIKE 'recording-free-ai:%' ORDER BY id DESC").get();
    return row?JSON.parse(row.detail_json):null;
  };
  return {prepare,used};
}
const env=run=>({RECORDING_AI_HARD_FREE:'1',RECORDING_FREE_AI:{run}});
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
  assert.equal(saved.length,chunks.length-1);
  // 记账：每块按 token 对账（6000 进、300 出，约 44）。
  assert.equal(db.used().calls,chunks.length);
  assert.equal(db.used().used,chunks.length*Math.ceil(6000*5500/1e6+300*36400/1e6));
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
  for(const e of [{RECORDING_AI_HARD_FREE:'0',RECORDING_FREE_AI:{run}},{},{RECORDING_AI_HARD_FREE:'1',AI:{run}}]) {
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
  const db=auditDb();
  let calls=0;
  const fails=error=>env(async()=>{calls++;throw error;});
  await assert.rejects(transcribeLong(db,fails({status:429}),Buffer.alloc(32),{duration_ms:60000}),{message:FREE_WAIT});
  await assert.rejects(transcribeLong(db,fails(Object.assign(Error('3040: Capacity temporarily exceeded'),{code:3040})),Buffer.alloc(32),{duration_ms:60000}),{message:FREE_WAIT});
  assert.equal(await freeBudgetLeft(db,fails({})),FREE_DAILY_NEURONS);
  await assert.rejects(transcribeLong(db,fails(Error('3036: You have used up your daily free allocation of 10,000 neurons.')),Buffer.alloc(32),{duration_ms:60000}),{message:FREE_TOMORROW});
  assert.equal(calls,3);
  // 今天不再去问模型。
  await assert.rejects(transcribeLong(db,fails(Error('never')),Buffer.alloc(32),{duration_ms:60000}),{message:FREE_TOMORROW});
  await assert.rejects(organizeLong(db,fails(Error('never')),'[00:00] 课',null,{save:async()=>{},more:()=>true}),{message:FREE_TOMORROW});
  assert.equal(calls,3);
  assert.equal(await freeBudgetLeft(db,fails({})),0);
  // 过了 UTC 零点（北京时间早上 8 点）：新的一天。
  t.mock.timers.setTime(Date.parse('2026-12-18T00:00:01Z'));
  assert.equal(await freeBudgetLeft(db,fails({})),FREE_DAILY_NEURONS);
  await assert.rejects(transcribeLong(db,fails(Error('bad format')),Buffer.alloc(128),{duration_ms:60000}),{message:LECTURE_TRANSCRIBE_RETRY});
  assert.equal(calls,4);
  // 估计放不下就不调用：一次超过上限的直接等明天。
  await assert.rejects(transcribeLong(db,fails(Error('never')),Buffer.alloc(32),{duration_ms:200*60000}),{message:FREE_TOMORROW});
  assert.equal(calls,4);
});

test('转文字：每句换成整条录音里的时间，夹在中间的片尾话和提示词回显扔掉，整条只有片尾话的留着等确认',async()=>{
  const db=auditDb();
  const said=segments=>env(async(model,input)=>{
    assert.equal(model,'@cf/openai/whisper-large-v3-turbo');
    assert.equal(input.language,'zh');assert.equal(input.vad_filter,true);
    assert.equal(Buffer.from(input.audio,'base64').length,64);
    return {text:segments.map(s=>s.text).join(''),segments,transcription_info:{duration:600}};
  });
  const seg={start_ms:3_600_000,duration_ms:600_000};
  const got=await transcribeLong(db,said([
    {start:0,text:'以下是普通话的句子，使用简体中文和标点。'},
    {start:1.2,text:'今天讲需求曲线。'},
    {start:61,text:'请不吝点赞订阅转发打赏支持明镜与点点栏目'},
    {start:62,text:'没声音时编出来的', no_speech_prob:0.9,avg_logprob:-1.5},
    {start:125.4,text:' 价格上升，需求下降。 '},
  ]),Buffer.alloc(64),seg);
  assert.deepEqual(got,{text:'[1:00:01] 今天讲需求曲线。\n[1:02:05] 价格上升，需求下降。',model:'@cf/openai/whisper-large-v3-turbo'});
  assert.equal((await transcribeLong(db,said([{start:3,text:'谢谢观看'}]),Buffer.alloc(64),{start_ms:0})).text,'[00:03] 谢谢观看');
  assert.equal((await transcribeLong(db,said([{start:0,text:'以下是普通话的句子。'}]),Buffer.alloc(64),{start_ms:0})).text,'');
  // 每次按模型报的 10 分钟对账（46.63 × 10 ≈ 467）。
  assert.deepEqual(db.used(),{used:3*467,calls:3,stop:0});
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
