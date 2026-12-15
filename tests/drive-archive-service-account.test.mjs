import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,verify} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {playArchiveAudio} from '../src/drive-archive-audio.mjs';
import {handleDriveArchive} from '../src/drive-archive.mjs';
import {roots} from '../shared/drive-archive.mjs';

const receiptTable='CREATE TABLE matrix_idempotency(actor TEXT,key TEXT,request_hash TEXT,response_json TEXT,status INTEGER,created_at TEXT,PRIMARY KEY(actor,key))';
const owner='00000000-0000-4000-8000-000000000001',original='00000000-0000-4000-8000-000000000002';
const allowRecording=id=>{
  const key=sha('recording:'+original),proof=sha(JSON.stringify([owner,key,'diary','web']));
  return ['CREATE TABLE matrix_recordings(id TEXT PRIMARY KEY,user_id TEXT,mode TEXT,source TEXT,status TEXT,drive_state TEXT,deleted_at INTEGER)',
    `INSERT INTO matrix_recordings VALUES('${original}','${owner}','diary','web','done','done',NULL)`,
    `INSERT INTO matrix_idempotency VALUES
      ('recording-archive-folder','${id}','${key}','{"id":"${original}"}',200,''),
      ('recording-archive-site','${key}','${proof}','"${id}"',200,'')`];
};
const email='player@fixture-'+randomBytes(6).toString('hex')+'.iam.gserviceaccount.com';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const pem=privateKey.export({format:'pem',type:'pkcs8'}).toString();
const config={type:'service_account',client_email:email,private_key:pem,private_key_id:'a'.repeat(40),dedao:'root1',haoduoyu:'root2'};
const sha=text=>createHash('sha256').update(text).digest('hex');
const folder='application/vnd.google-apps.folder';
const syntheticOrigin='http://localhost';
const path='/01-语音速记/2024-01/模拟';

test('缺配置、混用身份、单根、重复根、缺少放行或无效签名均不发请求',async()=>{
  const row={id:'r1',source:'dedao',drive_path:roots.dedao+path},file={id:'a1',name:'音频.mp3'};
  const broken={...config,private_key:'synthetic-invalid'};
  let requests=0;
  const play=(account,approvedSha256=sha('abc'))=>playArchiveAudio(new Request(syntheticOrigin,{headers:{Range:'bytes=0-'}}),
    {DRIVE_ARCHIVE_AUDIO:JSON.stringify(account)},row,{...file,approvedSha256},async()=>{requests++;});
  for(const account of [undefined,{...config,private_key:undefined},broken,{...config,private_key:pem.slice(0,128)},
    {...config,refresh_token:'fake'},{...config,sub:'test'},
    {...config,haoduoyu:undefined},{...config,haoduoyu:'root1'},{...config,client_email:'invalid'}])
    await assert.rejects(play(account),{status:503,code:'DRIVE_UNAVAILABLE'});
  await assert.rejects(play({client_id:'synthetic',client_secret:'fake',refresh_token:'fake',dedao:'root1'},null),{status:404});
  await assert.rejects(play(config,null),{status:404});
  await assert.rejects(play(config,'{}'),{status:404});
  assert.equal(requests,0);
});

test('按来源检查列表、详情与旧链接，缺配置不发链接也不访问上游',async t=>{
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(await readFile(new URL('../drizzle/0034_drive_archive.sql',import.meta.url),'utf8'));
  sql.exec(receiptTable);for(const stmt of allowRecording('r1'))sql.exec(stmt);
  const db={prepare:statement=>({bind:(...args)=>({
    first:()=>sql.prepare(statement).get(...args),all:()=>({results:sql.prepare(statement).all(...args)}),
  })})};
  const rows=['dedao','haoduoyu'].map((source,i)=>{
    const row={id:'r'+i,source,drive_path:roots[source]+path};
    const file={id:'a'+i,name:'音频.mp3',state:'approved',md5:'a'.repeat(32),playId:crypto.randomUUID(),approvedSha256:sha('abc')};
    const files=[file,{id:'held',name:'音频-02.mp3',state:'held'},{id:'pending',name:'音频-03.mp3',state:'pending'}];
    sql.prepare("INSERT INTO matrix_drive_archive(id,kind,source,title,drive_path,audio_json,fingerprint) VALUES(?,'recording',?,'',?,?,'fake')")
      .run(row.id,source,row.drive_path,JSON.stringify(files));
    return {row,file};
  });
  const env={PUBLIC_BUSINESS_MODE:'1',DAILY_NOTES_OWNER_ID:owner,DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
  const oauth={client_id:'client',client_secret:'synthetic',refresh_token:'synthetic'};
  const read=async(id='')=>{
    const route='/drive-archive/recordings'+(id?'/'+id:'');
    const response=await handleDriveArchive(db,new Request(syntheticOrigin+route),route,env);
    return (await response.json()).data;
  };
  let calls=0;
  async function check(account,enabled=[]) {
    env.DRIVE_ARCHIVE_AUDIO=typeof account==='string'?account:JSON.stringify(account);
    const {items}=await read();
    assert.equal(items.length,2);
    for(const {row,file} of rows) {
      const url='/api/v1/drive-archive/recordings/'+row.id+'/audio/'+file.playId;
      const links=enabled.includes(row.source)?[{name:file.name,url}]:[];
      const item=items.find(entry=>entry.id===row.id);
      assert.equal(item.audio_count,links.length);
      assert.deepEqual(item.audio,links);
      assert.deepEqual((await read(row.id)).audio,links);
      if(!links.length)await assert.rejects(playArchiveAudio(new Request(syntheticOrigin+url),env,row,file,
        async()=>{calls++;}),{status:503,code:'DRIVE_UNAVAILABLE'});
    }
  }
  for(const account of [undefined,'{',null,{},[],{...config,private_key:undefined},{...config,private_key:'  '},
    {...config,private_key:'invalid'},{...config,client_email:undefined},{...config,client_email:[email]},
    {...config,haoduoyu:undefined},{...config,dedao:'/'},{...config,dedao:config.haoduoyu},
    {...config,client_secret:'mixed'},{...config,sub:'mixed'},{...oauth,dedao:'root',refresh_token:' '},
    {...oauth,dedao:'root',client_id:[]},{...oauth,dedao:'root',client_secret:undefined}])await check(account);
  await check({...oauth,dedao:'root1'},['dedao']);
  await check({...oauth,type:'authorized_user',haoduoyu:'root2',dedao:'/'},['haoduoyu']);
  await check({...config,private_key_id:undefined},['dedao','haoduoyu']);
  assert.equal(calls,0);
});

// 只在内存打包归档路由。没有网站其他路由、真实绑定、生产数据或外连回退。
test('workerd 两根独立、逐段放行、签名、Range、越界和撤权',async t=>{
  const runtime=JSON.parse(await readFile(new URL('../runtime.json',import.meta.url),'utf8'));
  const {outputFiles}=await build({write:false,bundle:true,format:'esm',target:'es2022',platform:'neutral',
    external:['node:*'],stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:`
      import {handleDriveArchive} from './src/drive-archive.mjs';
      export default {async fetch(req,env) {
        try {return await handleDriveArchive(env.DB,req,new URL(req.url).pathname,env);}
        catch(e) {return Response.json({code:e.code,message:e.message},{status:e.status||500});}
      }};`}});
  const audio=JSON.stringify(config);
  const token=randomBytes(24).toString('hex'),sync=randomBytes(32).toString('hex');
  const secrets=[pem.split('\n')[1],token,sync,'PRIVATE KEY','eyJhbGci'];
  const clean=value=>!secrets.some(secret=>value.includes(secret));
  const endpoint='https://oauth2.googleapis.com/token';
  let mode='',calls=0,maxCalls=0,downloads=0,signed=0,stream=false,bad=false,stdio='';
  const fake=async req=>{
    calls++;
    const url=new URL(req.url),auth=req.headers.get('authorization');
    if(req.url===endpoint){
      const body=new URLSearchParams(await req.text());
      assert.ok(req.method==='POST'&&!auth&&body.size===2&&
        body.get('grant_type')==='urn:ietf:params:oauth:grant-type:jwt-bearer');
      const parts=body.get('assertion').split('.');
      assert.ok(parts.length===3&&verify('RSA-SHA256',Buffer.from(parts.slice(0,2).join('.')),publicKey,Buffer.from(parts[2],'base64url')));
      const [hdr,claims]=parts.slice(0,2).map(v=>JSON.parse(Buffer.from(v,'base64url')));
      assert.ok(hdr.alg==='RS256'&&hdr.kid===config.private_key_id&&hdr.typ==='JWT');
      assert.ok(claims.iss===email&&!('sub' in claims)&&claims.aud===endpoint&&
        claims.scope==='https://www.googleapis.com/auth/drive.readonly'&&claims.exp-claims.iat===300&&
        Math.abs(claims.iat-Date.now()/1000)<15);
      signed++;
      if(mode==='token')return new Response(token,{status:401});
      if(mode==='tokenRedirect')return Response.redirect(endpoint+'/other',307);
      return Response.json({access_token:token});
    }
    if(req.url==='https://media.googleusercontent.com/clip'){
      assert.ok(!auth&&req.headers.get('range')==='bytes=1-2');
      return new Response('bc',{status:206,headers:{'Content-Range':'bytes 1-2/3'}});
    }
    assert.ok(req.method==='GET'&&req.url.startsWith('https://www.googleapis.com/drive/v3/files/')&&auth==='Bearer '+token);
    const id=url.pathname.split('/').at(-1),n=id.at(-1),source=n==='1'?'dedao':'haoduoyu';
    if(url.searchParams.get('alt')==='media'){
      downloads++;stream=true;
      assert.ok(id==='a1'||id==='a2');
      if(mode==='denyMedia')return new Response(token,{status:403});
      if(mode==='redirect')return Response.redirect('https://media.googleusercontent.com/clip',302);
      if(mode==='badRedirect')return Response.redirect('https://untrusted.invalid/',302);
      const data=n==='1'?'abc':'xyz',range=req.headers.get('range');
      if(range==='bytes=5-524292')return new Response(null,{status:416,headers:{'Content-Range':'bytes */3'}});
      assert.ok(range==='bytes=1-2');
      return new Response(data.slice(1),{status:206,headers:{'Content-Range':'bytes 1-2/3','Set-Cookie':token}});
    }
    const ids=['a','r','month','category','root'].map(s=>s+n);
    const names=['音频.mp3',...path.slice(1).split('/').reverse(),roots[source]];
    const i=ids.indexOf(id);
    assert.ok(i>=0);
    if((mode==='denyRoot'&&i===4)||(mode==='denyAfter'&&stream))return new Response(token,{status:404});
    if(mode==='denyBefore'&&i===0)return new Response(token,{status:403});
    const parent=mode==='outside'&&i===3?'outside':mode==='swapped'&&i===3?'root2':ids[i+1];
    const info={name:names[i],parents:parent?[parent]:[],trashed:false,mimeType:i?folder:'audio/mpeg'};
    if(!i) {
      const fields=url.searchParams.get('fields');
      assert.ok(['size','sha256Checksum','capabilities(canDownload)'].every(f=>fields.includes(f)));
      info.size='3';
      info.capabilities={canDownload:mode!=='noDownload'};
      info.sha256Checksum=mode==='changedBefore'||mode==='changedAfter'&&stream?sha('other'):sha(n==='1'?'abc':'xyz');
    }
    return Response.json(info);
  };
  const mf=new Miniflare({cf:false,host:'127.0.0.1',port:0,modules:true,script:outputFiles[0].text,
    d1Databases:['DB'],d1Persist:false,compatibilityDate:runtime.compatibility_date,compatibilityFlags:runtime.compatibility_flags,
    bindings:{PUBLIC_BUSINESS_MODE:'1',DAILY_NOTES_OWNER_ID:owner,DRIVE_ARCHIVE_SYNC_TOKEN:sync,DRIVE_ARCHIVE_AUDIO:audio},
    handleRuntimeStdio:(...pipes)=>pipes.forEach(pipe=>pipe.on('data',chunk=>{stdio+=chunk.toString();})),
    outboundService:async req=>{try{return await fake(req);}catch{bad=true;return new Response(null,{status:502});}}});
  t.after(async()=>{await mf.dispose();assert.ok(clean(stdio),'运行时日志不得出现秘密');});
  const db=await mf.getD1Database('DB');
  const sql=await readFile(new URL('../drizzle/0034_drive_archive.sql',import.meta.url),'utf8');
  await db.batch([receiptTable,...allowRecording('r2'),...sql.split('--> statement-breakpoint')].map(stmt=>db.prepare(stmt.trim())));
  const playId=n=>'01234567-89ab-4cde-9123-00000000000'+n;
  for(const [n,source] of [[1,'dedao'],[2,'haoduoyu']]){
    const files=[{id:'a'+n,name:'音频.mp3',state:'approved',md5:'a'.repeat(32),playId:playId(n),approvedSha256:sha(n===1?'abc':'xyz')},{id:'unknown',name:'音频-02.mp3'}];
    await db.prepare("INSERT INTO matrix_drive_archive(id,kind,source,title,drive_path,audio_json,fingerprint) VALUES(?,'recording',?,'',?,?,'fake')")
      .bind('r'+n,source,roots[source]+path,JSON.stringify(files)).run();
  }
  async function get(scenario,status,n=1,range='bytes=1-2',part=0){
    mode=scenario;calls=0;stream=false;
    const res=await mf.dispatchFetch(syntheticOrigin+'/drive-archive/recordings/r'+n+'/audio/'+(part===0?playId(n):playId(9)),
      {headers:range?{Range:range}:{}});
    const body=await res.text();
    assert.ok(!bad&&clean(body+JSON.stringify([...res.headers])),scenario+' 发生意外请求或泄漏');
    assert.equal(res.status,status,scenario);
    if(status===206){
      assert.equal(body,n===1?'bc':'yz');
      assert.equal(res.headers.get('Content-Range'),'bytes 1-2/3');
      assert.equal(res.headers.get('Cache-Control'),'private, no-store');
    } else if(status===416&&(range===null||range==='bytes=5-')) {
      assert.equal(body,'');
      assert.equal(res.headers.get('Content-Range'),range?'bytes */3':null);
    }
    else assert.ok(body.startsWith('{"code":')&&!res.headers.has('Content-Range'));
    maxCalls=Math.max(maxCalls,calls);
    assert.ok(calls<=(scenario==='redirect'?8:7));
  }
  await get('unapproved',404,1,'bytes=1-2',1);assert.equal(calls,0);
  await get('multi',416,1,'bytes=0-1,2-3');assert.equal(calls,0);
  await get('first',206);await get('second',206,2);
  await get('whole',416,1,null);assert.equal(calls,0,'不分块的整份请求不去问 Drive');
  await get('pastEnd',416,1,'bytes=5-');
  assert.equal(signed,3);assert.equal(downloads,3);
  for(const [scenario,status] of Object.entries({swapped:404,outside:404,denyBefore:503,denyRoot:404,
    noDownload:404,changedBefore:404,token:503,tokenRedirect:503}))await get(scenario,status);
  // 声音和目录同时去问，先取到的声音只留在内存，没核对完一个字节也不发出去。
  assert.equal(downloads,9);
  for(const [scenario,status] of Object.entries({denyMedia:503,badRedirect:503,denyAfter:404,changedAfter:404}))
    await get(scenario,status);
  assert.equal(downloads,13);
  await get('redirect',206);
  assert.equal(calls,8);
  await db.prepare("UPDATE matrix_drive_archive SET visibility='withdrawn' WHERE id='r1'").run();
  await get('withdrawn',404);assert.equal(calls,0);
  assert.ok(Buffer.byteLength(audio)<5000);
  t.diagnostic(JSON.stringify({maxCalls,signed,downloads,secretBytes:Buffer.byteLength(audio)}));
});
