// 鱼搭子：只给登录着的主人看；交办记录就是碎碎念里喊过名字的那几条；状态信号只收固定的几个词。全部合成数据。
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import test from 'node:test';
import worker from '../dist/server/index.js';
import {digest} from '../src/security.mjs';
import {fixture,PASSWORD,USERNAME} from './harness.mjs';
import {BUDDY_PEOPLE,buddyAskProblem,buddyPerson,buddyPose,buddySignalNote,buddySplit,buddyTask,buddyTasks} from '../web/fish-buddy-tasks.mjs';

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
  for(const signal of [null,undefined,{...fresh,fresh:false},{at:fresh.at,fresh:true}])
    for(const key of ['aya','erha'])assert.deepEqual(buddyPerson(signal,key),{key,name:BUDDY_PEOPLE[key].name,state:'nosignal',label:'无信号',busy:false});
  assert.equal(buddyPerson({...fresh,aya:{on:false,busy:false}},'aya').label,'未启用');
  assert.equal(buddyPerson({...fresh,desk:'paused'},'erha').label,'已暂停');
  assert.deepEqual(buddyPerson({...fresh,desk:'fault'},'erha'),{key:'erha',name:'二哈',state:'fault',label:'接单台出故障',busy:false});
  const pose=(a,b)=>buddyPose({busy:a},{busy:b});
  assert.deepEqual([pose(false,false),pose(true,false),pose(false,true),pose(true,true)],[0,1,2,3]);
  assert.equal(buddyPose(buddyPerson(null,'aya'),buddyPerson(null,'erha')),0);
  assert.equal(buddySignalNote(fresh),'');
  assert.match(buddySignalNote(null),/还没有收到后台的状态信号/);
  assert.match(buddySignalNote({...fresh,fresh:false,at:new Date(Date.now()-42*60000).toISOString()}),/已经 42 分钟没有报状态/);
  assert.match(buddySignalNote({...fresh,desk:'paused'}),/暂停/);assert.match(buddySignalNote({...fresh,desk:'fault'}),/故障/);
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

test('交办走的是原来写碎碎念那条路：只有阿雅带「本人交办」标记；页面不碰接单、派单和批准设备的接口',async()=>{
  const {readFile}=await import('node:fs/promises');
  const page=await readFile(new URL('../web/pages/fish-buddy.mjs',import.meta.url),'utf8');
  assert.equal(BUDDY_PEOPLE.aya.ask,true);assert.ok(!BUDDY_PEOPLE.erha.ask);
  assert.match(page,/apiNetwork\("\/note-entries\/" \+ attempt\.id, \{method: "PUT"/);
  assert.match(page,/person\.ask \? \{"X-Ayah-Request": "1"\} : \{\}/);
  assert.match(page,/version: 0, save_id: attempt\.save_id/);
  // 这一页只有三处读写：鱼搭子自己的读取、设备开通没有（只读）、新写一条碎碎念。
  const calls=[...page.matchAll(/api(?:Network)?\(\s*"([^"]+)"/g)].map(found=>found[1]).sort();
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
