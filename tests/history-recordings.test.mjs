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

function resultDrive(items) {
  const ready=items.find(item=>item.state==='ready');
  const result={schema_version:1,source_note_id:ready.id,sha256:ready.sha,
    suggested_display_title:ready.suggested,review_required:true,ai_summary:'要点\n第二行',
    source_record:{source:'youdao',title:ready.original,source_note_id:ready.id,sha256:ready.sha},
    transcription:{source_note_id:ready.id,sha256:ready.sha,transcript:'<b>原话</b>\n'.repeat(18000)+'最后一句'}};
  const base={trashed:false,version:'1',owners:[{permissionId:'demo-owner'}]};
  const folder=(id,name,parent)=>({...base,id,name,parents:[parent],mimeType:'application/vnd.google-apps.folder'});
  const files={
    root:folder('root','好多鱼录音','parent'),category:folder('category','03-历史录音','root'),
    results:folder('results','转写与总结','category')
  };
  const bodies={},calls=[];
  function put(id,name,parent,body) {
    const bytes=Buffer.from(JSON.stringify(body));
    bodies[id]=bytes;
    return files[id]={...base,id,name,parents:[parent],mimeType:'application/json',size:String(bytes.length),
      sha256Checksum:digest(bytes),capabilities:{canDownload:true}};
  }
  const file=put(ready.file,ready.id+'.json','results',result);
  Object.assign(ready,{checksum:file.sha256Checksum,size:Number(file.size)});
  const manifest={version:1,source:'youdao_note',items,aliases:[]};
  const save=()=>put('catalog','历史录音阅读清单-v1.json','category',manifest);
  save();
  const send=async(url,init)=>{
    const u=new URL(url),id=u.pathname.split('/').at(-1);
    assert.equal(init.redirect,'manual');
    if(id==='token')return Response.json({access_token:'synthetic',expires_in:3600});
    assert.equal(init.headers.authorization,'Bearer synthetic');
    assert.equal(init.cache,'no-store');
    const q=u.searchParams.get('q');
    if(q){
      calls.push('list');
      return Response.json({files:Object.values(files).filter(f=>!f.trashed&&q.includes("'"+f.parents[0]+"' in parents")&&
        q.includes("name='"+f.name+"'"))});
    }
    if(u.searchParams.has('alt')){
      calls.push('read-'+id);
      return new Response(bodies[id]);
    }
    calls.push(id);
    return Response.json(files[id]);
  };
  return {send,files,bodies,manifest,save,result,calls};
}

test('历史录音 v1 轻量清单、只读预览、原题搜索、点击才有完整文字和撤权',async t=>{
  const {db,get,post,env,cookie}=await site(t);
  const raw=[
    {...item(11),source_id:'long'+'a'.repeat(31),status:'decode_anomaly'},
    {...item(12),recorded_date:null,date_status:'pending',raw_date_hint:'笔记显示日期 2025-02-24'},
    {...item(13),status:'missing_audio',sha256:null,duration_ms:null,drive_file_id:null,drive_rel_path:null},
    {...item(14),sha256:item(11).sha256,duplicate_of:'long'+'a'.repeat(31)}
  ];
  await data(await post('apply',raw,(await data(await post('preview',raw))).ticket));
  const items=normalizeManifestItems(raw.slice(0,3)).map((r,i)=>({
    id:r.source_id,original:r.title,baseline:digest(JSON.stringify(r)),sha:r.sha256,
    state:['ready','needs_review','missing_audio'][i],
    ...(i===2?{}:{file:'result'+i,size:20,checksum:digest('sample'),suggested:i?null:'听懂讲座20200202'})
  }));
  const {send,manifest,save,calls,files,bodies,result}=resultDrive(items);
  manifest.aliases.push({id:raw[3].source_id,target:items[0].id,sha:items[0].sha});save();
  const real=globalThis.fetch;
  t.after(()=>{globalThis.fetch=real;});
  globalThis.fetch=send;
  const page='?results=1&group=clue',preview='/results-preview';
  const legacy=await data(await get());
  assert.equal(legacy.items.some(x=>x.title==='样例11'),true);
  assert.equal(legacy.result_version,undefined);
  assert.deepEqual(calls,[]);
  assert.equal((await get(preview,{},{})).status,401);
  files.catalog.name='历史录音阅读清单-v1.预览.json';
  const stats=await data(await get(preview));
  assert.deepEqual(stats,{preview:true,cards:3,expected:3,matched:3,ready:1,needs_review:1,
    missing_audio:1,kept_title:0,unmatched:0,aliases:1,linked:1});
  assert.equal((await data(await get(page))).items.find(x=>x.title==='样例11').detail_id,null);
  save();calls.length=0;
  const first=await data(await get(page));
  assert.equal(first.result_version,1);
  assert.doesNotMatch(JSON.stringify(first),/result0|checksum|source_id|transcript|ai_summary|最后一句|baseline/);
  const ready=first.items.find(x=>x.result_status==='ready');
  assert.equal(ready.title,items[0].suggested);
  assert.equal(ready.original_title,'样例11');
  assert.equal(ready.download_title,'样例11');
  assert.equal(ready.status,'decode_anomaly');
  assert.equal(first.items.find(x=>x.result_status==='needs_review').group,'clue');
  assert.equal(first.items.find(x=>x.result_status==='missing_audio').play,undefined);
  // 新网页才请求核对信息。按检索范围统计，不把别名算两次，也不向旧页面加字段。
  assert.equal(first.totals,undefined);
  assert.equal(ready.alias_count,undefined);
  const inspect=kind=>get(page+'&inspect='+kind).then(data);
  const summary=await inspect('all');
  assert.deepEqual(summary.totals,{all:3,review:1,warning:1,missing:1,linked:1,unknown:0});
  assert.equal(summary.items.find(v=>v.status==='decode_anomaly').alias_count,1);
  assert.doesNotMatch(JSON.stringify(summary),/result0|checksum|source_id|transcript|ai_summary|baseline|source_note_id|drive_file_id/);
  for(const [kind,state] of [['review','needs_review'],['warning','ready'],['linked','ready'],['missing','missing_audio']]){
    const selected=await inspect(kind);
    assert.deepEqual(selected.totals,summary.totals);
    assert.deepEqual(selected.items.map(item=>item.result_status),[state]);
    assert.equal(selected.next,null);
  }
  assert.equal((await inspect('missing')).items[0].play,undefined);
  assert.equal((await inspect('review&offset=1')).items.length,0);
  assert.deepEqual((await inspect('all&q=讲座')).totals,{all:1,review:0,warning:1,missing:0,linked:1,unknown:0});
  assert.equal((await inspect('review&from=2025-02-24&to=2025-02-24')).totals.all,1);
  assert.equal((await get(page+'&inspect=all',{},{})).status,401);
  assert.equal((await get(page+'&inspect=constructor')).status,400);
  for(const term of ['样例11','讲座'])assert.deepEqual((await data(await get('?results=1&q='+term))).items,[{
    ...Object.fromEntries(Object.entries(ready).filter(([key])=>!['group','clue_dates'].includes(key)))
  }]);
  assert.deepEqual(calls,['root','list','list','read-catalog']);
  const path='/details/'+ready.detail_id;
  assert.equal((await get(path,{},{})).status,401);
  assert.equal((await get(path,{HISTORY_RECORDINGS:'0'})).status,404);
  assert.equal((await get(path,{},{cookie,'X-Diary-Owner':'bad'})).status,403);
  assert.equal((await get('/details/'+crypto.randomUUID())).status,404);
  assert.equal((await get('/details/'+first.items.find(x=>x.result_status==='needs_review').play)).status,404);
  assert.equal(calls.includes('read-result0'),false);
  const opened=await get(path);
  assert.match(opened.headers.get('cache-control'),/private, no-store/);
  assert.deepEqual(await data(opened),{result_version:1,detail_id:ready.detail_id,result_status:'ready',
    transcript:result.transcription.transcript,ai_summary:result.ai_summary});
  assert.equal(calls.filter(x=>x==='read-result0').length,1);
  const id='history:'+ready.play;
  await db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,drive_path,audio_json,fingerprint,category,visibility,body)
    SELECT 'history:conflict',kind,source,title,drive_path,audio_json,fingerprint,category,visibility,body
    FROM matrix_drive_archive WHERE id=?`).bind(id).run();
  assert.equal((await data(await get(preview))).duplicate,2);
  assert.equal((await get(path)).status,404);
  await db.prepare("DELETE FROM matrix_drive_archive WHERE id='history:conflict'").run();
  await db.prepare("UPDATE matrix_drive_archive SET title='手改' WHERE id=?").bind(id).run();
  const manual=(await data(await get(page+'&q=样例11'))).items[0];
  assert.equal(manual.title,'手改');
  assert.equal(manual.original_title,'样例11');
  assert.equal((await data(await get(preview))).kept_title,1);
  assert.equal((await data(await get(page+'&q=讲座'))).items.length,0);
  const fingerprint=items[0].baseline;
  await db.prepare("UPDATE matrix_drive_archive SET fingerprint='new' WHERE id=?").bind(id).run();
  assert.equal((await get(path)).status,404);
  assert.equal((await data(await get(preview))).unmatched,1);
  await db.prepare('UPDATE matrix_drive_archive SET fingerprint=? WHERE id=?').bind(fingerprint,id).run();
  const bytes=bodies.result0;
  bodies.result0=Buffer.from('bad');
  assert.equal((await get(path)).status,404);
  bodies.result0=bytes;
  files.copy={...files.result0,id:'copy'};
  assert.equal((await get(path)).status,404);
  delete files.copy;
  files.catalog.trashed=true;
  assert.equal((await get(path)).status,404);
  assert.equal((await data(await get(page))).items.every(x=>x.detail_id===null),true);
  files.catalog.trashed=false;
  globalThis.fetch=async(...args)=>{
    const response=await send(...args);
    if(calls.at(-1)==='read-result0')await db.prepare('DELETE FROM matrix_sessions').run();
    return response;
  };
  assert.equal((await get(path)).status,404);
  assert.equal((await get(path)).status,401);
});

test('同名清单、目录移走、编号重复、原声冲突、正文空缺与修订变化均不交付',async()=>{
  const {historyIndex,resultText,parseResults}=await import('../src/history-results.mjs');
  const item={id:'synthetic',sha:digest('demo'),original:'旧题',baseline:digest('record'),state:'ready',
    file:'doc',suggested:'阅读笔记20261220'};
  const {files,send,manifest,result,bodies,save}=resultDrive([item]);
  const env={DRIVE_ARCHIVE_AUDIO:config};
  const fetchIndex=()=>historyIndex(env,'owner',{send,detail:true});
  assert.throws(()=>parseResults({...manifest,items:[{...item,transcript:'不进目录'}]},'owner'));
  assert.throws(()=>parseResults({...manifest,items:[{...item,suggested:'不正确的日期20260230'}]},'owner'));
  for(const extra of [{...item,file:'other',sha:digest('b')},{...item,id:'second',file:'other'}])
    assert.throws(()=>parseResults({...manifest,items:[item,extra]},'owner'));
  files.copy={...files.catalog,id:'another'};
  await assert.rejects(fetchIndex(),{status:404});
  delete files.copy;
  files.results.parents=['somewhere'];
  await assert.rejects(fetchIndex(),{status:404});
  files.results.parents=['category'];
  files.doc.owners=[{permissionId:'other'}];
  await assert.rejects(resultText(await fetchIndex(),item),{status:404});
  files.doc.owners=files.root.owners;
  for(const patch of [{source_note_id:'other'},{sha256:digest('other')},{ai_summary:' '},
    {transcription:{...result.transcription,transcript:''}}]) {
    bodies.doc=Buffer.from(JSON.stringify({...result,...patch}));
    files.doc.size=String(bodies.doc.length);
    item.size=bodies.doc.length;
    item.checksum=files.doc.sha256Checksum=digest(bodies.doc);
    save();
    await assert.rejects(resultText(await fetchIndex(),item),{status:404});
  }
  const swapped=resultDrive([item]);
  const swap=async(...args)=>{
    const response=await swapped.send(...args);
    if(swapped.calls.at(-1)==='read-doc')swapped.files.doc.version='2';
    return response;
  };
  const index=await historyIndex(env,'owner',{detail:true,send:swap});
  await assert.rejects(resultText(index,item),{status:404});
  assert.equal(await historyIndex(env,'owner',{send:async()=>{throw new Error('offline');}}),null);
});

test('Drive 不答时列表三秒回退，核对接口超时只报告暂不可用',async t=>{
  const {historyIndex}=await import('../src/history-results.mjs');
  t.mock.timers.enable({apis:['setTimeout']});
  const stalled=()=>new Promise(()=>{});
  const read=preview=>historyIndex({DRIVE_ARCHIVE_AUDIO:config},'owner',{preview,send:stalled});
  const list=read(false);
  t.mock.timers.tick(3000);
  assert.equal(await list,null);
  const preview=read(true);
  t.mock.timers.tick(15000);
  await assert.rejects(preview,{status:503,code:'RESULT_RETRY'});
});

test('历史录音 MCP 共用正式清单和原声许可，按条提交新稿，展示不改 Drive，不取待核正文',async t=>{
  const {recordingClient}=await import('./mcp-recording-client.mjs');
  const {db,get,post,env}=await site(t),client=await recordingClient(env);
  const raw=[item(21),item(22)];
  await data(await post('apply',raw,(await data(await post('preview',raw))).ticket));
  const items=normalizeManifestItems(raw).map((r,i)=>({
    id:r.source_id,original:r.title,baseline:digest(JSON.stringify(r)),sha:r.sha256,
    state:i?'needs_review':'ready',file:'result'+i,size:20,checksum:digest('sample'),suggested:i?null:'合成录音20200202'
  }));
  const drive=resultDrive(items),original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  const audio=Buffer.from('audio21');
  const nodes={month:{name:'2020-02',parents:['category'],trashed:false,mimeType:'application/vnd.google-apps.folder'},
    file21:{name:'demo21.mp3',parents:['month'],trashed:false,mimeType:'audio/mpeg',size:String(audio.length),version:'1',
      sha256Checksum:digest(audio),capabilities:{canDownload:true}}};
  globalThis.fetch=async(url,init)=>{
    const u=new URL(url),id=u.pathname.split('/').at(-1);
    if(!nodes[id])return drive.send(url,init);
    assert.ok(!init.method||init.method==='GET');
    if(!u.searchParams.has('alt'))return Response.json(nodes[id]);
    assert.equal(id,'file21');
    return new Response(audio,{status:206,headers:{'Content-Range':'bytes 0-6/7'}});
  };
  const list=await client.work({action:'list',kind:'history'});
  assert.equal(list.items.length,2);
  assert.ok(!JSON.stringify(list).includes('result0')&&!drive.calls.includes('read-result0'));
  const ready=list.items.find(r=>r.result_status==='ready'),pending=list.items.find(r=>r.result_status==='needs_review');
  const target={kind:'history',id:ready.id};
  const read=await client.work({...target,action:'read',limit:10});
  assert.equal(read.text,drive.result.transcription.transcript.slice(0,10),read.error);
  assert.equal(read.next,10);
  const plan=await client.work({...target,action:'audio'});
  const sound=await client.work({...target,action:'audio',audio_hash:plan.audio_hash,segment:1});
  assert.equal(sound.base64,audio.toString('base64'),sound.error);
  assert.ok((await client.work({...target,action:'read'},{...env,HISTORY_RECORDINGS:'0'})).error);
  const edited=await client.work({...target,action:'save',operation:'retranscribe',text:'合成重听结果',save_id:crypto.randomUUID(),
    expected_hash:read.content_hash,audio_hash:plan.audio_hash});
  assert.equal(edited.revision,1,edited.error);
  const saved=await client.work({...target,action:'save',operation:'summary',text:'合成新总结',save_id:crypto.randomUUID(),
    expected_hash:edited.content_hash});
  assert.equal(saved.revision,2,saved.error);
  const view=await data(await get('/details/'+ready.id));
  assert.equal(view.recording_copy.summary,'合成新总结');
  assert.equal(view.recording_copy.transcript,'合成重听结果');
  assert.equal(view.ai_summary,drive.result.ai_summary);
  assert.ok(view.transcript===drive.result.transcription.transcript);
  const review={kind:'history',id:pending.id};
  const empty=await client.work({...review,action:'read'});
  assert.equal(empty.text,'',empty.error);
  const added=await client.work({...review,action:'save',operation:'edit',text:'待核文字',expected_hash:empty.content_hash,save_id:crypto.randomUUID()});
  assert.equal(added.revision,1,added.error);
  assert.ok((await data(await get('?results=1'))).items.some(r=>r.copy_id===pending.id));
  assert.equal((await data(await get('/details/'+pending.id))).recording_copy.transcript,'待核文字');
  assert.ok(!drive.calls.includes('read-result1'));
  drive.files.catalog.trashed=true;
  assert.ok((await client.work({...target,action:'read',revision:1})).error);
  assert.equal((await get('/details/'+ready.id)).status,404);
  await db.prepare("UPDATE matrix_drive_archive SET visibility='public' WHERE id=?").bind('history:'+ready.id).run();
  assert.ok((await client.work({...target,action:'audio'})).error);
});

test('空库恢复后重导历史清单，按来源和原声找回多版及旧播放编号，换来源或原声不误挂',async t=>{
  const {recordingClient}=await import('./mcp-recording-client.mjs');
  const {exportBackup,restoreIntoEmptyDatabase}=await import('../src/backup.mjs');
  const {sourceKey}=await import('../src/history-results.mjs');
  const {db,env,get,post}=await site(t),owner=env.DAILY_NOTES_OWNER_ID;
  const raw=[31,32,33,34].map(item);
  const seed=async(items,DB)=>{
    const preview=await data(await post('preview',items,null,{DB}));
    return data(await post('apply',items,preview.ticket,{DB}));
  };
  const mock=items=>resultDrive(normalizeManifestItems(items).map((r,i)=>({
    id:r.source_id,original:r.title,baseline:digest(JSON.stringify(r)),sha:r.sha256,
    state:i?'needs_review':'ready',file:'result'+i,size:20,checksum:digest('sample'),suggested:i?null:'合成录音20200202'
  })));
  const real=globalThis.fetch;
  t.after(()=>{globalThis.fetch=real;});
  assert.equal((await seed(raw,db)).written,4);
  globalThis.fetch=mock(raw).send;
  const list=async client=>{
    const page=await client.work({action:'list',kind:'history'});
    assert.equal(page.items?.length,4,page.error);
    assert.ok(!JSON.stringify(page).includes('identity'));
    return page.items.toSorted((a,b)=>a.original_title.localeCompare(b.original_title));
  };
  const target=row=>({kind:'history',id:row.id});
  const write=async(client,row,operation,text,version)=>{
    const current=await client.work({...target(row),action:'read'});
    const saved=await client.work({...target(row),action:'save',save_id:crypto.randomUUID(),operation,text,expected_hash:current.content_hash});
    assert.equal(saved.revision,version,saved.error);
    return saved;
  };
  const first=await recordingClient(env),before=await list(first);
  for(const [i,row] of before.entries())await write(first,row,'edit','合成转写'+i,1);
  await write(first,before[0],'summary','原总结',2);
  await write(first,before[0],'edit','二次转写',3);
  const tip=await write(first,before[0],'summary','二次总结',4);
  assert.equal((await seed(raw,db)).written,0);
  // 兼容曾按 UUID 存放的旧稿。仅用合成库模拟旧版本，不修改内容或身份。
  const identity=digest(JSON.stringify([sourceKey(owner,raw[1].source_id),raw[1].sha256]));
  const oldPrefix='recording-edition:history:v2-'+identity+':';
  const moved=await db.prepare("UPDATE matrix_idempotency SET key=?||substr(key,-10) WHERE actor=? AND key>=? AND key<?")
    .bind('recording-edition:history:'+before[1].id+':','diary-input:'+owner,oldPrefix,oldPrefix+'~').run();
  assert.equal(moved.meta.changes,2);
  const backup=await exportBackup(db,{todoUserId:owner,workspaceOwner:true});
  assert.equal(Object.hasOwn(backup.data.tables,'drive_archive'),false);
  const {db:fresh}=await fixture(t,{bootstrap:false});
  await restoreIntoEmptyDatabase(fresh,backup,{allowEmptyRestore:true});
  const after=await recordingClient({...env,DB:fresh});
  assert.equal((await after.work({action:'list',kind:'history'})).items.length,0);
  const updated=[raw[0],raw[1],{...raw[2],source_id:'newSource'},{...raw[3],sha256:digest('otherAudio')}];
  assert.equal((await seed(updated,fresh)).written,4);
  globalThis.fetch=mock(updated).send;
  const {historyEditionIds}=await import("../src/recording-editions.mjs");
  const {storeFor}=await import("../src/storage.mjs");
  assert.equal((await historyEditionIds(storeFor(fresh),owner,[identity])).get(identity),before[1].id);
  const rows=await list(after);
  assert.ok(rows.every((row,i)=>row.id!==before[i].id));
  assert.deepEqual(rows.map(row=>row.has_copy),[true,true,false,false]);
  const read=async (i,extra={})=>after.work({...target(rows[i]),action:'read',...extra});
  for(const i of [2,3]) {
    assert.equal((await read(i)).head,0);
    assert.ok((await read(i,{revision:1})).error);
  }
  assert.ok((await after.work({...target(before[0]),action:'read'})).error);
  const live=await read(0);
  assert.equal(live.head,4,live.error);
  assert.equal(live.text,'二次转写');
  assert.equal((await read(0,{field:'summary'})).text,'二次总结');
  assert.equal((await read(0,{revision:1})).text,'合成转写0');
  assert.notEqual(live.content_hash,tip.content_hash);
  const restore={...target(rows[0]),action:'restore',save_id:crypto.randomUUID(),revision:2};
  assert.ok((await after.work({...restore,expected_hash:tip.content_hash})).error);
  assert.equal((await after.work({...restore,expected_hash:live.content_hash})).revision,5);
  assert.equal((await read(0)).text,'合成转写0');
  assert.equal((await read(0,{field:'summary'})).text,'原总结');
  await write(after,rows[0],'edit','找回后续写',6);
  await write(after,rows[0],'summary','找回后重做总结',7);
  assert.deepEqual((await after.work({...target(rows[0]),action:'history'})).items.map(r=>r.revision),[7,6,5,4,3,2,1,0]);
  assert.equal((await read(1)).text,'合成转写1');
  await write(after,rows[1],'summary','旧稿新总结',2);
  assert.equal((await read(1,{revision:1})).text,'合成转写1');
  assert.deepEqual((await after.work({...target(rows[1]),action:'history'})).items.map(r=>r.revision),[2,1,0]);
  const {cookie}=await privateDiary(fresh,owner);
  const view=path=>get(path,{DB:fresh},{cookie}).then(data);
  const current=(await view('/details/'+rows[0].id)).recording_copy;
  assert.equal(current.transcript,'找回后续写');
  assert.equal(current.summary,'找回后重做总结');
  assert.deepEqual((await view('?results=1')).items.filter(r=>r.copy_id).map(r=>r.copy_id),[rows[1].id]);
  assert.equal((await view('/details/'+rows[1].id)).recording_copy.summary,'旧稿新总结');
});
