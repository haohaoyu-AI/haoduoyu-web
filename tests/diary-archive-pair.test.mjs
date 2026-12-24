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
  const nodes=new Map(),bodies=new Map(),state={calls:0,down:false,anyone:false,foreign:null,paged:false,hook:null};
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
    if(u.hostname==='oauth2.googleapis.com')return Response.json({access_token:'test',expires_in:3600});
    assert.equal(u.origin,'https://www.googleapis.com');
    state.calls++;
    if(state.down)return new Response('down',{status:503});
    const key=u.pathname.split('/').at(-1);
    if(key==='permissions') {
      const target=u.pathname.split('/').at(-2);
      return Response.json({permissions:[{type:'user',role:'owner',id:state.foreign===target?'other':'owner'},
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

async function bench(t) {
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
  const audio=audioStoreFor(env),now=Date.now();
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
  assert.equal(await app.audio.bytesUsed(),0,'归档照常清掉临时库');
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
  assert.deepEqual(await app.rows(),settled);
  assert.equal(drive.state.calls,0);

  // 二、带标题、目录里还有 AI 整理的；这次不给 waitUntil（接回就在回执里做完）。
  const second=await app.record({segments:1,title:'海边',day:'2026-12-21'});
  const home=app.upload(second,{texts:['本条说明.md','语音转文字.md','AI整理.md']}).folder;
  assert.equal((await app.confirm(second)).status,200);
  assert.equal((await app.detail(second.id)).archive_id,home);
  assert.equal((await raw.prepare('SELECT title FROM matrix_drive_archive WHERE id=?').bind(home).first()).title,'海边');
  await plays(app,second,home);

  // 三、回执的时候 Drive 不通：归档照样记下、临时库照样清，只是这次没接上。
  const third=await app.record({segments:2,day:'2026-12-22'});
  const place=app.upload(third).folder;
  drive.state.down=true;
  const offline=await app.confirm(third);
  assert.deepEqual([offline.status,offline.data.drive_state],[200,'done'],offline.text);
  assert.equal(await app.audio.bytesUsed(),0);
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
