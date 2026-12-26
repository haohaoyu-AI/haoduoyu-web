import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fixture,ORIGIN} from './harness.mjs';
import {privateDiary} from './private-diary.mjs';
import worker from '../dist/server/index.js';
import {digest} from '../src/security.mjs';
import {parseHistoryManifestText,normalizeManifestItems,historyDateGroup} from '../shared/history-recordings.mjs';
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
  for(const folders of [['wrong','category'],['category','month']]) {
    file.folders=folders;
    assert.deepEqual(await bytes('3-7'),audio.subarray(3,8));
  }
  delete file.folders;
  assert.deepEqual(Buffer.concat([await bytes('0-'),await bytes(archiveAudioChunk+'-')]),audio);
  assert.equal((await read(audio.length+'-')).status,416);
  nodes.category.name='02-长录音';
  await assert.rejects(read('0-1'),{status:404});
  nodes.category.name='03-历史录音';
  nodes.demo.sha256Checksum=digest('changed');
  await assert.rejects(read('0-1'),{status:404});
});

test('回收站、隐藏和撤下的归档只提示待核，关联目标消失后可重导',async t=>{
  const {db,get,post,env}=await site(t);
  for(const i of [1,2,3,4]) {
    const visibility=['','hidden','withdrawn','public','public'][i];
    await db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,drive_path,audio_json,fingerprint,visibility)
      VALUES(?,'recording','dedao','旧样例','demo',?,'original',?)`)
      .bind('old'+i,JSON.stringify([{approvedSha256:item(i).sha256}]),visibility).run();
  }
  for(const i of [5,6]) {
    await db.prepare("INSERT INTO matrix_recordings(id,user_id,mode,source,title,status,deleted_at) VALUES(?,?,'long','web','旧','done',?)")
      .bind('site'+i,env.DAILY_NOTES_OWNER_ID,i===5?1:null).run();
    await db.prepare('INSERT INTO matrix_recording_segments(recording_id,seq,audio_key) VALUES(?,0,?)')
      .bind('site'+i,'site'+i+':0:'+item(i).sha256).run();
  }
  const items=[1,2,3,4,5,6].map(item);
  const preview=async()=>data(await post('preview',items));
  const first=await preview();
  assert.deepEqual(first.results.map(row=>row.action),['create','create','link','link','create','link']);
  for(const i of [0,1,4])assert.equal(first.results[i].review,'unavailable_target');
  await data(await post('apply',items,first.ticket));
  await db.prepare("UPDATE matrix_drive_archive SET visibility='withdrawn' WHERE id='old3'").run();
  await db.prepare("DELETE FROM matrix_drive_archive WHERE id='old4'").run();
  await db.prepare("UPDATE matrix_recordings SET deleted_at=1 WHERE id='site6'").run();
  const again=await preview();
  assert.deepEqual(again.results.map(row=>row.action),['existing','existing','create','create','existing','create']);
  assert.equal((await data(await post('apply',items,again.ticket))).written,3);
  assert.equal((await data(await get())).items.length,6);
  assert.equal((await data(await post('apply',items,again.ticket))).written,0);
});

test('预览列明更正字段，单条单独确认，旧票失效，缺音频可补，已有文件换摘要仍拦截',async t=>{
  const {get,post}=await site(t);
  const initial=[{...item(1),date_status:'pending',recorded_date:null},
    {...item(2),status:'missing_audio',duration_ms:null,drive_file_id:null,drive_rel_path:null,sha256:null}];
  const preview=async items=>data(await post('preview',items));
  await data(await post('apply',initial,(await preview(initial)).ticket));
  const updated=[{...item(1),title:'更正标题',drive_file_id:'replacement',drive_rel_path:'2020-02/new.mp3',note:'日期核实'},item(2),item(3)];
  const p=await preview(updated);
  assert.equal(p.blocked,false);
  assert.deepEqual(p.results.map(row=>row.action),['changed','changed','create']);
  assert.deepEqual(p.results[0].fields.sort(),['drive_file_id','drive_rel_path','note','recorded_date','title']);
  assert.ok(p.results[1].fields.includes('sha256'));
  assert.equal((await data(await post('apply',updated,p.ticket))).written,1);
  assert.equal((await data(await get('?q=更正'))).items.length,0);
  const one=[updated[0]],ticket=p.results[0].correction;
  for(const wrong of [p.ticket,p.results[1].correction,undefined])assert.equal((await post('correct',one,wrong)).status,409);
  assert.equal((await post('correct',one,ticket,{HISTORY_RECORDINGS_APPLY:'0'})).status,404);
  assert.equal((await post('correct',updated,ticket)).status,404);
  assert.equal((await data(await post('correct',one,ticket))).corrected,1);
  assert.equal((await post('correct',one,ticket)).status,409);
  await data(await post('correct',[updated[1]],p.results[1].correction));
  assert.equal((await data(await get('?q=更正'))).items[0].date,'2020-02-02');
  assert.ok((await data(await get('?q=样例2'))).items[0].play);
  assert.deepEqual((await preview(updated)).results.map(row=>row.action),['existing','existing','existing']);
  const conflict=await preview([{...item(2),sha256:item(4).sha256}]);
  assert.ok(conflict.blocked);
  assert.equal(conflict.results[0].correction,undefined);
});

test('旧档只有 MD5 时留待核，普通序号还须时长接近',async t=>{
  const {db,post}=await site(t);
  const md5='a'.repeat(32);
  await db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,drive_path,audio_json,fingerprint)
    VALUES('old','recording','dedao','旧','demo',?,'original')`).bind(JSON.stringify([{md5}])).run();
  const items=[{...item(1),title:'新录音 1',md5},{...item(2),title:'新录音 2',duration_ms:120000},
    {...item(3),title:'新录音 3'}];
  const p=await data(await post('preview',items));
  assert.deepEqual(p.results.map(row=>row.review),['legacy_md5',null,'split_segment']);
});

test('日期线索只取完整的年月日，同一天不算冲突',()=>{
  const group=hint=>historyDateGroup(null,hint);
  assert.deepEqual(group('笔记显示日期 2025-02-24'),{group:'clue',clue_dates:['2025-02-24']});
  assert.deepEqual(group('标题候选日期 2025-02-24，笔记显示日期 2025-02-24').group,'clue');
  assert.deepEqual(group('标题候选日期 2026-08-31，笔记显示日期 2026-11-19'),{group:'conflict',clue_dates:['2026-08-31','2026-11-19']});
  for(const hint of [null,'','2018 年秋','2025-02-30','编号 12025-02-011','2025-02'])assert.equal(group(hint).group,'none',String(hint));
  assert.deepEqual(historyDateGroup('2020-02-02','笔记显示日期 2021-01-01'),{group:'date',clue_dates:[]});
});
test('网页按线索年月分组排序，冲突单列，没有线索的垫底，日期不改写，旧调用方式不变',async t=>{
  const {db,get,post}=await site(t);
  const clue=(i,raw_date_hint)=>({...item(i),recorded_date:null,date_status:'pending',raw_date_hint});
  const items=[clue(1,'笔记显示日期 2024-03-05'),clue(2,null),clue(3,'标题候选日期 2023-12-30，笔记显示日期 2024-01-02'),
    clue(4,'标题候选日期 2024-03-28'),{...item(5),recorded_date:'2024-03-01'},clue(6,'只记得 2018 年秋'),
    {...item(7),status:'missing_audio',recorded_date:null,date_status:'pending',raw_date_hint:'笔记显示日期 2017-09-12',duration_ms:null,
      sha256:null,drive_file_id:null,drive_rel_path:null},
    clue(8,'标题候选日期 2025-01-01，笔记显示日期 2025-01-02'),
    ...Array.from({length:30},(_,i)=>clue(10+i,'笔记显示日期 2022-0'+(1+i%3)+'-'+String(1+i%28).padStart(2,'0')))];
  for(const part of [items.slice(0,20),items.slice(20)]) {
    const {ticket}=await data(await post('preview',part));
    await data(await post('apply',part,ticket));
  }
  const all=async query=>{
    const rows=[];
    for(let next=0;next!==null;) {
      const page=await data(await get('?group=clue&offset='+next+query));
      assert.ok(page.items.length<=25);
      rows.push(...page.items);
      next=page.next;
    }
    return rows;
  };
  const rows=await all('');
  assert.equal(new Set(rows.map(row=>row.title)).size,items.length);
  assert.equal(rows.length,items.length);
  // 同月里核实过的在前，线索的按日期从新到旧。
  assert.deepEqual(rows.slice(0,3).map(row=>row.title),['样例5','样例4','样例1']);
  assert.deepEqual(rows.slice(0,3).map(row=>row.group),['date','clue','clue']);
  const heads=[];
  for(const row of rows) {
    const head=row.group==='conflict'||row.group==='none'?row.group:row.group+(row.date||row.clue_dates[0]).slice(0,7);
    if(heads.at(-1)!==head)heads.push(head);
  }
  assert.deepEqual(heads,['date2024-03','clue2024-03','clue2022-03','clue2022-02','clue2022-01','clue2017-09','conflict','none']);
  const month=rows.filter(row=>row.clue_dates[0]?.startsWith('2022-02')).map(row=>row.clue_dates[0]);
  assert.deepEqual(month,month.toSorted().reverse());
  assert.equal(rows.find(row=>row.status==='missing_audio').play,undefined);
  const conflicts=rows.filter(row=>row.group==='conflict');
  assert.deepEqual(conflicts.map(row=>[row.title,row.clue_dates]),[['样例8',['2025-01-01','2025-01-02']],['样例3',['2023-12-30','2024-01-02']]]);
  assert.ok(conflicts.every(row=>row.date===null&&row.raw_date_hint.includes(row.clue_dates[1])));
  assert.deepEqual((await all('&conflict=1')).map(row=>row.title),['样例8','样例3']);
  // 日期筛选也认线索，冲突的任一线索落在范围内就算；没有线索的不算。
  assert.deepEqual((await all('&from=2024-01-01&to=2024-03-10')).map(row=>row.title),['样例5','样例1','样例3']);
  assert.ok(!(await all('&pending=1')).some(row=>row.title==='样例5'));
  assert.deepEqual((await all('&q=样例5')).map(row=>row.title),['样例5']);
  assert.equal((await get('?group=clue&from=2024-02-31')).status,400);
  assert.equal(await db.prepare("SELECT count(*) n FROM matrix_drive_archive WHERE category='03-历史录音' AND date IS NOT NULL").first('n'),1);
  const old=await data(await get('?from=2024-01-01'));
  assert.deepEqual(old.items.map(row=>row.title),['样例5']);
  assert.deepEqual(Object.keys(old.items[0]).filter(key=>['group','clue_dates'].includes(key)),[]);
  assert.equal((await data(await get('?pending=1'))).items.length,25);
});
