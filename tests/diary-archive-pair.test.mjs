// 归档服务搬进 Drive 的普通日记录音，网站自己核对后接回回听（src/diary-archive-pair.mjs）。
// 全部是隔离库、假的 Drive 和随机字节，没有真实内容。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {privateDiary} from './private-diary.mjs';
import {audioStoreFor} from '../src/recording-audio.mjs';
import {ensureRecordingSchema} from '../src/recording-schema.mjs';
import {digest} from '../src/security.mjs';
import {inspectArchivedDiary} from '../src/drive-archive-audio.mjs';
import {hasRoom} from '../src/recording-held.mjs';
import {syncItem} from '../src/recordings.mjs';
import {pairMessage,pairTarget,pairScope,commitment,onePairHandler} from '../src/diary-pair-once.mjs';

const sha=value=>createHash('sha256').update(value);
const folderType='application/vnd.google-apps.folder';
// 存原声的临时库。
function audioDb() {
  const db=new DatabaseSync(':memory:');
  const bound=(sql,args)=>({bind:(...more)=>bound(sql,more.map(value=>value instanceof Uint8Array?Buffer.from(value):value)),
    async run() {return {meta:{changes:Number(db.prepare(sql).run(...args).changes??0)}};},
    async first() {return db.prepare(sql).get(...args)??null;},
    async all() {return {results:db.prepare(sql).all(...args)};}});
  return {prepare:sql=>bound(sql,[]),batch:list=>Promise.all(list.map(one=>one.run()))};
}
// 假的 Drive：按父目录和名字查、查权限、看单个文件、取一段字节。数一数被问了几次。
function fakeDrive() {
  const nodes=new Map(),bodies=new Map(),state={calls:0,down:false,anyone:false,foreign:null,paged:false,hook:null,token:null,answer:null};
  let serial=0;
  nodes.set('root',{id:'root',name:'好多鱼录音',parents:[],trashed:false,mimeType:folderType});
  const child=(parent,name)=>[...nodes.values()].find(node=>node.parents[0]===parent&&node.name===name);
  function mkdir(path,{duplicate=false}={}) {
    const names=path.split('/');
    assert.equal(names.shift(),'好多鱼录音');
    let parent='root';
    for(const [i,name] of names.entries()) {
      let node=child(parent,name);
      if(!node||duplicate&&i===names.length-1) {
        node={id:'dir'+(++serial),name,parents:[parent],trashed:false,mimeType:folderType};
        nodes.set(node.id,node);
      }
      parent=node.id;
    }
    return parent;
  }
  function put(parent,name,data,mimeType) {
    const id='file'+(++serial);
    nodes.set(id,{id,name,parents:[parent],trashed:false,version:'1',mimeType,size:String(data.length),
      sha256Checksum:sha(data).digest('hex'),md5Checksum:createHash('md5').update(data).digest('hex'),capabilities:{canDownload:true}});
    bodies.set(id,data);
    return nodes.get(id);
  }
  async function fetch(url,init) {
    const u=new URL(url);
    if(u.hostname==='oauth2.googleapis.com')return state.token?state.token():Response.json({access_token:'test',expires_in:3600});
    assert.equal(u.origin,'https://www.googleapis.com');
    state.calls++;
    if(state.down)return new Response('down',{status:503});
    // 诊断用例：指定哪一种请求回什么（或者干脆不回）。
    const forced=await state.answer?.(u);
    if(forced)return forced;
    const key=u.pathname.split('/').at(-1);
    if(key==='permissions') {
      const target=u.pathname.split('/').at(-2);
      return Response.json({permissions:[{type:'user',role:'owner',deleted:false,pendingOwner:false,id:state.foreign===target?'other':'owner'},
        ...(state.anyone?[{type:'anyone',role:'reader',id:'all'}]:[])]});
    }
    if(key==='files') {
      const q=u.searchParams.get('q'),parent=q.split("'")[1],named=/ and name = '((?:[^'\\]|\\.)*)'$/.exec(q);
      const name=named?.[1].replace(/\\(.)/g,'$1');
      if(!named)await state.hook?.();
      return Response.json({files:[...nodes.values()].filter(node=>node.parents[0]===parent&&!node.trashed&&(!named||node.name===name)),
        ...(state.paged&&!named?{nextPageToken:'more'}:{})});
    }
    if(!u.searchParams.has('alt'))return Response.json(nodes.get(key));
    const [,start,end]=/bytes=(\d+)-(\d+)/.exec(init.headers.Range),data=bodies.get(key),last=Math.min(+end,data.length-1);
    return new Response(data.subarray(+start,last+1),{status:206,headers:{'Content-Range':'bytes '+start+'-'+last+'/'+data.length}});
  }
  return {nodes,bodies,state,mkdir,put,fetch};
}

async function bench(t,sampleTime) {
  const {db:raw,origin}=await fixture(t),{id:owner}=await raw.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const count={sql:0};
  // 数一数网站问了几次库（批量里的每一句都算）。
  const db=new Proxy(raw,{get(target,prop) {
    const value=target[prop];
    if(typeof value!=='function')return value;
    return (...args)=>{if(prop==='prepare')count.sql++;return value.apply(target,args);};
  }});
  const {publicKey,privateKey}=generateKeyPairSync('ed25519'),diary=await privateDiary(raw,owner),drive=fakeDrive();
  const env={...diary.bindings,DB:db,SITE_ORIGIN:origin,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',
    DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex'),RECORDING_AUDIO:audioDb(),
    DRIVE_ARCHIVE_AUDIO:JSON.stringify({haoduoyu:'root',client_id:'synthetic-'+randomUUID(),client_secret:'test',refresh_token:'test'}),
    DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({test:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')})};
  await ensureRecordingSchema(raw);
  const originalFetch=globalThis.fetch;
  globalThis.fetch=drive.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  const audio=audioStoreFor(env),now=sampleTime??Date.now();
  const reply=async response=>{
    const text=await response.text();let json;
    try {json=JSON.parse(text);} catch {}
    return {status:response.status,json,data:json?.data,code:json?.error?.code,text};
  };
  /** 归档服务的签名请求。ctx 给了就像正式站那样：回完话以后的事交给 waitUntil。 */
  async function sync(path,{body,ctx,settings=env}={}) {
    const post=body!==undefined,rawBody=post?Buffer.from(JSON.stringify(body)):null,at=Math.floor(Date.now()/1000);
    const contentDigest=post?'sha-256=:'+sha(rawBody).digest('base64')+':':null;
    const params=`("@method" "@target-uri"${post?' "content-digest"':''});created=${at};expires=${at+60};nonce="${randomBytes(16).toString('base64url')}";`+
      'keyid="test";alg="ed25519";tag="recording-sync-v1"';
    const lines=['"@method": '+(post?'POST':'GET'),'"@target-uri": '+origin+'/api/v1'+path,...(post?['"content-digest": '+contentDigest]:[]),
      '"@signature-params": '+params].join('\n');
    const headers={'Signature-Input':'recording='+params,Signature:'recording=:'+sign(null,Buffer.from(lines),privateKey).toString('base64')+':',
      ...(post?{'Content-Type':'application/json','Content-Digest':contentDigest}:{})};
    return reply(await worker.fetch(new Request(origin+'/api/v1'+path,{method:post?'POST':'GET',body:rawBody,headers}),settings,ctx));
  }
  const page=async(path,cookie=diary.cookie,headers={})=>worker.fetch(new Request(origin+path,{headers:{...(cookie?{Cookie:cookie}:{}),...headers}}),env);
  async function key(permissions=['mcp','owner:'+owner]) {
    const token='hdy_'+randomBytes(32).toString('hex'),id=randomUUID();
    await raw.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(id,'合成连接',digest(token),'[]',JSON.stringify(permissions),new Date().toISOString()).run();
    return {token,id};
  }
  /** 调一个连接器工具：成功返回数据，失败返回 {error}。 */
  async function tool(token,name,args,settings=env) {
    const response=await reply(await worker.fetch(new Request(origin+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),settings));
    assert.equal(response.status,200,response.text);
    const result=response.json.result,text=result.content[0].text;
    return result.isError?{error:text}:JSON.parse(text);
  }
  /** 一条合成的日记录音。archived=false：还在网站临时库里等搬；true：直接造成「已经搬进 Drive」的样子。 */
  async function record({segments=2,mode='diary',title=null,day='2026-12-20',transcript='合成的散步记录',archived=false,type='audio/mp4'}={}) {
    const id=randomUUID(),parts=[];
    const ext=type==='audio/mp4'?'.m4a':'.wav',name=mode==='long'?'长录音':'日记';
    const dir='好多鱼录音/'+(mode==='long'?'02-长录音':'01-语音速记')+'/'+day.slice(0,7)+'/'+day+'_'+(title||name)+'_'+id.slice(-6);
    for(let seq=1;seq<=segments;seq++) {
      const bytes=randomBytes(2048+seq),hash=sha(bytes).digest('hex');
      parts.push({seq,bytes,sha256:hash,key:id+':'+seq+':'+hash,name:segments>1?'音频-'+String(seq).padStart(2,'0')+ext:'音频'+ext});
    }
    const size=parts.reduce((sum,part)=>sum+part.bytes.length,0);
    await raw.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,audio_store,
      audio_type,audio_bytes,drive_state,drive_path,version,created_at,updated_at) VALUES(?,?,?,'app',?,?,?,?,'recording','done',?,?,?,?,?,?,1,?,?)`)
      .bind(id,owner,mode,title,now-900000,segments*300000,day,transcript,archived?'drive':'buffer',type,size,archived?'done':'pending',archived?dir:null,now,now).run();
    for(const part of parts) {
      if(!archived)await audio.put(part.key,part.bytes);
      await raw.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,attempts,updated_at,transcript)
        VALUES(?,?,?,300000,?,?,'done',1,?,?)`).bind(id,part.seq,(part.seq-1)*300000,part.key,part.bytes.length,now,transcript).run();
    }
    return {id,dir,parts,base:{id,version:1}};
  }
  /** 像归档服务那样把一条录音写进 Drive：原声、本条说明、语音转文字，要的话再加 AI 整理。 */
  function upload(item,{texts=['本条说明.md','语音转文字.md'],duplicate=false}={}) {
    const folder=drive.mkdir(item.dir,{duplicate});
    const files=item.parts.map(part=>drive.put(folder,part.name,part.bytes,'audio/mp4'));
    for(const name of texts)files.push(drive.put(folder,name,Buffer.from('合成的'+name+randomUUID()),'text/markdown'));
    return {folder,files};
  }
  const confirm=(item,options)=>sync('/recording-sync/'+item.id+'/archived',
    {body:{drive_path:item.dir,segments:item.parts.map(({seq,sha256})=>({seq,sha256}))},...options});
  const rows=async()=>({
    archive:(await raw.prepare("SELECT count(*) AS n FROM matrix_drive_archive WHERE source='haoduoyu'").first()).n,
    receipts:(await raw.prepare("SELECT count(*) AS n FROM matrix_idempotency WHERE actor IN ('recording-archive-site','recording-archive-folder') AND response_json<>'null'").first()).n,
  });
  const detail=async id=>(await reply(await page('/api/v1/recordings/'+id))).data;
  return {raw,env,origin,owner,drive,count,audio,sync,page,reply,key,tool,record,upload,confirm,rows,detail,cookie:diary.cookie};
}
/** 回听真的能放：归档页给出每段的地址，带登录取到的字节就是原声；不带登录不给。 */
async function plays(app,item,folder) {
  const archive=await app.reply(await app.page('/api/v1/drive-archive/recordings/'+folder));
  assert.equal(archive.data.audio.length,item.parts.length,archive.text);
  for(const [i,file] of archive.data.audio.entries()) {
    assert.equal((await app.page(file.url,null,{Range:'bytes=0-1023'})).status,401);
    const response=await app.page(file.url,app.cookie,{Range:'bytes=0-1023'});
    assert.equal(response.status,206);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),item.parts[i].bytes.subarray(0,1024));
  }
}

test('新录完的日记：归档服务一回执就自动接回回听；Drive 一时不通也不耽误归档，下一趟取清单时补上',{timeout:120000},async t=>{
  const app=await bench(t),{raw,drive,count}=app,muse=await app.key();
  const read=(item,more={})=>app.tool(muse.token,'read_diary_audio',{...item.base,...more});
  const link=(item,folder_id)=>app.tool(muse.token,'link_diary_audio',{...item.base,folder_id});

  // 一、正式站的走法：回执先回话，接回放在回话以后。目录里是原声 + 本条说明 + 语音转文字（真实的普通归档布局）。
  const first=await app.record({segments:3});
  const listed=await app.sync('/recording-sync/pending');
  assert.equal(listed.status,200,listed.text);
  const mine=listed.data.items.find(item=>item.id===first.id);
  assert.equal(mine.bundle.dir,first.dir);
  assert.deepEqual(mine.bundle.segments.map(seg=>seg.filename),first.parts.map(part=>part.name));
  assert.equal(drive.state.calls,0,'没有已归档的，取清单不去问 Drive');
  const before=await read(first,{download:true});
  assert.equal(before.storage,'buffer');
  const {folder}=app.upload(first);
  const later=[];
  const done=await app.confirm(first,{ctx:{waitUntil:work=>later.push(work)}});
  assert.deepEqual([done.status,done.data.drive_state,done.data.audio_store],[200,'done','drive'],done.text);
  const size=item=>item.parts.reduce((sum,part)=>sum+part.bytes.length,0);
  assert.equal(await app.audio.bytesUsed(),size(first),'回听没接好，临时原声先留着');
  assert.equal(later.length>0,true);
  assert.equal((await app.detail(first.id)).archive_id,undefined,'回话时还没接，接回不占回执的时间');
  await Promise.all(later);
  assert.equal((await app.detail(first.id)).archive_id,folder);
  const row=await raw.prepare('SELECT * FROM matrix_drive_archive WHERE id=?').bind(folder).first();
  assert.deepEqual([row.kind,row.source,row.date,row.title,row.category,row.duration_ms,row.drive_path,row.visibility],
    ['recording','haoduoyu','2026-12-20','日记','01-语音速记',900000,first.dir,'public']);
  const files=JSON.parse(row.audio_json);
  assert.deepEqual(files.map(file=>[file.name,file.state,file.approvedSha256]),first.parts.map(part=>[part.name,'approved',part.sha256]));
  assert.equal(new Set(files.map(file=>file.playId)).size,3);
  assert.match(row.fingerprint,/^[a-f0-9]{64}$/);
  await plays(app,first,folder);
  // 助理这边：不再 409。已经接上的照常能读、能下载；再 link 一次是重放，换个目录不行。
  const linked=await read(first,{download:true});
  assert.deepEqual([linked.storage,linked.linked,linked.parts.length],['drive',undefined,3],linked.error);
  const ticket=headers=>worker.fetch(new Request(app.origin+'/mcp/diary-audio',{headers}),app.env);
  const chunk=await ticket({Authorization:'Bearer '+linked.download.ticket,'X-Audio-Segment':'2',Range:'bytes=0-'});
  assert.equal(chunk.status,206);
  assert.deepEqual(Buffer.from(await chunk.arrayBuffer()),first.parts[1].bytes);
  assert.equal((await ticket({Authorization:'Bearer '+before.download.ticket,'X-Audio-Segment':'1',Range:'bytes=0-'})).ok,false,'搬走前签的旧凭证作废');
  assert.deepEqual(await link(first,folder),{...first.base,linked:true,replayed:true});
  assert.ok((await link(first,'elsewhere')).error);
  // 重复：归档服务重发回执、再来取清单，什么都不多写，也不再去问 Drive。
  const settled=await app.rows();
  assert.deepEqual(settled,{archive:1,receipts:2});
  drive.state.calls=0;
  assert.equal((await app.confirm(first)).status,200);
  assert.equal((await app.sync('/recording-sync/pending')).status,200);
  assert.equal(await app.audio.bytesUsed(),0,'接好以后，归档服务下一趟来就清掉');
  assert.deepEqual(await app.rows(),settled);
  assert.equal(drive.state.calls,0);
  await plays(app,first,folder);

  // 二、带标题、目录里还有 AI 整理的；这次不给 waitUntil（接回就在回执里做完）。
  const second=await app.record({segments:1,title:'海边',day:'2026-12-21'});
  const home=app.upload(second,{texts:['本条说明.md','语音转文字.md','AI整理.md']}).folder;
  assert.equal((await app.confirm(second)).status,200);
  assert.equal((await app.detail(second.id)).archive_id,home);
  assert.equal((await raw.prepare('SELECT title FROM matrix_drive_archive WHERE id=?').bind(home).first()).title,'海边');
  await plays(app,second,home);

  // 三、回执的时候 Drive 不通：归档照样记下，只是这次没接上，网站这份原声留着。
  const third=await app.record({segments:2,day:'2026-12-22'});
  const place=app.upload(third).folder;
  drive.state.down=true;
  const offline=await app.confirm(third);
  assert.deepEqual([offline.status,offline.data.drive_state],[200,'done'],offline.text);
  assert.equal(await app.audio.bytesUsed(),size(second)+size(third));
  assert.equal((await app.detail(third.id)).archive_id,undefined);
  assert.deepEqual(await app.rows(),{archive:2,receipts:4});
  // 这时助理来读：给清单（段数、大小、摘要、归档路径），标明还没接上；不给下载。旧版在这里是 409。
  const waiting=await read(third);
  assert.deepEqual([waiting.storage,waiting.linked,waiting.dir],['drive',false,third.dir],waiting.error);
  assert.deepEqual(waiting.parts,third.parts.map(part=>({seq:part.seq,name:part.name,bytes:part.bytes.length,sha256:part.sha256})));
  assert.match((await read(third,{download:true})).error,/DIARY_AUDIO_UNLINKED/);
  assert.ok((await link(third,place)).error,'Drive 不通时助理也接不上，不写半截');
  assert.deepEqual(await app.rows(),{archive:2,receipts:4});
  // Drive 好了，归档服务下一趟来取清单：自动补上。量一下这一趟问了几次库、几次 Drive。
  drive.state.down=false;drive.state.calls=0;count.sql=0;
  assert.equal((await app.sync('/recording-sync/pending')).status,200);
  t.diagnostic('取清单并补接一条 2 段的：问库 '+count.sql+' 句，问 Drive '+drive.state.calls+' 次');
  assert.ok(count.sql<=45&&drive.state.calls<=20,'一趟的用量要留在免费额度里');
  assert.equal((await app.detail(third.id)).archive_id,place);
  await plays(app,third,place);
  assert.deepEqual(await app.rows(),{archive:3,receipts:6});

  // 四、长录音不归这条路管：搬进 Drive 以后不会被接成日记回听。
  const lesson=await app.record({mode:'long',segments:2,day:'2026-12-22'});
  app.upload(lesson);
  assert.equal((await app.confirm(lesson)).status,200);
  assert.equal((await app.sync('/recording-sync/pending')).status,200);
  assert.deepEqual(await app.rows(),{archive:3,receipts:6});
  assert.ok((await read(lesson)).error);
  // 五、开关关着（没开日记页）：照常归档，不自动接。
  const quiet=await app.record({segments:1,day:'2026-12-23'});
  app.upload(quiet);
  const off={...app.env,DIARY_PAGE:'0'};
  assert.equal((await app.confirm(quiet,{settings:off})).status,200);
  assert.equal((await app.sync('/recording-sync/pending',{settings:off})).status,200);
  assert.deepEqual(await app.rows(),{archive:3,receipts:6});
});

test('助理补绑已归档的日记：目录由网站自己找，传来的编号只用来确认；并发只写一份，撤钥匙、改版本都不写',{timeout:120000},async t=>{
  const app=await bench(t),{raw,drive}=app,muse=await app.key(),other=await app.key(['mcp','owner:'+randomUUID()]);
  const link=(item,folder_id,token=muse.token)=>app.tool(token,'link_diary_audio',{...item.base,folder_id});
  const item=await app.record({segments:3,archived:true});
  const {folder}=app.upload(item);
  const stray=await app.record({segments:3,archived:true,day:'2026-12-19'});
  const elsewhere=app.upload(stray).folder;
  const empty={archive:0,receipts:0};
  // 传别的目录（哪怕那个目录本身是合规的另一条录音）、乱写的编号，都不接。
  assert.ok((await link(item,elsewhere)).error);
  assert.ok((await link(item,'nowhere')).error);
  assert.ok((await link(item,folder,other.token)).error,'不是主人的连接');
  assert.ok((await app.tool(muse.token,'link_diary_audio',{...item.base,folder_id:folder,drive_path:stray.dir})).error,'不收路径这类多余参数');
  assert.ok((await app.tool(muse.token,'link_diary_audio',{id:item.id,version:2,folder_id:folder})).error,'版本不对');
  assert.deepEqual(await app.rows(),empty);
  // 核对到一半，主人改了这条录音（版本变了）：不写。
  drive.state.hook=async()=>{drive.state.hook=null;await raw.prepare('UPDATE matrix_recordings SET version=2 WHERE id=?').bind(item.id).run();};
  assert.ok((await link(item,folder)).error);
  assert.deepEqual(await app.rows(),empty);
  item.base.version=2;
  // 核对到一半，连接被撤销：不写。
  const gone=await app.key();
  drive.state.hook=async()=>{drive.state.hook=null;await raw.prepare("UPDATE matrix_api_keys SET revoked_at='now' WHERE id=?").bind(gone.id).run();};
  assert.ok((await link(item,folder,gone.token)).error);
  assert.deepEqual(await app.rows(),empty);
  // 三个同时来：两次助理补绑，加上归档服务取清单触发的自动接回。只落一份，谁都不报错。
  const [a,b,poll]=await Promise.all([link(item,folder),link(item,folder),app.sync('/recording-sync/'+item.id+'/archived',{body:{drive_path:item.dir}})]);
  assert.equal(a.linked,true,a.error);assert.equal(b.linked,true,b.error);assert.equal(poll.status,200,poll.text);
  assert.deepEqual(await app.rows(),{archive:1,receipts:2});
  assert.equal((await app.detail(item.id)).archive_id,folder);
  await plays(app,item,folder);
  assert.deepEqual(await link(item,folder),{...item.base,linked:true,replayed:true});
  assert.ok((await link(item,elsewhere)).error);
  assert.deepEqual(await app.rows(),{archive:1,receipts:2});

  // 撤下以后：回听没了，助理读不到，自动接回和助理都不会把它重新放出来。
  const withdraw=await app.reply(await worker.fetch(new Request(app.origin+'/api/v1/drive-archive/sync',{method:'POST',
    headers:{Authorization:'Bearer '+app.env.DRIVE_ARCHIVE_SYNC_TOKEN,'Content-Type':'application/json','X-Archive-Audio-Version':'2'},
    body:JSON.stringify({action:'withdraw',id:folder})}),app.env));
  assert.equal(withdraw.status,200,withdraw.text);
  const state=async()=>raw.prepare('SELECT visibility,audio_json FROM matrix_drive_archive WHERE id=?').bind(folder).first();
  const frozen=await state();
  assert.equal(frozen.visibility,'withdrawn');
  assert.equal((await app.detail(item.id)).archive_id,undefined);
  const file=JSON.parse(frozen.audio_json)[0];
  assert.notEqual((await app.page('/api/v1/drive-archive/recordings/'+folder+'/audio/'+file.playId,app.cookie,{Range:'bytes=0-9'})).status,206);
  assert.ok((await app.tool(muse.token,'read_diary_audio',item.base)).error);
  assert.ok((await link(item,folder)).error);
  for(let i=0;i<3;i++)assert.equal((await app.sync('/recording-sync/pending')).status,200);
  assert.equal((await app.sync('/recording-sync/'+item.id+'/archived',{body:{drive_path:item.dir}})).status,200);
  assert.deepEqual(await state(),frozen);
  assert.deepEqual((await app.rows()).archive,2,'只多了旁边那条合规的，被取清单时自动接上');
  assert.equal((await app.detail(stray.id)).archive_id,elsewhere);

  // 删掉站内录音以后：不能放，也不会被重新接。
  const removed=await app.record({segments:2,archived:true,day:'2026-12-18'});
  const place=app.upload(removed).folder;
  assert.equal((await link(removed,place)).linked,true);
  const kept=await app.rows();
  await raw.prepare('UPDATE matrix_recordings SET deleted_at=? WHERE id=?').bind(Date.now(),removed.id).run();
  const audio=JSON.parse((await raw.prepare('SELECT audio_json FROM matrix_drive_archive WHERE id=?').bind(place).first()).audio_json)[0];
  assert.notEqual((await app.page('/api/v1/drive-archive/recordings/'+place+'/audio/'+audio.playId,app.cookie,{Range:'bytes=0-9'})).status,206);
  assert.ok((await link(removed,place)).error);
  assert.equal((await app.sync('/recording-sync/pending')).status,200);
  assert.deepEqual(await app.rows(),kept);
});

test('核对不过的一律不接：错目录、多文件、摘要不对、权限不对、敏感、撤下过，助理和自动都一样，什么都不写',{timeout:180000},async t=>{
  const app=await bench(t),{raw,drive}=app,muse=await app.key();
  // 对照：同样造出来、不动手脚的，能接上。下面每一条只比它多动一处。
  const control=await app.record({segments:2,archived:true,day:'2026-11-30'});
  const controlled=await app.tool(muse.token,'link_diary_audio',{...control.base,folder_id:app.upload(control).folder});
  assert.equal(controlled.linked,true,controlled.error);
  const empty={archive:1,receipts:2};
  let day=0;
  /** 造一条已归档的，动一处手脚，然后让自动接回（归档服务重发回执）和助理各试一次。 */
  async function refused(label,tamper,{segments=2,local=false,code}={}) {
    const item=await app.record({segments,archived:true,day:'2026-11-'+String(++day).padStart(2,'0')});
    const placed=app.upload(item);
    const undo=await tamper({item,...placed}),staged=await app.rows();
    drive.state.calls=0;
    const auto=await app.sync('/recording-sync/'+item.id+'/archived',{body:{drive_path:(await raw.prepare('SELECT drive_path FROM matrix_recordings WHERE id=?')
      .bind(item.id).first()).drive_path}});
    assert.ok([200,400,404,409].includes(auto.status),label+' '+auto.text);
    const version=(await raw.prepare('SELECT version FROM matrix_recordings WHERE id=?').bind(item.id).first()).version;
    const answer=await app.tool(muse.token,'link_diary_audio',{id:item.id,version,folder_id:placed.folder});
    assert.ok(answer.error,label+'：助理不该接上');
    if(code)assert.match(answer.error,code,label);
    if(local)assert.equal(drive.state.calls,0,label+'：库里就能判断的，不去问 Drive');
    assert.deepEqual(await app.rows(),staged,label);
    assert.equal((await app.detail(item.id))?.archive_id,undefined,label);
    if(typeof undo==='function')await undo();
    // 收尾：把这条挪出「等着接」的名单，后面的用例互不影响。
    await raw.prepare("UPDATE matrix_recordings SET mode='note' WHERE id=?").bind(item.id).run();
    return item;
  }
  const set=(sql,...args)=>raw.prepare(sql).bind(...args).run();
  // —— Drive 那边不对 ——
  await refused('目录里多了别的文件',({folder})=>{drive.put(folder,'别的.txt',Buffer.from('x'),'text/plain');});
  await refused('目录里有子目录',({item})=>{drive.mkdir(item.dir+'/versions');});
  await refused('目录里有快捷方式',({folder})=>{drive.put(folder,'音频-03.m4a',Buffer.from('x'),'application/vnd.google-apps.shortcut');});
  await refused('少一段原声',({files})=>{files[1].trashed=true;});
  await refused('一段的摘要不对',({files})=>{files[0].sha256Checksum=digest('别的声音');});
  await refused('一段的大小不对',({files})=>{files[1].size=String(Number(files[1].size)+1);});
  await refused('原声换了名字',({files})=>{files[0].name='音频-09.m4a';});
  await refused('两个文件同名',({folder,files})=>{drive.put(folder,'语音转文字.md',Buffer.from('y'),'text/markdown');files[1].trashed=true;});
  await refused('文字文件的类型不对',({files})=>{files.at(-1).mimeType='application/vnd.google-apps.document';});
  await refused('原声不许下载',({files})=>{files[0].capabilities={canDownload:false};});
  await refused('原声不在这个目录',({files})=>{files[0].parents=['elsewhere'];});
  await refused('同名目录有两个',({item})=>{app.upload(item,{duplicate:true});});
  await refused('目录进了回收站',({folder})=>{drive.nodes.get(folder).trashed=true;});
  await refused('目录清单没列全',()=>{drive.state.paged=true;return()=>{drive.state.paged=false;};});
  await refused('目录对外公开了',()=>{drive.state.anyone=true;return()=>{drive.state.anyone=false;};});
  await refused('有一个文件是别人的',({files})=>{drive.state.foreign=files[0].id;return()=>{drive.state.foreign=null;};});
  await refused('上一层目录是别人的',({folder})=>{drive.state.foreign=drive.nodes.get(folder).parents[0];return()=>{drive.state.foreign=null;};});
  // —— 网站自己记的就不对：不去问 Drive ——
  const neighbour=await app.record({segments:2,archived:true,day:'2026-10-01'});
  app.upload(neighbour);
  await refused('记的是别的录音的目录',({item})=>set('UPDATE matrix_recordings SET drive_path=? WHERE id=?',neighbour.dir,item.id),{local:true});
  await refused('记的路径在长录音分类下',({item})=>set('UPDATE matrix_recordings SET drive_path=? WHERE id=?',item.dir.replace('01-语音速记','02-长录音'),item.id),{local:true});
  await refused('记的路径往上跳',({item})=>set('UPDATE matrix_recordings SET drive_path=? WHERE id=?',
    '好多鱼录音/01-语音速记/../'+item.dir.split('/').at(-1),item.id),{local:true});
  await refused('记的路径不在归档根下',({item})=>set('UPDATE matrix_recordings SET drive_path=? WHERE id=?','别处/01-语音速记/2026-11/x_'+item.id.slice(-6),item.id),{local:true});
  await refused('提到课堂',({item})=>set("UPDATE matrix_recordings SET transcript='今天课堂上讲了很多' WHERE id=?",item.id),{local:true,code:/DIARY_AUDIO_RESTRICTED/});
  await refused('某一段里有像密码的东西',({item})=>set("UPDATE matrix_recording_segments SET transcript='密码是 abcd1234' WHERE recording_id=? AND seq=2",item.id),
    {local:true,code:/DIARY_AUDIO_RESTRICTED/});
  await refused('没有转写文字',({item})=>set("UPDATE matrix_recordings SET transcript='' WHERE id=?",item.id),{local:true});
  await refused('是长录音',({item})=>set("UPDATE matrix_recordings SET mode='long' WHERE id=?",item.id),{local:true});
  await refused('已经删了',({item})=>set('UPDATE matrix_recordings SET deleted_at=? WHERE id=?',Date.now(),item.id),{local:true});
  await refused('各段大小加起来不等于整条',({item})=>set('UPDATE matrix_recordings SET audio_bytes=audio_bytes+1 WHERE id=?',item.id),{local:true});
  await refused('有一段没转完',({item})=>set("UPDATE matrix_recording_segments SET status='failed' WHERE recording_id=? AND seq=1",item.id),{local:true});
  await refused('段号不连续',({item})=>set('UPDATE matrix_recording_segments SET seq=5 WHERE recording_id=? AND seq=2',item.id),{local:true});
  await refused('段的键里没有摘要',({item})=>set("UPDATE matrix_recording_segments SET audio_key=? WHERE recording_id=? AND seq=1",item.id+':1',item.id),{local:true});
  await refused('段太多（23 段）',()=>{},{segments:23,local:true});
  await refused('站内回执说删过',({item})=>set(`INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at)
    VALUES('recording-archive-site',?,'x','null',410,'now')`,digest('recording:'+item.id)),{local:true});
  await refused('站内回执还在等验收',({item})=>set(`INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at)
    VALUES('recording-archive-site',?,'x','null',202,'now')`,digest('recording:'+item.id)),{local:true});
  await refused('站内回执不是这位主人的',({item})=>set(`INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at)
    VALUES('recording-archive-site',?,'x','null',200,'now')`,digest('recording:'+item.id)),{local:true});
  // —— Drive 上都对，可库里说这个目录有过别的安排 ——
  await refused('这个目录撤下过',({folder})=>{
    return set(`INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES('drive-archive-withdrawal',?,'x','true',200,'now')`,folder)
      .then(()=>()=>set("DELETE FROM matrix_idempotency WHERE actor='drive-archive-withdrawal' AND key=?",folder));
  });
  await refused('这个目录已经配给别的录音',({folder})=>{
    return set(`INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES('recording-archive-folder',?,'x','{}',200,'now')`,folder)
      .then(()=>()=>set("DELETE FROM matrix_idempotency WHERE actor='recording-archive-folder' AND key=?",folder));
  });
  await refused('这条路径已经有一行归档（隐藏着）',({item})=>{
    return set(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,drive_path,audio_json,visibility,fingerprint)
      VALUES('older','recording','dedao','2026-11-01','旧的','01-语音速记',?,'[]','hidden',?)`,item.dir,'f'.repeat(64))
      .then(()=>()=>set("DELETE FROM matrix_drive_archive WHERE id='older'"));
  });
  await refused('其中一个文件已经登记在别的归档上',({files})=>{
    return set(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,drive_path,audio_json,visibility,fingerprint)
      VALUES('older','recording','dedao','2026-11-01','旧的','01-语音速记','得到大脑备份/01-语音速记/x',?,'hidden',?)`,JSON.stringify([{id:files[0].id,name:'a.m4a'}]),'f'.repeat(64))
      .then(()=>()=>set("DELETE FROM matrix_drive_archive WHERE id='older'"));
  });
  assert.deepEqual(await app.rows(),empty);

  // 有几条一直接不上的挡在前面，合规的那条也轮得到：每趟取清单只去 Drive 核对一条，按小时换起点。
  const stuck=[];
  for(let i=0;i<4;i++) {
    const item=await app.record({segments:2,archived:true,day:'2026-12-0'+(i+1)});
    drive.put(app.upload(item).folder,'别的.txt',Buffer.from('x'),'text/plain');
    stuck.push(item);
  }
  const good=await app.record({segments:22,archived:true,day:'2026-12-10'});
  const home=app.upload(good,{texts:['本条说明.md','语音转文字.md','AI整理.md']}).folder;
  const clock=Date.now;
  let most=0,rounds=0;
  try {
    for(;rounds<8&&!(await app.detail(good.id)).archive_id;rounds++) {
      Date.now=()=>clock()+rounds*3600000;
      drive.state.calls=0;app.count.sql=0;
      assert.equal((await app.sync('/recording-sync/pending')).status,200);
      most=Math.max(most,drive.state.calls);
      assert.ok(app.count.sql<=45,'问库 '+app.count.sql+' 句');
    }
  } finally {Date.now=clock;}
  assert.equal((await app.detail(good.id)).archive_id,home,'轮了 '+rounds+' 趟还没接上');
  t.diagnostic('前面挡着 4 条接不上的，第 '+rounds+' 趟接上 22 段的那条；一趟最多问 Drive '+most+' 次');
  assert.ok(most<=40,'22 段加三份文字，一趟问 Drive 也不超过免费额度');
  await plays(app,good,home);
  assert.deepEqual(await app.rows(),{archive:2,receipts:4});
});

// —— 诊断行（src/diary-pair-probe.mjs）：停在哪一步、Google 回的数字，只有主人能看 ——
const kindOf=u=>u.pathname.endsWith('/permissions')?'acl':u.pathname.endsWith('/files')?'list':'meta';
test('诊断行：自动和助理手动都记下停在哪一步和数字状态；不带编号、路径、文件和错误原文；原来的回话一字不变；只有主人登录能读',{timeout:180000},async t=>{
  const app=await bench(t),{raw,drive}=app,muse=await app.key();
  const link=(item,folder_id,settings)=>app.tool(muse.token,'link_diary_audio',{...item.base,folder_id},settings);
  const probes=async()=>Object.fromEntries((await raw.prepare("SELECT id,actor,action,entity_id,detail_json,created_at FROM matrix_audit WHERE actor='diary-pair-probe' ORDER BY id").all())
    .results.map(row=>[row.id,{...JSON.parse(row.detail_json),text:row.action,entity:row.entity_id,at:row.created_at,raw:JSON.stringify(row)}]));
  const secret='owner-9f3c@example.invalid 机密原文 https://www.googleapis.com/drive/v3/files/SECRET-ID?key=SECRET-KEY';
  const item=await app.record({segments:3,archived:true,day:'2026-12-20',title:'合成标题甲'});
  const {folder,files}=app.upload(item);
  const unavailableText=/Google Drive 暂时没给出声音，请稍后再试/;

  // 一、令牌换不到（这一格还没成功换过令牌，所以先测它）。
  drive.state.token=()=>new Response(secret,{status:400});
  assert.match((await link(item,folder)).error,unavailableText);
  let seen=(await probes())['diary-pair-probe:manual'];
  assert.deepEqual([seen.route,seen.result,seen.stage,seen.http,seen.lost,seen.code,seen.reason,seen.ok],['manual','failed','token',400,null,503,'unavailable',0]);
  assert.equal(seen.text,'日记录音接回 · 助理手动 · 停在「换令牌」：Google 回 400（网站回 503，之前 Google 答对 0 次）');
  drive.state.token=null;

  // 二、逐个阶段：让某一种请求回指定的数字，或者超时、连不上。每一格都只改这一处，回给助理的话和没有诊断时一样。
  const cases=[
    ['根目录元数据回 500',u=>kindOf(u)==='meta'?new Response(secret,{status:500}):null,{stage:'root',http:500,lost:null,code:503,reason:'unavailable',ok:0}],
    ['读根目录的共享名单回 403',u=>kindOf(u)==='acl'?Response.json({error:{code:403,message:secret}},{status:403}):null,{stage:'acl',http:403,lost:null,code:503,reason:'unavailable',ok:1}],
    ['列目录回 429',u=>kindOf(u)==='list'?new Response(secret,{status:429}):null,{stage:'list',http:429,lost:null,code:503,reason:'unavailable',ok:2}],
    ['列目录超时',u=>{if(kindOf(u)==='list')throw new DOMException(secret,'TimeoutError');},{stage:'list',http:null,lost:'timeout',code:503,reason:'unavailable',ok:2}],
    ['读名单时连不上',u=>{if(kindOf(u)==='acl')throw new TypeError(secret);},{stage:'acl',http:null,lost:'network',code:503,reason:'unavailable',ok:1}],
    ['到了文件那一层名单才回 403',(()=>{let n=0;return u=>kindOf(u)==='acl'&&++n>1?new Response(secret,{status:403}):null;})(),{stage:'acl',http:403,lost:null,code:503,reason:'unavailable',ok:6}],
  ];
  for(const [label,answer,want] of cases) {
    drive.state.answer=answer;
    assert.match((await link(item,folder)).error,unavailableText,label);
    drive.state.answer=null;
    seen=(await probes())['diary-pair-probe:manual'];
    assert.deepEqual({stage:seen.stage,http:seen.http,lost:seen.lost,code:seen.code,reason:seen.reason,ok:seen.ok},want,label);
    assert.deepEqual([seen.result,seen.open,seen.pick,seen.entity],['failed',null,null,null],label);
    assert.deepEqual(await app.rows(),{archive:0,receipts:0},label);
  }
  // 名单读到了、但对不上规矩（对外公开了）：停在名单，没有 Google 的错误数字，网站回 404。
  drive.state.anyone=true;
  assert.ok((await link(item,folder)).error);
  drive.state.anyone=false;
  seen=(await probes())['diary-pair-probe:manual'];
  assert.deepEqual([seen.stage,seen.http,seen.lost,seen.code,seen.reason,seen.ok],['acl',null,null,404,'mismatch',2]);
  // 目录里多了别的文件：停在比对文件。
  const extra=drive.put(folder,'别的.txt',Buffer.from('x'),'text/plain');
  assert.ok((await link(item,folder)).error);
  seen=(await probes())['diary-pair-probe:manual'];
  assert.deepEqual([seen.stage,seen.http,seen.code,seen.reason,seen.ok],['check',null,404,'mismatch',6]);
  extra.trashed=true;
  // 找到的目录不是助理确认的那个：停在比对文件，网站回 409。
  const other=await app.record({segments:1,archived:true,day:'2026-12-19'}),elsewhere=app.upload(other).folder;
  assert.ok((await link(item,elsewhere)).error);
  seen=(await probes())['diary-pair-probe:manual'];
  assert.deepEqual([seen.stage,seen.code,seen.reason],['check',409,'conflict']);
  // 核对到一半主人改了这条录音：停在最终写入。
  drive.state.hook=async()=>{drive.state.hook=null;await raw.prepare('UPDATE matrix_recordings SET version=2 WHERE id=?').bind(item.id).run();};
  assert.ok((await link(item,folder)).error);
  item.base.version=2;
  seen=(await probes())['diary-pair-probe:manual'];
  assert.deepEqual([seen.stage,seen.code,seen.reason,seen.http,seen.lost],['write',409,'conflict',null,null]);
  assert.match(seen.text,/^日记录音接回 · 助理手动 · 停在「最终写入」：库内核对没过（网站回 409，之前 Google 答对 \d+ 次）$/);
  assert.deepEqual(await app.rows(),{archive:0,receipts:0});
  // 库里就能判断的（版本不对、多余参数）根本没去问 Drive，也不写诊断行：不给乱调的人多一次写库。
  const stamp=seen.at;
  assert.ok((await app.tool(muse.token,'link_diary_audio',{id:item.id,version:9,folder_id:folder})).error);
  assert.equal((await probes())['diary-pair-probe:manual'].at,stamp);
  assert.deepEqual(Object.keys(await probes()),['diary-pair-probe:manual'],'手动只占固定一行');

  // 三、每小时自动（归档服务来取清单）：现在有两条没配上。记下「待接几条、这次试的是从新往旧第几条」，回给归档服务的话不变。
  const calm=await app.sync('/recording-sync/pending',{settings:{...app.env,DIARY_PAGE:'0'}}); // 对照：不自动接时的回话
  await raw.prepare("DELETE FROM matrix_audit WHERE actor='diary-pair-probe'").run();
  drive.state.answer=u=>kindOf(u)==='acl'?new Response(secret,{status:403}):null;
  const hour=Math.floor(Date.now()/3600000);
  const polled=await app.sync('/recording-sync/pending');
  assert.deepEqual([polled.status,polled.text],[calm.status,calm.text],'取清单的回话和没有诊断时一样');
  let auto=await probes();
  if(Math.floor(Date.now()/3600000)===hour) assert.deepEqual(Object.keys(auto),['diary-pair-probe:hourly:'+hour%2]);
  seen=Object.values(auto)[0];
  assert.deepEqual([seen.route,seen.result,seen.stage,seen.http,seen.code,seen.open,seen.ok],['hourly','failed','acl',403,503,2,1]);
  assert.match(seen.text,/^日记录音接回 · 每小时自动 · 待接 2 条，这次试从新往旧第 [12] 条 · 停在「读共享名单」：Google 回 403（网站回 503，之前 Google 答对 1 次）$/);
  assert.equal(Object.keys(auto).length,1,'问过 Drive 的那一条没成，这一趟不再试第二条');
  // 头一条在库里就判断出不合格（提到课堂）：记一行「停在选取」，再看下一条；下一条照常去核对。
  await raw.prepare("DELETE FROM matrix_audit WHERE actor='diary-pair-probe'").run();
  drive.state.answer=null;
  const newest=(await raw.prepare(`SELECT id FROM matrix_recordings WHERE mode='diary' AND audio_store='drive' ORDER BY business_day DESC`).all()).results.map(row=>row.id);
  const first=newest[Math.floor(Date.now()/3600000)%2];
  await raw.prepare("UPDATE matrix_recordings SET transcript='今天课堂上讲了很多' WHERE id=?").bind(first).run();
  assert.equal((await app.sync('/recording-sync/pending')).status,200);
  auto=Object.values(await probes());
  assert.deepEqual(auto.map(row=>[row.result,row.stage,row.code,row.reason,row.ok]).sort(),[['failed','select',403,'restricted',0],['paired','done',null,null,auto.find(row=>row.result==='paired').ok]]);
  assert.match(auto.find(row=>row.result==='paired').text,/^日记录音接回 · 每小时自动 · 待接 2 条，这次试从新往旧第 [12] 条 · 已接上$/);
  assert.match(auto.find(row=>row.result==='failed').text,/停在「选取和库内预检」：可能含敏感字样（网站回 403，之前 Google 答对 0 次）$/);
  assert.deepEqual(await app.rows(),{archive:1,receipts:2});
  // 之后每一趟只剩那条不合格的：还是那一行，覆盖，不越写越多。
  for(let i=0;i<3;i++)assert.equal((await app.sync('/recording-sync/pending')).status,200);
  assert.ok(Object.keys(await probes()).length<=2);
  assert.ok((await raw.prepare("SELECT count(*) AS n FROM matrix_audit WHERE actor='diary-pair-probe'").first()).n<=2);
  await raw.prepare("UPDATE matrix_recordings SET mode='note' WHERE id=?").bind(first).run();
  // 没有等着接的：不写。
  await raw.prepare("DELETE FROM matrix_audit WHERE actor='diary-pair-probe'").run();
  assert.equal((await app.sync('/recording-sync/pending')).status,200);
  assert.deepEqual(await probes(),{});

  // 四、归档回执后自动：回执照常 200、照常清临时库；诊断占固定一行。成了以后同一行改成「已接上」。
  const fresh=await app.record({segments:2,day:'2026-12-22'});
  const place=app.upload(fresh).folder;
  drive.state.answer=u=>kindOf(u)==='list'?new Response(secret,{status:500}):null;
  const receipt=await app.confirm(fresh);
  assert.deepEqual([receipt.status,receipt.data.drive_state,receipt.data.audio_store],[200,'done','drive'],receipt.text);
  seen=(await probes())['diary-pair-probe:receipt'];
  assert.deepEqual([seen.route,seen.result,seen.stage,seen.http,seen.code,seen.open,seen.pick,seen.ok],['receipt','failed','list',500,503,null,null,2]);
  assert.equal(seen.text,'日记录音接回 · 归档回执后自动 · 停在「列目录」：Google 回 500（网站回 503，之前 Google 答对 2 次）');
  // 紧接着来的长录音回执、库里就挡下的日记回执：归档照常 200，没去问 Drive，也不盖掉上面那条日记停在哪一步的记录。
  const kept=seen.raw;
  for(const more of [{mode:'long',title:'合成长录音'},{transcript:'今天课堂上讲了很多'}]) {
    const next=await app.record({segments:2,day:'2026-12-22',...more});
    app.upload(next);
    drive.state.calls=0;
    const archived=await app.confirm(next);
    assert.deepEqual([archived.status,archived.data.drive_state,archived.data.audio_store],[200,'done','drive'],archived.text);
    assert.equal(drive.state.calls,0);
    assert.equal((await probes())['diary-pair-probe:receipt'].raw,kept,'归档回执后自动那一行原样留着');
    await raw.prepare("UPDATE matrix_recordings SET mode='note' WHERE id=?").bind(next.id).run();
  }
  drive.state.answer=null;
  assert.equal((await app.confirm(fresh)).status,200);
  seen=(await probes())['diary-pair-probe:receipt'];
  assert.deepEqual([seen.result,seen.stage,seen.code,seen.http],['paired','done',null,null]);
  assert.equal(seen.text,'日记录音接回 · 归档回执后自动 · 已接上');
  assert.equal((await app.detail(fresh.id)).archive_id,place);
  await plays(app,fresh,place);
  // 归档服务重发回执、助理对已接上的再 link：没有新情况，诊断行不动。
  const settledAt=seen.at;
  assert.equal((await app.confirm(fresh)).status,200);
  assert.deepEqual(await link(fresh,place),{...fresh.base,linked:true,replayed:true});
  assert.equal((await probes())['diary-pair-probe:receipt'].at,settledAt);
  assert.equal((await probes())['diary-pair-probe:manual'],undefined);

  // 五、整张表里，诊断行不带任何能认出录音、文件、身份的东西，也没有错误原文。
  const all=await raw.prepare("SELECT * FROM matrix_audit WHERE actor='diary-pair-probe' OR id LIKE 'diary-pair-probe%'").all();
  assert.ok(all.results.length>=1);
  const everything=JSON.stringify(all.results)+JSON.stringify(Object.values(await probes()));
  for(const hidden of [item.id,item.id.slice(-6),other.id,fresh.id,fresh.id.slice(-6),folder,elsewhere,place,...files.map(file=>file.id),'合成标题甲','音频-0','.m4a','语音速记','好多鱼录音',
    '2026-12-20','2026-12-19','2026-12-22','/2026-12','SECRET','example.invalid','机密','googleapis','://','Bearer','test',muse.id,app.owner,item.parts[0].sha256])
    assert.equal(everything.includes(hidden),false,'诊断行里不该出现：'+hidden);
  for(const row of all.results) {
    assert.match(row.id,/^diary-pair-probe:(manual|receipt|hourly:[0-7])$/);
    assert.equal(row.entity_id,null);
    assert.deepEqual(Object.keys(JSON.parse(row.detail_json)).sort(),['code','http','lost','ms','ok','open','pick','reason','result','route','stage','v']);
  }

  // 六、谁能读：只有主人登录（设置 → 最近操作用的就是这个接口）。连接器、后台钥匙、没登录的都不行。
  const mine=await app.reply(await app.page('/api/v1/audit'));
  assert.equal(mine.status,200,mine.text);
  const shown=mine.data.filter(row=>row.actor==='diary-pair-probe');
  assert.deepEqual(shown.map(row=>row.action),['日记录音接回 · 归档回执后自动 · 已接上']);
  assert.deepEqual([shown[0].entity_id,shown[0].entity_label,shown[0].detail.stage],[null,null,'done']);
  // 只看诊断行的读法：同一个管理员接口加 ?only=diary-pair-probe，只回这几行，别的操作记录和文章标题都不带。
  await raw.prepare("INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES('diary-pair-probe:fake','someone-else','别人的行',NULL,'{}','2099-01-01T00:00:00.000Z')").run();
  const only=await app.reply(await app.page('/api/v1/audit?only=diary-pair-probe'));
  assert.equal(only.status,200,only.text);
  assert.deepEqual(only.data.map(row=>[row.id,row.action,row.detail.result,Object.keys(row).sort().join()]),
    [['diary-pair-probe:receipt','日记录音接回 · 归档回执后自动 · 已接上','paired','action,created_at,detail,id']]);
  assert.ok(mine.data.length>only.data.length,'不带参数还是原来那份完整的');
  for(const [cookie,headers] of [[null,{}],[null,{Authorization:'Bearer '+muse.token}]])
    assert.equal((await app.page('/api/v1/audit?only=diary-pair-probe',cookie,headers)).ok,false);
  assert.ok((await app.tool(muse.token,'api_request',{method:'GET',path:'/audit?only=diary-pair-probe'})).error);
  await raw.prepare("DELETE FROM matrix_audit WHERE id='diary-pair-probe:fake'").run();
  assert.equal((await app.page('/api/v1/audit',null)).status,401);
  assert.equal((await app.page('/api/v1/audit',null,{Authorization:'Bearer '+muse.token})).ok,false);
  const viaTool=await app.tool(muse.token,'api_request',{method:'GET',path:'/audit'});
  assert.ok(viaTool.error,'连接器的通用读取也读不到');
  assert.equal(JSON.stringify(viaTool).includes('diary-pair-probe'),false);
  const service=await app.key(['backup']);
  assert.equal((await app.page('/api/v1/audit',null,{Authorization:'Bearer '+service.token})).ok,false);

  // 七、诊断写不成（表坏了、库忙）：接回和报错都照旧。
  const broken=new Proxy(app.env.DB,{get(target,prop) {
    const value=target[prop];
    if(prop!=='prepare')return typeof value==='function'?value.bind(target):value;
    return sql=>{if(/INSERT INTO matrix_audit\(id,actor,action,entity_id,detail_json,created_at\) VALUES\(\?,\?,\?,NULL/.test(sql))throw new Error('audit is down');return target.prepare(sql);};
  }});
  const shaky={...app.env,DB:broken};
  const before=JSON.stringify(await probes());
  const last=await app.record({segments:2,archived:true,day:'2026-12-23'}),home=app.upload(last).folder;
  drive.state.answer=u=>kindOf(u)==='acl'?new Response(secret,{status:403}):null;
  assert.match((await link(last,home,shaky)).error,unavailableText);
  drive.state.answer=null;
  assert.deepEqual(await link(last,home,shaky),{...last.base,linked:true,replayed:false});
  assert.equal((await app.detail(last.id)).archive_id,home);
  assert.equal(JSON.stringify(await probes()),before);
  // 开关关着（没开日记页）：不自动接，也不写诊断行。
  const quiet=await app.record({segments:1,archived:true,day:'2026-12-24'});
  app.upload(quiet);
  assert.equal((await app.sync('/recording-sync/pending',{settings:{...app.env,DIARY_PAGE:'0'}})).status,200);
  assert.equal(JSON.stringify(await probes()),before);
});

// 以下只用合成密钥、合成元数据及随机字节。签名器与提交者分离，网站一直用自己的 Drive 身份。
async function oneTime(t){
  const app=await bench(t),{env,drive,raw}=app;
  const item=await app.record({archived:true,segments:3,day:new Date().toISOString().slice(0,10)}),{folder,files}=app.upload(item);
  const parts=item.parts.map(({seq,name,bytes,sha256})=>({seq,name,bytes:bytes.length,sha256}));
  for(const node of drive.nodes.values())Object.assign(node,{version:'17',owners:[{permissionId:'owner'}],permissionIds:['owner']});
  const origin='https://site.invalid',url=origin+'/api/v1/drive-archive/sync/v2';
  const inspect=()=>inspectArchivedDiary('root',item.dir,parts,async url=>{
    const response=await drive.fetch(url,{});
    if(!response.ok)throw Error('拒绝读取');
    return response.json();
  });
  const records=await inspect();
  const webDenied=u=>u.pathname.endsWith('/permissions')?
    Response.json({error:{code:403,errors:[{domain:'global',reason:'insufficientFilePermissions'}]}},{status:403}):null;
  drive.state.answer=webDenied;
  const authority=({pages=records,changes={}}={})=>{
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    const grant={id:item.id,version:1,from:Date.now()-1000,until:Date.now()+180000,
      key:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64url'),
      scope:pairScope(records),target:pairTarget('root',item.dir,parts,pairScope(records)),...changes};
    const config={...env,SITE_ORIGIN:origin,PUBLIC_BUSINESS_MODE:'1'},pin=commitment(origin,grant);
    const handler=onePairHandler(pin);
    function signed(payload,site=origin){
      return {...payload,signature:sign(null,Buffer.from(pairMessage(site,grant,payload)),privateKey).toString('base64url')};
    }
    function send(body,{settings=config,headers={},target=url,original=false}={}){
      const message=body.action?.startsWith('diary-pair-')?{grant,...body}:body;
      const request=new Request(target,{method:'POST',headers:{Authorization:'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN,
        'content-type':'application/json','X-Archive-Audio-Version':'2',...headers},body:JSON.stringify(message)});
      if(original||!message.grant)return worker.fetch(request,settings).then(app.reply);
      return handler(settings.DB,request,settings,message)
        .catch(e=>Response.json({code:e.code},{status:e.status||500})).then(app.reply);
    }
    const challenge=signed({action:'diary-pair-challenge',records:pages});
    const revoke=()=>send({action:'diary-pair-revoke'});
    async function issue(){
      const opened=await send(challenge);
      assert.equal(opened.status,200,opened.text);
      const {end,nonce,request,denied}=opened.data;
      assert.equal(request,digest(challenge.signature));assert.ok(denied>0);
      return signed({action:'diary-pair-confirm',end,nonce,records:pages});
    }
    return {grant,pin,revoke,config,signed,send,challenge,issue};
  };
  const none=async()=>assert.deepEqual(await app.rows(),{archive:0,receipts:0});
  return {app,drive,raw,authority,item,folder,files,records,webDenied,inspect,none};
}

test('一次核验只接批准的一条。网站逐项复查，原自动与 Muse 不接受旁路，且保留分段回听和撤下',async t=>{
  const {app,drive,authority,item,folder,records,raw,webDenied}=await oneTime(t);
  const a=authority(),muse=await app.key();
  assert.equal(records.length,9);
  const read=()=>app.tool(muse.token,'read_diary_audio',item.base);
  assert.equal((await read()).linked,false);
  const settings={...app.env,DIARY_PAIR_ONCE:JSON.stringify(a.grant)};
  drive.state.calls=0;
  assert.ok((await app.tool(muse.token,'link_diary_audio',{...item.base,folder_id:folder},settings)).error);
  assert.equal(drive.state.calls,2,'助理仍在根权限 403 处停止');
  assert.equal((await app.sync('/recording-sync/pending',{settings})).status,200);
  assert.equal(drive.state.calls,4,'自动接回也仍在根权限 403 处停止');
  assert.deepEqual(await app.rows(),{archive:0,receipts:0});
  const body=await a.issue();
  assert.equal((await a.send(a.challenge)).status,403);
  let acl=0;
  drive.state.answer=u=>{const denied=webDenied(u);if(denied)acl++;return denied;};
  app.count.sql=0;drive.state.calls=0;
  const result=await a.send(body);
  assert.equal(result.status,200,result.text);
  assert.deepEqual(result.data,{written:1});
  t.diagnostic('一次提交问库 '+app.count.sql+' 句，Drive '+drive.state.calls+' 次');
  assert.equal(acl,9);
  assert.ok(app.count.sql<=45);
  assert.equal((await a.send(body)).status,403);
  assert.equal((await a.send(a.challenge)).status,403);
  assert.deepEqual(await app.rows(),{archive:1,receipts:2});
  assert.equal((await read()).linked,undefined);
  await plays(app,item,folder);
  const current=await raw.prepare('SELECT transcript,version FROM matrix_recordings WHERE id=?').bind(item.id).first();
  assert.deepEqual([current.transcript,current.version],['合成的散步记录',1]);
  const archive=await app.reply(await app.page('/api/v1/drive-archive/recordings/'+folder));
  const link=archive.data.audio[0].url;
  assert.equal((await app.page(link)).status,416);
  assert.equal((await a.send({action:'withdraw',id:folder})).status,200);
  assert.notEqual((await app.page(link,app.cookie,{Range:'bytes=0-4'})).status,206);
  assert.notEqual((await a.send(body)).status,200);
});

test('一次核验默认关闭，缺同步核准或签名、站点不符、过期、越权字段、篡改、跨挑战及并发重用均拒绝',async t=>{
  const {app,authority,none}=await oneTime(t),a=authority(),b=authority();
  const auth=async(body,options)=>assert.notEqual((await a.send(body,options)).status,200);
  await auth(a.challenge,{original:true,settings:{...a.config,DIARY_PAIR_ONCE:JSON.stringify(a.grant)}});
  for(const change of [{LOGIN_REQUIRED:'0'},
    {RECORDING_LIBRARY:'0'},{DAILY_NOTES_OWNER_ID:randomUUID()},{DRIVE_ARCHIVE_PRIVATE_READ:'0'}])
    await auth(a.challenge,{settings:{...a.config,...change}});
  for(const headers of [{Authorization:''},{Authorization:'Bearer '+(await app.key()).token},
    {Cookie:app.cookie},{Origin:a.config.SITE_ORIGIN},{'X-Archive-Audio-Version':'1'}])await auth(a.challenge,{headers});
  for(const changes of [{from:Date.now()-400000},{until:Date.now()-1000},{from:Date.now()+10000},{id:'*'}]){
    const invalid=authority({changes});assert.notEqual((await invalid.send(invalid.challenge)).status,200);
  }
  await auth({action:'diary-pair-challenge'});
  await auth(b.challenge);
  await auth(a.signed({action:'diary-pair-challenge',records:a.challenge.records},'https://another.invalid'));
  await auth(a.signed({action:'diary-pair-challenge',dir:'/other'}));
  const proof=await a.issue(),other=await b.issue();
  await auth({...proof,records:[]});
  await auth(a.signed({action:proof.action,nonce:other.nonce,end:other.end,records:proof.records}));
  await auth(a.signed({action:proof.action,nonce:proof.nonce,end:proof.end+1,records:proof.records}));
  await auth(a.signed({action:proof.action,nonce:proof.nonce,end:proof.end,records:proof.records,folder:'x'}));
  await none();
  const results=await Promise.all([a.send(proof),a.send(proof)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,403]);
  assert.notEqual((await b.send(other)).status,200);
  assert.deepEqual(await app.rows(),{archive:1,receipts:2});
});

test('独立核验和网站都拒绝越权或不完整的名单，名单没有放宽到只查编号',async t=>{
  const {drive,authority,records,inspect,webDenied,none}=await oneTime(t);
  assert.equal(JSON.stringify(records).includes('"id":"owner"'),false);
  for(const bad of [{type:'domain'},{role:'writer'},{deleted:true},{pendingOwner:true},{expirationTime:'2099-01-01'}]){
    drive.state.answer=u=>webDenied(u)?Response.json({permissions:[{type:'user',role:'owner',id:'owner',...bad}]}):null;
    await assert.rejects(inspect);
    drive.state.answer=webDenied;
    const pages=structuredClone(records);
    Object.assign(pages.at(-1).permissions[0],bad);
    const a=authority({pages});
    assert.notEqual((await a.send(a.challenge)).status,200);
  }
  for(const change of [p=>p.pop(),p=>p.push(p[0]),p=>p[3].permissions.push(p[3].permissions[0]),
    p=>p[3].permissions.push({...p[3].permissions[0],role:'reader',id:digest('stranger')}),
    p=>delete p[0].permissions[0].pendingOwner,p=>p[0].permissions[0].id=digest('other'),p=>p[1].hash=digest('wrong')]){
    const pages=structuredClone(records);change(pages);
    const a=authority({pages});
    assert.notEqual((await a.send(a.challenge)).status,200);
  }
  for(const response of [()=>new Response(null,{status:403}),
    ()=>new Response('{"error":{"code":429,"code":403,"errors":[{"domain":"global","reason":"insufficientFilePermissions"}]}}',
      {status:403,headers:{'content-type':'application/json'}}),
    ()=>Response.json({error:{errors:[{reason:'rateLimitExceeded'}]}},{status:403}),
    ()=>Response.json({error:{errors:[{reason:'domainPolicy'}]}},{status:403}),
    ()=>Response.json({permissions:[{type:'user',role:'owner',id:'owner'}],nextPageToken:'more'}),
    ()=>Response.json({permissions:[{type:'user',role:'owner',id:'changed'}]}),()=>new Response(null,{status:429})]){
    drive.state.answer=u=>webDenied(u)?response():null;
    await assert.rejects(inspect);
    const a=authority();
    assert.notEqual((await a.send(a.challenge)).status,200);
  }
  await none();
});

test('一次核验在授权被撤、版本或父级变化、清单变化时整批停下，失败证据不可复用',async t=>{
  const {drive,authority,raw,item,files,folder,none,webDenied}=await oneTime(t);
  const misbound=authority({changes:{target:digest('different')}});
  drive.state.calls=0;
  assert.equal((await misbound.send(misbound.challenge)).status,403);
  assert.equal(drive.state.calls,0);
  const mid=authority(),issued=await mid.issue();
  drive.state.answer=u=>{
    if(u.pathname.endsWith('/'+files[0].id+'/permissions'))files[0].version='20';
    return webDenied(u);
  };
  assert.notEqual((await mid.send(issued)).status,200,'第一遍清单核对后换版');
  assert.equal(files[0].version,'20');
  drive.state.answer=webDenied;files[0].version='17';
  await none();
  for(const [node,field,value] of [[drive.nodes.get('root'),'version','19'],[drive.nodes.get(folder),'parents',['elsewhere']],
    [drive.nodes.get(folder),'permissionIds',['owner','unexpected']],[files[0],'version','18'],[files[1],'sha256Checksum',digest('bad')],
    [files[1],'capabilities',{canDownload:false}],[files[2],'size','5'],[files[2],'owners',undefined],
    [[...drive.nodes.values()].at(-1),'version','18']]){
    const a=authority(),proof=await a.issue(),original=node[field];
    node[field]=value;
    assert.notEqual((await a.send(proof)).status,200,field);
    node[field]=original;
    assert.equal((await a.send(proof)).status,403);
    await none();
  }
  const a=authority(),proof=await a.issue();
  drive.state.hook=()=>a.revoke();
  assert.notEqual((await a.send(proof)).status,200);
  await none();
  drive.state.hook=null;
  const b=authority(),latest=await b.issue();
  drive.state.hook=()=>raw.prepare('UPDATE matrix_recordings SET version=version+1 WHERE id=?').bind(item.id).run();
  assert.notEqual((await b.send(latest)).status,200);
  await none();
});

test('单条就绪只读，严格区分完整拒读、限流、部分响应和缺失权限字段',async t=>{
  const {drive,authority,none,webDenied,inspect,raw}=await oneTime(t);
  const a=authority();
  drive.state.calls=0;
  assert.deepEqual((await a.send({action:'diary-pair-state'})).data,{state:'pending'});
  assert.equal(drive.state.calls,0);
  assert.equal((await raw.prepare("SELECT count(*) n FROM matrix_idempotency WHERE actor='diary-pair-once'").first()).n,0);
  const refuse=async()=>{
    const b=authority();
    assert.notEqual((await b.send(b.challenge)).status,200);
    drive.state.answer=webDenied;
    assert.equal((await b.send(b.challenge)).status,403);
  };
  // 一次性核验和东京采集端都必须拿到编号，不能使用每日接回的例外。
  const root=drive.nodes.get('root');
  delete root.permissionIds;
  await refuse();
  drive.state.answer=null;
  await assert.rejects(inspect);
  root.permissionIds=['owner'];
  const reason={domain:'global',reason:'insufficientFilePermissions'};
  for(const extra of [{status:'RESOURCE_EXHAUSTED'},{code:401},{details:[{reason:'RATE_LIMIT_EXCEEDED'}]},
    {errors:[reason,reason]},{errors:[{...reason,domain:'other'}]},{status:null},{errors:[reason,{reason:'unknown'}]}]){
    drive.state.answer=u=>webDenied(u)?Response.json({error:{code:403,errors:[reason],...extra}},{status:403}):null;
    await refuse();
  }
  const owner={id:'owner',type:'user',role:'owner'};
  for(const [flags,status] of [[{},200],[{pendingOwner:false},200],[{deleted:false},200],
    [{deleted:null,pendingOwner:false},200],[{deleted:false,pendingOwner:null},200],
    [{deleted:false,pendingOwner:false,expirationTime:null},200],[{deleted:false,pendingOwner:false},206]]){
    drive.state.answer=u=>webDenied(u)?Response.json({permissions:[{...owner,...flags}]},{status}):null;
    if(status===200)await assert.rejects(inspect);
    await refuse();
  }
  drive.state.answer=null;
  assert.deepEqual((await a.send(a.challenge)).data,{state:'direct'});
  drive.state.answer=webDenied;
  assert.equal((await a.send(a.challenge)).status,403);
  const b=authority();
  drive.state.hook=()=>b.revoke();
  assert.equal((await b.send(b.challenge)).status,403);
  drive.state.hook=null;
  assert.equal((await b.send(b.challenge)).status,403);
  await none();
});

test('撤销覆盖领用前后与最后提交，清理登录记录不能解封，冲突不重试，确认回包丢失只读对账',async t=>{
  const {app,raw,drive,authority,none}=await oneTime(t);
  const reset=()=>raw.prepare('DELETE FROM matrix_login_attempts').run();
  for(const stage of ['before','issued','commit','conflict','abort','lost']){
    const a=authority();
    if(stage==='before'){
      assert.equal((await a.revoke()).data.closed,true);await reset();
      assert.equal((await a.send(a.challenge)).status,403);continue;
    }
    const proof=await a.issue();
    if(stage==='issued'){await a.revoke();await reset();}
    let commits=0;
    const original=a.config.DB;
    a.config.DB=new Proxy(original,{get(db,k){
      if(k!=='batch')return db[k];
      return async list=>{
        commits++;
        if(stage==='commit')await a.revoke();
        if(stage==='conflict')await raw.prepare('UPDATE matrix_control SET revision=revision+1 WHERE id=1').run();
        if(stage==='abort')return db.batch([...list,raw.prepare('UPDATE matrix_control SET auth_guard=0 WHERE id=1')]);
        const result=await db.batch(list);
        if(stage==='lost')throw Error('synthetic response lost');
        return result;
      };
    }});
    app.count.sql=0;drive.state.calls=0;
    assert.notEqual((await a.send(proof)).status,200);
    assert.ok(app.count.sql<=45);assert.ok(drive.state.calls<=19);
    assert.equal(commits,stage==='issued'?0:1);
    a.config.DB=original;
    await reset();
    assert.equal((await a.send(proof)).status,403);
    assert.equal((await a.send(a.challenge)).status,403);
    if(stage==='lost'){
      assert.deepEqual((await a.send({action:'diary-pair-state'})).data,{state:'linked'});
      assert.deepEqual(await app.rows(),{archive:1,receipts:2});
    }else await none();
  }
});

test('预核时的全链和权限固定，整套换成另一位主人或另一个版本即使重新签名也拒绝',async t=>{
  const c=await oneTime(t);
  const changed=async()=>{
    const a=c.authority();
    const pages=await c.inspect();
    assert.notEqual(pairScope(pages),a.grant.scope);
    c.drive.state.answer=c.webDenied;c.drive.state.calls=0;
    assert.equal((await a.send(a.signed({action:'diary-pair-challenge',records:pages}))).status,403);
    assert.equal(c.drive.state.calls,0);
    assert.notEqual((await a.send(a.challenge)).status,200);
    await c.none();
  };
  for(const node of c.drive.nodes.values()){
    c.drive.state.answer=null;node.version='18';await changed();node.version='17';
  }
  for(const node of c.drive.nodes.values()){node.owners=[{permissionId:'other'}];node.permissionIds=['other'];}
  c.drive.state.answer=u=>u.pathname.endsWith('/permissions')?Response.json({
    permissions:[{type:'user',role:'owner',deleted:false,pendingOwner:false,id:'other'}]}):null;
  await changed();
});

test('workerd 单次核验实走令牌与元数据，任何 3xx 都不得跟随',async t=>{
  const c=await oneTime(t);
  const {build}=await import('esbuild'),{Miniflare}=await import('miniflare');
  const {readFile}=await import('node:fs/promises'),{fileURLToPath}=await import('node:url');
  const rt=JSON.parse(await readFile(new URL('../runtime.json',import.meta.url)));
  const {outputFiles}=await build({bundle:true,write:false,external:['node:*'],format:'esm',target:'es2022',platform:'neutral',
    stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:`
      import {verifyArchivedDiary} from './src/drive-archive-audio.mjs';
      export default {async fetch(request,env){
        const {dir,parts,records}=await request.json();
        const s={evidence:new Map(records.map(r=>[r.hash,r.permissions])),calls:0,denied:0,signal:AbortSignal.timeout(30000)};
        try{await verifyArchivedDiary(env,dir,parts,fetch,undefined,s);return Response.json({ok:true,calls:s.calls,denied:s.denied});}
        catch{return Response.json({ok:false,calls:s.calls});}
      }}`}});
  let out=0,redirectAt,status;
  const mf=new Miniflare({modules:true,cf:false,script:outputFiles[0].text,compatibilityDate:rt.compatibility_date,
    compatibilityFlags:rt.compatibility_flags,host:'127.0.0.1',bindings:{DRIVE_ARCHIVE_AUDIO:c.app.env.DRIVE_ARCHIVE_AUDIO},
    outboundService:r=>++out===redirectAt?new Response(null,{status,headers:{Location:r.url}}):c.drive.fetch(r.url,{})});
  try{
    const send=async()=>{out=0;return (await mf.dispatchFetch('http://localhost/',{method:'POST',
      body:JSON.stringify({dir:c.item.dir,parts:c.item.parts.map(({seq,name,sha256,bytes})=>({seq,name,sha256,bytes:bytes.length})),records:c.records})})).json();};
    assert.deepEqual(await send(),{ok:true,calls:20,denied:9});assert.equal(out,20);
    for(redirectAt of [1,2,3])for(status of [300,301,302,303,304,307,308,399]){
      assert.deepEqual(await send(),{ok:false,calls:redirectAt});assert.equal(out,redirectAt);
    }
  }finally{await mf.dispose();}
});

// 专用后台接回。与原自动配对使用同一个隔离站和假 Drive。
import {stable} from '../src/security.mjs';
import {countingDb} from './counting-d1.mjs';
const sealReplay=v=>digest(JSON.stringify(stable(v)));
// 仅固定合成录音与启用时间。回执期限继续使用真实数据库时钟。
async function replayLab(t,sampleTime){
  const app=await bench(t,sampleTime),{raw,drive}=app,now=sampleTime??Date.now(),after=now-3600000;
  const env={...app.env,DIARY_REPLAY_AFTER:new Date(after).toISOString(),DIARY_REPLAY_MINIMUM:new Date(after).toISOString()};
  const scope=sealReplay([app.owner,'root',after]);
  const approval=sealReplay(['replay-v2',scope,after]);
  const key=async kind=>{
    const token='hdys_'+randomBytes(32).toString('hex'),id=randomUUID();
    await raw.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(id,'合成',digest(token),'[]',JSON.stringify(['service:'+kind]),new Date().toISOString()).run();
    return {id,token};
  };
  const replay=await key('replay');
  const call=(path,{method='GET',body,token=replay.token,settings=env,policy=approval}={})=>worker.fetch(new Request(app.origin+'/api/v1'+path,
    {method,headers:{authorization:'Bearer '+token,'X-Replay-Scope':policy,'content-type':'application/json'},body:body&&JSON.stringify(body)}),settings).then(app.reply);
  const list=async(settings=env,inspect=()=>{})=>{
    let path='/diary-replay',window=0;const items=[],restricted=[],blocked=[];
    do{
      const r=await call(path,{settings});
      assert.equal(r.status,200,r.text);
      items.push(...r.data.items);restricted.push(...r.data.restricted);blocked.push(...r.data.blocked);
      await inspect(r);
      const {next}=r.data;
      assert(next===null||Number.isSafeInteger(next)&&next>window);
      path=next===null?null:'/diary-replay?after='+next;
      window=next;
    }while(path);
    return {items,restricted,blocked};
  };
  const edit=(id,sql)=>raw.prepare('UPDATE matrix_recordings SET '+sql+' WHERE id=?').bind(id).run();
  const add=(segments=2)=>app.record({archived:true,segments,title:'合成样本',day:new Date(now-900000+8*3600000).toISOString().slice(0,10)});
  const prepare=async item=>{
    const it=(await list()).items.find(x=>x.id===item.id);
    assert(it);
    const folder=drive.mkdir(it.dir);
    for(const p of item.parts)drive.put(folder,p.name,p.bytes,'audio/mp4');
    for(const f of it.texts){
      const node=drive.put(folder,f.name,Buffer.from('合成元数据'),'text/markdown');
      Object.assign(node,{size:String(f.bytes),sha256Checksum:f.sha256});
    }
    for(const node of drive.nodes.values())Object.assign(node,{version:'17',owners:[{permissionId:'owner'}],permissionIds:['owner']});
    const records=await inspectArchivedDiary('root',it.dir,it.parts,url=>drive.fetch(url,{}).then(r=>r.json()));
    return {version:it.version,folder,manifest:sealReplay(it),records,until:Date.now()+60000};
  };
  const post=(item,body)=>call('/diary-replay/'+item.id,{method:'POST',body});
  const receipt=(item,{until,...body},settings=env)=>call('/diary-replay?receipt='+sealReplay([scope,item.id,body])+'.'+until,{settings});
  return {app,raw,env,after,replay,key,call,list,edit,add,prepare,post,receipt};
}

test('每日回听：单段、三段、22 段原子接回，能播，重发只认原回执',async t=>{
  const l=await replayLab(t);
  for(const n of [1,3,22]){
    const item=await l.add(n),body=await l.prepare(item);
    assert.equal((await l.receipt(item,body)).data.committed,false);
    const r=await l.post(item,body);
    assert.deepEqual(r.data,{linked:true,replayed:false},r.text);
    assert.equal((await l.receipt(item,body)).data.committed,true);
    assert.equal((await l.post(item,body)).data.replayed,true);
    assert.equal((await l.post(item,{...body,folder:'other'})).status,409);
    await plays(l.app,item,body.folder);
  }
  assert.deepEqual(await l.list(),{items:[],restricted:[],blocked:[]});
  assert.deepEqual(await l.app.rows(),{archive:3,receipts:6});
});
test('每日回听：并发同单只有一笔提交',async t=>{
  const l=await replayLab(t),a=await l.add(),body=await l.prepare(a);
  const result=await Promise.all([l.post(a,body),l.post(a,body)]);
  assert.deepEqual(result.map(r=>r.data?.replayed).sort(),[false,true]);
  assert.deepEqual(await l.app.rows(),{archive:1,receipts:2});
});
test('每日回听：清单后改名、改日期、删除、找回、未归档、换段或撤钥匙都不写',async t=>{
  const l=await replayLab(t);
  for(const sql of ["title='改过',version=version+1","business_day=date(business_day,'-1 day'),day_basis='manual',version=version+1",
    "deleted_at=1,version=version+1","version=version+2","drive_state='pending'"]){
    const a=await l.add(),body=await l.prepare(a);
    await l.edit(a.id,sql);
    assert.equal((await l.post(a,body)).status,409);
    await l.edit(a.id,'deleted_at=1');
  }
  const a=await l.add(),body=await l.prepare(a);
  await l.raw.prepare("UPDATE matrix_recording_segments SET audio_key=recording_id||':'||seq||':'||? WHERE recording_id=? AND seq=1").bind('b'.repeat(64),a.id).run();
  assert.equal((await l.post(a,body)).status,409);
  await l.raw.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),l.replay.id).run();
  assert.equal((await l.post(a,body)).status,401);
  assert.deepEqual(await l.app.rows(),{archive:0,receipts:0});
});
test('每日回听：甲乙错绑、目录撤下、被占都不写',async t=>{
  const l=await replayLab(t),a=await l.add(),b=await l.add(),da=await l.prepare(a),db=await l.prepare(b);
  assert.equal((await l.post(a,db)).status,409);
  assert.equal((await l.post(b,da)).status,409);
  await l.raw.prepare("INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES('drive-archive-withdrawal',?,'x','true',200,'x')").bind(db.folder).run();
  assert.equal((await l.post(b,db)).status,409);
  assert.deepEqual(await l.app.rows(),{archive:0,receipts:0});
  assert.equal((await l.post(a,da)).status,200);
  assert.equal((await l.post(b,{...db,folder:da.folder})).status,409);
  assert.deepEqual(await l.app.rows(),{archive:1,receipts:2});
});
test('每日回听：报错目录、权限变动或换版，在登记前阻断',async t=>{
  const l=await replayLab(t),a=await l.add(),body=await l.prepare(a);
  assert.equal((await l.post(a,{...body,folder:'other'})).status,409);
  l.app.drive.state.anyone=true;
  assert.notEqual((await l.post(a,body)).status,200);
  l.app.drive.state.anyone=false;
  l.app.drive.nodes.get(body.folder).version='18';
  assert.notEqual((await l.post(a,body)).status,200);
  assert.deepEqual(await l.app.rows(),{archive:0,receipts:0});
});
test('每日回听：范围、翻页、限制和最小权限，未配置时关闭',async t=>{
  const l=await replayLab(t);
  for(const sql of ['started_at='+l.after,'created_at='+l.after,"business_day='2000-01-01'","mode='long'","source='desktop'","drive_state='pending'",'deleted_at=1']){
    const i=await l.add();await l.edit(i.id,sql);
  }
  for(let i=0;i<5;i++)await l.edit((await l.add()).id,"title='敏感'");
  const good=await l.add(),r=await l.list();
  assert.deepEqual(r.items.map(x=>x.id),[good.id]);assert.equal(new Set(r.restricted).size,5);
  assert.deepEqual(Object.keys(r.items[0]).sort(),['dir','id','parts','texts','version']);
  assert.doesNotMatch(JSON.stringify(r),/散步|password|token_hash|敏感/);
  for(const p of ['/auth/me','/backup','/todos','/recordings','/drive-archive/recordings','/note-entries','/history-recordings'])
    assert.equal((await l.call(p)).status,403,p);
  assert.equal((await l.call('/diary-replay',{token:(await l.key('server')).token})).status,403);
  assert.equal((await l.call('/diary-replay',{settings:{...l.env,DIARY_REPLAY_AFTER:undefined}})).status,404);
  assert.equal((await l.call('/diary-replay',{policy:'other'})).status,403);
});
test('每日回听：大量审计行不会扩大清单读取量',async t=>{
  const l=await replayLab(t);
  await l.raw.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000) INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) SELECT 'a'||i,'x','x',NULL,'{}','2000-01-01' FROM n").run();
  for(let i=0;i<3;i++)await l.add();
  let rows=0;
  const wrap=s=>new Proxy(s,{get(o,p){
    if(p==='bind')return (...args)=>wrap(o.bind(...args));
    if(p==='first'||p==='all')return async()=>{const r=await o.all();rows+=r.meta.rows_read;return p==='first'?r.results[0]??null:r;};
    return o[p];
  }});
  const db=new Proxy(l.raw,{get(o,p){
    if(p==='prepare')return sql=>wrap(o.prepare(sql));
    if(p==='batch')return async list=>{const r=await o.batch(list);rows+=r.reduce((n,x)=>n+x.meta.rows_read,0);return r;};
    return o[p];
  }});
  const result=await l.call('/diary-replay',{settings:{...l.env,DB:db}});
  assert.equal(result.status,200,result.text);assert.equal(result.data.items.length,3);
  assert(rows>0&&rows<300,rows);assert(result.text.length<10000);
});
test('每日回听：站点批提交前被并发修改，登记、许可和提交回执一并中止',async t=>{
  const l=await replayLab(t),a=await l.add(),body=await l.prepare(a);
  let switched=false;
  const db=new Proxy(l.raw,{get(o,p){
    if(p==='batch')return async statements=>{
      if(!switched&&statements.length>4){
        switched=true;
        await l.edit(a.id,"title='批提交前改名',version=version+1");
      }
      return o.batch(statements);
    };
    return o[p];
  }});
  const response=await l.call('/diary-replay/'+a.id,{method:'POST',body,settings:{...l.env,DB:db}});
  assert(switched);assert.notEqual(response.status,200);
  assert.deepEqual(await l.app.rows(),{archive:0,receipts:0});
  assert.equal((await l.receipt(a,body)).data.committed,false);
});

test('每日回听：全受限、连续跳过、混合和末页都不回传被排除的编号',async t=>{
  const l=await replayLab(t),hidden=[],path='/diary-replay';
  const restricted=async()=>{
    const {id}=await l.add(1);hidden.push(id);await l.edit(id,"title='敏感'");
  };
  for(let i=0;i<5;i++)await restricted();
  const pages=[];
  const inspect=r=>{
    for(const id of hidden)assert(!r.text.includes(id));
    pages.push(r.data.next);
  };
  const all=await l.list(l.env,inspect);
  assert.deepEqual(pages,[1,null]);assert.deepEqual(all.items,[]);
  assert.equal(all.restricted.length,5);assert.equal(new Set(all.restricted).size,5);
  // 第二页有两份历史回执，第四项已接回。第三页全为异常，第四页混合，最后一页只有一个普通候选。
  for(let i=0;i<2;i++){
    const {id}=await l.add(1);hidden.push(id);
    await l.raw.prepare("INSERT INTO matrix_idempotency VALUES ('recording-archive-site',?,'x','null',200,'x')")
      .bind(digest('recording:'+id)).run();
  }
  const linked=await l.add(1);
  assert.equal((await l.post(linked,await l.prepare(linked))).status,200);
  hidden.push(linked.id);
  for(let i=0;i<4;i++){
    const {id}=await l.add(1);hidden.push(id);await l.edit(id,"drive_path='不符'");
  }
  const a=await l.add(1);await restricted();const b=await l.add(1);await restricted();const c=await l.add(1);
  pages.length=0;
  const db=countingDb(l.raw);
  const mixed=await l.list({...l.env,DB:db},async r=>{
    inspect(r);
    // 翻页期间旧项消失不应跳过后续候选。
    if(pages.length===1)await l.edit(hidden[0],'deleted_at=1');
  });
  assert.deepEqual(pages,[1,2,3,4,null]);
  assert.deepEqual(mixed.items.map(i=>i.id),[a.id,b.id,c.id]);
  assert.equal(mixed.restricted.length,7);assert.equal(mixed.blocked.length,4);
  assert.equal(new Set([...mixed.restricted,...mixed.blocked]).size,11);
  const scans=db.entries.filter(e=>e.sql.includes('rowid AS position'));
  assert.equal(scans.length,5);
  const reads=scans.reduce((n,e)=>n+e.rows_read,0);
  t.diagnostic('五页定位读取 '+reads+' 行，合计 '+db.totals().d1_rows_read+' 行');
  assert(reads>0&&reads<100);assert(db.totals().d1_rows_read<750);
  for(const bad of [hidden[0],'','0','-1','1.5','1e1','01','9007199254740991','1&after=2'])
    assert.equal((await l.call(path+'?after='+bad)).status,409);
});

test('每日回听：稀疏窗口不丢跨页条目，不重复读取前面的空窗口',async t=>{
  const l=await replayLab(t),allowed=[];
  for(let i=0;i<10;i++)allowed.push((await l.add(1)).id);
  // 首个窗口仅两条，第五条所在的窗口必须整窗留下。中间还有连续空窗。
  await l.raw.prepare('UPDATE matrix_recordings SET rowid=rowid+4002 WHERE rowid>2').run();
  const pages=[],db=countingDb(l.raw);
  const result=await l.list({...l.env,DB:db},r=>pages.push(r.data.next));
  assert.deepEqual(pages,[1001,1002,null]);
  assert.deepEqual(result.items.map(i=>i.id),allowed);
  assert.equal(result.items.length,new Set(result.items.map(i=>i.id)).size);
  const reads=db.entries.filter(e=>e.sql.includes('rowid AS position')).map(e=>e.rows_read);
  assert.equal(reads.length,3);assert(reads.slice(1).every(n=>n<=10));
  t.diagnostic('稀疏三页各自定位读取 '+reads.join('、')+' 行');
});

test('每日回听：独立下限、站端起点、东京核准必须齐全，提前一毫秒即使重算请求也拒绝',async t=>{
  const l=await replayLab(t),path='/diary-replay',iso=ms=>new Date(ms).toISOString();
  const proof=(after,min)=>sealReplay(['replay-v2',sealReplay([l.app.owner,'root',after]),min]);
  for(const field of ['DIARY_REPLAY_MINIMUM','DIARY_REPLAY_AFTER']){
    for(const value of [undefined,'',iso(l.after).slice(0,-1),'invalid'])
      assert.equal((await l.call(path,{settings:{...l.env,[field]:value}})).status,404);
  }
  const earlier={...l.env,DIARY_REPLAY_AFTER:iso(l.after-1)};
  assert.equal((await l.call(path,{settings:earlier,policy:proof(l.after-1,l.after)})).status,404);
  assert.equal((await l.call(path,{settings:{...l.env,DIARY_REPLAY_MINIMUM:iso(l.after-1)}})).status,403);
  assert.equal((await l.call(path,{policy:sealReplay([l.app.owner,'root',l.after])})).status,403);
  const later={...l.env,DIARY_REPLAY_AFTER:iso(l.after+1)};
  assert.equal((await l.call(path,{settings:later})).status,403);
  assert.equal((await l.call(path,{settings:later,policy:proof(l.after+1,l.after)})).status,200);
  const item=await l.add(1);
  await l.edit(item.id,'started_at='+l.after);
  assert.deepEqual((await l.list()).items,[]);
  const date=new Date(l.after+1+8*3600000).toISOString().slice(0,10);
  await l.edit(item.id,'started_at='+(l.after+1)+",business_day='"+date+"'");
  const dir='好多鱼录音/01-语音速记/'+date.slice(0,7)+'/'+date+'_合成样本_'+item.id.slice(-6);
  await l.raw.prepare('UPDATE matrix_recordings SET drive_path=? WHERE id=?').bind(dir,item.id).run();
  assert.deepEqual((await l.list()).items.map(i=>i.id),[item.id]);
});

test('每日回听：未写回执不能提前解锁，批次临提交过期则全退，旧包到达也不能写',async t=>{
  const l=await replayLab(t),a=await l.add(1),body=await l.prepare(a);
  const pending=await l.receipt(a,body);
  assert.equal(pending.data.committed,false);assert.equal(pending.data.closed,false);
  // 在隔离 D1 里只推进测试时钟，分别覆盖写入批次的最后一句与状态回查。
  const settings=(clock,onlyFinal=false)=>({...l.env,DB:new Proxy(l.raw,{get(o,p){
    if(p==='prepare')return sql=>o.prepare(onlyFinal&&!sql.includes('SET auth_guard=CASE WHEN unixepoch')?
      sql:sql.replaceAll("unixepoch('subsec')*1000",String(clock)));
    return o[p];
  }})});
  const stale=await l.call('/diary-replay/'+a.id,{method:'POST',body,settings:settings(body.until,true)});
  assert.notEqual(stale.status,200);
  assert.deepEqual(await l.app.rows(),{archive:0,receipts:0});
  assert.equal((await l.receipt(a,body,settings(body.until+59999))).data.closed,false);
  const expired=(await l.receipt(a,body,settings(body.until+60000))).data;
  assert.equal(expired.key,pending.data.key);assert(!expired.committed&&expired.closed);
  assert.equal((await l.call('/diary-replay/'+a.id,{method:'POST',body,settings:settings(body.until+60000)})).status,409);
  const fresh={...body,until:body.until+120000},later=settings(body.until+60000);
  assert.equal((await l.call('/diary-replay/'+a.id,{method:'POST',body:fresh,settings:later})).status,200);
  const done=(await l.receipt(a,fresh,settings(fresh.until+60000))).data;
  assert.notEqual(done.key,expired.key);assert(done.committed&&!done.closed);
  assert.deepEqual(await l.app.rows(),{archive:1,receipts:2});
});

test('每日回听：站点只读身份看不到归档原件的必要字段时只回布尔值，不写不下载',async t=>{
  const l=await replayLab(t),a=await l.add(1),body=await l.prepare(a);
  const audio=[...l.app.drive.nodes.values()].find(n=>n.parents[0]===body.folder&&n.name===a.parts[0].name);
  const {owners,permissionIds}=audio;
  let downloads=0;
  l.app.drive.state.answer=u=>{if(u.searchParams.has('alt'))downloads++;};
  for(const [owner,ids] of [[undefined,permissionIds],[undefined,undefined],[[],undefined],[[{}],undefined],
    ...[null,[],{},'owner',[''],[null]].map(ids=>[owners,ids])]){
    audio.owners=owner;audio.permissionIds=ids;
    const r=await l.post(a,body);
    assert.equal(r.status,409);
    assert.deepEqual(r.data,{owners:owner===owners,permissionIds:ids===permissionIds});
    assert.deepEqual(Object.keys(r.json),['data']);
    assert.deepEqual(await l.app.rows(),{archive:0,receipts:0});
    assert.equal((await l.receipt(a,body)).data.committed,false);
  }
  assert.equal(downloads,0);
  const before=l.app.drive.state.calls;
  await l.edit(a.id,'deleted_at=1');
  assert.equal((await l.post(a,body)).status,409);
  assert.equal(l.app.drive.state.calls,before);
});

test('每日回听：只读端所有对象都省略权限编号且名单明确拒读，仍逐项核东京名单和主人，只登记一次',async t=>{
  const l=await replayLab(t),a=await l.add(2),body=await l.prepare(a);
  const {nodes,state}=l.app.drive,root=nodes.get('root');
  for(const node of nodes.values())delete node.permissionIds;
  let acl=0,downloads=0;
  state.answer=u=>{
    if(u.searchParams.has('alt'))downloads++;
    if(u.pathname.endsWith('/permissions')){
      acl++;
      return Response.json({error:{code:403,errors:[{domain:'global',reason:'insufficientFilePermissions'}]}},{status:403});
    }
  };
  const reject=async(payload=body)=>{
    assert.notEqual((await l.post(a,payload)).status,200);
    assert.deepEqual(await l.app.rows(),{archive:0,receipts:0});
    assert.equal((await l.receipt(a,payload)).data.committed,false);
  };
  const file=[...nodes.values()].find(n=>n.name===a.parts[0].name);
  for(const [node,key,value] of [[root,'owners',[{permissionId:'other'}]],[file,'id','another'],
    [file,'version','18'],[file,'size','0'],[file,'sha256Checksum',digest('changed')],[file,'md5Checksum','0'.repeat(32)],
    [file,'permissionIds',['other']],[file,'permissionIds',['owner','extra']]]){
    const old=node[key];node[key]=value;
    await reject();
    if(old===undefined)delete node[key];else node[key]=old;
  }
  for(const change of [{role:'writer'},{id:digest('other')},{pendingOwner:true},{deleted:true},{expirationTime:'soon'}]){
    const bad=structuredClone(body);
    Object.assign(bad.records[0].permissions[0],change);
    await reject(bad);
  }
  await reject({...body,records:body.records.slice(1)});
  acl=0;
  assert.deepEqual((await l.post(a,body)).data,{linked:true,replayed:false});
  assert.equal(acl,body.records.length);
  assert.equal((await l.receipt(a,body)).data.committed,true);
  assert.deepEqual((await l.post(a,body)).data,{linked:true,replayed:true});
  assert.deepEqual(await l.app.rows(),{archive:1,receipts:2});
  assert.equal(downloads,0);
});

test('每日回听：单项省略编号仍核现场名单，复查缺主人、编号消失或变成空值都停',async t=>{
  const l=await replayLab(t),a=await l.add(1),body=await l.prepare(a);
  const {nodes,state}=l.app.drive,root=nodes.get('root');
  delete root.permissionIds;
  state.foreign='root';
  assert.notEqual((await l.post(a,body)).status,200);
  state.foreign=null;
  state.answer=u=>u.pathname.endsWith('/permissions')?Response.json({error:{code:403,
    errors:[{domain:'global',reason:'rateLimitExceeded'}]}},{status:403}):null;
  assert.notEqual((await l.post(a,body)).status,200);
  state.answer=null;
  for(const [before,after,owners] of [[undefined,null,true],[['owner'],undefined,true],[undefined,undefined,false]]){
    root.owners=[{permissionId:'owner'}];
    root.permissionIds=before;
    state.hook=()=>{root.permissionIds=after;if(!owners)delete root.owners;};
    const r=await l.post(a,body);
    assert.equal(r.status,409);
    assert.deepEqual(r.json,{data:{owners,permissionIds:false}});
    assert.deepEqual(await l.app.rows(),{archive:0,receipts:0});
    assert.equal((await l.receipt(a,body)).data.committed,false);
  }
  state.hook=null;
  root.owners=[{permissionId:'owner'}];
  assert.deepEqual((await l.post(a,body)).data,{linked:true,replayed:false});
});

// ---- 归档以后改过标题或日期（事项 223）----
test('每日回听：归档后才补标题、改标题、改归属日期，仍按归档当时的目录和说明核对，能接能播',async t=>{
  // 这组断言要求一小时前的启用时间和十五分钟前的录音都在北京同一天。
  // 用固定时刻避开每天 00:15 到 01:00 的跨日窗口。跨日情况在下一项单独验证。
  const l=await replayLab(t,Date.parse('2026-12-20T12:00:00+08:00')),{raw}=l;
  const day='2026-12-20',before='2026-12-19';
  const cases=[
    [null,"title='后来补的标题',version=version+1",'',day,'recording'],
    ['旧标题',"title='新标题',version=version+1",'旧标题',day,'recording'],
    ['带_下划线',"title=NULL,version=version+1",'带_下划线',day,'recording'],
    // 归档时记在前一天，后来改回录的那天。隔离站只认今天起的，改之前不在清单里。
    ['合成样本',"business_day='"+day+"',day_basis='recording',version=version+1",'合成样本',before,'manual'],
  ];
  for(const [title,sql,was,date,basis] of cases){
    const item=await l.app.record({archived:true,segments:2,title,day:date});
    if(basis==='manual')await l.edit(item.id,"day_basis='manual'");
    const original=(await l.list()).items.find(x=>x.id===item.id);
    assert.equal(Boolean(original),date===day,'归档后没动过的照旧在清单里');
    await l.edit(item.id,sql);
    const now=(await l.list()).items.find(x=>x.id===item.id);
    assert(now,'改过以后还在清单里');
    assert.equal(now.version,2);
    if(original)assert.deepEqual({...now,version:1},original,'核对云盘用的目录、文件名和摘要与归档时一字不差');
    const row=await raw.prepare('SELECT * FROM matrix_recordings WHERE id=?').bind(item.id).first();
    const {bundle}=syncItem({...row,title:was||null,business_day:date,day_basis:basis},[]);
    assert.deepEqual([bundle.dir,bundle.description.title],[item.dir,was]);
    // 本条说明按归档那一刻的标题和日期重算，摘要要对得上。
    const home=item.dir.slice('好多鱼录音/'.length)+'/',words=now.texts.find(one=>one.name==='语音转文字.md');
    const note='# 本条说明\n\n```json\n'+JSON.stringify({...bundle.description,files:[
      ...now.parts.map(part=>({path:home+part.name,sha256:part.sha256,size:part.bytes,role:'audio'})),
      {path:home+words.name,sha256:words.sha256,size:words.bytes,role:'transcript'}]},null,2)+'\n```\n';
    assert.equal(now.texts.find(one=>one.name==='本条说明.md').sha256,digest(note));
    const body=await l.prepare(item);
    assert.deepEqual((await l.post(item,body)).data,{linked:true,replayed:false});
    await plays(l.app,item,body.folder);
    const archive=await raw.prepare('SELECT title,date,drive_path FROM matrix_drive_archive WHERE id=?').bind(body.folder).first();
    assert.deepEqual(archive,{title:row.title||'日记',date:row.business_day,drive_path:item.dir},'归档页显示现在的标题和日期');
  }
  // 路径不是这条录音归档时会有的样子：日期差两天、月份目录不对，照旧拦下。
  const far=new Date(Date.parse(day)-2*86400000).toISOString().slice(0,10);
  for(const path of [far.slice(0,7)+'/'+far,(day.startsWith('2020-01')?'2020-02':'2020-01')+'/'+day]){
    const item=await l.add();
    await raw.prepare('UPDATE matrix_recordings SET drive_path=? WHERE id=?').bind('好多鱼录音/01-语音速记/'+path+'_合成样本_'+item.id.slice(-6),item.id).run();
    const all=await l.list();
    assert.equal(all.items.some(x=>x.id===item.id),false);assert.equal(all.blocked.length,1);
    await l.edit(item.id,'deleted_at=1');
  }
});

test('每日回听：北京零点半核对，前一晚已启用，手动归到前一天的录音在清单内',async t=>{
  const l=await replayLab(t,Date.parse('2026-12-20T00:30:00+08:00'));
  assert.equal(l.after,Date.parse('2026-12-19T23:30:00+08:00'));
  const item=await l.app.record({archived:true,segments:2,title:'合成样本',day:'2026-12-19'});
  await l.edit(item.id,"day_basis='manual'");
  const original=(await l.list()).items.find(x=>x.id===item.id);
  assert.ok(original,'手动归属日与启用日期相同，应在清单内');
  await l.edit(item.id,"business_day='2026-12-20',day_basis='recording',version=version+1");
  const updated=(await l.list()).items.find(x=>x.id===item.id);
  assert.equal(updated.version,2);
  assert.deepEqual({...updated,version:1},original,'改回录音当天后，仍按原目录和说明接回');
  const body=await l.prepare(item);
  assert.deepEqual((await l.post(item,body)).data,{linked:true,replayed:false});
  await plays(l.app,item,body.folder);
});

// ---- 回听接好之前，网站的临时原声不清（事项 223）----
const heldSize=item=>item.parts.reduce((sum,part)=>sum+part.bytes.length,0);
/** 从网站自己的临时库放：详情说没归档过那样，逐段取到的就是原声；不带登录不给。 */
async function playsSite(app,item) {
  const detail=await app.detail(item.id);
  assert.deepEqual([detail.audio_store,detail.archive_id,detail.drive_state],['buffer',undefined,'done']);
  assert.equal(detail.segments.length,item.parts.length);
  for(const part of item.parts){
    const path='/api/v1/recordings/'+item.id+'/segments/'+part.seq+'/audio';
    assert.equal((await app.page(path,null)).status,401);
    const response=await app.page(path,app.cookie,{Range:'bytes=0-1023'});
    assert.equal(response.status,206);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),part.bytes.subarray(0,1024));
  }
}
/** 像东京那样用归档同步的旧入口登记长录音，再逐段放行。 */
async function registerLong(app,item,{folder,files},hashes=item.parts.map(part=>part.sha256)) {
  const audio=files.slice(0,item.parts.length).map(file=>({id:file.id,name:file.name,md5:file.md5Checksum}));
  const post=body=>worker.fetch(new Request(app.origin+'/api/v1/drive-archive/sync/v2',{method:'POST',
    headers:{Authorization:'Bearer '+app.env.DRIVE_ARCHIVE_SYNC_TOKEN,'content-type':'application/json','X-Archive-Audio-Version':'2'},
    body:JSON.stringify(body)}),app.env).then(app.reply);
  const day=item.dir.split('/')[2]+'-20',fingerprint=digest(item.id);
  const added=await post({items:[{id:folder,kind:'recording',source:'haoduoyu',date:day,weekday:null,title:'合成长录音',score:null,body:null,
    category:'02-长录音',duration_ms:600000,transcript:null,organized:null,drive_path:item.dir,audio,fingerprint,previous:null,
    site_recording:{id:item.id,mode:'long',source:'app'}}]});
  assert.equal(added.status,200,added.text);
  const {audio_json}=await app.raw.prepare('SELECT audio_json FROM matrix_drive_archive WHERE id=?').bind(folder).first();
  return ()=>post({action:'audio-approve',items:[{id:folder,version:JSON.parse(audio_json)[0].reviewVersion,
    audio:audio.map((file,i)=>({id:file.id,md5:file.md5,sha256:hashes[i]}))}]});
}
test('长录音归档后：临时原声留到登记并放行才清，中间一直能听；归档服务照旧看到已搬走',{timeout:120000},async t=>{
  const app=await bench(t),item=await app.record({mode:'long',segments:3}),place=app.upload(item);
  const pending=()=>app.sync('/recording-sync/pending');
  for(let i=0;i<2;i++){
    const done=await app.confirm(item); // 回执重发也一样
    assert.deepEqual([done.status,done.data.drive_state,done.data.audio_store],[200,'done','drive'],done.text);
    assert.equal((await pending()).status,200);
    assert.equal(await app.audio.bytesUsed(),heldSize(item));
  }
  await playsSite(app,item);
  assert.equal((await app.sync('/recording-sync/'+item.id+'/segments/1/audio')).code,'AUDIO_ARCHIVED');
  // 列表和安卓原生端不变。
  const listed=(await app.reply(await app.page('/api/v1/recordings'))).data.days.flatMap(day=>day.items).find(row=>row.id===item.id);
  assert.ok(!listed||listed.audio_store==='drive');
  const native=(await app.reply(await app.page('/api/v1/recordings/'+item.id,app.cookie,{'X-Recording-Client':'android-v1'}))).data;
  assert.equal(native.audio_store,'drive');
  const approve=await registerLong(app,item,place);
  await pending();
  assert.equal(await app.audio.bytesUsed(),heldSize(item),'只登记没放行，还不算接好');
  await playsSite(app,item);
  assert.equal((await approve()).status,200);
  const detail=await app.detail(item.id);
  assert.deepEqual([detail.audio_store,detail.archive_id],['drive',place.folder],'放行了就从云盘放，不等清');
  await plays(app,item,place.folder);
  await pending();
  assert.equal(await app.audio.bytesUsed(),0);
  await plays(app,item,place.folder);
  assert.equal((await app.reply(await app.page('/api/v1/recordings/'+item.id+'/segments/1/audio'))).code,'AUDIO_ARCHIVED');
});
test('放行的摘要和网站收声时的不一样：不算接好，临时原声不清，仍从网站放',{timeout:120000},async t=>{
  const app=await bench(t),item=await app.record({mode:'long',segments:2}),place=app.upload(item);
  assert.equal((await app.confirm(item)).status,200);
  assert.equal((await (await registerLong(app,item,place,[item.parts[0].sha256,'a'.repeat(64)]))()).status,200);
  assert.equal((await app.sync('/recording-sync/pending')).status,200);
  assert.equal(await app.audio.bytesUsed(),heldSize(item));
  await playsSite(app,item);
});
test('留着的原声不挡新录音：临时库满了先清接好的，再从最早的清；清光也放不下时一条不动',{timeout:120000},async t=>{
  const app=await bench(t),{raw}=app,items=[];
  for(let i=0;i<3;i++){
    const item=await app.record({mode:'long',segments:1});
    items.push({...item,place:app.upload(item)});
    await raw.prepare('UPDATE matrix_recordings SET started_at=started_at-? WHERE id=?').bind((3-i)*60000,item.id).run();
    assert.equal((await app.confirm(item)).status,200);
  }
  const has=async()=>{const owners=new Set((await app.audio.owners()).map(row=>row.id));return items.map(item=>owners.has(item.id));};
  // 最晚录的那条已经接好：它先走。
  assert.equal((await (await registerLong(app,items[2],items[2].place))()).status,200);
  const each=heldSize(items[0]),room=async(cap,need)=>hasRoom(raw,{...app.env,PUBLIC_BUSINESS_MODE:'1',RECORDING_AUDIO_CACHE_BYTES:String(cap)},app.owner,app.audio,need);
  assert.equal(await room(each*3,1000*each),false);
  assert.deepEqual(await has(),[true,true,true],'清光也不够，不白清');
  assert.equal(await room(each*3,0),true);assert.deepEqual(await has(),[true,true,true]);
  assert.equal(await room(each*3,1),true);assert.deepEqual(await has(),[true,true,false]);
  assert.equal(await room(each*2,1),true);assert.deepEqual(await has(),[false,true,false]);
  await playsSite(app,items[1]);
  assert.equal((await app.detail(items[0].id)).audio_store,'drive','清掉的照旧说在 Drive');
  // 还在等归档的不许清。
  const waiting=await app.record({mode:'long',segments:1});
  assert.equal(await room(each,1),false);
  const left=new Set((await app.audio.owners()).map(row=>row.id));
  assert.ok(left.has(waiting.id)&&left.has(items[1].id));
});
test('只留日记和长录音，回听开关关着、桌面端来的照旧归档完就清；删掉的在满之前不动',{timeout:120000},async t=>{
  const app=await bench(t),{raw}=app;
  const off=await app.record({mode:'long',segments:1});
  assert.equal((await app.confirm(off,{settings:{...app.env,DRIVE_ARCHIVE_PRIVATE_READ:'0'}})).status,200);
  assert.equal(await app.audio.bytesUsed(),0);
  const desk=await app.record({mode:'long',segments:1});
  await raw.prepare("UPDATE matrix_recordings SET source='desktop' WHERE id=?").bind(desk.id).run();
  assert.equal((await app.confirm(desk)).status,200);
  assert.equal(await app.audio.bytesUsed(),0);
  const gone=await app.record({mode:'long',segments:1});
  assert.equal((await app.confirm(gone)).status,200);
  await raw.prepare('UPDATE matrix_recordings SET deleted_at=? WHERE id=?').bind(Date.now(),gone.id).run();
  assert.equal((await app.sync('/recording-sync/pending')).status,200);
  assert.equal(await app.audio.bytesUsed(),heldSize(gone));
  assert.notEqual((await app.page('/api/v1/recordings/'+gone.id+'/segments/1/audio')).status,200,'删掉的听不到');
});
