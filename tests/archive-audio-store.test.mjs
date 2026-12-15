import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Miniflare} from 'miniflare';
import {handleDriveArchive} from '../src/drive-archive.mjs';
import {ARCHIVE_AUDIO_PART} from '../src/archive-audio-store.mjs';
import {roots} from '../shared/drive-archive.mjs';
import {archiveCard,archiveMarkdown,canPlay,transcriptMs,withAudio} from '../web/drive-recordings.mjs';

const token=randomBytes(32).toString('hex'),origin='https://fixture.invalid';
const hash=(data,algo='sha256')=>createHash(algo).update(data).digest('hex');
const audio=randomBytes(ARCHIVE_AUDIO_PART*7+1234),md5=hash(audio,'md5'),sha256=hash(audio);
const item={id:'folder1',source:'dedao',kind:'recording',drive_path:roots.dedao+'/02-课堂录音/2032-01/2032-01-02_合成样例',
  previous:null,fingerprint:hash('v1'),date:'2032-01-02',title:'合成样例',category:'02-课堂录音',duration_ms:180000,
  transcript:'🟢 说话人1 [00:01:00]\n合成的话。',organized:'合成整理',audio:[{id:'file1',name:'音频.mp3',md5}]};

async function setup(t) {
  const runtime=JSON.parse(await readFile(new URL('../runtime.json',import.meta.url),'utf8'));
  const mf=new Miniflare({modules:true,cf:false,script:'export default {fetch(){return new Response("x")}}',
    compatibilityDate:runtime.compatibility_date,d1Databases:['DB','ARCHIVE_AUDIO_1','ARCHIVE_AUDIO_2'],d1Persist:false});
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  await db.prepare('CREATE TABLE matrix_control(id INTEGER,initialized INTEGER,revision INTEGER,revision_guard INTEGER)').run();
  await db.prepare('INSERT INTO matrix_control VALUES(1,1,0,0)').run();
  await db.prepare('CREATE TABLE matrix_idempotency(actor TEXT,key TEXT,request_hash TEXT,response_json TEXT,status INTEGER,created_at TEXT,PRIMARY KEY(actor,key))').run();
  const sql=await readFile(new URL('../drizzle/0034_drive_archive.sql',import.meta.url),'utf8');
  await db.batch(sql.split('--> statement-breakpoint').map(stmt=>db.prepare(stmt.trim())));
  const env={PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token,
    ARCHIVE_AUDIO_1:await mf.getD1Database('ARCHIVE_AUDIO_1'),ARCHIVE_AUDIO_2:await mf.getD1Database('ARCHIVE_AUDIO_2')};
  const call=async(path,init={},auth=true,use=env)=>{
    const url=new URL('/api/v1/drive-archive'+path,origin);
    const headers={...(auth?{authorization:'Bearer '+token,'X-Archive-Audio-Version':'2','content-type':'application/json'}:{}),...init.headers};
    return handleDriveArchive(db,new Request(url,{...init,headers}),url.pathname.slice(7),use);
  };
  const post=async body=>(await (await call('/sync/v2',{method:'POST',body:JSON.stringify(body)})).json()).data;
  const put=(part,bytes=audio.subarray(part*ARCHIVE_AUDIO_PART,(part+1)*ARCHIVE_AUDIO_PART),sum=hash(bytes),n=2)=>
    call(`/sync/v2/audio?db=${n}&file=file1&md5=${md5}&part=${part}`,{method:'PUT',body:bytes,headers:{'X-Part-Sha256':sum}});
  const version=async()=>(await (await call('/sync?media=1')).json()).data.items[0];
  const decide=async(action,extra={})=>{
    const {version:v,audio:[f]}=await version();
    return post({action,items:[{id:'folder1',version:v,audio:[{id:f.id,md5,sha256,...extra}]}]});
  };
  const detail=async()=>(await (await call('/recordings/folder1',{},false)).json()).data;
  return {db,env,call,post,put,decide,detail};
}
const copy={db:2,bytes:audio.length};


test('原声副本分块存、缺块不放行、按块播放和拖动，字节与原件一致',async t=>{
  const {env,call,post,put,decide,detail}=await setup(t);
  assert.equal((await post({items:[item]})).written,1);
  assert.deepEqual((await detail()).audio,[],'只有文字时没有播放地址');
  // 存取副本都要同步密钥，内容对不上或过大的不收。
  await assert.rejects(call('/sync/v2/audio',{},false),{status:401});
  await assert.rejects(put(0,undefined,'0'.repeat(64)),{status:400});
  await assert.rejects(put(0,randomBytes(ARCHIVE_AUDIO_PART+1)),{status:400});
  await assert.rejects(put(0,undefined,undefined,3),{status:503});
  for(const part of [0,2,3,4,5,6,7])await put(part);
  await assert.rejects(decide('audio-approve',{copy}),{status:400});
  // 问一份副本存全了没有：缺块、长度不对都算没有。
  const stored=async bytes=>(await (await call(`/sync/v2/audio?file=file1&md5=${md5}&bytes=${bytes}`)).json()).data.copy;
  assert.equal(await stored(audio.length),null);
  await put(1);
  await put(1);
  assert.deepEqual(await stored(audio.length),copy);
  assert.equal(await stored(audio.length+1),null);
  await assert.rejects(stored('x'),{status:400});
  const {data}=await (await call('/sync/v2/audio')).json();
  assert.deepEqual(data.stores.map(s=>s.db),[1,2]);
  assert.ok(data.stores[1].bytes>audio.length);
  await assert.rejects(decide('audio-approve',{copy:{db:2,bytes:audio.length+1}}),{status:400});
  assert.equal((await decide('audio-approve',{copy})).written,1);
  const [{url}]=(await detail()).audio,path=url.slice('/api/v1/drive-archive'.length);
  const play=(range,use)=>call(path,{headers:range?{Range:range}:{}},false,use);

  // 不分块的整段请求不给，一个字节都不流出。
  const whole=await play();
  assert.equal(whole.status,416);
  assert.equal(whole.headers.get('Content-Range'),'bytes */'+audio.length);
  assert.equal((await whole.arrayBuffer()).byteLength,0);
  const probe=await play('bytes=0-1');
  assert.equal(probe.status,206);
  assert.equal(probe.headers.get('Content-Range'),'bytes 0-1/'+audio.length);
  assert.deepEqual(Buffer.from(await probe.arrayBuffer()),audio.subarray(0,2));
  // 播放器要到结尾，也只给到这一块，接着要下一块。
  const got=[];
  let at=1000;
  while(at<audio.length) {
    const part=await play('bytes='+at+'-');
    assert.equal(part.status,206);
    const bytes=Buffer.from(await part.arrayBuffer());
    assert.equal(part.headers.get('Content-Range'),`bytes ${at}-${at+bytes.length-1}/${audio.length}`);
    assert.ok(bytes.length<=ARCHIVE_AUDIO_PART);
    got.push(bytes);
    at+=bytes.length;
  }
  assert.equal(got.length,8);
  assert.deepEqual(Buffer.concat(got),audio.subarray(1000));
  assert.deepEqual(Buffer.from(await (await play('bytes=-10')).arrayBuffer()),audio.subarray(-10));
  assert.equal((await play('bytes='+audio.length+'-')).status,416);
  await assert.rejects(play('bytes=0-1,5-6'),{status:416});
  // 没接上音频库时不给地址，旧地址也不假装能播。
  const {ARCHIVE_AUDIO_2,...off}=env;
  const without=await (await call('/recordings/folder1',{},false,off)).json();
  assert.deepEqual(without.data.audio,[]);
  await assert.rejects(play('bytes=0-1',off),{status:503});
});

test('重复同步不丢播放许可，撤下后旧地址失效，重新同步也不会再放出来',async t=>{
  const {db,call,post,put,decide,detail}=await setup(t);
  await post({items:[item]});
  for(const part of [0,1,2,3,4,5,6,7])await put(part);
  await decide('audio-approve',{copy});
  const [{url}]=(await detail()).audio,path=url.slice('/api/v1/drive-archive'.length);
  const play=()=>call(path,{headers:{Range:'bytes=0-1'}},false);
  assert.equal((await post({items:[item]})).written,0);
  // 只改了文字，声音没动，还能接着听。
  const edited={...item,previous:item.fingerprint,fingerprint:hash('v2'),transcript:'改过的文字'};
  assert.equal((await post({items:[edited]})).written,1);
  assert.equal((await detail()).audio[0].url,url);
  assert.equal((await play()).status,206);
  // 换了原声要重新放行，旧副本不冒充新的。
  const changed={...edited,previous:edited.fingerprint,fingerprint:hash('v3'),audio:[{...item.audio[0],md5:hash('other','md5')}]};
  await post({items:[changed]});
  assert.deepEqual((await detail()).audio,[]);
  await assert.rejects(play(),{status:404});
  const back={...edited,previous:changed.fingerprint};
  await post({items:[back]});
  await decide('audio-approve',{copy});
  const fresh=(await detail()).audio[0].url;
  assert.notEqual(fresh,url);
  // 只撤原声，文字还在。
  await decide('audio-revoke');
  assert.deepEqual((await detail()).audio,[]);
  assert.equal((await post({items:[back]})).written,0);
  await assert.rejects(decide('audio-approve',{copy}),{status:409});
  await decide('audio-reauthorize',{copy});
  const last=(await detail()).audio[0].url.slice('/api/v1/drive-archive'.length);
  // 整条撤下：页面、旧地址、重新同步都不再出现，副本也能删干净。
  await post({action:'withdraw',id:'folder1'});
  for(const again of [null,{...back,previous:back.fingerprint,fingerprint:hash('v4')},{...back,previous:null}]) {
    if(again)assert.equal((await post({items:[again]})).written,0);
    await assert.rejects(detail(),{status:404});
    await assert.rejects(call(last,{headers:{Range:'bytes=0-1'}},false),{status:404});
    assert.deepEqual((await (await call('/recordings',{},false)).json()).data.items,[]);
  }
  await db.prepare("DELETE FROM matrix_drive_archive WHERE id='folder1'").run();
  assert.equal((await post({items:[item]})).written,0,'清空重建后仍记得撤下过');
  const gone=await (await call(`/sync/v2/audio?file=file1&md5=${md5}`,{method:'DELETE'})).json();
  assert.equal(gone.data.removed,8);
});

test('听到一半整条藏起来，要不到下一块；放回以后旧地址也不复活',async t=>{
  const {call,post,put,decide,detail}=await setup(t);
  await post({items:[item]});
  for(const part of [0,1,2,3,4,5,6,7])await put(part);
  await decide('audio-approve',{copy});
  const [{url}]=(await detail()).audio,path=url.slice('/api/v1/drive-archive'.length);
  const play=(headers={})=>call(path,{headers},false);
  const first=await play({Range:'bytes=0-'});
  assert.equal((await post({action:'hide',items:[{id:'folder1',previous:item.fingerprint}]})).written,1);
  // 手上这一块已经整块取出来了，不会再往后读库。
  assert.equal((await first.arrayBuffer()).byteLength,ARCHIVE_AUDIO_PART);
  await assert.rejects(play({Range:`bytes=${ARCHIVE_AUDIO_PART}-`}),{status:404});
  await assert.rejects(play(),{status:404});
  await post({items:[{...item,previous:item.fingerprint}]});
  assert.deepEqual((await detail()).audio,[],'放回文字时声音先不给，等重新放行');
  await decide('audio-reauthorize',{copy});
  assert.notEqual((await detail()).audio[0].url,url);
  await assert.rejects(play({Range:'bytes=0-1'}),{status:404});
});

test('同步索引能只看日记或只看录音',async t=>{
  const {call,post}=await setup(t);
  const diary={id:'diary1',source:'obsidian',kind:'diary',drive_path:roots.obsidian+'/2032-01-02 合成.md',previous:null,
    fingerprint:hash('d'),date:'2032-01-02',weekday:null,title:'合成',score:null,body:'合成'};
  await post({items:[item,diary]});
  const ids=async q=>(await (await call('/sync'+q)).json()).data.items.map(row=>row.id);
  assert.deepEqual(await ids(''),['diary1','folder1']);
  assert.deepEqual(await ids('?kind=diary'),['diary1']);
  assert.deepEqual(await ids('?kind=recording'),['folder1']);
  await assert.rejects(call('/sync?kind=x'),{status:400});
});

test('得到大脑的录音先知道总时长，文字里的时间能跳；整理稿只留时间，不带图片和外链',()=>{
  const url='/api/v1/drive-archive/recordings/folder1/audio/01234567-89ab-4cde-9123-000000000001';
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
