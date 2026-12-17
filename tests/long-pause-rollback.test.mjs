// 回退包：长录音暂停自动转写和整理（正式站没有测试注入的假付费接口）。上传照常、标成等待；新版存下的整理进度不动；
// 不调用任何付费、免费模型；新版网页 2 分钟一段、手机里还没传完的段照收（网页录音收到 96 段）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {FREE_WAIT} from '../src/native-lecture.mjs';

function audioDb() {
  const db=new DatabaseSync(':memory:');
  const reads=[];
  const bindable=sql=>{
    if(/^SELECT/i.test(sql.trim()))reads.push(sql);
    const stmt=db.prepare(sql);
    const bound=params=>({
      bind(...args){return bound(args.map(value=>value instanceof Uint8Array?Buffer.from(value):value));},
      async run(){const info=stmt.run(...(params||[]));return {meta:{changes:Number(info.changes??0)}};},
      async first(){return stmt.get(...(params||[]))??null;},
      async all(){return {results:stmt.all(...(params||[]))};},
    });
    return bound([]);
  };
  return {reads,prepare:bindable,batch:statements=>Promise.all(statements.map(statement=>statement.run()))};
}

test('回退包：长录音上传照常、标成等待，收尾、重试、读列表都不调用模型，新版的整理进度和整理好的稿子原样留着',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const calls=[];
  const realFetch=globalThis.fetch;
  globalThis.fetch=async(url,...rest)=>{calls.push('fetch:'+String(url));return realFetch(url,...rest);};
  t.after(()=>{globalThis.fetch=realFetch;});
  // 正式站的样子：有付费钥匙、免费开关也开着，但没有测试注入的假付费接口。
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audioDb(),
    OPENAI_API_KEY:'synthetic-transcription-key',RECORDING_AI_HARD_FREE:'1',RECORDING_FREE_AI:{run:async model=>{calls.push('free:'+model);return {text:'不该调用'};}}};
  const call=async(path,{method='GET',json,raw,headers={}}={})=>{
    const h={Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,...headers};
    if(method!=='GET')h.Origin=app.origin;
    if(json!==undefined)h['Content-Type']='application/json';
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),env);
    const body=await res.json().catch(()=>null);
    return {status:res.status,data:body?.data};
  };
  const put=(path,seq,extra={})=>call(path+'/segments/'+seq,{method:'PUT',raw:Buffer.from('synthetic-webm-'+seq),headers:{'Content-Type':'audio/webm',
    'X-Segment-Start-Ms':String((seq-1)*120000),'X-Segment-Duration-Ms':'120000','X-Recording-Continues':'1',...extra}});
  // 一条新录的网页长录音：两段都收下，标成等待；收尾也只是等待。
  const id=randomUUID(),path='/recordings/'+id;
  assert.equal((await call('/recordings',{method:'POST',json:{id,mode:'long',source:'web',started_at:Date.now()}})).status,200);
  for(const seq of [1,2]) {
    const saved=await put(path,seq);
    assert.equal(saved.status,200);
    assert.equal(saved.data.segments[seq-1].error,FREE_WAIT);
  }
  // 新版网页 2 分钟一段：第 90 段也收（手机里还没传完的段）。
  assert.equal((await put(path,90)).status,200);
  const finished=(await call(path+'/finish',{method:'POST'})).data;
  assert.deepEqual([finished.status,finished.error],['failed',FREE_WAIT]);
  // 新版留下的：转好了、整理到一半的一条，和整理好的一条（新版的完成稿也写了旧版能读的要点）。
  const half=randomUUID(),done=randomUUID(),now=Date.now();
  const progress=JSON.stringify({v:2,title:'供给和需求',sections:[{title:'供给',at:'00:01',points:['价格越高卖的越多']}],next:1,fp:'abc',fails:0});
  const finishedNew=JSON.stringify({v:2,title:'需求',sections:[{title:'需求',at:'00:01',points:['价格越高买的越少']}],model:'@cf/zai-org/glm-4.7-flash',
    one_line:'需求',points:['价格越高买的越少'],outline:[{at:'00:01',text:'需求'}],quotes:[]});
  for(const [rid,status,organized] of [[half,'organizing',progress],[done,'done',finishedNew]]) {
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,started_at,duration_ms,business_day,status,error,attempts,transcript,organized,
      audio_store,audio_type,drive_state,version,created_at,updated_at) VALUES(?,?,'long','web',?,240000,?,?,NULL,1,?,?,'buffer','audio/webm','pending',1,?,?)`)
      .bind(rid,owner,now-3600000,new Date(now+8*3600000).toISOString().slice(0,10),status,'[00:01] 这一段讲了供给和需求。',organized,now-3600000,now-3600000).run();
    for(const seq of [1,2])await app.db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,transcript,model,attempts,error,updated_at)
      VALUES(?,?,?,120000,?,4,'done',?,'@cf/openai/whisper-large-v3-turbo',1,NULL,?)`)
      .bind(rid,seq,(seq-1)*120000,rid+':'+seq,'[0'+(2*seq-2)+':01] '+'这一段讲了供给和需求的关系，价格怎样随着两边变化。'.repeat(3),now-3600000).run();
  }
  // 主包已确认的片尾短句，暂停时重复收尾和重试不得重新打回待确认，也不抹掉整理进度。
  const text='[00:00] 谢谢观看。',confirmed=JSON.stringify({...JSON.parse(progress),
    confirmed_sha256:createHash('sha256').update(text).digest('hex')});
  const held=randomUUID();
  await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,started_at,duration_ms,business_day,status,error,attempts,transcript,organized,
    audio_store,audio_type,drive_state,version,created_at,updated_at)
    SELECT ?,user_id,mode,source,started_at,duration_ms,business_day,'organizing','等待整理',attempts,?,?,audio_store,audio_type,drive_state,version,
      created_at,updated_at FROM matrix_recordings WHERE id=?`).bind(held,text,confirmed,half).run();
  await app.db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,transcript,model,attempts,updated_at)
    VALUES(?,1,0,240000,?,4,'done',?,'whisper',1,?)`).bind(held,held+':1',text,now).run();
  for(const action of ['finish','retry']) {
    const result=await call('/recordings/'+held+'/'+action,{method:'POST'});
    assert.equal(result.data.error,FREE_WAIT);
    assert.deepEqual(result.data.organized,JSON.parse(confirmed));
  }
  await app.db.prepare("UPDATE matrix_recordings SET organized=NULL,error='可能没录到说话' WHERE id=?").bind(held).run();
  const accepted=await call('/recordings/'+held+'/confirm',{method:'POST'});
  assert.equal(accepted.status,200);
  assert.equal(accepted.data.organized.confirmed_sha256,JSON.parse(confirmed).confirmed_sha256);
  // 打开列表（带写入身份，旧版会顺手补转）、点开、收尾、重试：都不调用模型，进度不动。
  const attempts=async()=>app.db.prepare('SELECT seq,attempts,status FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq').bind(id).all();
  const before=(await attempts()).results;
  env.RECORDING_AUDIO.reads.length=0;
  assert.equal((await call('/recordings')).status,200);
  for(const step of [()=>call('/recordings/'+half),()=>call('/recordings/'+half+'/finish',{method:'POST',headers:{Prefer:'return=minimal'}}),
    ()=>call('/recordings/'+half+'/retry',{method:'POST'}),()=>call(path+'/retry/1',{method:'POST'}),()=>call(path+'/retry',{method:'POST'})])
    assert.equal((await step()).status,200);
  assert.deepEqual(env.RECORDING_AUDIO.reads,[],'暂停期间不重读原声');
  assert.deepEqual((await attempts()).results,before,'不消耗原有分段的尝试次数');
  const kept=await app.db.prepare('SELECT status,error,organized,transcript FROM matrix_recordings WHERE id=?').bind(half).first();
  assert.equal(kept.organized,progress,'整理到一半的进度一个字不动');
  assert.deepEqual([kept.status,kept.error],['failed',FREE_WAIT]);
  assert.match(kept.transcript,/供给和需求/);
  const shown=(await call('/recordings/'+done)).data;
  assert.equal(shown.status,'done');
  assert.deepEqual(shown.organized.points,['价格越高买的越少'],'旧版页面读得到要点');
  assert.deepEqual(calls,[],'没有调用任何模型');
});
