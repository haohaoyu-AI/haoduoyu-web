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
  const auth={Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin},origins=async()=>(await call('/recordings/labels')).data.origins;
  return {app,env,owner,call,add,put,all,auth,origins};
}
test('标签：只有主人能读能改，只贴长录音和归档录音；不改版本，录音清掉时一起清',async t=>{
  const {app,call,add,put,all}=await setup(t);
  const long=await add('long'),diary=await add('diary'),gone=await add('long',Date.now()-31*86400000);
  assert.equal((await call('/recordings/labels','GET',undefined,{})).status,401);
  assert.equal((await put(long,['会议'],{Origin:app.origin})).status,401);
  assert.deepEqual((await put(long,[' 会议 ','周会','会议'])).data,{id:long,labels:['会议','周会']});
  await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,transcript,drive_path,audio_json,visibility,fingerprint)
    VALUES('abc_1-2','recording','dedao','2026-12-20','合成归档','02-长录音','合成','归档/abc_1-2','[]','public',?)`).bind('e'.repeat(64)).run();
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
  const {app,env,owner,call,add,put,all,origins}=await setup(t);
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
  // 这条当初是导入的：来源和标签记在同一行，归档编号下也带着；从归档那边改标签不丢它。
  await app.db.prepare("UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.origin','import') WHERE id=?").bind('recording-labels:'+id).run();
  assert.deepEqual(await origins(),{[id]:'import','archive:folder-old':'import'});
  const list=(await call('/recordings')).data.days.flatMap(group=>group.items.map(item=>item.id));
  assert.ok(!list.includes(id),'超过 30 天，头一页只剩归档那条');
  assert.deepEqual((await put('archive:folder-old',['上课','会议'])).data,{id:'archive:folder-old',labels:['上课','会议']});
  assert.deepEqual(await all(),{[id]:['上课','会议'],'archive:folder-old':['上课','会议']});
  assert.deepEqual(await origins(),{[id]:'import','archive:folder-old':'import'});
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_audit WHERE id LIKE 'recording-labels:%'").first()).n,1,'只存一份');
  assert.equal((await put('archive:folder-diary',['会议'])).status,400,'日记录音从归档那边也贴不了');
  assert.equal((await put(diary,['会议'])).status,400);
  // 删掉以后筛选里不留空标签；找回来标签还在。
  const {version}=(await call('/recordings/'+id)).data;
  assert.equal((await call('/recordings/'+id,'DELETE',{version})).status,200);assert.deepEqual(await all(),{});
  assert.equal((await call('/recordings/'+id+'/restore','POST')).status,200);
  assert.deepEqual((await all())[id],['上课','会议']);
  await put('archive:folder-old',[]);assert.deepEqual(await all(),{});
  assert.deepEqual(await origins(),{[id]:'import','archive:folder-old':'import'},'标签撕光了，来源还记着');
});

test('导入来源：只在登记那一刻、带着标记的网页或 App 长录音才记；和标签同一行，换标签、撕光都不丢；没记的不猜',async t=>{
  const {app,call,owner,put,all,auth,origins}=await setup(t);
  const register=async(mode,mark,more={},id=randomUUID())=>{
    const res=await call('/recordings','POST',{id,mode,source:'web',started_at:1798000000000,duration_ms:0,...more},{...auth,...(mark==null?{}:{'X-Recording-Origin':mark})});
    assert.equal(res.status,200,JSON.stringify(res));return id;
  };
  const row=id=>app.db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind('recording-labels:'+id).first().then(found=>found&&JSON.parse(found.detail_json));
  const imported=await register('long','import'),fromApp=await register('long','import',{source:'app'}),plain=await register('long');
  const diary=await register('diary','import'),odd=await register('long','IMPORT'),desk=await register('long','import',{source:'desktop'});
  assert.deepEqual(await origins(),{[imported]:'import',[fromApp]:'import'},'日记、写法不对的、电脑客户端录的都不记');
  assert.deepEqual(await all(),{},'只记了来源，没有凭空多出标签');
  assert.deepEqual(await row(imported),{owner,labels:[],origin:'import'});
  for(const id of [plain,diary,odd,desk])assert.equal(await row(id),null);
  // 同一条再登记一次（网页没收到回执时会重发）：带不带标记都不改已经记下的
  await register('long',null,{},imported);await register('long','import',{},plain);
  assert.deepEqual(await origins(),{[imported]:'import',[fromApp]:'import'});
  // 换标签、撕光标签
  assert.deepEqual((await put(imported,['会议'])).data,{id:imported,labels:['会议']});
  assert.deepEqual(await row(imported),{owner,labels:['会议'],origin:'import'});
  await put(imported,[]);
  assert.deepEqual(await row(imported),{owner,labels:[],origin:'import'},'这一行留着，只是没有标签');
  assert.deepEqual(await all(),{});assert.equal((await origins())[imported],'import');
  await put(plain,['会议']);await put(plain,[]);assert.equal(await row(plain),null,'没记来源的，撕光了就不留行，和以前一样');
  // 别人的、看不懂的写法：不列
  await app.db.prepare('UPDATE matrix_audit SET detail_json=? WHERE id=?').bind(JSON.stringify({owner:'someone-else',labels:[],origin:'import'}),'recording-labels:'+fromApp).run();
  assert.deepEqual(await origins(),{[imported]:'import'});
  assert.deepEqual((await put(fromApp,['会议'])).data.labels,['会议']);assert.deepEqual(await row(fromApp),{owner,labels:['会议']},'别人那行的来源不接过来');
  // 没登录读不到；删掉不列，找回来还在；清掉时一起清
  assert.equal((await call('/recordings/labels','GET',undefined,{})).status,401);
  const {version}=(await call('/recordings/'+imported)).data;
  assert.equal((await call('/recordings/'+imported,'DELETE',{version})).status,200);assert.deepEqual(await origins(),{});
  assert.equal((await call('/recordings/'+imported+'/restore','POST')).status,200);assert.deepEqual(await origins(),{[imported]:'import'});
  await app.db.prepare('UPDATE matrix_recordings SET deleted_at=? WHERE id=?').bind(Date.now()-31*86400000,imported).run();
  await call('/recordings');assert.equal(await row(imported),null,'最近删除满 30 天清掉时，来源那一行跟着走');
});
