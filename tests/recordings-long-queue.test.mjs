// 长录音后台（runLongQueue）的几种走法：等了 14 天以上还能接着转、转坏三次（含被掐断、超时被列表收回）停在能点重试的失败、
// 整理被掐断也计次、段都好了的普通失败重新封存、读写次数、哪些请求会推后台。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {audioSeconds} from '../src/audio-duration.mjs';
import {ISOLATED_RUN,FREE_TOMORROW,LECTURE_SUMMARY_RETRY,LECTURE_TRANSCRIBE_RETRY} from '../src/native-lecture.mjs';
import {LONG_WINDOW} from '../src/recording-audio.mjs';
import {runLongQueue} from '../src/recordings.mjs';
import {ensureRecordingSchema} from '../src/recording-schema.mjs';
import {webm} from './audio-fixtures.mjs';

const TICK=10*60*1000+1000;
const QUOTA=()=>Object.assign(new Error('3036: You have used up your daily free allocation of 10,000 neurons.'),{code:3036});
const NEXT_LONG='ORDER BY r.updated_at LIMIT 1';

// 临时音频库：记下发了几条 SQL（便宜的路上一条都不该有）。
function audioDb() {
  const db=new DatabaseSync(':memory:'),log=[];
  const bindable=sql=>{
    const stmt=db.prepare(sql);
    const bound=params=>({
      bind(...args){return bound(args.map(value=>value instanceof Uint8Array?Buffer.from(value):value));},
      async run(){log.push(sql);const info=stmt.run(...(params||[]));return {meta:{changes:Number(info.changes??0)}};},
      async first(){log.push(sql);return stmt.get(...(params||[]))??null;},
      async all(){log.push(sql);return {results:stmt.all(...(params||[]))};},
    });
    return bound([]);
  };
  return {db,log,prepare:bindable,batch:statements=>Promise.all(statements.map(statement=>statement.run()))};
}
// 主库套一层，记下每条 SQL 和参数。
function counted(db,log) {
  const wrap=(stmt,sql,args=[])=>({sql,real:stmt,
    bind:(...next)=>wrap(stmt.bind(...next),sql,next),
    first:(...rest)=>{log.push({sql,args});return stmt.first(...rest);},
    all:()=>{log.push({sql,args});return stmt.all();},
    run:()=>{log.push({sql,args});return stmt.run();},
    raw:(...rest)=>{log.push({sql,args});return stmt.raw(...rest);},
  });
  return {prepare:sql=>wrap(db.prepare(sql),sql),batch:statements=>{
    for(const statement of statements)log.push({sql:statement.sql,args:[]});
    return db.batch(statements.map(statement=>statement.real));
  }};
}
const isRead=entry=>/^\s*(?:SELECT|WITH)\b/i.test(entry.sql);

// 一条网页长录音：每段 3 分钟（或指定分钟），原声最后一个字节是记号，假模型按它回「第几段」。
async function longFixture(t) {
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const audio=audioDb();
  const f={app,owner,audio,heard:[],organized:0};
  // 每段四十多个字：一段课只有两三句会被当成「可能没录到说话」等本人确认。
  const said=()=>'第'+f.heard.at(-1)+'段讲完了。'+'这一段讲了供给和需求的关系，价格怎样随着两边变化。'.repeat(2);
  f.speak=input=>({text:said(),segments:[{start:1,end:4,text:said()}],transcription_info:{duration:audioSeconds(Buffer.from(input.audio,'base64'))}});
  f.summary=()=>({choices:[{message:{content:JSON.stringify({title:'补转',sections:[{title:'补转',at:'00:01',points:['都转好了']}]})},finish_reason:'stop'}],
    usage:{prompt_tokens:200,completion_tokens:80}});
  f.whisper=f.speak;f.glm=f.summary;
  f.env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audio,
    REVIEW_AI_FETCH:async()=>Response.json({text:'今天下午去公园散步，看到很多人在放风筝。'}),OPENAI_API_KEY:'synthetic-transcription-key',
    RECORDING_AI_HARD_FREE:'1',RECORDING_FREE_AI:{[ISOLATED_RUN]:async(model,input)=>{
      if(model.includes('whisper')){f.heard.push(Buffer.from(input.audio,'base64').at(-1));return f.whisper(input);}
      f.organized++;return f.glm(input);
    }}};
  f.call=async(path,{method='GET',json,raw,headers={},ctx}={})=>{
    const h={Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,...headers};
    if(method!=='GET')h.Origin=app.origin;
    if(json!==undefined)h['Content-Type']='application/json';
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),f.env,ctx);
    const bytes=Buffer.from(await res.arrayBuffer());
    const body=(res.headers.get('content-type')||'').includes('json')?JSON.parse(bytes.toString('utf8')):null;
    return {status:res.status,data:body?.data,error:body?.error,bytes};
  };
  f.open=async({mark=0,mode='long',minutes=3}={})=>{
    const id=randomUUID(),path='/recordings/'+id;
    assert.equal((await f.call('/recordings',{method:'POST',json:{id,mode,source:'web',started_at:Date.now()}})).status,200);
    return {id,path,mark,minutes};
  };
  f.put=async(lesson,seq)=>{
    const put=await f.call(lesson.path+'/segments/'+seq,{method:'PUT',raw:webm(lesson.minutes*60,{fill:lesson.mark+seq}),headers:{'Content-Type':'audio/webm',
      'X-Segment-Start-Ms':String((seq-1)*lesson.minutes*60000),'X-Segment-Duration-Ms':String(lesson.minutes*60000),'X-Recording-Continues':'1'}});
    assert.equal(put.status,200,JSON.stringify(put.error));
  };
  f.finish=lesson=>f.call(lesson.path+'/finish',{method:'POST',headers:{Prefer:'respond-async'}});
  f.lesson=async(segs,{finish=true,...options}={})=>{
    const lesson=await f.open(options);
    for(const seq of segs)await f.put(lesson,seq);
    if(finish)await f.finish(lesson);
    return lesson;
  };
  f.detail=async id=>(await f.call('/recordings/'+id)).data;
  f.step=()=>runLongQueue(app.db,f.env);
  // 模型一直不回（运行时到点把这次请求掐掉）：等它领到再往下走。
  f.hang=()=>{
    const entered=Promise.withResolvers();
    const run=()=>{entered.resolve();return new Promise(()=>{});};
    return {run,entered:entered.promise};
  };
  return f;
}

test('已收尾、在等额度的长录音过了 14 天还能接着转：点 ↻ 先转一段，后台每次一步转完、封存、整理好；没收尾的网页长录音仍只看 14 天',async t=>{
  const f=await longFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-01T15:00:00Z')});
  f.whisper=()=>{throw QUOTA();};
  const lesson=await f.lesson([1,2,3]);
  assert.deepEqual(f.heard,[1],'额度用完以后后两段不再去问');
  const waiting=await f.detail(lesson.id);
  assert.deepEqual([waiting.status,waiting.error],['failed',FREE_TOMORROW]);
  // 另一条没收尾就丢下了（手机再没回来）。
  const lost=await f.lesson([1],{finish:false,mark:8});
  assert.deepEqual(f.heard,[1]);
  // 第 15 天，额度早回来了。
  t.mock.timers.setTime(Date.parse('2026-12-16T15:00:00Z'));
  f.whisper=f.speak;
  // 页面上的 ↻：这一次请求先转一段（一次请求只转得动一段）。
  const resumed=(await f.call(lesson.path+'/retry',{method:'POST'})).data;
  assert.deepEqual(f.heard,[1,1]);
  assert.equal(resumed.segments[0].status,'done');
  // 后台每次一步，每步最多问一次模型。
  await f.step();
  assert.deepEqual(f.heard,[1,1,2]);
  await f.step();
  assert.deepEqual(f.heard,[1,1,2,3]);
  assert.equal((await f.detail(lesson.id)).status,'organizing');
  // 刚封存的先留给手机收尾，闲过 20 秒后台接着整理。
  await f.step();
  assert.equal(f.organized,0);
  t.mock.timers.tick(21000);
  await f.step();
  const done=await f.detail(lesson.id);
  assert.equal(done.status,'done');
  assert.equal(f.organized,1);
  assert.match(done.transcript,/第1段讲完了[^]*第2段讲完了[^]*第3段讲完了/);
  assert.equal(done.organized.points[0],'都转好了','完成稿也写一份旧版能读的要点');
  // 没收尾的那条过了 14 天：后台不碰它。
  await f.step();
  assert.deepEqual(f.heard,[1,1,2,3]);
  assert.equal((await f.detail(lost.id)).segments[0].error,FREE_TOMORROW);
});

test('补转失败分清两种：等额度不算次数；真转坏三次（模型出错，或被掐断后超时由列表收回）整条变成能点重试的失败，转好的段和原声都留着',async t=>{
  const f=await longFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-01T15:00:00Z')});
  // 两条课都是第 1 段转好、第 2 段赶上额度用完，正常收尾。
  const a=await f.open(),b=await f.open({mark:10});
  await f.put(a,1);await f.put(b,1);
  f.whisper=()=>{throw QUOTA();};
  await f.put(a,2);await f.put(b,2);
  await f.finish(a);await f.finish(b);
  assert.deepEqual(f.heard,[1,11,2]);
  for(const {id} of [a,b])assert.equal((await f.detail(id)).error,FREE_TOMORROW);
  // 第二天。a：等额度以后同一段连着三次模型出错。b：同一段连着三次被掐断（模型不回），每次过了十分钟先由打开的列表收回。
  t.mock.timers.setTime(Date.parse('2026-12-02T00:01:00Z'));
  const order=[];
  for(let round=0;round<3;round++) {
    for(let i=0;i<2;i++) {
      const hang=f.hang(),before=f.heard.length;
      f.whisper=input=>{
        if(f.heard.at(-1)===12)return hang.run();
        if(f.heard.at(-1)===2)throw new Error('model exploded');
        return f.speak(input);
      };
      await Promise.race([f.step(),hang.entered]);
      assert.equal(f.heard.length,before+1,'每步问一次模型');
      order.push(f.heard.at(-1));
    }
    t.mock.timers.tick(TICK);
    assert.equal((await f.call('/recordings')).status,200);
  }
  assert.deepEqual(order.toSorted(),[12,12,12,2,2,2].toSorted());
  // 两条都转坏满三次：整条变成能点重试的失败（不再显示等额度），后台不再问模型。
  const calls=f.heard.length;
  for(let i=0;i<3;i++){await f.step();t.mock.timers.tick(TICK);}
  assert.equal(f.heard.length,calls,'满三次以后后台不再调用');
  for(const lesson of [a,b]) {
    const row=await f.detail(lesson.id);
    assert.deepEqual([row.status,row.error,row.status_label],['failed',LECTURE_TRANSCRIBE_RETRY,LECTURE_TRANSCRIBE_RETRY]);
    assert.deepEqual(row.segments.map(seg=>seg.status),['done','failed']);
    assert.match(row.transcript,new RegExp('第'+(lesson.mark+1)+'段讲完了'));
    for(const seq of [1,2])assert.deepEqual((await f.call(lesson.path+'/segments/'+seq+'/audio')).bytes,webm(180,{fill:lesson.mark+seq}),'原声都在');
  }
  // 本人点重试：那一段重新算次数，这一次请求转好、封存、整理完。
  f.whisper=f.speak;
  const fixed=(await f.call(b.path+'/retry',{method:'POST'})).data;
  assert.equal(fixed.status,'done');
  assert.match(fixed.transcript,/第11段讲完了[^]*第12段讲完了/);
});

test('整理被掐断也计次：三次后停在能点重试的整理失败，不再预扣；本人重试从头计次整理完；段都好了的普通失败会重新封存，要本人处理的不碰',async t=>{
  const f=await longFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-01T15:00:00Z')});
  const a=await f.lesson([1,2]);
  assert.equal((await f.detail(a.id)).status,'organizing');
  t.mock.timers.tick(21000);
  for(let i=0;i<3;i++) {
    const hang=f.hang();
    f.glm=hang.run;
    f.step();
    await hang.entered;
    t.mock.timers.tick(TICK);
  }
  assert.equal(f.organized,3);
  f.glm=f.summary;
  await f.step();
  assert.equal(f.organized,3,'第四次不再调用');
  const stuck=await f.detail(a.id);
  assert.deepEqual([stuck.status,stuck.error],['failed',LECTURE_SUMMARY_RETRY]);
  assert.match(stuck.transcript,/第1段讲完了[^]*第2段讲完了/);
  t.mock.timers.tick(TICK);
  await f.step();
  assert.equal(f.organized,3,'整理失败满三次的留给本人');
  const used=JSON.parse((await f.app.db.prepare("SELECT detail_json FROM matrix_audit WHERE id='recording-free-ai:2026-12-01'").first()).detail_json);
  assert.equal(used.calls,2+3,'两段转写、三次整理，被掐断的按上界记着');
  const retried=(await f.call(a.path+'/retry',{method:'POST'})).data;
  assert.equal(retried.status,'done');
  assert.equal(f.organized,4);
  // 后台补好了最后一段、还没封存就被掐断：段都好了、整条是普通的转写失败。后台重新封存、整理。
  const b=await f.lesson([1],{mark:20});
  await f.app.db.prepare("UPDATE matrix_recordings SET status='failed',error=?,organized=NULL WHERE id=?").bind(LECTURE_TRANSCRIBE_RETRY,b.id).run();
  // 整理失败满三次的、整课没听到说话的：要本人处理，后台不碰。
  const held=[];
  for(const error of [LECTURE_SUMMARY_RETRY,'没有文字可以整理']) {
    const c=await f.lesson([1],{mark:30+held.length});
    await f.app.db.prepare("UPDATE matrix_recordings SET status='failed',error=?,organized=NULL,updated_at=0 WHERE id=?").bind(error,c.id).run();
    held.push(c);
  }
  await f.step();
  assert.equal((await f.detail(b.id)).status,'organizing');
  t.mock.timers.tick(21000);
  await f.step();
  assert.equal((await f.detail(b.id)).status,'done');
  assert.equal(f.organized,5);
  await f.step();
  for(const c of held)assert.equal((await f.detail(c.id)).status,'failed');
  assert.equal(f.organized,5);
});

test('后台一步的读写：开关关着一条 SQL 都不发；没活时只读记账、找活两次；剩 200 不够下一段、剩 150 不够下一块整理时直接略过，不读原声、不写库',async t=>{
  const f=await longFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-01T15:00:00Z')});
  const log=[],db=counted(f.app.db,log);
  await ensureRecordingSchema(db);
  const run=async(env={})=>{
    log.length=0;f.audio.log.length=0;
    const before=[f.heard.length,f.organized];
    await runLongQueue(db,{...f.env,DB:db,...env});
    assert.deepEqual([f.heard.length,f.organized],before,'没调用模型');
    return {reads:log.filter(isRead).length,writes:log.filter(entry=>!isRead(entry)).length,audio:f.audio.log.length};
  };
  for(const off of [{RECORDING_FREE_AI:{run(){throw Error('普通绑定不能调用');}}},{RECORDING_AI_HARD_FREE:'0'},{RECORDING_FREE_AI:undefined},{RECORDING_LIBRARY:'0'},{RECORDING_AUDIO:undefined}])
    assert.deepEqual(await run(off),{reads:0,writes:0,audio:0});
  assert.deepEqual(await run(),{reads:2,writes:0,audio:0},'空队列');
  // 一条 10 分钟一段、在等额度的课；今天别处已经用了 8800。
  f.whisper=()=>{throw QUOTA();};
  await f.lesson([1],{minutes:10});
  t.mock.timers.setTime(Date.parse('2026-12-02T00:01:00Z'));
  const seed=used=>f.app.db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at)
    VALUES('recording-free-ai:2026-12-02','recording-free-ai','recording.free-ai','recording-free-ai',json_object('used',?,'calls',0,'stop',0),?)
    ON CONFLICT(id) DO UPDATE SET detail_json=json_object('used',?,'calls',0,'stop',0)`).bind(used,new Date().toISOString(),used).run();
  await seed(8800);
  assert.deepEqual(await run(),{reads:2,writes:0,audio:0},'剩 200：不足一段的预留上限');
  // 余额够了照常：读一次原声、问一次模型。
  await seed(0);
  f.whisper=input=>({...f.speak(input),text:'课'.repeat(6200),segments:[{start:1,end:4,text:'课'.repeat(6200)}]});
  log.length=0;
  await runLongQueue(db,{...f.env,DB:db});
  assert.equal(f.heard.length,2);
  assert.equal(f.audio.log.filter(sql=>/^SELECT/.test(sql)).length,1,'原声只读一次');
  // 封存好、等整理的一大块（6000 字）：剩 150 不够。
  t.mock.timers.tick(21000);
  const rows=await f.app.db.prepare("SELECT status FROM matrix_recordings WHERE mode='long'").all();
  assert.deepEqual(rows.results.map(row=>row.status),['organizing']);
  await seed(8850);
  assert.deepEqual(await run(),{reads:2,writes:0,audio:0},'剩 150：下一块要约 180');
  await seed(0);
  await runLongQueue(db,{...f.env,DB:db});
  assert.equal(f.organized,1);
});

test('只有录音列表、长录音的收尾和重试才推后台；日记页、随手记和日记的收尾、重试不推；开关关着读列表也不查额度',async t=>{
  const f=await longFixture(t);
  const log=[];
  f.env.DB=counted(f.app.db,log);
  const later=[],ctx={waitUntil:work=>later.push(work)};
  const pushed=async(path,options={})=>{
    log.length=0;
    const res=await f.call(path,{...options,ctx});
    await Promise.all(later.splice(0));
    assert.equal(res.status,200,path+' '+JSON.stringify(res.error));
    return log.some(entry=>entry.sql.includes(NEXT_LONG));
  };
  const lesson=await f.lesson([1]);
  const brief=(await f.call('/recordings?mode=long&progress='+lesson.id)).data.items[0];
  assert.equal(brief.completed,1);
  assert.equal('transcript' in brief,false);
  const diary=await f.lesson([1],{mode:'diary',finish:false,mark:40});
  const expected=[
    ['/recordings?mode=diary',{},false],
    ['/recordings?mode=note',{},false],
    ['/recordings',{},true],
    ['/recordings?mode=long',{},true],
    [lesson.path,{},false],
    [lesson.path+'?step=1',{},false],
    ['/recordings?mode=long&progress='+lesson.id,{},true],
    ['/recordings?deleted=1',{},false],
    [diary.path+'?step=1',{},false],
    [diary.path+'/finish',{method:'POST'},false],
    [diary.path+'/retry',{method:'POST'},false],
    [lesson.path+'/finish',{method:'POST',headers:{Prefer:'respond-async'}},true],
    [lesson.path+'/retry',{method:'POST'},true],
  ];
  for(const [path,options,want] of expected)assert.equal(await pushed(path,options),want,path+' '+(options.method||'GET'));
  // 开关关着：列表照常，回完以后不查额度、不找活。
  f.env.RECORDING_AI_HARD_FREE='0';
  log.length=0;
  assert.equal((await f.call('/recordings',{ctx})).status,200);
  await Promise.all(later.splice(0));
  assert.equal(log.some(entry=>entry.sql.includes(NEXT_LONG)||isRead(entry)&&String(entry.args[0]).startsWith('recording-free-ai:')),false);
});

test('网页长录音头 10 分钟一段、之后 2 分钟一段，3 小时 86 段：网站收到第 96 段，第 97 段不收，分块补传也一样',async t=>{
  const f=await longFixture(t);
  const lesson=await f.open({minutes:2});
  const raw=webm(5,{fill:1});
  const put=(seq,extra={})=>f.call(lesson.path+'/segments/'+seq,{method:'PUT',raw,headers:{'Content-Type':'audio/webm',
    'X-Segment-Start-Ms':'0','X-Segment-Duration-Ms':'5000','X-Recording-Continues':'1',...extra}});
  assert.equal((await put(97)).status,400);
  assert.equal((await put(96)).status,200);
  const part=seq=>f.call(lesson.path+'/segments/'+seq+'/parts/0',{method:'PUT',raw,headers:{'Content-Type':'audio/webm',
    'X-Audio-Sha256':'0'.repeat(64),'X-Audio-Bytes':String(raw.length),'X-Segment-Start-Ms':'0','X-Segment-Duration-Ms':'5000'}});
  assert.equal((await part(97)).status,400);
  assert.notEqual((await part(96)).status,400);
});

test('无法确认时长时只等待，不记次数、不重复读原声，也不挡住后面的课；旧等待文案能自动接着转',async t=>{
  const f=await longFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-01T15:00:00Z')});
  const bad=await f.lesson([1],{minutes:16});
  const row=await f.detail(bad.id);
  assert.match(row.status_label,/等待核对时长/);
  assert.equal((await f.app.db.prepare('SELECT attempts FROM matrix_recording_segments WHERE recording_id=?').bind(bad.id).first()).attempts,0);
  f.audio.log.length=0;
  t.mock.timers.tick(TICK);
  await f.step();
  assert.deepEqual(f.heard,[]);
  assert.equal(f.audio.log.length,0);
  f.whisper=()=>{throw QUOTA();};
  const old=await f.lesson([1],{mark:3});
  for(const [table,key] of [['matrix_recordings','id'],['matrix_recording_segments','recording_id']])
    await f.app.db.prepare('UPDATE '+table+' SET error=? WHERE '+key+'=?').bind('今天的免费额度用完了，明早 8 点后自动接着转',old.id).run();
  assert.equal((await f.detail(old.id)).error,FREE_TOMORROW);
  t.mock.timers.tick(15*86400000);
  f.whisper=f.speak;
  await f.step();
  assert.deepEqual(f.heard,[4,4]);
  assert.equal((await f.detail(old.id)).status,'organizing');
});

test('余额 150 略过排在前面的转写和五条大块整理，给后面的短稿，不读原声',async t=>{
  const f=await longFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-01T15:00:00Z')});
  const runner=f.env.RECORDING_FREE_AI;
  let external=0;
  f.env.RECORDING_FREE_AI={run(){external++;}};
  const waiting=await f.lesson([1]);
  await f.call(waiting.path+'/retry',{method:'POST'});
  assert.equal(external,0);
  assert.equal((await f.detail(waiting.id)).status,'failed');
  f.env.RECORDING_FREE_AI=runner;
  f.whisper=()=>({text:'课'.repeat(6200)});
  for(let i=0;i<5;i++){t.mock.timers.tick(1000);await f.lesson([1]);}
  f.whisper=f.speak;
  t.mock.timers.tick(1000);
  const short=await f.lesson([1]);
  t.mock.timers.tick(21000);
  await f.app.db.prepare("UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.used',8850) WHERE id='recording-free-ai:2026-12-01'").run();
  f.audio.log.length=0;
  await f.step();
  assert.equal(f.audio.log.length,0);
  assert.equal(f.organized,1);
  assert.equal((await f.detail(short.id)).status,'done');
  assert.equal((await f.detail(waiting.id)).status,'failed');
});

test('10 分钟首段、旧大块逐窗准备，掐断后续传，转写失败再试只用已核验的引用',async t=>{
  const f=await longFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-01T15:00:00Z')});
  for(const legacy of [false,true]) {
    const lesson=await f.open({minutes:10}),raw=webm(600,{size:1_304_501,fill:legacy?2:1});
    const runner=f.env.RECORDING_FREE_AI;
    f.env.RECORDING_FREE_AI=undefined;
    const put=await f.call(lesson.path+'/segments/1',{method:'PUT',raw,headers:{'Content-Type':'audio/webm',
      'X-Segment-Start-Ms':'0','X-Segment-Duration-Ms':'600000','X-Recording-Continues':'1'}});
    assert.equal(put.status,200);
    await f.finish(lesson);
    const key=(await f.app.db.prepare('SELECT audio_key FROM matrix_recording_segments WHERE recording_id=?').bind(lesson.id).first()).audio_key;
    if(legacy) {
      // 这里只替换本测试内存库里的布局，保留相同的原声。
      f.audio.db.prepare('DELETE FROM recording_audio WHERE audio_key=?').run(key);
      f.audio.db.prepare('INSERT INTO recording_audio VALUES(?,0,?)').run(key,raw);
    }
    const received=[],offsets=[],hang=f.hang();
    let offset=0,calls=0;
    const run=async(model,input)=>{
      assert.equal(input.audio_reference,key);
      if(++calls===1)throw Error('offline interruption');
      return {text:'这堂课讲了供给和需求的变化。'.repeat(10)};
    };
    run.receiver={
      status(id,size){
        assert.equal(id,key);assert.equal(size,raw.length);
        if(offset<size)return {offset};
        const body=Buffer.concat(received);
        assert.equal(createHash('sha256').update(body).digest('hex'),key.split(':').at(-1));
        return {offset,reference:key,seconds:audioSeconds(body)};
      },
      append(id,start,payload){
        assert.equal(id,key);assert.equal(start,offset);
        const bytes=Buffer.from(payload,'base64');
        assert.ok(bytes.length<=LONG_WINDOW);
        received.push(bytes);offsets.push(start);offset+=bytes.length;
        if(start===0)return hang.run();
        return offset;
      },
    };
    f.env.RECORDING_FREE_AI={[ISOLATED_RUN]:run};
    f.audio.log.length=0;
    await Promise.race([f.step(),hang.entered]);
    assert.equal(offset,LONG_WINDOW);
    t.mock.timers.tick(TICK);
    for(let n=1;offset<raw.length&&n<15;n++) {
      await f.step();
      assert.equal(offset,Math.min((n+1)*LONG_WINDOW,raw.length));
      const detail=(await f.call('/recordings?mode=long&progress='+lesson.id)).data.items[0];
      assert.equal(detail.next,offset);
    }
    assert.deepEqual(offsets,Array.from({length:Math.ceil(raw.length/LONG_WINDOW)},(_,n)=>n*LONG_WINDOW));
    assert.equal(calls,0);
    const reads=f.audio.log.length;
    await f.step();
    assert.equal(calls,1);
    t.mock.timers.tick(TICK);
    await f.step();
    assert.equal(calls,2);
    assert.equal(f.audio.log.length,reads);
    assert.equal((await f.detail(lesson.id)).status,'organizing');
    assert.deepEqual((await f.call(lesson.path+'/segments/1/audio')).bytes,raw);
    f.env.RECORDING_FREE_AI=runner;
    t.mock.timers.tick(21000);
    await f.step();
  }
});
