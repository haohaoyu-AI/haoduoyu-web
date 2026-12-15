import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {apiClient,synchronize,planAudio,applyAudio} from '../scripts/drive-archive-sync.mjs';
import {localReview} from '../scripts/drive-archive-review.mjs';
import {roots} from '../shared/drive-archive.mjs';

const hash=(s,algo='sha256')=>createHash(algo).update(s).digest('hex');
const id=n=>'r'+String(n).padStart(3,'0');
const src=n=>n===1?'dedao':'haoduoyu';
const owner='11111111-1111-4111-8111-111111111111';
const path=n=>'01-语音速记/2024-01/2024-01-01_模拟_'+id(n);
const audioId=(n,j)=>'a'+n+'_'+j;
function audio(n,j,body='abc') {
  const Name='音频-'+String(j).padStart(2,'0')+'.mp3';
  return {ID:audioId(n,j),Name,Path:path(n)+'/'+Name,Size:body.length,
    Hashes:{md5:hash(body,'md5'),sha256:hash(body)},body};
}
function add(rows,n) {
  rows[src(n)].push({ID:id(n),Name:path(n).split('/').at(-1),Path:path(n),IsDir:true},
    ...Array.from({length:n===1?64:1},(_,j)=>audio(n,j+1)));
}

test('隔离 workerd + D1：112 条、64 段长录音、按批核准/撤回、增删换版与重跑',async t=>{
  const runtime=JSON.parse(await readFile(new URL('../runtime.json',import.meta.url)));
  const {outputFiles}=await build({write:false,bundle:true,format:'esm',target:'es2022',platform:'neutral',
    external:['node:*'],stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:`
      import {handleDriveArchive} from './src/drive-archive.mjs';
      export default {async fetch(req,env) {
        try {return await handleDriveArchive(env.DB,req,new URL(req.url).pathname.slice(7),env);}
        catch(e) {return Response.json({code:e.code},{status:e.status||500});}
      }};`}});
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const config=JSON.stringify({type:'service_account',client_email:'player@fixture-'+randomBytes(6).toString('hex')+'.iam.gserviceaccount.com',
    private_key:privateKey.export({format:'pem',type:'pkcs8'}).toString(),dedao:'root1',haoduoyu:'root2'});
  const rows={obsidian:[],dedao:[],haoduoyu:[]};
  for(let i=1;i<=112;i++)add(rows,i);
  const sync=randomBytes(32).toString('hex');
  let requests=0,downloads=0,unexpected=false,beforeReply,last;
  const fake=req=>{
    requests++;
    if(req.url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'ephemeral'});
    assert.ok(req.url.startsWith('https://www.googleapis.com/drive/v3/files/'));
    assert.ok(req.headers.get('authorization')==='Bearer ephemeral');
    const u=new URL(req.url),key=u.pathname.split('/').at(-1);
    const folder=(name,parent)=>Response.json({name,mimeType:'application/vnd.google-apps.folder',
      trashed:false,parents:parent?[parent]:[]});
    if(key.startsWith('root'))return folder(roots[key==='root1'?'dedao':'haoduoyu']);
    const n=Number(key.match(/\d+/)[0]);
    if(key.startsWith('r'))return folder(path(n).split('/').at(-1),'m'+n);
    if(key.startsWith('m'))return folder('2024-01','c'+n);
    if(key.startsWith('c'))return folder('01-语音速记',n===1?'root1':'root2');
    const file=rows[src(n)].find(f=>f.ID===key);
    if(!file)return new Response(null,{status:404});
    if(u.searchParams.has('alt')){
      assert.equal(req.headers.get('Range'),'bytes=1-2');
      downloads++;last=key;
      const result=new Response(file.body.slice(1),{status:206,headers:{'Content-Range':'bytes 1-2/3'}});
      if(beforeReply) {const once=beforeReply;beforeReply=null;return once().then(()=>result);}
      return result;
    }
    return Response.json({name:file.Name,mimeType:'audio/mpeg',parents:[id(n)],trashed:false,
      size:'3',version:'7',sha256Checksum:file.Hashes.sha256,capabilities:{canDownload:true}});
  };
  const mf=new Miniflare({cf:false,host:'127.0.0.1',port:0,modules:true,script:outputFiles[0].text,
    compatibilityDate:runtime.compatibility_date,compatibilityFlags:runtime.compatibility_flags,d1Persist:false,d1Databases:['DB'],
    bindings:{PUBLIC_BUSINESS_MODE:'1',DAILY_NOTES_OWNER_ID:owner,DRIVE_ARCHIVE_SYNC_TOKEN:sync,DRIVE_ARCHIVE_AUDIO:config},
    outboundService:async req=>{try{return await fake(req);}catch{unexpected=true;return new Response(null,{status:502});}}});
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  const sql=await readFile(new URL('../drizzle/0034_drive_archive.sql',import.meta.url),'utf8');
  const tables=[
    'CREATE TABLE matrix_control(id INTEGER PRIMARY KEY,revision INTEGER,revision_guard INTEGER CHECK(revision_guard=1))',
    'INSERT INTO matrix_control VALUES(1,0,1)',
    'CREATE TABLE matrix_idempotency(actor TEXT,key TEXT,request_hash TEXT,response_json TEXT,status INTEGER,created_at TEXT,PRIMARY KEY(actor,key))',
    'CREATE TABLE matrix_recordings(id TEXT PRIMARY KEY,user_id TEXT,source TEXT,mode TEXT,deleted_at INTEGER,status TEXT,drive_state TEXT)',
    `WITH RECURSIVE n(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM n WHERE i<115)
      INSERT INTO matrix_recordings SELECT printf('00000000-0000-4000-8000-%012d',i),'${owner}','web','diary',NULL,'done','done' FROM n`,
    ...sql.split('--> statement-breakpoint')];
  await db.batch(tables.map(stmt=>db.prepare(stmt.trim())));
  const dir=await mkdtemp(join(tmpdir(),'synthetic-review-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const review=await localReview(dir);
  const origin='https://offline.invalid',base=origin+'/api/v1/drive-archive/';
  const postBodies=[];
  const api=apiClient(origin,sync,(url,init)=>{
    if(init.body&&!postBodies.length) {
      const payload=JSON.parse(init.body);
      payload.items[0].approved=true;
      payload.items[0].audio[0].approvedSha256=hash('abc');
      init.body=JSON.stringify(payload);
    }
    if(init.body)postBodies.push(init.body);
    return mf.dispatchFetch(String(url),init);
  });
  const scanSource=source=>source!=='haoduoyu'?rows[source]:[...rows[source],...rows[source].filter(f=>f.IsDir).map(f=>{
    const bytes=Buffer.from(JSON.stringify({source:'web',mode:'diary',classification:'01-语音速记',
      note_id:'00000000-0000-4000-8000-'+f.ID.slice(1).padStart(12,'0'),note_type:'audio'}));
    return {Name:'本条说明.md',Path:f.Path+'/本条说明.md',ID:'info_'+f.ID,Size:bytes.length,Hashes:{md5:hash(bytes,'md5')},bytes};
  })];
  const run=async(mode='daily')=>{
    const reports=[];
    await synchronize({mode,apply:true,api,review,scanSource,
      stage:async(source,entries,visit)=>visit(file=>file.bytes,()=>300),log:row=>reports.push(row)});
    return reports.reduce((sum,r)=>sum+(r.written||0),0);
  };
  const plan=(action,scope='all')=>planAudio({api,review,scanSource,action,scope});
  const apply=batch=>applyAudio({api,review,batch});
  const count=async()=>Number((await db.prepare(`SELECT count(*) AS total FROM matrix_drive_archive a,
    json_each(a.audio_json) j WHERE a.visibility='public' AND json_extract(j.value,'$.approvedSha256') IS NOT NULL`).first()).total);
  const revision=async()=>Number((await db.prepare('SELECT revision FROM matrix_control WHERE id=1').first()).revision);

  const links=async n=>{
    const response=await mf.dispatchFetch(base+'recordings/'+id(n));
    if(response.status===404){await response.text();return [];}
    assert.equal(response.status,200);
    return (await response.json()).data.audio.map(f=>f.url);
  };
  const play=async(url,status,file,bytes='bc')=>{
    assert.ok(url);
    const before=requests;
    const resp=await mf.dispatchFetch(origin+url+'?approved=true',{headers:{Range:'bytes=1-2'}});
    assert.equal(resp.status,status);
    if(status===206) {
      assert.equal(last,file);
      assert.equal(await resp.text(),bytes);
      assert.equal(resp.headers.get('Content-Range'),'bytes 1-2/3');
    }else{
      assert.ok((await resp.text()).includes('code'));
      assert.equal(requests,before);
    }
  };
  const noLinks=async n=>{
    assert.deepEqual(await links(n),[]);
    const data=(await (await mf.dispatchFetch(base+'recordings?drive_path='+encodeURIComponent(roots[src(n)]+'/'+path(n)))).json()).data;
    assert.ok(data.items.every(item=>item.audio.length===0&&item.audio_count===0));
  };
  assert.equal(await run('import'),112);
  assert.equal(await count(),0);
  await noLinks(1);await play('/api/v1/drive-archive/recordings/r001/audio/0',404);
  const small=await plan('audio-approve','haoduoyu:2');
  assert.deepEqual([small.recordings,small.segments],[2,2]);
  const first=await plan('audio-approve','dedao');
  assert.deepEqual([first.recordings,first.segments],[1,64]);
  assert.equal((await stat(join(dir,'audio-plan.json'))).mode&0o777,0o600);
  await assert.rejects(apply('f'.repeat(64)));
  const firstPlan=await review.readAudio(first.batch);
  const forged=JSON.stringify({action:firstPlan.action,items:firstPlan.items});
  const publicHeaders={'Content-Type':'application/json','X-Public-Business':'1',Origin:origin};
  for(const [method,route] of [['GET','sync?media=1'],['POST','sync'],['PUT','recordings/r001']]) {
    const res=await mf.dispatchFetch(base+route,{method,headers:publicHeaders,body:method==='GET'?undefined:forged});
    assert.equal(res.status,method==='PUT'?404:401);await res.text();
  }
  assert.equal(await count(),0);
  const actionStart=postBodies.length;
  assert.equal((await apply(first.batch)).written,1);
  const stale=postBodies[actionStart];
  assert.equal((await apply(first.batch)).written,0);
  assert.equal(await count(),64);
  const issued=await links(1);
  assert.equal(new Set(issued).size,64);
  await play(issued[0],206,'a1_1');await play(issued[63],206,'a1_64');
  await play('/api/v1/drive-archive/recordings/r001/audio/0',404);await noLinks(2);
  for(const route of ['recordings/r001','recordings?limit=1']) {
    const res=await mf.dispatchFetch(base+route),body=await res.text();
    assert.equal(res.status,200);
    assert.ok(!/reviewVersion|approvedSha256|md5|a1_1|sha256/.test(body));
  }
  const next=await plan('audio-approve');
  assert.deepEqual([next.recordings,next.segments],[111,111]);
  assert.equal((await apply(next.batch)).written,111);
  assert.equal(await count(),175);
  const rev=await revision();
  assert.equal(await run(),0);assert.equal(await run('import'),0);assert.equal(await run('hourly'),0);
  assert.equal(await revision(),rev);assert.equal(await count(),175);
  // 旧同步的版本证据缺失时，事务写入前失败；新工具也不能把批次交给旧 Worker。
  const old=JSON.parse(postBodies[0]).items[0];
  const legacy={...old,previous:old.fingerprint,fingerprint:hash('changed'),audio:old.audio.map(({id,name})=>({id,name}))};
  const legacyResponse=await mf.dispatchFetch(base+'sync',{method:'POST',body:JSON.stringify({items:[legacy]}),
    headers:{authorization:'Bearer '+sync,'Content-Type':'application/json'}});
  assert.equal(legacyResponse.status,409);assert.equal((await legacyResponse.json()).code,'AUDIO_SYNC_UPGRADE');
  await assert.rejects(api(null,JSON.stringify({items:[legacy]})),/409/);
  assert.equal(await count(),175);assert.equal(await revision(),rev);assert.deepEqual(await links(1),issued);
  const seen=[];
  const oldServer=apiClient(origin,sync,async(_,init)=>{
    seen.push(init.method);return Response.json({data:{items:[],next:null}});
  });
  await assert.rejects(oldServer(null,stale),/统一升级/);assert.deepEqual(seen,['GET']);

  const withdrawn=await plan('audio-revoke','dedao');
  assert.equal(withdrawn.segments,64);
  beforeReply=()=>apply(withdrawn.batch);
  const revoked=await mf.dispatchFetch(origin+issued[63],{headers:{Range:'bytes=1-2'}});
  assert.equal(revoked.status,404);assert.ok((await revoked.text()).includes('code'));
  assert.equal((await apply(withdrawn.batch)).written,0);
  assert.equal(await run(),0);
  await noLinks(1);await play(issued[0],404);await play(issued[63],404);
  await assert.rejects(api(null,stale),/409/);
  assert.equal(await count(),111);
  const excluded=await plan('audio-approve');
  assert.deepEqual([excluded.segments,excluded.held],[0,64]);
  assert.equal((await plan('audio-approve','dedao:1')).segments,0);
  await assert.rejects(plan('audio-reauthorize'),/usage/);
  await assert.rejects(plan('audio-reauthorize','dedao'),/usage/);
  const restore=await plan('audio-reauthorize','ids:r001');
  const forgedRestore=await review.readAudio(restore.batch);
  await assert.rejects(api(null,JSON.stringify({...forgedRestore,action:'audio-approve'})),/409/);
  assert.equal((await apply(restore.batch)).written,1);assert.equal((await apply(restore.batch)).written,0);
  const current=await links(1);
  assert.ok(current.every(url=>!issued.includes(url)));await play(issued[0],404);
  assert.equal(await count(),175);

  // 删除第一段，旧链接不能播出原先的第二段。第一段同 ID 回来仍暂停，后面的链接不变。
  const [missing]=rows.dedao.splice(1,1);
  await run();assert.deepEqual(await links(1),current.slice(1));
  await play(current[0],404);await play(current[1],206,'a1_2');
  rows.dedao.splice(1,0,missing);await run();
  assert.equal((await plan('audio-approve')).segments,0);
  await play(current[0],404);assert.equal((await links(1)).length,63);
  assert.equal((await apply((await plan('audio-reauthorize','ids:r001')).batch)).written,1);
  const beforeEdit=await links(1);
  assert.notEqual(beforeEdit[0],current[0]);await play(beforeEdit[0],206,'a1_1');
  // 换版、删除、新增、另一条整体消失；同一条余下的 62 段仍按原文件播放。
  const old112=(await links(112))[0];
  rows.dedao[1]=audio(1,1,'xyz');
  rows.dedao.splice(2,1);rows.dedao.push(audio(1,65));
  rows.haoduoyu=rows.haoduoyu.filter(f=>!f.Path.startsWith(path(112)));
  add(rows,113);
  assert.equal(await run(),2);
  assert.equal(await count(),172);
  assert.deepEqual(await links(1),beforeEdit.slice(2));
  await play(beforeEdit[0],404);await play(beforeEdit[1],404);
  await play(beforeEdit[2],206,'a1_3');await play(old112,404);await noLinks(113);
  assert.equal(await run(),0);
  const added=await plan('audio-approve');
  assert.deepEqual([added.recordings,added.segments],[2,3]);
  assert.equal((await apply(added.batch)).written,2);
  const renewed=await links(1);
  await play(renewed[0],206,'a1_1','yz');await play(renewed[63],206,'a1_65');
  await play((await links(113))[0],206,'a113_1');await play(beforeEdit[0],404);
  assert.equal(await count(),175);
  add(rows,112);await run();await noLinks(112);await play(old112,404);
  assert.equal((await plan('audio-approve')).segments,0);
  const old2=(await links(2))[0];
  await api(null,JSON.stringify({action:'withdraw',id:id(2)}));await run();await play(old2,404);
  await api(null,JSON.stringify({action:'release',id:id(2)}));await run();await noLinks(2);await play(old2,404);
  assert.equal(await count(),174);
  const prior=await plan('audio-reauthorize','ids:r002,r112');
  assert.equal(prior.segments,2);
  rows.haoduoyu[1]=audio(2,1,'xyz');await run();
  await assert.rejects(apply(prior.batch),/409/);await noLinks(2);
  delete rows.haoduoyu[1].Hashes.sha256;
  await assert.rejects(plan('audio-reauthorize','ids:r002'),/SHA-256/);
  const off=await plan('audio-revoke');
  assert.equal(off.segments,174);
  await apply(off.batch);await run();
  assert.equal(await count(),0);await play(renewed[63],404);await noLinks(3);
  assert.equal((await plan('audio-approve')).segments,0);

  // 撤回后内容变更、仅剩文字、文件回来、原文件搬去新的录音条目都不能进入普通批次。
  rows.haoduoyu[1]=audio(2,1,'xyz');
  const clip=rows.haoduoyu.find(f=>f.ID==='a3_1');
  const bytes=Buffer.from('mock');
  rows.haoduoyu=rows.haoduoyu.filter(f=>f!==clip);
  rows.haoduoyu.push({ID:'text3',Path:path(3)+'/语音转文字.md',Name:'语音转文字.md',Size:bytes.length,
    Hashes:{md5:hash(bytes,'md5')},bytes});
  await run();await noLinks(3);
  rows.haoduoyu.push(audio(3,1,'def'));await run();await noLinks(3);
  assert.equal((await plan('audio-approve')).segments,0);
  rows.haoduoyu.at(-1).ID='a3_new';await run();await noLinks(3);
  assert.equal((await plan('audio-approve')).segments,0);
  add(rows,114);rows.haoduoyu.at(-1).ID='a3_1';add(rows,115);
  await run();await noLinks(114);
  const single=await plan('audio-approve');
  assert.deepEqual([single.recordings,single.segments],[1,1]);
  assert.equal((await review.readAudio(single.batch)).items[0].id,id(115));
  // 上次试验版的 null 不能区分未审核与已撤回，禁止迁移时把它列为待批。
  await db.prepare("UPDATE matrix_drive_archive SET audio_json=? WHERE id='r115'")
    .bind(JSON.stringify([{id:'a115_1',name:'音频-01.mp3',approvedSha256:null}])).run();
  assert.equal((await plan('audio-approve')).segments,0);
  assert.equal((await plan('audio-reauthorize','ids:r115')).segments,1);
  assert.equal(await count(),0);
  assert.ok(!unexpected);
  const maxBody=Math.max(...postBodies.map(s=>Buffer.byteLength(s)));
  assert.ok(maxBody<=256*1024&&postBodies.every(s=>(JSON.parse(s).items?.length??0)<=20));
  t.diagnostic(JSON.stringify({initialRecordings:112,initialSegments:175,longest:64,addedOrReplaced:3,unchanged:62,
    unapprovedUrls:0,revokedInNormalBatch:0,removedUrlStatus:404,secondFileStillCorrect:true,legacyWrite:409,
    grantsLostByMissingMd5:0,approvedAfterRevoke:0,requests,downloads,maxBody,secretBytes:Buffer.byteLength(config)}));
});
