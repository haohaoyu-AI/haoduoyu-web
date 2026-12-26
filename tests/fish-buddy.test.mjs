// 鱼搭子：只给登录着的主人看；交办记录就是碎碎念里喊过名字的那几条；状态信号只收固定的几个词。全部合成数据。
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import test from 'node:test';
import worker from '../dist/server/index.js';
import {digest} from '../src/security.mjs';
import {fixture,PASSWORD,USERNAME} from './harness.mjs';
import {BUDDY_PEOPLE,buddyAskProblem,buddyAskState,buddyFadesIn,buddyFresh,buddyPerson,buddyPose,buddySend,buddySentWords,buddySignalNote,buddySplit,buddyTask,
  buddyTasks} from '../web/fish-buddy-tasks.mjs';

const today=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
const SIGNAL={desk:'ok',aya:{on:true,busy:false},erha:{on:true,busy:true,kind:'topics'}};

async function site(t,more={}) {
  const app=await fixture(t),origin=app.origin,owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',...more};
  const call=async(path,{method='GET',body,headers={},form}={})=>{
    const h=new Headers(headers);if(body!==undefined)h.set('Content-Type','application/json');if(form)h.set('Content-Type','application/x-www-form-urlencoded');
    const sent=form?new URLSearchParams(form).toString():body===undefined?undefined:JSON.stringify(body);
    const r=await worker.fetch(new Request(origin+path,{method,headers:h,redirect:'manual',body:sent}),env);
    const text=await r.text();let json;try {json=JSON.parse(text);} catch {}
    return {status:r.status,headers:r.headers,json,data:json?.data,code:json?.error?.code,text};
  };
  const login=async()=>{
    const r=await call('/api/v1/auth/login',{method:'POST',headers:{Origin:origin},body:{username:USERNAME,password:PASSWORD}});assert.equal(r.status,200,r.text);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    const web=(method,path,body,more={})=>call('/api/v1'+path,{method,body,headers:{Origin:origin,Cookie:cookie,'X-Public-Business':'1','X-Note-Labels-Version':'3',...more}});
    return {cookie,web,
      write:async(text,{id=randomUUID(),version=0,save_id=randomUUID(),more={}}={})=>{
        const r=await web('PUT','/note-entries/'+id,{category:'life',date:today(),text,version,save_id,labels:['生活']},more);
        assert.equal(r.status,200,r.text);return r.data;}};
  };
  const revision=async()=>(await app.db.prepare('SELECT revision FROM matrix_control WHERE id=1').first()).revision;
  const signalRows=async()=>(await app.db.prepare("SELECT * FROM matrix_audit WHERE id='fish-buddy:signal'").all()).results;
  return {app,env,origin,owner,call,login,revision,signalRows};
}

test('只给登录着的主人：没登录、后台钥匙、老凭证都进不来；网站没开登录时整个不开',async t=>{
  const s=await site(t);
  for(const [method,path] of [['GET','/api/v1/buddy'],['PUT','/api/v1/buddy/signal']]) {
    const r=await s.call(path,{method,headers:{Origin:s.origin,'X-Public-Business':'1'},...(method==='PUT'?{body:SIGNAL}:{})});
    assert.equal(r.status,401,path);assert.equal(r.code,'LOGIN_REQUIRED');
  }
  for(const [prefix,permissions] of [['hdys_',['service:archive']],['hdys_',['service:erha']],['hdy_',['read','write']]]) {
    const token=prefix+randomBytes(32).toString('hex');
    await s.app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(randomUUID(),'合成钥匙',digest(token),'[]',JSON.stringify(permissions),new Date().toISOString()).run();
    for(const [method,path] of [['GET','/api/v1/buddy'],['PUT','/api/v1/buddy/signal']]) {
      const r=await s.call(path,{method,headers:{Origin:s.origin,Authorization:'Bearer '+token,'X-Public-Business':'1'},...(method==='PUT'?{body:SIGNAL}:{})});
      assert.equal(r.status,403,prefix+permissions+path+r.text);
    }
  }
  assert.equal((await s.signalRows()).length,0);
  const owner=await s.login();
  assert.equal((await owner.web('GET','/buddy')).status,200);
  assert.equal((await owner.web('GET','/buddy?days=90')).status,400);
  assert.equal((await owner.web('POST','/buddy',{})).status,405);
  const open={...s.env};delete open.LOGIN_REQUIRED;open.PUBLIC_BUSINESS_MODE='1';
  for(const [method,path] of [['GET','/api/v1/buddy'],['PUT','/api/v1/buddy/signal']]) {
    const r=await worker.fetch(new Request(s.origin+path,{method,headers:{Origin:s.origin,Cookie:owner.cookie,'X-Public-Business':'1','Content-Type':'application/json'},
      ...(method==='PUT'?{body:JSON.stringify(SIGNAL)}:{})}),open);
    assert.equal(r.status,404,path);assert.equal((await r.json()).error.code,'BUDDY_CLOSED');
  }
});

test('交办记录就是喊过名字的碎碎念：别的碎碎念、删掉的、两周以前的都不带出来',async t=>{
  const s=await site(t),owner=await s.login();
  const plain=await owner.write('今天把阳台的花换了盆');
  const erha=await owner.write('二哈，帮我给 V字 选三个科技新闻选题');
  const aya=await owner.write('阿雅，把昨天的碎碎念整理一下');
  await owner.write('二哈今天真逗');await owner.write('跟阿雅说了会儿话');await owner.write('「阿雅，整理碎碎念」是这么写的');
  const gone=await owner.write('二哈，帮我给 Z极客 选三个科技新闻选题');
  assert.equal((await owner.web('DELETE','/note-entries/'+gone.id,{version:1,save_id:randomUUID()})).status,200);
  const old=randomUUID(),past=new Date(Date.now()-20*86400000);
  await s.app.db.prepare('INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at) VALUES(?,?,?,?,?,1,1,?,?)')
    .bind(s.owner,old,'work',new Date(past.getTime()+28800000).toISOString().slice(0,10),'二哈，帮我选三个选题',past.toISOString(),past.toISOString()).run();
  const {data}=await owner.web('GET','/buddy');
  assert.deepEqual(data.tasks.map(row=>row.id).sort(),[aya.id,erha.id].sort());
  assert.deepEqual(data.tasks.find(row=>row.id===erha.id),{id:erha.id,category:'life',date:today(),text:'二哈，帮我给 V字 选三个科技新闻选题',version:1,
    created_at:erha.created_at,updated_at:erha.updated_at,who:'二哈',clipped:false});
  assert.equal(data.tasks.find(row=>row.id===aya.id).who,'阿雅');
  assert.ok(!JSON.stringify(data).includes('阳台')&&!JSON.stringify(data).includes(plain.id));
  assert.equal(data.signal,null);assert.ok(Math.abs(Date.parse(data.now)-Date.now())<5000);
  // 接单台把回执写回同一条：这里读到的是同一条、同一个编号，版本号跟着涨，不会多出一条。
  const receipt=await owner.write(erha.text+'\n\n【二哈已接单 · 进行中】',{id:erha.id,version:1});
  const again=(await owner.web('GET','/buddy')).data.tasks;
  assert.equal(again.length,2);assert.equal(again.find(row=>row.id===erha.id).version,receipt.version);
  assert.equal(buddyTasks(again).find(task=>task.id===erha.id).state,'working');
  // 结果很长时只带前面一段，并标明截断过。
  await owner.write(aya.text+'\n\n【阿雅整理 · 12月1日】'+'字'.repeat(9000),{id:aya.id,version:1});
  const long=(await owner.web('GET','/buddy')).data.tasks.find(row=>row.id===aya.id);
  assert.equal(long.clipped,true);assert.ok(long.text.length<=8001);
});

test('状态信号只收固定的几个词：带正文、标题、编号或多余字段的一律不收，也不留在库里',async t=>{
  const s=await site(t),owner=await s.login(),before=await s.revision();
  const put=(body,more)=>owner.web('PUT','/buddy/signal',body,more);
  const saved=await put(SIGNAL);assert.equal(saved.status,200,saved.text);assert.equal(saved.data.saved,true);
  assert.equal(saved.headers.get('cache-control'),'private, no-store');
  const {signal}=(await owner.web('GET','/buddy')).data;
  assert.deepEqual(signal,{...SIGNAL,at:saved.data.at,fresh:true});
  for(const bad of [{...SIGNAL,note:'今天日记里写了'},{...SIGNAL,task:randomUUID()},{...SIGNAL,aya:{on:true,busy:true,kind:'写日记'}},
    {...SIGNAL,aya:{on:true,busy:true,title:'整理装修清单'}},{...SIGNAL,erha:{on:'yes',busy:false}},{...SIGNAL,desk:'很好'},{desk:'ok',aya:SIGNAL.aya},
    {...SIGNAL,erha:[true,false]},{...SIGNAL,erha:{on:true,busy:true,kind:'digest'}},{...SIGNAL,aya:{on:true}},[SIGNAL]]) {
    const r=await put(bad);assert.equal(r.status,400,JSON.stringify(bad));
  }
  assert.equal((await put({...SIGNAL,pad:'x'.repeat(400)})).status,413);
  const rows=await s.signalRows();
  assert.equal(rows.length,1);
  assert.deepEqual(JSON.parse(rows[0].detail_json),{...SIGNAL,at:saved.data.at});
  for(const word of ['日记','装修','note','title','task'])assert.ok(!JSON.stringify(rows).includes(word),word);
  // 没开的人不算在忙，忙的类别也不留。
  const off=await put({desk:'paused',aya:{on:false,busy:true,kind:'digest'},erha:{on:true,busy:false,kind:'writing'}});
  assert.equal(off.status,200);
  assert.deepEqual((await owner.web('GET','/buddy')).data.signal,{desk:'paused',aya:{on:false,busy:false},erha:{on:true,busy:false},at:off.data.at,fresh:true});
  // 报状态不动全站改动号：别的页面不会因为每分钟一次的信号去重读。
  assert.equal(await s.revision(),before);
  // 要从网站页面来：没有同源标记的不收。
  assert.equal((await s.call('/api/v1/buddy/signal',{method:'PUT',body:SIGNAL,headers:{Cookie:owner.cookie,'X-Public-Business':'1'}})).status,403);
  assert.equal((await s.call('/api/v1/buddy/signal',{method:'PUT',body:SIGNAL,headers:{Cookie:owner.cookie,Origin:'https://evil.example','X-Public-Business':'1'}})).status,403);
  assert.equal((await s.call('/api/v1/buddy/signal',{method:'PUT',body:SIGNAL,headers:{Cookie:owner.cookie,Origin:s.origin}})).status,403);
  assert.equal((await owner.web('GET','/buddy/signal')).status,405);
});

test('信号旧了就是旧了：超过 5 分钟不算新；内容没变的 90 秒内不重复写；库里的坏数据当没有',async t=>{
  const s=await site(t),owner=await s.login();
  const first=await owner.web('PUT','/buddy/signal',SIGNAL),second=await owner.web('PUT','/buddy/signal',SIGNAL);
  assert.equal(second.data.saved,false);assert.equal(second.data.at,first.data.at);
  const changed=await owner.web('PUT','/buddy/signal',{...SIGNAL,erha:{on:true,busy:false}});
  assert.equal(changed.data.saved,true);
  const set=detail=>s.app.db.prepare("UPDATE matrix_audit SET detail_json=? WHERE id='fish-buddy:signal'").bind(JSON.stringify(detail)).run();
  // 每分钟报一次时：一分钟前刚写过、内容一样就不写；过了 90 秒再写，所以一天大约 720 次覆盖写。
  const minute=new Date(Date.now()-60000).toISOString();
  await set({...SIGNAL,at:minute});
  assert.deepEqual((await owner.web('PUT','/buddy/signal',SIGNAL)).data,{at:minute,saved:false});
  await set({...SIGNAL,at:new Date(Date.now()-100000).toISOString()});
  assert.equal((await owner.web('PUT','/buddy/signal',SIGNAL)).data.saved,true);
  const stale=new Date(Date.now()-6*60000).toISOString();
  await set({...SIGNAL,at:stale});
  assert.deepEqual((await owner.web('GET','/buddy')).data.signal,{...SIGNAL,at:stale,fresh:false});
  assert.equal((await owner.web('PUT','/buddy/signal',SIGNAL)).data.saved,true);   // 旧的不挡新的
  assert.equal((await owner.web('GET','/buddy')).data.signal.fresh,true);
  await set({...SIGNAL,at:new Date(Date.now()+3600000).toISOString()});            // 时间在未来：不可信
  assert.equal((await owner.web('GET','/buddy')).data.signal.fresh,false);
  for(const broken of [{...SIGNAL,at:'昨天'},{at:stale},{...SIGNAL,at:stale,aya:{on:true,busy:true,kind:'偷看日记'}}]) {
    await set(broken);assert.equal((await owner.web('GET','/buddy')).data.signal,null,JSON.stringify(broken));
  }
  await s.app.db.prepare("UPDATE matrix_audit SET detail_json='{' WHERE id='fish-buddy:signal'").run();
  assert.equal((await owner.web('GET','/buddy')).data.signal,null);
  assert.equal((await s.signalRows()).length,1);
});

test('头像是五张小图：能长期缓存；别的名字读不到',async t=>{
  const s=await site(t);
  let total=0;
  for(const name of ['rest','aya','erha','both','thumb']) {
    const r=await worker.fetch(new Request(s.origin+'/buddy-'+name+'-1.webp'),s.env),bytes=new Uint8Array(await r.arrayBuffer());
    assert.equal(r.status,200,name);assert.equal(r.headers.get('content-type'),'image/webp');
    assert.equal(r.headers.get('cache-control'),'public, max-age=31536000, immutable');
    assert.equal(String.fromCharCode(...bytes.slice(0,4))+String.fromCharCode(...bytes.slice(8,12)),'RIFFWEBP');
    assert.ok(bytes.length<(name==='thumb'?3000:20000),name+' '+bytes.length);total+=bytes.length;
  }
  assert.ok(total<60000,'头像一共 '+total+' 字节');
  const pictures=[];
  for (const file of ['buddy-thumb-2.webp','buddy-avatar-aya.webp','buddy-avatar-erha.webp']) {
    const response=await worker.fetch(new Request(s.origin+'/'+file),s.env);
    assert.equal(response.status,200,file);
    assert.equal(response.headers.get('content-type'),'image/webp');
    const bytes=new Uint8Array(await response.arrayBuffer());
    assert.ok(bytes.length>256&&bytes.length<(file.includes('thumb')?3000:6000));
    if(file.includes('thumb'))assert.match(response.headers.get('cache-control'),/immutable/);
    pictures.push(bytes);
  }
  assert.notDeepEqual(pictures[1],pictures[2]);
  for(const path of ['/buddy-rest-2.webp','/buddy-rest-1.png','/buddy'])assert.equal((await worker.fetch(new Request(s.origin+path),s.env)).status,404,path);
});

// ---- 页面怎么认回执（纯计算）----
const note=(who,text,{minutes=10,date=today(),id=randomUUID(),more={}}={})=>({id,who,category:'life',date,text,version:1,
  created_at:new Date(Date.now()-minutes*60000).toISOString(),...more});

test('回执怎么写就怎么认：已接单、排队、等额度、等批准、没办成、结果；主人原话一个字不动',()=>{
  const said='二哈，帮我给 V字 选三个科技新闻选题\n最好跟芯片有关';
  const state=tail=>buddyTask(note('二哈',said+(tail?'\n\n'+tail:'')));
  assert.deepEqual(buddySplit(said+'\n\n【二哈已接单 · 进行中】','二哈'),{ask:said,tail:'【二哈已接单 · 进行中】'});
  const working=state('【二哈已接单 · 进行中】');
  assert.equal(working.state,'working');assert.equal(working.label,'进行中');assert.equal(working.open,true);assert.equal(working.pending,false);
  assert.equal(working.ask,said);assert.equal(working.title,'二哈，帮我给 V字 选三个科技新闻选题');assert.equal(working.key,'erha');
  assert.equal(state('【二哈已接单 · 排队中】').state,'queued');
  assert.equal(state('【二哈已接单 · 额度用完，恢复后自动接着做】').state,'hold');
  const approve=state('【二哈已接单 · 在等你批准，请打开它的对话看一眼】');
  assert.equal(approve.state,'confirm');assert.equal(approve.pending,true);assert.equal(approve.open,true);
  const failed=state('【二哈没办成】二哈 30 分钟没有回复，已自动重试 1 次仍未成功。可以重新发一条。');
  assert.equal(failed.state,'failed');assert.equal(failed.open,false);assert.match(failed.detail,/^二哈 30 分钟没有回复/);
  const done=state('【二哈选题 · V字】待核实，未发布\n\n1. 标题一\n理由\nhttps://example.com/a');
  assert.equal(done.state,'done');assert.equal(done.result,'二哈选题 · V字');assert.equal(done.pending,true);assert.equal(done.label,'已完成 · 待你核实');
  assert.match(done.detail,/^待核实，未发布\n\n1\. 标题一/);assert.equal(done.title,'二哈，帮我给 V字 选三个科技新闻选题');
  // 两天以前的结果不再算等你看。
  const earlier=new Date(Date.now()+28800000-3*86400000).toISOString().slice(0,10);
  assert.equal(buddyTask(note('二哈',said+'\n\n【二哈选题 · V字】待核实，未发布\n\n1. 标题',{date:earlier,minutes:3*1440})).pending,false);
  const digest=buddyTask(note('阿雅','阿雅，把上周的碎碎念整理一下\n\n【阿雅整理 · 12月14日–20日】看了 12 条，用到 5 条。只做了整理，别的都没动。\n\n装修\n- 定了瓷砖（12月15日）'));
  assert.equal(digest.state,'done');assert.equal(digest.pending,false);assert.equal(digest.result,'阿雅整理 · 12月14日–20日');assert.equal(digest.key,'aya');
  // 以后接单台多出新的说法：照它写的显示，不乱猜成别的。
  assert.equal(state('【二哈已接单 · 明早 6 点开始】').label,'明早 6 点开始');
});

test('没有回执的不装作在办：刚发的说已发出，过了三分钟说还没接单，过了一天的旧话不算交办',()=>{
  assert.equal(buddyTask(note('阿雅','阿雅，把昨天的碎碎念整理一下',{minutes:1})).state,'sent');
  const silent=buddyTask(note('阿雅','阿雅，把昨天的碎碎念整理一下',{minutes:8}));
  assert.equal(silent.state,'silent');assert.equal(silent.label,'还没接单');assert.match(silent.detail,/开通过的设备/);
  assert.match(buddyTask(note('二哈','二哈，讲个笑话',{minutes:8})).detail,/选三个选题/);
  assert.equal(buddyTask(note('二哈','二哈，讲个笑话',{minutes:25*60})),null);
  for(const bad of [note('二哈','二哈今天真逗',{minutes:1}),note('小小鱼','小小鱼，回填数据',{minutes:1}),note('阿雅','跟阿雅说，整理碎碎念',{minutes:1}),
    {...note('二哈','二哈，选三个选题',{minutes:1}),text:null},null])assert.equal(buddyTask(bad),null);
  assert.equal(buddyTasks('不是数组').length,0);
});

test('在不在忙只看后台信号：没信号、信号旧了、没启用、暂停、故障都照实说，不拿交办记录去猜',()=>{
  const fresh={...SIGNAL,at:new Date().toISOString(),fresh:true};
  const both=key=>buddyPerson(fresh,key);
  assert.deepEqual(both('aya'),{key:'aya',name:'阿雅',state:'idle',label:'休息中',busy:false});
  assert.deepEqual(both('erha'),{key:'erha',name:'二哈',state:'busy',label:'选题中',busy:true});
  assert.equal(buddyPerson({...fresh,aya:{on:true,busy:true,kind:'digest'}},'aya').label,'整理中');
  assert.equal(buddyPerson({...fresh,erha:{on:true,busy:true,kind:'writing'}},'erha').label,'写作中');
  assert.equal(buddyPerson({...fresh,erha:{on:true,busy:true}},'erha').label,'工作中');
  for(const signal of [null,undefined,{...fresh,at:new Date(Date.now()-6*60000).toISOString()},{at:fresh.at,fresh:true},{...fresh,at:'昨天'}])
    for(const key of ['aya','erha'])assert.deepEqual(buddyPerson(signal,key),{key,name:BUDDY_PEOPLE[key].name,state:'nosignal',label:'无信号',busy:false});
  assert.equal(buddyPerson({...fresh,aya:{on:false,busy:false}},'aya').label,'未启用');
  assert.equal(buddyPerson({...fresh,desk:'paused'},'erha').label,'已暂停');
  assert.deepEqual(buddyPerson({...fresh,desk:'fault'},'erha'),{key:'erha',name:'二哈',state:'fault',label:'接单台出故障',busy:false});
  const pose=(a,b)=>buddyPose({busy:a},{busy:b});
  assert.deepEqual([pose(false,false),pose(true,false),pose(false,true),pose(true,true)],[0,1,2,3]);
  assert.equal(buddyPose(buddyPerson(null,'aya'),buddyPerson(null,'erha')),0);
  assert.equal(buddySignalNote(fresh),'');
  assert.match(buddySignalNote(null),/还没有收到后台的状态信号/);
  assert.match(buddySignalNote({...fresh,at:new Date(Date.now()-42*60000).toISOString()}),/已经 42 分钟没有报状态/);
  assert.match(buddySignalNote({...fresh,desk:'paused'}),/暂停/);assert.match(buddySignalNote({...fresh,desk:'fault'}),/故障/);
});

test('连不上网站、没有新回包时：网站上次说「新」不作数，按信号自己的时间满 5 分钟就转无信号；和接单台没报状态分开说',()=>{
  const start=Date.parse('2026-12-23T04:00:00.000Z'),read={...SIGNAL,at:new Date(start).toISOString(),fresh:true};   // 读到时网站说是新的
  const at=minutes=>start+minutes*60000,look=(minutes,lost=false)=>[buddyPerson(read,'erha',at(minutes),lost).label,buddyPerson(read,'aya',at(minutes),lost).label];
  assert.deepEqual(look(0),['选题中','休息中']);assert.deepEqual(look(4.9),['选题中','休息中']);
  assert.deepEqual(look(5),['无信号','无信号']);assert.deepEqual(look(6),['无信号','无信号']);assert.deepEqual(look(180),['无信号','无信号']);
  assert.equal(buddyPose(buddyPerson(read,'aya',at(180)),buddyPerson(read,'erha',at(180))),0);   // 断网三小时：不再摆「在忙」的样子
  assert.equal(buddyFresh(read,at(4)),true);assert.equal(buddyFresh(read,at(6)),false);
  assert.equal(buddyFresh(read,at(-6)),false);   // 时间在将来的也不认
  assert.match(buddySignalNote(read,at(6)),/已经 6 分钟没有报状态/);
  // 连不上网站：还在 5 分钟内，照上次读到的显示并说明；过了就说读不到，不说成接单台没报。
  assert.deepEqual(look(3,true),['选题中','休息中']);assert.match(buddySignalNote(read,at(3),true),/刚才没连上网站，上面是最后一次读到的状态/);
  assert.deepEqual(look(6,true),['读不到','读不到']);assert.match(buddySignalNote(read,at(6),true),/连不上网站，读不到两人的状态/);
  assert.match(buddySignalNote(null,at(0),true),/连不上网站/);
  // 页面按这个时间自己重画：还剩多久过期。
  assert.equal(buddyFadesIn(read,at(4)),60000);assert.equal(buddyFadesIn(read,at(5)),0);assert.equal(buddyFadesIn(null,at(0)),0);
});

test('能不能交办跟着状态走：没启用不让发；暂停、故障、没信号可以先记下，但不说会有人接、多久接',()=>{
  const now=Date.now(),ok={...SIGNAL,at:new Date(now).toISOString()},ask=(key,signal,more={})=>buddyAskState({key,signal,now,...more});
  assert.deepEqual(ask('erha',ok),{blocked:false,why:'',sure:true,text:'',go:false});
  assert.equal(buddySentWords(ask('erha',ok)),'已交办：写进了今天的碎碎念，一般一分钟内接单。');
  for(const key of ['aya','erha']) {
    const off=ask(key,{...ok,[key]:{on:false,busy:false}});
    assert.equal(off.blocked,true);assert.equal(off.why,'off');assert.match(off.text,new RegExp(BUDDY_PEOPLE[key].name+'现在没有启用'));
    assert.equal(ask(key,{...ok,desk:'paused',[key]:{on:false,busy:false}}).blocked,true);   // 暂停着、又没启用：还是不让发
  }
  // 信号旧了就不知道启没启用：不拦，但也不承诺。
  const old={...ok,at:new Date(now-6*60000).toISOString(),erha:{on:false,busy:false}};
  for(const [signal,why,said] of [[{...ok,desk:'paused'},'paused',/暂停/],[{...ok,desk:'fault'},'fault',/故障/],[null,'nosignal',/收不到接单台的信号/],[old,'nosignal',/收不到/]]) {
    const state=ask('erha',signal);
    assert.equal(state.blocked,false);assert.equal(state.sure,false);assert.equal(state.why,why);assert.match(state.text,said);
    assert.match(state.text,/还没有人确认接单/);
    const words=buddySentWords(state);
    assert.match(words,/^已记下：写进了今天的碎碎念。/);assert.match(words,/还没有确认接单/);assert.ok(!/一分钟|马上|很快/.test(words),words);
  }
  assert.match(ask('erha',null,{unreachable:true}).text,/读不到接单台的状态/);
  // 交给阿雅：设备没开通、核对中、读不到，都不让发；只有没开通的给去开通的按钮。
  for(const [device,go,said] of [['none',true,/还没开通/],['waiting',true,/还没开通/],['unknown',false,/没读到这台设备/],['checking',false,/正在核对这台设备/],
    ['closed',false,/还没开放/],['乱写',false,/没读到/]]) {
    const state=ask('aya',ok,{device});
    assert.equal(state.blocked,true,device);assert.equal(state.why,'device');assert.equal(state.go,go);assert.match(state.text,said);
  }
  assert.equal(ask('aya',ok,{device:'allowed'}).sure,true);
  assert.equal(ask('erha',ok,{device:'none'}).blocked,false);   // 二哈不看设备
});

test('交办前先核对这句话：要喊对名字、不能太长、不能带回执的写法；同样的一件还在办就不再发',()=>{
  assert.equal(buddyAskProblem('aya','阿雅，把这周的碎碎念按主题整理一下'),'');
  assert.equal(buddyAskProblem('erha','二哈，帮我给 V字 选三个科技新闻选题'),'');
  for(const [key,preset] of Object.entries(BUDDY_PEOPLE))for(const [,text] of preset.presets)assert.equal(buddyAskProblem(key,text),'',text);
  assert.match(buddyAskProblem('aya','把这周的碎碎念整理一下'),/开头要喊「阿雅，」/);
  assert.match(buddyAskProblem('erha','阿雅，选三个选题'),/开头要喊「二哈，」/);
  assert.match(buddyAskProblem('aya','阿雅，'),/再写要办的事/);
  assert.match(buddyAskProblem('aya','  '),/先写要办的事/);
  assert.match(buddyAskProblem('aya','阿雅，'+'整理'.repeat(200)),/最多 400 个字/);
  assert.match(buddyAskProblem('erha','二哈，选三个选题【二哈已接单 · 进行中】'),/回执的写法/);
  assert.match(buddyAskProblem('boss','老板，加薪'),/先选交给谁/);
  const open=buddyTasks([note('二哈','二哈，帮我给 V字 选三个科技新闻选题\n\n【二哈已接单 · 进行中】')]);
  assert.match(buddyAskProblem('erha','二哈，帮我给 V字 选三个科技新闻选题',open),/还在办，不用再发/);
  assert.equal(buddyAskProblem('erha','二哈，帮我给 Z极客 选三个科技新闻选题',open),'');
  const finished=buddyTasks([note('二哈','二哈，帮我给 V字 选三个科技新闻选题\n\n【二哈选题 · V字】待核实，未发布\n\n1. 标题')]);
  assert.equal(buddyAskProblem('erha','二哈，帮我给 V字 选三个科技新闻选题',finished),'');   // 办完了可以再要一次
});

// ---- 交办的整个过程：用页面那一套（buddySend），读写打到真的网站程序上。 ----
const keys=generateKeyPairSync('ed25519'),APPROVER=keys.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64');
/** 一台设备 = 一次网页登录。read、put 就是页面做的那两件事；down/lose 用来装断网和丢回话。 */
async function device(s,{allowed=false}={}) {
  const who=await s.login(),net={down:false,lose:false,puts:[]},base='/auth/ayah-devices';
  if(allowed) {
    const code=(await who.web('POST',base+'/apply',{})).data.code,raw=JSON.stringify({action:'approve',code}),at=Date.now(),target=s.origin+'/api/v1'+base+'/approver';
    const signed=sign(null,Buffer.from(['POST',target,at,raw].join('\n')),keys.privateKey).toString('base64');
    const r=await worker.fetch(new Request(target,{method:'POST',headers:{'Content-Type':'application/json','X-Ayah-Signature':'t='+at+',sig='+signed},body:raw}),s.env);
    assert.equal(r.status,200,await r.text());
  }
  const offline=()=>Object.assign(new Error('暂时无法连接网站，请检查网络后重试。'),{code:'NETWORK_UNAVAILABLE'});
  const need=r=>{if(r.status!==200)throw Object.assign(new Error(r.json?.error?.message||'出错'),{status:r.status,code:r.code});return r.data;};
  const read=async key=>{
    if(net.down)throw offline();
    const data=need(await who.web('GET','/buddy')),state=BUDDY_PEOPLE[key].ask?(await who.web('GET',base)).data?.state??'unknown':'allowed';
    return {data,device:state,signal:data.signal,notes:data.tasks,now:Date.parse(data.now)};
  };
  const put=async(attempt,asked)=>{
    if(net.down)throw offline();
    net.puts.push({id:attempt.id,save_id:attempt.save_id,asked});
    const r=await who.web('PUT','/note-entries/'+attempt.id,{category:'life',date:attempt.date,text:attempt.text,version:0,save_id:attempt.save_id,labels:['生活']},
      asked?{'X-Ayah-Request':'1'}:{});
    if(net.lose) {net.lose=false;throw offline();}   // 网站其实写上了，回话在路上丢了
    return need(r);
  };
  let attempt=null;
  const send=async(key,text)=>{const done=await buddySend({key,text,attempt,today:today(),read,put,uuid:randomUUID});attempt=done.attempt;return done;};
  return {...who,net,send,attempt:()=>attempt};
}
const noteRows=async s=>(await s.app.db.prepare('SELECT id,text,version FROM matrix_note_entries WHERE deleted_at IS NULL ORDER BY created_at').all()).results;
const proofs=async s=>(await s.app.db.prepare("SELECT entity_id FROM matrix_audit WHERE action='note.owner_request'").all()).results.map(row=>row.entity_id);
const V='二哈，帮我给 V字 选三个科技新闻选题',WEEK='阿雅，把这周的碎碎念按主题整理一下';

test('两台设备先后交办同一句：第二台发之前先读最新的，认出已经有了，不写第二条',async t=>{
  const s=await site(t),phone=await device(s),desktop=await device(s);
  await phone.web('PUT','/buddy/signal',SIGNAL);
  // 电脑上这一页是早先打开的，手上的列表里没有；手机刚交办完。
  const first=await phone.send('erha',V);
  assert.equal(first.sent,true);assert.equal(first.words,'已交办：写进了今天的碎碎念，一般一分钟内接单。');
  const second=await desktop.send('erha',V);
  assert.equal(second.sent,false);assert.match(second.problem,/已经交办过，还在办，不用再发/);
  assert.equal(desktop.net.puts.length,0);assert.equal((await noteRows(s)).length,1);
  // 接单台办完以后，再要一次是新的一件。
  const [row]=await noteRows(s);
  await s.app.db.prepare('UPDATE matrix_note_entries SET text=?,version=version+1 WHERE id=?').bind(V+'\n\n【二哈选题 · V字】待核实，未发布\n\n1. 标题',row.id).run();
  const again=await desktop.send('erha',V);
  assert.equal(again.sent,true);assert.equal((await noteRows(s)).length,2);assert.notEqual(again.id,row.id);
  // 说法不一样的另算一件。
  assert.equal((await phone.send('erha','二哈，帮我给 Z极客 选三个科技新闻选题')).sent,true);assert.equal((await noteRows(s)).length,3);
});

test('断网：读不到最新的就不发，写的话留着；连上后再点，只写一条',async t=>{
  const s=await site(t),phone=await device(s);
  phone.net.down=true;
  const blind=await phone.send('erha',V);
  assert.equal(blind.sent,false);assert.match(blind.problem,/没连上网站，没法先核对，所以这条还没交办。写的话留着/);
  assert.equal(phone.net.puts.length,0);assert.equal((await noteRows(s)).length,0);
  phone.net.down=false;
  const sent=await phone.send('erha',V);
  assert.equal(sent.sent,true);assert.equal((await noteRows(s)).length,1);
  // 没有信号：能记下，但不说一分钟、不说会有人接。
  assert.match(sent.words,/^已记下：写进了今天的碎碎念。现在收不到接单台的信号，还没有确认接单。$/);
});

test('回话丢了：其实写上了。再点先按原编号核对，认下来，不写第二条，旧编号也不留着',async t=>{
  const s=await site(t),phone=await device(s);
  await phone.web('PUT','/buddy/signal',SIGNAL);
  phone.net.lose=true;
  const lost=await phone.send('erha',V);
  assert.equal(lost.sent,false);assert.match(lost.problem,/没收到网站回话，不确定这条写没写上。再点一次会先核对，不会写成两条/);
  assert.equal((await noteRows(s)).length,1);assert.ok(phone.attempt());
  const found=await phone.send('erha',V);
  assert.equal(found.sent,true);assert.equal(found.recovered,true);assert.equal(found.id,lost.attempt.id);
  assert.equal(phone.net.puts.length,1);assert.equal((await noteRows(s)).length,1);assert.equal(phone.attempt(),null);
  // 接单台办完后当天再交办同一句：用的是新编号，不会撞上旧的那条。
  const [row]=await noteRows(s);
  await s.app.db.prepare('UPDATE matrix_note_entries SET text=?,version=version+1 WHERE id=?').bind(V+'\n\n【二哈没办成】二哈 30 分钟没有回复。',row.id).run();
  const next=await phone.send('erha',V);
  assert.equal(next.sent,true);assert.notEqual(next.id,row.id);assert.equal((await noteRows(s)).length,2);
});

test('回话丢了、其实也没写上：再点用同一个编号和保存号重发，还是只有一条',async t=>{
  const s=await site(t),phone=await device(s);
  const real=phone.web;let cut=true;
  // 第一次写在半路就断了，网站没收到。
  const put=async(attempt,asked)=>{
    if(cut) {cut=false;throw Object.assign(new Error('断了'),{code:'NETWORK_UNAVAILABLE'});}
    const r=await real('PUT','/note-entries/'+attempt.id,{category:'life',date:attempt.date,text:attempt.text,version:0,save_id:attempt.save_id,labels:['生活']});
    assert.equal(r.status,200,r.text);return r.data;
  };
  const read=async()=>{const data=(await real('GET','/buddy')).data;return {data,device:'allowed',signal:data.signal,notes:data.tasks,now:Date.parse(data.now)};};
  const first=await buddySend({key:'erha',text:V,attempt:null,today:today(),read,put,uuid:randomUUID});
  assert.equal(first.sent,false);assert.equal((await noteRows(s)).length,0);
  const second=await buddySend({key:'erha',text:V,attempt:first.attempt,today:today(),read,put,uuid:randomUUID});
  assert.equal(second.sent,true);assert.equal(second.id,first.attempt.id);assert.equal(second.attempt,null);assert.equal((await noteRows(s)).length,1);
  // 改了说法就是另一件，不沿用旧编号。
  const other=await buddySend({key:'erha',text:V+'，偏芯片',attempt:first.attempt,today:today(),read,put,uuid:randomUUID});
  assert.notEqual(other.id,first.attempt.id);assert.equal((await noteRows(s)).length,2);
});

test('交给阿雅：没开通的设备一条都写不出去；开通的带「本人交办」标记并留下证明；在别处撤销后，发之前就认出来',async t=>{
  const s=await site(t,{AYAH_APPROVER_PUBLIC:APPROVER}),plain=await device(s),phone=await device(s,{allowed:true});
  await phone.web('PUT','/buddy/signal',SIGNAL);
  const refused=await plain.send('aya',WEEK);
  assert.equal(refused.sent,false);assert.equal(refused.blocked,'device');assert.match(refused.problem,/这台设备还没开通交办给阿雅/);
  assert.equal(plain.net.puts.length,0);assert.equal((await noteRows(s)).length,0);
  const sent=await phone.send('aya',WEEK);
  assert.equal(sent.sent,true);assert.deepEqual(phone.net.puts.map(put=>put.asked),[true]);
  assert.deepEqual(await proofs(s),[sent.id]);
  // 二哈的不带标记，也不留证明。
  assert.equal((await phone.send('erha',V)).sent,true);assert.equal(phone.net.puts[1].asked,false);assert.equal((await proofs(s)).length,1);
  // 另一台设备上把手机撤销了；手机这一页还开着，手上记的还是「能交办」。
  const list=(await plain.web('GET','/auth/ayah-devices')).data.devices;
  assert.equal((await plain.web('POST','/auth/ayah-devices/revoke',{id:list[0].id})).status,200);
  const late=await phone.send('aya','阿雅，把昨天的碎碎念整理一下');
  assert.equal(late.sent,false);assert.equal(late.blocked,'device');assert.equal(phone.net.puts.length,2);assert.equal((await noteRows(s)).length,2);
});

test('发之前复核状态：后台刚报这一位没启用就不发；暂停、故障照样记下，但说清还没确认接单',async t=>{
  const s=await site(t,{AYAH_APPROVER_PUBLIC:APPROVER}),phone=await device(s,{allowed:true});
  // 页面是早先打开的，那时一切正常；现在后台报阿雅没启用。
  await phone.web('PUT','/buddy/signal',{...SIGNAL,aya:{on:false,busy:false}});
  const off=await phone.send('aya',WEEK);
  assert.equal(off.sent,false);assert.equal(off.blocked,'off');assert.match(off.problem,/阿雅现在没有启用，交办了也没人接/);
  assert.equal(phone.net.puts.length,0);
  assert.equal((await phone.send('erha',V)).sent,true);   // 二哈开着，不受影响
  await phone.web('PUT','/buddy/signal',{...SIGNAL,erha:{on:false,busy:false}});
  assert.equal((await phone.send('erha','二哈，帮我给 Z极客 选三个科技新闻选题')).blocked,'off');
  await phone.web('PUT','/buddy/signal',{...SIGNAL,desk:'paused'});
  const paused=await phone.send('aya',WEEK);
  assert.equal(paused.sent,true);assert.equal(paused.words,'已记下：写进了今天的碎碎念。接单台现在是暂停的，恢复后才会接，还没有确认接单。');
  await phone.web('PUT','/buddy/signal',{...SIGNAL,desk:'fault'});
  const fault=await phone.send('aya','阿雅，把昨天的碎碎念整理一下');
  assert.equal(fault.sent,true);assert.equal(fault.words,'已记下：写进了今天的碎碎念。接单台报了故障，还没有确认接单。');
  assert.equal((await noteRows(s)).length,3);
});

test('网站明确不收的：不留旧编号，下次不会一直卡在它上面；这一页只碰三个接口',async t=>{
  const s=await site(t),phone=await device(s);
  const read=async()=>{const data=(await phone.web('GET','/buddy')).data;return {data,device:'allowed',signal:data.signal,notes:data.tasks,now:Date.parse(data.now)};};
  const refuse=status=>async()=>{throw Object.assign(new Error('网站不收'),{status});};
  const kept={key:'erha',text:V,date:today(),id:randomUUID(),save_id:randomUUID()};
  const conflict=await buddySend({key:'erha',text:V,attempt:kept,today:today(),read,put:refuse(409),uuid:randomUUID});
  assert.equal(conflict.sent,false);assert.equal(conflict.attempt,null);assert.equal(conflict.reread,true);assert.match(conflict.problem,/已经有了变化，没有再写/);
  assert.equal((await buddySend({key:'erha',text:V,attempt:kept,today:today(),read,put:refuse(400),uuid:randomUUID})).attempt,null);
  // 网站出错（5xx）和断网一样：不确定，留着编号下次核对。
  assert.deepEqual((await buddySend({key:'erha',text:V,attempt:kept,today:today(),read,put:refuse(503),uuid:randomUUID})).attempt,kept);
  // 昨天留下的编号不带到今天。
  const stale={...kept,date:'2026-01-01'};let used;
  await buddySend({key:'erha',text:V,attempt:stale,today:today(),read,put:async attempt=>{used=attempt;return {id:attempt.id};},uuid:randomUUID});
  assert.notEqual(used.id,stale.id);assert.equal(used.date,today());
  // 没喊对名字的，连读都不读。
  let reads=0;
  assert.match((await buddySend({key:'erha',text:'选三个选题',today:today(),read:async()=>{reads+=1;},put:refuse(500),uuid:randomUUID})).problem,/开头要喊/);
  assert.equal(reads,0);
  const {readFile}=await import('node:fs/promises');
  const page=await readFile(new URL('../web/pages/fish-buddy.mjs',import.meta.url),'utf8');
  const calls=[...new Set([...page.matchAll(/api(?:Network)?\(\s*"([^"]+)"/g)].map(found=>found[1]))].sort();
  assert.deepEqual(calls,['/auth/ayah-devices','/buddy','/note-entries/']);
  assert.ok(!/approver|ayah-devices\/(apply|revoke)|buddy\/signal/.test(page));
});

test('MCP 连接器和助理钥匙：读不到鱼搭子，也报不了状态',async t=>{
  const s=await site(t),owner=await s.login();
  const verifier=randomBytes(32).toString('hex'),redirect='https://claude.ai/api/mcp/auth_callback';
  const ok=await s.call('/oauth/authorize',{method:'POST',headers:{Origin:s.origin,Cookie:owner.cookie},form:{response_type:'code',client_id:'claude-1',
    redirect_uri:redirect,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}});
  const token=(await s.call('/oauth/token',{method:'POST',form:{grant_type:'authorization_code',
    code:new URL(ok.headers.get('location')).searchParams.get('code'),code_verifier:verifier,redirect_uri:redirect}})).json.access_token;
  const tool=async(name,args)=>(await s.call('/mcp',{method:'POST',headers:{Authorization:'Bearer '+token},
    body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}})).json.result;
  assert.ok(!(await tool('list_notes',{date:today()})).isError);   // 连接器本身是通的
  assert.ok((await tool('api_request',{method:'GET',path:'/buddy'})).isError);
  assert.ok((await tool('api_request',{method:'PUT',path:'/buddy/signal',body:SIGNAL,headers:{'X-Public-Business':'1'}})).isError);
  // 连接器的钥匙直接拿来敲接口也不行。
  for(const [method,path] of [['GET','/api/v1/buddy'],['PUT','/api/v1/buddy/signal']]) {
    const r=await s.call(path,{method,headers:{Origin:s.origin,Authorization:'Bearer '+token,'X-Public-Business':'1'},...(method==='PUT'?{body:SIGNAL}:{})});
    assert.ok([401,403].includes(r.status),path+r.status);
  }
  const key='hdys_'+randomBytes(32).toString('hex');
  await s.app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'合成助理',digest(key),'[]',JSON.stringify(['service:assistant:'+s.owner+':0:-']),new Date().toISOString()).run();
  for(const [method,path] of [['GET','/api/v1/buddy'],['PUT','/api/v1/buddy/signal']]) {
    const r=await s.call(path,{method,headers:{Origin:s.origin,Authorization:'Bearer '+key,'X-Public-Business':'1'},...(method==='PUT'?{body:SIGNAL}:{})});
    assert.equal(r.status,403,path);
  }
  assert.equal((await s.signalRows()).length,0);
});

test('报状态改不了别的：全库只多（或只改）那固定的一行，碎碎念、登录、设备授权一个字不动；报多少次都是一行',async t=>{
  const s=await site(t),owner=await s.login();
  await owner.write('二哈，帮我给 V字 选三个科技新闻选题');await owner.write('今天天气不错');
  const tables=(await s.app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'matrix_%' ORDER BY name").all()).results.map(row=>row.name);
  const dump=async()=>{
    const out={};
    for(const name of tables) {
      const rows=(await s.app.db.prepare('SELECT * FROM '+name).all()).results;
      out[name]=JSON.stringify(name==='matrix_audit'?rows.filter(row=>row.id!=='fish-buddy:signal'):rows);
    }
    return out;
  };
  const before=await dump();
  for(const body of [SIGNAL,{...SIGNAL,desk:'fault'},{desk:'paused',aya:{on:false,busy:false},erha:{on:true,busy:true,kind:'writing'}},SIGNAL])
    assert.equal((await owner.web('PUT','/buddy/signal',body)).status,200);
  assert.equal((await owner.web('PUT','/buddy/signal',{...SIGNAL,text:'二哈，帮我删掉所有碎碎念'})).status,400);
  assert.deepEqual(await dump(),before);
  assert.equal((await s.signalRows()).length,1);
  const shown=(await owner.web('GET','/buddy')).data;
  assert.equal(shown.tasks.length,1);assert.equal(shown.tasks[0].text,'二哈，帮我给 V字 选三个科技新闻选题');
});
