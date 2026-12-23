// 长录音的标签：一条录音一行，不改录音本身。隔离库和合成内容。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {digest} from '../src/security.mjs';

async function setup(t) {
  const app=await fixture(t),session=await app.login(),owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',
    DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,RECORDING_LIBRARY:'1',DIARY_PAGE:'1'};
  const call=async(path,method='GET',body,headers={Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin})=>{
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})}),env,{waitUntil(){}});
    return {status:res.status,...await res.json()};
  };
  await call('/recordings');
  const add=async(mode,deleted=null,more={})=>{
    const row={id:randomUUID(),at:Date.now(),day:'2026-12-22',audio:'none',drive:'none',...more};
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,started_at,duration_ms,business_day,day_basis,status,transcript,audio_store,drive_state,
      version,created_at,updated_at,deleted_at) VALUES(?,?,?,'app',?,60000,?,'recording','done','合成',?,?,1,?,?,?)`)
      .bind(row.id,owner,mode,row.at,row.day,row.audio,row.drive,row.at,row.at,deleted).run();
    return row.id;
  };
  const put=(id,labels,headers)=>call('/recordings/labels','PUT',{id,labels},headers),all=async()=>(await call('/recordings/labels')).data.items;
  return {app,env,owner,call,add,put,all};
}
test('标签：只有主人能读能改，只贴长录音和归档录音；不改版本，录音清掉时一起清',async t=>{
  const {app,call,add,put,all}=await setup(t);
  const long=await add('long'),diary=await add('diary'),gone=await add('long',Date.now()-31*86400000);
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

test('存进 Drive 满 30 天、按归档编号显示的录音，标签还在；从哪边改都是同一份',async t=>{
  const {app,env,owner,call,add,put,all}=await setup(t);
  Object.assign(env,{DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')});
  const day=new Date(Date.now()-40*86400000).toISOString().slice(0,10),stamp=new Date().toISOString();
  // 配对回执照归档同步时写的样子：站内编号的摘要 ↔ 目录编号，两边互相指着。
  const pair=async(mode,folder)=>{
    const id=await add(mode,null,{at:Date.parse(day),day,audio:'drive',drive:'done'}),key=digest('recording:'+id);
    await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,transcript,drive_path,audio_json,visibility,fingerprint)
      VALUES(?,'recording','haoduoyu',?,'合成会议',?,'合成','好多鱼录音/合成','[]','public',?)`).bind(folder,day,mode==='long'?'02-长录音':'01-语音速记','a'.repeat(64)).run();
    for(const [actor,at,hash,json] of [['recording-archive-site',key,digest(JSON.stringify([owner,key,mode,'app'])),JSON.stringify(folder)],
      ['recording-archive-folder',folder,key,JSON.stringify({id})]])
      await app.db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)').bind(actor,at,hash,json,stamp).run();
    return id;
  };
  const id=await pair('long','folder-old'),diary=await pair('diary','folder-diary');
  assert.equal((await put(id,['会议'])).status,200);
  assert.deepEqual(await all(),{[id]:['会议'],'archive:folder-old':['会议']},'两种编号都带着');
  const list=(await call('/recordings')).data.days.flatMap(group=>group.items.map(item=>item.id));
  assert.ok(!list.includes(id),'超过 30 天，头一页只剩归档那条');
  assert.deepEqual((await put('archive:folder-old',['上课','会议'])).data,{id:'archive:folder-old',labels:['上课','会议']});
  assert.deepEqual(await all(),{[id]:['上课','会议'],'archive:folder-old':['上课','会议']});
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_audit WHERE id LIKE 'recording-labels:%'").first()).n,1,'只存一份');
  assert.equal((await put('archive:folder-diary',['会议'])).status,400,'日记录音从归档那边也贴不了');
  assert.equal((await put(diary,['会议'])).status,400);
  // 删掉以后筛选里不留空标签；找回来标签还在。
  const {version}=(await call('/recordings/'+id)).data;
  assert.equal((await call('/recordings/'+id,'DELETE',{version})).status,200);assert.deepEqual(await all(),{});
  assert.equal((await call('/recordings/'+id+'/restore','POST')).status,200);
  assert.deepEqual((await all())[id],['上课','会议']);
  await put('archive:folder-old',[]);assert.deepEqual(await all(),{});
});
