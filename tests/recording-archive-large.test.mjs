// 导入的录音一条能有一两百 MB：归档那边报完成时，网站不能把原声全读进内存（会超过 Worker 的上限，回执永远成不了）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {privateDiary} from './private-diary.mjs';
import {audioStoreFor} from '../src/recording-audio.mjs';
import {ensureRecordingSchema} from '../src/recording-schema.mjs';

const sha=value=>createHash('sha256').update(value);
// 存原声的那个库，记下跑过的每一句 SQL。
function audioDb() {
  const db=new DatabaseSync(':memory:'),seen=[];
  const bound=(sql,args)=>({bind:(...more)=>bound(sql,more.map(value=>value instanceof Uint8Array?Buffer.from(value):value)),
    async run() {return {meta:{changes:Number(db.prepare(sql).run(...args).changes??0)}};},
    async first() {return db.prepare(sql).get(...args)??null;},
    async all() {return {results:db.prepare(sql).all(...args)};}});
  return {seen,prepare:sql=>{seen.push(sql);return bound(sql,[]);},batch:list=>Promise.all(list.map(one=>one.run()))};
}
test('三段 34.5 MB 的导入录音：不读原声就核对归档，核对不上、缺一块都不算，原声留着',{timeout:120000},async t=>{
  const {db,origin}=await fixture(t),{id:owner}=await db.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const {publicKey,privateKey}=generateKeyPairSync('ed25519'),store=audioDb(),diary=await privateDiary(db,owner);
  const env={...diary.bindings,DB:db,SITE_ORIGIN:origin,RECORDING_LIBRARY:'1',RECORDING_AUDIO:store,
    DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({test:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')})};
  await ensureRecordingSchema(db);
  const audio=audioStoreFor(env),size=11.5*1024*1024,now=Date.now(),keys=new Map();
  const seed=async statuses=>{
    const id=randomUUID();
    await db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,audio_store,
      audio_type,audio_bytes,drive_state,version,created_at,updated_at) VALUES(?,?,'long','web','合成的长录音',?,?,'2026-12-20','recording','done','合成文字','buffer',
      'audio/mpeg',?,'pending',1,?,?)`).bind(id,owner,now-1800000,1800000,size*statuses.length,now,now).run();
    const hashes=[];
    for(const [i,status] of statuses.entries()) {
      const bytes=randomBytes(size),hash=sha(bytes).digest('hex'),key=id+':'+(i+1)+':'+hash;
      await audio.put(key,bytes);hashes.push({seq:i+1,sha256:hash});
      await db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,attempts,updated_at)
        VALUES(?,?,?,600000,?,?,?,1,?)`).bind(id,i+1,i*600000,key,size,status,now).run();
    }
    keys.set(id,hashes);return id;
  };
  const archived=async(id,segments)=>{
    const path='/api/v1/recording-sync/'+id+'/archived',raw=Buffer.from(JSON.stringify({drive_path:'好多鱼录音/02-长录音/合成',segments}));
    const at=Math.floor(Date.now()/1000),digest='sha-256=:'+sha(raw).digest('base64')+':';
    const params=`("@method" "@target-uri" "content-digest");created=${at};expires=${at+60};nonce="${randomBytes(16).toString('base64url')}";`+
      'keyid="test";alg="ed25519";tag="recording-sync-v1"';
    const lines=['"@method": POST','"@target-uri": '+origin+path,'"content-digest": '+digest,'"@signature-params": '+params].join('\n');
    store.seen.length=0;
    const response=await worker.fetch(new Request(origin+path,{method:'POST',body:raw,headers:{'Content-Type':'application/json','Content-Digest':digest,
      'Signature-Input':'recording='+params,Signature:'recording=:'+sign(null,Buffer.from(lines),privateKey).toString('base64')+':'}}),env);
    assert.deepEqual(store.seen.filter(sql=>/\bhex\(/.test(sql)),[],'没有把原声读出来');
    return {status:response.status,...await response.json()};
  };
  // 有一段没转成、主人点了「确实就这些」的，原声照样完整，也要能归档。
  const id=await seed(['done','failed','done']),hashes=keys.get(id);
  const wrong=await archived(id,hashes.map(one=>one.seq===2?{...one,sha256:'0'.repeat(64)}:one));
  assert.deepEqual([wrong.status,wrong.error.code],[409,'AUDIO_HASH_MISMATCH']);
  assert.deepEqual((await archived(id,hashes.slice(0,2))).error.code,'AUDIO_HASH_MISMATCH','少报一段');
  assert.equal(await audio.bytesUsed(),size*3,'没核对上，原声一点不动');
  const good=await archived(id,hashes);
  assert.deepEqual([good.status,good.data?.drive_state,good.data?.audio_store],[200,'done','drive']);
  assert.equal(await audio.bytesUsed(),0,'归档好了才清掉');
  const torn=await seed(['done','done','done']);
  await store.prepare('DELETE FROM recording_audio WHERE audio_key LIKE ? AND part=3').bind(torn+':2:%').run();
  assert.deepEqual((await archived(torn,keys.get(torn))).error.code,'AUDIO_MISSING','缺一块就不算');
});
