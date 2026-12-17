import {privateDiary} from './private-diary.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,stat,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {beijingDay} from '../src/lib/time.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';
import {diaryVersions} from '../scripts/diary-input-recover.mjs';
import {inputRisks} from '../shared/drive-archive.mjs';

test('长段重复文字的检查有界，仍能识别窗口内的数字和前后分开的凭据',()=>{
  const sample='pwd.'.repeat(16383);
  const start=performance.now();
  assert.deepEqual(inputRisks(sample),[]);
  assert.deepEqual(inputRisks('1\n'+sample),[]);
  assert.ok(performance.now()-start<2000,'64 KiB 的重复文字检查过慢');
  assert.deepEqual(inputRisks(sample+'\n密码：A001'),['密码']);
  assert.deepEqual(inputRisks('口令'+' '.repeat(24)+'z'.repeat(40)+'7'),['密码']);
});

function signature(privateKey,url) {
  const now=Math.floor(Date.now()/1000),nonce=randomBytes(16).toString('base64url');
  const params=`("@method" "@target-uri");created=${now};expires=${now+60};nonce="${nonce}";keyid="test";alg="ed25519";tag="recording-sync-v1"`;
  const lines=['"@method": GET','"@target-uri": '+url,'"@signature-params": '+params];
  const value=sign(null,Buffer.from(lines.join('\n')),privateKey).toString('base64');
  return {'Signature-Input':'recording='+params,Signature:'recording=:'+value+':'};
}

async function diaryFixture(t) {
  const {db,origin}=await fixture(t);
  const {id:owner}=await db.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const diary=await privateDiary(db,owner);
  const env={...diary.bindings,DB:db,SITE_ORIGIN:origin,RECORDING_LIBRARY:'1',
    DIARY_PAGE:'1',DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({test:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')})};
  const base=origin+'/api/v1/',day=beijingDay(Date.now()),path='diary-inputs/'+day;
  const sync='recording-sync/diary/'+day;
  const write={Origin:origin,'X-Public-Business':'1','Content-Type':'application/json'};
  const call=async (path,input,settings=env,headers=input?write:{})=>{
    const response=await worker.fetch(diary.request(base+path,{method:input?'PUT':'GET',headers,body:JSON.stringify(input)}),settings);
    return {status:response.status,...await response.json()};
  };
  const signed=async route=>{
    const result=await call(route,undefined,env,signature(privateKey,base+route));
    assert.equal(result.status,200);
    return result.data;
  };
  return {db,owner,env,day,path,sync,write,call,signed};
}

test('没有录音时当日日记仍归档打字稿，清空后不再返回旧稿',async t=>{
  const {day,path,sync,call,signed}=await diaryFixture(t);
  assert.deepEqual(await signed(sync),{items:[]});
  const text='  只有打字稿。\r\n第二行。\n';
  assert.equal((await call(path,{version:0,text,save_id:randomUUID()})).status,200);
  const daily=await signed(sync);
  assert.deepEqual(daily.items,[]);
  assert.equal(daily.input?.text,text);
  assert.equal(daily.input.date,day);
  assert.equal(daily.input.version,1);
  assert.ok(Date.parse(daily.input.updated_at));
  assert.deepEqual(await signed('recording-sync/pending'),{items:[]});
  assert.equal((await call(path,{version:1,text:'',save_id:randomUUID()})).status,200);
  assert.deepEqual(await signed(sync),{items:[]});
});

test('日记打字、修订转写、签名归档和 v22 备份恢复',async t=>{
  const {db,owner,env,day,path,sync,write,call,signed}=await diaryFixture(t);
  assert.equal((await call(path,undefined,{...env,DIARY_PAGE:'0'})).status,404);
  assert.deepEqual((await call(path)).data,{date:day,text:'',version:0});
  const input={version:0,text:'  合成日记\r\n保留第二行。\n',save_id:randomUUID()};
  assert.equal((await call(path,input,env,{})).status,403);
  assert.equal((await call(path,input,env,{...write,Origin:'https://foreign.invalid'})).status,403);
  for(const [text,type] of [['模拟密码：a123b','密码'],['11010519491231002X','证件号码'],
    ['4111 1111 1111 1111','银行卡号'],['sk-'+'x'.repeat(12),'接口密钥']]) {
    const result=await call(path,{...input,text});
    assert.equal(result.status,400);
    assert.equal(result.error.code,'PRIVATE_TEXT');
    assert.ok(result.error.message.includes(type));
    assert.ok(!result.error.message.includes(text));
  }
  const first=await call(path,input);
  assert.deepEqual(first.data,{date:day,text:input.text,version:1});
  assert.deepEqual((await call(path,input)).data,first.data);
  assert.equal((await call(path,{...input,text:'使用同一保存标识'})).status,409);
  const edit={text:'把银行卡收好，明天去领身份证。\n想起来要换密码。',version:1,save_id:randomUUID()};
  assert.deepEqual((await call(path,edit)).data,{date:day,text:edit.text,version:2});
  assert.equal((await call(path,input)).status,409);
  assert.equal((await call(path,{...input,save_id:randomUUID()})).status,409);
  assert.equal((await call(path)).data.text,edit.text);

  const id=randomUUID(),speech='recordings/'+id+'/transcript',now=Date.now();
  await db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,status,business_day,started_at,transcript,version,created_at,updated_at,drive_state,audio_store,day_basis)
    VALUES(?,?,'diary','web','done',?,?,'语音初稿',2,?,?,'pending','buffer','recording')`).bind(id,owner,day,now,now,now).run();
  const voice={save_id:randomUUID(),version:2,transcript:'校对过的仿真转写，刚刚想起了密码。'};
  assert.equal((await call(speech,voice,env,{})).status,403);
  assert.equal((await call(speech,{...voice,transcript:''})).status,400);
  assert.equal((await call(speech,{...voice,transcript:'pwd = demo987'})).status,400);
  const saved=await call(speech,voice);
  assert.equal(saved.data.version,3);
  assert.deepEqual(saved.data.segments,[]);
  assert.equal(saved.data.transcript,voice.transcript);
  assert.deepEqual((await call(speech,voice)).data,saved.data);
  assert.equal((await call(speech,{...voice,save_id:randomUUID()})).status,409);
  assert.equal((await call(sync)).status,401);
  const daily=await signed(sync);
  assert.deepEqual(daily.items.map(item=>item.id),[id]);
  assert.equal(daily.input.text,edit.text);
  assert.equal(daily.input.date,day);
  assert.equal(daily.input.version,2);
  assert.ok(Date.parse(daily.input.updated_at));
  assert.equal(daily.input.previous,undefined);
  assert.equal(daily.items[0].transcript,voice.transcript);
  assert.equal(daily.items[0].bundle.transcript_md,voice.transcript);
  assert.equal((await signed('recording-sync/pending')).input,undefined);
  await db.prepare("UPDATE matrix_recordings SET drive_state='done',audio_store='drive' WHERE id=?").bind(id).run();
  assert.equal((await call(speech,{...voice,version:3,save_id:randomUUID()})).status,409);
  assert.equal((await signed(sync)).items[0].transcript,voice.transcript);

  const backup=await exportBackup(db,{todoUserId:owner});
  assert.equal(backup.data.format,'haoduoyu-matrix-d1-v22');
  assert.deepEqual(diaryVersions(backup,day).map(r=>r.text),[input.text,edit.text]);
  const other=await exportBackup(db,{todoUserId:randomUUID()});
  assert.equal(other.data.tables.idempotency.some(r=>r.actor==='diary-input:'+owner),false);
  const target=await fixture(t,{bootstrap:false});
  await restoreIntoEmptyDatabase(target.db,backup,{allowEmptyRestore:true});
  assert.equal((await call(path,undefined,{...env,DB:target.db})).status,401,'备份不恢复会话');
  const restored=await privateDiary(target.db,owner);
  const response=await worker.fetch(restored.request(env.SITE_ORIGIN+'/api/v1/'+path),{...env,DB:target.db});
  assert.equal((await response.json()).data.text,edit.text);
  assert.deepEqual(diaryVersions(await exportBackup(target.db),day).map(r=>r.text),[input.text,edit.text]);

  const clear={text:'',version:2,save_id:randomUUID()};
  assert.deepEqual((await call(path,clear)).data,{date:day,text:'',version:3});
  assert.deepEqual((await call(path,clear)).data,(await call(path)).data);
  assert.equal((await call(path,edit)).status,409);
  const cleared=await signed(sync);
  assert.equal(Object.hasOwn(cleared,'input'),false);
  assert.equal(cleared.items[0].transcript,voice.transcript);
  assert.equal((await call(path,{...clear,version:3,save_id:randomUUID(),text:' \r\n'})).status,200);
  assert.equal(Object.hasOwn(await signed(sync),'input'),false);
  const latest=await exportBackup(db,{todoUserId:owner});
  assert.deepEqual(diaryVersions({data:latest},day).map(r=>r.text),[input.text,edit.text,'',' \r\n']);
  assert.throws(()=>diaryVersions({...latest,sha256:'broken'},day),/校验/);
  const home=await mkdtemp(join(tmpdir(),'recover-diary-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const file=join(home,'backup.json');
  await writeFile(file,JSON.stringify({data:latest}),{mode:0o600});
  const cli=fileURLToPath(new URL('../scripts/diary-input-recover.mjs',import.meta.url));
  const recover=(...args)=>promisify(execFile)(process.execPath,[cli,file,day,...args],{env:{...process.env,HOME:home}});
  assert.ok(!(await recover()).stdout.includes('合成日记'));
  const {stdout}=await recover('1');
  const pathRecovered=stdout.trim().split(' ').at(-1);
  assert.ok(pathRecovered.startsWith(home+'/'));
  assert.equal((await stat(pathRecovered)).mode&0o777,0o600);
  assert.equal(await readFile(pathRecovered,'utf8'),input.text);
  const restore={text:input.text,version:4,save_id:randomUUID()};
  assert.equal((await call(path,restore)).data.text,input.text);
  assert.equal((await signed(sync)).input.text,input.text);
});

test('打字稿达到 200 版后可清空一次，旧稿仍在，重试不挤占名额',async t=>{
  const {db,origin,login}=await fixture(t);
  const {id:owner}=await db.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const diary=await privateDiary(db,owner);
  const env={...diary.bindings,DB:db,SITE_ORIGIN:origin,RECORDING_LIBRARY:'1',DIARY_PAGE:'1'};
  const day=beijingDay(Date.now()),url=origin+'/api/v1/diary-inputs/'+day;
  const headers={Origin:origin,'X-Public-Business':'1','Content-Type':'application/json'};
  const save=body=>worker.fetch(diary.request(url,{method:'PUT',headers,body:JSON.stringify(body)}),env);
  const limit={text:'字'.repeat(21845)+'a',version:0,save_id:randomUUID()};
  assert.equal((await save({...limit,text:limit.text+'b'})).status,413);
  assert.equal((await save(limit)).status,200);
  await db.prepare("UPDATE matrix_idempotency SET response_json=json_set(response_json,'$.version',199) WHERE actor=? AND key=?")
    .bind('diary-input:'+owner,day).run();
  const last={text:'最后一版',version:199,save_id:randomUUID()};
  assert.equal((await save(last)).status,200);
  assert.equal((await save(last)).status,200);
  const extra=await save({text:'额外内容',version:200,save_id:randomUUID()});
  assert.equal(extra.status,409);
  assert.equal((await extra.json()).error.code,'DIARY_LIMIT');
  const versions=diaryVersions(await exportBackup(db),day);
  assert.deepEqual(versions.map(r=>r.version),[199,200]);
  assert.equal(versions[0].text,limit.text);
  assert.equal(versions[1].text,last.text);
  const clear={text:'',version:200,save_id:randomUUID()};
  assert.equal((await save({...clear,version:199})).status,409);
  assert.equal((await save({...clear,text:' '})).status,409);
  const session=await login();
  const ownerClear=()=>worker.fetch(new Request(url,{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json',
    Cookie:session.cookie,'X-CSRF-Token':session.csrfToken},body:JSON.stringify(clear)}),env);
  const cleared=await ownerClear();
  assert.equal(cleared.status,200);
  assert.deepEqual((await cleared.json()).data,{date:day,text:'',version:201});
  assert.equal((await ownerClear()).status,200);
  assert.equal((await save({...clear,version:201,save_id:randomUUID()})).status,409);
  assert.equal((await save({...last,version:201,save_id:randomUUID()})).status,409);
  const after=diaryVersions(await exportBackup(db),day);
  assert.deepEqual(after.slice(0,2),versions);
  assert.equal(after.length,3);
  assert.equal(after[2].text,'');
});
