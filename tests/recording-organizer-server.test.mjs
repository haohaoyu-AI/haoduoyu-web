import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {formatStamp} from '../src/recording-organize.mjs';
import {beijingDay} from '../src/lib/time.mjs';

// 服务器自己推的自动整理：归档服务（东京每五分钟的转写任务）签了名来问、来做，网页和 App 都不在场。
// 全部是合成原文、合成回答、当场生成的签名钥匙，不连任何服务商。
const line=i=>`[${formatStamp(i*10000)}] 第 ${i} 句，讲供给和需求。`;
const words=length=>{let out='';for(let i=0;out.length<length;i++)out+=(i?'\n':'')+line(i);return out.slice(0,length).trim();};
const answer=text=>Response.json({status:'completed',usage:{input_tokens:1000,output_tokens:100},
  output:[{type:'message',content:[{type:'output_text',text}]}]});
const inputOf=call=>call.body.input.at(-1).content,systemOf=call=>call.body.input[0].content;
const LONG_AGO=16*60000;

function audioDb() {
  const db=new DatabaseSync(':memory:');
  const bindable=sql=>{
    const stmt=db.prepare(sql);
    const bound=params=>({
      bind(...args){return bound(args.map(value=>value instanceof Uint8Array?Buffer.from(value):value));},
      async run(){const info=stmt.run(...(params||[]));return {meta:{changes:Number(info.changes??0)}};},
      async first(){return stmt.get(...(params||[]))??null;},
      async all(){return {results:stmt.all(...(params||[]))};},
    });
    return bound([]);
  };
  return {prepare:bindable,batch:statements=>Promise.all(statements.map(statement=>statement.run()))};
}
function signed(privateKey,origin,path,method,raw,nonce=randomBytes(16).toString('base64url')) {
  const created=Math.floor(Date.now()/1000),post=method==='POST';
  const covered=post?'"@method" "@target-uri" "content-digest"':'"@method" "@target-uri"';
  const params=`(${covered});created=${created};expires=${created+60};nonce="${nonce}";keyid="synthetic-archive";alg="ed25519";tag="recording-sync-v1"`;
  const digest=post?'sha-256=:'+createHash('sha256').update(raw).digest('base64')+':':null;
  const lines=['"@method": '+method,'"@target-uri": '+origin+path,...(post?['"content-digest": '+digest]:[]),'"@signature-params": '+params];
  return {'Signature-Input':'recording='+params,Signature:'recording=:'+sign(null,Buffer.from(lines.join('\n')),privateKey).toString('base64')+':',
    ...(post?{'Content-Digest':digest,'Content-Type':'application/json'}:{})};
}

async function setup(t) {
  const app=await fixture(t),session=await app.login(),owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const calls=[],waits=[],site={reply:null};
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',
    DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',OPENAI_API_KEY:'synthetic-'+'k'.repeat(24),
    AI_KEYS_ENCRYPTION_SECRET:randomBytes(32).toString('hex'),RECORDING_AUDIO:audioDb(),
    DIARY_TITLE_ARCHIVE_KEYS:JSON.stringify({'synthetic-archive':publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')}),
    REVIEW_AI_FETCH:async(url,init)=>{
      const call={url:String(url),body:JSON.parse(init.body)};calls.push(call);
      const made=await site.reply?.(call,calls.length);if(made)return made;
      const merging=systemOf(call).includes('合成整段录音的总结'),at=/\[([\d:]+)\]/.exec(inputOf(call))?.[1];
      return answer(JSON.stringify(merging?{title:'经济学一课',one_line:'供给和需求',points:['总要点一','总要点二']}:
        {title:'这一部分',one_line:'小结',points:['要点'],outline:[{at,text:'开头'}],quotes:['原话 '+at]}));
    }};
  const send=async(path,init)=>{
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,init),env,{waitUntil:work=>waits.push(work)});
    return {status:res.status,...await res.json()};
  };
  // 主人在网页上：带登录。
  const call=(path,method='GET',body,headers={})=>send(path,{method,headers:{Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin,
    ...(body&&!Buffer.isBuffer(body)?{'Content-Type':'application/json'}:{}),...headers},...(body?{body:Buffer.isBuffer(body)?body:JSON.stringify(body)}:{})});
  // 归档服务：只有签名，没有任何登录。
  const sync=(path,body,more={})=>{
    const method=body===undefined?'GET':'POST',raw=body===undefined?null:Buffer.from(typeof body==='string'?body:JSON.stringify(body));
    return send(path,{method,headers:{...signed(privateKey,app.origin,'/api/v1'+path,method,raw,more.nonce),...more.headers},...(raw?{body:raw}:{})});
  };
  await call('/recordings');
  const add=async(transcript,more={})=>{
    const row={id:randomUUID(),mode:'long',source:'app',title:null,started_at:Date.now(),duration_ms:60000,status:'done',organized:null,deleted_at:null,...more};
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,organized,
      audio_store,drive_state,version,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,'2026-12-22','recording',?,?,?,'none','pending',1,?,?,?)`)
      .bind(row.id,owner,row.mode,row.source,row.title,row.started_at,row.duration_ms,row.status,transcript,row.organized,row.started_at,row.started_at,row.deleted_at).run();
    return row.id;
  };
  const queue=()=>sync('/recording-sync/organize-queue'),step=(id,version=1,more={auto:true})=>sync(`/recording-sync/${id}/organize`,{version,...more});
  const saved=id=>app.db.prepare('SELECT title,transcript,organized,version,status FROM matrix_recordings WHERE id=?').bind(id).first();
  const job=id=>app.db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind('recording-organize:'+id).first().then(row=>row&&JSON.parse(row.detail_json));
  const setJob=(id,change)=>job(id).then(value=>app.db.prepare('UPDATE matrix_audit SET detail_json=? WHERE id=?')
    .bind(JSON.stringify(change(value)),'recording-organize:'+id).run());
  const auto=async on=>call('/ai-providers/settings','PUT',{expected_version:(await call('/ai-providers')).data.version,auto_organize:on});
  const use=count=>Promise.all(Array.from({length:count},(_,i)=>app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'review-ai:'+owner,'review-ai.run','review-ai:runs:'+beijingDay(Date.now()),JSON.stringify({id:'x'+i,feature:'todo',phase:'started'}),new Date().toISOString()).run()));
  return {app,env,owner,calls,waits,site,call,sync,send,add,queue,step,saved,job,setJob,auto,use,privateKey};
}

test('网页和 App 全关：录完、东京交回正式稿，只凭签名一步步做完，结果回到同一条；原声、原文、分段一个字不动',async t=>{
  const {call,sync,queue,step,auto,calls,saved,app}=await setup(t);
  await auto(true);
  // 主人录了一条长录音、传完原声就关掉了网页。这以后再没有带登录的请求。
  const id=randomUUID(),base='/recordings/'+id;
  assert.equal((await call('/recordings','POST',{id,mode:'long',source:'web',started_at:Date.now(),duration_ms:0})).status,200);
  const texts=[words(15000),words(15000).split('\n').reverse().join('\n')],parts=[];
  for(const [i,text] of texts.entries()) {
    const raw=Buffer.alloc(5000,i+1),sha256=createHash('sha256').update(raw).digest('hex');
    const put=await call(`${base}/segments/${i+1}`,'PUT',raw,{'Content-Type':'audio/mp4','X-Segment-Start-Ms':String(i*300000),'X-Segment-Duration-Ms':'300000',
      'X-Audio-Sha256':sha256,'X-Audio-Bytes':String(raw.length)});
    assert.equal(put.status,200,JSON.stringify(put));
    parts.push({seq:i+1,sha256,text});
  }
  assert.equal((await call(base+'/finish','POST')).data.status,'transcribing');
  assert.deepEqual((await queue()).data,{on:true,items:[]},'还没有正式稿，不整理');
  assert.equal((await step(id)).error.code,'NOT_READY');
  // 东京：取到这条、交回文字。
  const jobs=(await sync('/recording-sync/long-queue')).data.items;
  assert.deepEqual(jobs.map(item=>item.id),[id]);
  const done=await sync(`/recording-sync/${id}/long-result`,{version:jobs[0].version,segments:parts});
  assert.equal(done.status,200,JSON.stringify(done));assert.equal(done.data.status,'done');
  const transcript=texts.join('\n');
  assert.equal((await saved(id)).transcript,transcript);assert.equal(calls.length,0);
  // 接着问该整理哪些、一步步做：两部分各一次，再合一次。
  const listed=(await queue()).data;
  assert.deepEqual(listed,{on:true,items:[{id,version:done.data.version}]});
  const states=[];let version=done.data.version;
  for(let i=0;i<3;i++) {
    const made=await step(id,version);
    assert.equal(made.status,200,JSON.stringify(made));states.push([made.data.state,made.data.done,made.data.total]);
    if(i<2){assert.equal((await saved(id)).organized,null,'整份做完以前什么都不写进录音');assert.deepEqual((await queue()).data.items,[{id,version}]);}
    else version=made.data.version;
  }
  assert.deepEqual(states,[['paused',1,3],['paused',2,3],['done',3,3]]);
  assert.equal(calls.length,3);assert.equal(calls.slice(0,2).map(inputOf).join(''),transcript);
  assert.deepEqual((await queue()).data.items,[]);
  // 迟到的、重复的回调：版本已经变了，不再花钱。
  assert.equal((await step(id,done.data.version)).error.code,'VERSION_CONFLICT');
  assert.equal((await step(id,version)).error.code,'AUTO_ORGANIZE_OFF');
  assert.equal((await sync(`/recording-sync/${id}/long-result`,{version:jobs[0].version,segments:parts})).status,409);
  assert.equal(calls.length,3);
  // 主人后来打开：同一条里是整理稿，原文和每段文字、原声都没变。
  const row=await saved(id),made=JSON.parse(row.organized);
  assert.equal(row.transcript,transcript);assert.equal(row.status,'done');assert.equal(row.title,'经济学一课');
  assert.deepEqual(made.points,['总要点一','总要点二']);assert.equal(made.outline.length,2);assert.ok(made.outline.every(item=>transcript.includes('['+item.at+']')));
  const detail=(await call(base)).data;
  assert.equal(detail.id,id);assert.equal(detail.status_label,'AI 整理好了');assert.equal(detail.transcript,transcript);assert.equal(detail.organize.state,'done');
  assert.match(detail.markdown,/总要点一/);assert.equal(detail.audio_bytes,10000);
  assert.deepEqual(detail.segments.map(seg=>seg.transcript),texts);
  const segments=(await app.db.prepare('SELECT seq,audio_key,bytes,transcript FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq').bind(id).all()).results;
  assert.deepEqual(segments.map(seg=>[seg.bytes,seg.audio_key.split(':').at(-1)]),parts.map(part=>[5000,part.sha256]));
});

test('只认归档服务的签名；开关没开、打开以前录的、日记、字幕初稿、只有几个字的都不碰',async t=>{
  const {app,env,call,sync,send,queue,step,add,auto,calls,saved,privateKey}=await setup(t),text=words(1000);
  const old=await add(text,{started_at:Date.now()-3600000});
  assert.deepEqual((await queue()).data,{on:false,items:[]});
  assert.equal((await step(old)).error.code,'AUTO_ORGANIZE_OFF');
  await auto(true);
  const fresh=await add(text,{started_at:Date.now()+1000}),path=`/recording-sync/${fresh}/organize`;
  const diary=await add(text,{mode:'diary',started_at:Date.now()+1000}),short=await add('喂喂',{started_at:Date.now()+1000});
  const has=await add(text,{started_at:Date.now()+1000,organized:'{"one_line":"已有"}'});
  // 手机先传来的字幕初稿不是正式稿：录音还没转好，初稿在别的表里。
  const draft=await add('',{started_at:Date.now()+1000,status:'transcribing'});
  await app.db.prepare('INSERT INTO matrix_lecture_previews(recording_id,draft) VALUES(?,?)').bind(draft,text).run().catch(()=>{});
  assert.deepEqual((await queue()).data.items,[{id:fresh,version:1}]);
  for(const id of [old,short,has])assert.equal((await step(id)).error.code,'AUTO_ORGANIZE_OFF');
  for(const id of [diary,draft])assert.equal((await step(id)).error.code,'NOT_READY');
  assert.equal((await step(randomUUID())).status,404);
  // 没有签名、带的是网页登录或令牌、签的是别的地址、同一个签名用两次：都进不来。
  const body=JSON.stringify({version:1,auto:true}),raw=(headers,method='POST')=>send(path,{method,headers:{'Content-Type':'application/json',...headers},
    ...(method==='POST'?{body}:{})});
  assert.equal((await raw({})).status,401);
  assert.equal((await raw({Authorization:'Bearer hdys_'+'a'.repeat(43)})).status,401);
  assert.equal((await raw({'Signature-Input':'bogus',Signature:'bogus'})).status,401);
  assert.equal((await raw(signed(privateKey,app.origin,'/api/v1/recording-sync/'+old+'/organize','POST',Buffer.from(body)))).status,401);
  assert.equal((await raw(signed(privateKey,app.origin,'/api/v1'+path,'POST',Buffer.from('{"version":1,"named":true}')))).status,401,'正文换过');
  assert.equal((await send('/recording-sync/organize-queue',{})).status,401);
  assert.equal((await send(path,{})).status,401);
  assert.equal((await send(path,{method:'PUT',headers:signed(privateKey,app.origin,'/api/v1'+path,'GET',null)})).status,404);
  const nonce=randomBytes(16).toString('base64url');
  assert.equal((await sync('/recording-sync/organize-queue',undefined,{nonce})).status,200);
  assert.equal((await sync('/recording-sync/organize-queue',undefined,{nonce})).error.code,'REPLAY_DETECTED');
  // 认不出的字段、两种都要或都不要、自动的想硬来：不做。
  for(const bad of [{version:1},{version:1,auto:true,named:true},{version:1,auto:true,retry:true},{version:1,auto:'yes'},{version:1,auto:true,extra:1},
    {version:'1',auto:true},'[]','坏的'])assert.ok([400,409].includes((await sync(path,bad)).status),JSON.stringify(bad));
  assert.equal((await sync(path,{version:1,auto:true,extra:1})).status,400);assert.equal((await sync(path,'坏的')).status,400);
  assert.equal(calls.length,0);
  // 网站不要登录时（谁都能进的旧模式）整条路不开放。
  delete env.LOGIN_REQUIRED;
  assert.equal((await queue()).status,404);assert.equal((await step(fresh)).status,404);
  env.LOGIN_REQUIRED='1';
  assert.equal((await step(fresh)).data.state,'done');assert.equal(calls.length,1);
  for(const id of [old,diary,short,draft])assert.equal((await saved(id)).organized,null);
  assert.equal((await saved(has)).organized,'{"one_line":"已有"}');
});

test('旧网页的自动触发、主人手动点、重复回调撞在一起：每一步只发一次；服务器先做，网页一刻钟没动静才接手',async t=>{
  const {app,call,queue,step,add,auto,calls,site,saved,setJob}=await setup(t);
  await auto(true);
  const id=await add(words(30000),{started_at:Date.now()+1000}),web=(more={})=>call(`/recordings/${id}/organize`,'POST',{version:1,...more});
  const view=async()=>(await call('/recordings/'+id)).data.organize;
  assert.deepEqual(await view(),{id,version:1,state:'none',done:0,total:3,server:true},'告诉网页：这条服务器会做');
  assert.deepEqual((await call('/recordings/auto-organize')).data,{on:true,items:[]},'刚转好的，开着的旧网页问不到');
  let release;const held=new Promise(resolve=>{release=resolve;});
  site.reply=()=>held;
  const first=step(id);
  while(!calls.length)await new Promise(resolve=>setTimeout(resolve,5));
  // 服务器这一步还在路上：旧网页自动来、主人点「现在就整理」、东京重复来一次，都只看到「正在做」。
  for(const other of [web({auto:true}),web({retry:true}),web(),step(id)])assert.equal((await other).data.state,'busy');
  assert.deepEqual((await queue()).data.items,[]);assert.equal((await view()).state,'busy');assert.equal((await view()).server,true);
  release();site.reply=null;
  assert.deepEqual([(await first).data.state,(await first).data.done],['paused',1]);assert.equal(calls.length,1);
  // 两边同时抢下一步：只有一个发得出去。
  const together=await Promise.all([step(id),web({auto:true}),web()]);
  assert.equal(calls.length,2);assert.ok(together.some(item=>item.data.done===2));
  // 网页兜底：这条一刻钟没人动过（东京停了），开着的网页才问得到。
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[]);
  await app.db.prepare('UPDATE matrix_recordings SET updated_at=? WHERE id=?').bind(Date.now()-LONG_AGO,id).run();
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[],'进度刚动过');
  await app.db.prepare('UPDATE matrix_audit SET created_at=? WHERE id=?').bind(new Date(Date.now()-LONG_AGO).toISOString(),'recording-organize:'+id).run();
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[{id,version:1}]);
  assert.equal((await web({auto:true})).data.state,'done');assert.equal(calls.length,3);
  assert.equal(JSON.parse((await saved(id)).organized).one_line,'供给和需求');
  assert.equal((await view()).server,undefined);
  // 请求半路断了（东京被掐、网络断）：不知道结果的不自己重发，明说停在哪，等主人点。
  const lost=await add(words(30000),{started_at:Date.now()+1000});
  assert.equal((await step(lost)).data.done,1);
  await setJob(lost,job=>({...job,busy:{at:Date.now()-310000}}));
  assert.deepEqual((await queue()).data.items,[]);
  const stopped=(await step(lost)).data;
  assert.equal(stopped.state,'stopped');assert.match(stopped.error,/没等到结果/);assert.equal(calls.length,4);
  const shown=(await call('/recordings/'+lost)).data.organize;
  assert.deepEqual([shown.state,shown.done,shown.server],['stopped',1,undefined]);
  assert.equal((await call(`/recordings/${lost}/organize`,'POST',{version:1,retry:true})).data.done,2);
  assert.equal((await step(lost)).data.state,'done');assert.equal(calls.length,6);
});

test('次数、上限、关开关、删录音、改名：停得住，做好的留着，接得上',async t=>{
  const {app,call,queue,step,add,auto,use,calls,site,saved,job}=await setup(t);
  await auto(true);
  const id=await add(words(52000),{started_at:Date.now()+1000});
  // 答案读不出来（已经花了钱）：记下来停住，不再自动发。
  assert.equal((await step(id)).data.done,1);
  site.reply=()=>answer('不是 JSON');
  assert.deepEqual([(await step(id)).data.state,calls.length],['stopped',2]);
  assert.deepEqual((await queue()).data.items,[]);assert.equal((await step(id)).data.state,'stopped');assert.equal(calls.length,2);
  // 没额度（没花钱）：歇六个小时再试。
  const quota=await add(words(1000),{started_at:Date.now()+2000});
  site.reply=()=>Response.json({error:{code:'insufficient_quota'}},{status:429});
  const refused=(await step(quota)).data;
  assert.equal(refused.state,'stopped');assert.match(refused.error,/额度/);
  assert.ok((await job(quota)).rest>Date.now()+5*3600000);assert.deepEqual((await queue()).data.items,[]);
  site.reply=null;
  await app.db.prepare("UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.rest',?) WHERE id=?").bind(Date.now()-1,'recording-organize:'+quota).run();
  // 这条歇够了，可唯一的一把钥匙还在歇：先不排队、不做，等钥匙也歇够。
  assert.deepEqual((await queue()).data.items,[]);
  assert.equal((await step(quota)).error.code,'AUTO_ORGANIZE_REST');
  await app.db.prepare("DELETE FROM matrix_audit WHERE id>='ai-cooldown:' AND id<'ai-cooldown;'").run(); // 钥匙也歇够了
  assert.deepEqual((await queue()).data.items,[{id:quota,version:1}]);
  const again=(await step(quota)).data;assert.equal(again.state,'done',JSON.stringify(again));
  // 主人改了名字：版本变了，下一轮照队列里的新版本接着做。
  const named=await add(words(30000),{started_at:Date.now()+3000});
  assert.equal((await step(named)).data.done,1);
  await call('/recordings/'+named,'PATCH',{version:1,title:'我起的名字'});
  assert.equal((await step(named)).error.code,'VERSION_CONFLICT');
  assert.deepEqual((await queue()).data.items,[{id:named,version:2}]);
  assert.equal((await step(named,2)).data.done,2);
  // 关掉开关：马上停，做好的两步留着；主人自己点还能接着做完。
  await auto(false);
  assert.deepEqual((await queue()).data,{on:false,items:[]});
  const before=calls.length;
  assert.equal((await step(named,2)).error.code,'AUTO_ORGANIZE_OFF');assert.equal(calls.length,before);
  assert.deepEqual([(await call('/recordings/'+named)).data.organize.state,(await call('/recordings/'+named)).data.organize.done],['paused',2]);
  assert.equal((await call(`/recordings/${named}/organize`,'POST',{version:2})).data.state,'done');
  assert.equal((await saved(named)).title,'我起的名字');
  // 再打开：从新的时刻算起，之前录的不补。
  await auto(true);
  assert.deepEqual((await queue()).data.items,[]);
  // 每天的次数给主人留三分之一：到了就不排队、也不做，做好的留着。
  const later=await add(words(30000),{started_at:Date.now()+1000});
  assert.equal((await step(later)).data.done,1);
  await use(20);
  assert.deepEqual((await queue()).data.items,[]);
  const at=calls.length;
  assert.equal((await step(later)).error.code,'AUTO_ORGANIZE_REST');assert.equal(calls.length,at);
  assert.deepEqual([(await call('/recordings/'+later)).data.organize.state,(await call('/recordings/'+later)).data.organize.done],['paused',1]);
  await app.db.prepare("DELETE FROM matrix_audit WHERE action='review-ai.run' AND json_extract(detail_json,'$.feature')='todo'").run();
  // 做到一半主人把录音删了：路上那一步收尾，以后不再做，什么都不写进录音。
  site.reply=async()=>{await call('/recordings/'+later,'DELETE',{version:1});};
  await step(later);
  site.reply=null;
  const gone=calls.length;
  assert.equal((await step(later,1)).status,404);assert.equal((await step(later,2)).status,404);
  assert.equal(calls.length,gone);assert.equal((await saved(later)).organized,null);
  assert.deepEqual((await queue()).data.items,[]);
});

test('点名补一条旧的：只给还没有整理稿的，照样只发一次、算进次数；不能换掉已有的整理稿',async t=>{
  const {call,sync,queue,step,add,calls,site,saved,use}=await setup(t),text=words(30000);
  const old=await add(text,{started_at:Date.now()-86400000}),pick=(id,version=1,more={})=>step(id,version,{named:true,...more});
  const state=async id=>(await sync(`/recording-sync/${id}/organize`)).data;
  assert.deepEqual((await queue()).data,{on:false,items:[]},'开关关着，不会自己去补旧的');
  assert.deepEqual(await state(old),{id:old,version:1,state:'none',done:0,total:3,organized:false,room:20},'先回读：还没整理过，只有进度没有内容');
  assert.equal((await step(old)).error.code,'AUTO_ORGANIZE_OFF');
  assert.deepEqual([(await pick(old)).data.done,(await pick(old)).data.done],[1,2]);
  site.reply=()=>{throw new Error('断了');};
  assert.equal((await pick(old)).data.state,'stopped');assert.equal(calls.length,3);
  assert.deepEqual(await state(old),{id:old,version:1,state:'stopped',done:2,total:3,organized:false,room:17});
  site.reply=null;
  assert.equal((await pick(old)).data.state,'stopped');assert.equal(calls.length,3,'出过错的要明说「再来」才发');
  const done=(await pick(old,1,{retry:true})).data;
  assert.equal(done.state,'done');assert.equal(calls.length,4);
  const row=await saved(old);
  assert.equal(row.transcript,text);assert.equal(JSON.parse(row.organized).one_line,'供给和需求');
  assert.deepEqual(await state(old),{id:old,version:2,state:'done',done:3,total:3,organized:true,room:16});
  // 别的路整理过的（没有进度行）也认得出已经有了。
  const made=await add(text,{organized:'{"one_line":"以前整理的"}'});
  assert.deepEqual([(await state(made)).state,(await state(made)).organized],['none',true]);
  assert.equal((await pick(made)).error.code,'ALREADY_ORGANIZED');
  assert.equal((await sync(`/recording-sync/${await add(text,{mode:'diary'})}/organize`)).error.code,'NOT_READY');
  assert.equal((await sync(`/recording-sync/${randomUUID()}/organize`)).status,404);
  assert.equal((await pick(old,done.version)).error.code,'ALREADY_ORGANIZED');
  assert.equal((await pick(old,done.version,{retry:true})).error.code,'ALREADY_ORGANIZED');
  assert.equal((await pick(await add(text,{mode:'diary'}))).error.code,'NOT_READY');
  // 留给主人的三分之一照样不动：到了就不做、不记次数，做好的留着，第二天同一条命令接着来。主人自己在网页上点不受这个限制。
  const next=await add(words(30000),{started_at:Date.now()-86400000});
  await use(15);
  assert.equal((await state(next)).room,1);
  assert.equal((await pick(next)).data.done,1);assert.equal(calls.length,5);
  assert.equal((await state(next)).room,0);
  assert.equal((await pick(next)).error.code,'AUTO_ORGANIZE_REST');assert.equal(calls.length,5);
  assert.deepEqual([(await state(next)).state,(await state(next)).done,(await state(next)).room],['paused',1,0]);
  assert.equal((await call(`/recordings/${next}/organize`,'POST',{version:1})).data.done,2);assert.equal(calls.length,6);
  assert.equal((await call('/recordings/'+next)).data.organize.server,undefined);
});

test('额度全用完、还在歇：自动的先停下，不白记次数；还有一把能用、主人自己点、点名补，都照常',async t=>{
  const {app,call,sync,queue,step,add,auto,calls,site}=await setup(t);
  const room=async id=>(await sync(`/recording-sync/${id}/organize`)).data.room;
  const cooling=()=>app.db.prepare("SELECT id,json_extract(detail_json,'$.reason') AS reason FROM matrix_audit WHERE id>='ai-cooldown:' AND id<'ai-cooldown;' ORDER BY created_at").all();
  const keys=['甲','乙'].map((note,i)=>({type:'openai',note,key:'synthetic-'+String(i).repeat(24)}));
  assert.equal((await call('/ai-keys/import','POST',{keys})).status,200);
  await auto(true);
  const first=await add(words(1000),{started_at:Date.now()+1000}),second=await add(words(1000),{started_at:Date.now()+2000});
  const quota=()=>Response.json({error:{code:'insufficient_quota'}},{status:429});
  // 一把钥匙额度用完，另一把还能用：换一把做完，队列照常。
  site.reply=(_,n)=>n===1?quota():null;
  assert.equal((await step(first)).data.state,'done');assert.equal(calls.length,2);
  assert.deepEqual((await cooling()).results.map(row=>row.reason),['quota']);
  assert.deepEqual((await queue()).data.items,[{id:second,version:1}],'只有一把在歇，不退避');
  // 另一把也用完了：这一步真去问了才知道，照原来的记下、歇六个小时。
  site.reply=quota;
  assert.equal((await step(second)).data.state,'stopped');assert.equal(calls.length,3);
  assert.deepEqual((await cooling()).results.map(row=>row.reason),['quota','quota']);
  // 两把都还在歇：后面的不排队、不做、不记次数，也不给它们记上六个小时。
  const third=await add(words(1000),{started_at:Date.now()+3000}),left=await room(third);
  assert.deepEqual((await queue()).data,{on:true,items:[]});
  const refused=await step(third);
  assert.deepEqual([refused.status,refused.error.code],[409,'AUTO_ORGANIZE_REST']);assert.match(refused.error.message,/额度/);
  assert.deepEqual([calls.length,await room(third),(await sync(`/recording-sync/${third}/organize`)).data.state],[3,left,'none']);
  // 开着的旧网页也一样先歇着（一刻钟没人动才轮到它）。
  await app.db.prepare('UPDATE matrix_recordings SET updated_at=? WHERE id=?').bind(Date.now()-LONG_AGO,third).run();
  assert.deepEqual((await call('/recordings/auto-organize')).data,{on:true,items:[]});
  assert.equal((await call(`/recordings/${third}/organize`,'POST',{version:1,auto:true})).error.code,'AUTO_ORGANIZE_REST');
  assert.equal(await room(third),left);
  // 主人自己点、点名补都不拦：照常去试（这时一把都试不了，如实告诉主人），算一次。
  const manual=(await call(`/recordings/${third}/organize`,'POST',{version:1})).data;
  assert.equal(manual.state,'stopped');assert.match(manual.error,/额度/);
  const old=await add(words(1000),{started_at:Date.now()-86400000});
  assert.equal((await step(old,1,{named:true})).data.state,'stopped');
  assert.deepEqual([calls.length,await room(third)],[3,left-2]);
  // 有一把歇够了（别的功能用它办成了也一样会清掉）：马上回到队列里，接着做完。
  site.reply=null;
  await app.db.prepare('DELETE FROM matrix_audit WHERE id=?').bind((await cooling()).results[0].id).run();
  const fourth=await add(words(1000),{started_at:Date.now()+4000});
  assert.deepEqual((await queue()).data.items,[{id:fourth,version:1}]);
  assert.equal((await step(fourth)).data.state,'done');assert.equal(calls.length,4);
  // 到了主人自己设的每月上限也算「用完」，和真去调用时认的是同一份账：到下一期以前不排队、不做、不记次数；把上限放开就接着做。
  const fifth=await add(words(1000),{started_at:Date.now()+5000}),cap=async cap_usd=>call('/ai-providers/settings','PUT',
    {expected_version:(await call('/ai-providers')).data.version,accounts:{openai:{quota_usd:null,reset_day:1,cap_usd}}});
  assert.equal((await cap(0.01)).status,200);
  await app.db.prepare("UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.days.'||strftime('%d','now','+8 hours')||'.u',20000) WHERE id>='ai-usage:' AND id<'ai-usage;'").run();
  const before=await room(fifth);
  assert.deepEqual((await queue()).data.items,[]);
  assert.equal((await step(fifth)).error.code,'AUTO_ORGANIZE_REST');
  assert.deepEqual([calls.length,await room(fifth)],[4,before]);
  assert.equal((await cap(null)).status,200);
  assert.deepEqual((await queue()).data.items,[{id:fifth,version:1}]);
  assert.equal((await step(fifth)).data.state,'done');assert.equal(calls.length,5);
});

test('签名接口认不得的编号（大写）不排给服务器，别的照常；留给开着的网页',async t=>{
  const {app,call,queue,step,add,auto}=await setup(t);
  await auto(true);
  const odd=await add(words(1000),{id:'ABCDEF12-1234-4234-8234-123456789ABC',started_at:Date.now()+1000,updated_at:Date.now()-LONG_AGO});
  const fine=await add(words(1000),{started_at:Date.now()+2000});
  assert.deepEqual((await queue()).data.items,[{id:fine,version:1}]);
  assert.equal((await step(fine)).data.state,'done');
  assert.deepEqual((await queue()).data.items,[]);
  await app.db.prepare('UPDATE matrix_recordings SET updated_at=? WHERE id=?').bind(Date.now()-LONG_AGO,odd).run();
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[{id:odd,version:1}]);
});
