import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {beijingDay} from '../src/lib/time.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';

function signature(privateKey,url) {
  const now=Math.floor(Date.now()/1000),nonce=randomBytes(16).toString('base64url');
  const params=`("@method" "@target-uri");created=${now};expires=${now+60};nonce="${nonce}";keyid="test";alg="ed25519";tag="recording-sync-v1"`;
  const lines=['"@method": GET','"@target-uri": '+url,'"@signature-params": '+params];
  const value=sign(null,Buffer.from(lines.join('\n')),privateKey).toString('base64');
  return {'Signature-Input':'recording='+params,Signature:'recording=:'+value+':'};
}

test('日记打字、修订转写、签名归档和 v22 备份恢复',async t=>{
  const {db,origin}=await fixture(t);
  const {id:owner}=await db.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const env={DB:db,SITE_ORIGIN:origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',PUBLIC_BUSINESS_MODE:'1',
    DIARY_PAGE:'1',DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({test:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')})};
  const base=origin+'/api/v1/',day=beijingDay(Date.now()),path='diary-inputs/'+day;
  const sync='recording-sync/diary/'+day;
  const write={Origin:origin,'X-Public-Business':'1','Content-Type':'application/json'};
  const call=async (path,input,settings=env,headers=input?write:{})=>{
    const response=await worker.fetch(new Request(base+path,{method:input?'PUT':'GET',headers,body:JSON.stringify(input)}),settings);
    return {status:response.status,...await response.json()};
  };
  assert.equal((await call(path,undefined,{...env,DIARY_PAGE:'0'})).status,404);
  assert.deepEqual((await call(path)).data,{date:day,text:'',version:0});
  const input={version:0,text:'  合成日记\r\n保留第二行。\n',save_id:randomUUID()};
  assert.equal((await call(path,input,env,{})).status,403);
  assert.equal((await call(path,input,env,{...write,Origin:'https://foreign.invalid'})).status,403);
  assert.equal((await call(path,{...input,text:'模拟密码：请勿保存'})).status,400);
  const first=await call(path,input);
  assert.deepEqual(first.data,{date:day,text:input.text,version:1});
  assert.deepEqual((await call(path,input)).data,first.data);
  assert.equal((await call(path,{...input,text:'使用同一保存标识'})).status,409);
  const edit={text:'新稿的第一行。\n第二行。',version:1,save_id:randomUUID()};
  assert.deepEqual((await call(path,edit)).data,{date:day,text:edit.text,version:2});
  assert.equal((await call(path,input)).status,409);
  assert.equal((await call(path,{...input,save_id:randomUUID()})).status,409);
  assert.equal((await call(path)).data.text,edit.text);

  const id=randomUUID(),speech='recordings/'+id+'/transcript',now=Date.now();
  await db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,status,business_day,started_at,transcript,version,created_at,updated_at,drive_state,audio_store,day_basis)
    VALUES(?,?,'diary','web','done',?,?,'语音初稿',2,?,?,'pending','buffer','recording')`).bind(id,owner,day,now,now,now).run();
  const voice={save_id:randomUUID(),version:2,transcript:'校对过的仿真转写。'};
  assert.equal((await call(speech,voice,env,{})).status,403);
  const saved=await call(speech,voice);
  assert.equal(saved.data.version,3);
  assert.deepEqual(saved.data.segments,[]);
  assert.equal(saved.data.transcript,voice.transcript);
  assert.deepEqual((await call(speech,voice)).data,saved.data);
  assert.equal((await call(speech,{...voice,save_id:randomUUID()})).status,409);
  assert.equal((await call(sync)).status,401);
  const signed=async route=>(await call(route,undefined,env,signature(privateKey,base+route))).data;
  const daily=await signed(sync);
  assert.equal(daily.input.text,edit.text);
  assert.equal(daily.input.date,day);
  assert.equal(daily.input.version,2);
  assert.ok(Date.parse(daily.input.updated_at));
  assert.equal(daily.items[0].transcript,voice.transcript);
  assert.equal(daily.items[0].bundle.transcript_md,voice.transcript);
  assert.equal((await signed('recording-sync/pending')).input,undefined);
  await db.prepare("UPDATE matrix_recordings SET drive_state='done',audio_store='drive' WHERE id=?").bind(id).run();
  assert.equal((await call(speech,{...voice,version:3,save_id:randomUUID()})).status,409);
  assert.equal((await signed(sync)).items[0].transcript,voice.transcript);

  const backup=await exportBackup(db,{todoUserId:owner});
  assert.equal(backup.data.format,'haoduoyu-matrix-d1-v22');
  const other=await exportBackup(db,{todoUserId:randomUUID()});
  assert.equal(other.data.tables.idempotency.some(r=>r.actor==='diary-input:'+owner),false);
  const target=await fixture(t,{bootstrap:false});
  await restoreIntoEmptyDatabase(target.db,backup,{allowEmptyRestore:true});
  assert.equal((await call(path,undefined,{...env,DB:target.db})).data.text,edit.text);
});
