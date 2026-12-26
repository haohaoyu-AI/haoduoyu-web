import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {getRecordingAudio} from '../scripts/mcp-recording-audio.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture,ORIGIN} from './harness.mjs';
import {privateDiary} from './private-diary.mjs';
import {recordingClient} from './mcp-recording-client.mjs';
import {audioStoreFor} from '../src/recording-audio.mjs';
import {digest} from '../src/security.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';
import {roots} from '../shared/drive-archive.mjs';
import {recordingCopy} from '../web/recording-copy.mjs';
const date='2026-01-02';
async function setup(t) {
  const {db}=await fixture(t),{bindings,cookie}=await privateDiary(db),owner=bindings.DAILY_NOTES_OWNER_ID;
  const env={...bindings,DB:db,SITE_ORIGIN:ORIGIN,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',
    DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex'),RECORDING_AUDIO:db};
  const get=async path=>{
    const response=await worker.fetch(new Request(ORIGIN+'/api/v1'+path,{headers:{cookie}}),env);
    assert.equal(response.status,200);
    return (await response.json()).data;
  };
  const add=async(mode,transcript)=>{
    const id=randomUUID();
    await db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,business_day,day_basis,status,transcript,
      audio_store,audio_type,drive_state,version,created_at,updated_at)
      VALUES(?,?,?,'web','合成录音',?,?,?,?,?,'buffer','audio/wav','pending',1,123,123)`)
      .bind(id,owner,mode,Date.parse(date),date,'recording','done',transcript).run();
    return {kind:'site',id};
  };
  const old=await recordingClient(env),other=await recordingClient(env,['mcp','owner:'+owner]);
  return {env,get,add,old,other,db,owner};
}
test('站内长稿分段、冲突、重听原声、重转写、全文改稿、短日记首次总结与重做、找回和隔离备份',async t=>{
  const {env,get,add,old,other,db,owner}=await setup(t);
  const original='甲'.repeat(31999)+'🐟后续。'.repeat(26000);
  const target=await add('long',original),short=await add('diary','出发。'),note=await add('note','短句。');
  const sound=randomBytes(524295),small=randomBytes(61);
  for(const [i,bytes] of [sound,small].entries()){
    const key=target.id+':'+(i+1)+':'+digest(bytes);
    await audioStoreFor(env).put(key,bytes);
    await db.prepare("INSERT INTO matrix_recording_segments(recording_id,seq,audio_key,bytes,status) VALUES(?,?,?,?,'done')")
      .bind(target.id,i+1,key,bytes.length).run();
  }
  const list=await old.rpc('list_recording_library',{kind:'site'});
  assert.equal(list.items.length,3);
  assert.ok(list.items.some(item=>item.id===note.id));
  assert.ok(!JSON.stringify(list).includes('出发'));
  assert.equal((await old.work({action:'list',kind:'site',mode:'diary'})).items[0].id,short.id);
  const page=await old.rpc('read_recording_text',{...target,limit:32000});
  assert.equal(page.next,31999,page.error);
  let full=page.text,cursor=page.next;
  while(cursor!==null) {
    const part=await other.work({...target,action:'read',offset:cursor,limit:40000,expected_hash:page.content_hash});
    assert.ok(!part.error,part.error);
    full+=part.text;cursor=part.next;
  }
  assert.ok(full===original);
  const plan=await old.rpc('read_recording_audio',target);
  assert.equal(plan.segments.length,2);
  const selection={...target,segment:1,audio_hash:plan.audio_hash};
  const chunk=await old.rpc('read_recording_audio',selection);
  assert.equal(chunk.next,524288,chunk.error);
  const last=await old.work({...selection,action:'audio',offset:chunk.next});
  assert.equal(last.next,null);
  assert.equal(digest(Buffer.concat([chunk,last].map(r=>Buffer.from(r.base64,'base64')))),digest(sound));
  const scratch=await mkdtemp(join(tmpdir(),'recording-work-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const dest=join(scratch,'segments');
  const download=args=>old.rpc('read_recording_audio',args);
  assert.equal((await getRecordingAudio(target,dest,download)).segments,2);
  assert.ok((await readFile(join(dest,'segment-1.wav'))).equals(sound));
  await assert.rejects(getRecordingAudio(target,dest,download));
  const native=await old.rpc('read_recording_audio',{...selection,segment:2,native:true});
  assert.equal(native.audio.type,'audio');
  assert.equal(native.audio.data,small.toString('base64'));
  assert.ok((await old.rpc('read_recording_audio',{...selection,native:true})).error);
  for(const bad of [{id:short.id},{offset:27},{file_id:'other'},{audio_hash:digest('other')},{segment:3}])
    assert.ok((await old.work({action:'audio',...selection,...bad})).error);
  const save={...target,action:'save',operation:'retranscribe',expected_hash:page.content_hash,save_id:randomUUID(),audio_hash:plan.audio_hash};
  const piece='合成的重听稿。'.repeat(5000);
  assert.ok((await old.work({...save,text:'甲'.repeat(40001)})).error);
  assert.ok((await old.work({...save,part:2,text:piece,final:true})).error);
  const first={...save,part:1,text:piece,final:false};
  assert.equal((await old.work(first)).committed,false);
  assert.equal((await old.work(first)).staged,1);
  assert.ok((await old.work({...save,text:'不应跳过分段合并'})).error);
  assert.ok((await old.work({...first,text:'不同'})).error);
  assert.equal((await old.work({...target,action:'read'})).head,0);
  const second={...save,part:2,text:piece,final:false};
  assert.equal((await old.work(second)).staged,2);
  const final={...save,part:3,text:piece,final:true};
  assert.ok((await other.work(final)).error);
  const result=await old.work(final);
  assert.equal(result.revision,1,result.error);
  assert.equal((await old.work(final)).replayed,true);
  assert.ok((await old.work({...final,text:'误传'})).error);
  assert.ok((await old.work({...target,action:'read',offset:1,expected_hash:page.content_hash})).error);
  const edited={...target,operation:'edit',text:'新版🐟',expected_hash:result.content_hash,save_id:randomUUID()};
  const done=await other.rpc('save_recording_text',edited);
  assert.equal(done.revision,2,done.error);
  assert.ok((await old.rpc('save_recording_text',{...edited,save_id:randomUUID()})).error);
  const live=await get('/recordings/'+target.id);
  assert.equal(live.recording_copy.transcript,edited.text);
  assert.ok(live.transcript===original);
  assert.equal(live.version,1);
  assert.equal((await old.work({...target,action:'read',revision:'source'})).text,original.slice(0,12000));
  const history=await old.rpc('list_recording_versions',target);
  assert.deepEqual(history.items.map(r=>r.revision),[2,1,0]);
  assert.equal((await old.rpc('read_recording_text',{...target,revision:1})).length,piece.length*3);
  const restored=await old.rpc('restore_recording_version',{...target,revision:0,expected_hash:done.content_hash,save_id:randomUUID()});
  assert.equal(restored.revision,3,restored.error);
  assert.ok((await get('/recordings/'+target.id)).recording_copy.transcript===original);
  const shortRead=await other.rpc('read_recording_text',short);
  const summary={...short,operation:'summary',text:'合成总结',expected_hash:shortRead.content_hash,save_id:randomUUID()};
  const initial=await other.rpc('save_recording_text',summary);
  assert.equal(initial.revision,1,initial.error);
  const next=await old.rpc('save_recording_text',{...summary,text:'总结二',expected_hash:initial.content_hash,save_id:randomUUID()});
  assert.equal(next.revision,2,next.error);
  assert.equal((await get('/recordings/'+short.id)).recording_copy.summary,'总结二');
  assert.equal((await other.work({...short,action:'read',field:'summary',revision:1})).text,'合成总结');
  assert.equal((await db.prepare('SELECT count(*) AS n FROM matrix_drive_archive').first()).n,0);
  const backup=await exportBackup(db,{todoUserId:owner});
  assert.ok(backup.data.tables.idempotency.some(row=>row.key.startsWith('recording-edition:')));
  assert.ok(!JSON.stringify(backup).includes(sound.toString('base64').slice(0,100)));
  const fresh=await fixture(t,{bootstrap:false});
  await restoreIntoEmptyDatabase(fresh.db,backup,{allowEmptyRestore:true});
  const restoredClient=await recordingClient({...env,DB:fresh.db});
  assert.equal((await restoredClient.work({...target,action:'read',revision:2})).text,edited.text);
  const same=await old.rpc('read_recording_text',note);
  const race=await Promise.all([old,other].map((client,i)=>client.rpc('save_recording_text',{
    ...note,save_id:randomUUID(),expected_hash:same.content_hash,operation:'edit',text:'并发稿'+i
  })));
  assert.equal(race.filter(r=>r.committed).length,1);
  assert.equal(race.filter(r=>r.error?.includes('RECORDING_CHANGED')).length,1);
  assert.equal((await old.rpc('read_recording_text',note)).head,1);
  await old.revoke();
  assert.equal((await old.rpc('read_recording_audio',selection)).error,'revoked');
  assert.equal((await other.rpc('read_recording_text',short)).text,'出发。');
  await db.prepare('UPDATE matrix_recordings SET deleted_at=? WHERE id=?').bind(Date.now(),target.id).run();
  for(const action of ['read','audio','history'])assert.ok((await other.work({...target,action})).error);
  assert.ok((await other.work({...short,action:'read'},{...env,DIARY_PAGE:'0'})).error);
  assert.ok((await other.work({...short,action:'read'},{...env,MEMOS_OWNER_ID:randomUUID()})).error);
});
test('得到重导时保留网站助理稿与云盘原件，来源冲突须显式复核，撤下即不可读',async t=>{
  const {env,get,old,db}=await setup(t);
  const target={kind:'dedao',id:'dedao-demo'};
  const importRow=async(transcript,previous=null,settings=env,folder=target.id)=>{
    const item={kind:'recording',id:folder,source:'dedao',date,weekday:null,title:'合成速记',score:null,body:null,
      category:'01-语音速记',duration_ms:120000,transcript,organized:'得到原总结',drive_path:roots.dedao+'/01-语音速记/2026-01/'+folder,
      audio:[],fingerprint:digest(transcript),previous};
    const response=await worker.fetch(new Request(ORIGIN+'/api/v1/drive-archive/sync/v2',{method:'POST',headers:{
      'Content-Type':'application/json','X-Archive-Audio-Version':'2',Authorization:'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN},
      body:JSON.stringify({items:[item]})}),settings);
    assert.equal(response.status,200);
  };
  await importRow('旧来源');
  const list=await old.work({kind:'dedao',action:'list'});
  assert.equal(list.items[0].id,target.id);
  const base=await old.work({...target,action:'read'});
  const save={...target,action:'save',operation:'edit',text:'全文校对',save_id:randomUUID(),expected_hash:base.content_hash};
  const copy=await old.work(save);
  assert.equal(copy.revision,1,copy.error);
  assert.equal((await get('/drive-archive/recordings?date='+date+'&text=1')).items[0].recording_copy.transcript,save.text);
  await importRow('新来源',digest('旧来源'));
  const view=await get('/drive-archive/recordings/'+target.id);
  assert.equal(view.recording_copy.source_changed,true);
  assert.equal(view.recording_copy.transcript,save.text);
  assert.equal(view.transcript,'新来源');
  const latest=await old.work({...target,action:'read'});
  const summary={...save,operation:'summary',save_id:randomUUID(),text:'短总结'};
  assert.ok((await old.work({...summary,expected_hash:copy.content_hash})).error);
  assert.ok((await old.work({...summary,expected_hash:latest.content_hash})).error);
  assert.equal((await old.work({...summary,expected_hash:latest.content_hash,accept_source_change:true})).revision,2);
  assert.equal((await old.work({...target,action:'read',revision:0})).text,'旧来源');
  const backup=await exportBackup(db,{todoUserId:env.DAILY_NOTES_OWNER_ID,workspaceOwner:true});
  const {db:fresh}=await fixture(t,{bootstrap:false});
  await restoreIntoEmptyDatabase(fresh,backup,{allowEmptyRestore:true});
  const settings={...env,DB:fresh},client=await recordingClient(settings);
  await importRow('新来源',null,settings);
  await importRow('新来源',null,settings,'different-folder');
  assert.equal((await client.work({...target,action:'read'})).text,'全文校对');
  assert.equal((await client.work({...target,action:'read',field:'summary'})).text,'短总结');
  assert.equal((await client.work({...target,action:'read',revision:0})).text,'旧来源');
  assert.equal((await client.work({...target,id:'different-folder',action:'read'})).head,0);
  await db.prepare("UPDATE matrix_drive_archive SET visibility='hidden' WHERE id=?").bind(target.id).run();
  assert.ok((await old.work({...target,action:'read'})).error);
  assert.equal((await old.work({action:'list',kind:'dedao'})).items.length,0);
});
test('网页按纯文本展示，助理稿不运行来源中的标记',()=>{
  const html=recordingCopy({revision:2,transcript:'<b>转写</b>',summary:'<script>示例</script>',summary_outdated:true});
  assert.match(html,/助理稿.*|待核对/);
  assert.ok(html.includes('&lt;script&gt;')&&!html.includes('<script>')&&!html.includes('<b>'));
});
test('得到原声只读已放行段，取声途中撤回权限或连接均拒绝交付',async t=>{
  const {env,old,db,other}=await setup(t);
  env.DRIVE_ARCHIVE_AUDIO=JSON.stringify({dedao:'root',client_id:'demo',client_secret:'fake',refresh_token:'synthetic'});
  const target={kind:'dedao',id:'demo'},sound=randomBytes(93);
  const file={id:'sound',name:'音频.mp3',state:'approved',playId:randomUUID(),md5:'1'.repeat(32),approvedSha256:digest(sound)};
  await db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,date,category,drive_path,transcript,audio_json,fingerprint,visibility)
    VALUES('demo','recording','dedao','合成',?,'01-语音速记',?,'合成原件',?,?,'public')`)
    .bind(date,roots.dedao+'/01-语音速记/2026-01/demo',JSON.stringify([file]),digest('first')).run();
  const folder=(name,parent)=>({name,parents:[parent],trashed:false,mimeType:'application/vnd.google-apps.folder'});
  const nodes={root:folder(roots.dedao,'top'),category:folder('01-语音速记','root'),month:folder('2026-01','category'),
    demo:folder('demo','month'),sound:{name:file.name,parents:['demo'],trashed:false,mimeType:'audio/mpeg',size:String(sound.length),
      version:'1',sha256Checksum:digest(sound),capabilities:{canDownload:true}}};
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  let during=null;
  globalThis.fetch=async(url,init)=>{
    const u=new URL(url);
    if(u.pathname==='/token')return Response.json({access_token:'synthetic'});
    assert.ok(!init.method||init.method==='GET');
    if(!u.searchParams.has('alt'))return Response.json(nodes[u.pathname.split('/').at(-1)]);
    await during?.();
    return new Response(sound,{status:206,headers:{'Content-Range':'bytes 0-92/93'}});
  };
  const plan=await old.work({...target,action:'audio'});
  const req={...target,action:'audio',audio_hash:plan.audio_hash,segment:1};
  const good=await old.work(req);
  assert.equal(good.chunk_sha256,digest(sound),good.error);
  await db.prepare("UPDATE matrix_drive_archive SET audio_json=? WHERE id='demo'")
    .bind(JSON.stringify([file,{state:'held'}])).run();
  const partial=await old.work({...target,action:'audio'});
  assert.equal(partial.partial,true);
  assert.equal(partial.segments.length,1);
  const baseline=await old.work({...target,action:'read'});
  assert.ok((await old.work({...target,action:'save',operation:'retranscribe',text:'不完整',
    save_id:randomUUID(),expected_hash:baseline.content_hash,audio_hash:partial.audio_hash})).error);
  await db.prepare("UPDATE matrix_drive_archive SET audio_json=? WHERE id='demo'").bind(JSON.stringify([file])).run();
  during=old.revoke;
  assert.ok((await old.work(req)).error);
  during=()=>db.prepare("UPDATE matrix_drive_archive SET audio_json='[]' WHERE id='demo'").run();
  assert.ok((await other.work(req)).error);
  assert.equal((await other.work({...target,action:'audio'})).segments.length,0);
});

test('已存随手记从碎碎念和录音库发现，大小写和混合大小写按原样读、取声、保存总结并找回',async t=>{
  const {savedRecordingNote}=await import('./mcp-recording-client.mjs');
  const {env,db,get,owner}=await setup(t),{cookie}=await privateDiary(db,owner);
  const same='ab10dace-1020-4abc-8fed-0123456789ab';
  const notes=[];
  for(const [i,id] of [same.toUpperCase(),'Ab'+same.slice(2),same].entries()){
    const linked=await savedRecordingNote(env,cookie,id,'原句'+i);
    notes.push(linked);
    if(i===2)continue;
    const {client,target,save}=linked;
    const listed=(await client.work({action:'list',kind:'site',mode:'note'})).items.find(row=>row.id===id);
    assert.equal(listed.id,id);
    const bytes=randomBytes(53),key=id+':1:'+digest(bytes);
    await db.prepare("UPDATE matrix_recordings SET audio_store='buffer',audio_bytes=?,audio_type='audio/wav' WHERE id=?").bind(bytes.length,id).run();
    await db.prepare("INSERT INTO matrix_recording_segments(recording_id,seq,audio_key,bytes,status) VALUES(?,1,?,?,'done')")
      .bind(id,key,bytes.length).run();
    await audioStoreFor(env).put(key,bytes);
    const read=await client.rpc('read_recording_text',{kind:listed.kind,id:listed.id});
    assert.equal(read.text,'原句'+i,read.error);
    const plan=await client.rpc('read_recording_audio',target);
    assert.equal((await client.rpc('read_recording_audio',{...target,audio_hash:plan.audio_hash,segment:1})).chunk_sha256,digest(bytes));
    assert.ok((await client.work({...target,action:'save',operation:'edit',text:'拒绝',save_id:same.toUpperCase(),expected_hash:read.content_hash})).error);
    await save('edit','合成改稿'+i);
    await save('summary','总结'+i);
    const latest=await save('edit','另一份稿');
    assert.equal((await client.work({...target,action:'restore',revision:2,save_id:randomUUID(),expected_hash:latest.content_hash})).revision,4);
    assert.equal((await client.work({...target,action:'read'})).text,'合成改稿'+i);
  }
  const library=(await get('/recordings')).days.flatMap(day=>day.items);
  const page=(await get('/note-entries?category=life&date='+notes[0].date)).entries;
  assert.equal(page.length,3);
  assert.equal(library.length,3);
  for(const [i,{target,note_entry_id}] of notes.entries()){
    const row=library.find(r=>r.id===target.id),note=page.find(n=>n.id===note_entry_id);
    assert.equal(!!row.has_recording_copy,i<2);
    assert.equal(row.recording_copy,undefined);
    assert.deepEqual(note.recording_copies,i<2?[target.id]:undefined);
    assert.equal(note.text,'原句'+i);
    const detail=await get('/recordings/'+target.id);
    assert.equal(detail.recording_copy?.summary,i<2?'总结'+i:undefined);
    assert.equal(detail.transcript,'原句'+i);
  }
  assert.ok(!JSON.stringify(page).includes('合成改稿'));
  await db.prepare('UPDATE matrix_recordings SET deleted_at=? WHERE id=?').bind(Date.now(),same.toUpperCase()).run();
  const refreshed=(await get('/note-entries?category=life&date='+notes[0].date)).entries;
  assert.equal(refreshed.find(row=>row.id===notes[0].note_entry_id).recording_copies,undefined);
});

test('站内已归档分段按原序号取声，首次漏首、中、尾段、重号、错配、旧档、提交前变化都不接受完整转写',async t=>{
  const {env,db,old,add}=await setup(t);
  const target=await add('long','合成原文'),dir=roots.haoduoyu+'/02-长录音/2026-01/demo';
  env.DRIVE_ARCHIVE_AUDIO=JSON.stringify({haoduoyu:'root',client_id:'demo',client_secret:'fake',refresh_token:'synthetic'});
  const bytes=[null,randomBytes(31),randomBytes(32),randomBytes(33)];
  const file=n=>({id:'file'+n,name:'音频-0'+n+'.wav',md5:String(n).repeat(32)});
  const approved=n=>({...file(n),state:'approved',approvedSha256:digest(bytes[n]),playId:randomUUID()});
  await db.prepare("UPDATE matrix_recordings SET drive_state='done',audio_store='drive',audio_bytes=96,drive_path=? WHERE id=?")
    .bind(dir,target.id).run();
  for(const n of [1,2,3])await db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,audio_key,bytes,status)
    VALUES(?,?,?,?,'done')`).bind(target.id,n,target.id+':'+n+':'+digest(bytes[n]),bytes[n].length).run();
  const call=async body=>{
    const path=ORIGIN+'/api/v1/drive-archive/sync'+(body?'/v2':'?media=1');
    const response=await worker.fetch(new Request(path,{headers:{Authorization:'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN,
      'Content-Type':'application/json','X-Archive-Audio-Version':'2'},...(body?{method:'POST',body:JSON.stringify(body)}:{})}),env);
    const result=await response.json();
    assert.equal(response.status,200,result.error?.message);
    return result.data;
  };
  const entry={kind:'recording',id:'demo',source:'haoduoyu',date,title:'合成',category:'02-长录音',duration_ms:9000,
    transcript:'合成原文',organized:null,drive_path:dir,previous:null,fingerprint:digest('first'),audio:[file(2),file(3)],
    site_recording:{id:target.id,source:'web',mode:'long'}};
  await call({items:[entry]});
  const {version}= (await call()).items[0];
  await call({action:'audio-approve',items:[{id:'demo',version,audio:[2,3].map(n=>({id:file(n).id,md5:file(n).md5,sha256:digest(bytes[n])}))}]});
  const folder=(name,parent)=>({name,parents:[parent],trashed:false,mimeType:'application/vnd.google-apps.folder'});
  const nodes={root:folder(roots.haoduoyu,'top'),category:folder('02-长录音','root'),month:folder('2026-01','category'),demo:folder('demo','month')};
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  globalThis.fetch=async url=>{
    const u=new URL(url);
    if(u.pathname==='/token')return Response.json({access_token:'synthetic'});
    const id=u.pathname.split('/').at(-1);
    if(nodes[id])return Response.json(nodes[id]);
    const n=Number(id.slice(4)),sound=bytes[n];
    if(!u.searchParams.has('alt'))return Response.json({name:file(n).name,parents:['demo'],trashed:false,mimeType:'audio/wav',
      size:String(sound.length),version:'1',sha256Checksum:digest(sound),capabilities:{canDownload:true}});
    return new Response(sound,{status:206,headers:{'Content-Range':'bytes 0-'+(sound.length-1)+'/'+sound.length}});
  };
  const plan=()=>old.work({...target,action:'audio'});
  const chunk=(audio_hash,segment)=>old.work({...target,action:'audio',segment,audio_hash});
  const read=()=>old.work({...target,action:'read'});
  const save=async (audio_hash,expected_hash)=>old.work({...target,action:'save',save_id:randomUUID(),
    text:'重听后完整转写',operation:'retranscribe',audio_hash,expected_hash:expected_hash??(await read()).content_hash});
  const replace=files=>db.prepare("UPDATE matrix_drive_archive SET audio_json=? WHERE id='demo'").bind(JSON.stringify(files)).run();
  const first=await plan();
  assert.equal(first.partial,true,first.error);
  assert.deepEqual(first.segments.map(s=>s.segment),[2,3]);
  assert.ok((await chunk(first.audio_hash,1)).error);
  assert.equal((await chunk(first.audio_hash,2)).chunk_sha256,digest(bytes[2]));
  assert.ok((await save(first.audio_hash)).error);
  const a=approved(1),b=approved(2),c=approved(3);
  await replace([c,b,a]);
  const reversed=await plan();
  assert.equal(reversed.partial,false,reversed.error);
  assert.deepEqual(reversed.segments.map(s=>s.sha256),bytes.slice(1).map(digest));
  for(const n of [1,2,3])assert.equal((await chunk(reversed.audio_hash,n)).chunk_sha256,digest(bytes[n]));
  assert.equal((await save(reversed.audio_hash)).revision,1);
  const head=await read();
  for(const [files,expected] of [
    [[a,c],[1,3]],[[a,b],[1,2]],[[b,b,c],[3]],[[a,{...b,id:a.id},c],[3]],
    [[a,{...b,approvedSha256:digest(bytes[3])},c],[1,3]],[[a,{...b,state:'held'},c],[1,3]]
  ]) {
    await replace(files);
    const part=await plan();
    assert.equal(part.partial,true);
    assert.deepEqual(part.segments.map(s=>s.segment),expected);
    assert.ok((await save(part.audio_hash)).error);
  }
  assert.ok((await save(reversed.audio_hash,head.content_hash)).error);
  await replace([a,b,c]);
  const sorted=await plan();
  assert.equal(sorted.partial,false);
  assert.equal(sorted.audio_hash,reversed.audio_hash);
  await db.prepare("UPDATE matrix_recording_segments SET audio_key=? WHERE recording_id=? AND seq=2").bind(target.id+':2',target.id).run();
  const legacy=await plan();
  assert.equal(legacy.partial,true);
  assert.equal((await chunk(legacy.audio_hash,2)).chunk_sha256,digest(bytes[2]));
  assert.ok((await save(legacy.audio_hash)).error);
  assert.ok((await save(sorted.audio_hash)).error);
  assert.equal((await read()).head,1);
  assert.equal((await old.work({...target,action:'read',revision:0})).text,'合成原文');
});
