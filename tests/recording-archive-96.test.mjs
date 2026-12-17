import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {audioStoreFor} from '../src/recording-audio.mjs';
import {ensureRecordingSchema} from '../src/recording-schema.mjs';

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
  return {db,prepare:bindable,batch:statements=>Promise.all(statements.map(statement=>statement.run()))};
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

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
// D1 对一次 batch 只计一次调用。两个库合起来计数，每个请求都必须留有余量。
function counted(db,log) {
  const wrap=(stmt,sql)=>({real:stmt,bind:(...args)=>wrap(stmt.bind(...args),sql),
    ...Object.fromEntries(['first','all','raw','run'].map(method=>[method,(...args)=>{
      log.push(sql);
      return stmt[method](...args);
    }]))});
  return {prepare:sql=>wrap(db.prepare(sql),sql),batch:items=>{
    log.push('batch');return db.batch(items.map(item=>item.real));
  }};
}

test('签名归档 96 段：清单、逐段下载、摘要、乱序、缺段、归属、超长回执、丢回包重试',async t=>{
  const app=await fixture(t),session=await app.login(),kp=ed25519Keypair();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const rawDb=audioDb(),log=[],env={DB:counted(app.db,log),SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',
    RECORDING_AUDIO:counted(rawDb,log),DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({'synthetic-archive':kp.pubB64})};
  const audio=audioStoreFor(env);
  let max=0;
  async function sync(route,body,status=200,extra={},range=null) {
    const path='/api/v1/recording-sync/'+route,method=body?'POST':'GET',raw=body?Buffer.from(JSON.stringify(body)):undefined;
    const headers=signRecording({privateKey:kp.privateKey,keyid:'synthetic-archive',origin:app.origin,path,method,raw});
    if(range)headers.Range=range;
    log.length=0;
    const response=await worker.fetch(new Request(app.origin+path,{method,headers,body:raw}),{...env,...extra});
    max=Math.max(max,log.length);
    assert.ok(log.length<40,route+' '+log.length);
    assert.equal(response.status,status,route+' '+(response.status!==status?await response.text():''));
    if(status===206) {
      assert.ok(log.some(sql=>sql.includes('WITH spans AS')));
      assert.ok(!log.some(sql=>sql.includes('group_concat(hex(bytes)')||sql.includes('CASE WHEN length(bytes)<=900000')));
      return response;
    }
    return route.endsWith('/audio')&&status===200?Buffer.from(await response.arrayBuffer()):response.json();
  }
  await ensureRecordingSchema(app.db);
  const id='ab'+randomUUID().slice(2),path=id+'/archived',day='2026-12-10',now=Date.parse(day+'T00:00:00Z');
  const large=Buffer.alloc(1304501);
  for(let i=0;i<large.length;i++)large[i]=i%251;
  const bytes=seq=>seq===3||seq===4?large:Buffer.alloc(400,seq);
  const segments=Array.from({length:96},(_,i)=>({seq:i+1,sha256:sha(bytes(i+1))}));
  const key=seq=>id+':'+seq+(seq===2?'':':'+segments[seq-1].sha256);
  await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,status,title,business_day,started_at,drive_state,
    audio_store,audio_type,audio_bytes,transcript,duration_ms) VALUES(?,?,'long','web','done','测试课',?,?,'pending','buffer','audio/webm',?,'测试原话',9600000)`)
    .bind(id,owner,day,now,large.length*2+94*400).run();
  await app.db.batch(segments.map(({seq})=>app.db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,bytes,audio_key,status,start_ms,duration_ms)
    VALUES(?,?,?,?,'done',?,100000)`).bind(id,seq,bytes(seq).length,key(seq),(seq-1)*100000)));
  // a465df56^ 的 put 每 900000 字节写一块。同一份原声，旧键 2 块，新键 20 块。
  for(const {seq} of segments) {
    if(seq!==3)await audio.put(key(seq),bytes(seq));
    else for(let part=0,start=0;start<large.length;part++,start+=900000)
      rawDb.db.prepare('INSERT INTO recording_audio VALUES(?,?,?)').run(key(seq),part,large.subarray(start,start+900000));
  }
  const inv=await audio.inventory(id);
  assert.deepEqual([inv.get(key(3)).n,inv.get(key(4)).n],[2,20]);
  const other=key(1).replace(id,id.toUpperCase());
  await audio.put(other,bytes(1));
  const item=(await sync('pending')).data.items.find(x=>x.id===id);
  assert.deepEqual(item.bundle.segments.map(s=>s.seq),segments.map(s=>s.seq));
  const receipt={drive_path:item.bundle.dir,segments};
  assert.ok(Buffer.byteLength(JSON.stringify(receipt))>8192);
  // 第 2 段没有历史 SHA。只读一窗不产生摘要，回执不能凭客户端给的值放行。
  const legacy=id+'/segments/2/audio';
  assert.equal((await sync(legacy,null,409,{},'bytes=0-9')).error.code,'AUDIO_HASH_MISSING');
  assert.equal(await audio.savedDigest(key(2)),null);
  await sync(path,receipt,409);
  assert.deepEqual(Buffer.from(await audio.get(key(2),400)),bytes(2));
  assert.deepEqual(await sync(legacy),bytes(2));
  assert.equal((await sync(legacy,null,206,{},'bytes=0-9')).headers.get('X-Recording-SHA256'),sha(bytes(2)));
  await audio.put(key(2),bytes(9));
  await sync(legacy,null,409);
  assert.equal(await audio.savedDigest(key(2)),sha(bytes(2)));
  await audio.put(key(2),bytes(2));
  for(const {seq} of segments) {
    const route=id+'/segments/'+seq+'/audio';
    if(![3,4].includes(seq)){assert.deepEqual(await sync(route),bytes(seq));continue;}
    const parts=[];
    for(let start=0;start<large.length;start+=131072) {
      const end=Math.min(start+131071,large.length-1);
      const response=await sync(route,null,206,{},'bytes='+start+'-'+end);
      assert.equal(response.headers.get('Content-Range'),'bytes '+start+'-'+end+'/'+large.length);
      assert.equal(response.headers.get('X-Recording-SHA256'),sha(large));
      parts.push(Buffer.from(await response.arrayBuffer()));
    }
    assert.deepEqual(Buffer.concat(parts),large);
    for(const [range,start,end] of [['bytes=899999-900001',899999,900001],['bytes=-5',large.length-5,large.length-1],['bytes=0-',0,131071]]) {
      const part=await sync(route,null,206,{},range);
      assert.deepEqual(Buffer.from(await part.arrayBuffer()),large.subarray(start,end+1));
    }
    await sync(route,null,416,{},'bytes=9999999-');
  }
  const change=rawDb.db.prepare('UPDATE recording_audio SET part=? WHERE audio_key=? AND part=?');
  change.run(2,key(3),1);
  await sync(path,receipt,409);
  await sync(id+'/segments/3/audio',null,409,{},'bytes=0-10');
  assert.equal((await audio.inventory(id)).get(key(3)).size,large.length);
  change.run(1,key(3),2);
  await sync(path,receipt,404,{DAILY_NOTES_OWNER_ID:randomUUID()});
  await sync(path,{...receipt,pad:'x'.repeat(12288)},413);
  await sync(path,{...receipt,segments:segments.slice(1)},409);
  await sync(path,{...receipt,segments:[segments[0],...segments.slice(0,-1)]},400);
  await sync(path,{...receipt,segments:[{seq:1,sha256:'0'.repeat(64)},...segments.slice(1)]},409);
  await audio.put(key(48),bytes(47));
  await sync(id+'/segments/48/audio',null,409);
  await audio.remove(key(48));
  await sync(path,receipt,409);
  assert.equal((await audio.inventory(id)).size,96);
  assert.equal((await app.db.prepare('SELECT drive_state FROM matrix_recordings WHERE id=?').bind(id).first()).drive_state,'pending');
  await audio.put(key(48),bytes(48));
  // 乱序只按 seq 对应。模拟写完回执后音频库暂时不可用，再交同一路径可补清。
  const broken={...env.RECORDING_AUDIO,prepare:sql=>{
    if(sql.startsWith('DELETE FROM recording_audio'))throw new Error('offline');
    return env.RECORDING_AUDIO.prepare(sql);
  }};
  const reversed={...receipt,segments:[...segments].reverse()};
  assert.equal((await sync(path,reversed,500,{RECORDING_AUDIO:broken})).error.code,'AUDIO_CLEANUP_FAILED');
  assert.equal((await audio.inventory(id)).size,97);
  await sync(path,{...receipt,drive_path:'另一条路径'},409);
  assert.equal((await audio.inventory(id)).size,97);
  assert.equal((await sync(path,receipt)).data.audio_store,'drive');
  assert.equal((await audio.inventory(id)).size,0);
  assert.deepEqual(Buffer.from(await audio.get(other)),bytes(1));
  assert.equal((await sync(path,receipt)).data.drive_state,'done');
  assert.equal((await sync('pending')).data.items.some(x=>x.id===id),false);
  t.diagnostic('96 段回执 '+Buffer.byteLength(JSON.stringify(receipt))+' 字节，单请求最多 '+max+' 次 D1');
});

import {subscriptionDigest} from '../src/recording-free-plan.mjs';
import {FREE_WAIT,PCM_SAMPLES,PCM_RESERVE,SUMMARY_RESERVE,LECTURE_TRANSCRIBE_RETRY,LECTURE_SUMMARY_RETRY} from '../src/native-lecture.mjs';

function wave(samples,value=0) {
  const b=Buffer.alloc(44+2*samples,value);
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);
  b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);
  return b;
}

async function signedFixture(t) {
  const app=await fixture(t),session=await app.login(),kp=ed25519Keypair();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  await ensureRecordingSchema(app.db);
  const f={app,kp,owner,calls:[],plan:'Workers Free',reads:0};
  const snapshot=()=>({
    success:true,result_info:{page:1,count:f.items?.length??0,total_count:f.items?.length??0},result:f.items??[]});
  f.approval=()=>({account:'f'.repeat(32),script:'fixture',keyid:'fixture',plan:'Workers Free',allow:true,
    subscriptions:subscriptionDigest(snapshot()),verifiedAt:Date.now()-1000,expiresAt:Date.now()+12*3600000});
  const version=randomUUID();
  const env=f.env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',
    RECORDING_AUDIO:audioDb(),DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({fixture:kp.pubB64}),
    RECORDING_TRANSCRIBE_KEY_ID:'fixture',RECORDING_AI_HARD_FREE:'1',RECORDING_SIGNED_TRANSCRIBE:'1',
    RECORDING_CF_ACCOUNT:'f'.repeat(32),RECORDING_CF_SCRIPT:'fixture',RECORDING_CF_READ_TOKEN:'synthetic',
    RECORDING_FREE_APPROVAL:JSON.stringify(f.approval()),CF_VERSION_METADATA:{id:version},RECORDING_FREE_AI:{async run(model,input){
      f.calls.push(model);
      if(f.hold){f.entered.resolve();await f.hold.promise;}
      if(f.throwModel)throw f.throwModel;
      if(model.includes('whisper')){
        const wav=Buffer.from(input.audio,'base64');
        assert.ok(wav.length<=44+PCM_SAMPLES*2);
        return {text:f.text||'供给和需求如何相互影响。'.repeat(6),transcription_info:{duration:0.1}};
      }
      return {response:{title:'合成课',sections:[{title:'要点',points:['互相影响。']}]}};
    }}};
  t.mock.method(globalThis,'fetch',async url=>{
    f.reads++;
    assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/'+env.RECORDING_CF_ACCOUNT+'/'));
    if(f.plan==='offline')throw Error('fixture');
    if(url.endsWith('/versions/'+version))return Response.json({success:true,result:{id:version,resources:{bindings:[
      {name:'CF_VERSION_METADATA',type:'version_metadata'},{name:'RECORDING_FREE_AI',type:'ai'},
      {name:'RECORDING_FREE_APPROVAL',type:'secret_text'},{name:'RECORDING_CF_READ_TOKEN',type:'secret_text'}]}}});
    assert.ok(url.endsWith('/subscriptions'));
    if(f.plan==='unknown')return Response.json({success:true,result:[]});
    if(f.plan==='Workers Paid')return Response.json({success:true,result_info:{page:1,count:1,total_count:1},result:[
      {id:'paid',price:5,state:'Paid',rate_plan:{id:'workers_paid',public_name:'Workers Paid',scope:'account'}}]});
    return Response.json(snapshot());
  });
  f.web=async(id,action,status=200)=>{
    const headers={Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin};
    const response=await worker.fetch(new Request(app.origin+'/api/v1/recordings/'+id+'/'+action,{method:'POST',headers}),env);
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data.error));
    return data.data;
  };
  f.audio=audioStoreFor(env);
  f.seed=async(raw=Buffer.alloc(153621,42),type='audio/webm')=>{
    const id=randomUUID(),key=id+':1:'+sha(raw);
    await f.audio.put(key,raw);
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,status,business_day,started_at,drive_state,
      audio_store,audio_type,audio_bytes,duration_ms,error,updated_at) VALUES(?,?,'long','web','failed','2026-12-10',?,'pending','buffer',?,?,31000,?,?)`)
      .bind(id,owner,Date.parse('2026-12-10T00:00:00Z'),type,raw.length,FREE_WAIT,Date.now()).run();
    await app.db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,bytes,audio_key,status,start_ms,duration_ms,error,attempts,updated_at)
      VALUES(?,1,?,?,'failed',0,31000,?,0,?)`).bind(id,raw.length,key,FREE_WAIT,Date.now()).run();
    return {id,key,raw};
  };
  f.post=async(suffix,raw=Buffer.from('{}'),status=200,patch={})=>{
    const path='/api/v1/recording-sync/transcribe/'+suffix,method='POST';
    const headers=signRecording({privateKey:kp.privateKey,keyid:'fixture',origin:app.origin,path,method,raw});
    const response=await worker.fetch(new Request(app.origin+path,{method,headers,body:raw}),{...env,...patch});
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data.error));
    return data.data;
  };
  f.claim=()=>f.post('claim');
  f.submit=(job,index,total,raw,status,patch)=>f.post([job.id,job.seq,job.job,job.lease,index,total].join('/'),raw,status,patch);
  f.detail=id=>app.db.prepare('SELECT * FROM matrix_recordings WHERE id=?').bind(id).first();
  f.used=async()=>JSON.parse((await app.db.prepare("SELECT detail_json FROM matrix_audit WHERE id LIKE 'recording-free-ai:%' ORDER BY id DESC").first())?.detail_json||'null');
  return f;
}

test('签名领取和 PCM 交片只认本账户免费版，核对样本与版本，重复及并发交片只转一次，整理保留全额预扣',async t=>{
  const f=await signedFixture(t),{id,key,raw}=await f.seed();
  for(const patch of [{RECORDING_FREE_APPROVAL:undefined},{RECORDING_SIGNED_TRANSCRIBE:undefined},{RECORDING_TRANSCRIBE_KEY_ID:'other'},
    {CF_VERSION_METADATA:null},{RECORDING_CF_READ_TOKEN:undefined},{RECORDING_FREE_AI:undefined}])
    assert.equal((await f.post('claim',undefined,200,patch)).action,'wait');
  assert.equal(f.reads,0);
  for(f.plan of ['Workers Paid','offline','unknown'])assert.equal((await f.claim()).action,'wait');
  f.plan='Workers Free';
  const job=await f.claim(),total=PCM_SAMPLES+2,first=wave(PCM_SAMPLES),last=wave(2);
  assert.equal(job.sha256,sha(raw));
  assert.equal((await f.claim()).action,'idle');
  await f.submit(job,1,total,last,409);
  await f.submit({...job,job:'a'.repeat(64)},0,total,first,409);
  await f.submit(job,0,total,wave(1),400);
  const invalid=Buffer.from(first);invalid.writeUInt32LE(44100,24);
  await f.submit(job,0,total,invalid,400);
  assert.equal(await f.used(),null);
  f.plan='Workers Paid';
  assert.equal((await f.submit(job,0,total,first)).action,'wait');
  assert.equal(f.calls.length,0);
  f.plan='Workers Free';
  const retry=await f.claim();
  assert.equal(retry.next,0);
  await f.submit(job,0,total,first,409);
  f.hold=Promise.withResolvers();f.entered=Promise.withResolvers();
  const pending=f.submit(retry,0,total,first);
  await Promise.race([f.entered.promise,pending.then(()=>assert.fail('model skipped'))]);
  await f.submit(retry,0,total,first,409);
  f.hold.resolve();f.hold=null;
  const ack=await pending;
  assert.equal(ack.next,1);
  assert.deepEqual(await f.submit(retry,0,total,first),ack);
  await f.submit(retry,0,total,wave(PCM_SAMPLES,1),409);
  assert.equal(f.calls.length,1);
  await f.submit(retry,1,total,last);
  assert.equal((await f.submit(retry,1,total,last)).next,2);
  assert.equal((await f.claim()).action,'progress');
  assert.equal((await f.claim()).action,'progress');
  const row=await f.detail(id);
  assert.equal(row.status,'done');
  assert.match(row.transcript,/\[00:15\]/);
  assert.equal(f.calls.length,3);
  assert.deepEqual(await f.used(),{calls:3,used:2*PCM_RESERVE+SUMMARY_RESERVE,stop:0});
  assert.deepEqual(Buffer.from(await f.audio.get(key,raw.length)),raw);
});

test('领取时看余额，交片后限三次，失败不丢原声或先前片',async t=>{
  const f=await signedFixture(t),{id,key,raw}=await f.seed();
  const first=await f.claim();
  await f.submit(first,0,PCM_SAMPLES+2,wave(PCM_SAMPLES));
  const set=used=>f.app.db.prepare("UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.used',?) WHERE id LIKE 'recording-free-ai:%'").bind(used).run();
  await set(8999);
  assert.equal((await f.submit(first,1,PCM_SAMPLES+2,wave(2))).action,'wait');
  assert.equal((await f.claim()).action,'wait');
  assert.equal(f.calls.length,1);
  await set(PCM_RESERVE);
  f.throwModel=Error('model failure');
  for(let i=0;i<3;i++) {
    const job=await f.claim();
    assert.equal(job.next,1);
    await f.submit(job,1,PCM_SAMPLES+2,wave(2),503);
  }
  assert.equal((await f.claim()).action,'idle');
  assert.equal((await f.detail(id)).error,LECTURE_TRANSCRIBE_RETRY);
  assert.equal((await f.used()).used,4*PCM_RESERVE);
  assert.deepEqual(Buffer.from(await f.audio.get(key,raw.length)),raw);
});

test('签名领取后解码中断，过期租约不能交片，三次后保留原声等待手动重试',async t=>{
  const f=await signedFixture(t),{id,key,raw}=await f.seed();
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  for(let i=0;i<3;i++) {
    const job=await f.claim();
    assert.equal(job.next,0);
    t.mock.timers.tick(181000);
    await f.submit(job,0,2,wave(2),409);
  }
  assert.equal((await f.claim()).action,'progress');
  assert.equal((await f.claim()).action,'idle');
  assert.equal((await f.detail(id)).error,LECTURE_TRANSCRIBE_RETRY);
  assert.equal(f.calls.length,0);
  assert.deepEqual(Buffer.from(await f.audio.get(key,raw.length)),raw);
});

test('谢谢观看由本人确认，跨 UTC 日和整理重试仍认同一原文，原文变化须重新确认',async t=>{
  const f=await signedFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-17T23:59:00Z')});
  f.env.RECORDING_FREE_APPROVAL=JSON.stringify(f.approval());
  f.text='谢谢观看。';
  const seed=async()=>{
    const {id}=await f.seed();
    await f.submit(await f.claim(),0,2,wave(2));
    assert.equal((await f.claim()).action,'progress');
    const held=await f.detail(id);
    assert.equal(held.error,'可能没录到说话');
    assert.equal((await f.claim()).action,'idle');
    const accepted=await f.web(id,'confirm');
    assert.equal(accepted.status,'organizing');
    assert.equal(accepted.organized.confirmed_sha256,sha(held.transcript));
    return {id,fp:accepted.organized.confirmed_sha256};
  };
  const {id,fp}=await seed();
  t.mock.timers.tick(61000);
  f.throwModel=Error('summary error');
  for(let i=0;i<3;i++) {
    assert.equal((await f.claim()).action,'progress');
    assert.equal(JSON.parse((await f.detail(id)).organized).confirmed_sha256,fp);
  }
  assert.equal((await f.detail(id)).error,LECTURE_SUMMARY_RETRY);
  assert.equal((await f.claim()).action,'idle');
  f.throwModel=null;
  await f.web(id,'retry');
  await f.claim();
  await f.claim();
  const done=await f.detail(id);
  assert.equal(done.status,'done');
  assert.equal(JSON.parse(done.organized).confirmed_sha256,fp);
  assert.equal(f.calls.filter(m=>m.includes('whisper')).length,1);
  assert.equal((await f.used()).used,4*SUMMARY_RESERVE);
  const next=await seed(),changed='[00:00] 谢谢大家观看。';
  const calls=f.calls.length;
  await f.app.db.prepare('UPDATE matrix_recording_segments SET transcript=? WHERE recording_id=?').bind(changed,next.id).run();
  await f.claim();
  assert.equal(f.calls.length,calls);
  assert.equal((await f.detail(next.id)).error,'可能没录到说话');
  assert.equal((await f.web(next.id,'confirm')).organized.confirmed_sha256,sha(changed));
  await f.claim();
  assert.equal((await f.detail(next.id)).status,'done');
});

test('限时授权要求明确账户、方案和签名身份，订阅变化、关停或到期不再交片，无 SHA 老段不占尝试',async t=>{
  const f=await signedFixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const {id,key,raw}=await f.seed(),legacy=id+':1';
  await f.audio.put(legacy,raw);
  await f.app.db.prepare('UPDATE matrix_recording_segments SET audio_key=? WHERE recording_id=?').bind(legacy,id).run();
  const other=await f.seed();
  const item={id:'other-product',price:3,state:'Paid',rate_plan:{id:'zone',scope:'zone',public_name:'Business Plan'}};
  f.items=[item,{...item,id:'second-product'}];
  assert.equal((await f.claim()).action,'wait','已核对的空清单发生变化');
  const verified=f.approval();
  for(const patch of [{verifiedAt:Date.now()+1},{expiresAt:Date.now()},{expiresAt:Date.now()+86400000},
    {account:'0'.repeat(32)},{script:'different'},{keyid:'different'},{plan:'Workers Paid'},{allow:false},{subscriptions:''}]) {
    f.env.RECORDING_FREE_APPROVAL=JSON.stringify({...verified,...patch});
    assert.equal((await f.claim()).action,'wait');
  }
  f.env.RECORDING_FREE_APPROVAL=JSON.stringify(verified);
  f.items.reverse();
  await f.app.db.prepare('UPDATE matrix_recordings SET updated_at=1 WHERE id=?').bind(id).run();
  assert.equal((await f.claim()).action,'progress');
  assert.equal((await f.detail(id)).error,LECTURE_TRANSCRIBE_RETRY);
  assert.equal((await f.app.db.prepare('SELECT attempts FROM matrix_recording_segments WHERE recording_id=?').bind(id).first()).attempts,0);
  assert.deepEqual(Buffer.from(await f.audio.get(legacy,raw.length)),raw);
  assert.notEqual(key,legacy);
  const job=await f.claim();
  assert.equal(job.id,other.id);
  for(const patch of [{RECORDING_AI_HARD_FREE:'0'},{RECORDING_SIGNED_TRANSCRIBE:'0'}])
    assert.equal((await f.submit(job,0,2,wave(2),200,patch)).action,'wait');
  t.mock.timers.setTime(verified.expiresAt);
  assert.equal((await f.submit(job,0,2,wave(2))).action,'wait');
  assert.equal((await f.claim()).action,'wait');
  assert.equal(await f.used(),null);
  assert.deepEqual(f.calls,[]);
});
