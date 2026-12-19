import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Miniflare} from 'miniflare';
import {handleDriveArchive} from '../src/drive-archive.mjs';
import {archiveAudioChunk} from '../src/drive-archive-audio.mjs';
import {roots} from '../shared/drive-archive.mjs';
import {announceSlow,archiveCard,archiveMarkdown,canPlay,transcriptMs,withAudio} from '../web/drive-recordings.mjs';

const token=randomBytes(32).toString('hex'),origin='https://fixture.invalid';
const hash=(data,algo='sha256')=>createHash(algo).update(data).digest('hex');
const audio=randomBytes(archiveAudioChunk*3+1234),md5=hash(audio,'md5'),sha256=hash(audio);
// 网址里的编号是另取的，真正的目录编号 home、month、category 只在库里。
const item={id:'r-opaque1',source:'dedao',kind:'recording',drive_path:roots.dedao+'/02-课堂录音/2032-01/2032-01-02_合成样例',
  previous:null,fingerprint:hash('v1'),date:'2032-01-02',title:'合成样例',category:'02-课堂录音',duration_ms:180000,
  transcript:'🟢 说话人1 [00:01:00]\n合成的话。',organized:'合成整理',audio:[{id:'file1',name:'音频.mp3',md5}]};
const folders=['home','month','category'];
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const account=JSON.stringify({type:'service_account',client_email:'player@synthetic.iam.gserviceaccount.com',
  private_key:privateKey.export({format:'pem',type:'pkcs8'}).toString(),dedao:'rootdedao',haoduoyu:'roothaoduoyu'});

async function setup(t) {
  const runtime=JSON.parse(await readFile(new URL('../runtime.json',import.meta.url),'utf8'));
  const mf=new Miniflare({modules:true,cf:false,script:'export default {fetch(){return new Response("x")}}',
    compatibilityDate:runtime.compatibility_date,d1Databases:['DB'],d1Persist:false});
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  await db.prepare('CREATE TABLE matrix_control(id INTEGER,initialized INTEGER,revision INTEGER,revision_guard INTEGER)').run();
  await db.prepare('INSERT INTO matrix_control VALUES(1,1,0,0)').run();
  await db.prepare('CREATE TABLE matrix_idempotency(actor TEXT,key TEXT,request_hash TEXT,response_json TEXT,status INTEGER,created_at TEXT,PRIMARY KEY(actor,key))').run();
  const sql=await readFile(new URL('../drizzle/0034_drive_archive.sql',import.meta.url),'utf8');
  await db.batch(sql.split('--> statement-breakpoint').map(stmt=>db.prepare(stmt.trim())));
  // 假的 Google Drive：一个放行过的声音，同目录还有文字稿和没放行的另一个声音。
  const drive={asked:[],signed:0,body:audio,version:'7',wait:()=>{},expires:3600,
    nodes:{file1:['音频.mp3','home'],file2:['音频-02.mp3','home'],note1:['语音转文字.md','home'],
      home:['2032-01-02_合成样例','month'],month:['2032-01','category'],category:['02-课堂录音','rootdedao'],rootdedao:[roots.dedao,null]}};
  const real=globalThis.fetch;
  globalThis.fetch=async(url,init={})=>{
    const u=new URL(url);
    if(u.hostname==='oauth2.googleapis.com'){drive.signed++;return Response.json({access_token:'fixture',expires_in:drive.expires});}
    assert.equal(u.origin,'https://www.googleapis.com');
    const id=u.pathname.split('/').at(-1),media=u.searchParams.has('alt');
    drive.asked.push(media?'声音:'+id:id);
    const refused=await drive.wait(id,media,init);
    if(refused)return refused;
    const [name,parent]=drive.nodes[id]??[];
    if(!name)return new Response(null,{status:404});
    if(media) {
      const [,from,to]=/^bytes=(\d+)-(\d+)$/.exec(init.headers.Range),end=Math.min(Number(to),drive.body.length-1);
      if(Number(from)>=drive.body.length)return new Response(null,{status:416});
      return new Response(drive.body.subarray(Number(from),end+1),{status:206,headers:{'Content-Range':`bytes ${from}-${end}/${drive.body.length}`}});
    }
    return Response.json({name,parents:parent?[parent]:[],trashed:false,...(id.startsWith('file')?
      {mimeType:'audio/mpeg',size:String(drive.body.length),version:drive.version,sha256Checksum:hash(drive.body),capabilities:{canDownload:true}}:
      {mimeType:'application/vnd.google-apps.folder'})});
  };
  t.after(()=>{globalThis.fetch=real;});
  // 每个用例的配置都不同，免得用到别的用例留在内存里的短令牌。
  const env={PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token,DRIVE_ARCHIVE_AUDIO:JSON.stringify({...JSON.parse(account),private_key_id:hash(randomBytes(8))})};
  const call=async(path,init={},auth=true,use=env)=>{
    const url=new URL('/api/v1/drive-archive'+path,origin);
    const headers={...(auth?{authorization:'Bearer '+token,'X-Archive-Audio-Version':'2','content-type':'application/json'}:{}),...init.headers};
    return handleDriveArchive(db,new Request(url,{...init,headers}),url.pathname.slice(7),use);
  };
  const post=async body=>(await (await call('/sync/v2',{method:'POST',body:JSON.stringify(body)})).json()).data;
  const version=async()=>(await (await call('/sync?media=1')).json()).data.items[0];
  const decide=async(action,extra={folders})=>{
    const {version:v,audio:[f]}=await version();
    return post({action,items:[{id:item.id,version:v,audio:[{id:f.id,md5,sha256,...extra}]}]});
  };
  const detail=async()=>(await (await call('/recordings/'+item.id,{},false)).json()).data;
  const address=async()=>(await detail()).audio[0].url.slice('/api/v1/drive-archive'.length);
  const play=(path,range,use)=>call(path,{headers:range?{Range:range}:{}},false,use);
  return {db,env,drive,call,post,decide,detail,address,play};
}

test('声音现去 Drive 取：一次最多一块，拖动、分块拼回去和原件一致，网站不存声音',async t=>{
  const {db,env,drive,call,post,decide,detail,address,play}=await setup(t);
  assert.equal((await post({items:[item]})).written,1);
  assert.deepEqual((await detail()).audio,[],'没放行时没有播放地址');
  for(const bad of [[],['home','a b'],'home',['a','b','c','d','e']])await assert.rejects(decide('audio-approve',{folders:bad}),{status:400});
  assert.equal((await decide('audio-approve')).written,1);
  const path=await address();

  // 不分块的整份请求不给，也不去问 Drive。
  const whole=await play(path);
  assert.equal(whole.status,416);
  assert.equal((await whole.arrayBuffer()).byteLength,0);
  assert.equal(drive.asked.length,0);
  const probe=await play(path,'bytes=0-1');
  assert.equal(probe.status,206);
  assert.equal(probe.headers.get('Content-Range'),'bytes 0-1/'+audio.length);
  assert.equal(probe.headers.get('Cache-Control'),'private, no-store');
  assert.deepEqual(Buffer.from(await probe.arrayBuffer()),audio.subarray(0,2));
  const got=[];
  let at=1000;
  while(at<audio.length) {
    const part=await play(path,'bytes='+at+'-');
    assert.equal(part.status,206);
    const bytes=Buffer.from(await part.arrayBuffer());
    assert.equal(part.headers.get('Content-Range'),`bytes ${at}-${at+bytes.length-1}/${audio.length}`);
    assert.ok(bytes.length<=archiveAudioChunk);
    got.push(bytes);
    at+=bytes.length;
  }
  assert.equal(got.length,4);
  assert.deepEqual(Buffer.concat(got),audio.subarray(1000));
  assert.deepEqual(Buffer.from(await (await play(path,'bytes=-10')).arrayBuffer()),audio.subarray(-10));
  const past=await play(path,'bytes='+audio.length+'-');
  assert.equal(past.status,416);
  assert.equal(past.headers.get('Content-Range'),'bytes */'+audio.length);
  for(const range of ['bytes=0-1,5-6','bytes=-','x'])await assert.rejects(play(path,range),{status:416});
  assert.equal(drive.signed,1,'短令牌留在内存里，不用每一块都重新换');
  // 库里只有编号和文字，一个字节的声音都没有。
  const [{size}]=(await db.prepare('SELECT length(audio_json) AS size FROM matrix_drive_archive').all()).results;
  assert.ok(size<600);
  // 没配钥匙就不给地址，旧地址也不假装能播。
  const {DRIVE_ARCHIVE_AUDIO,...off}=env;
  assert.deepEqual((await (await call('/recordings/'+item.id,{},false,off)).json()).data.audio,[]);
  await assert.rejects(play(path,'bytes=0-1',off),{status:503});
});

test('记下目录编号就能同时去问，首次出声少等几个来回；多记了照样逐层核对，没记就不播',async t=>{
  const {drive,post,decide,address,play}=await setup(t);
  await post({items:[item]});
  await decide('audio-approve');
  let open=0,most=0;
  drive.wait=async()=>{most=Math.max(most,++open);await new Promise(r=>setTimeout(r,5));open--;};
  assert.equal((await play(await address(),'bytes=0-1')).status,206);
  assert.equal(most,5,'声音的信息、三层目录和根目录一起问');
  drive.wait=()=>{};
  drive.nodes.elsewhere=['x','y'];
  for(const [extra,status] of [[{folders:['home','elsewhere']},206],[{},404]]) {
    await decide('audio-revoke');
    await decide('audio-reauthorize',extra);
    const answer=play(await address(),'bytes=0-1');
    if(status===206)assert.equal((await answer).status,206);
    else await assert.rejects(answer,{status},'网址编号对不上真目录');
  }
});

test('地址只认放行过的那个声音：同目录的文字稿、别的声音、挪走或换过的文件都拿不到',async t=>{
  const {db,call,drive,post,decide,detail,address,play}=await setup(t);
  await post({items:[{...item,audio:[...item.audio,{id:'file2',name:'音频-02.mp3',md5:hash('other','md5')}]}]});
  await decide('audio-approve');
  const path=await address(),base='/recordings/'+item.id+'/audio/';
  assert.equal((await detail()).audio.length,1,'没放行的那段不给地址');
  for(const guess of ['file1','file2','note1','home','0','1',hash('x').slice(0,36),crypto.randomUUID()])
    await assert.rejects(play(base+guess,'bytes=0-1'),{status:404});
  assert.equal(drive.asked.length,0,'猜的地址不会去问 Drive');
  // 公开的内容里没有任何 Drive 编号。
  for(const route of ['/recordings','/recordings/'+item.id])
    assert.ok(!/file1|file2|"home|month"|category"[,\]]|folders|sha256|md5/i.test(await (await call(route,{},false)).text()));
  const change=async(edit,undo)=>{edit();await assert.rejects(play(path,'bytes=0-1'),{status:404});undo();};
  await change(()=>{drive.nodes.file1=['音频.mp3','elsewhere'];},()=>{drive.nodes.file1=['音频.mp3','home'];});
  await change(()=>{drive.nodes.file1=['改名.mp3','home'];},()=>{drive.nodes.file1=['音频.mp3','home'];});
  await change(()=>{drive.nodes.category=['02-课堂录音','elsewhere'];},()=>{drive.nodes.category=['02-课堂录音','rootdedao'];});
  await change(()=>{drive.body=randomBytes(50);},()=>{drive.body=audio;});
  // 库里的文件编号就算被换成文字稿，名字和格式也对不上。
  await db.prepare("UPDATE matrix_drive_archive SET audio_json=replace(audio_json,'\"file1\"','\"note1\"')").run();
  await assert.rejects(play(path,'bytes=0-1'),{status:404});
});

test('给出去的一定是放行的那一版：取之前就换了、取的时候换、换了又换回来，都拿不到没放行的内容',async t=>{
  const {drive,post,decide,address,play}=await setup(t);
  await post({items:[item]});
  await decide('audio-approve');
  const path=await address(),other=randomBytes(audio.length),asked=()=>drive.asked.filter(id=>id.startsWith('声音')).length;
  const swap=(body,version)=>{drive.body=body;drive.version=version;};
  // 已经换成等长的另一版：声音都不去取。
  swap(other,'8');
  await assert.rejects(play(path,'bytes=0-1'),{status:404});
  assert.equal(asked(),0);
  // 换回放行的那一版就能播；修订号变大不要紧，只要取的前后一样。
  swap(audio,'9');
  assert.deepEqual(Buffer.from(await (await play(path,'bytes=0-1')).arrayBuffer()),audio.subarray(0,2));
  // 取的时候换成另一版，没换回来。
  drive.wait=(id,media)=>{if(media)swap(other,'10');};
  await assert.rejects(play(path,'bytes=0-1'),{status:404});
  // 取的时候换成另一版，核对之前又换回来：指纹对得上，修订号对不上。
  swap(audio,'11');
  let taken=false;
  drive.wait=(id,media)=>{if(media){swap(other,'12');taken=true;}else if(taken&&id==='file1')swap(audio,'13');};
  for(const range of ['bytes=0-1','bytes=-2','bytes=0-']) {
    taken=false;
    swap(audio,'11');
    await assert.rejects(play(path,range),{status:503});
    assert.equal(taken,true);
  }
  // 读不到修订号就不给。
  drive.wait=()=>{};
  for(const version of [undefined,'',7]){swap(audio,version);await assert.rejects(play(path,'bytes=0-1'),{status:404});}
  swap(audio,'14');
  assert.equal((await play(path,'bytes=0-1')).status,206);
});

test('听到一半撤下，要不到下一块；取的时候撤下，这一块也不发；放回以后旧地址不复活',async t=>{
  const {drive,post,decide,detail,address,play}=await setup(t);
  await post({items:[item]});
  await decide('audio-approve');
  const path=await address(),hide=()=>post({action:'hide',items:[{id:item.id,previous:item.fingerprint}]});
  assert.equal((await (await play(path,'bytes=0-')).arrayBuffer()).byteLength,archiveAudioChunk);
  drive.wait=async(id,media)=>{if(media){drive.wait=()=>{};assert.equal((await hide()).written,1);}};
  await assert.rejects(play(path,`bytes=${archiveAudioChunk}-`),{status:404});
  drive.asked=[];
  await assert.rejects(play(path,`bytes=${archiveAudioChunk}-`),{status:404});
  assert.equal(drive.asked.length,0);
  await post({items:[{...item,previous:item.fingerprint}]});
  assert.deepEqual((await detail()).audio,[],'放回文字时声音先不给，等重新放行');
  await decide('audio-reauthorize');
  const fresh=await address();
  assert.notEqual(fresh,path);
  await assert.rejects(play(path,'bytes=0-1'),{status:404});
  // 长期撤下以后，重新同步也不会再放出来。
  await post({action:'withdraw',id:item.id});
  await assert.rejects(play(fresh,'bytes=0-1'),{status:404});
  assert.equal((await post({items:[{...item,previous:item.fingerprint,fingerprint:hash('v4')}]})).written,0);
  await assert.rejects(detail(),{status:404});
});

test('重复同步不丢许可；只改文字还能接着听，换了原声要重新放行',async t=>{
  const {post,decide,detail,address,play}=await setup(t);
  await post({items:[item]});
  await decide('audio-approve');
  const path=await address();
  assert.equal((await post({items:[item]})).written,0);
  const edited={...item,previous:item.fingerprint,fingerprint:hash('v2'),transcript:'改过的文字'};
  assert.equal((await post({items:[edited]})).written,1);
  assert.equal(await address(),path);
  assert.equal((await play(path,'bytes=0-1')).status,206);
  await post({items:[{...edited,previous:edited.fingerprint,fingerprint:hash('v3'),audio:[{...item.audio[0],md5:hash('other','md5')}]}]});
  assert.deepEqual((await detail()).audio,[]);
  await assert.rejects(play(path,'bytes=0-1'),{status:404});
});

test('Drive 慢、断网、限流、钥匙作废，都很快回人话，不会一直等',async t=>{
  const {env,drive,post,decide,address,play}=await setup(t);
  await post({items:[item]});
  await decide('audio-approve');
  const path=await address(),trouble={status:503,code:'DRIVE_UNAVAILABLE',message:/Google Drive 暂时没给出声音/};
  const real=AbortSignal.timeout;
  t.after(()=>{AbortSignal.timeout=real;});
  AbortSignal.timeout=ms=>{assert.equal(ms,8000);return real.call(AbortSignal,30);};
  drive.wait=(id,media,init)=>new Promise((ok,no)=>{const keep=setTimeout(ok,5000);init.signal.addEventListener('abort',()=>{clearTimeout(keep);no(init.signal.reason);});});
  const started=Date.now();
  await assert.rejects(play(path,'bytes=0-'),trouble);
  assert.ok(Date.now()-started<2000);
  AbortSignal.timeout=real;
  drive.wait=()=>{throw new TypeError('fetch failed');};
  await assert.rejects(play(path,'bytes=0-'),trouble);
  for(const status of [403,429,500]){drive.wait=()=>new Response('x',{status});await assert.rejects(play(path,'bytes=0-'),trouble);}
  // 内存里的令牌被拒以后作废，下一次重新换。
  const signed=drive.signed;
  drive.wait=()=>new Response('x',{status:401});
  await assert.rejects(play(path,'bytes=0-'),trouble);
  drive.wait=()=>{};
  assert.equal((await play(path,'bytes=0-1')).status,206);
  assert.equal(drive.signed,signed+1);
  // 换了钥匙就不再用旧钥匙换来的令牌。
  assert.equal((await play(path,'bytes=0-1',{...env,DRIVE_ARCHIVE_AUDIO:env.DRIVE_ARCHIVE_AUDIO+' '})).status,206);
  assert.equal(drive.signed,signed+2);
});

test('同步索引能只看日记或只看录音；音频副本的接口已经没有了',async t=>{
  const {call,post}=await setup(t);
  const diary={id:'diary1',source:'obsidian',kind:'diary',drive_path:roots.obsidian+'/2032-01-02 合成.md',previous:null,
    fingerprint:hash('d'),date:'2032-01-02',weekday:null,title:'合成',score:null,body:'合成'};
  await post({items:[item,diary]});
  const ids=async q=>(await (await call('/sync'+q)).json()).data.items.map(row=>row.id);
  assert.deepEqual(await ids(''),['diary1',item.id]);
  assert.deepEqual(await ids('?kind=diary'),['diary1']);
  assert.deepEqual(await ids('?kind=recording'),[item.id]);
  await assert.rejects(call('/sync?kind=x'),{status:400});
  for(const method of ['GET','PUT','DELETE'])
    await assert.rejects(call('/sync/v2/audio?db=1&file=file1&md5='+md5+'&part=0',{method,...(method==='PUT'?{body:'x'}:{})}),{status:404});
});

test('等 4 秒还没出声就说一句；出声、暂停、出错都不再提示',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const said=[],audio=Object.assign(new EventTarget(),{paused:false,isConnected:true,readyState:0,error:null,
    src:origin+'/api/v1/drive-archive/recordings/r1/audio/x'});
  const fire=name=>audio.dispatchEvent(new Event(name));
  announceSlow(audio,message=>said.push(message));
  announceSlow(audio,message=>said.push(message));
  fire('play');t.mock.timers.tick(3900);assert.equal(said.length,0);
  t.mock.timers.tick(200);assert.deepEqual(said,['正在从 Google Drive 取声音，稍等一下']);
  for(const end of ['playing','pause','error']){fire('waiting');t.mock.timers.tick(1000);fire(end);t.mock.timers.tick(9000);}
  audio.readyState=4;fire('seeking');t.mock.timers.tick(9000);
  audio.paused=true;audio.readyState=0;fire('waiting');t.mock.timers.tick(9000);
  audio.paused=false;audio.src=origin+'/api/v1/recordings/r1/segments/1/audio';fire('waiting');t.mock.timers.tick(9000);
  assert.equal(said.length,1);
});

test('得到大脑的录音先知道总时长，文字里的时间能跳；整理稿只留时间，不带图片和外链',()=>{
  const url='/api/v1/drive-archive/recordings/'+item.id+'/audio/01234567-89ab-4cde-9123-000000000001';
  const row={...item,audio:[{name:'音频.mp3',url}]},detail=withAudio(archiveCard(row),row);
  assert.equal(canPlay(detail),true);
  assert.equal(detail.duration_ms,180000);
  assert.equal(transcriptMs(detail,60000),60000);
  assert.equal(transcriptMs(detail,180000),null);
  const silent=withAudio(archiveCard({...row,audio:[]}),{...row,audio:[]});
  assert.equal(silent.status_label,'暂无原声');
  assert.equal(silent.duration_ms,null);
  const html=archiveMarkdown('### 小节\n![图](https://example.invalid/a.png?Signature=x)\n- 要点 [00:01:00](https://getnotes.seek:60) <b>');
  assert.equal(html,'<h5>小节</h5><ul><li>要点 [00:01:00] &lt;b&gt;</li></ul>');
});

test('Muse external bearer reads only approved Drive audio, cannot edit transcript or bypass withdrawal',async t=>{
  const {default:worker}=await import('../dist/server/index.js');
  const {fixture}=await import('./harness.mjs');
  const {db}=await fixture(t);
  const {env}=await setup(t);
  const owner=(await db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const secret='hdys_'+randomBytes(32).toString('hex'),playId=crypto.randomUUID();
  await db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(crypto.randomUUID(),'test',hash(secret),'[]',JSON.stringify(['service:assistant:'+owner+':0:-']),new Date().toISOString()).run();
  const approved={...item.audio[0],state:'approved',playId,approvedSha256:sha256,folders};
  await db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,title,drive_path,audio_json,visibility,fingerprint,transcript)
    VALUES(?,'recording','dedao',?,?,?,'public',?,?)`).bind(item.id,item.title,item.drive_path,JSON.stringify([approved]),item.fingerprint,item.transcript).run();
  const settings={...env,PUBLIC_BUSINESS_MODE:undefined,DB:db,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,
    MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1'};
  const path='/api/v1/drive-archive/recordings/'+item.id;
  const call=(path,method='GET')=>worker.fetch(new Request(origin+path,{method,headers:{Authorization:'Bearer '+secret,Range:'bytes=0-1'}}),settings);
  const {data}=await (await call(path)).json();
  assert.equal(data.transcript,item.transcript);
  const url=data.audio[0].url;
  const response=await call(url);
  assert.equal(response.status,206);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),audio.subarray(0,2));
  assert.equal((await call(path,'PATCH')).status,403);
  await db.prepare("UPDATE matrix_drive_archive SET visibility='withdrawn' WHERE id=?").bind(item.id).run();
  assert.equal((await call(url)).status,404);
});
