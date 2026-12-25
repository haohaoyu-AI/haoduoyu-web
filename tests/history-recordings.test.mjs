import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fixture,ORIGIN} from './harness.mjs';
import {privateDiary} from './private-diary.mjs';
import worker from '../dist/server/index.js';
import {digest} from '../src/security.mjs';
import {parseHistoryManifestText,normalizeManifestItems} from '../shared/history-recordings.mjs';
import {archiveAudioChunk,playArchiveAudio} from '../src/drive-archive-audio.mjs';

const token=randomBytes(32).toString('hex');
const config=JSON.stringify({haoduoyu:'root',client_id:'demo',client_secret:'fake',refresh_token:'synthetic'});
const item=i=>({source_id:'s'+i,title:'样例'+i,status:'normal',recorded_date:'2020-02-02',date_status:'confirmed',
  duration_ms:42000,sha256:digest('audio'+i),drive_file_id:'file'+i,drive_rel_path:'2020-02/demo'+i+'.mp3'});
const url=ORIGIN+'/api/v1/history-recordings';
async function site(t) {
  const {db}=await fixture(t),{bindings,cookie}=await privateDiary(db);
  const env={DB:db,SITE_ORIGIN:ORIGIN,...bindings,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',
    DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex'),HISTORY_RECORDINGS:'1',HISTORY_RECORDINGS_IMPORT_TOKEN:token,
    HISTORY_RECORDINGS_APPLY:'1',DRIVE_ARCHIVE_AUDIO:config};
  const get=(path='',extra={},headers={cookie})=>worker.fetch(new Request(url+path,{headers}),{...env,...extra});
  const post=(action,items,ticket,extra={},headers={})=>worker.fetch(new Request(url+'/import/'+action,{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-History-Import-Version':'1',...headers},
    body:JSON.stringify({items,ticket})}),{...env,...extra});
  return {db,get,post,env,cookie};
}
async function data(response) {
  const result=await response.json();
  assert.equal(response.status,200,JSON.stringify(result.error));
  return result.data;
}
test('清单示例、单行 JSONL、日期待核、越界路径与重复源编号',async()=>{
  const doc=await readFile('docs/history-recordings-manifest.md','utf8');
  const records=parseHistoryManifestText(doc.split('```json')[1].split('```')[0]);
  assert.equal(records.length,4);
  assert.equal(parseHistoryManifestText(JSON.stringify(item(1)))[0].drive_path,'好多鱼录音/03-历史录音/2020-02');
  for(const field of [{drive_rel_path:'../bad.mp3'},{recorded_date:'2023-02-29'},{date_status:'pending'},
    {status:'missing_audio'},{sha256:'bad'}])assert.throws(()=>normalizeManifestItems([{...item(1),...field}]));
  assert.throws(()=>normalizeManifestItems([item(2),item(2)]));
});
test('总闸、归属、维护凭证、分离的写开关和同一清单预检',async t=>{
  const {get,post,cookie}=await site(t);
  assert.equal((await get('',{},{})).status,401);
  for(const name of ['HISTORY_RECORDINGS','LOGIN_REQUIRED','DRIVE_ARCHIVE_PRIVATE_READ','DIARY_PAGE','RECORDING_LIBRARY'])
    assert.equal((await get('',{[name]:'0'})).status,404,name);
  assert.equal((await get('',{DAILY_NOTES_OWNER_ID:crypto.randomUUID()})).status,401);
  assert.equal((await get('',{},{cookie,'X-Diary-Owner':'wrong'})).status,403);
  assert.equal((await post('preview',[item(0)],null,{HISTORY_RECORDINGS_IMPORT_TOKEN:''})).status,404);
  assert.notEqual((await post('preview',[item(0)],null,{},{cookie})).status,200);
  const {ticket}=await data(await post('preview',[item(0)]));
  assert.equal((await post('apply',[item(0)],ticket,{HISTORY_RECORDINGS_APPLY:'0'})).status,404);
  assert.equal((await post('apply',[item(1)],ticket)).status,409);
  assert.equal((await data(await post('preview',[{...item(2),drive_file_id:null}]))).blocked,true);
});
test('只读预检、归档和站内原声精确关联、疑似转码与分段、断点、重跑、分页与状态',async t=>{
  const {db,get,post,env,cookie}=await site(t);
  await db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,drive_path,audio_json,fingerprint)
    VALUES('old','recording','dedao','旧样例','demo',?,'original')`).bind(JSON.stringify([{approvedSha256:item(100).sha256}])).run();
  await db.prepare("INSERT INTO matrix_recordings(id,user_id,mode,source,title,status) VALUES('local',?,'long','web','合成','done')").bind(env.DAILY_NOTES_OWNER_ID).run();
  await db.prepare("INSERT INTO matrix_recording_segments(recording_id,seq,audio_key) VALUES('local',0,?)").bind('local:0:'+item(101).sha256).run();
  const items=[item(100),item(101),item(1),{...item(2),title:item(1).title},{...item(3),title:'样例1-分段2'},
    {...item(4),sha256:item(1).sha256},{...item(5),status:'decode_anomaly'},{...item(6),status:'duration_anomaly'},
    {...item(7),status:'missing_audio',recorded_date:null,date_status:'pending',duration_ms:null,sha256:null,drive_file_id:null,drive_rel_path:null},
    ...Array.from({length:22},(_,i)=>item(10+i))];
  const count=async()=>db.prepare("SELECT count(*) n FROM matrix_drive_archive WHERE category='03-历史录音'").first('n');
  const preview=await data(await post('preview',items));
  assert.equal(await count(),0);
  assert.deepEqual(preview.results.slice(0,6).map(row=>row.action),['link','link','create','create','create','link']);
  assert.equal(preview.results[3].review,'transcoded_or_reencoded');
  assert.equal(preview.results[4].review,'split_segment');
  const run=async()=>data(await post('apply',items,preview.ticket));
  assert.equal((await run()).remaining,6);
  const resumed=await data(await post('preview',items));
  assert.equal(resumed.results.filter(row=>row.action==='existing').length,25);
  assert.equal((await run()).remaining,0);
  assert.equal((await run()).written,0);
  assert.equal(await count(),28);
  assert.equal((await data(await post('preview',[{...item(4),sha256:item(11).sha256}]))).blocked,true);
  assert.equal(await db.prepare("SELECT fingerprint FROM matrix_drive_archive WHERE id='old'").first('fingerprint'),'original');
  const first=await data(await get()),last=await data(await get('?offset='+first.next));
  assert.equal(first.next,25);
  assert.equal(last.items.length,3);
  assert.equal(last.items.at(-1).status,'missing_audio');
  assert.equal(last.items.at(-1).play,undefined);
  assert.equal((await data(await get('?pending=1'))).items.length,1);
  assert.equal((await data(await get('?from=2021-01-01'))).items.length,0);
  assert.equal((await data(await get('?q=样例5&to=2020-02-02'))).items[0].status,'decode_anomaly');
  assert.equal((await data(await get('?q=样例6'))).items[0].status,'duration_anomaly');
  assert.doesNotMatch(JSON.stringify(first),/drive_file_id|approvedSha256|file[0-9]|secret/);
  const path='/audio/'+first.items[0].play;
  assert.equal((await get(path,{},{})).status,401);
  assert.equal((await get(path)).status,416);
  assert.equal((await get(path,{HISTORY_RECORDINGS:'0'})).status,404);
  const old=await data(await worker.fetch(new Request(ORIGIN+'/api/v1/drive-archive/recordings',{headers:{cookie}}),env));
  assert.deepEqual(old.items.map(row=>row.id),['old']);
});
test('合成 Drive 回听逐层核验、可拖动、512 KiB 分段下载、越界及文件变更拒绝',async()=>{
  const audio=randomBytes(archiveAudioChunk+7),sha=digest(audio);
  const row={source:'haoduoyu',drive_path:'好多鱼录音/03-历史录音/2020-02',category:'03-历史录音'};
  const file={id:'demo',name:'合成.mp3',approvedSha256:sha};
  const folder=(name,parent)=>({name,parents:[parent],trashed:false,mimeType:'application/vnd.google-apps.folder'});
  const nodes={root:folder('好多鱼录音','unused'),category:folder('03-历史录音','root'),month:folder('2020-02','category'),
    demo:{name:file.name,parents:['month'],trashed:false,mimeType:'audio/mpeg',size:String(audio.length),version:'1',
      sha256Checksum:sha,capabilities:{canDownload:true}}};
  const send=async(input,init)=>{
    const u=new URL(input);
    if(u.pathname==='/token')return Response.json({access_token:'synthetic'});
    if(!u.searchParams.has('alt'))return Response.json(nodes[u.pathname.split('/').at(-1)]);
    const [start,end]=init.headers.Range.slice(6).split('-').map(Number);
    return new Response(audio.subarray(start,end+1),{status:206,headers:{'Content-Range':'bytes '+start+'-'+end+'/'+audio.length}});
  };
  const read=range=>playArchiveAudio(new Request(url,{headers:{Range:'bytes='+range}}),{DRIVE_ARCHIVE_AUDIO:config},row,file,send);
  const bytes=async range=>Buffer.from(await (await read(range)).arrayBuffer());
  assert.deepEqual(await bytes('33-100'),audio.subarray(33,101));
  assert.deepEqual(Buffer.concat([await bytes('0-'),await bytes(archiveAudioChunk+'-')]),audio);
  assert.equal((await read(audio.length+'-')).status,416);
  nodes.category.name='02-长录音';
  await assert.rejects(read('0-1'),{status:404});
  nodes.category.name='03-历史录音';
  nodes.demo.sha256Checksum=digest('changed');
  await assert.rejects(read('0-1'),{status:404});
});
