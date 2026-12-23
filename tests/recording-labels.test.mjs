// 长录音的标签：一条录音一行，不改录音本身。隔离库和合成内容。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';

test('标签：只有主人能读能改，只贴长录音和归档录音；不改版本，录音清掉时一起清',async t=>{
  const app=await fixture(t),session=await app.login(),owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',
    DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,RECORDING_LIBRARY:'1',DIARY_PAGE:'1'};
  const call=async(path,method='GET',body,headers={Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin})=>{
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})}),env,{waitUntil(){}});
    return {status:res.status,...await res.json()};
  };
  await call('/recordings');
  const add=async(mode,deleted=null)=>{
    const id=randomUUID(),at=Date.now();
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,started_at,duration_ms,business_day,day_basis,status,transcript,audio_store,drive_state,
      version,created_at,updated_at,deleted_at) VALUES(?,?,?,'app',?,60000,'2026-12-22','recording','done','合成','none','none',1,?,?,?)`)
      .bind(id,owner,mode,at,at,at,deleted).run();
    return id;
  };
  const long=await add('long'),diary=await add('diary'),gone=await add('long',Date.now()-31*86400000);
  const put=(id,labels,headers)=>call('/recordings/labels','PUT',{id,labels},headers),all=async()=>(await call('/recordings/labels')).data.items;
  assert.equal((await call('/recordings/labels','GET',undefined,{})).status,401);
  assert.equal((await put(long,['会议'],{Origin:app.origin})).status,401);
  assert.deepEqual((await put(long,[' 会议 ','周会','会议'])).data,{id:long,labels:['会议','周会']});
  assert.equal((await put('archive:abc_1-2',['上课'])).status,200);
  assert.deepEqual(await all(),{[long]:['会议','周会'],'archive:abc_1-2':['上课']});
  for(const [id,labels] of [[diary,['会议']],[long,['']],[long,['字'.repeat(13)]],[long,['换\n行']],[long,Array.from({length:7},(_,i)=>'标'+i)],[long,'会议'],['archive:../x',['会议']]])
    assert.equal((await put(id,labels)).status,400,JSON.stringify([id,labels]));
  assert.equal((await put(randomUUID(),['会议'])).status,404);assert.equal((await put(gone,['会议'])).status,404);
  assert.equal((await app.db.prepare('SELECT version FROM matrix_recordings WHERE id=?').bind(long).first()).version,1);
  await put('archive:abc_1-2',[]);assert.deepEqual(Object.keys(await all()),[long],'空的就是都撕掉');
  await app.db.prepare('UPDATE matrix_recordings SET deleted_at=? WHERE id=?').bind(Date.now()-31*86400000,long).run();
  await call('/recordings');assert.deepEqual(await all(),{},'最近删除满 30 天清掉时，标签跟着走');
});
