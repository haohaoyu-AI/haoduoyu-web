import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import worker from '../dist/server/index.js';
import {mkdtemp,readFile,stat,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {localReview} from '../scripts/drive-archive-review.mjs';
import {roots,sensitiveTypes,inputRisks} from '../shared/drive-archive.mjs';
import {fixture,applyFixtureMigrations} from './harness.mjs';
import {exportBackup} from '../src/backup.mjs';
import {stable} from '../src/security.mjs';
import {restoredTablesForFormat} from '../scripts/migration-inventory.mjs';
import {apiClient,synchronize} from '../scripts/drive-archive-sync.mjs';
import {inventory,materialize} from '../scripts/drive-archive-files.mjs';
import {playArchiveAudio} from '../src/drive-archive-audio.mjs';

const folder=(ID,Path)=>({Path,Name:Path.split('/').at(-1),ID,IsDir:true});
function file(id,path,text) {
  const bytes=Buffer.from(text);
  return {...folder(id,path),IsDir:false,bytes,Size:bytes.length,Hashes:{md5:createHash('md5').update(bytes).digest('hex')}};
}
const read=f=>f.bytes;
const dir='01-语音速记/2020-01/2020-01-03_海浪_000001';
const raw='\uFEFF# 测试\r\n  第一行\r\n海风  \n\n![[旧资料/春游.note.pdf]]\n[原件](../originals/春游.note)\n';
const sidecar=info=>'# 本条说明\n\n```json\n'+JSON.stringify(info)+'\n```\n';

test('0034 建表和归档副本内容均不改变 v22 备份表清单与校验规则',async t=>{
  const {db}=await fixture(t,{migrationCount:34});
  const {id:todoUserId}=await db.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const before=await exportBackup(db,{todoUserId});
  assert.equal(before.data.format,'haoduoyu-matrix-d1-v22');
  assert.deepEqual(Object.keys(before.data.tables).sort(),[...restoredTablesForFormat(before.data.format)].sort());
  assert.equal(await db.prepare("SELECT name FROM sqlite_schema WHERE name='matrix_drive_archive'").first(),null);
  await applyFixtureMigrations(db);
  await db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,body,drive_path,audio_json,fingerprint)
    VALUES('d1','diary','obsidian','仿真标题','仿真内容','仿真目录','[]','demo')`).run();
  const after=await exportBackup(db,{todoUserId});
  assert.deepEqual(after.data,{...before.data,exported_at:after.data.exported_at});
  for(const {data,sha256} of [before,after]) {
    assert.equal(Object.hasOwn(data.tables,'drive_archive'),false);
    assert.equal(sha256,createHash('sha256').update(JSON.stringify(stable(data))).digest('hex'));
  }
});

const sha256=value=>createHash('sha256').update(value).digest('hex');
const siteOrigin='https://synthetic.invalid';
function linkedSite(db,owner) {
  const token=randomBytes(32).toString('hex');
  const env={DB:db,SITE_ORIGIN:siteOrigin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',
    PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_PUBLIC_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token};
  const send=(url,init)=>worker.fetch(new Request(new URL(url,siteOrigin),init),env);
  return {send,env,api:apiClient(siteOrigin,token,send)};
}
async function original(db,owner,key,state='done') {
  const id=randomUUID(),path=dir+'_'+key;
  await db.prepare("INSERT INTO matrix_recordings(id,user_id,mode,source,status,drive_state) VALUES(?,?,'diary','web','done',?)")
    .bind(id,owner,state).run();
  return {id,files:[folder(key,path),file(key+'audio',path+'/音频.mp3','demo'),
    file(key+'text',path+'/语音转文字.md','模拟转写'),file(key+'info',path+'/本条说明.md',
      sidecar({note_id:id,mode:'diary',source:'web',note_type:'audio',classification:'01-语音速记',duration_ms:123}))]};
}

test('按归属导出只含本人的两种录音回执，全量导出仍保留两人的完整回执',async t=>{
  const {db,request}=await fixture(t);
  const first=(await db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id,second=randomUUID();
  await db.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) SELECT ?,?,password_hash,created_at FROM matrix_users WHERE id=?')
    .bind(second,'synthetic-second',first).run();
  const users=[];
  for(const [owner,key] of [[first,'folderA'],[second,'folderB']]) {
    const {api}=linkedSite(db,owner),{id,files}=await original(db,owner,key);
    const [entry]=inventory('haoduoyu',files);
    await api(null,JSON.stringify({items:[await materialize(entry,null,read)]}));
    const token=randomBytes(32).toString('hex');
    await db.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
      .bind(sha256(token),owner,new Date(Date.now()+3600000).toISOString()).run();
    users.push({key,id,session:{cookie:'matrix_session='+token}});
  }
  const receipts=(await db.prepare('SELECT actor,key,request_hash,response_json,status,created_at FROM matrix_idempotency ORDER BY rowid').all()).results;
  const linked=rows=>rows.filter(row=>['recording-archive-site','recording-archive-folder'].includes(row.actor));
  assert.equal(linked(receipts).length,4);
  assert.deepEqual((await exportBackup(db)).data.tables.idempotency,receipts);
  for(const {id,key,session} of users) {
    const result=await request('/api/v1/backup',{session});
    assert.equal(result.status,200);
    const {recordings,idempotency}=result.data.data.tables;
    assert.deepEqual(recordings.map(row=>row.id),[id]);
    const expected=receipts.filter(row=>row.actor==='recording-archive-site'&&row.key===sha256('recording:'+id)||
      row.actor==='recording-archive-folder'&&row.key===key);
    assert.equal(expected.length,2);
    assert.deepEqual(linked(idempotency),expected);
  }
});

test('混批只跳过等待验收的录音，本轮报错，下轮补齐；找回待验和缺原行均不可展示或核准',async t=>{
  const {db}=await fixture(t);
  const {id:owner}=await db.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const {send,env,api}=linkedSite(db,owner);
  const ready=await original(db,owner,'ready'),waiting=await original(db,owner,'waiting','pending');
  const rows=[...ready.files,...waiting.files],reports=[],batches=[];
  const run=()=>synchronize({mode:'hourly',apply:true,scanSource:()=>rows,
    stage:async(source,entries,visit)=>visit(read,()=>123),log:row=>{if(row.source)reports.push(row);},
    api:(after,body)=>{
      if(body)batches.push(JSON.parse(body).items.map(item=>item.id));
      return api(after,body);
    }});
  const recorded='/api/v1/drive-archive/recordings';
  const visible=async()=>((await (await send(recorded+'?q=模拟转写')).json()).data.items.map(row=>row.id)).sort();
  const setDrive=state=>db.prepare('UPDATE matrix_recordings SET drive_state=? WHERE id=?').bind(state,waiting.id).run();
  await assert.rejects(run(),{message:'录音归属待核 0，等待验收 1，请复核本轮结果'});
  assert.deepEqual(batches,[['ready','waiting'],['ready']]);
  assert.deepEqual(await visible(),['ready']);
  await setDrive('done');
  await run();
  await run();
  assert.deepEqual(reports.map(r=>[r.written,r.waiting,r.conflicts]),[[1,1,0],[1,0,0],[0,0,0]]);
  assert.deepEqual(await visible(),['ready','waiting']);
  const review=async(action,key)=>{
    const {id,version,audio}=(await api(null,null,true)).items.find(row=>row.id===key);
    return api(null,JSON.stringify({action,items:[{id,version,audio:audio.map(({id,md5})=>({id,md5,sha256:sha256('demo')}))}]}));
  };
  env.DRIVE_ARCHIVE_AUDIO=JSON.stringify({haoduoyu:'root',client_id:'offline',client_secret:'synthetic',refresh_token:'synthetic'});
  await review('audio-approve','waiting');
  const detail=recorded+'/waiting';
  const oldUrl=(await (await send(detail)).json()).data.audio[0].url;
  delete env.DRIVE_ARCHIVE_AUDIO;
  await setDrive('pending');
  const headers={Origin:siteOrigin,'X-Public-Business':'1','Content-Type':'application/json'};
  const path='/api/v1/recordings/'+waiting.id;
  assert.equal((await send(path,{method:'DELETE',headers,body:JSON.stringify({version:0})})).status,200);
  assert.equal((await send(oldUrl)).status,404);
  assert.equal((await send(path+'/restore',{method:'POST',headers})).status,200);
  // 即使原行后来显示已搬完，未由验收入口解除的 202 也不能被绕过。
  await setDrive('done');
  const state=await db.prepare("SELECT status FROM matrix_idempotency WHERE actor='recording-archive-site' AND key=?")
    .bind(sha256('recording:'+waiting.id)).first();
  assert.equal(state.status,202);
  await db.prepare('DELETE FROM matrix_recordings WHERE id=?').bind(ready.id).run();
  assert.deepEqual(await visible(),[]);
  for(const url of [oldUrl,detail,recorded+'/ready'])assert.equal((await send(url)).status,404);
  assert.deepEqual((await api(null,null,true)).eligible,[]);
  assert.equal((await review('audio-revoke','waiting')).written,1);
  await assert.rejects(review('audio-reauthorize','waiting'),/HTTP 404/);
  await assert.rejects(review('audio-approve','ready'),/HTTP 404/);
});

test('归属冲突缺少当前批次的原子零写证明时不能拆批重试',async()=>{
  const body=JSON.stringify({items:[{kind:'recording',id:'one'},{kind:'recording',id:'two'}]});
  for(const invalid of [{atomic:false},{written:1},{batch:sha256('other')},{index:2},{wait:1}]) {
    const api=apiClient(siteOrigin,randomBytes(32).toString('hex'),async(url,init)=>init.body?
      Response.json({error:{code:'ARCHIVE_LINK_CONFLICT'},atomic:true,written:0,batch:sha256(body),index:1,wait:true,...invalid},{status:409}):
      Response.json({data:{audioProtocol:2,recordingLinks:true,links:[],items:[],next:null}}));
    await assert.rejects(api(null,body),{message:'同步接口 HTTP 409'});
  }
});

test('试算默认不落清单，显式导出只交付同轮待核版本摘要',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'trial-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const state=join(dir,'state'),review=await localReview(state);
  const path='2032年1月1日 测试 8.md',rows=[file('trial',path,'模拟密码')];
  const options={mode:'import',apply:false,review,log:()=>{},scanSource:source=>source==='obsidian'?rows:[],
    stage:async(source,entries,visit)=>visit(read)};
  await synchronize(options);
  await assert.rejects(stat(state),{code:'ENOENT'});
  const exported={},exportVersions=(source,pairs)=>{exported[source]=pairs;};
  await synchronize({...options,exportVersions});
  const [entry]=inventory('obsidian',rows);
  assert.deepEqual(exported,{obsidian:[[sha256(roots.obsidian+'/'+path),entry.fingerprint]],dedao:[],haoduoyu:[]});
  await assert.rejects(stat(state),{code:'ENOENT'});
  await assert.rejects(synchronize({...options,exportVersions,apply:true}),/仅试算/);
});

test('按文件名和年目录读日期，保留原文，不用导入时间、月份或错误日期补日',async()=>{
  const rows=[
    file('d1','16年日记/2月29日 周一 风筝 7.5.md',raw),
    file('d2','2020年1月2日 四 雨 ？.md',''),
    file('d3','2021年2月29日 星期一 雪 5.md',''),
    file('d4','日期待核/2022年2月2日 三 晴 5.md',''),
    file('d5','17年日记/一段文字.md','---\nimported_on: 2024-01-01\n---'),
    file('d6','17年日记/6.4 测试.md',''),
  ];
  const items=await Promise.all(inventory('obsidian',rows).map(e=>materialize(e,null,read)));
  assert.deepEqual(items.map(x=>x.date),['2016-02-29','2020-01-02',null,null,null,'2017-06-04']);
  assert.deepEqual(items.slice(0,2).map(x=>[x.title,x.weekday,x.score]),[['风筝','星期一',7.5],['雨','星期四',null]]);
  assert.equal(items[0].body,raw);
  assert.throws(()=>inventory('obsidian',[rows[0],rows[0]]),/重复/);
  await assert.rejects(materialize(inventory('obsidian',rows)[0],null,()=>Buffer.from('abc')),/变化/);
});

test('录音不读旧版本，支持多个分段和缺文件，明确待核优先于上传时间',async()=>{
  const unknown='日期待核/未定';
  const rows=[folder('entry',dir),file('a2',dir+'/音频-02.webm','2'),file('a1',dir+'/音频-01.webm','1'),
    file('side',dir+'/本条说明.md',sidecar({business_day:'2020-01-01',title:'海边',duration_ms:1234})),
    file('old',dir+'/versions/1/语音转文字.md','忽略'),folder('pending',unknown),
    file('unsure',unknown+'/本条说明.md',sidecar({created_at:'2020-01-01'}))];
  const [first,second]=await Promise.all(inventory('haoduoyu',rows).map(e=>materialize(e,null,read)));
  assert.deepEqual(first.audio.map(f=>f.id),['a1','a2']);
  assert.deepEqual([first.date,first.title,first.duration_ms,first.transcript],['2020-01-01','海边',1234,null]);
  assert.deepEqual([second.date,second.duration_ms,second.audio],[null,null,[]]);
});

test('归档关读先于存储，只有原同步入口可用',async()=>{
  const base='https://synthetic.invalid/api/v1/drive-archive/',token=randomBytes(32).toString('hex');
  let dbReads=0;
  const env={PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token,get DB(){dbReads++;return undefined;}};
  const media='recordings/r1/audio/01234567-89ab-4cde-9123-000000000001';
  async function closed(url,init) {
    const res=await worker.fetch(new Request(url,init),env);
    assert.equal(res.status,404);
    assert.equal(res.headers.get('Cache-Control'),'no-store');
  }
  await closed(base.slice(0,-1));
  for(const path of ['','diaries','diaries/months?year=2024','diaries?q=x','diaries/d1',
    'recordings','recordings?q=x','recordings/r1',media,'sync/v2','sync/']) {
    for(const init of [{},{headers:{Range:'bytes=0-1'}},{method:'HEAD'},{headers:{Authorization:'Bearer '+token}}])
      await closed(base+path,init);
  }
  await closed(base+'sync',{method:'HEAD'});
  for(const value of ['0','true','1 ',1,true]) {
    env.DRIVE_ARCHIVE_PUBLIC_READ=value;
    await closed(base+'diaries/d1');
    await closed(base+media);
  }
  assert.equal(dbReads,0);
});

test('模拟 Drive → 导入 → 增量更新 → 公开搜索、核对签权和冲突保护',async t=>{
  const {db}=await fixture(t);
  const origin='https://synthetic.invalid',token=randomBytes(32).toString('hex');
  const env={DB:db,SITE_ORIGIN:origin,PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_PUBLIC_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token};
  const send=(url,init,settings=env)=>worker.fetch(new Request(url,init),settings);
  const base=origin+'/api/v1/drive-archive/';
  const get=async path=>(await (await send(base+path)).json()).data;
  const api=apiClient(origin,token,send);
  const rows={
    obsidian:[file('d1','2016年2月29日 星期一 蓝天 7.5.md',raw),file('d2','17年日记/随笔.md','未定')],
    dedao:[folder('r1',dir),file('mp3',dir+'/音频.mp3','fake'),file('trans',dir+'/语音转文字.md','100%_水珠'),
      file('ai',dir+'/AI整理.md','蒸发\n')],
    haoduoyu:[],
  };
  let reads=0;
  const run=(mode,apply)=>synchronize({mode,apply,api,scanSource:source=>rows[source],
    stage:async(source,entries,visit)=>visit(f=>{reads++;return read(f);},()=>456),log:()=>{}});
  assert.equal((await send(base+'sync')).status,401);
  assert.equal((await send(base+'sync',{method:'POST'})).status,401);
  assert.equal((await send(base+'diaries',{}, {...env,DRIVE_ARCHIVE_SYNC_TOKEN:''})).status,404);
  await run('import',false);
  assert.deepEqual((await get('diaries')).items,[]);
  delete env.DRIVE_ARCHIVE_PUBLIC_READ;
  await run('import',true);
  assert.equal((await send(base+'diaries/d1')).status,404);
  assert.equal((await send(base+'sync',{}, {...env,DRIVE_ARCHIVE_SYNC_TOKEN:undefined})).status,404);
  const headers={Authorization:'Bearer '+token};
  for(const path of ['sync','sync/v2']) {
    assert.equal((await send(base+path,{method:'POST'})).status,401);
    assert.equal((await send(base+path,{method:'POST',headers})).status,409);
  }
  for(const path of ['sync','sync?media=1']) {
    assert.equal((await send(base+path)).status,401);
    const res=await send(base+path,{headers});
    assert.equal(res.status,200);
    const {data}=await res.json();
    assert.equal(data.audioProtocol,2);
    assert.deepEqual(data.items.map(row=>row.id),path==='sync'?['d1','d2','r1']:['r1']);
    assert.ok(data.items.every(row=>!('body' in row||'transcript' in row||'organized' in row)));
  }
  env.DRIVE_ARCHIVE_PUBLIC_READ='1';
  const old=await materialize(inventory('obsidian',rows.obsidian)[0],null,read);
  const post=item=>api(null,JSON.stringify({items:[item]}));
  assert.equal((await post(old)).written,0);
  assert.equal((await get('diaries/d1')).body,raw);
  const hit=(await get('diaries?q=海风')).items[0];
  assert.deepEqual([hit.summary,hit.snippet,hit.match_field],['第一行 海风','海风','body']);
  assert.equal((await get('diaries?q=蓝天')).items[0].match_field,'title');
  const calendar=await get('diaries/months?year=2016');
  assert.deepEqual([calendar.year,calendar.total,calendar.months.length],['2016',1,12]);
  assert.deepEqual(calendar.months.slice(0,2),[{month:'2016-01',count:0},{month:'2016-02',count:1}]);
  assert.equal((await send(base+'diaries/months?year=abc')).status,400);
  assert.equal((await get('diaries?date=2016-02-29')).items[0].id,'d1');
  assert.equal((await send(base+'recordings?date=2016-02-30')).status,400);
  assert.equal((await get('diaries?pending=1')).items[0].id,'d2');
  assert.equal((await get('diaries?limit=1')).next,1);
  assert.equal((await get('diaries?limit=1&offset=1')).items[0].id,'d2');
  assert.equal((await get('diaries?year=2016&q=海风')).items[0].body,undefined);
  assert.equal((await get('diaries?month=2016-02&q=蓝天')).items.length,1);
  assert.equal((await get('diaries?month=2016-03')).items.length,0);
  assert.equal((await send(base+'diaries?month=2016-13')).status,400);
  assert.equal((await send(base+'diaries?pending=1&year=2016')).status,400);
  assert.equal((await get('recordings?month=2020-01&q=蒸发')).items.length,1);
  assert.equal((await get('recordings?q=%25_')).items.length,1);
  assert.equal((await get('recordings?q=_水%25')).items.length,0);
  const rec=await get('recordings/r1');
  assert.deepEqual([rec.source,rec.duration_ms,rec.title,rec.organized],['dedao',456,'海浪','蒸发\n']);
  const byPath=(await get('recordings?drive_path='+encodeURIComponent(rec.drive_path))).items;
  assert.equal(byPath.length,1);
  assert.deepEqual(byPath[0].audio,rec.audio);
  assert.equal(byPath[0].drive_path,'得到大脑备份/'+dir);
  assert.equal((await get('recordings?drive_path='+encodeURIComponent(rec.drive_path+'_'))).items.length,0);
  const match=(await get('recordings?date=2020-01-03&category=01-语音速记&source=dedao&q=蒸发')).items[0];
  assert.deepEqual([match.snippet,match.match_field],['蒸发','organized']);
  assert.equal((await get('recordings?source=haoduoyu')).items.length,0);
  assert.deepEqual(rec.audio,[]);
  assert.equal((await send(base+'recordings/r1/audio/9')).status,404);
  reads=0;
  await run('daily',true);
  assert.equal(reads,0);
  rows.obsidian=[file('d1','2016年2月29日 一 晴 8.md','改后')];
  assert.deepEqual(await run('daily',true),['d2']);
  assert.equal(reads,1);
  assert.equal((await get('diaries/d1')).body,'改后');
  assert.equal((await get('diaries')).items.length,1);
  assert.equal((await send(base+'diaries/d2')).status,404);
  await assert.rejects(post(old),/409/);
  await assert.rejects(post({...old,date:'2023-02-29'}),/400/);
  assert.equal((await get('diaries/d1')).score,8);
  const day='2016年2月29日 一 第二篇 ？.md';
  const body='---\nsource_file: hidden\n---\n# 第二篇\n<!-- hidden -->\n**晨光**。'+
    '海'.repeat(1500)+'。今天在学 SQLite。明天再看。';
  rows.obsidian.push(file('d3',day,body));
  const siteId='00000000-0000-4000-8000-000000000002';
  env.DAILY_NOTES_OWNER_ID=(await db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  await db.prepare("INSERT INTO matrix_recordings(id,user_id,mode,source,status,drive_state) VALUES(?,?,'diary','web','done','done')")
    .bind(siteId,env.DAILY_NOTES_OWNER_ID).run();
  rows.haoduoyu.push(folder('r2',dir),file('w1',dir+'/音频-01.webm','fake'),file('info2',dir+'/本条说明.md',
    sidecar({note_id:siteId,mode:'diary',source:'web',note_type:'audio',classification:'01-语音速记'})));
  assert.deepEqual(await run('hourly',true),[]);
  const path='好多鱼录音/'+dir;
  const found=(await get('recordings?drive_path='+encodeURIComponent(path))).items;
  assert.deepEqual(found.map(r=>[r.id,r.audio,r.audio_count]),[['r2',[],0]]);
  assert.ok(!JSON.stringify(found).includes(siteId));
  env.RECORDING_LIBRARY='1';
  const site=origin+'/api/v1/recordings/'+siteId;
  const write={Origin:origin,'X-Public-Business':'1','Content-Type':'application/json'};
  assert.equal((await send(site,{method:'DELETE',headers:write,body:JSON.stringify({version:0})})).status,200);
  assert.equal((await send(base+'recordings/r2')).status,404);
  assert.deepEqual((await get('recordings?source=haoduoyu')).items,[]);
  assert.equal((await get('recordings/r1')).source,'dedao');
  assert.equal((await send(site+'/restore',{method:'POST',headers:write})).status,200);
  assert.equal((await get('recordings/r2')).source,'haoduoyu');
  assert.equal((await get('diaries/months?year=2016')).total,1);
  await run('daily',true);
  const late=(await get('diaries?q=sqlite')).items[0];
  assert.ok(late.summary.startsWith('晨光。')&&late.summary.endsWith('…'));
  assert.equal(late.snippet,'今天在学 SQLite。');
  assert.equal((await get('diaries?date=2016-02-29')).items.length,2);
  assert.equal((await get('diaries/months?year=2016')).months[1].count,2);
  const withdraw=(id,action='withdraw')=>api(null,JSON.stringify({action,id}));
  await withdraw('d1');
  await withdraw('r1');
  rows.obsidian[0]=file('d1','2016年2月29日 一 再改 7.md','隐藏后重写');
  await run('import',true);
  assert.equal((await get('diaries/months?year=2016')).total,1);
  assert.equal((await get('diaries?q=再改')).items.length,0);
  assert.equal((await send(base+'diaries/d1')).status,404);
  assert.equal((await send(base+'recordings/r1/audio/0')).status,404);
  assert.equal((await get('recordings?drive_path='+encodeURIComponent(rec.drive_path))).items.length,0);
  await withdraw('d1','release');
  assert.equal((await send(base+'diaries/d1')).status,404);
  await run('daily',true);
  assert.equal((await get('diaries/d1')).body,'隐藏后重写');

  const privateDir=await mkdtemp(join(tmpdir(),'drive-review-'));
  t.after(()=>rm(privateDir,{recursive:true,force:true}));
  const review=await localReview(privateDir);
  const guarded=()=>synchronize({mode:'daily',apply:true,api,review,scanSource:source=>rows[source],
    stage:async(source,entries,visit)=>visit(read,()=>123),log:()=>{}});
  const secret='模拟密码：'+'不应被上传';
  rows.obsidian[0]=file('d1','2016年2月29日 一 演示 7.md',secret);
  await guarded();
  assert.equal((await send(base+'diaries/d1')).status,404);
  assert.equal((await db.prepare('SELECT body FROM matrix_drive_archive WHERE id=?').bind('d1').first()).body,'隐藏后重写');
  const pathReview=join(privateDir,'obsidian-review.json');
  const list=await readFile(pathReview,'utf8');
  assert.equal((await stat(pathReview)).mode&0o777,0o600);
  assert.ok(!list.includes('不应被上传'));
  assert.deepEqual(JSON.parse(list),[{path:'Obsidian知识库/日记/'+rows.obsidian[0].Path,types:['疑似密码']}]);
  await review.approve('obsidian',1);
  await guarded();
  assert.equal((await get('diaries/d1')).body,secret);
  rows.obsidian[0]=file('d1',rows.obsidian[0].Path,secret+'更新');
  await guarded();
  assert.equal((await send(base+'diaries/d1')).status,404);
  await assert.rejects(post({...old,score:12}),/400/);
  await assert.rejects(post({...old,score:4.99}),/400/);
  await assert.rejects(post({...old,body:secret}),/400/);
  await assert.rejects(post({...old,drive_path:'Obsidian知识库/日记/其他/单页.md'}),/400/);
  const paths=rows.obsidian;
  rows.obsidian=[];
  await assert.rejects(synchronize({mode:'daily',apply:true,api,
    scanSource:source=>{if(source==='dedao')throw new Error('incomplete');return rows[source];},
    log:()=>{}}),/incomplete/);
  assert.equal((await get('diaries/d3')).body,body);
  assert.equal((await get('diaries/d3')).score_label,'?');
  await db.prepare('DELETE FROM matrix_drive_archive WHERE id=?').bind('r1').run();
  await run('import',true);
  assert.equal((await send(base+'recordings/r1')).status,404);
  await withdraw('r1','release');
  await run('daily',true);
  assert.equal((await send(base+'recordings/r1')).status,200);
  rows.obsidian=paths;
});

test('音频转发核对实际父目录、限定单段范围，不转发 Drive 凭证和响应 cookie',async()=>{
  const row={id:'r1',source:'dedao',drive_path:'得到大脑备份/'+dir};
  const config={dedao:'root',client_id:'client',client_secret:'secret',refresh_token:'refresh'};
  const file={id:'a1',name:'音频.mp3',approvedSha256:'a'.repeat(64)};
  const names=[file.name,...dir.split('/').reverse(),roots.dedao],ids=['a1','r1','month','category','root'];
  let media=0,mime='audio/mpeg';
  const send=async(url,options)=>{
    if(url.endsWith('/token'))return Response.json({access_token:'temporary'});
    assert.equal(options.headers.authorization,'Bearer temporary');
    if(url.endsWith('?alt=media')) {
      media++;
      assert.equal(options.headers.Range,'bytes=1-2');
      return new Response('bc',{status:206,headers:{'content-range':'bytes 1-2/3','set-cookie':'ignore'}});
    }
    const i=ids.indexOf(new URL(url).pathname.split('/').at(-1));
    return Response.json({name:names[i],mimeType:i?'application/vnd.google-apps.folder':mime,parents:[ids[i+1]],
      trashed:false,version:'1',capabilities:{canDownload:true},sha256Checksum:'a'.repeat(64)});
  };
  const play=range=>playArchiveAudio(new Request('https://synthetic.invalid',{headers:{Range:range}}),
    {DRIVE_ARCHIVE_AUDIO:JSON.stringify(config)},row,file,send);
  const response=await play('bytes=1-2');
  assert.equal(response.status,206);
  assert.equal(response.headers.get('content-range'),'bytes 1-2/3');
  assert.equal(response.headers.has('set-cookie'),false);
  assert.equal(await response.text(),'bc');
  for(const [name,stored,expected] of [
    ['音频-01.webm','video/webm','audio/webm'],['音频.m4a','video/mp4','audio/mp4'],
    ['音频-02.ogg','application/ogg','audio/ogg'],['音频.wav','application/octet-stream','audio/wav'],
  ]) {
    names[0]=file.name=name;
    mime=stored;
    assert.equal((await play('bytes=1-2')).headers.get('content-type'),expected);
  }
  mime='application/vnd.google-apps.shortcut';
  await assert.rejects(play('bytes=1-2'),{status:404});
  mime='audio/wav';
  config.dedao='elsewhere';
  await assert.rejects(play('bytes=1-2'),{status:404});
  await assert.rejects(play('bytes=1-2,4-5'),{status:416});
  assert.equal(media,5);
});

test('目录白名单、未知分数和私人资料预检',async()=>{
  for(const path of ['其他/2020年1月1日.md','文档.md','副本/测试.md','19年日记/待合并_甲.md',
    '待合并_2024年1月1日.md','20年日记/其他/笔记.md'])
    assert.equal(inventory('obsidian',[file('x',path,'')]).length,0);
  for(const [suffix,score] of [['0',0],['10.0',10],['9.5',9.5],['37.5',null],['10.1',null],['3.14',null],['24',null]]) {
    const [entry]=inventory('obsidian',[file('x','2020年1月2日 四 示例 '+suffix+'.md','')]);
    const item=await materialize(entry,null,read);
    assert.equal(item.score,score);
    assert.equal(item.title,score===null?'示例 '+suffix:'示例');
  }
  for(const [sample,type] of [['密 码','密码'],['pWd:example','密码'],['ＳＫ－'+'x'.repeat(12),'接口密钥'],
    ['11010519491231002X','证件号'],['4111 1111 1111 1111','银行卡号']])
    assert.ok(sensitiveTypes(sample).includes('疑似'+type));
});

test('归档编号、校验码和图片参数可通过，导入和公开保存的检查范围不同',()=>{
  const checksum='a'.repeat(25)+'12345678901234'+'b'.repeat(25);
  for(const sample of ['1'+'9'.repeat(18),'<!-- diary-block '+checksum+' -->',
    'a'.repeat(20)+'4111111111111111'+'f'.repeat(28),'https://images.invalid/?OSSAccessKeyId=sample',
    '4111 1111 1111 1112','今天的校验码是 '+'0'.repeat(18)]) {
    assert.deepEqual(sensitiveTypes(sample),[]);
    assert.deepEqual(inputRisks(sample),[]);
  }
  for(const text of ['去办了银行卡','身份证终于到了','忘了手机密码','正在学习 API Key 的用法']) {
    assert.ok(sensitiveTypes(text).length);
    assert.deepEqual(inputRisks(text),[]);
  }
  for(const text of ['密 码：a123b','pwd=1234','110105 1949 1231 002x','４１１１-１１１１-１１１１-１１１１',
    'sk-'+'z'.repeat(10),'access_token=demo12345678']) {
    assert.ok(sensitiveTypes(text).length);
    assert.ok(inputRisks(text).length);
  }
});

test('录音先查文字，未放行不探测原声，已放行且未改动不重复读',async t=>{
  const root=await mkdtemp(join(tmpdir(),'audio-review-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const review=await localReview(root);
  const rows=[folder('audio',dir),file('sound',dir+'/音频.mp3','fake'),file('txt',dir+'/语音转文字.md','今天要补办银行卡')];
  let remote=null,reads=0,probes=0;
  const api=async(after,body)=>{
    if(!body)return {items:remote?[remote]:[],next:null};
    const {items,action}=JSON.parse(body);
    if(action==='hide')remote.visibility='hidden';
    else remote={...items[0],visibility:'public'};
    return {written:1};
  };
  const run=mode=>synchronize({mode,apply:true,review,api,scanSource:source=>source==='dedao'?rows:[],
    stage:async(source,entries,visit)=>visit(f=>{reads++;return read(f);},()=>{probes++;return 123;}),log:()=>{}});
  await run('import');
  assert.deepEqual([remote,reads,probes],[null,1,0]);
  await review.approve('dedao',1);
  await run('daily');
  assert.deepEqual([remote.duration_ms,reads,probes],[123,2,1]);
  await run('daily');
  await run('import');
  assert.deepEqual([reads,probes],[2,1]);
  review.approved.clear();
  await run('daily');
  assert.deepEqual([remote.visibility,reads,probes],['hidden',3,1]);
  rows[2]=file('txt',dir+'/语音转文字.md','改过的模拟文字');
  await run('daily');
  assert.deepEqual([remote.visibility,reads,probes],['public',4,2]);
});

test('反思目录默认排除，双方启用后可同步，关掉网站开关立即停止展示',async t=>{
  const {db}=await fixture(t);
  const origin='https://synthetic.invalid',token=randomBytes(32).toString('hex');
  const env={DB:db,SITE_ORIGIN:origin,PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_PUBLIC_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token};
  const send=(url,init)=>worker.fetch(new Request(url,init),env);
  const api=apiClient(origin,token,send);
  const rows=[file('thought','反思/2020年4月9日 四 练习 8.md','仿真随想'),
    file('unknown','反思/随想.md','没有日期'),file('skip','反思/其他/2020年4月9日.md','忽略')];
  assert.deepEqual(inventory('obsidian',rows),[]);
  assert.deepEqual(inventory('obsidian',rows,true).map(item=>item.id),['thought','unknown']);
  const run=includeReflections=>synchronize({mode:'daily',apply:true,api,includeReflections,
    scanSource:source=>source==='obsidian'?rows:[],stage:async(source,entries,visit)=>visit(read),log:()=>{}});
  const get=path=>send(origin+'/api/v1/drive-archive/diaries'+path);
  const data=async path=>(await (await get(path)).json()).data;
  await assert.rejects(run(true),/400/);
  env.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS='1';
  await run();
  assert.equal((await data('')).items.length,0);
  await run(true);
  assert.equal((await data('/thought')).body,'仿真随想');
  assert.equal((await data('?pending=1')).items[0].id,'unknown');
  assert.equal((await data('/months?year=2020')).total,1);
  delete env.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS;
  assert.equal((await get('/thought')).status,404);
  assert.equal((await data('?q=随想')).items.length,0);
  assert.equal((await data('/months?year=2020')).total,0);
  await run(false);
  env.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS='1';
  assert.equal((await data('')).items.length,0);
});
