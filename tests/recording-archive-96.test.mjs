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
