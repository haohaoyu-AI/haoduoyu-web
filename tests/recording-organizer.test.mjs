import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {formatStamp} from '../src/recording-organize.mjs';
import {beijingDay} from '../src/lib/time.mjs';
import {joinParts,organizeCalls,organizeChunks,organizeParts} from '../src/recording-organizer.mjs';

// 全部是合成原文和合成回答，不连任何服务商。
const line=i=>`[${formatStamp(i*10000)}] 第 ${i} 句，讲供给和需求。`;
const words=length=>{let out='';for(let i=0;out.length<length;i++)out+=(i?'\n':'')+line(i);return out.slice(0,length).trim();};
const answer=text=>Response.json({status:'completed',usage:{input_tokens:1000,output_tokens:100},
  output:[{type:'message',content:[{type:'output_text',text}]}]});
const LONG_AGO=16*60000;
const inputOf=call=>call.body.input.at(-1).content,systemOf=call=>call.body.input[0].content;

async function setup(t) {
  const app=await fixture(t),session=await app.login(),owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const calls=[],waits=[],site={reply:null};
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',
    DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',OPENAI_API_KEY:'synthetic-'+'k'.repeat(24),
    AI_KEYS_ENCRYPTION_SECRET:randomBytes(32).toString('hex'),
    REVIEW_AI_FETCH:async(url,init)=>{
      const call={url:String(url),body:JSON.parse(init.body)};calls.push(call);
      const made=await site.reply?.(call,calls.length);if(made)return made;
      const merging=systemOf(call).includes('合成整段录音的总结'),at=/\[([\d:]+)\]/.exec(inputOf(call))?.[1];
      return answer(JSON.stringify(merging?{title:'经济学一课',one_line:'供给和需求',points:['总要点一','总要点二']}:
        {title:'这一部分',one_line:'小结',points:['要点'],outline:[{at,text:'开头'},{at:'98:76',text:'编的时间'}],quotes:['原话 '+at]}));
    }};
  const call=async(path,method='GET',body,headers={})=>{
    const auth={Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,Origin:app.origin};
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:{...auth,...(body?{'Content-Type':'application/json'}:{}),...headers},
      ...(body?{body:JSON.stringify(body)}:{})}),env,{waitUntil:work=>waits.push(work)});
    return {status:res.status,...await res.json()};
  };
  await call('/recordings');
  const add=async(transcript,more={})=>{
    const row={id:randomUUID(),mode:'long',source:'app',title:null,started_at:Date.now(),duration_ms:60000,status:'done',organized:null,deleted_at:null,...more};
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,organized,
      audio_store,drive_state,version,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,'2026-12-22','recording',?,?,?,'none','pending',1,?,?,?)`)
      .bind(row.id,owner,row.mode,row.source,row.title,row.started_at,row.duration_ms,row.status,transcript,row.organized,row.started_at,row.updated_at??row.started_at,row.deleted_at).run();
    return row.id;
  };
  const go=(id,version=1,more={})=>call(`/recordings/${id}/organize`,'POST',{version,...more});
  const saved=id=>app.db.prepare('SELECT title,transcript,organized,version,status FROM matrix_recordings WHERE id=?').bind(id).first();
  const job=id=>app.db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind('recording-organize:'+id).first().then(row=>row&&JSON.parse(row.detail_json));
  const setJob=(id,change)=>job(id).then(value=>app.db.prepare('UPDATE matrix_audit SET detail_json=? WHERE id=?')
    .bind(JSON.stringify(change(value)),'recording-organize:'+id).run());
  // 开着的网页只接手一刻钟没人动过的（服务器先做）：把这一条和它的进度都拨到一刻钟以前。
  const quiet=async id=>{
    await app.db.prepare('UPDATE matrix_recordings SET updated_at=? WHERE id=?').bind(Date.now()-LONG_AGO,id).run();
    await app.db.prepare('UPDATE matrix_audit SET created_at=? WHERE id=?').bind(new Date(Date.now()-LONG_AGO).toISOString(),'recording-organize:'+id).run();
  };
  const auto=async on=>call('/ai-providers/settings','PUT',{expected_version:(await call('/ai-providers')).data.version,auto_organize:on});
  return {app,env,owner,session,calls,waits,site,call,add,go,saved,job,setJob,auto,quiet};
}

test('切块一字不少、大小匀称、只在行尾或句末断；要请求几次先算得出来',()=>{
  for(const length of [10,24000,24010,40000,52000,199999]) {
    const text=words(length),chunks=organizeChunks(text);
    assert.equal(chunks.join(''),text);assert.equal(chunks.length,organizeParts(text.length));
    assert.ok(chunks.length===1||chunks.every(chunk=>chunk.length<=17000&&chunk.length>8000),chunks.map(chunk=>chunk.length).join());
    assert.ok(chunks.slice(0,-1).every(chunk=>chunk.endsWith('\n')));
  }
  assert.deepEqual([24000,24001,52000,200000].map(organizeCalls),[1,3,5,14]);
  const solid='课'.repeat(30000)+'😀'.repeat(5000);
  assert.equal(organizeChunks(solid).join(''),solid);
  assert.ok(organizeChunks('😀'.repeat(20000)).every(chunk=>chunk.isWellFormed()));
  assert.ok(organizeChunks(('一句话说完了'.repeat(4)+'。').repeat(1200)).slice(0,-1).every(chunk=>chunk.endsWith('。')));
});
test('合并：时间按先后接着，原话每部分都有份',()=>{
  const parts=Array.from({length:13},(_,i)=>({title:'第'+i,one_line:'',points:[],outline:Array.from({length:3},(_,n)=>({at:i+':0'+n,text:'x'})),quotes:[`${i}甲`,`${i}乙`]}));
  const joined=joinParts(parts,{title:'',one_line:'总',points:['一']});
  assert.equal(joined.title,'第0');assert.equal(joined.outline.length,39);assert.equal(joined.quotes.length,8);
  assert.deepEqual(joinParts(parts.slice(0,2),{title:'t',one_line:'o',points:[]}).quotes,['0甲','0乙','1甲','1乙']);
});

test('短的一次做完：原文不动，时间只留真的，名字空着才填，旧的那份留底',async t=>{
  const {add,go,saved,job,call,calls,waits}=await setup(t);
  const text=words(3000),id=await add(text);
  const before=(await call('/recordings/'+id)).data;
  assert.deepEqual([before.organize.state,before.organize.done,before.organize.total],['none',0,1]);
  const done=await go(id);
  assert.equal(done.status,200,JSON.stringify(done));assert.equal(done.data.state,'done');assert.equal(done.data.version,2);
  assert.equal(calls.length,1);assert.equal(inputOf(calls[0]),text);assert.ok(waits.length,'关掉页面也接着把这一步存下来');
  const row=await saved(id);
  assert.equal(row.transcript,text);assert.equal(row.title,'这一部分');
  assert.deepEqual(JSON.parse(row.organized),{title:'这一部分',one_line:'小结',points:['要点'],outline:[{at:'00:00',text:'开头'}],quotes:['原话 00:00']});
  const after=(await call('/recordings/'+id)).data;
  assert.equal(after.status_label,'AI 整理好了');assert.equal(after.organize.state,'done');assert.match(after.markdown,/要点/);
  assert.equal((await go(id)).status,409,'回执丢了再发一次：版本变了，不会再花钱');
  assert.equal(calls.length,1);
  assert.equal((await go(id,2)).data.state,'done');
  assert.equal((await job(id)).previous,row.organized);
});

test('长的分步做：一次请求一步，中途什么都不写进录音，最后合成一份',async t=>{
  const {add,go,saved,call,calls}=await setup(t);
  const text=words(52000),id=await add(text,{title:'我起的名字',organized:'{"one_line":"旧的"}'});
  const steps=[];
  for(let i=0;i<4;i++) {
    const {data}=await go(id);steps.push([data.state,data.done,data.total]);
    assert.equal((await saved(id)).organized,'{"one_line":"旧的"}');assert.equal((await saved(id)).version,1);
  }
  assert.deepEqual(steps,[['paused',1,5],['paused',2,5],['paused',3,5],['paused',4,5]]);
  assert.deepEqual((await call('/recordings/'+id)).data.organize,{id,version:1,state:'paused',done:4,total:5});
  assert.equal((await go(id)).data.state,'done');
  assert.equal(calls.length,5);
  assert.equal(calls.slice(0,4).map(inputOf).join(''),text);
  assert.match(systemOf(calls[1]),/第 2 部分，一共 4 部分/);
  assert.ok(inputOf(calls[4]).length<2000&&!inputOf(calls[4]).includes('讲供给和需求'),'最后一步只看各部分的要点');
  const row=await saved(id),made=JSON.parse(row.organized);
  assert.equal(row.title,'我起的名字');assert.equal(row.transcript,text);
  assert.deepEqual(made.points,['总要点一','总要点二']);assert.equal(made.outline.length,4);assert.equal(made.quotes.length,4);
  assert.ok(made.outline.every(item=>text.includes('['+item.at+']')));
});
test('二十万字也走得完',async t=>{
  const {add,go,saved,calls}=await setup(t),id=await add(words(200000));
  let last;for(let i=0;i<14;i++)last=(await go(id)).data;
  assert.equal(last.state,'done');assert.equal(calls.length,14);assert.ok(calls.every(call=>JSON.stringify(call.body).length<60000));
  assert.equal(JSON.parse((await saved(id)).organized).outline.length,13);
});

test('两个页面一起点：每一步只有一个发得出去，另一个等着',async t=>{
  const {add,go,site,calls,call}=await setup(t),id=await add(words(30000));
  let release;const held=new Promise(resolve=>{release=resolve;});
  site.reply=()=>held;
  const first=go(id);
  while(!calls.length)await new Promise(resolve=>setTimeout(resolve,5));
  const second=await go(id,1,{retry:true});
  assert.equal(second.data.state,'busy');assert.equal((await call(`/recordings/${id}/organize`)).data.state,'busy');
  release();site.reply=null;
  assert.equal((await first).data.done,1);assert.equal(calls.length,1);
  const together=await Promise.all([go(id),go(id)]);
  assert.equal(calls.length,2);assert.ok(together.some(item=>item.data.done===2));
});

test('发出去没等到结果、花了钱却没法用：不自己重发，主人点了才再来；前面做好的都在',async t=>{
  const {add,go,site,calls,setJob,saved}=await setup(t),id=await add(words(30000));
  await go(id);
  site.reply=()=>answer('不是 JSON');
  let {data}=await go(id);
  assert.deepEqual([data.state,data.done,data.error],['stopped',1,'整理结果无法读取']);assert.equal(calls.length,2);
  assert.equal((await go(id)).data.state,'stopped');assert.equal(calls.length,2,'没点「继续整理」不发');
  site.reply=()=>{throw new Error('断了');};
  data=(await go(id,1,{retry:true})).data;
  assert.equal(data.state,'stopped');assert.equal(data.done,1);assert.equal(calls.length,3);
  // 请求半路被掐断：很久以后只说不知道结果。
  await setJob(id,job=>({...job,error:null,busy:{at:Date.now()-310000}}));
  data=(await go(id)).data;
  assert.equal(data.state,'stopped');assert.match(data.error,/没等到结果/);assert.equal(calls.length,3);
  site.reply=null;
  assert.equal((await go(id,1,{retry:true})).data.done,2);
  assert.equal((await go(id)).data.state,'done');assert.equal(calls.length,5);
  assert.ok((await saved(id)).organized);
});

test('没有额度、没有钥匙：说清楚，做好的留着；当场被拒的照主人排的顺序换下一家',async t=>{
  const {add,go,site,calls,call,env}=await setup(t),id=await add(words(30000));
  await go(id);
  site.reply=()=>Response.json({error:{code:'insufficient_quota'}},{status:429});
  const {data}=await go(id);
  assert.equal(data.state,'stopped');assert.match(data.error,/额度/);assert.equal(data.done,1);
  site.reply=null;delete env.OPENAI_API_KEY;
  assert.match((await go(id,1,{retry:true})).data.error,/尚未配置|还没有/);
  const view=(await call('/ai-providers')).data;
  await call('/ai-providers/keys/add','POST',{provider:'openai',key:'sk-proj-'+randomBytes(24).toString('hex')});
  await call('/ai-providers/keys/add','POST',{provider:'gemini',key:'AIza'+randomBytes(20).toString('hex')});
  const routed=await call('/ai-providers/settings','PUT',{expected_version:view.version,routes:{recording:{providers:[{provider:'openai',model:''},{provider:'gemini',model:''}],effort:''}}});
  assert.equal(routed.status,200,JSON.stringify(routed));
  env.REVIEW_AI_FETCH=async url=>{
    calls.push({url:String(url)});
    return /openai/.test(url)?Response.json({error:{code:'insufficient_quota'}},{status:429}):
      Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'{"one_line":"小结","points":["要点"]}'}]}}],usageMetadata:{promptTokenCount:9,candidatesTokenCount:9}});
  };
  const from=calls.length,moved=(await go(id,1,{retry:true})).data;
  assert.equal(moved.done,2);assert.match(moved.notice,/已改用 Gemini/);
  assert.deepEqual(calls.slice(from).map(item=>/openai/.test(item.url)?'openai':'gemini'),['openai','gemini']);
  // 排了顺序，但第一家答了、答案没法用（花了钱）：不拿去第二家再花一份。
  const other=await add(words(1000));
  env.REVIEW_AI_FETCH=async url=>{calls.push({url:String(url)});return Response.json({candidates:[{finishReason:'STOP',content:{parts:[]}}],
    usageMetadata:{promptTokenCount:9,candidatesTokenCount:9}});};
  const at=calls.length;assert.equal((await go(other)).data.state,'stopped');assert.equal(calls.length,at+1);
});

test('整理时录音变了：改名接着做，换过整理稿或删掉就不盖上去',async t=>{
  const {add,go,call,app,saved,calls,site}=await setup(t),id=await add(words(30000));
  await go(id);
  await call('/recordings/'+id,'PATCH',{version:1,title:'新名字'});
  assert.equal((await go(id)).error.code,'VERSION_CONFLICT');assert.equal(calls.length,1);
  assert.equal((await go(id,2)).data.done,2);
  site.reply=async()=>{await app.db.prepare("UPDATE matrix_recordings SET organized='{\"one_line\":\"别处写的\"}' WHERE id=?").bind(id).run();};
  const lost=await go(id,2);
  assert.equal(lost.status,409);assert.equal(lost.error.code,'RECORDING_CHANGED');
  assert.match((await saved(id)).organized,/别处写的/);
  assert.equal((await call(`/recordings/${id}/organize`)).data.state,'none');
  const gone=await add(words(500));
  site.reply=async()=>{await call('/recordings/'+gone,'DELETE',{version:1});};
  assert.equal((await go(gone)).status,409);assert.equal((await saved(gone)).organized,null);
  site.reply=null;assert.equal((await go(gone,2)).status,404);
});

test('只有登录的主人在网页上点才行；没转好的、日记、随手记不给',async t=>{
  const {add,go,call,env,calls,app}=await setup(t),id=await add(words(500));
  assert.equal((await go(await add('还没好',{status:'transcribing'}))).status,409);
  assert.equal((await go(await add(words(500),{mode:'diary'}))).status,409);
  assert.equal((await call('/recordings/'+await add(words(500),{mode:'diary'}))).data.organize,undefined);
  const raw=(headers,method='POST')=>worker.fetch(new Request(app.origin+`/api/v1/recordings/${id}/organize`,{method,
    headers:{'Content-Type':'application/json',Origin:app.origin,...headers},...(method==='POST'?{body:'{"version":1}'}:{})}),env);
  assert.equal((await raw({})).status,401);
  assert.equal((await raw({'X-Public-Business':'1'})).status,401);
  assert.equal((await raw({Authorization:'Bearer hdys_'+'a'.repeat(43)})).status,401);
  assert.equal((await call(`/recordings/${id}/organize`,'POST',{version:1},{'X-CSRF-Token':'bad'})).status,403);
  assert.equal((await go(id,1,{extra:1})).status,400);assert.equal((await go(id,1,{retry:true,auto:true})).status,400);
  assert.equal((await call(`/recordings/${id}/organize`,'PUT',{version:1})).status,404);
  delete env.LOGIN_REQUIRED;env.DIARY_PAGE='0';
  assert.equal((await go(id)).status,404,'网站不要登录时谁都能点，不开放');
  assert.equal((await call('/recordings/'+id)).data.organize,undefined);
  assert.equal(calls.length,0);
});

test('自动整理默认关，打开前录完的不碰，关掉马上停；出过错的不自己再花钱',async t=>{
  const {app,add,go,call,auto,calls,site,setJob,saved,quiet}=await setup(t),text=words(1000),now=Date.now();
  const old=await add(text,{started_at:now-3600000});
  assert.equal((await call('/recordings/enabled')).data.auto_organize,undefined);
  assert.equal((await call('/recordings')).data.auto_organize,undefined);
  assert.deepEqual((await call('/recordings/auto-organize')).data,{on:false,items:[]});
  assert.equal((await go(old,1,{auto:true})).error.code,'AUTO_ORGANIZE_OFF');
  const view=(await auto(true)).data;
  assert.equal(view.features.find(item=>item.id==='recording').auto_organize,true);
  assert.ok(view.features.filter(item=>item.id!=='recording').every(item=>!('auto_organize' in item)));
  await auto(true); // 再存一次别的设置，时刻不变
  const later=await add(text,{started_at:Date.now()-30000,updated_at:Date.now()-LONG_AGO}),short=await add('喂喂',{started_at:now+1000});
  const fresh=await add(text,{started_at:Date.now()-30000,organized:null});
  assert.ok(!(await call('/recordings/auto-organize')).data.items.some(item=>item.id===fresh),'刚转好的先让服务器做，开着的网页不抢');
  await app.db.prepare('UPDATE matrix_recordings SET deleted_at=? WHERE id=?').bind(Date.now(),fresh).run();
  const has=await add(text,{started_at:now+1000,organized:'{}'}),half=await add(text,{started_at:now+1000,status:'transcribing'});
  assert.equal((await call('/recordings/enabled')).data.auto_organize,true);assert.equal((await call('/recordings')).data.auto_organize,true);
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[{id:later,version:1}]);
  for(const id of [old,short,has])assert.equal((await go(id,1,{auto:true})).error.code,'AUTO_ORGANIZE_OFF');
  assert.equal((await go(half,1,{auto:true})).status,409);
  assert.equal(calls.length,0);
  site.reply=()=>answer('坏的');
  assert.equal((await go(later,1,{auto:true})).data.state,'stopped');assert.equal(calls.length,1);
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[]);
  assert.equal((await go(later,1,{auto:true})).data.state,'stopped');assert.equal(calls.length,1);
  // 不知道结果的，自动的也不碰。
  await setJob(later,job=>({...job,error:null,busy:{at:0}}));
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[]);
  assert.equal((await go(later,1,{auto:true})).data.state,'stopped');assert.equal(calls.length,1);
  // 只是没额度、没花钱的：歇够了再试。
  await setJob(later,job=>({...job,busy:null,error:'额度用完',rest:Date.now()+60000}));
  assert.equal((await go(later,1,{auto:true})).data.state,'stopped');assert.equal(calls.length,1);
  await setJob(later,job=>({...job,rest:Date.now()-1}));
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[],'刚动过的再等等');
  await quiet(later);
  assert.equal((await call('/recordings/auto-organize')).data.items.length,1);
  site.reply=null;
  assert.equal((await go(later,1,{auto:true})).data.state,'done');assert.equal(calls.length,2);
  const next=await add(text,{started_at:Date.now()+1000});
  await auto(false);
  assert.equal((await go(next,1,{auto:true})).error.code,'AUTO_ORGANIZE_OFF');assert.equal(calls.length,2);
  assert.equal((await saved(next)).organized,null);
  // 关了再开，从新的时刻算起。
  await auto(true);
  const between=await add(text,{started_at:now-70000});
  assert.ok(!(await call('/recordings/auto-organize')).data.items.some(item=>item.id===between));
  assert.equal((await call('/ai-providers/settings','PUT',{expected_version:(await call('/ai-providers')).data.version,auto_organize:'yes'})).status,400);
});

test('每天的次数到了就停下，做好的留着',async t=>{
  const {add,go,app,owner,calls}=await setup(t),id=await add(words(30000));
  await go(id);
  await app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'review-ai:'+owner,'review-ai.settings','review-ai:settings',JSON.stringify({daily_limit:1}),new Date().toISOString()).run();
  const {data}=await go(id);
  assert.equal(data.state,'stopped');assert.match(data.error,/已到上限/);assert.equal(data.done,1);assert.equal(calls.length,1);
});

test('一步还在做就不当成丢了；没等到回答的也估一笔钱记进用量',async t=>{
  const {add,go,site,calls,setJob,call}=await setup(t),id=await add(words(30000));
  await go(id);
  await setJob(id,job=>({...job,busy:{at:Date.now()-241000}}));
  assert.equal((await go(id,1,{retry:true})).data.state,'busy','一步最多等四分钟，这时还不能再发');assert.equal(calls.length,1);
  await setJob(id,job=>({...job,busy:null}));
  const spent=async()=>{return (await call('/ai-providers')).data.providers.find(item=>item.provider==='openai').account.usage;};
  const before=await spent();
  site.reply=()=>{throw new Error('断了');};
  assert.equal((await go(id)).data.state,'stopped');
  const after=await spent();
  assert.equal(after.calls,before.calls+1);assert.ok(after.input_tokens-before.input_tokens>14000,JSON.stringify([before,after]));
});
test('自动整理给主人留三分之一的次数；主人自己点的照样能用；第二天接着做',async t=>{
  const {add,go,call,auto,app,owner,calls}=await setup(t);
  await auto(true);
  const id=await add(words(52000),{started_at:Date.now()+1000,updated_at:Date.now()-LONG_AGO});
  const use=count=>Promise.all(Array.from({length:count},(_,i)=>app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'review-ai:'+owner,'review-ai.run','review-ai:runs:'+beijingDay(Date.now()),JSON.stringify({id:'x'+i,feature:'todo',phase:'started'}),new Date().toISOString()).run()));
  await use(18);
  assert.equal((await call('/recordings/auto-organize')).data.items.length,1);
  assert.equal((await go(id,1,{auto:true})).data.done,1);assert.equal((await go(id,1,{auto:true})).data.done,2);
  assert.equal((await go(id,1,{auto:true})).error.code,'AUTO_ORGANIZE_REST');assert.equal(calls.length,2);
  assert.deepEqual((await call('/recordings/auto-organize')).data.items,[]);
  const waiting=(await call('/recordings/'+id)).data.organize;
  assert.deepEqual([waiting.state,waiting.done,waiting.error],['paused',2,undefined],'做好的留着，也不当成出错');
  assert.equal((await go(id,1,{retry:true})).data.done,3);
  await app.db.prepare("DELETE FROM matrix_audit WHERE action='review-ai.run'").bind().run();
  assert.equal((await go(id,1,{auto:true})).data.done,4);
});

test('整理长录音等待回答时退出登录，已经投递的结果保存一次，不再发送',async t=>{
  const {add,go,saved,call,calls,site}=await setup(t);
  const text=words(3000),id=await add(text);
  let signedOut,status;
  site.reply=async()=>{
    signedOut=(await call('/auth/sign-out','POST',undefined,{'X-Public-Business':'1'})).data?.signed_out;
    status=(await call('/recordings')).status;
  };
  const done=await go(id);
  assert.equal(signedOut,true);
  assert.equal(status,401);
  assert.equal(done.data.state,'done',JSON.stringify(done));
  const row=await saved(id);
  assert.equal(row.transcript,text);
  assert.equal(JSON.parse(row.organized).one_line,'小结');
  assert.equal(calls.length,1);
});

test('长录音首家拒绝时已经退出，不再投递给备用服务',async t=>{
  const {env,add,go,saved,call,calls,site}=await setup(t);
  env.GEMINI_API_KEY='synthetic-'+'g'.repeat(24);
  const route={providers:[{provider:'openai'},{provider:'gemini'}]};
  const configured=await call('/ai-providers/settings','PUT',{expected_version:0,routes:{recording:route}});
  assert.equal(configured.status,200);
  const id=await add(words(3000));
  let signedOut;
  site.reply=async()=>{
    signedOut=(await call('/auth/sign-out','POST',undefined,{'X-Public-Business':'1'})).data?.signed_out;
    return Response.json({error:{code:'insufficient_quota'}},{status:429});
  };
  const done=await go(id);
  assert.equal(signedOut,true);
  assert.equal(done.data.state,'stopped');
  assert.equal((await saved(id)).organized,null);
  assert.equal(calls.length,1);
});
