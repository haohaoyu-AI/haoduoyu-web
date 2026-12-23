import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';
import {RECORDING_DDL} from '../src/recording-schema.mjs';
import {audioStoreFor} from '../src/recording-audio.mjs';
import {FREE_WAIT,LECTURE_TRANSCRIBE_RETRY} from '../src/native-lecture.mjs';
import {dayGroupLabel,desktopOrganized,limitRecordingWrites,monthDay,recordingStatusLabel} from '../src/recordings.mjs';
import {formatStamp,parseOrganized,stampTranscript} from '../src/recording-organize.mjs';
import {beijingDay} from '../src/lib/time.mjs';

const DAY=86_400_000;
const shiftDay=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);

function audioDb() {
  const db=new DatabaseSync(':memory:');
  const bindable=sql=>{
    const stmt=db.prepare(sql);
    const bound=params=>({
      bind(...args){return bound(args.map(value=>value instanceof Uint8Array?Buffer.from(value):value));},
      async run(){const info=stmt.run(...(params||[]));return {meta:{changes:Number(info.changes??0)}};},
      async first(){return stmt.get(...(params||[]))??null;},
      async all(){return {results:stmt.all(...(params||[]))};},
    });
    return bound([]);
  };
  return {prepare:bindable,batch:statements=>Promise.all(statements.map(statement=>statement.run()))};
}

function fakeAi() {
  const calls=[];
  let tiny=0;
  const fetch=async(url,init)=>{
    calls.push(String(url));
    if(String(url).includes('/audio/transcriptions')) {
      const form=init.body instanceof FormData?init.body:await new Response(init.body,{headers:init.headers}).formData();
      const file=form.get('file');
      const size=(await file.arrayBuffer()).byteLength;
      if(size<=3) {
        tiny+=1;
        if(tiny<=2) return new Response(JSON.stringify({error:{message:'tiny'}}),{status:400,headers:{'Content-Type':'application/json'}});
        return Response.json({text:'第二次转写成功。'});
      }
      if(size>=1000) return Response.json({text:'[00:00] 开场。[06:40] 供给。[24:15] 需求。[51:30] 货币。[1:22:05] 政策。[1:47:50] 小结。'});
      return Response.json({text:'阳台的绿萝该浇水了。'});
    }
    if(String(url).includes('/v1/responses')) {
      return Response.json({status:'completed',usage:{input_tokens:12,output_tokens:30},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({
        title:'宏观经济学 第 7 讲',one_line:'供给、需求和货币放在一节课里讲完。',
        points:['供给决定产量','需求决定价格'],
        outline:[{at:'00:00',text:'开场'},{at:'06:40',text:'供给'},{at:'99:99',text:'这段时间不在转写里'}],
        quotes:['价格是信号，不是目标。'],
      })}]}]});
    }
    return new Response('unexpected',{status:500});
  };
  return {fetch,calls};
}

function ed25519Keypair() {
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  return {privateKey,pubB64:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')};
}
function signRecording({privateKey,keyid,origin,path,method='GET',raw=null,created,expires,nonce=randomBytes(16).toString('base64url')}) {
  const now=Math.floor(Date.now()/1000);
  const c=created??now,e=expires??(c+60);
  const post=method==='POST';
  const covered=post?'"@method" "@target-uri" "content-digest"':'"@method" "@target-uri"';
  const sigParams=`(${covered});created=${c};expires=${e};nonce="${nonce}";keyid="${keyid}";alg="ed25519";tag="recording-sync-v1"`;
  const digest=raw==null?null:'sha-256=:'+Buffer.from(createHash('sha256').update(raw).digest()).toString('base64')+':';
  const lines=['"@method": '+method,'"@target-uri": '+origin+path];
  if(post)lines.push('"content-digest": '+digest);
  lines.push('"@signature-params": '+sigParams);
  const sigB64=sign(null,Buffer.from(lines.join('\n'),'utf8'),privateKey).toString('base64');
  const headers={'Signature-Input':'recording='+sigParams,'Signature':'recording=:'+sigB64+':'};
  if(digest)headers['Content-Digest']=digest;
  return headers;
}

test('recording stamps, labels and organized outline stay inside the transcript',()=>{
  assert.equal(formatStamp(0),'00:00');
  assert.equal(formatStamp(400000),'06:40');
  assert.equal(formatStamp(4925000),'1:22:05');
  assert.equal(monthDay('2026-12-09'),'12月9日');
  assert.equal(dayGroupLabel('2026-12-09','2026-12-09'),'今天 · 12月9日 周三');
  assert.equal(dayGroupLabel('2026-12-08','2026-12-09'),'昨天 · 12月8日 周二');
  assert.equal(recordingStatusLabel({status:'recording',mode:'long'}),'正在录');
  assert.equal(recordingStatusLabel({status:'transcribing',mode:'long'},4),'正在转文字');
  assert.equal(recordingStatusLabel({status:'failed',mode:'note',audio_bytes:3,audio_store:'buffer'}),'没转成文字，音频已存好');
  assert.equal(recordingStatusLabel({status:'failed',mode:'note',audio_bytes:0,audio_store:'none'}),'还没传上去');
  assert.equal(recordingStatusLabel({status:'done',mode:'note',note_entry_id:'x'}),'已存进碎碎念');
  assert.equal(recordingStatusLabel({status:'done',mode:'diary',business_day:'2026-12-09',drive_state:'pending'}),'已存好，之后整理进 12月9日 日记');
  assert.equal(recordingStatusLabel({status:'done',mode:'diary',business_day:'2026-12-08',drive_state:'done'}),'已存好，之后整理进 12月8日 日记');
  assert.equal(recordingStatusLabel({status:'done',mode:'long'}),'AI 整理好了');
  const stamped=stampTranscript([{transcript:'第一句。第二句。',start_ms:0,duration_ms:60000}]);
  assert.match(stamped,/^\[00:00\] 第一句。/);
  const parsed=parseOrganized(JSON.stringify({title:'课',one_line:'一句',points:['甲'],outline:[{at:'00:00',text:'开场'},{at:'99:99',text:'丢掉'}],quotes:['金句']}),stamped+'\n[00:00] 另有标记');
  assert.deepEqual(parsed.outline.map(item=>item.at),['00:00']);
});

test('长录音去掉句首裸时间，并给无句号的长段补上跳转点',()=>{
  const stamp=transcript=>stampTranscript([{transcript,start_ms:0,duration_ms:300000}]);
  assert.equal(stamp('0:00 你好。0:09 再见。'),'[00:00] 你好。\n[02:30] 再见。');
  assert.equal(stamp('[00:00] 0:00\n[00:12] 0:09 只要明天 12:30 来开会。'),'[00:12] 只要明天 12:30 来开会。');
  assert.equal(stamp('[00:00] 0:00'),'');
  for(const text of [('了'.repeat(21)+'，').repeat(45),'好'.repeat(1000)]) {
    const lines=stamp(text).split('\n');
    assert.ok(lines.length>=12);
    assert.equal(lines.map(line=>line.replace(/^\[.*?\] /,'')).join(''),text);
    assert.ok(lines.every(line=>/^\[\d{2}:\d{2}\] .{1,80}$/u.test(line)));
  }
});

test('recording transcription rate limit counts attempts without asking for a login',()=>{
  const owner='rate-limit-owner';
  for(let i=0;i<60;i++)limitRecordingWrites(owner,1_700_000_000_000);
  assert.throws(()=>limitRecordingWrites(owner,1_700_000_000_000),error=>error.status===429&&error.code==='RECORDINGS_RATE_LIMIT'&&error.message==='转写过于频繁，请稍后再试');
});

test('旧页面整段补传与新版分块交错时，回听仍是同一份原声',async()=>{
  const store=audioStoreFor({RECORDING_AUDIO:audioDb()}),raw=randomBytes(190000);
  await store.putPart('recording',0,raw.subarray(0,65536));
  await store.put('recording',raw);
  await store.putPart('recording',1,raw.subarray(65536,131072));
  await store.putPart('recording',2,raw.subarray(131072));
  assert.deepEqual(Buffer.from(await store.get('recording',raw.length)),raw);
  assert.equal(await store.partsMatch('recording',raw),true);
});

test('migration 0033 matches the runtime recording DDL',async()=>{
  const sql=await readFile(new URL('../drizzle/0033_recordings.sql',import.meta.url),'utf8');
  assert.deepEqual(sql.split('--> statement-breakpoint').map(part=>part.trim()).filter(Boolean),[...RECORDING_DDL]);
});

test('recording library flag, audio, retry, archive and backup',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const off=await app.request('/api/v1/recordings/enabled',{session});
  assert.deepEqual(off.data,{enabled:false});
  assert.equal((await app.request('/api/v1/recordings',{session})).status,404);
  assert.equal((await app.request('/api/v1/auth/me',{session})).data.recordingLibrary,undefined);
  const ai=fakeAi(),audio=audioDb(),kp=ed25519Keypair();
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audio,
    REVIEW_AI_FETCH:ai.fetch,OPENAI_API_KEY:'synthetic-transcription-key',DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({'synthetic-archive':kp.pubB64})};
  async function call(path,{method='GET',json,raw,headers={},auth=true,csrf=false,origin=true}={},extra) {
    const h={...headers};
    if(auth)h.Cookie=session.cookie;
    if(auth&&(method!=='GET'||csrf))h['X-CSRF-Token']=session.csrfToken;
    if(origin&&method!=='GET')h.Origin=app.origin;
    if(json!==undefined)h['Content-Type']='application/json';
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),extra?{...env,...extra}:env);
    const bytes=Buffer.from(await response.arrayBuffer());
    const type=response.headers.get('content-type')||'';
    const parsed=type.includes('json')?JSON.parse(bytes.toString('utf8')):null;
    return {status:response.status,headers:response.headers,bytes,data:parsed?.data,error:parsed?.error};
  }
  assert.deepEqual((await call('/recordings/enabled')).data,{enabled:true});
  assert.equal((await call('/recordings',{auth:false})).status,401);
  assert.equal((await call('/recordings',{headers:{Authorization:'Bearer not-a-real-key'}})).status,403);

  const started=Date.now(),today=beijingDay(started),yesterday=shiftDay(today,-1);
  const noteId=randomUUID(),entryId=randomUUID();
  const noteBody={id:noteId,mode:'note',source:'app',started_at:started,duration_ms:42000,transcript:'下午三点去楼下取快递。',note_entry_id:entryId};
  const created=await call('/recordings',{method:'POST',json:noteBody});
  assert.equal(created.status,200);
  assert.equal(created.data.status,'done');
  assert.equal(created.data.drive_state,'none');
  assert.equal(created.data.note_entry_id,entryId);
  assert.equal(created.data.version,1);
  assert.equal(ai.calls.length,0);
  const again=await call('/recordings',{method:'POST',json:noteBody});
  assert.equal(again.status,200);assert.equal(again.data.id,noteId);
  assert.equal((await call('/recordings',{method:'POST',json:{...noteBody,started_at:started-1000}})).error.code,'IDEMPOTENCY_CONFLICT');
  const segment=await call('/recordings/'+noteId+'/segments/1',{method:'PUT',raw:Buffer.from('webm-note'),headers:{'Content-Type':'audio/webm','X-Segment-Start-Ms':'0','X-Segment-Duration-Ms':'42000'}});
  assert.equal(segment.status,200);assert.equal(segment.data.status,'done');assert.equal(ai.calls.length,0);

  await t.test('8 秒有底噪的静音在三种模式都保留原声、没有转写，也不进日记',async()=>{
    const before=ai.calls.length;
    for(const mode of ['note','diary','long']) {
      const id=randomUUID(),path='/recordings/'+id;
      await call('/recordings',{method:'POST',json:{id,mode,started_at:started}});
      const audio=Buffer.from('retained-audio');
      const put={method:'PUT',raw:audio,headers:{'Content-Type':'audio/webm','X-Segment-Max-Rms':'0.0011','X-Segment-Duration-Ms':'8000'}};
      const segment=await call(path+'/segments/1',put);
      assert.equal(segment.status,200);
      assert.equal(segment.data.segments[0].transcript,'');
      for(const action of mode==='note'?['finish']:['finish','retry','finish']) {
        const {data}=await call(path+'/'+action,{method:'POST'});
        assert.equal(data.status,'failed');
        assert.equal(data.status_label,'没听到说话');
        assert.equal(data.transcript,'');
        assert.equal(data.note_entry_id,null);
      }
      assert.deepEqual((await call(path+'/audio')).bytes,audio);
      if(mode==='diary') {
        const syncPath='/recording-sync/diary/'+today;
        const sync=await call(syncPath,{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1'+syncPath})});
        assert.ok(!sync.data.items.some(item=>item.id===id));
      }
      const removed=await call(path,{method:'DELETE',json:{version:1}});
      assert.ok(removed.data.deleted_at);
      assert.equal((await call(path+'/retry',{method:'POST'})).error.code,'DELETED');
    }
    assert.equal(ai.calls.length,before,'silence never needs a provider');
  });

  await t.test('日记转写不发 prompt，旧提示词回显或近似复述均不进日记，真实短句照常保留',async()=>{
    for(const [reply,expected] of [
      ['只转写实际听到的人说的话，保留短句和轻声。',''],
      ['只转写实际听到的人说的话。',''],
      ['[00:00] 只转写实际听见的人说的话。',''],
      ['谢谢','谢谢'],
      ['我想保留短句和轻声，明天录给你听。','我想保留短句和轻声，明天录给你听。'],
    ]) {
      const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('test audio');
      const opts={method:'PUT',raw,headers:{'Content-Type':'audio/webm','X-Segment-Max-Rms':'0.002','X-Segment-Duration-Ms':'8000'}};
      await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:started}});
      let calls=0;
      await call(path+'/segments/1',opts,{REVIEW_AI_FETCH:async(_url,init)=>{
        calls++;
        const form=await new Response(init.body,{headers:init.headers}).formData();
        assert.equal(form.has('prompt'),false);
        return Response.json({text:reply});
      }});
      const {data}=await call(path+'/finish',{method:'POST'});
      assert.equal(calls,1);
      assert.equal(data.transcript,expected);
      assert.equal(data.status,expected?'done':'failed');
      if(!expected)assert.equal(data.error,'没听到说话');
      const route='/recording-sync/diary/'+today;
      const listed=await call(route,{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1'+route})});
      assert.equal(listed.data.items.some(item=>item.id===id),Boolean(expected));
    }
  });

  await t.test('短日记漏转时保留原声和文字，重试或确认前不进日记',async()=>{
    for(const confirm of [true,false]){
      const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('complete speech file');
      await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:started}});
      let answer='只有开头',calls=0;
      const upstream={REVIEW_AI_FETCH:async()=>{calls++;return Response.json({text:answer});}};
      await call(path+'/segments/1',{method:'PUT',raw,headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'15000',
        'X-Segment-Voiced-Ms':'11500','X-Segment-Voice-End-Ms':'14000'}},upstream);
      const item=(await call(path+'/finish',{method:'POST'})).data;
      assert.equal(item.error,'可能没转全');assert.equal(item.confirmation,'partial');assert.equal(item.transcript,answer);
      assert.deepEqual((await call(path+'/audio')).bytes,raw);
      const route='/recording-sync/diary/'+today;
      const listed=async()=>(await call(route,{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1'+route})})).data.items.some(r=>r.id===id);
      assert.equal(await listed(),false);
      if(confirm)assert.equal((await call(path+'/confirm',{method:'POST'})).data.status,'done');
      else{
        answer='';const empty=(await call(path+'/retry',{method:'POST'},upstream)).data;
        assert.equal(empty.transcript,item.transcript);assert.equal(empty.error,'可能没转全');
        answer='这是第一句话。这是第二句话。末尾第三句话也完整保住了。';
        const complete=(await call(path+'/retry',{method:'POST'},upstream)).data;
        assert.equal(complete.status,'done');assert.equal(complete.transcript,answer);
      }
      assert.equal(await listed(),true);assert.equal(calls,confirm?1:3);
    }
  });

  await t.test('旧页面缺有声时长时，十多秒仅剩开头的日记待确认，两字应答照常保留',async()=>{
    for(const [words,status] of [['对我做了介绍。','failed'],['谢谢。','done']]){
      const id=randomUUID(),path='/recordings/'+id;
      await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:started}});
      await call(path+'/segments/1',{method:'PUT',raw:Buffer.from('old client'),headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'16800'}},
        {REVIEW_AI_FETCH:async()=>Response.json({text:words})});
      const result=(await call(path+'/finish',{method:'POST'})).data;
      assert.equal(result.status,status);assert.equal(result.transcript,words);
      assert.equal(result.error,status==='failed'?'可能没转全':'');
    }
  });

  await t.test('短日记用整段 Google 结果核对末词：正常判空不重复转写，报错才用文件识别',async()=>{
    const privateKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'});
    const configured=JSON.stringify({project_id:'proof',client_email:'diary-test@proof',private_key:privateKey});
    for(const outcome of ['tail','empty','error']){
      const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('all of the spoken recording');
      await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:started}});
      let google=0,files=0;
      const opts={GCP_SPEECH_SERVICE_ACCOUNT:configured,SPEECH_FETCH:async(url,init)=>{
        if(url.endsWith('/token'))return Response.json({access_token:'local-google',expires_in:3600});
        google++;
        const body=JSON.parse(init.body);
        assert.equal(body.config.features.enableWordTimeOffsets,true);
        assert.deepEqual(Buffer.from(body.content,'base64'),raw);
        if(outcome==='error')return new Response(null,{status:503});
        return Response.json({results:outcome==='empty'?[]:[{alternatives:[{transcript:'第一段说了很多个字，但是漏掉了结尾。',words:[{endOffset:'4.2s'}]}]}]});
      },REVIEW_AI_FETCH:async()=>{files++;return Response.json({text:'这是完整讲述并且含有末尾句子的一段日记。'});}};
      await call(path+'/segments/1',{method:'PUT',raw,headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'15000',
        'X-Segment-Voiced-Ms':'7000','X-Segment-Voice-End-Ms':'14000'}},opts);
      const data=(await call(path+'/finish',{method:'POST'})).data;
      assert.equal(data.error,{tail:'可能没转全',empty:'没听到说话',error:''}[outcome]);
      assert.equal(google,1);assert.equal(files,outcome==='error'?1:0);
    }
  });

  await t.test('长随手记和断网补传的随手记遇到旧提示词不会写碎碎念',async()=>{
    for(const duration of [62000,12000]){
      const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('stored note'),opts={method:'PUT',raw,
        headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':String(duration)}};
      await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started}});
      let calls=0;
      const upstream={REVIEW_AI_FETCH:async()=>{calls++;return Response.json({text:'只转写实际听到的人说的话。'});}};
      for(let i=0;i<2;i++)assert.equal((await call(path+'/segments/1',opts,upstream)).data.error,'没听到说话');
      assert.equal((await call(path+'/finish',{method:'POST'})).data.transcript,'');
      assert.equal(calls,1);
      assert.equal((await app.db.prepare('SELECT count(*) AS n FROM matrix_note_entries WHERE id=?').bind(id).first()).n,0);
    }
  });

  await t.test('文件模型孤立的片尾词留待确认，不把普通的谢谢挡住',async()=>{
    for(const [mode,words] of [['note','谢谢观看。'],['diary','字幕由某人提供。'],['long','请不吝点赞订阅。']]){
      const id=randomUUID(),path='/recordings/'+id;
      await call('/recordings',{method:'POST',json:{id,mode,started_at:started}});
      await call(path+'/segments/1',{method:'PUT',raw:Buffer.from('outro fixture'),headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'8000'}},
        {REVIEW_AI_FETCH:async()=>Response.json({text:words})});
      const item=(await call(path+'/finish',{method:'POST'})).data;
      assert.equal(item.status,'failed');assert.ok(item.transcript.includes(words));
      assert.equal(item.confirmation,mode==='note'?'save-note':'content');assert.equal(item.note_entry_id,null);
    }
  });

  await t.test('短录音识别判空后保留原声且不自动转写',async()=>{
    const id=randomUUID(),path='/recordings/'+id,before=ai.calls.length;
    await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started}});
    const raw=Buffer.from('tap-or-quiet-speech'),headers={'Content-Type':'audio/webm','X-Segment-Max-Rms':'0.004','X-Segment-Duration-Ms':'8000'};
    const upload=await call(path+'/segments/1',{method:'PUT',raw,headers:{...headers,'X-Segment-Speech-Result':'empty'}});
    assert.equal(upload.data.status,'failed');
    assert.equal(upload.data.error,'没听到说话');
    assert.equal(upload.data.transcript,'');
    assert.equal(upload.data.note_entry_id,null);
    assert.deepEqual((await call(path+'/audio')).bytes,raw);
    await call('/recordings',{csrf:true});
    assert.equal(ai.calls.length,before);
    const retried=await call(path+'/segments/1',{method:'PUT',raw,headers});
    assert.equal(retried.data.status,'failed');
    const echo=await call(path+'/retry',{method:'POST'},{REVIEW_AI_FETCH:async()=>Response.json({text:'只转写实际听到的人说的话。'})});
    assert.equal(echo.data.error,'没听到说话');
    assert.equal(echo.data.transcript,'');
    assert.equal(echo.data.note_entry_id,null);
    const preview=(await call(path+'/retry',{method:'POST'})).data;
    assert.equal(preview.note_entry_id,null);assert.equal(preview.confirmation,'save-note');assert.equal(preview.status,'failed');
    assert.match(preview.transcript,/绿萝/);
    for(const action of ['finish','retry'])assert.equal((await call(path+'/'+action,{method:'POST'})).data.confirmation,'save-note');
    await call('/recordings',{csrf:true});
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM matrix_note_entries WHERE id=?').bind(id).first()).n,0);
    for(let i=0;i<2;i++)assert.equal((await call(path+'/confirm',{method:'POST'})).data.note_entry_id,id);
    assert.equal((await app.db.prepare('SELECT version FROM matrix_note_entries WHERE id=?').bind(id).first()).version,1);
    assert.equal(ai.calls.length,before+1);
    const replaced=await call(path+'/segments/1',{method:'PUT',raw:Buffer.from('different'),headers});
    assert.equal(replaced.error.code,'SEGMENT_CONFLICT');
  });

  await t.test('断线补传的原声分块要全部匹配，只转写一次',async()=>{
    const id=randomUUID(),path='/recordings/'+id+'/segments/1',bytes=randomBytes(70000),before=ai.calls.length;
    await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:started}});
    const headers={'Content-Type':'audio/webm','X-Segment-Duration-Ms':'8000','X-Audio-Bytes':String(bytes.length),
      'X-Audio-Sha256':createHash('sha256').update(bytes).digest('hex')};
    const part=(index,data)=>call(path+'/parts/'+index,{method:'PUT',raw:data,headers});
    const finish=raw=>call(path,{method:'PUT',raw,headers:{...headers,'X-Audio-Staged':'1'}});
    assert.equal((await part(0,bytes.subarray(0,65536))).status,200);
    assert.equal((await finish(bytes)).error.code,'AUDIO_INCOMPLETE');
    assert.equal((await part(0,bytes.subarray(0,65536))).status,200);
    assert.equal((await part(1,bytes.subarray(65536))).status,200);
    assert.equal((await finish(Buffer.alloc(bytes.length))).error.code,'AUDIO_INCOMPLETE');
    assert.equal((await finish(bytes)).status,200);
    assert.equal((await finish(bytes)).status,200);
    assert.equal(ai.calls.length,before+1);
    assert.deepEqual((await call(path+'/audio')).bytes,bytes);
  });
  await t.test('Google 只听到咳嗽声或连续的咳时留待确认，说到咳嗽的整句照常保存',async()=>{
    const before=ai.calls.length;
    for(const [words,confirm] of [['咳嗽。',true],['咳咳咳',true],['今天咳嗽已经好了。',false]]) {
      const id=randomUUID();
      await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started,transcript:words}});
      const {data}=await call('/recordings/'+id+'/segments/1',{method:'PUT',raw:Buffer.from('cough'),headers:{'Content-Type':'audio/webm'}});
      assert.equal(data.confirmation,confirm?'save-note':null);
      assert.equal(data.note_entry_id,confirm?null:id);assert.equal(data.transcript,words);
    }
    assert.equal(ai.calls.length,before);
  });
  await t.test('quiet Google words are used directly without a second model',async()=>{
    const id=randomUUID(),before=ai.calls.length;
    await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started,transcript:'谢谢'}});
    const {data}=await call('/recordings/'+id+'/segments/1',{method:'PUT',raw:Buffer.from('soft'),headers:{'Content-Type':'audio/webm','X-Segment-Max-Rms':'0.00001'}});
    assert.equal(data.note_entry_id,id);assert.equal(data.transcript,'谢谢');assert.equal(ai.calls.length,before);
  });
  await t.test('文件转出的中文随手记只预览，补传和其他设备不补写，反复确认只写一次',async()=>{
    const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('quiet words');
    const headers={'Content-Type':'audio/webm','X-Segment-Max-Rms':'0.002'};
    const created=await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started,title:'随手记'}});
    assert.equal(created.data.status,'recording');
    assert.equal(created.data.title,'随手记');
    const before=ai.calls.length;
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    const opts={method:'PUT',raw,headers};
    const first=call(path+'/segments/1',opts,{REVIEW_AI_FETCH:async(url,init)=>{
      if(url.includes('/audio/transcriptions')){entered.resolve();await release.promise;}
      return ai.fetch(url,init);
    }});
    await entered.promise;
    try {
      assert.equal((await call(path+'/segments/1',opts)).error.code,'SEGMENT_BUSY');
      assert.equal((await call(path+'/retry',{method:'POST'})).data.note_entry_id,null);
    } finally {release.resolve();}
    assert.equal((await first).data.confirmation,'save-note');
    assert.equal((await call(path+'/segments/1',opts)).data.note_entry_id,null);
    for(const route of [path+'/retry',path+'/finish'])assert.equal((await call(route,{method:'POST'})).data.confirmation,'save-note');
    await call('/recordings',{csrf:true});
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM matrix_note_entries WHERE id=?').bind(id).first()).n,0);
    for(let i=0;i<2;i++)assert.equal((await call(path+'/confirm',{method:'POST'})).data.note_entry_id,id);
    await call('/recordings');assert.equal((await call(path)).data.title,'阳台的绿萝该浇水了。');
    const notes=(await app.db.prepare('SELECT text,version FROM matrix_note_entries WHERE id=?').bind(id).all()).results;
    assert.deepEqual(notes,[{text:'阳台的绿萝该浇水了。',version:1}]);
    assert.equal(ai.calls.length,before+1);
  });
  await t.test('断网咳嗽随手记补传和手动重试均丢弃外语，保留原声',async()=>{
    const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('offline cough');
    const replies=['This is a test.','Büyük bir gelişme.','Вечерело.','अबाज सुनाई दिया।','[00:00] 是 The data has been processed.','Hi, how are you?'];
    let calls=0;
    const upstream={REVIEW_AI_FETCH:async()=>Response.json({text:replies[calls++]})};
    await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started}});
    for(let i=0;i<replies.length;i++) {
      const {data}=i===0?await call(path+'/segments/1',{method:'PUT',raw,headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'12000','X-Segment-Max-Rms':'0.03'}},upstream):
        await call(path+'/retry',{method:'POST'},upstream);
      assert.equal(data.status_label,'没听到说话');assert.equal(data.transcript,'');assert.equal(data.confirmation,null);
      assert.equal((await call(path+'/confirm',{method:'POST'})).error.code,'NOT_READY');
    }
    assert.equal(calls,replies.length);assert.deepEqual((await call(path+'/audio')).bytes,raw);
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM matrix_note_entries WHERE id=?').bind(id).first()).n,0);
  });

  await t.test('62 秒咳嗽日记丢弃整段外语，确认前日记同步读不到，确认只保留原声',async()=>{
    for(const reply of ['on the guitar','The data has been processed.']) {
      const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('62s cough');
      await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:started}});
      let calls=0;
      await call(path+'/segments/1',{method:'PUT',raw,headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'62000','X-Segment-Max-Rms':'0.03'}},
        {REVIEW_AI_FETCH:async()=>{calls++;return Response.json({text:reply});}});
      const item=(await call(path+'/finish',{method:'POST'})).data;
      assert.equal(item.error,'可能没录到说话');assert.equal(item.confirmation,'content');assert.equal(item.transcript,'');
      const route='/recording-sync/diary/'+today;
      const synced=async()=>(await call(route,{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1'+route})})).data.items.find(row=>row.id===id);
      assert.equal(await synced(),undefined);
      assert.equal((await call(path+'/confirm',{method:'POST'})).data.status,'done');
      assert.equal((await synced()).transcript,'');assert.deepEqual((await call(path+'/audio')).bytes,raw);assert.equal(calls,1);
    }
  });

  await t.test('Google 随手记汉字很少时留字待确认，不能自动写碎碎念',async()=>{
    for(const words of ['买 iPhone 17 Pro Max','看Game of Thrones','看看 The Lord of the Rings','Привет, как дела?','This is a test.']) {
      const id=randomUUID(),path='/recordings/'+id;
      await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started,transcript:words}});
      const {data}=await call(path+'/segments/1',{method:'PUT',raw:Buffer.from('google speech'),headers:{'Content-Type':'audio/webm'}});
      assert.equal(data.transcript,words);assert.equal(data.confirmation,'save-note');assert.equal(data.note_entry_id,null);
      assert.equal(await app.db.prepare('SELECT id FROM matrix_note_entries WHERE id=?').bind(id).first(),null);
      if(words.includes('iPhone')) {
        assert.equal((await call(path+'/confirm',{method:'POST'})).data.note_entry_id,id);
        assert.equal((await app.db.prepare('SELECT text FROM matrix_note_entries WHERE id=?').bind(id).first()).text,words);
      }
    }
  });

  await t.test('汉字占三分之一也有效：Google 随手记保留短句；日记和长录音跳过外语段',async()=>{
    for(const words of ['好','用GitHub Actions','API修好了','今天一起 review 了 GitHub 的 PR。']) {
      const id=randomUUID(),path='/recordings/'+id;
      await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started,transcript:words}});
      const {data}=await call(path+'/segments/1',{method:'PUT',raw:Buffer.from('google speech'),headers:{'Content-Type':'audio/webm'}});
      assert.equal(data.transcript,words);assert.equal(data.note_entry_id,id);
    }
    for(const mode of ['diary','long']) {
      const id=randomUUID(),path='/recordings/'+id,words='上午开会讨论了 GitHub Actions，下午和同事一起 review 了新的 PR。';
      await call('/recordings',{method:'POST',json:{id,mode,started_at:started}});
      for(const [i,reply] of ['on the guitar',words].entries()) {
        await call(path+'/segments/'+(i+1),{method:'PUT',raw:Buffer.from('stored segment'),headers:{'Content-Type':'audio/webm','X-Segment-Start-Ms':String(62000*i),'X-Segment-Duration-Ms':'62000','X-Recording-Continues':'1'}},
          {REVIEW_AI_FETCH:async()=>Response.json({text:reply})});
      }
      const {data}=await call(path+'/finish',{method:'POST'});
      assert.equal(data.status,'done');assert.equal(data.segments[0].transcript,'');
      assert.equal(data.transcript.replace(/\[\d+:\d+\]|\s/gu,''),words.replace(/\s/gu,''));
    }
  });
  await t.test('sparse diary stays out of sync until confirmed without retranscribing',async()=>{
    const id=randomUUID(),path='/recordings/'+id,before=ai.calls.length;
    await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:started}});
    await call(path+'/segments/1',{method:'PUT',raw:Buffer.from('noise'),headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'300000'}});
    const finish=(await call(path+'/finish',{method:'POST'})).data;
    assert.equal(finish.confirmation,'content');assert.match(finish.transcript,/绿萝/);
    const route='/recording-sync/diary/'+today;
    const listed=async()=>(await call(route,{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1'+route})})).data.items.some(item=>item.id===id);
    assert.equal(await listed(),false);
    assert.equal((await call(path+'/retry',{method:'POST'})).data.confirmation,'content');
    assert.equal((await call(path+'/confirm',{method:'POST'})).data.status,'done');
    assert.equal(await listed(),true);assert.equal(ai.calls.length,before+1);
  });
  await t.test('长录音结束时先保存原文，断网后继续只整理一次',async()=>{
    const id=randomUUID(),path='/recordings/'+id,before=ai.calls.length;
    await call('/recordings',{method:'POST',json:{id,mode:'long',started_at:started}});
    await call(path+'/segments/1',{method:'PUT',raw:Buffer.from('speech'),headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'8000'}});
    const finish=prefer=>call(path+'/finish',{method:'POST',headers:{Prefer:prefer}});
    assert.equal((await finish('respond-async')).data.status,'organizing');
    assert.equal((await finish('respond-async')).data.status,'organizing');
    assert.match((await call(path)).data.transcript,/绿萝/);
    assert.equal(ai.calls.length,before+1);
    assert.equal((await finish('return=minimal')).data.status_label,'AI 整理好了');
    assert.equal((await finish('return=minimal')).data.status,'done');
    assert.equal((await call(path)).data.attempts,0);
    assert.equal(ai.calls.length,before+2);
  });
  await t.test('a silent middle segment preserves speech on both sides and playback timing',async()=>{
    const id=randomUUID(),path='/recordings/'+id,before=ai.calls.length;
    await call('/recordings',{method:'POST',json:{id,mode:'long',started_at:started}});
    for(const [index,rms] of [0.02,0.001,0.004].entries()) {
      await call(path+'/segments/'+(index+1),{method:'PUT',raw:Buffer.from(index===1?'ambient':'speech'),
        headers:{'Content-Type':'audio/webm','X-Segment-Max-Rms':String(rms),'X-Segment-Start-Ms':String(index*300000),'X-Segment-Duration-Ms':'300000'}});
    }
    assert.equal((await call(path+'/finish',{method:'POST'})).data.confirmation,'content');
    const {data}=await call(path+'/confirm',{method:'POST'});
    assert.equal(data.status_label,'AI 整理好了');
    assert.equal(data.segments[1].transcript,'');
    assert.equal(data.duration_ms,900000);
    assert.match(data.transcript,/^\[00:00\] 阳台.*\n\[10:00\] 阳台/);
    assert.equal(ai.calls.length,before+3);
  });
  const manual=await call('/recordings',{method:'POST',json:{id:randomUUID(),mode:'diary',source:'web',started_at:started,day_basis:'manual'}});
  assert.equal(manual.data.business_day,yesterday);assert.equal(manual.data.day_basis,'manual');assert.equal(manual.data.drive_state,'pending');
  const picked=await call('/recordings',{method:'POST',json:{id:randomUUID(),mode:'diary',source:'app',started_at:started,business_day:yesterday,day_basis:'manual'}});
  assert.equal(picked.data.business_day,yesterday);
  assert.equal((await call('/recordings',{method:'POST',json:{id:randomUUID(),mode:'diary',source:'web',started_at:started,business_day:shiftDay(today,-2)}})).status,400);

  const failedId=randomUUID(),otherFailed=randomUUID();
  assert.equal((await call('/recordings',{method:'POST',json:{id:failedId,mode:'note',source:'web',started_at:started}})).status,200);
  assert.equal((await call('/recordings',{method:'POST',json:{id:otherFailed,mode:'note',source:'web',started_at:started-1000}})).status,200);
  const failed=await call('/recordings/'+failedId+'/segments/1',{method:'PUT',raw:Buffer.from([1,2,3]),headers:{'Content-Type':'audio/webm'}});
  assert.equal(failed.data.status,'failed');assert.match(failed.data.status_label,/没转成文字/);
  const other=await call('/recordings/'+otherFailed+'/segments/1',{method:'PUT',raw:Buffer.from([4,5,6]),headers:{'Content-Type':'audio/webm'}});
  assert.equal(other.data.status,'failed');
  const retried=await call('/recordings/'+failedId+'/retry',{method:'POST'});
  assert.equal(retried.status,200);assert.equal(retried.data.confirmation,'save-note');assert.match(retried.data.transcript,/第二次转写成功/);

  // 早一小时开录，但不早过今天北京时间 0 点：北京时间 0~1 点跑测试时，减一小时会落到昨天，
  // 「昨天」就成了开录当天（day_basis 应为 recording），再手动标 manual 会被正确地拒绝。
  const diaryId=randomUUID(),diaryStarted=Math.max(started-3600_000,Date.parse(today+'T00:00:00+08:00'));
  assert.equal(beijingDay(diaryStarted),today);
  assert.equal((await call('/recordings',{method:'POST',json:{id:diaryId,mode:'diary',source:'app',started_at:diaryStarted,business_day:yesterday,day_basis:'manual'}})).status,200);
  const diaryAudio=Buffer.alloc(80,7);
  await call('/recordings/'+diaryId+'/segments/1',{method:'PUT',raw:diaryAudio,headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'8000'}});
  const diarySeg=await call('/recordings/'+diaryId+'/finish',{method:'POST'});
  assert.equal(diarySeg.data.status,'done');assert.match(diarySeg.data.transcript,/绿萝/);
  assert.doesNotMatch(diarySeg.data.transcript,/\[\d{1,3}:\d{2}\]/);
  assert.equal(diarySeg.data.status_label,'已存好，之后整理进 '+monthDay(yesterday)+' 日记');

  const longId=randomUUID(),lecture=Buffer.alloc(1200,9);
  assert.equal((await call('/recordings',{method:'POST',json:{id:longId,mode:'long',source:'desktop',started_at:started-7200_000,duration_ms:0}})).data.status,'recording');
  const saved=await call('/recordings/'+longId+'/segments/1',{method:'PUT',raw:lecture,headers:{'Content-Type':'audio/webm','X-Segment-Start-Ms':'0','X-Segment-Duration-Ms':'300000'}});
  assert.equal(saved.data.status,'transcribing');assert.match(saved.data.status_label,/正在转文字/);
  const check=await call('/recordings/'+longId+'/finish',{method:'POST'});
  assert.equal(check.data.confirmation,'content');
  const finished=await call('/recordings/'+longId+'/confirm',{method:'POST'});
  assert.equal(finished.status,200);assert.equal(finished.data.status,'done');
  assert.equal(finished.data.title,'宏观经济学 第 7 讲');
  assert.equal(finished.data.duration_ms,300000);
  assert.deepEqual(finished.data.organized.outline.map(item=>item.at),['00:00','06:40']);
  assert.equal(finished.data.organized.quotes[0],'价格是信号，不是目标。');
  const ranged=await call('/recordings/'+longId+'/audio',{headers:{Range:'bytes=0-9'}});
  assert.equal(ranged.status,206);
  assert.equal(ranged.headers.get('content-range'),'bytes 0-9/'+lecture.length);
  assert.equal(ranged.bytes.length,10);
  assert.equal(ranged.headers.get('accept-ranges'),'bytes');
  const rangedPart=await call('/recordings/'+longId+'/segments/1/audio',{headers:{Range:'bytes=0-9'}});
  assert.equal(rangedPart.status,206);
  assert.equal(rangedPart.bytes.compare(ranged.bytes),0);

  const syncPending=()=>call('/recording-sync/pending',{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1/recording-sync/pending'})});
  const pending=await syncPending();
  assert.equal(pending.status,200);
  const packed=pending.data.items.find(item=>item.id===longId);
  assert.ok(packed);
  assert.equal(packed.mode,'long');
  assert.equal(packed.bundle.description.business_day,packed.business_day);
  assert.match(packed.bundle.dir,/^好多鱼录音\/02-长录音\//);
  assert.ok(packed.bundle.transcript_md);
  assert.match(packed.bundle.organize_md,/要点/);
  assert.equal(packed.bundle.description.note_type,'local_audio');
  assert.equal(packed.bundle.audio,'音频.webm');
  assert.equal(packed.bundle.segments.length,1);
  assert.equal(packed.bundle.segments[0].filename,'音频.webm');
  assert.equal(packed.bundle.segments[0].bytes,lecture.length);
  assert.ok(!pending.data.items.some(item=>item.id===noteId));
  const diarySync=await call('/recording-sync/diary/'+yesterday,{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1/recording-sync/diary/'+yesterday})});
  const diaryItem=diarySync.data.items.find(item=>item.id===diaryId);
  assert.ok(diaryItem);
  assert.equal(diaryItem.mode,'diary');
  assert.equal(diaryItem.business_day,yesterday);
  assert.match(diaryItem.transcript,/绿萝/);
  assert.match(diaryItem.bundle.transcript_md,/绿萝/);
  assert.equal(diaryItem.bundle.description.note_type,'audio');
  const archivedBody=Buffer.from(JSON.stringify({drive_path:'好多鱼录音 / 02-长录音 / 2026-12',sha256:createHash('sha256').update(lecture).digest('hex')}));
  const archivedPath='/api/v1/recording-sync/'+longId+'/archived';
  const archivedHeaders=signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:archivedPath,method:'POST',raw:archivedBody});
  const archived=await call('/recording-sync/'+longId+'/archived',{method:'POST',auth:false,origin:false,raw:archivedBody,headers:archivedHeaders});
  assert.equal(archived.status,200);assert.equal(archived.data.audio_store,'drive');assert.equal(archived.data.drive_state,'done');
  const missing=await call('/recordings/'+longId+'/audio');
  assert.equal(missing.status,404);assert.equal(missing.error.code,'AUDIO_ARCHIVED');
  const replay=await call('/recording-sync/'+longId+'/archived',{method:'POST',auth:false,origin:false,raw:archivedBody,headers:archivedHeaders});
  assert.equal(replay.status,409);assert.equal(replay.error.code,'REPLAY_DETECTED');
  const diaryBody=Buffer.from(JSON.stringify({drive_path:'好多鱼录音/01-语音速记/已测',sha256:createHash('sha256').update(diaryAudio).digest('hex')}));
  const diaryArchivedPath='/api/v1/recording-sync/'+diaryId+'/archived';
  const diaryArchived=await call('/recording-sync/'+diaryId+'/archived',{method:'POST',auth:false,origin:false,raw:diaryBody,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:diaryArchivedPath,method:'POST',raw:diaryBody})});
  assert.equal(diaryArchived.status,200);
  const diaryAfter=await call('/recording-sync/diary/'+yesterday,{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1/recording-sync/diary/'+yesterday})});
  const kept=diaryAfter.data.items.find(item=>item.id===diaryId);
  assert.match(kept.transcript,/绿萝/);
  assert.equal(kept.drive_state,'done');
  assert.equal((await call('/recordings/'+diaryId+'/audio')).error.code,'AUDIO_ARCHIVED');
  const diaryAgain=await call('/recording-sync/'+diaryId+'/archived',{method:'POST',auth:false,origin:false,raw:diaryBody,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:diaryArchivedPath,method:'POST',raw:diaryBody})});
  assert.equal(diaryAgain.status,200);
  assert.equal(diaryAgain.data.drive_state,'done');

  const oddId=randomUUID();
  assert.equal((await call('/recordings',{method:'POST',json:{id:oddId,mode:'diary',source:'web',started_at:started,title:'../秘密..课'}})).status,200);
  const oddAudio=Buffer.from('odd-title-audio');
  assert.equal((await call('/recordings/'+oddId+'/segments/1',{method:'PUT',raw:oddAudio,headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'4000'}})).status,200);
  const oddPending=await call('/recording-sync/pending',{auth:false,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1/recording-sync/pending'})});
  const oddItem=oddPending.data.items.find(item=>item.id===oddId);
  assert.ok(oddItem);
  assert.doesNotMatch(oddItem.bundle.dir,/\.\./);
  const oddBody=Buffer.from(JSON.stringify({drive_path:oddItem.bundle.dir,sha256:createHash('sha256').update(oddAudio).digest('hex')}));
  const oddPath='/api/v1/recording-sync/'+oddId+'/archived';
  const oddArchived=await call('/recording-sync/'+oddId+'/archived',{method:'POST',auth:false,origin:false,raw:oddBody,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:oddPath,method:'POST',raw:oddBody})});
  assert.equal(oddArchived.status,200);

  const multiId=randomUUID(),first=Buffer.from('webm-part-one'),second=Buffer.from('webm-part-two');
  assert.equal((await call('/recordings',{method:'POST',json:{id:multiId,mode:'long',source:'web',started_at:started-1000}})).status,200);
  assert.equal((await call('/recordings/'+multiId+'/segments/1',{method:'PUT',raw:first,headers:{'Content-Type':'audio/webm','X-Segment-Start-Ms':'0','X-Segment-Duration-Ms':'300000'}})).status,200);
  assert.equal((await call('/recordings/'+multiId+'/segments/2',{method:'PUT',raw:second,headers:{'Content-Type':'audio/webm','X-Segment-Start-Ms':'300000','X-Segment-Duration-Ms':'120000'}})).status,200);
  const joined=await call('/recordings/'+multiId+'/audio');
  assert.equal(joined.status,409);assert.equal(joined.error.code,'AUDIO_SEGMENTED');
  const left=await call('/recordings/'+multiId+'/segments/1/audio');
  const right=await call('/recordings/'+multiId+'/segments/2/audio');
  assert.equal(left.status,200);assert.equal(left.bytes.compare(first),0);
  assert.equal(right.bytes.compare(second),0);
  assert.equal((await call('/recordings/'+multiId+'/finish',{method:'POST'})).data.confirmation,'content');
  assert.equal((await call('/recordings/'+multiId+'/confirm',{method:'POST'})).data.status,'done');
  const badJoin=Buffer.from(JSON.stringify({drive_path:'好多鱼录音/02-长录音/多段',sha256:createHash('sha256').update(Buffer.concat([first,second])).digest('hex')}));
  const multiPath='/api/v1/recording-sync/'+multiId+'/archived';
  const rejected=await call('/recording-sync/'+multiId+'/archived',{method:'POST',auth:false,origin:false,raw:badJoin,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:multiPath,method:'POST',raw:badJoin})});
  assert.equal(rejected.status,409);assert.equal(rejected.error.code,'AUDIO_SEGMENTED');
  const goodBody=Buffer.from(JSON.stringify({drive_path:'好多鱼录音/02-长录音/多段',segments:[{seq:1,sha256:createHash('sha256').update(first).digest('hex')},{seq:2,sha256:createHash('sha256').update(second).digest('hex')}]}));
  const accepted=await call('/recording-sync/'+multiId+'/archived',{method:'POST',auth:false,origin:false,raw:goodBody,headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:multiPath,method:'POST',raw:goodBody})});
  assert.equal(accepted.status,200);assert.equal(accepted.data.audio_store,'drive');

  const pubId=randomUUID();
  const pub=await call('/recordings',{method:'POST',auth:false,headers:{'X-Public-Business':'1'},json:{id:pubId,mode:'note',source:'web',started_at:started,transcript:'公开模式也能记'}},{PUBLIC_BUSINESS_MODE:'1'});
  assert.equal(pub.status,200);
  assert.notEqual(pub.error?.code,'UNAUTHORIZED');

  const beforeCache=ai.calls.length;
  const crowded=randomUUID();
  assert.equal((await call('/recordings',{method:'POST',json:{id:crowded,mode:'long',source:'web',started_at:started}})).status,200);
  const full=await call('/recordings/'+crowded+'/segments/1',{method:'PUT',raw:Buffer.alloc(20,1),headers:{'Content-Type':'audio/webm'}},{RECORDING_AUDIO_CACHE_BYTES:'10'});
  assert.equal(full.status,409);assert.equal(full.error.code,'AUDIO_CACHE_FULL');
  assert.equal(ai.calls.length,beforeCache);

  const removed=await call('/recordings/'+noteId,{method:'DELETE',json:{version:1}});
  assert.equal(removed.status,200);assert.ok(removed.data.deleted_at);assert.match(removed.data.status_label,/30 天内能找回/);
  const restored=await call('/recordings/'+noteId+'/restore',{method:'POST'});
  assert.equal(restored.status,200);assert.equal(restored.data.deleted_at,null);assert.equal(restored.data.version,3);
  await t.test('随手记超过 7 天，未转写、待确认或碎碎念编号无对应文字时仍能回听',async()=>{
    await app.db.prepare('UPDATE matrix_recordings SET started_at=? WHERE id IN (?,?,?)').bind(started-40*DAY,failedId,otherFailed,noteId).run();
    assert.equal((await syncPending()).status,200);
    assert.equal((await call('/recordings')).status,200);
    for(const [id,bytes] of [[failedId,[1,2,3]],[otherFailed,[4,5,6]],[noteId,'webm-note']]) {
      assert.equal((await call('/recordings/'+id)).data.audio_store,'buffer');
      assert.deepEqual((await call('/recordings/'+id+'/audio')).bytes,Buffer.from(bytes));
    }
    assert.equal((await call('/recordings/'+failedId+'/confirm',{method:'POST'})).data.note_entry_id,failedId);
    await call('/recordings');
    assert.equal((await call('/recordings/'+failedId+'/audio')).error.code,'AUDIO_MISSING');
  });
  await t.test('随手记仅有 Drive 路径不清原声，核验完成后才清缓存',async()=>{
    const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('note for drive');
    await call('/recordings',{method:'POST',json:{id,mode:'note',started_at:started-8*DAY}});
    await call(path+'/segments/1',{method:'PUT',raw,headers:{'Content-Type':'audio/webm','X-Segment-Speech-Result':'empty'}});
    // 网站随手记目前不走搬运队列，模拟缓存仍在时的归档状态。
    await app.db.prepare("UPDATE matrix_recordings SET drive_state='pending',drive_path='好多鱼录音/随手记' WHERE id=?").bind(id).run();
    await syncPending();
    assert.deepEqual((await call(path+'/audio')).bytes,raw);
    await app.db.prepare("UPDATE matrix_recordings SET drive_state='done' WHERE id=?").bind(id).run();
    await syncPending();
    assert.equal((await call(path)).data.audio_store,'drive');
    assert.equal((await audio.prepare('SELECT count(*) AS n FROM recording_audio WHERE audio_key LIKE ?').bind(id+':%').first()).n,0);
  });
  assert.equal((await call('/note-entries/'+entryId,{method:'PUT',json:{category:'life',date:today,text:noteBody.transcript,version:0,save_id:randomUUID()}})).status,200);
  await syncPending();
  const expired=await call('/recordings/'+noteId);
  assert.equal(expired.data.audio_store,'none');
  assert.match(expired.data.transcript,/取快递/);
  const gone=await call('/recordings/'+noteId+'/audio');
  assert.equal(gone.status,404);assert.equal(gone.error.code,'AUDIO_MISSING');
  assert.equal(Number((await audio.prepare('SELECT count(*) AS n FROM recording_audio WHERE audio_key LIKE ?').bind(noteId+':%').first()).n),0);

  await app.db.prepare('UPDATE matrix_recordings SET updated_at=? WHERE id=?').bind(Date.now()-11*60*1000,otherFailed).run();
  const listed=await call('/recordings',{csrf:true,origin:false});
  assert.equal(listed.status,200);
  const recovered=listed.data.days.flatMap(day=>day.items).find(item=>item.id===otherFailed);
  assert.equal(recovered.status,'failed','opening a list on another device never writes a note');
  assert.equal((await call('/recordings/'+otherFailed+'/retry',{method:'POST'})).data.confirmation,'save-note');
  assert.equal((await call('/recordings/'+otherFailed+'/confirm',{method:'POST'})).data.note_entry_id,otherFailed);
  assert.ok(listed.data.failed_count>=0);
  const staleId=randomUUID(),staleAt=Date.now()-31*DAY;
  await app.db.prepare('INSERT INTO matrix_recordings(id,user_id,mode,source,status,business_day,started_at,deleted_at,version,created_at,updated_at,drive_state,audio_store,day_basis) VALUES(?,?,?,?,?,?,?,?,1,?,?,?,?,?)')
    .bind(staleId,owner,'note','web','done','2020-01-01',Date.UTC(2020,0,1),staleAt,staleAt,staleAt,'none','none','recording').run();
  await call('/recordings',{csrf:true,origin:false});
  assert.equal(await app.db.prepare('SELECT id FROM matrix_recordings WHERE id=?').bind(staleId).first(),null);

  const backup=await exportBackup(app.db,{todoUserId:owner});
  assert.equal(backup.data.format,'haoduoyu-matrix-d1-v22');
  assert.equal(backup.data.tables.recordings.find(row=>row.id===longId).drive_state,'done');
  assert.ok(backup.data.tables.recording_segments.some(row=>row.recording_id===diaryId&&row.seq===1));
  const target=await fixture(t,{bootstrap:false});
  await restoreIntoEmptyDatabase(target.db,backup,{allowEmptyRestore:true});
  assert.equal((await target.db.prepare('SELECT title FROM matrix_recordings WHERE id=?').bind(longId).first()).title,'宏观经济学 第 7 讲');
  assert.equal((await target.db.prepare('SELECT count(*) AS n FROM matrix_recording_segments WHERE recording_id=?').bind(diaryId).first()).n,1);

  await t.test('日记点重试能重转空白与稀疏识别，未打开日记时保持旧行为，失败不丢原声和已有文字',async()=>{
    for(const first of ['','words only','原话很短']) {
      const id=randomUUID(),path='/recordings/'+id,raw=Buffer.from('simulated diary');
      let answer=first,calls=0;
      const upstream={REVIEW_AI_FETCH:async()=>{calls++;return Response.json({text:answer});}};
      await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:started}});
      await call(path+'/segments/1',{method:'PUT',raw,headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'62000'}},upstream);
      const prior=(await call(path+'/finish',{method:'POST'})).data;
      assert.equal(prior.status,'failed');
      const retry=()=>call(path+'/retry/1',{method:'POST'},upstream);
      assert.equal((await retry()).data.status,'failed');
      assert.equal(calls,1);
      Object.assign(upstream,{DIARY_PAGE:'1',LOGIN_REQUIRED:'1',MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner});
      answer='';
      const empty=await retry();
      assert.equal(empty.data.status,'failed');
      assert.equal(empty.data.transcript,prior.transcript);
      assert.equal(calls,2);
      answer='这次完整听到了虚构的故事，沿着小河，燕子飞回屋檐底下。';
      const saved=(await retry()).data;
      assert.equal(saved.status,'done');
      assert.equal(saved.transcript,answer);
      assert.equal(saved.confirmation,null);
      assert.equal(calls,3);
      assert.deepEqual((await call(path+'/audio')).bytes,raw);
    }
  });
});

test('Drive 待搬清单和当日日记超过 100 条仍一次取全，归档失败重试不漏不重',async t=>{
  const app=await fixture(t),session=await app.login(),kp=ed25519Keypair();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',
    RECORDING_AUDIO:audioDb(),DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({'synthetic-archive':kp.pubB64})};
  async function sync(route,body,status=200) {
    const path='/api/v1/recording-sync/'+route,method=body?'POST':'GET',raw=body?Buffer.from(JSON.stringify(body)):undefined;
    const headers=signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path,method,raw});
    const response=await worker.fetch(new Request(app.origin+path,{method,headers,body:raw}),env);
    assert.equal(response.status,status,route);
    return response.json();
  }
  const day='2026-12-10',start=Date.parse(day+'T00:00:00Z');
  const ids=Array.from({length:205},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
  await app.db.prepare(`WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<205)
    INSERT INTO matrix_recordings(id,user_id,mode,source,status,business_day,started_at,drive_state,audio_store,audio_type,audio_bytes)
    SELECT printf('00000000-0000-4000-8000-%012d',i),?,CASE WHEN i=201 THEN 'long' ELSE 'diary' END,
      'app','transcribing',?,?+i,CASE WHEN i=101 THEN 'failed' ELSE 'pending' END,'buffer','audio/webm',
      CASE WHEN i=201 THEN i+7 ELSE i END FROM numbers`)
    .bind(owner,day,start).run();
  await app.db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,bytes,audio_key,status)
    SELECT id,2,7,id||':2','done' FROM matrix_recordings WHERE mode='long'
    UNION ALL SELECT id,1,started_at-?,id||':1','done' FROM matrix_recordings`).bind(start).run();
  const list=async(route='pending')=>(await sync(route)).data.items;
  let items;
  for(const n of [100,101,205]) {
    await app.db.prepare("UPDATE matrix_recordings SET status='done' WHERE started_at<=?").bind(start+n).run();
    items=await list();
    assert.deepEqual(items.map(item=>item.id),ids.slice(0,n));
    assert.deepEqual(items.map(item=>item.bundle.segments[0].bytes),items.map((_,i)=>i+1));
  }
  assert.deepEqual(items[200].bundle.segments.map(s=>[s.seq,s.bytes]),[[1,201],[2,7]]);
  assert.deepEqual(await list(),items);
  for(const item of [items[99],items[100]]) {
    const audio=Buffer.alloc(item.audio_bytes,1),path=item.id+'/archived';
    await audioStoreFor(env).put(item.id+':1',audio);
    const receipt={drive_path:item.bundle.dir,segments:[{seq:1,sha256:createHash('sha256').update(audio).digest('hex')}]};
    if(item===items[100]) {
      const bad=await sync(path,{drive_path:item.bundle.dir,sha256:'0'.repeat(64)},409);
      assert.equal(bad.error.code,'AUDIO_HASH_MISMATCH');
      assert.deepEqual(await list(),items.filter(r=>r.id!==items[99].id));
    }
    await sync(path,receipt);
    await sync(path,receipt);
  }
  assert.deepEqual((await list()).map(r=>r.id),ids.filter(id=>id!==items[99].id&&id!==items[100].id));
  assert.deepEqual((await list('diary/'+day)).map(r=>r.id),ids.filter(id=>id!==items[200].id));
});

test('30 天内有 200 条录音时能打开列表和搜索 101 条结果，分段数仍然准确',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1'};
  const now=Date.now();
  await app.db.prepare(`WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<200)
    INSERT INTO matrix_recordings(id,user_id,mode,source,status,business_day,started_at,title)
    SELECT printf('00000000-0000-4000-8000-%012d',i),?,'long','web','done',?,?-i,
      CASE WHEN i<=101 THEN '课程' ELSE '会议' END || i FROM numbers`).bind(owner,beijingDay(now),now).run();
  await app.db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,status)
    SELECT id,1,'done' FROM matrix_recordings WHERE title<>'课程1'
    UNION ALL SELECT id,2,'done' FROM matrix_recordings WHERE title='课程101'`).run();
  for(const [query,count] of [['',200],['?q=课程',101]]) {
    const response=await worker.fetch(new Request(app.origin+'/api/v1/recordings'+query,{headers:{Cookie:session.cookie}}),env);
    assert.equal(response.status,200);
    const items=(await response.json()).data.days.flatMap(day=>day.items);
    assert.equal(items.length,count);
    assert.equal(items[0].title,'课程1');assert.equal(items[0].segment_count,0);
    assert.equal(items[100].title,'课程101');assert.equal(items[100].segment_count,2);
    assert.equal(items[99].segment_count,1);
  }
});

test('30 天内有 1000 条录音时，第 200 条以后的录音也按顺序列出',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1'};
  const now=Date.now();
  await app.db.prepare(`WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<1000)
    INSERT INTO matrix_recordings(id,user_id,mode,source,status,business_day,started_at,title)
    SELECT printf('00000000-0000-4000-8000-%012d',i),?,'note','web','done',?,?-i,'随手记'||i FROM numbers`)
    .bind(owner,beijingDay(now),now).run();
  const response=await worker.fetch(new Request(app.origin+'/api/v1/recordings',{headers:{Cookie:session.cookie}}),env);
  assert.equal(response.status,200);
  const items=(await response.json()).data.days.flatMap(day=>day.items);
  assert.equal(items.length,1000);
  assert.deepEqual(items.map(item=>item.title),Array.from({length:1000},(_,i)=>'随手记'+(i+1)));
});

test('recording tables are created on first use and the flag query does not create them',async t=>{
  const app=await fixture(t,{migrationCount:33}),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const names=async()=>(await app.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'matrix_recording%' ORDER BY name").all()).results.map(row=>row.name);
  assert.deepEqual(await names(),[]);
  assert.equal((await app.request('/api/v1/recordings',{session})).status,404);
  assert.deepEqual(await names(),[]);
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',OPENAI_API_KEY:'synthetic-transcription-key'};
  const enabled=await worker.fetch(new Request(app.origin+'/api/v1/recordings/enabled'),env);
  assert.equal(enabled.status,200);
  assert.deepEqual(await enabled.json(),{data:{enabled:true}});
  assert.deepEqual(await names(),[]);
  const created=await worker.fetch(new Request(app.origin+'/api/v1/recordings',{method:'POST',headers:{Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin,'Content-Type':'application/json'},
    body:JSON.stringify({id:randomUUID(),mode:'note',source:'web',started_at:Date.now(),transcript:'只建表。'})}),env);
  assert.equal(created.status,200);
  assert.deepEqual(await names(),['matrix_recording_lectures','matrix_recording_segments','matrix_recordings']);
});

// 2026-12-16 点一下就录、录完再选：选了随手记的那条上传时带 X-Note-Direct。头一次就转出来、字数正常的直接进今天碎碎念；
// 不带的（老的按住说话、面板随手记）、字太少像乱出字的，照旧等本人点「存进碎碎念」。
test('录完再选的随手记：转写正常的直接进碎碎念，字太少的、不带标记的照旧等确认',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audioDb(),
    REVIEW_AI_FETCH:fakeAi().fetch,OPENAI_API_KEY:'synthetic-transcription-key'};
  const call=async(path,{method='GET',json,raw,headers={}}={})=>{
    const h={...headers,Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin};
    if(json!==undefined)h['Content-Type']='application/json';
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),env);
    const parsed=await response.json();
    return {status:response.status,data:parsed?.data,error:parsed?.error};
  };
  const note=async(direct,durationMs,{transcript,rms='0.2'}={})=>{
    const id=randomUUID();
    assert.equal((await call('/recordings',{method:'POST',json:{id,mode:'note',source:'web',started_at:Date.now(),...(transcript?{transcript}:{})}})).status,200);
    const headers={'Content-Type':'audio/webm','X-Segment-Duration-Ms':String(durationMs),...(rms===null?{}:{'X-Segment-Max-Rms':rms}),...(direct?{'X-Note-Direct':'1'}:{})};
    const put=await call('/recordings/'+id+'/segments/1',{method:'PUT',raw:Buffer.alloc(80,7),headers});
    assert.equal(put.status,200);
    const entry=await app.db.prepare('SELECT text FROM matrix_note_entries WHERE id=?').bind(id).first();
    return {id,data:put.data,entry};
  };
  const direct=await note(true,8000);
  assert.equal(direct.data.confirmation,null);assert.equal(direct.data.note_entry_id,direct.id);assert.equal(direct.data.status,'done');
  assert.equal(direct.entry.text,'阳台的绿萝该浇水了。','字直接进了今天的碎碎念');
  const plainNote=await note(false,8000);
  assert.equal(plainNote.data.confirmation,'save-note','不带标记的老路子不变');assert.equal(plainNote.entry,null);
  const sparse=await note(true,3*60*1000);
  assert.equal(sparse.data.confirmation,'save-note','三分钟只出九个字，像乱出字：等本人确认');assert.equal(sparse.entry,null);
  // 独立审查必改 2：手机先转好的字（随登记带上）也要过这几关；字和原声都留着等确认。
  for(const [why,durationMs,options] of [
    ['静音却出了「谢谢观看」',22000,{transcript:'谢谢观看',rms:'0'}],
    ['59 秒只出一个「嗯」',59000,{transcript:'嗯'}],
    ['58 秒只出「谢谢大家」',58000,{transcript:'谢谢大家。'}],
    ['像片尾套话',8000,{transcript:'谢谢观看！'}],
    ['音量没测到',8000,{transcript:'明天记得买牛奶',rms:null}],
  ]) {
    const held=await note(true,durationMs,options);
    assert.equal(held.data.confirmation,'save-note',why);assert.equal(held.entry,null,why+'：没进碎碎念');
    assert.equal(held.data.transcript,options.transcript,why+'：字留着');assert.equal(held.data.audio_bytes,80,why+'：原声留着');
  }
  const prefilled=await note(true,5000,{transcript:'明天记得买牛奶'});
  assert.equal(prefilled.data.confirmation,null,'正常短句照旧直接进');assert.equal(prefilled.entry.text,'明天记得买牛奶');
  const oldRule=await note(false,22000,{transcript:'谢谢观看'});
  assert.equal(oldRule.data.confirmation,null,'按住说话的老规则不变（不带新标记）');
});

test('录完再选的随手记：整条只剩片尾常用字词的等确认，两条转字路径都管；带实际内容的照旧直接进',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  let heard='';
  const ai=fakeAi();
  const fetch=async(url,init)=>String(url).includes('/audio/transcriptions')?Response.json({text:heard}):ai.fetch(url,init);
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audioDb(),
    REVIEW_AI_FETCH:fetch,OPENAI_API_KEY:'synthetic-transcription-key'};
  const call=async(path,{method='GET',json,raw,headers={}}={})=>{
    const h={...headers,Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin};
    if(json!==undefined)h['Content-Type']='application/json';
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),env);
    const parsed=await response.json();
    return {status:response.status,data:parsed?.data};
  };
  // way：'server' 网站转字；'phone' 手机转好随登记带上。音量 0.003：刚过静音线。
  const note=async(way,text,durationMs)=>{
    const id=randomUUID();heard=way==='server'?text:'不该用到网站转的字';
    assert.equal((await call('/recordings',{method:'POST',json:{id,mode:'note',source:'web',started_at:Date.now(),...(way==='phone'?{transcript:text}:{})}})).status,200);
    const put=await call('/recordings/'+id+'/segments/1',{method:'PUT',raw:Buffer.alloc(80,7),
      headers:{'Content-Type':'audio/webm','X-Segment-Duration-Ms':String(durationMs),'X-Segment-Max-Rms':'0.003','X-Note-Direct':'1'}});
    assert.equal(put.status,200);
    const entry=await app.db.prepare('SELECT text FROM matrix_note_entries WHERE id=?').bind(id).first();
    return {data:put.data,entry};
  };
  for(const way of ['server','phone']) {
    for(const [text,durationMs] of [['感谢大家的观看！',8500],['谢谢大家收看',20000],['谢谢观看，我们下期再见！',24000],['谢谢收听，欢迎订阅、点赞、关注。',9000]]) {
      const held=await note(way,text,durationMs);
      assert.equal(held.data.confirmation,'save-note',way+'「'+text+'」等确认');assert.equal(held.entry,null,way+'「'+text+'」没进碎碎念');
      assert.equal(held.data.audio_bytes,80,'原声留着');
    }
    for(const text of ['好的','买菜','明天开会','谢谢老王帮我修好了自行车']) {
      const ok=await note(way,text,3000);
      assert.equal(ok.data.confirmation,null,way+'「'+text+'」直接进');assert.equal(ok.entry?.text,text);
    }
  }
});

test('manual transcription retry still works after automatic attempts are used up',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const ai=fakeAi(),audio=audioDb();
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audio,
    REVIEW_AI_FETCH:ai.fetch,OPENAI_API_KEY:'synthetic-transcription-key'};
  async function call(path,{method='GET',json,raw,headers={},csrf=false}={}) {
    const h={...headers,Cookie:session.cookie};
    if(method!=='GET'||csrf)h['X-CSRF-Token']=session.csrfToken;
    if(method!=='GET')h.Origin=app.origin;
    if(json!==undefined)h['Content-Type']='application/json';
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),env);
    const bytes=Buffer.from(await response.arrayBuffer());
    const type=response.headers.get('content-type')||'';
    const parsed=type.includes('json')?JSON.parse(bytes.toString('utf8')):null;
    return {status:response.status,data:parsed?.data,error:parsed?.error};
  }
  const id=randomUUID(),started=Date.now();
  assert.equal((await call('/recordings',{method:'POST',json:{id,mode:'note',source:'web',started_at:started}})).status,200);
  const put=await call('/recordings/'+id+'/segments/1',{method:'PUT',raw:Buffer.alloc(80,7),headers:{'Content-Type':'audio/webm'}});
  assert.equal(put.data.confirmation,'save-note');
  await app.db.prepare("UPDATE matrix_recording_segments SET status='failed',attempts=3,transcript=NULL,error='没转成' WHERE recording_id=?").bind(id).run();
  await app.db.prepare("UPDATE matrix_recordings SET status='failed',error='有一段没转成文字',transcript=NULL,updated_at=? WHERE id=?").bind(Date.now()-20*60*1000,id).run();
  const listed=await call('/recordings',{csrf:true});
  const item=listed.data.days.flatMap(day=>day.items).find(row=>row.id===id);
  assert.equal(item.status,'failed');
  assert.equal((await app.db.prepare('SELECT attempts,status FROM matrix_recording_segments WHERE recording_id=?').bind(id).first()).attempts,3);
  const retried=await call('/recordings/'+id+'/retry',{method:'POST'});
  assert.equal(retried.status,200);
  assert.equal(retried.data.confirmation,'save-note');
  assert.match(retried.data.transcript,/绿萝/);
  const after=await app.db.prepare('SELECT attempts,status FROM matrix_recording_segments WHERE recording_id=?').bind(id).first();
  assert.equal(after.attempts,4);
  assert.equal(after.status,'done');
});

test('网页日记和长录音：转写半路退出停在「正在识别」，同一段再传上来超时就当场重转，迟到的旧结果不算',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const ai=fakeAi(),audio=audioDb();
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audio,
    REVIEW_AI_FETCH:ai.fetch,OPENAI_API_KEY:'synthetic-transcription-key'};
  async function call(path,{method='GET',raw,json}={},extra) {
    const h={Cookie:session.cookie};
    if(method!=='GET')Object.assign(h,{'X-CSRF-Token':session.csrfToken,Origin:app.origin});
    if(json!==undefined)h['Content-Type']='application/json';
    if(raw)Object.assign(h,{'Content-Type':'audio/webm','X-Recording-Continues':'1','X-Segment-Duration-Ms':'5000','X-Segment-Max-Rms':'0.03'});
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),extra?{...env,...extra}:env);
    const parsed=await response.json().catch(()=>null);
    return {status:response.status,data:parsed?.data,error:parsed?.error};
  }
  const seg=id=>app.db.prepare('SELECT status,attempts,transcript FROM matrix_recording_segments WHERE recording_id=? AND seq=1').bind(id).first();
  const transcribed=()=>ai.calls.filter(url=>url.includes('/audio/transcriptions')).length;
  for(const mode of ['diary','long']) {
    const id=randomUUID(),path='/recordings/'+id,raw=Buffer.alloc(80,mode==='diary'?3:4);
    assert.equal((await call('/recordings',{method:'POST',json:{id,mode,source:'web',started_at:Date.now()}})).status,200);
    // 第一次上传：网站收下原声、开始转写，负责转写的请求一直没回来。
    const delayed=delayedModel();
    const first=call(path+'/segments/1',{method:'PUT',raw},{REVIEW_AI_FETCH:async(url,init)=>{
      if(String(url).includes('/audio/transcriptions'))return Response.json(await delayed.run());
      return ai.fetch(url,init);
    }});
    await delayed.wait(first);
    // 没到十分钟：照旧说「正在识别」，不重转。
    const before=transcribed();
    assert.equal((await call(path+'/segments/1',{method:'PUT',raw})).error.code,'SEGMENT_BUSY');
    assert.equal(transcribed(),before);
    // 换了一份原声：仍然拒收，不能借超时把别的声音换进来。
    await app.db.prepare('UPDATE matrix_recording_segments SET updated_at=? WHERE recording_id=?').bind(Date.now()-30*60*1000,id).run();
    assert.equal((await call(path+'/segments/1',{method:'PUT',raw:Buffer.alloc(80,9)})).error.code,'SEGMENT_CONFLICT');
    // 超时以后同一段再传上来：当场用网站存的原声重转，只转一次。
    const again=await call(path+'/segments/1',{method:'PUT',raw});
    assert.equal(again.status,200,JSON.stringify(again.error));
    assert.equal(transcribed(),before+1);
    const redone=await seg(id);
    assert.deepEqual([redone.status,redone.attempts],['done',2]);
    assert.match(redone.transcript,/绿萝/);
    // 旧请求这时才回来：它领的是第 1 次，写不进去。
    delayed.resolve({text:'迟到的旧文字'});
    await first;
    assert.equal((await seg(id)).transcript,redone.transcript);
    // 再传一次（比如回执丢了）：直接收下，不再转写。
    assert.equal((await call(path+'/segments/1',{method:'PUT',raw})).status,200);
    assert.equal(transcribed(),before+1);
    if(mode==='diary') {
      const finished=await call(path+'/finish',{method:'POST'});
      assert.equal(finished.data.status,'done',JSON.stringify(finished.data));
      assert.match(finished.data.transcript,/绿萝/);
      assert.doesNotMatch(finished.data.transcript,/迟到/);
    }
  }
  // 先被打开的列表收回成「失败」，同一段再传上来：也当场重转，不用再等十分钟。
  {
    const id=randomUUID(),path='/recordings/'+id,raw=Buffer.alloc(80,6);
    await call('/recordings',{method:'POST',json:{id,mode:'diary',source:'web',started_at:Date.now()}});
    const delayed=delayedModel();
    const first=call(path+'/segments/1',{method:'PUT',raw},{REVIEW_AI_FETCH:async()=>Response.json(await delayed.run())});
    await delayed.wait(first);
    await app.db.prepare('UPDATE matrix_recording_segments SET updated_at=? WHERE recording_id=?').bind(Date.now()-30*60*1000,id).run();
    const listed=await worker.fetch(new Request(app.origin+'/api/v1/recordings',{headers:{Cookie:session.cookie,'X-CSRF-Token':session.csrfToken}}),env);
    assert.equal(listed.status,200);
    assert.equal((await seg(id)).status,'failed');
    const before=transcribed();
    assert.equal((await call(path+'/segments/1',{method:'PUT',raw})).status,200);
    assert.equal(transcribed(),before+1);
    assert.equal((await seg(id)).status,'done');
    delayed.resolve({text:'迟到的旧文字'});
    await first;
    assert.doesNotMatch((await seg(id)).transcript,/迟到/);
  }
  // 三次都没转成：停在「失败」，网站不再说正忙，日记卡片能点重试。
  const id=randomUUID(),path='/recordings/'+id,raw=Buffer.alloc(80,5);
  await call('/recordings',{method:'POST',json:{id,mode:'diary',source:'web',started_at:Date.now()}});
  await call(path+'/segments/1',{method:'PUT',raw});
  await app.db.prepare("UPDATE matrix_recording_segments SET status='transcribing',transcript=NULL,attempts=3,updated_at=? WHERE recording_id=?").bind(Date.now()-30*60*1000,id).run();
  const before=transcribed();
  assert.equal((await call(path+'/segments/1',{method:'PUT',raw})).status,200);
  assert.equal(transcribed(),before);
  assert.equal((await seg(id)).status,'failed');
  const finished=await call(path+'/finish',{method:'POST'});
  assert.equal(finished.data.status,'failed');
  assert.equal((await call(path+'/retry',{method:'POST'})).data.status,'done');
});

test('网页日记、长录音还有段在手机里：读列表只重转超时的那一段，不替手机收尾；之后各段都能传入，手机收尾一次',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  // 按原声长短给不同的话：第 1 段 80 字节，最后一段 81 字节。
  let transcribed=0;
  const words=size=>size===81?'最后这一句一定要留下来。':'前面说了一大段今天的事情。';
  const ai=async(url,init)=>{
    if(!String(url).includes('/audio/transcriptions'))return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({title:'一段',one_line:'一段',points:[],outline:[],quotes:[]})}]}]});
    transcribed++;
    const form=init.body instanceof FormData?init.body:await new Response(init.body,{headers:init.headers}).formData();
    return Response.json({text:words((await form.get('file').arrayBuffer()).byteLength)});
  };
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audioDb(),REVIEW_AI_FETCH:ai,OPENAI_API_KEY:'synthetic-transcription-key'};
  async function call(path,{method='GET',raw,json,list=false}={},extra) {
    const h={Cookie:session.cookie};
    if(method!=='GET'||list)h['X-CSRF-Token']=session.csrfToken;
    if(method!=='GET')h.Origin=app.origin;
    if(json!==undefined)h['Content-Type']='application/json';
    if(raw)Object.assign(h,{'Content-Type':'audio/webm','X-Recording-Continues':'1','X-Segment-Duration-Ms':'5000','X-Segment-Max-Rms':'0.03',
      'X-Segment-Start-Ms':String(raw.length===81?5000:0)});
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),extra?{...env,...extra}:env);
    const parsed=await response.json().catch(()=>null);
    return {status:response.status,data:parsed?.data,error:parsed?.error};
  }
  for(const mode of ['diary','long']) {
    const id=randomUUID(),path='/recordings/'+id,first=Buffer.alloc(80,1),tail=Buffer.alloc(81,2);
    await call('/recordings',{method:'POST',json:{id,mode,source:'web',started_at:Date.now()}});
    // 第 1 段：网站收下了，转写请求半路退出，手机没拿到回执。
    const delayed=delayedModel();
    const hung=call(path+'/segments/1',{method:'PUT',raw:first},{REVIEW_AI_FETCH:async(url,init)=>String(url).includes('/audio/transcriptions')?Response.json(await delayed.run()):ai(url,init)});
    await delayed.wait(hung);
    // 分段和整条都 11 分钟没动；最后一段还在手机里（在等限流）。这时读一次列表，带写入身份。
    const old=Date.now()-11*60*1000;
    await app.db.prepare('UPDATE matrix_recording_segments SET updated_at=? WHERE recording_id=?').bind(old,id).run();
    await app.db.prepare('UPDATE matrix_recordings SET updated_at=? WHERE id=?').bind(old,id).run();
    const before=transcribed;
    assert.equal((await call('/recordings',{list:true})).status,200);
    const row=await app.db.prepare('SELECT status FROM matrix_recordings WHERE id=?').bind(id).first();
    const seg=await app.db.prepare('SELECT status,transcript FROM matrix_recording_segments WHERE recording_id=? AND seq=1').bind(id).first();
    assert.equal(transcribed,before+1,mode+'：列表把超时的那一段重转了');
    assert.equal(seg.status,'done');
    assert.ok(!['done','failed','organizing'].includes(row.status),mode+'：手机没收尾，整条不能被列表关掉：'+row.status);
    // 限流过了：手机把各段传上来（第 1 段回执丢了再传一次），都收下。
    assert.equal((await call(path+'/segments/1',{method:'PUT',raw:first})).status,200);
    const last=await call(path+'/segments/2',{method:'PUT',raw:tail});
    assert.equal(last.status,200,mode+'：最后一段：'+JSON.stringify(last.error));
    const finished=await call(path+'/finish',{method:'POST'});
    assert.ok(['done','organizing'].includes(finished.data.status),JSON.stringify(finished.data));
    const done=await app.db.prepare('SELECT transcript FROM matrix_recordings WHERE id=?').bind(id).first();
    assert.match(done.transcript,/最后这一句/,mode+'：整条文字里有最后一句');
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM matrix_recording_segments WHERE recording_id=?').bind(id).first()).n,2);
    // 半路退出的那次这才回来：写不进去，也不改整条。
    delayed.resolve({text:'迟到的旧文字'});
    await hung;
    assert.doesNotMatch((await app.db.prepare('SELECT transcript FROM matrix_recordings WHERE id=?').bind(id).first()).transcript||'',/迟到/);
  }
  // 手机说传完了，有段的转写却早就没人写回：收尾成「失败」，能点重试，不会一直停在「正在识别」。
  const id=randomUUID(),path='/recordings/'+id;
  await call('/recordings',{method:'POST',json:{id,mode:'diary',source:'web',started_at:Date.now()}});
  await call(path+'/segments/1',{method:'PUT',raw:Buffer.alloc(80,3)});
  await app.db.prepare("UPDATE matrix_recording_segments SET status='transcribing',updated_at=? WHERE recording_id=?").bind(Date.now()-11*60*1000,id).run();
  assert.equal((await call(path+'/finish',{method:'POST'})).data.status,'failed');
  assert.equal((await call(path+'/retry',{method:'POST'})).data.status,'done');
});

test('日记收过尾以后才转完的段：网站自己合稿收尾，不缺段、不等手机；没收过尾的照旧不碰',async t=>{
  const app=await fixture(t),session=await app.login(),kp=ed25519Keypair();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  // 全是合成的话。按原声长短区分第几段：80、81、82 字节。
  const words={80:'第一段说的是早上出门。',81:'第二段说的是中午吃饭。',82:'第三段说的是晚上回家。'};
  const whole=[80,81,82].map(size=>words[size]).join('\n');
  const broken=new Set();
  let transcribed=0;
  const ai=async(url,init)=>{
    if(!String(url).includes('/audio/transcriptions'))return new Response('unexpected',{status:500});
    const form=init.body instanceof FormData?init.body:await new Response(init.body,{headers:init.headers}).formData();
    const size=(await form.get('file').arrayBuffer()).byteLength;
    if(broken.has(size))return new Response(JSON.stringify({error:{message:'synthetic failure'}}),{status:400,headers:{'Content-Type':'application/json'}});
    transcribed++;
    return Response.json({text:words[size]});
  };
  const audio=audioDb();
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audio,REVIEW_AI_FETCH:ai,
    OPENAI_API_KEY:'synthetic-transcription-key',DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({'synthetic-archive':kp.pubB64})};
  async function call(path,{method='GET',raw,json,list=false,legacy=false}={},extra) {
    const h={Cookie:session.cookie};
    if(method!=='GET'||list)h['X-CSRF-Token']=session.csrfToken;
    if(method!=='GET')h.Origin=app.origin;
    if(json!==undefined)h['Content-Type']='application/json';
    if(raw)Object.assign(h,{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'5000','X-Segment-Max-Rms':'0.03',
      'X-Segment-Start-Ms':String((raw.length-80)*5000),...(legacy?{}:{'X-Recording-Continues':'1'})});
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),extra?{...env,...extra}:env);
    const parsed=await response.json().catch(()=>null);
    return {status:response.status,data:parsed?.data,error:parsed?.error};
  }
  async function sync(route,body) {
    const path='/api/v1/recording-sync/'+route,method=body?'POST':'GET',raw=body?Buffer.from(JSON.stringify(body)):undefined;
    const headers=signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path,method,raw});
    const response=await worker.fetch(new Request(app.origin+path,{method,headers,body:raw}),env);
    assert.equal(response.status,200,route);
    return (await response.json()).data;
  }
  const rowOf=id=>app.db.prepare('SELECT status,error,transcript,audio_store,drive_state FROM matrix_recordings WHERE id=?').bind(id).first();
  const segOf=(id,seq)=>app.db.prepare('SELECT status,attempts,transcript FROM matrix_recording_segments WHERE recording_id=? AND seq=?').bind(id,seq).first();
  const age=(id,seq)=>Promise.all([
    app.db.prepare('UPDATE matrix_recording_segments SET updated_at=? WHERE recording_id=?'+(seq?' AND seq='+seq:'')).bind(Date.now()-11*60*1000,id).run(),
    app.db.prepare('UPDATE matrix_recordings SET updated_at=? WHERE id=?').bind(Date.now()-11*60*1000,id).run()]);
  const parts=[1,2,3].map(seq=>Buffer.alloc(79+seq,seq));
  async function record(count=3) {
    const id=randomUUID();
    assert.equal((await call('/recordings',{method:'POST',json:{id,mode:'diary',source:'app',started_at:Date.now()-60000}})).status,200);
    for(const raw of parts.slice(0,count))assert.equal((await call('/recordings/'+id+'/segments/'+(raw.length-79),{method:'PUT',raw})).status,200);
    return id;
  }

  // 一、照正式站那条的经过走一遍：第 2 段头一次没转成，手机收尾成「失败」；后来读列表时网站自动重转第 2 段，
  // 重转还没回来，本人又点了一次重试：整条被改回「正在转文字」，合稿里只有第 1、3 段。重转的那个请求再没回来。
  {
    broken.add(81);
    const id=await record(),path='/recordings/'+id;
    broken.clear();
    const failed=await call(path+'/finish',{method:'POST'});
    assert.equal(failed.data.status,'failed');
    assert.deepEqual([(await segOf(id,1)).status,(await segOf(id,2)).status,(await segOf(id,3)).status],['done','failed','done']);
    await age(id);
    const delayed=delayedModel();
    const hung=call('/recordings',{list:true},{REVIEW_AI_FETCH:async()=>Response.json(await delayed.run())});
    await delayed.wait(hung);
    assert.equal((await call(path+'/retry',{method:'POST'})).data.status,'transcribing');
    const stuck=await rowOf(id);
    assert.deepEqual([stuck.status,stuck.error,stuck.transcript],['transcribing',null,words[80]+'\n'+words[82]]);
    // 十分钟后再读列表：第 2 段被收回、重转好了。以前到这里就永远停在「正在转文字」、合稿缺第 2 段。
    await age(id,2);
    const before=transcribed;
    assert.equal((await call('/recordings',{list:true})).status,200);
    assert.equal(transcribed,before+1);
    const closed=await rowOf(id);
    assert.deepEqual([closed.status,closed.error,closed.transcript],['done',null,whole]);
    // 没回来的那次这时才回来：写不进分段，也不改整条。
    delayed.resolve({text:'迟到的旧文字'});
    await hung;
    assert.equal((await rowOf(id)).transcript,whole);
    assert.equal((await segOf(id,2)).transcript,words[81]);
  }

  // 二、已经停住的旧记录（各段都转完、整条「正在转文字」、合稿缺第 2 段）：归档服务来取待搬清单时收尾，
  // 分段文字一个字不动、不重新转写，原声核对过摘要才释放。
  {
    const id=await record();
    await app.db.prepare("UPDATE matrix_recordings SET status='transcribing',transcript=? WHERE id=?").bind(words[80]+'\n'+words[82],id).run();
    const texts=await Promise.all([1,2,3].map(seq=>segOf(id,seq)));
    const before=transcribed;
    const item=(await sync('pending')).items.find(one=>one.id===id);
    assert.ok(item,'收尾后这一趟就在待搬清单里');
    assert.equal(item.transcript,whole);
    assert.equal(item.bundle.transcript_md,whole);
    assert.deepEqual(item.bundle.segments.map(seg=>seg.seq),[1,2,3]);
    assert.equal(transcribed,before);
    assert.deepEqual(await Promise.all([1,2,3].map(seq=>segOf(id,seq))),texts);
    const kept=await rowOf(id);
    assert.deepEqual([kept.status,kept.audio_store,kept.drive_state],['done','buffer','pending']);
    const hashes=parts.map((raw,i)=>({seq:i+1,sha256:createHash('sha256').update(raw).digest('hex')}));
    for(const [i,raw] of parts.entries())assert.deepEqual(Buffer.from(await audioStoreFor(env).get(id+':'+(i+1)+':'+hashes[i].sha256)),raw);
    await sync(id+'/archived',{drive_path:item.bundle.dir,segments:hashes});
    const moved=await rowOf(id);
    assert.deepEqual([moved.status,moved.audio_store,moved.drive_state,moved.transcript],['done','drive','done',whole]);
  }

  // 三、同样停住的旧记录：本人打开录音库（读列表，不带写入身份也行）就收尾。
  {
    const id=await record();
    await app.db.prepare("UPDATE matrix_recordings SET status='transcribing',transcript=? WHERE id=?").bind(words[80]+'\n'+words[82],id).run();
    assert.equal((await call('/recordings')).status,200);
    const closed=await rowOf(id);
    assert.deepEqual([closed.status,closed.transcript],['done',whole]);
  }

  // 四、只有一段的短日记：收尾时这一段还在转，一个字都没有，也要留下「收过尾」的记号；段转完后网站收尾。
  {
    const id=randomUUID(),path='/recordings/'+id;
    await call('/recordings',{method:'POST',json:{id,mode:'diary',source:'app',started_at:Date.now()-60000}});
    const delayed=delayedModel();
    const first=call(path+'/segments/1',{method:'PUT',raw:parts[0]},{REVIEW_AI_FETCH:async()=>Response.json(await delayed.run())});
    await delayed.wait(first);
    assert.equal((await call(path+'/finish',{method:'POST'})).data.status,'transcribing');
    assert.deepEqual(Object.values(await rowOf(id)).slice(0,3),['transcribing',null,'']);
    // 这一段还没转完：读列表、取待搬清单都不能提前收尾。
    await call('/recordings');
    await sync('pending');
    assert.equal((await rowOf(id)).status,'transcribing');
    delayed.resolve({text:words[80]});
    assert.equal((await first).status,200);
    assert.equal((await rowOf(id)).status,'transcribing','手机没再来收尾');
    await call('/recordings');
    const closed=await rowOf(id);
    assert.deepEqual([closed.status,closed.transcript],['done',words[80]]);
  }

  // 五、手机还没收过尾的（可能还拿着后面几段）：各段都转完也不替它收尾，后面的段照样收。
  {
    const id=await record(2),path='/recordings/'+id;
    await call('/recordings',{list:true});
    await sync('pending');
    const open=await rowOf(id);
    assert.deepEqual([open.status,open.transcript],['transcribing',null]);
    assert.equal((await call(path+'/segments/3',{method:'PUT',raw:parts[2]})).status,200);
    const finished=await call(path+'/finish',{method:'POST'});
    assert.deepEqual([finished.data.status,finished.data.transcript],['done',whole]);
  }

  // 六、收过尾、有一段三次都没转成：不再一直「正在转文字」，收尾成「失败」，卡片上能点重试。
  {
    const id=await record();
    await app.db.prepare("UPDATE matrix_recordings SET status='transcribing',transcript=? WHERE id=?").bind(words[80]+'\n'+words[82],id).run();
    await app.db.prepare("UPDATE matrix_recording_segments SET status='failed',transcript=NULL,error='转写失败，请重试',attempts=3 WHERE recording_id=? AND seq=2").bind(id).run();
    await call('/recordings');
    const failed=await rowOf(id);
    assert.deepEqual([failed.status,failed.error,failed.transcript],['failed','转写失败，请重试',words[80]+'\n'+words[82]]);
    const retried=await call(path(id)+'/retry/2',{method:'POST'});
    assert.deepEqual([retried.data.status,retried.data.transcript],['done',whole]);
  }

  // 七、整条已是「失败」，自动补转把第 2 段转好、写进了分段，整条还没来得及写请求就断了：
  // 各段都转好了、合稿缺第 2 段。读列表或取待搬清单时补上，不重新转写。
  const lacking=words[80]+'\n'+words[82];
  async function interrupted(error='转写失败，请重试') {
    broken.add(81);
    const id=await record();
    broken.clear();
    assert.equal((await call(path(id)+'/finish',{method:'POST'})).data.status,'failed');
    await app.db.prepare("UPDATE matrix_recording_segments SET status='done',transcript=?,error=NULL,attempts=2 WHERE recording_id=? AND seq=2").bind(words[81],id).run();
    await app.db.prepare('UPDATE matrix_recordings SET error=? WHERE id=?').bind(error,id).run();
    assert.deepEqual(Object.values(await rowOf(id)).slice(0,3),['failed',error,lacking]);
    return id;
  }
  {
    const before=transcribed,byList=await interrupted(),bySync=await interrupted();
    await call('/recordings');
    assert.ok((await sync('pending')).items.some(one=>one.id===bySync&&one.transcript===whole));
    for(const id of [byList,bySync])assert.deepEqual(Object.values(await rowOf(id)).slice(0,3),['done',null,whole]);
    assert.equal(transcribed,before+4,'只有建这两条时各转了两段，补合稿不再转写');
  }

  // 八、不该碰的「失败」：等本人确认的三种、还有失败段的、有段正在重转的、已删除的。读列表和取清单都原样不动。
  {
    const waiting=[];
    for(const error of ['可能没录到说话','可能没转全','没听到说话'])waiting.push(await interrupted(error));
    const exhausted=await interrupted(),retrying=await interrupted(),deleted=await interrupted();
    await app.db.prepare("UPDATE matrix_recording_segments SET status='failed',transcript=NULL,error='转写失败，请重试',attempts=3 WHERE recording_id=? AND seq=2").bind(exhausted).run();
    await app.db.prepare("UPDATE matrix_recording_segments SET status='transcribing',updated_at=? WHERE recording_id=? AND seq=2").bind(Date.now(),retrying).run();
    await app.db.prepare('UPDATE matrix_recordings SET deleted_at=? WHERE id=?').bind(Date.now(),deleted).run();
    const all=[...waiting,exhausted,retrying,deleted],before=await Promise.all(all.map(rowOf));
    for(let i=0;i<4;i++){await call('/recordings');await sync('pending');}
    assert.deepEqual(await Promise.all(all.map(rowOf)),before);
    // 重转的那一段转完了：下一次读列表就合上。
    await app.db.prepare("UPDATE matrix_recording_segments SET status='done' WHERE recording_id=? AND seq=2").bind(retrying).run();
    await call('/recordings');
    assert.deepEqual(Object.values(await rowOf(retrying)).slice(0,3),['done',null,whole]);
  }

  // 九、一次最多收两条，剩下的下一次再收；已经收好的再读多少次也不变。
  {
    const ids=[await interrupted(),await interrupted(),await interrupted()];
    const done=async()=>(await Promise.all(ids.map(rowOf))).filter(row=>row.status==='done').length;
    await call('/recordings');
    assert.equal(await done(),2);
    await call('/recordings');
    assert.equal(await done(),3);
    const settled=await Promise.all(ids.map(id=>app.db.prepare('SELECT status,transcript,updated_at FROM matrix_recordings WHERE id=?').bind(id).first()));
    await call('/recordings');
    await sync('pending');
    assert.deepEqual(await Promise.all(ids.map(id=>app.db.prepare('SELECT status,transcript,updated_at FROM matrix_recordings WHERE id=?').bind(id).first())),settled);
  }

  // 十、旧约定（不带「后面还有」标记、最后一段自动收尾）的上传，另一段还在转时不留「收过尾」的记号，网站不替它收尾。
  {
    const id=randomUUID();
    await call('/recordings',{method:'POST',json:{id,mode:'diary',source:'web',started_at:Date.now()-60000}});
    const delayed=delayedModel();
    const first=call(path(id)+'/segments/1',{method:'PUT',raw:parts[0]},{REVIEW_AI_FETCH:async()=>Response.json(await delayed.run())});
    await delayed.wait(first);
    assert.equal((await call(path(id)+'/segments/2',{method:'PUT',raw:parts[1],legacy:true})).status,200);
    assert.deepEqual(Object.values(await rowOf(id)).slice(0,3),['transcribing',null,null]);
    delayed.resolve({text:words[80]});
    await first;
    await call('/recordings');
    await sync('pending');
    assert.deepEqual(Object.values(await rowOf(id)).slice(0,3),['transcribing',null,null]);
  }

  // 十一、和长录音的服务器自动整理放在同一个库里：各管各的。归档服务来问「该整理哪些」、来看进度的那几条路不替日记收尾；
  // 取待搬清单时日记收尾，长录音的文字、整理稿、版本、改动时间和整理进度都不动；之后长录音照原版本号整理完，日记也不再变；
  // 收好的日记不会排进整理的队。
  {
    const login={LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',MEMOS_OWNER_ID:owner,
      DIARY_PAGE:'1',AI_KEYS_ENCRYPTION_SECRET:randomBytes(32).toString('hex')};
    let organizing=0;
    const organizer=async(url,init)=>{
      if(String(url).includes('/audio/transcriptions'))return ai(url,init);
      organizing++;
      const at=/\[([\d:]+)\]/.exec(JSON.parse(init.body).input.at(-1).content)?.[1];
      return Response.json({status:'completed',usage:{input_tokens:1000,output_tokens:100},output:[{type:'message',content:[{type:'output_text',
        text:JSON.stringify({title:'合成的一课',one_line:'小结',points:['要点'],outline:[{at,text:'开头'}],quotes:['原话 '+at]})}]}]});
    };
    const server={...login,REVIEW_AI_FETCH:organizer};
    async function signed(route,body) {
      const full='/api/v1/recording-sync/'+route,method=body?'POST':'GET',raw=body?Buffer.from(JSON.stringify(body)):undefined;
      const headers=signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:full,method,raw});
      const response=await worker.fetch(new Request(app.origin+full,{method,headers,body:raw}),{...env,...server});
      const parsed=await response.json().catch(()=>null);
      return {status:response.status,data:parsed?.data,error:parsed?.error};
    }
    const diary=await record();
    await app.db.prepare("UPDATE matrix_recordings SET status='transcribing',transcript=? WHERE id=?").bind(lacking,diary).run();
    const settings=await call('/ai-providers',{},server);
    assert.equal((await call('/ai-providers/settings',{method:'PUT',json:{expected_version:settings.data.version,auto_organize:true}},server)).status,200);
    let lesson='';
    for(let i=0;lesson.length<1000;i++)lesson+=(i?'\n':'')+`[${formatStamp(i*10000)}] 第 ${i} 句，讲合成的供给和需求。`;
    const long=randomUUID(),at=Date.now()+1000;
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,organized,
      audio_store,drive_state,version,created_at,updated_at,deleted_at) VALUES(?,?,'long','app',NULL,?,60000,'2026-12-22','recording','done',?,NULL,'none','done',1,?,?,NULL)`)
      .bind(long,owner,at,lesson,at,at).run();
    const longOf=()=>app.db.prepare('SELECT status,transcript,organized,title,version,updated_at FROM matrix_recordings WHERE id=?').bind(long).first();
    const jobOf=()=>app.db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind('recording-organize:'+long).first();
    const diaryOf=()=>app.db.prepare('SELECT status,error,transcript,version,updated_at FROM matrix_recordings WHERE id=?').bind(diary).first();
    const texts=await Promise.all([1,2,3].map(seq=>segOf(diary,seq)));
    // 整理那几条路：只排长录音，日记不认、也不替它收尾。
    assert.deepEqual((await signed('organize-queue')).data,{on:true,items:[{id:long,version:1}]});
    assert.equal((await signed(long+'/organize')).status,200);
    assert.equal((await signed(diary+'/organize')).error.code,'NOT_READY');
    assert.equal((await signed(diary+'/organize',{version:1,auto:true})).error.code,'NOT_READY');
    assert.deepEqual(Object.values(await diaryOf()).slice(0,3),['transcribing',null,lacking]);
    // 取待搬清单：日记收尾，长录音原样。
    const untouched=await longOf(),job=await jobOf(),before=transcribed;
    const listed=await signed('pending');
    assert.equal(listed.status,200);
    assert.equal(listed.data.items.find(one=>one.id===diary)?.transcript,whole);
    const closed=await diaryOf();
    assert.deepEqual([closed.status,closed.error,closed.transcript],['done',null,whole]);
    assert.deepEqual(await longOf(),untouched);
    assert.deepEqual(await jobOf(),job);
    assert.deepEqual([transcribed,organizing],[before,0],'收尾不转写、不整理');
    // 长录音照原来的版本号整理完；日记从收尾以后一个字、一个时间都没再变，也没排进整理的队。
    const made=await signed(long+'/organize',{version:1,auto:true});
    assert.equal(made.status,200,JSON.stringify(made.error));
    assert.equal(made.data.state,'done');
    const organized=await longOf();
    assert.deepEqual([organized.status,organized.transcript,Boolean(organized.organized)],['done',lesson,true]);
    assert.equal(organizing,1);
    assert.deepEqual((await signed('organize-queue')).data.items,[]);
    await signed('pending');
    assert.deepEqual(await diaryOf(),closed);
    assert.deepEqual(await Promise.all([1,2,3].map(seq=>segOf(diary,seq))),texts);
    assert.equal((await signed(diary+'/organize',{version:closed.version,auto:true})).error.code,'NOT_READY');
    assert.equal((await app.db.prepare('SELECT organized FROM matrix_recordings WHERE id=?').bind(diary).first()).organized,null);
  }
  function path(id){return '/recordings/'+id;}
});

test('desktop reports recordings it already archived to Drive, and the US server does not move them again',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const ai=fakeAi(),audio=audioDb(),kp=ed25519Keypair();
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audio,PUBLIC_BUSINESS_MODE:'1',
    REVIEW_AI_FETCH:ai.fetch,OPENAI_API_KEY:'synthetic-transcription-key',DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({'synthetic-archive':kp.pubB64})};
  // 桌面端和调用 /recording/process 时一样：公开工作区的业务头，没有 cookie。
  async function desk(path,{method='GET',json}={},extra) {
    const headers={'X-Public-Business':'1'};
    if(method!=='GET')headers.Origin=app.origin;
    if(json!==undefined)headers['Content-Type']='application/json';
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers,body:json!==undefined?JSON.stringify(json):undefined}),extra?{...env,...extra}:env);
    const parsed=await response.json().catch(()=>null);
    return {status:response.status,data:parsed?.data,error:parsed?.error};
  }
  async function sync(path) {
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{headers:signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1'+path})}),env);
    return (await response.json()).data;
  }
  const started=Date.now()-120_000,today=beijingDay(started),yesterday=shiftDay(today,-1);
  const diaryId=randomUUID(),longId=randomUUID(),noteId=randomUUID(),entryId=randomUUID();
  const diary={id:diaryId,mode:'diary',source:'desktop',started_at:started,duration_ms:95_000,business_day:yesterday,day_basis:'manual',
    title:'晚上跑步',transcript:'今天跑了五公里，膝盖有点酸。',organize_md:'晚上跑步\n\n今天跑了五公里，膝盖有点酸。',
    drive_path:'好多鱼录音/01-语音速记/2026-12/2026-12-10_录音073000_123456'};
  const reported=await desk('/recordings',{method:'POST',json:diary});
  assert.equal(reported.status,200);
  assert.equal(reported.data.status,'done');
  assert.equal(reported.data.source,'desktop');
  assert.equal(reported.data.drive_state,'done');
  assert.equal(reported.data.drive_path,diary.drive_path);
  assert.equal(reported.data.audio_store,'drive');
  assert.equal(reported.data.business_day,yesterday);
  assert.equal(reported.data.day_basis,'manual');
  assert.equal(reported.data.transcript,diary.transcript);
  assert.equal(reported.data.markdown,diary.organize_md);
  assert.equal(reported.data.status_label,'已存好，之后整理进 '+monthDay(yesterday)+' 日记');
  const again=await desk('/recordings',{method:'POST',json:diary});
  assert.equal(again.status,200);assert.equal(again.data.id,diaryId);assert.equal(again.data.version,1);

  // 缓存满了也照收：桌面端的音频在 Drive 里，不占临时音频库。
  const long={id:longId,mode:'long',source:'desktop',started_at:started-3_600_000,duration_ms:3_000_000,title:'读书会 第 3 期',
    transcript:'【0:00 起】\n开场介绍。\n\n【8:00 起】\n讨论第三章。',
    organize_md:'# 读书会要点\n\n第一段讲了**供给**。\n\n第二段讲需求。\n\n第二份标题\n\n第三段讲货币。',
    drive_path:'好多鱼录音/02-长录音/2026-12/2026-12-10_录音063000_654321'};
  const longReported=await desk('/recordings',{method:'POST',json:long},{RECORDING_AUDIO_CACHE_BYTES:'0'});
  assert.equal(longReported.status,200);
  assert.equal(longReported.data.status,'done');
  assert.equal(longReported.data.title,'读书会 第 3 期');
  assert.equal(longReported.data.status_label,'AI 整理好了');
  assert.equal(longReported.data.organized.one_line,'第一段讲了供给。');
  assert.deepEqual(longReported.data.organized.points,['第二段讲需求。','第二份标题','第三段讲货币。']);
  assert.equal(longReported.data.markdown,long.organize_md);

  const note={id:noteId,mode:'note',source:'desktop',started_at:started-60_000,duration_ms:30_000,transcript:'下午三点去楼下取快递。',
    note_entry_id:entryId,organize_md:'取快递\n\n下午三点去楼下取快递。',drive_path:'好多鱼录音/01-语音速记/2026-12/2026-12-10_录音071000_111111'};
  const noted=await desk('/recordings',{method:'POST',json:note});
  assert.equal(noted.status,200);
  assert.equal(noted.data.status_label,'已存进碎碎念');
  assert.equal(noted.data.note_entry_id,entryId);
  assert.equal(noted.data.drive_state,'done');
  assert.equal(noted.data.title,'取快递');
  assert.equal(ai.calls.length,0);
  const audioTable=await audio.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='recording_audio'").first();
  assert.ok(!audioTable||Number((await audio.prepare('SELECT count(*) AS n FROM recording_audio').first()).n)===0);

  const pending=await sync('/recording-sync/pending');
  assert.ok(!pending.items.some(item=>[diaryId,longId,noteId].includes(item.id)));
  const diaryDay=await sync('/recording-sync/diary/'+yesterday);
  const fromDesktop=diaryDay.items.find(item=>item.id===diaryId);
  assert.ok(fromDesktop);
  assert.equal(fromDesktop.transcript,diary.transcript);
  assert.equal(fromDesktop.drive_state,'done');
  assert.equal(fromDesktop.drive_path,diary.drive_path);
  assert.equal(fromDesktop.source,'desktop');
  assert.equal(fromDesktop.bundle.description.transcript_complete,true);
  assert.ok(!diaryDay.items.some(item=>item.id===longId));

  assert.equal((await desk('/recordings')).status,401);
  const response=await worker.fetch(new Request(app.origin+'/api/v1/recordings',{headers:{Cookie:session.cookie}}),env);
  assert.equal(response.status,200);
  const listed=await response.json();
  const items=listed.data.days.flatMap(day=>day.items);
  for(const id of [diaryId,longId,noteId])assert.ok(items.some(item=>item.id===id));

  const bad=async(body,code='VALIDATION_ERROR')=>{
    const result=await desk('/recordings',{method:'POST',json:{id:randomUUID(),mode:'diary',source:'desktop',started_at:started,...body}});
    assert.equal(result.status,400,JSON.stringify(body));
    assert.equal(result.error.code,code);
  };
  await bad({source:'web',transcript:'网页不能报已归档',drive_path:'好多鱼录音/01-语音速记/x'});
  await bad({source:'app',organize_md:'手机也不能'});
  await bad({transcript:'只有文字没有 Drive 目录'});
  await bad({drive_path:'好多鱼录音/01-语音速记/x'});
  await bad({transcript:'目录不能往上跳',drive_path:'好多鱼录音/../别处'});
  await bad({transcript:'太长',drive_path:'好多鱼录音/01-语音速记/x',duration_ms:181*60_000},'TOO_LONG'); // 日记、长录音 12-16 起最长 3 小时

  const removed=await desk('/recordings/'+diaryId,{method:'DELETE',json:{version:1}});
  assert.equal(removed.status,200);assert.ok(removed.data.deleted_at);
  assert.ok(!(await sync('/recording-sync/diary/'+yesterday)).items.some(item=>item.id===diaryId));
  const restored=await desk('/recordings/'+diaryId+'/restore',{method:'POST'});
  assert.equal(restored.status,200);
  assert.ok((await sync('/recording-sync/diary/'+yesterday)).items.some(item=>item.id===diaryId));
});

test('日记只显示已存好，不根据归档或时间推断已经进了日记',()=>{
  const row={status:'done',mode:'diary',source:'desktop',business_day:'2026-12-08',drive_state:'done',created_at:Date.parse('2026-12-08T21:00:00+08:00')};
  assert.equal(recordingStatusLabel(row,0,Date.parse('2026-12-09T06:00:00+08:00')),'已存好，之后整理进 12月8日 日记');
  assert.equal(recordingStatusLabel(row,0,Date.parse('2026-12-09T06:20:00+08:00')),'已存好，之后整理进 12月8日 日记');
  const late={...row,created_at:Date.parse('2026-12-09T10:00:00+08:00')};
  assert.equal(recordingStatusLabel(late,0,Date.parse('2026-12-09T10:30:00+08:00')),'已存好，之后整理进 12月8日 日记');
  assert.equal(recordingStatusLabel(late,0,Date.parse('2026-12-09T11:05:00+08:00')),'已存好，之后整理进 12月8日 日记');
  assert.equal(recordingStatusLabel({...row,source:'web',drive_state:'pending'},0,Date.parse('2026-12-20T00:00:00+08:00')),'已存好，之后整理进 12月8日 日记');
  const organized=desktopOrganized('# 周末计划\n\n带孩子去公园。\n顺便买菜。\n\n- 周一交方案',null);
  assert.equal(organized.title,'周末计划');
  assert.equal(organized.one_line,'带孩子去公园。 顺便买菜。');
  assert.deepEqual(organized.points,['周一交方案']);
  assert.equal(desktopOrganized('',null),null);
});

async function lectureFixture(t) {
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const ai=fakeAi(),audio=audioDb(),kp=ed25519Keypair();
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audio,
    REVIEW_AI_FETCH:ai.fetch,OPENAI_API_KEY:'synthetic-transcription-key',DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({'synthetic-archive':kp.pubB64})};
  const call=async(path,method='GET',body,headers={})=>{
    const signed=path.startsWith('/recording-sync');
    const auth=signed?signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path:'/api/v1'+path,method,raw:body})
      :{Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin};
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,body,headers:{...auth,...headers}}),env);
    return {status:res.status,...await res.json()};
  };
  return {app,owner,env,ai,call};
}

test('Android lecture keeps one ID, verifies the final manifest and never falls through to paid keys',async t=>{
  const {app,owner,env,ai,call}=await lectureFixture(t);
  const flag=await call('/recordings/enabled','GET',undefined,{'X-Recording-Client':'android-v1'});
  assert.equal(flag.data.lecture.max_ms,10800000);
  assert.equal(flag.data.lecture.max_files,64);
  env.ANDROID_LONG_RECORDING='0';
  assert.deepEqual((await call('/recordings/enabled','GET',undefined,{'X-Recording-Client':'android-v1'})).data,{enabled:true,lecture:null});
  delete env.ANDROID_LONG_RECORDING;
  const id=randomUUID(),base='/recordings/'+id,started_at=Date.now();
  const create=(native_lecture,minutes,key=randomUUID())=>call('/recordings','POST',
    JSON.stringify({id:key,mode:'long',source:'app',native_lecture,started_at,duration_ms:minutes*60000}),{'content-type':'application/json'});
  for(const [native,minutes,status] of [[false,180,200],[false,181,400],[true,180,200],[true,181,400]])assert.equal((await create(native,minutes)).status,status);
  assert.equal((await create(true,0,id)).status,200);
  const summaryInputs=[],speechInputs=[];
  const raw=Buffer.alloc(68000,1),sha256=createHash('sha256').update(raw).digest('hex');
  const files=[];
  const headers={'content-type':'audio/mp4','X-Audio-Sha256':sha256,'X-Audio-Bytes':String(raw.length),'X-Segment-Duration-Ms':'300000'};
  for(let seq=1;seq<=36;seq++) {
    const url=base+'/segments/'+seq;
    headers['X-Segment-Start-Ms']=String((seq-1)*300000);
    for(const i of [0,1])assert.equal((await call(url+'/parts/'+i,'PUT',raw.subarray(i*65536,(i+1)*65536),headers)).status,200);
    const put=bytes=>call(url,'PUT',bytes,{...headers,'X-Audio-Staged':'1'});
    if(seq===1)assert.equal((await put(Buffer.alloc(raw.length,2))).status,409);
    const uploaded=await put(raw);
    assert.equal(uploaded.status,200,JSON.stringify(uploaded.error));
    if(seq===1) {
      assert.match(uploaded.data.segments[0].error,/免费/);
      assert.equal((await put(raw)).status,200);
      assert.equal((await call(base+'/retry','POST')).status,409);
      env.RECORDING_AI_HARD_FREE='1';
      env.RECORDING_FREE_AI={run:async(model,input)=>{
        if(model==='@cf/openai/whisper-large-v3-turbo') {
          speechInputs.push(input.audio.length);
          return {text:'课堂练习，先把经济学原理写下来。'.repeat(130)};
        }
        assert.equal(model,'@cf/zai-org/glm-4.7-flash');
        const source=input.messages.at(-1).content;
        assert.ok(Buffer.byteLength(source)<=116000);
        summaryInputs.push(source);
        const marks=['00:00','1:30:00','2:55:00'].filter(mark=>source.includes('['+mark+']'));
        const content=JSON.stringify({title:'课堂练习',one_line:'经济学原理',outline:marks.map(at=>({at,text:'课堂要点'}))});
        return {choices:[{message:{content},finish_reason:'stop'}]};
      }};
    }
    files.push({seq,sha256});
  }
  assert.equal((await call(base+'/segments/65','PUT',raw,headers)).status,400);
  assert.equal((await call(base+'/finish','POST',undefined,{'X-Recording-Files':'37'})).status,409);
  assert.equal((await call(base+'/finish','POST',undefined,{'X-Recording-Files':'36'})).data.status,'failed');
  const result=await call(base+'/retry/1','POST');
  assert.equal(result.data.status,'done');
  assert.equal(result.data.duration_ms,10800000);
  assert.equal(speechInputs.length,36);
  assert.ok(summaryInputs.length>=3);
  assert.equal(result.data.organized.one_line,'经济学原理');
  assert.deepEqual(result.data.organized.outline.map(x=>x.at),['00:00','1:30:00','2:55:00']);
  assert.equal(summaryInputs.slice(0,-1).join(''),result.data.transcript);
  assert.ok(result.data.transcript.length>60000);
  assert.equal(ai.calls.length,0);
  const receipt=segments=>call('/recording-sync/'+id+'/archived','POST',Buffer.from(JSON.stringify({segments,drive_path:'好多鱼录音/02-长录音/课堂练习'})));
  assert.equal((await receipt(files.slice(1))).status,409);
  assert.equal((await receipt([...files.slice(0,-1),{seq:36,sha256:'0'.repeat(64)}])).status,409);
  assert.ok(await audioStoreFor(env).bytesUsed()>0);
  assert.equal((await receipt(files)).status,200);
  assert.equal((await receipt(files)).status,200);
  assert.equal(await audioStoreFor(env).bytesUsed(),0);
  const backup=await exportBackup(app.db,{todoUserId:owner});
  assert.equal(backup.data.format,'haoduoyu-matrix-d1-v23');
  const target=await fixture(t,{bootstrap:false});
  await restoreIntoEmptyDatabase(target.db,backup,{allowEmptyRestore:true});
  assert.equal((await target.db.prepare('SELECT final_count FROM matrix_recording_lectures WHERE recording_id=?').bind(id).first()).final_count,36);
});

// Put the real retry and signed archive routes on a controllable clock. Only the model is stubbed.
async function retryLecture(t,words) {
  const {call,env,ai}=await lectureFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const id=randomUUID(),path='/recordings/'+id,files=[];
  const f={
    call,env,speech:[],prompts:[],
    transcribe:seq=>words[seq-1]===null?{error:{status:429}}:{text:words[seq-1]},
    summarize:()=>({response:{one_line:'最新整理'}}),
    finish:prefer=>call(path+'/finish','POST',undefined,{Prefer:prefer,'X-Recording-Files':String(words.length)}),
    retry:(seq='')=>call(path+'/retry'+(seq?'/'+seq:''),'POST'),
    detail:async()=>(await call(path)).data,
    list:()=>call('/recordings'),
    pending:async()=>(await call('/recording-sync/pending')).data.items,
    archive:()=>call('/recording-sync/'+id+'/archived','POST',Buffer.from(JSON.stringify({
      drive_path:'好多鱼录音/02-长录音/合成课程',segments:files,
    }))),
  };
  env.RECORDING_AI_HARD_FREE='1';
  env.RECORDING_FREE_AI={run(model,input){
    if(input.audio) {
      const seq=Buffer.from(input.audio,'base64')[0];
      f.speech.push(seq);
      return f.transcribe(seq);
    }
    const text=input.messages.at(-1).content;
    f.prompts.push(text);
    return f.summarize(text);
  }};
  t.after(()=>assert.deepEqual(ai.calls,[]));
  const body={id,source:'app',mode:'long',native_lecture:true,started_at:Date.now()};
  assert.equal((await call('/recordings','POST',JSON.stringify(body),{'Content-Type':'application/json'})).status,200);
  for(let seq=1;seq<=words.length;seq++) {
    const raw=Buffer.from([seq,2,3,4]),sha256=createHash('sha256').update(raw).digest('hex');
    const put=await call(path+'/segments/'+seq,'PUT',raw,{'Content-Type':'audio/mp4',
      'X-Segment-Start-Ms':String((seq-1)*10000),'X-Segment-Duration-Ms':'10000',
      'X-Audio-Bytes':String(raw.length),'X-Audio-Sha256':sha256});
    assert.equal(put.status,200,JSON.stringify(put.error));
    files.push({seq,sha256});
  }
  return f;
}

function delayedModel() {
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  return {
    run(){entered.resolve();return release.promise;},
    wait:task=>Promise.race([entered.promise,task.then(r=>assert.fail('模型没有收到请求 '+JSON.stringify(r.error)))]),
    resolve:release.resolve,
  };
}

test('原生长课补转末尾后中断，重试按最新全文整理归档，迟到的成功和失败均无效',async t=>{
  const f=await retryLecture(t,['开头谈供给','中间谈需求',null]);
  assert.equal((await f.finish('respond-async')).data.status,'failed');
  assert.doesNotMatch((await f.detail()).transcript,/最后作业/);
  f.transcribe=()=>({text:'最后作业'});
  const first=delayedModel(),second=delayedModel();
  f.summarize=first.run;
  const old=f.retry(3);
  await first.wait(old);
  const detail=await f.detail(),full=detail.segments.map(s=>s.transcript).join('\n');
  assert.match(full,/开头谈供给[\s\S]*中间谈需求[\s\S]*最后作业/);
  assert.equal(detail.transcript,full);
  assert.deepEqual(await f.pending(),[]);
  t.mock.timers.tick(600000);
  assert.equal((await f.finish('return=minimal')).data.status,'organizing');
  assert.equal(f.prompts.length,1);
  t.mock.timers.tick(1000);
  f.summarize=second.run;
  const takeover=f.finish('return=minimal');
  await second.wait(takeover);
  first.resolve({response:{one_line:'迟到的旧整理'}});
  assert.equal((await old).data.status,'organizing');
  assert.deepEqual(await f.pending(),[]);
  t.mock.timers.tick(601000);
  f.summarize=text=>({response:{one_line:text.includes('最后作业')?'包含最后作业':'漏了末尾'}});
  assert.equal((await f.finish('return=minimal')).data.status,'done');
  second.resolve({error:{status:429}});
  assert.equal((await takeover).data.status,'done');
  assert.deepEqual(f.speech,[1,2,3,3]);
  assert.deepEqual(f.prompts,[full,full,full]);
  assert.equal((await f.detail()).attempts,3);
  const pending=await f.pending();
  assert.equal(pending.length,1);
  assert.equal(pending[0].transcript,full);
  assert.equal(pending[0].bundle.transcript_md,full);
  assert.match(pending[0].bundle.organize_md,/包含最后作业/);
  assert.deepEqual(pending[0].bundle.segments.map(s=>s.seq),[1,2,3]);
  assert.equal((await f.archive()).status,200);
  assert.deepEqual(await f.pending(),[]);
});

test('原生长课补转卡住超过十分钟才可接手，迟到转写不能进入整理',async t=>{
  const f=await retryLecture(t,['开场',null]);
  assert.equal((await f.finish('respond-async')).data.status,'failed');
  const delayed=delayedModel();
  f.transcribe=delayed.run;
  const old=f.retry(2);
  await delayed.wait(old);
  t.mock.timers.tick(600000);
  assert.equal((await f.retry()).error.code,'AUDIO_INCOMPLETE');
  t.mock.timers.tick(1000);
  f.transcribe=()=>({text:'新结尾'});
  f.summarize=()=>({error:{status:429}});
  assert.equal((await f.retry()).data.status,'failed');
  assert.match(f.prompts[0],/新结尾/);
  f.summarize=()=>({response:{one_line:'恢复整理'}});
  delayed.resolve({text:'过期的旧结尾'});
  assert.equal((await old).data.status,'failed');
  assert.equal(f.prompts.length,1);
  assert.deepEqual(await f.pending(),[]);
  const done=(await f.retry()).data;
  assert.equal(done.status,'done');
  assert.match(done.transcript,/新结尾/);
  assert.deepEqual(f.prompts,[done.transcript,done.transcript]);
  assert.deepEqual(f.speech,[1,2,2,2]);
});

test('原生长课跳过已确认静音，自动转写最多三次，指定重试仍可用，截断稿不归档',async t=>{
  const f=await retryLecture(t,['开场','',null]);
  assert.equal((await f.finish('respond-async')).data.status,'failed');
  assert.equal((await f.retry()).data.status,'failed');
  for(let i=0;i<2;i++) {
    t.mock.timers.tick(601000);
    assert.equal((await f.list()).status,200);
  }
  assert.deepEqual(f.speech,[1,2,3,3,3]);
  f.transcribe=seq=>({text:seq===2?'课间提问':'最后作业'});
  f.summarize=()=>({error:{status:429}});
  assert.equal((await f.retry(3)).data.status,'failed');
  f.summarize=()=>({response:{one_line:'不完整'},finish_reason:'length'});
  assert.equal((await f.retry()).data.status,'failed');
  assert.deepEqual(f.speech,[1,2,3,3,3,3]);
  assert.deepEqual(await f.pending(),[]);
  f.summarize=()=>({response:{one_line:'完整'}});
  const done=(await f.retry(2)).data;
  assert.equal(done.status,'done');
  assert.match(done.transcript,/课间提问[\s\S]*最后作业/);
  assert.equal(f.prompts.at(-1),done.transcript);
  assert.deepEqual(f.speech,[1,2,3,3,3,3,2]);
});

test('长课手机离线且首份已试满三次，日记和网页长录音仍按原顺序自动补转',async t=>{
  const f=await retryLecture(t,[null,null]);
  assert.equal((await f.finish('respond-async')).data.error,FREE_WAIT);
  for(let i=0;i<2;i++) {t.mock.timers.tick(601000);await f.list();}
  assert.deepEqual(f.speech,[1,2,1,1]);
  // 普通录音的模拟接口对前两份短音频报错，随后恢复。
  const web=fakeAi(),paths=[];
  f.env.REVIEW_AI_FETCH=web.fetch;
  for(const mode of ['diary','long']) {
    t.mock.timers.tick(1000);
    const id=randomUUID(),path='/recordings/'+id;
    paths.push(path);
    await f.call('/recordings','POST',JSON.stringify({id,mode,source:'web',started_at:Date.now()}),{'Content-Type':'application/json'});
    await f.call(path+'/segments/1','PUT',Buffer.from([1,2,3]),{'Content-Type':'audio/webm','X-Segment-Duration-Ms':'8000'});
    assert.equal((await f.call(path+'/finish','POST')).data.status,'failed');
    // 模拟网页的一次补转中断，列表回收时仍应给出普通失败原因。
    if(mode==='long')await f.env.DB.prepare("UPDATE matrix_recording_segments SET status='transcribing',error=NULL WHERE recording_id=?").bind(id).run();
  }
  t.mock.timers.tick(601000);
  const status=async path=>(await f.call(path)).data.status;
  await f.list();
  assert.equal(await status(paths[0]),'done');
  const waiting=(await f.call(paths[1])).data;
  assert.equal(waiting.status,'failed');
  assert.equal(waiting.segments[0].error,'转写没有完成');
  f.env.RECORDING_AI_HARD_FREE='0';
  await f.list();
  assert.equal(await status(paths[1]),'done');
  assert.equal((await f.detail()).error,FREE_WAIT);
  assert.deepEqual(f.speech,[1,2,1,1]);
});

test('超时课堂转写由手机或列表回收后仍能免费补转，普通失败不冒充额度不足',async t=>{
  const f=await retryLecture(t,[null,null,null,null]);
  assert.equal((await f.finish('respond-async')).data.error,FREE_WAIT);
  for(const [seq,openList] of [[1,false],[3,true]]) {
    const delayed=delayedModel();
    f.transcribe=delayed.run;
    const old=f.retry(seq);
    await delayed.wait(old);
    t.mock.timers.tick(601000);
    // 第二次先只读打开列表，模拟手机重试前已由另一端回收超时转写。
    if(openList)assert.equal((await f.call('/recordings','GET',undefined,{'X-CSRF-Token':''})).status,200);
    const success=i=>({text:'课堂练习'+i});
    f.transcribe=success;
    const recovered=(await f.retry(seq+1)).data;
    delayed.resolve({text:'迟到的旧文字'});
    await old;
    assert.equal(recovered.segments[seq-1].error,FREE_WAIT);
    assert.equal(recovered.error,FREE_WAIT);
    assert.equal(recovered.confirmation,null);
    f.transcribe=()=>({error:{status:400}});
    assert.equal((await f.retry(seq)).data.error,LECTURE_TRANSCRIBE_RETRY);
    f.transcribe=success;
    await f.retry(seq);
  }
  assert.equal((await f.detail()).status,'done');
});

test('原生长课整课没有文字时仍可手动重转',async t=>{
  const f=await retryLecture(t,['']);
  assert.equal((await f.finish('respond-async')).data.status,'failed');
  f.transcribe=()=>({text:'重新听到的正文'});
  assert.equal((await f.retry()).data.status,'done');
  assert.deepEqual(f.speech,[1,1]);
});

test('暂停多次仍核对全课时长与顺序，保留旧客户端上限',async()=>{
  const {checkLectureFiles,fileLimit}=await import('../src/native-lecture.mjs');
  const row={lecture:'one'};
  assert.equal(fileLimit({source:'app',mode:'long'}),24);
  assert.equal(fileLimit(row),64);
  for(const n of [24,25,36,64,65]) {
    const files=Array.from({length:n},(_,i)=>({seq:i+1,status:'done',duration_ms:150000,start_ms:150000*i}));
    if(n===65)assert.throws(()=>checkLectureFiles(row,files,n));
    else checkLectureFiles(row,files,n);
    files[1].start_ms--;
    assert.throws(()=>checkLectureFiles(row,files,n));
  }
});

test('登录站长录音收尾后才进入私有队列，回执验签、版本及每段摘要，旧稿不可覆盖',async t=>{
  const {owner,env,ai,call}=await lectureFixture(t);
  Object.assign(env,{LOGIN_REQUIRED:'1',MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner});
  const queue='/recording-sync/long-queue';
  assert.equal((await call(queue,'GET',undefined,{signature:'bad'})).status,401);
  for(const native of [true,false]) {
    const id=randomUUID(),base='/recordings/'+id,path='/recording-sync/'+id+'/long-result';
    const create=await call('/recordings','POST',JSON.stringify({id,mode:'long',source:native?'app':'web',
      ...(native?{native_lecture:true,caption_draft:'第一段初稿'}:{}),started_at:Date.now(),duration_ms:0}),
      {'content-type':'application/json','X-Recording-Client':'android-v1'});
    if(native) {
      assert.equal((await call('/recordings/enabled','GET',undefined,{'X-Recording-Client':'android-v1'})).data.lecture.caption_draft,true);
      const early=(await call(base)).data;
      assert.equal(early.caption_draft,'第一段初稿');
      assert.equal(early.transcript,'');
    }
    assert.equal(create.status,200,JSON.stringify(create.error));
    const segments=[];
    for(let seq=1;seq<=2;seq++) {
      const raw=Buffer.alloc(5000,seq);
      const sha256=createHash('sha256').update(raw).digest('hex');
      const put=await call(base+'/segments/'+seq,'PUT',raw,{'content-type':'audio/mp4','X-Segment-Start-Ms':String((seq-1)*300000),'X-Segment-Duration-Ms':'300000','X-Audio-Sha256':sha256,'X-Audio-Bytes':String(raw.length)});
      assert.equal(put.status,200,JSON.stringify(put.error));
      segments.push({seq,sha256,text:seq===1?'[00:01] 清晨开课':'[05:00] 下面是练习'});
    }
    const before=await call(queue);
    assert.deepEqual(before.data?.items,[],JSON.stringify(before));
    const finish=()=>call(base+'/finish','POST',undefined,native?{'X-Recording-Files':'2'}:{});
    assert.equal((await finish()).data.status,'transcribing');
    if(native) {
      const headers={'X-Recording-Client':'android-v1','X-Recording-Files':'2',Prefer:'respond-async'};
      for(const ack of [await call(base+'/finish','POST',undefined,headers),await call(base,'GET',undefined,headers)]) {
        assert.equal(ack.data.status,'done');
        assert.equal(ack.data.transcription_status,'transcribing');
        assert.match(ack.data.status_label,/等待后台/);
      }
      assert.equal((await call(base)).data.status,'transcribing');
    }
    const jobs=(await call(queue)).data.items;
    assert.equal(jobs.length,1);
    assert.equal(jobs[0].id,id);
    assert.deepEqual(jobs[0].segments.map(x=>x.sha256),segments.map(x=>x.sha256));
    const version=jobs[0].version;
    const send=(list,v=version)=>call(path,'POST',Buffer.from(JSON.stringify({version:v,segments:list})),{'content-type':'application/json'});
    assert.equal((await send(segments,version+1)).status,409);
    assert.equal((await send(segments.slice(1))).status,409);
    assert.equal((await send([...segments].reverse())).status,409);
    assert.equal((await send([segments[0],{...segments[1],sha256:segments[0].sha256}])).status,409);
    assert.equal((await call(base)).data.transcript,'');
    const result=await send(segments);
    assert.equal(result.status,200,JSON.stringify(result));
    assert.equal((await send(segments)).status,409);
    const detail=(await call(base)).data;
    assert.equal(detail.transcript,segments.map(s=>s.text).join('\n'));
    assert.equal(detail.status,'done');
    assert.equal(detail.caption_draft,undefined);
    assert.equal(detail.audio_bytes,10000);
    assert.equal((await finish()).data.status,'done');
    assert.deepEqual((await call(queue)).data.items,[]);
    assert.ok((await call('/recording-sync/pending')).data.items.some(x=>x.id===id));
  }
  assert.deepEqual(ai.calls,[]);
});

test('旧版等待免费额度的原生录音只有指定编号可以补写，保留原声与标题，未完课不可接管',async t=>{
  const {env,ai,owner,call}=await lectureFixture(t);
  const id=randomUUID(),base='/recordings/'+id,path='/recording-sync/'+id+'/long-result';
  const raw=Buffer.alloc(1500,8),sha256=createHash('sha256').update(raw).digest('hex');
  const create=await call('/recordings','POST',JSON.stringify({id,mode:'long',source:'app',native_lecture:true,
    title:'最后一节',started_at:Date.now(),duration_ms:0}),{'content-type':'application/json'});
  const put=await call(base+'/segments/1','PUT',raw,{'content-type':'audio/mp4','X-Segment-Start-Ms':'0',
    'X-Segment-Duration-Ms':'21000','X-Audio-Sha256':sha256,'X-Audio-Bytes':String(raw.length)});
  assert.equal(put.data.segments[0].error,FREE_WAIT);
  const submit=()=>call(path,'POST',Buffer.from(JSON.stringify({version:create.data.version,
    segments:[{seq:1,sha256,text:'[00:01] 旧录音补转。'}]})),{'content-type':'application/json'});
  assert.equal((await submit()).status,404);
  Object.assign(env,{LOGIN_REQUIRED:'1',MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner});
  assert.equal((await submit()).status,409);
  delete env.LOGIN_REQUIRED;
  assert.equal((await call(base+'/finish','POST',undefined,{'X-Recording-Files':'1'})).data.error,FREE_WAIT);
  env.LOGIN_REQUIRED='1';
  assert.deepEqual((await call('/recording-sync/long-queue')).data.items,[]);
  assert.equal((await submit()).status,200);
  const detail=(await call(base)).data;
  assert.equal(detail.title,'最后一节');
  assert.equal(detail.transcript,'[00:01] 旧录音补转。');
  assert.equal(detail.audio_bytes,raw.length);
  assert.equal(detail.status_label,'已转成文字');
  assert.deepEqual(ai.calls,[]);
});
