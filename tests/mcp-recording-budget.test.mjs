import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import worker from '../dist/server/index.js';
import {fixture,ORIGIN} from './harness.mjs';
import {privateDiary} from './private-diary.mjs';
import {countingDb} from './counting-d1.mjs';
import {recordingClient,savedRecordingNote} from './mcp-recording-client.mjs';
import {digest} from '../src/security.mjs';
import {recordingSource,linkedNoteCopies} from '../src/recording-editions.mjs';
import {sourceKey} from '../src/history-results.mjs';
import {archiveAudioChunk} from '../src/drive-archive-audio.mjs';
import {roots} from '../shared/drive-archive.mjs';

async function setup(t) {
  const {db}=await fixture(t),{bindings,cookie}=await privateDiary(db),owner=bindings.DAILY_NOTES_OWNER_ID;
  const env={...bindings,DB:db,SITE_ORIGIN:ORIGIN,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',
    DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex'),HISTORY_RECORDINGS:'1'};
  const metered=countingDb(db),batch=metered.batch;
  let saved=0;
  metered.batch=statements=>{saved+=statements.length-1;return batch(statements);};
  const report=label=>{
    const {sql,d1_rows_read:rows}=metered.totals(),calls=sql-saved;
    t.diagnostic(label+' '+JSON.stringify({calls,sql,rows}));
    saved=0;metered.entries.length=0;
    return {calls,sql,rows};
  };
  return {db,env,cookie,owner,metered,report};
}
test('日记得到语音速记 16 条及满页 100 条助理稿按批读取，转写和总结不串条',async t=>{
  const {db,env,cookie,owner,metered,report}=await setup(t);
  const date='2025-09-17',category='01-语音速记';
  const add=async(start,end)=>{
    const statements=[];
    const addReceipt=(key,value)=>{
      const json=JSON.stringify(value);
      statements.push(db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)')
        .bind('diary-input:'+owner,key,digest(json),json,new Date().toISOString()));
    };
    for(let i=start;i<end;i++) {
      const id='test-'+i,transcript='原稿'+id,summary='助理总结'+id,edited='助理转写'+id,fingerprint=digest(transcript);
      statements.push(db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,date,category,drive_path,transcript,audio_json,fingerprint,visibility)
        VALUES(?,'recording','dedao',?,?,?,?,?,'[]',?,'public')`).bind(id,id,date,category,roots.dedao+'/'+category+'/2025-09/'+id,transcript,fingerprint));
      const {identity,baseline}=recordingSource('dedao',{id,transcript,fingerprint});
      const row={identity,baseline,revision:1,edited:['transcript'],transcript:digest(edited),summary:digest(''),operation:'edit'};
      addReceipt('recording-edition:dedao:'+id+':0000000001',row);
      addReceipt('recording-edition:dedao:'+id+':0000000002',{...row,revision:2,operation:'summary',edited:['transcript','summary'],
        summary:digest(summary),summary_for:digest(edited)});
      for(const text of [edited,summary])addReceipt('recording-text:'+digest(text)+':0000000000',text);
    }
    while(statements.length)await db.batch(statements.splice(0,40));
  };
  let previous=0;
  for(const count of [16,100]) {
    await add(previous,count);
    previous=count;
    const response=await worker.fetch(new Request(ORIGIN+'/api/v1/drive-archive/recordings?date='+date+'&category='+category+'&text=1&limit=100',
      {headers:{cookie}}),{...env,DB:metered});
    assert.equal(response.status,200);
    const {items}= (await response.json()).data;
    assert.equal(items.length,count);
    for(const {id,transcript,recording_copy:copy} of items) {
      assert.equal(transcript,'原稿'+id);
      assert.equal(copy.transcript,'助理转写'+id);
      assert.equal(copy.summary,'助理总结'+id);
    }
    const stats=report('得到 '+count);
    assert.ok(stats.calls<=8&&stats.sql<=10&&stats.rows<=count*12+32);
  }
});

test('历史 500 条下连续分块回听只复核本条，撤销、冲突、重复来源与原声仍拒绝',async t=>{
  const {db,env,owner,metered,report}=await setup(t);
  env.DRIVE_ARCHIVE_AUDIO=JSON.stringify({haoduoyu:'root',client_id:'test',client_secret:'synthetic',refresh_token:'synthetic'});
  const real=globalThis.fetch;
  t.after(()=>{globalThis.fetch=real;});
  const sound=randomBytes(archiveAudioChunk*2+19),sha=digest(sound),play=randomUUID();
  const insert=(i,source=i,audio=digest('sample'+i))=>{
    const id=i===0?play:randomUUID(),file={id:'file'+i,name:'sample.mp3',playId:id,approvedSha256:audio};
    const body=JSON.stringify({key:sourceKey(owner,'s'+source),owner:digest(owner),status:'normal'});
    return db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,category,drive_path,body,audio_json,fingerprint,visibility)
      VALUES(?,'recording','haoduoyu','合成','03-历史录音',?,?,?,?,'hidden')`)
      .bind('history:'+id,roots.haoduoyu+'/03-历史录音/2020-02',body,JSON.stringify([file]),digest('row'+i));
  };
  await db.batch([insert(0,0,sha),...Array.from({length:39},(_,i)=>insert(i+1))]);
  for(let i=40;i<500;i+=40)await db.batch(Array.from({length:Math.min(40,500-i)},(_,j)=>insert(i+j)));
  const folder=(name,parent)=>({name,parents:[parent],trashed:false,mimeType:'application/vnd.google-apps.folder'});
  const nodes={root:folder(roots.haoduoyu,'top'),category:folder('03-历史录音','root'),month:folder('2020-02','category'),
    file0:{name:'sample.mp3',parents:['month'],trashed:false,mimeType:'audio/mpeg',size:String(sound.length),version:'1',
      sha256Checksum:sha,capabilities:{canDownload:true}}};
  let during;
  globalThis.fetch=async(url,init)=>{
    const u=new URL(url);
    if(u.pathname==='/token')return Response.json({access_token:'synthetic'});
    if(!u.searchParams.has('alt'))return Response.json(nodes[u.pathname.split('/').at(-1)]);
    const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(init.headers.Range),end=Math.min(Number(b),sound.length-1);
    await during?.();
    return new Response(sound.subarray(Number(a),end+1),{status:206,headers:{'Content-Range':'bytes '+a+'-'+end+'/'+sound.length}});
  };
  const client=await recordingClient(env),work=extra=>client.work({action:'audio',kind:'history',id:play,...extra},{...env,DB:metered});
  const plan=await work({});
  assert.equal(plan.segments?.length,1,plan.error);
  report('历史 500 条首次查重');
  const chunks=[];
  const args={segment:1,audio_hash:plan.audio_hash};
  for(let offset=0;offset!==null;){
    const result=await work({...args,offset});
    assert.ok(result.base64,result.error);
    chunks.push(Buffer.from(result.base64,'base64'));
    const stats=report('历史音频块 '+chunks.length);
    assert.ok(stats.calls<=30&&stats.sql<=35&&stats.rows<100);
    offset=result.next;
  }
  assert.equal(digest(Buffer.concat(chunks)),sha);
  await insert(501,0).run();
  assert.ok((await work(args)).error);
  await db.prepare("DELETE FROM matrix_drive_archive WHERE title='合成' AND fingerprint=?").bind(digest('row501')).run();
  await insert(502,502,sha).run();
  assert.ok((await work(args)).error);
  await db.prepare("DELETE FROM matrix_drive_archive WHERE title='合成' AND fingerprint=?").bind(digest('row502')).run();
  during=client.revoke;
  assert.ok((await work(args)).error);
});

test('碎碎念只查当页关联，往日 500 个版本不增加遍历，另一天改绑后只展示当前链接',async t=>{
  const {db,env,cookie,metered,report,owner}=await setup(t);
  const first=await savedRecordingNote(env,cookie,randomUUID());
  const second=await savedRecordingNote(env,cookie,randomUUID(),'未关联的第二条。');
  await first.save('edit','只有展开时才取的全文。');
  await db.prepare("UPDATE matrix_recordings SET business_day='2021-01-05' WHERE id=?").bind(first.target.id).run();
  const read=async()=>{
    const response=await worker.fetch(new Request(ORIGIN+'/api/v1/note-entries?category=life&date='+first.date,
      {headers:{cookie}}),{...env,DB:metered});
    assert.equal(response.status,200);
    const {entries}=(await response.json()).data;
    assert.ok(!JSON.stringify(entries).includes('只有展开'));
    return entries.filter(row=>row.recording_copies);
  };
  const [before]=await read();
  assert.equal(before.id,first.note_entry_id);
  assert.deepEqual(before.recording_copies,[first.target.id]);
  const base=report('碎碎念跨天，1 条有稿');
  const seed='recording-edition:site:'+randomUUID()+':';
  await db.prepare(`WITH RECURSIVE number(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM number WHERE i<500)
    INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at)
      SELECT ?,?||printf('%010d',i),?,'{}',200,? FROM number`)
    .bind('diary-input:'+owner,seed,digest('{}'),new Date().toISOString()).run();
  const path=ORIGIN+'/api/v1/recordings/'+first.target.id;
  const {version}=await db.prepare('SELECT version FROM matrix_recordings WHERE id=?').bind(first.target.id).first();
  const response=await worker.fetch(new Request(path,{method:'PATCH',headers:{cookie,Origin:ORIGIN,
    'Content-Type':'application/json','X-Public-Business':'1'},body:JSON.stringify({version,note_entry_id:second.note_entry_id})}),env);
  assert.equal(response.status,200);
  const linked=await read();
  assert.deepEqual(linked.map(item=>item.id),[second.note_entry_id]);
  assert.deepEqual(linked[0].recording_copies,[first.target.id]);
  const after=report('碎碎念跨天改绑，另有 500 个旧版本');
  assert.ok(after.rows<=base.rows+12&&after.calls===base.calls&&after.sql===base.sql);
});

test('旧库首次读碎碎念不创建录音表，功能开关不影响原文，正常建表并存稿后出现关联',async t=>{
  const {db}=await fixture(t,{migrationCount:33}),{bindings,cookie}=await privateDiary(db);
  const env={...bindings,DB:db,SITE_ORIGIN:ORIGIN,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',
    DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
  const date=new Date(Date.now()+8*3600000).toISOString().slice(0,10),stamp=new Date().toISOString();
  const id=randomUUID(),text='今天整理了一页读书笔记。';
  await db.prepare(`INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at)
    VALUES(?,?,'life',?,?,1,1,?,?)`).bind(env.DAILY_NOTES_OWNER_ID,id,date,text,stamp,stamp).run();
  const tables=async()=>(await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'matrix_recording%'").all()).results;
  const read=async(settings=env)=>{
    const response=await worker.fetch(new Request(ORIGIN+'/api/v1/note-entries?category=life&date='+date,{headers:{cookie}}),settings);
    assert.equal(response.status,200);
    const {entries}=(await response.json()).data;
    const first=entries.find(row=>row.id===id);
    assert.equal(first.text,text);
    assert.equal(first.recording_copies,undefined);
    return entries;
  };
  assert.deepEqual(await tables(),[]);
  const first=await read();
  assert.equal(first.length,1);
  assert.deepEqual(await read({...env,RECORDING_LIBRARY:'0'}),first);
  const client=await recordingClient(env);
  const list=(kind,settings=env)=>client.rpc('list_recording_library',{kind},settings);
  const empty=await list('site');
  assert.deepEqual(empty.items,[],empty.error);
  assert.equal(empty.next,null);
  assert.deepEqual((await client.work({action:'list',kind:'site',mode:'note'})).items,[]);
  assert.ok((await list('site',{...env,RECORDING_LIBRARY:'0'})).error);
  assert.ok((await list('site',{...env,DIARY_PAGE:'0'})).error);
  const revoked=await recordingClient(env);
  await revoked.revoke();
  assert.equal((await revoked.rpc('list_recording_library',{kind:'site'})).error,'revoked');
  assert.deepEqual(await tables(),[]);
  // 归档可以已经存在，本站录音表仍未初始化。保留可见的得到条目，隐藏的和未核对关联的站内归档不得混入。
  const schema=await readFile(new URL('../drizzle/0034_drive_archive.sql',import.meta.url),'utf8');
  for(const sql of schema.split('--> statement-breakpoint'))await db.prepare(sql.trim()).run();
  for(const [key,source,visibility] of [['visible','dedao','public'],['hidden','dedao','hidden'],['unlinked','haoduoyu','public']])
    await db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,date,category,drive_path,transcript,audio_json,fingerprint,visibility)
      VALUES(?,'recording',?,?,?,'01-语音速记',?,?,'[]',?,?)`)
      .bind(key,source,key,date,roots[source]+'/01-语音速记/2025-09/'+key,'合成归档'+key,digest(key),visibility).run();
  const archive=async suffix=>{
    const response=await worker.fetch(new Request(ORIGIN+'/api/v1/drive-archive/recordings'+suffix,{headers:{cookie}}),env);
    assert.equal(response.status,200);
    return (await response.json()).data;
  };
  const visible=async()=>{
    assert.deepEqual((await list('dedao')).items.map(row=>row.id),['visible']);
    assert.deepEqual((await archive('?date='+date+'&text=1')).items.map(row=>row.id),['visible']);
    assert.deepEqual((await archive('?source=haoduoyu')).items,[]);
    assert.deepEqual((await archive('/days')).days,[[date,1]]);
    assert.equal((await archive('/visible')).transcript,'合成归档visible');
  };
  await visible();
  assert.deepEqual((await list('site')).items,[]);
  assert.deepEqual(await tables(),[]);
  const note=await savedRecordingNote(env,cookie,randomUUID());
  assert.ok((await tables()).some(row=>row.name==='matrix_recordings'));
  await note.save('edit','另存的合成稿。');
  const saved=await list('site');
  assert.deepEqual(saved.items.map(row=>[row.id,row.has_copy]),[[note.target.id,true]]);
  await visible();
  assert.deepEqual((await read()).find(row=>row.id===note.note_entry_id).recording_copies,[note.target.id]);
  assert.ok((await read({...env,RECORDING_LIBRARY:'0'})).every(row=>!row.recording_copies));
});

test('碎碎念可选关联只跳过确实没建的录音表，其余错误继续交给原来的处理流程',async()=>{
  const rows=[{id:randomUUID(),date:'2025-09-17'}],owner=randomUUID();
  for(const [message,present] of [['D1 busy',false],['no such table: matrix_idempotency',false],
    ['no such table: matrix_recordings_backup',false],['no such table: matrix_recordings',true]]) {
    const failure=new Error(message);
    await assert.rejects(linkedNoteCopies({all:async()=>{throw failure;},get:async()=>present},owner,rows),e=>e===failure);
  }
});
