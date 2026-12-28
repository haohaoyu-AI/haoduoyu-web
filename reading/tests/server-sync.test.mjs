import test from 'node:test';
import assert from 'node:assert/strict';
import {handleReading} from '../server/index.mjs';
import {handleDesk} from '../server/sync.mjs';
import {database} from './d1.mjs';
import {ownerId,secret,sha,simulatedDrive} from './server-drive-fixture.mjs';

let turn=0;
const token='t'.repeat(40);
function fixture(t){
  const drive=simulatedDrive(),DB=database();
  const env={DB,DRIVE_ARCHIVE_AUDIO:secret+' '.repeat(++turn),DRIVE_ARCHIVE_SYNC_TOKEN:token,DAILY_NOTES_OWNER_ID:ownerId};
  t.mock.method(globalThis,'fetch',(url,init)=>drive.reply(new Request(url,init)));
  const call=(path='sync',body,{method='PUT',owner=ownerId,extra=env,mark='2'}={})=>handleReading(new Request('https://fixture.invalid/api/reading/'+path,
    body===undefined?{headers:{'x-reading-sync':mark}}:{method,headers:{'content-type':'application/json','x-reading-sync':mark},body:JSON.stringify(body)}),extra,{ownerId:owner});
  const desk=(body,headers={},extra=env)=>handleDesk(new Request('https://fixture.invalid/api/reading/desk',{method:'POST',body:JSON.stringify(body),
    headers:{'content-type':'application/json','x-reading-desk':'1',authorization:'Bearer '+token,...headers}}),extra);
  return {drive,DB,env,call,desk};
}
const note=(n,stamp,past=[],thought='想法'+n)=>({id:'n:note-000'+n,stamp,past,at:1000+n,data:{thought,source:{quote:'潮平'}}});
const place=(stamp,past=[])=>({id:'p:local-'+'a'.repeat(64),stamp,past,at:5,data:{chapter:1,offset:.5}});

test('还停在旧版的页面不收也不发，什么都不存',async t=>{
  const {call,DB}=fixture(t);
  for(const mark of ['','1'])for(const body of [undefined,{events:[note(1,'stamp-01')]}]){
    const r=await call('sync',body,{mark});
    assert.equal(r.status,409);assert.deepEqual(await r.json(),{error:'PAGE_OUTDATED'});
  }
  assert.equal(DB.raw.prepare('SELECT count(*) AS n FROM matrix_idempotency').get().n,0);
});
test('没配好、不是主人、方法不对时都不开放',async t=>{
  const {call,env,desk}=fixture(t);
  for(const extra of [{...env,DRIVE_ARCHIVE_SYNC_TOKEN:''},{...env,DB:undefined},{...env,DRIVE_ARCHIVE_AUDIO:undefined},{...env,DAILY_NOTES_OWNER_ID:'别人'}])
    assert.equal((await call('sync',undefined,{extra})).status,404);
  assert.equal((await call('sync',undefined,{owner:'someone'})).status,404);
  assert.equal((await call('sync',{},{method:'DELETE'})).status,405);
  for(const headers of [{authorization:'Bearer x'},{authorization:''},{'x-reading-desk':'0'},{origin:'https://fixture.invalid'},{cookie:'a=b'}])
    assert.equal((await desk({action:'pull'},headers)).status,404,JSON.stringify(headers));
});
test('放进去、取走、销账；取走后又改的不会被误删，笔记的旧版等合并完才清',async t=>{
  const {call,desk}=fixture(t);
  assert.equal((await call('sync',{events:[note(1,'stamp-01'),place('stamp-p1')]})).status,200);
  assert.equal((await call('sync',{events:[note(1,'stamp-01'),place('stamp-p1')]})).status,200,'重送不出错也不多一条');
  const first=(await (await desk({action:'pull'})).json()).events;
  assert.deepEqual(first.map(e=>e.event.stamp),['stamp-01','stamp-p1']);
  await call('sync',{events:[note(1,'stamp-02',['stamp-01']),place('stamp-p2',['stamp-p1'])]});
  const state=await (await call()).json();
  assert.deepEqual(state.events.map(e=>e.stamp),['stamp-01','stamp-02','stamp-p2']);
  assert.equal(state.file,null);assert.equal(state.drive,true);assert.ok(Date.parse(state.since));
  assert.equal((await desk({action:'ack',keys:first.map(e=>e.key)})).status,200);
  assert.deepEqual((await (await call()).json()).events.map(e=>e.stamp),['stamp-02','stamp-p2']);
  for(const body of [{action:'ack',keys:[]},{action:'ack',keys:['别的']},{action:'drop'}])assert.equal((await desk(body)).status,400);
});
test('坏数据整批不收；堆太多就先不收，已经放进来的不动',async t=>{
  const {call,DB}=fixture(t);
  for(const body of [{},{events:[]},{events:[note(1,'stamp-01'),{...note(2,'stamp-02'),id:'坏'}]},{events:[note(1,'stamp-01')],more:1},{events:Array(101).fill(note(1,'stamp-01'))}])
    assert.equal((await call('sync',body)).status,400);
  assert.equal((await call('sync',{events:[note(1,'stamp-01',[],'长'.repeat(100000))]})).status,413);
  DB.raw.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<4000)
    INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) SELECT 'reading-sync:${ownerId}','e:n:old-'||i,'x','{}',200,'2026-01-01' FROM n`);
  assert.equal((await call('sync',{events:[note(1,'stamp-01')]})).status,507);
  assert.equal(DB.raw.prepare('SELECT count(*) AS n FROM matrix_idempotency').get().n,4000);
});
test('合并好的记录只从固定的文件夹读，每次都问最新一版；云盘不通时没销账的照样给',async t=>{
  const {drive,call}=fixture(t);
  drive.folder('kept','阅读记录','shelf');
  drive.file('trap','混进来的书.txt','正文','kept');
  const node=drive.file('records','records.json','{"records":[]}','kept');
  const listed=await (await call('drive')).json();
  assert.deepEqual(listed.books,[],'这个文件夹里的东西不是书');
  assert.deepEqual((await (await call()).json()).file,{version:sha('{"records":[]}'),size:14});
  const body=Buffer.from('{"records":[1]}');
  Object.assign(node,{body,size:String(body.length),sha256Checksum:sha(body)});
  assert.equal((await (await call()).json()).file.version,sha(body),'刚写的马上看得到');
  const got=await call('records');
  assert.equal(got.headers.get('x-reading-version'),sha(body));
  assert.equal(await got.text(),'{"records":[1]}');
  node.parents=['elsewhere'];
  assert.notEqual((await call('records')).status,200);
  await call('sync',{events:[note(1,'stamp-01')]});
  drive.grant=()=>new Response(null,{status:500});
  drive.reply=async()=>new Response(null,{status:500});
  const offline=await (await call()).json();
  assert.equal(offline.drive,false);
  assert.deepEqual(offline.events.map(e=>e.stamp),['stamp-01']);
});
