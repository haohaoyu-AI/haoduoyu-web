// 鱼搭子聊天（网站这一半）：谁能收发和读、设备开通的范围、话怎么存、接单台怎么取怎么回、撤销和乱序。全部合成数据，打在真的网站程序上。
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import worker from '../dist/server/index.js';
import {digest} from '../src/security.mjs';
import {READER_LIVE} from '../src/buddy-cli.mjs';
import {BUDDY_CHAT_DDL,CHAT_LIMITS} from '../src/fish-buddy-chat.mjs';
import {fixture,PASSWORD,USERNAME} from './harness.mjs';

const pair=()=>{const keys=generateKeyPairSync('ed25519');return {keys,pub:keys.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')};};
const approverKeys=pair(),chatApprover=pair(),deskKeys=pair(),DESK_PATH='/api/v1/buddy/chat/desk';
const ON={aya:'all',erha:'all'};

async function chatSite(t,more={}) {
  const app=await fixture(t),origin=app.origin,owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',AYAH_APPROVER_PUBLIC:approverKeys.pub,BUDDY_CHAT_APPROVER_PUBLIC:chatApprover.pub,BUDDY_CHAT_DESK_PUBLIC:deskKeys.pub,...more};
  const call=async(path,{method='GET',body,raw,headers={}}={})=>{
    const h=new Headers(headers);if(body!==undefined||raw!==undefined)h.set('Content-Type','application/json');
    const r=await worker.fetch(new Request(origin+path,{method,headers:h,redirect:'manual',body:raw??(body===undefined?undefined:JSON.stringify(body))}),env);
    const text=await r.text();let json;try {json=JSON.parse(text);} catch {}
    return {status:r.status,headers:r.headers,json,data:json?.data,code:json?.error?.code,text};
  };
  const approve=async(code,action='approve',scope,challenge,key=scope==='buddy-chat'?chatApprover:approverKeys)=>{
    if(scope==='buddy-chat'&&action==='approve'&&challenge===undefined) {
      const show=await approve(code,'show',scope);
      if(show.status!==200)return show;
      challenge=show.data.challenge;
    }
    const raw=JSON.stringify({action,code,...(scope?{scope}:{}),...(challenge?{challenge}:{})}),at=Date.now(),target=origin+'/api/v1/auth/ayah-devices/approver';
    return call('/api/v1/auth/ayah-devices/approver',{method:'POST',raw,headers:{'X-Ayah-Signature':'t='+at+',sig='+
      sign(null,Buffer.from(['POST',target,at,raw].join('\n')),key.keys.privateKey).toString('base64')}});
  };
  /** 一次网页登录就是一台设备。chat：顺手把「鱼搭子聊天」这个范围开通。 */
  const device=async({chat=false,ayah=false}={})=>{
    const r=await call('/api/v1/auth/login',{method:'POST',headers:{Origin:origin},body:{username:USERNAME,password:PASSWORD}});assert.equal(r.status,200,r.text);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    const web=(method,path,body,extra={})=>call('/api/v1'+path,{method,body,headers:{Origin:origin,Cookie:cookie,'X-Public-Business':'1',...extra}});
    const me={cookie,web,
      chat:(method,path='',body,grant=me.grant)=>web(method,'/buddy/chat'+path,body,{'X-Buddy-Chat':'1','X-Buddy-Grant':grant||''}),
      say:(who,text,id=randomUUID())=>me.chat('POST','/'+who,{id,text}),
      open:async(base='/auth/buddy-chat-devices')=>{const code=(await web('POST',base+'/apply',{})).data.code;
        assert.equal((await approve(code,'approve',base.includes('chat')?'buddy-chat':undefined)).status,200);
        if(base.includes('chat'))me.grant=(await web('GET',base)).data.grant;
        return code;}};
    if(chat)await me.open();
    if(ayah)await me.open('/auth/ayah-devices');
    return me;
  };
  let clock=0;
  const desk=(body,{at=clock=Math.max(clock+1,Date.now()),key=deskKeys.keys.privateKey,target=origin+DESK_PATH,sent,headers={}}={})=>{
    const raw=JSON.stringify(body);
    return call(DESK_PATH,{method:'POST',raw:sent??raw,headers:{'X-Buddy-Desk-Signature':'t='+at+',sig='+
      sign(null,Buffer.from(['POST',target,at,raw].join('\n')),key).toString('base64'),...headers}});
  };
  const pull=(on=ON,slots={aya:[0,1],erha:[0,1]})=>desk({op:'pull',on,slots});
  /** 接单台取走一句：返回轮次编号。 */
  const take=async id=>{const turn=randomUUID(),r=await desk({op:'claim',id,turn});assert.equal(r.status,200,r.text);return turn;};
  const rows=async()=>(await app.db.prepare("SELECT * FROM matrix_buddy_chat WHERE role IN ('me','buddy','mark') ORDER BY created_at,rowid").all()).results;
  const revision=async()=>(await app.db.prepare('SELECT revision FROM matrix_control WHERE id=1').first()).revision;
  return {app,env,origin,owner,call,approve,device,desk,pull,take,rows,revision};
}

async function verifiedReset(s,me) {
  const first=await me.chat('POST','/aya/reset',{epoch:0});
  assert.equal(first.status,202,first.text);
  const {challenge}=first.data;
  const checks=(await s.desk({op:'pull',on:ON,slots:{aya:[0,(await me.chat('GET')).data.desk.slots.aya.at(-1)],erha:[]}})).data.checks;
  assert.equal(checks[0].challenge,challenge);
  assert.equal((await s.desk({op:'verify',who:'aya',challenge,ok:true})).data.saved,true);
  return me.chat('POST','/aya/reset',{epoch:0,challenge});
}

test('没配接单台公钥就是整个关着：聊天各口 404，鱼搭子原来的接口照旧，只多报一个 chat:false',async t=>{
  const s=await chatSite(t,{BUDDY_CHAT_DESK_PUBLIC:undefined}),me=await s.device();
  for(const r of [await me.web('POST','/auth/buddy-chat-devices/apply',{}),await s.approve('123456','approve','buddy-chat'),await me.chat('GET'),await me.say('aya','在吗'),await s.pull()]) {assert.equal(r.status,404,r.text);assert.equal(r.code,'BUDDY_CHAT_CLOSED');}
  const closed=(await me.web('GET','/buddy')).data;
  assert.equal(closed.chat,false);assert.deepEqual(Object.keys(closed).sort(),['chat','now','signal','tasks']);
  for(const bad of ['','short',deskKeys.pub+'A','not base64 !!']) {s.env.BUDDY_CHAT_DESK_PUBLIC=bad;assert.equal((await me.chat('GET')).status,404,bad);}
  s.env.BUDDY_CHAT_DESK_PUBLIC=deskKeys.pub;
  for(const bad of [undefined,approverKeys.pub,deskKeys.pub]) {
    s.env.BUDDY_CHAT_APPROVER_PUBLIC=bad;
    assert.equal((await me.web('POST','/auth/buddy-chat-devices/apply',{})).status,404);
    assert.equal((await me.web('GET','/buddy')).data.chat,false);
  }
  s.env.BUDDY_CHAT_APPROVER_PUBLIC=chatApprover.pub;
  assert.equal((await me.web('GET','/buddy')).data.chat,true);assert.equal((await me.chat('GET')).status,403);await me.open();
  await s.pull();
  const other=await s.device(),pending=(await other.web('POST','/auth/buddy-chat-devices/apply',{})).data.code;
  s.env.BUDDY_CHAT_DESK_PUBLIC=pair().pub;assert.equal((await me.chat('GET')).status,403);
  assert.equal((await s.approve(pending,'approve','buddy-chat')).status,404);
  assert.deepEqual((await me.web('GET','/auth/buddy-chat-devices')).data.devices,[]);
  await me.open();assert.equal((await me.chat('GET')).data.desk,null);
  // 网站没开登录时认不出主人：整个鱼搭子（含聊天）不开。
  const open={...s.env};delete open.LOGIN_REQUIRED;open.PUBLIC_BUSINESS_MODE='1';
  const r=await worker.fetch(new Request(s.origin+'/api/v1/buddy/chat',{headers:{Cookie:me.cookie}}),open);
  assert.equal(r.status,404);assert.equal((await r.json()).error.code,'BUDDY_CLOSED');
});

test('只给登录着的主人、开通过「鱼搭子聊天」的设备：没登录、各种钥匙、没开通、只开通过交办给阿雅的，读和发都进不来',async t=>{
  const s=await chatSite(t);
  for(const [method,path] of [['GET','/api/v1/buddy/chat'],['POST','/api/v1/buddy/chat/aya'],['POST','/api/v1/buddy/chat/erha/reset']]) {
    const r=await s.call(path,{method,headers:{Origin:s.origin,'X-Public-Business':'1','X-Buddy-Chat':'1'},...(method==='POST'?{body:{id:randomUUID(),text:'在吗'}}:{})});
    assert.equal(r.status,401,path);assert.equal(r.code,'LOGIN_REQUIRED');
  }
  for(const [prefix,permissions] of [['hdys_',['service:archive']],['hdys_',['service:erha']],['hdy_',['read','write']]]) {
    const token=prefix+randomBytes(32).toString('hex');
    await s.app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(randomUUID(),'合成钥匙',digest(token),'[]',JSON.stringify(permissions),new Date().toISOString()).run();
    for(const [method,path] of [['GET','/api/v1/buddy/chat'],['POST','/api/v1/buddy/chat/aya'],['POST',DESK_PATH]]) {
      const r=await s.call(path,{method,headers:{Origin:s.origin,Authorization:'Bearer '+token,'X-Public-Business':'1','X-Buddy-Chat':'1'},
        ...(method==='POST'?{body:{id:randomUUID(),text:'在吗'}}:{})});
      assert.ok([401,403].includes(r.status),prefix+permissions+path+r.text);
    }
  }
  const plain=await s.device(),old=await s.device({ayah:true}),phone=await s.device({chat:true});
  await s.pull();
  for(const me of [plain,old]) {
    for(const r of [await me.chat('GET'),await me.chat('GET','?who=aya&before='+new Date().toISOString()),await me.say('aya','在吗'),
      await me.chat('POST','/aya/reset',{epoch:0}),await me.chat('POST','/aya/cancel',{id:randomUUID()})]) {
      assert.equal(r.status,403,r.text);assert.equal(r.code,'CHAT_DEVICE');
    }
  }
  // 两本账各记各的：开通过「交办给阿雅」的设备，聊天这边仍是没开通；反过来也一样。
  assert.equal((await old.web('GET','/auth/ayah-devices')).data.state,'allowed');
  assert.equal((await old.web('GET','/auth/buddy-chat-devices')).data.state,'none');
  assert.equal((await phone.web('GET','/auth/buddy-chat-devices')).data.state,'allowed');
  assert.equal((await phone.web('GET','/auth/ayah-devices')).data.state,'none');
  assert.equal((await phone.chat('GET')).status,200);
  assert.equal((await phone.say('aya','在吗')).status,201);
  // 发的时候少一个页面才会带的标记、来源不对、带了参数，都不收。
  for(const headers of [{Origin:s.origin,Cookie:phone.cookie,'X-Public-Business':'1'},{Origin:s.origin,Cookie:phone.cookie,'X-Buddy-Chat':'1'},
    {Origin:'https://evil.example',Cookie:phone.cookie,'X-Public-Business':'1','X-Buddy-Chat':'1'},{Cookie:phone.cookie,'X-Public-Business':'1','X-Buddy-Chat':'1'}]) {
    const r=await s.call('/api/v1/buddy/chat/aya',{method:'POST',headers,body:{id:randomUUID(),text:'在吗'}});
    assert.equal(r.status,403,JSON.stringify(headers)+r.text);
  }
  assert.equal((await phone.chat('POST','/aya?x=1',{id:randomUUID(),text:'在吗'})).status,400);
  assert.equal((await phone.chat('PUT','/aya',{id:randomUUID(),text:'在吗'})).status,405);
  assert.equal((await s.rows()).length,1);
});

test('开通码分范围、只能用一次：交办的码开不了聊天，用过、撤销后、重新申请后的旧码都作废；批准时说明开的是哪个范围',async t=>{
  const s=await chatSite(t),me=await s.device();
  const ayahCode=(await me.web('POST','/auth/ayah-devices/apply',{})).data.code,chatCode=(await me.web('POST','/auth/buddy-chat-devices/apply',{})).data.code;
  assert.notEqual(ayahCode,chatCode);
  const C='buddy-chat';
  const ticket=(await s.approve(chatCode,'show',C)).data.challenge;
  assert.match(ticket,/^[a-f0-9]{64}$/);
  assert.equal((await s.approve(chatCode,'approve',C,ticket,approverKeys)).status,401);
  assert.equal((await s.approve(chatCode,'approve',C,ticket,deskKeys)).status,401);
  assert.equal((await s.approve(chatCode,'approve',C,null)).status,400);
  assert.equal((await s.approve(chatCode,'approve',C,'x')).status,409);
  assert.equal((await s.approve(ayahCode,'show')).data.scope,'ayah');assert.equal((await s.approve(chatCode,'show',C)).data.scope,C);
  // 原来那句「允许这台设备 ＋ 码」不带范围：只算交办，拿聊天的码去说也开不了；反过来也一样。说不认识的范围直接不收。
  assert.equal((await s.approve(chatCode)).status,404);assert.equal((await s.approve(chatCode,'approve','ayah')).status,404);
  assert.equal((await s.approve(ayahCode,'approve',C)).status,404);assert.equal((await s.approve(chatCode,'approve','all')).status,400);
  assert.equal((await me.web('GET','/auth/buddy-chat-devices')).data.state,'waiting');assert.equal((await me.web('GET','/auth/ayah-devices')).data.state,'waiting');
  const first=await s.approve(ayahCode);
  assert.equal(first.data.scope,'ayah');assert.equal(first.data.allowed,true);
  assert.equal((await me.web('GET','/auth/buddy-chat-devices')).data.state,'waiting');   // 交办那个码没有顺手把聊天也开了
  assert.equal((await me.chat('GET')).status,403);
  assert.equal((await s.approve(ayahCode)).status,404);assert.equal((await s.approve(ayahCode,'approve',C)).status,404);   // 用过的码
  assert.equal((await s.approve(chatCode,'approve',C)).data.scope,C);
  assert.equal((await me.chat('GET')).status,200);
  assert.equal((await s.approve(chatCode,'approve',C)).status,404);
  assert.equal((await me.web('POST','/auth/buddy-chat-devices/apply',{})).code,'ALREADY_ALLOWED');
  // 撤销只撤聊天这一个范围；撤销以后旧码不能把它再开回来，交办那个范围不受影响。
  const id=(await me.web('GET','/auth/buddy-chat-devices')).data.devices[0].id;
  assert.equal((await me.web('POST','/auth/buddy-chat-devices/revoke',{id})).status,200);
  assert.equal((await me.chat('GET')).code,'CHAT_DEVICE');assert.equal((await s.approve(chatCode,'approve',C)).status,404);
  assert.equal((await me.web('GET','/auth/ayah-devices')).data.state,'allowed');
  const stale=(await me.web('POST','/auth/buddy-chat-devices/apply',{})).data.code,fresh=(await me.web('POST','/auth/buddy-chat-devices/apply',{})).data.code;
  if(stale!==fresh)assert.equal((await s.approve(stale,'approve',C)).status,404);
  assert.equal((await s.approve(fresh,'approve',C,ticket)).status,409);
  assert.equal((await s.approve(fresh,'approve',C)).status,200);assert.equal((await me.chat('GET')).status,200);
});

test('发一句：格式不对的不收；接单台没来过、暂停、这一位没开时不收并说原因；同一个编号重发不存第二条；不进碎碎念、审计、备份、搜索，也不涨改动号',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),before=await s.revision();
  const silent=await me.say('aya','在吗');
  assert.equal(silent.status,409);assert.equal(silent.code,'CHAT_UNAVAILABLE');assert.match(silent.json.error.message,/联系不上接单台/);
  await s.pull({aya:'all',erha:'off'});
  assert.equal((await me.say('erha','在吗')).code,'CHAT_UNAVAILABLE');
  assert.deepEqual((await me.chat('GET')).data.can,{aya:'',erha:'off'});
  for(const bad of [{id:'x',text:'在吗'},{id:randomUUID().toUpperCase(),text:'在吗'},{id:randomUUID(),text:''},{id:randomUUID(),text:'   \n '},{id:randomUUID(),text:7},
    {id:randomUUID(),text:'在吗',who:'erha'},{id:randomUUID(),text:'在吗',to:'bot:阿雅'},{text:'在吗'},{id:randomUUID(),text:'藏了\u202e一个'},{id:randomUUID(),text:'响\u0007铃'},
    {id:randomUUID(),stop:'x'},{id:randomUUID(),text:'在吗',stop:randomUUID()}])
    assert.equal((await me.chat('POST','/aya',bad)).status,400,JSON.stringify(bad));
  assert.equal((await me.say('aya','字'.repeat(CHAT_LIMITS.text+1))).status,413);
  for(const who of ['desk','阿雅','aya%2Ferha','aya/x','AYA','bot'])assert.ok([404,405,400,401,403].includes((await me.chat('POST','/'+who,{id:randomUUID(),text:'在吗'})).status),who);
  const id=randomUUID(),sent=await me.say('aya','  今天有点累，可脑子一直停不下来。\r\n第二行  ',id);
  assert.equal(sent.status,201,sent.text);
  assert.deepEqual(sent.data.message,{id,role:'me',epoch:0,text:'今天有点累，可脑子一直停不下来。\n第二行',at:sent.data.message.at,state:'queued',kind:'say'});
  assert.equal(sent.headers.get('cache-control'),'private, no-store');
  const again=await me.say('aya','今天有点累，可脑子一直停不下来。\n第二行',id);
  assert.equal(again.status,200);assert.equal(again.data.replayed,true);assert.deepEqual(again.data.message,sent.data.message);
  assert.equal((await me.say('aya','换了一句',id)).code,'CHAT_ID_TAKEN');assert.equal((await me.say('erha','今天有点累，可脑子一直停不下来。\n第二行',id)).status,409);
  assert.equal((await s.rows()).length,1);
  // 接单台暂停（看状态信号那一行）时不收。
  assert.equal((await me.web('PUT','/buddy/signal',{desk:'paused',aya:{on:true,busy:false},erha:{on:true,busy:false}})).status,200);
  const paused=await me.say('aya','还在吗');
  assert.equal(paused.code,'CHAT_UNAVAILABLE');assert.match(paused.json.error.message,/暂停/);assert.equal((await me.chat('GET')).data.paused,true);
  assert.equal((await me.web('PUT','/buddy/signal',{desk:'ok',aya:{on:true,busy:false},erha:{on:true,busy:false}})).status,200);
  // 前面没办完的太多：等回了再发。
  for(let n=1;n<CHAT_LIMITS.open;n++)assert.equal((await me.say('aya','第 '+n+' 句')).status,201);
  assert.equal((await me.say('aya','再来一句')).code,'CHAT_BUSY');
  // 哪儿都不留副本：碎碎念、审计表、全站改动号、业务备份、站内搜索。
  assert.equal(await s.revision(),before);
  assert.equal((await s.app.db.prepare('SELECT COUNT(*) AS n FROM matrix_note_entries').first()).n,0);
  assert.equal((await s.app.db.prepare("SELECT COUNT(*) AS n FROM matrix_audit WHERE detail_json LIKE '%脑子一直停不下来%'").first()).n,0);
  const admin=await s.app.login(),backup=await s.app.request('/api/v1/backup',{session:admin});
  assert.equal(backup.status,200,backup.text.slice(0,200));assert.ok(!backup.text.includes('脑子一直停不下来')&&!backup.text.includes('buddy_chat'));
  const found=await me.web('POST','/search',{q:'脑子一直停不下来'});
  assert.ok(!found.text.includes('脑子一直停不下来')||found.status!==200,found.text.slice(0,200));
  const audit=await s.app.request('/api/v1/audit',{session:admin});
  assert.ok(audit.status!==200||!audit.text.includes('脑子一直停不下来'));
});

test('接单台只认它自己的签名：登录 cookie、错的钥匙、过期的时间、改过的正文、换了地址，都不认；取话、认领、报进度、写回信按规矩来',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),wrong=pair().keys.privateKey;
  for(const r of [await me.chat('POST','/desk',{op:'pull',on:ON}),await s.call(DESK_PATH,{method:'POST',body:{op:'pull',on:ON},headers:{Origin:s.origin}}),
    await s.desk({op:'pull',on:ON},{key:wrong}),await s.desk({op:'pull',on:ON},{key:approverKeys.keys.privateKey}),await s.desk({op:'pull',on:ON},{at:Date.now()-61000}),
    await s.desk({op:'pull',on:ON},{at:Date.now()+61000}),await s.desk({op:'pull',on:ON},{target:'https://other.example'+DESK_PATH}),
    await s.desk({op:'pull',on:ON},{sent:JSON.stringify({op:'pull',on:{aya:'all',erha:'all',x:1}})})])assert.equal(r.status,401,r.text);
  for(const bad of [{op:'pull'},{op:'pull',on:{aya:true,erha:true}},{op:'pull',on:{aya:'all'}},{op:'pull',on:ON,extra:1},{op:'run',cmd:'ls'},{op:'claim',id:'x',turn:randomUUID()},{on:ON}])
    assert.equal((await s.desk(bad)).status,400,JSON.stringify(bad));
  assert.deepEqual((await s.pull()).data.items,[]);
  const a=(await me.say('aya','明天要上课，开场还没想好。')).data.message,e=(await me.say('erha','想写一篇关于拖延的文章，别讲大道理。')).data.message;
  const pulled=(await s.pull()).data.items;
  assert.deepEqual(pulled,[{id:a.id,who:'aya',state:'queued'},
    {id:e.id,who:'erha',state:'queued'}]);
  assert.ok(!JSON.stringify(pulled).includes('device'));
  const turn=await s.take(a.id);
  assert.equal((await s.desk({op:'claim',id:a.id,turn})).status,200);                       // 同一轮再认领：照给
  assert.equal((await s.desk({op:'claim',id:a.id,turn:randomUUID()})).code,'CHAT_GONE');   // 别的轮次：不给
  assert.equal((await s.desk({op:'claim',id:randomUUID(),turn})).status,404);
  assert.deepEqual((await s.pull()).data.items[0],{id:a.id,who:'aya',state:'taken',turn});
  const mine=async()=>(await me.chat('GET')).data.chats.aya.messages;
  assert.equal((await mine())[0].state,'taken');assert.equal((await mine())[0].stage,undefined);
  for(const stage of ['accepted','sent'])assert.equal((await s.desk({op:'stage',id:a.id,turn,stage})).data.saved,true);
  assert.equal((await mine())[0].stage,'sent');
  assert.equal((await s.desk({op:'stage',id:a.id,turn,stage:'正在偷看日记'})).status,400);
  assert.equal((await s.desk({op:'stage',id:a.id,turn:randomUUID(),stage:'working'})).code,'CHAT_GONE');
  // 回信：先一封进度，再一封结果。同一封重发不多存；轮次不对、带隐藏字符、空的、标记乱写的不收。
  const say=(n,tag,text,more={})=>s.desk({op:'reply',id:a.id,turn,n,tag,text,...more});
  assert.equal((await say(1,'progress','收到，我先想两个方向。')).data.saved,true);
  assert.equal((await mine())[0].stage,'working');assert.equal((await mine())[0].state,'taken');
  assert.equal((await say(1,'progress','收到，我先想两个方向。')).data.saved,false);
  for(const r of [await s.desk({op:'reply',id:a.id,turn:randomUUID(),n:2,tag:'done',text:'冒充的'}),await say(2,'done','藏\u2066了'),await say(2,'done','  '),
    await say(2,'完成','好'),await say(0,'done','好'),await say(CHAT_LIMITS.replies+1,'done','好'),await say(2,'done','好',{who:'erha'}),await say(2,'done','字'.repeat(CHAT_LIMITS.reply+1))])
    assert.ok([400,409].includes(r.status),r.text);
  assert.equal((await say(2,'done','那咱们先想开场的第一句话。<script>alert(1)</script> https://example.com/a')).data.saved,true);
  const thread=await mine();
  assert.deepEqual(thread.map(row=>[row.role,row.state||row.tag,row.to||null]),[['me','done',null],['buddy','progress',a.id],['buddy','done',a.id]]);
  assert.equal(thread[2].text,'那咱们先想开场的第一句话。<script>alert(1)</script> https://example.com/a');   // 原样存成文字，显示时由页面转义
  assert.deepEqual((await me.chat('GET')).data.chats.erha.messages.map(row=>row.id),[e.id]);                 // 阿雅的回信没有跑到二哈那边
  // 办完以后迟到的一封：几小时内还收，照样挂在原来那句下面；再晚就不收。
  assert.equal((await say(3,'said','补一句：开场别超过半分钟。')).data.saved,true);
  await s.app.db.prepare('UPDATE matrix_buddy_chat SET updated_at=? WHERE id=?').bind(new Date(Date.now()-CHAT_LIMITS.late-60000).toISOString(),a.id).run();
  assert.equal((await say(4,'said','太晚了')).code,'CHAT_GONE');
  // 没办成：只收固定的代号。
  const turnE=await s.take(e.id);
  assert.equal((await s.desk({op:'fail',id:e.id,turn:turnE,why:'主人的日记里写着……'})).status,400);
  assert.equal((await s.desk({op:'fail',id:e.id,turn:randomUUID(),why:'timeout'})).code,'CHAT_GONE');
  assert.equal((await s.desk({op:'fail',id:e.id,turn:turnE,why:'timeout'})).data.saved,true);
  assert.deepEqual((({state,why})=>({state,why}))((await me.chat('GET')).data.chats.erha.messages[0]),{state:'failed',why:'timeout'});
  assert.deepEqual((await s.pull()).data.items,[]);
});

test('撤销、退出以后：读不到历史，没取走的话作废不送，已经在办的回信还归原处；存太久没人取的也作废',async t=>{
  const s=await chatSite(t),phone=await s.device({chat:true}),laptop=await s.device({chat:true});
  await s.pull();
  const kept=(await laptop.say('aya','电脑上发的')).data.message,gone=(await phone.say('aya','手机上发的，还没取走')).data.message;
  const running=(await phone.say('erha','手机上发的，已经在办')).data.message,turn=await s.take(running.id);
  // 两台开通过的设备看到的是同一份。
  assert.deepEqual((await phone.chat('GET')).data.chats,(await laptop.chat('GET')).data.chats);
  const id=(await phone.web('GET','/auth/buddy-chat-devices')).data.devices.find(row=>row.current).id;
  assert.equal((await laptop.web('POST','/auth/buddy-chat-devices/revoke',{id})).status,200);
  for(const r of [await phone.chat('GET'),await phone.chat('GET','?who=aya&before='+new Date(Date.now()+1000).toISOString()),await phone.say('aya','撤销以后再发'),
    await phone.chat('POST','/aya/cancel',{id:gone.id}),await phone.chat('POST','/aya/reset',{epoch:0})])assert.equal(r.code,'CHAT_DEVICE',r.text);
  assert.equal((await s.desk({op:'claim',id:gone.id,turn:randomUUID()})).code,'CHAT_GONE');
  assert.deepEqual((await s.pull()).data.items.map(row=>row.id).sort(),[kept.id,running.id].sort());
  const seen=(await laptop.chat('GET')).data.chats;
  assert.deepEqual(seen.aya.messages.map(row=>[row.id,row.state,row.why||'']),[[kept.id,'queued',''],[gone.id,'failed','revoked']]);
  assert.equal((await s.desk({op:'reply',id:running.id,turn,n:1,tag:'done',text:'写好了开头。'})).data.saved,true);
  assert.equal((await laptop.chat('GET')).data.chats.erha.messages.length,2);
  // 退出登录：这台设备也就没了。
  await s.app.db.prepare('DELETE FROM matrix_sessions WHERE token_hash=?').bind(digest(laptop.cookie.split('=')[1])).run();
  assert.equal((await laptop.chat('GET')).status,401);
  assert.deepEqual((await s.pull()).data.items,[]);
  assert.equal((await s.rows()).find(row=>row.id===kept.id).state,'failed');
  // 存下太久没人取：页面上直接算没送到，接单台来了也不再给它。
  const later=await s.device({chat:true}),old=(await later.say('aya','半小时前说的')).data.message;
  await s.app.db.prepare('UPDATE matrix_buddy_chat SET created_at=? WHERE id=?').bind(new Date(Date.now()-CHAT_LIMITS.stale-60000).toISOString(),old.id).run();
  const shown=(await later.chat('GET')).data.chats.aya.messages.find(row=>row.id===old.id);
  assert.deepEqual([shown.state,shown.why],['failed','stale']);
  assert.equal((await s.rows()).find(r=>r.id===old.id).state,'failed');
  assert.equal((await s.desk({op:'claim',id:old.id,turn:randomUUID()})).code,'CHAT_GONE');
  assert.deepEqual((await s.pull()).data.items,[]);
  // 接单台很久没来：页面知道现在发不了。
  await s.app.db.prepare("UPDATE matrix_buddy_chat SET updated_at=? WHERE role='state' AND who='-'").bind(new Date(Date.now()-CHAT_LIMITS.desk-60000).toISOString()).run();
  assert.deepEqual((await later.chat('GET')).data.can,{aya:'silent',erha:'silent'});
});

test('撤回、请求停止、新对话：没取走的才能撤；在办的才能请求停；新对话从空白开始，旧的翻得到但不带过去，迟到的回信留在旧对话里',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  await s.pull();
  const first=(await me.say('aya','先说第一件事')).data.message,second=(await me.say('aya','这句想撤回')).data.message;
  assert.equal((await me.chat('POST','/aya/cancel',{id:second.id})).data.cancelled,true);
  assert.equal((await me.chat('POST','/aya/cancel',{id:second.id})).code,'CHAT_TAKEN');
  assert.equal((await me.chat('POST','/erha/cancel',{id:first.id})).code,'CHAT_TAKEN');            // 对象不对
  assert.equal((await me.chat('POST','/aya',{id:randomUUID(),stop:first.id})).code,'CHAT_NOT_RUNNING');   // 还没取走的不用停，撤回就行
  const turn=await s.take(first.id);
  assert.equal((await me.chat('POST','/aya/cancel',{id:first.id})).code,'CHAT_TAKEN');
  assert.equal((await me.chat('POST','/erha',{id:randomUUID(),stop:first.id})).code,'CHAT_NOT_RUNNING');
  const stop=await me.chat('POST','/aya',{id:randomUUID(),stop:first.id});
  assert.equal(stop.status,201,stop.text);
  assert.deepEqual((({kind,target,text,state})=>({kind,target,text,state}))(stop.data.message),{kind:'stop',target:first.id,text:'',state:'queued'});
  assert.deepEqual((await s.pull()).data.items.find(row=>row.id===stop.data.message.id),
    {id:stop.data.message.id,who:'aya',state:'queued'});
  // 还有话在办：不让开新对话。
  assert.equal((await me.chat('POST','/aya/reset',{epoch:0})).code,'CHAT_BUSY');
  const stopTurn=await s.take(stop.data.message.id);
  assert.equal((await s.desk({op:'fail',id:first.id,turn,why:'stopped'})).data.saved,true);
  assert.equal((await s.desk({op:'reply',id:stop.data.message.id,turn:stopTurn,n:1,tag:'done',text:'已经停下，还没动任何东西。'})).data.saved,true);
  for(const bad of [{},{epoch:-1},{epoch:'0'},{epoch:0,who:'erha'}])assert.equal((await me.chat('POST','/aya/reset',bad)).status,400);
  const fresh=await verifiedReset(s,me);
  assert.deepEqual(fresh.data,{epoch:1,started:true});
  assert.deepEqual((await me.chat('POST','/aya/reset',{epoch:0})).data,{epoch:1,started:false});   // 连点两下、另一台刚开过：不开第二次
  const now=(await me.chat('GET')).data.chats;
  assert.deepEqual([now.aya.epoch,now.aya.messages.length,now.aya.more,now.erha.epoch],[1,0,true,0]);
  // 旧对话里那句迟到的回信：挂回旧对话，不出现在新对话里。
  assert.equal((await s.desk({op:'reply',id:stop.data.message.id,turn:stopTurn,n:2,tag:'said',text:'迟到的一句'})).data.saved,true);
  assert.equal((await me.say('aya','旧页面发的')).status,409);
  const next=(await me.chat('POST','/aya',{id:randomUUID(),epoch:1,text:'新对话的第一句'})).data.message;
  assert.equal(next.epoch,1);
  assert.deepEqual((await me.chat('GET')).data.chats.aya.messages.map(row=>row.id),[next.id]);
  const old=(await me.chat('GET','?who=aya&before='+next.at)).data;
  assert.ok(old.messages.some(row=>row.role==='mark'&&row.epoch===1));
  assert.ok(old.messages.some(row=>row.text==='迟到的一句'&&row.epoch===0));
  assert.ok(old.messages.every(row=>row.id!==next.id));
  for(const bad of ['?who=aya','?who=bot&before='+next.at,'?who=aya&before=昨天','?who=aya&before='+next.at+'&limit=9999'])assert.equal((await me.chat('GET',bad)).status,400,bad);
  // 接单台要衔接上下文时只拿得到同一位、同一个对话里办完的话。
  const turnNext=await s.take(next.id);
  assert.equal((await s.desk({op:'reply',id:next.id,turn:turnNext,n:1,tag:'done',text:'新对话的回答'})).data.saved,true);
  const follow=(await me.chat('POST','/aya',{id:randomUUID(),epoch:1,text:'接着问'})).data.message;
  assert.deepEqual((await s.desk({op:'history',who:'aya',epoch:1,before:follow.id})).data.messages,[{role:'me',text:'新对话的第一句'},{role:'buddy',text:'新对话的回答'}]);
  assert.deepEqual((await s.desk({op:'history',who:'erha',epoch:0,before:follow.id})).data.messages,[]);
});

test('建表：正式迁移和网站自己补建的是同一份；表不在时第一次用到会补上，重复执行、并发执行都无害，回退再升级历史还在',async t=>{
  const migration=await readFile(new URL('../drizzle/0036_buddy_chat.sql',import.meta.url),'utf8');
  assert.deepEqual(migration.trim().split('--> statement-breakpoint\n').map(sql=>sql.trim().replace(/;$/,'')),[...BUDDY_CHAT_DDL]);
  for(const sql of BUDDY_CHAT_DDL)assert.match(sql,/^CREATE (TABLE|INDEX) IF NOT EXISTS `matrix_buddy_chat/);
  const s=await chatSite(t),me=await s.device({chat:true});
  await s.app.db.prepare('DROP TABLE matrix_buddy_chat').run();
  const both=await Promise.all([s.pull(),s.pull(),me.chat('GET')]);
  assert.equal(both[2].status,200);
  assert.ok(both.slice(0,2).some(r=>r.status===200));
  for(const r of both.slice(0,2))assert.ok(r.status===200||r.code==='CHAT_REPLAY',r.text);
  const said=(await me.say('aya','表是刚补上的')).data.message;
  for(const sql of BUDDY_CHAT_DDL)await s.app.db.prepare(sql).run();   // 之后再按正式流程执行迁移：不报错，也不清空
  assert.deepEqual((await me.chat('GET')).data.chats.aya.messages.map(row=>row.id),[said.id]);
  const plan=(await s.app.db.prepare("EXPLAIN QUERY PLAN SELECT id FROM matrix_buddy_chat WHERE state IN ('queued','taken') AND user_id=? ORDER BY created_at,rowid LIMIT 40").bind(s.owner).all()).results;
  assert.match(JSON.stringify(plan),/matrix_buddy_chat_open/);assert.doesNotMatch(JSON.stringify(plan),/TEMP B-TREE|SCAN/);
});

test('聊天不借用交办授权；请求停止能单独了结；取走后太久没动静的照实显示丢了，不挡新话和新对话',async t=>{
  const s=await chatSite(t),both=await s.device({chat:true,ayah:true}),only=await s.device({chat:true});
  await s.pull();
  const a=(await both.say('aya','把上周的碎碎念整理一下')).data.message,b=(await only.say('aya','把上周的碎碎念整理一下，第二台')).data.message;
  const items=(await s.pull()).data.items;
  for(const id of [a.id,b.id])assert.deepEqual(Object.keys(items.find(row=>row.id===id)).sort(),['id','state','who']);
  // 交办给阿雅那个范围在别处被撤销：再取这句时就不算了（聊天还能用，只是阿雅不替它读碎碎念）。
  const id=(await both.web('GET','/auth/ayah-devices')).data.devices[0].id;
  assert.equal((await only.web('POST','/auth/ayah-devices/revoke',{id})).status,200);
  const turn=randomUUID(),claimed=await s.desk({op:'claim',id:a.id,turn});
  assert.equal(claimed.status,200,claimed.text);assert.equal(claimed.data.ayah,false);
  assert.equal((await s.desk({op:'fail',id:a.id,turn,why:'scope'})).data.saved,true);
  assert.equal((await both.chat('GET')).data.chats.aya.messages.find(row=>row.id===a.id).why,'scope');
  assert.equal((await s.desk({op:'fail',id:b.id,why:'随便写的原因'})).status,400);
  // 请求停止：接单台转达以后单独了结；普通的话不能这样了结（要有回信或原因）。
  const bTurn=await s.take(b.id),stop=(await only.chat('POST','/aya',{id:randomUUID(),stop:b.id})).data.message,stopTurn=await s.take(stop.id);
  assert.equal((await s.desk({op:'settle',id:b.id,turn:bTurn})).code,'CHAT_GONE');
  assert.equal((await s.desk({op:'settle',id:stop.id,turn:randomUUID()})).code,'CHAT_GONE');
  assert.equal((await s.desk({op:'settle',id:stop.id,turn:stopTurn})).data.saved,true);
  assert.equal((await s.desk({op:'settle',id:stop.id,turn:stopTurn})).data.saved,false);
  assert.equal((await only.chat('GET')).data.chats.aya.messages.find(row=>row.id===stop.id).state,'done');
  // b 被取走以后接单台再没来过（停用了、退回旧版了）：8 小时后照实显示丢了，不再算「在办」。
  assert.equal((await only.chat('POST','/aya/reset',{epoch:0})).code,'CHAT_BUSY');
  await s.app.db.prepare('UPDATE matrix_buddy_chat SET updated_at=? WHERE id=?').bind(new Date(Date.now()-CHAT_LIMITS.hung-60000).toISOString(),b.id).run();
  const hung=(await only.chat('GET')).data.chats.aya.messages.find(row=>row.id===b.id);
  assert.equal(hung.state,'failed');assert.equal(hung.why,'lost');assert.equal(hung.stage,undefined);
  assert.equal((await only.say('aya','新的一句')).status,201);
  assert.equal((await only.chat('POST','/aya/cancel',{id:(await only.chat('GET')).data.chats.aya.messages.at(-1).id})).data.cancelled,true);
  assert.deepEqual((await verifiedReset(s,only)).data,{epoch:1,started:true});
});

test('停止不受在办数和小时上限阻挡，重放不多停一次，也不能越权',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),other=await s.device();
  await s.pull();
  const id=(await me.say('aya','目标')).data.message.id,turn=await s.take(id);
  for(let n=1;n<CHAT_LIMITS.open;n++)assert.equal((await me.say('aya','测试'+n)).status,201);
  assert.equal((await me.say('aya','满了')).code,'CHAT_BUSY');
  const stop={id:randomUUID(),stop:id};
  assert.equal((await me.chat('POST','/aya',stop)).status,201);
  assert.equal((await other.chat('POST','/aya',stop)).status,403);
  assert.equal((await me.chat('POST','/aya',stop)).data.replayed,true);
  assert.equal((await me.chat('POST','/aya',{id:randomUUID(),stop:id})).status,409);
  await s.desk({op:'fail',id:stop.id,turn:await s.take(stop.id),why:'nostop'});
  await s.app.db.prepare("UPDATE matrix_buddy_chat SET state='done' WHERE state='queued'").run();
  await s.app.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO matrix_buddy_chat SELECT 'sample-'||i,user_id,who,epoch,role,'done',text,meta_json,created_at,updated_at
    FROM matrix_buddy_chat,n WHERE id=?`).bind(CHAT_LIMITS.hourly,id).run();
  assert.equal((await me.say('aya','小时上限')).status,429);
  const concurrent=await Promise.all(Array.from({length:6},()=>me.chat('POST','/aya',{id:randomUUID(),stop:id})));
  assert.deepEqual(concurrent.map(x=>x.status).sort(),[201,409,409,409,409,409]);
  const second=concurrent.find(x=>x.status===201).data.message;
  const secondTurn=await s.take(second.id);
  assert.equal((await s.desk({op:'commit',id:second.id,turn:secondTurn,request:randomUUID()})).status,200);
  assert.equal((await s.desk({op:'fail',id:second.id,turn:secondTurn,why:'nostop'})).data.saved,true);
  assert.equal((await me.chat('POST','/aya',{id:randomUUID(),stop:id})).status,409);
  assert.equal((await s.desk({op:'reply',id,turn,n:1,tag:'done',text:'仍然收到结果'})).data.saved,true);
});

test('投递许可和再次认领重查撤销，错误轮次不能改状态，原声转写另查聊天权限',async t=>{
  const s=await chatSite(t),phone=await s.device({chat:true}),pc=await s.device({chat:true});
  await s.pull();
  const items=[];
  for(const text of ['重领','待送','回执丢失']) {
    const id=(await phone.say('aya',text)).data.message.id,turn=await s.take(id);
    items.push({op:'permit',id,turn,sent:false});
  }
  assert.deepEqual((await s.desk(items[0])).data,{prepared:true});
  assert.equal((await s.desk({...items[0],sent:0})).status,400);
  const id=(await phone.web('GET','/auth/buddy-chat-devices')).data.devices.find(x=>x.current).id;
  await pc.web('POST','/auth/buddy-chat-devices/revoke',{id});
  assert.equal((await phone.web('POST','/speech/transcribe',{}, {'X-Buddy-Chat':'1'})).code,'CHAT_DEVICE');
  assert.equal((await s.desk({...items[0],turn:randomUUID()})).status,409);
  assert.equal((await s.pull()).data.items.length,3);
  assert.equal((await s.desk({op:'claim',id:items[0].id,turn:items[0].turn})).status,409);
  assert.equal((await s.desk(items[1])).status,409);
  assert.equal((await s.desk({...items[2],sent:true})).status,409);
  assert.deepEqual((await pc.chat('GET')).data.chats.aya.messages.map(x=>x.why),['revoked','revoked','maybe']);
});

test('已送到的超时照实说，没备用不能换，跳过撤销的空位，长回信完好入库',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  await s.pull(ON,{aya:[0],erha:[]});
  const id=(await me.say('aya','已送出')).data.message.id,turn=await s.take(id);
  await s.desk({op:'stage',id,turn,stage:'sent'});
  await s.app.db.prepare('UPDATE matrix_buddy_chat SET updated_at=? WHERE id=?').bind(new Date(Date.now()-CHAT_LIMITS.hung-1).toISOString(),id).run();
  assert.equal((await me.chat('GET')).data.chats.aya.messages[0].why,'maybe');
  assert.equal((await me.chat('POST','/aya/reset',{epoch:0})).code,'CHAT_NO_SPARE');
  assert.equal((await me.chat('GET')).data.chats.aya.epoch,0);
  const text='字'.repeat(11998)+'😀';
  assert.equal((await s.desk({op:'reply',id,turn,n:20,tag:'done',text})).data.saved,true);
  assert.equal((await me.chat('GET')).data.chats.aya.messages.at(-1).text,text);
  assert.equal((await s.pull(ON,{aya:[2,1],erha:[]})).status,400);
  await s.pull(ON,{aya:[0,2],erha:[]});
  assert.equal((await me.say('erha','无对话')).code,'CHAT_UNAVAILABLE');
  assert.deepEqual((await verifiedReset(s,me)).data,{epoch:2,started:true});
});

test('投递与撤销按写入顺序裁决，重批不复活，旧报到和进度不能重放',async t=>{
  const s=await chatSite(t),phone=await s.device({chat:true}),pc=await s.device({chat:true});
  const at=Date.now(),heartbeat={op:'pull',on:ON,slots:{aya:[0,1],erha:[0]}};
  await s.desk(heartbeat,{at});
  const a=(await phone.say('aya','提交')).data.message.id,b=(await phone.say('aya','只预检')).data.message.id;
  const c=(await phone.say('aya','没认领')).data.message.id;
  const turn=await s.take(a),t2=await s.take(b),commit={op:'commit',id:a,turn,request:randomUUID()};
  assert.equal((await s.desk({op:'permit',id:b,turn:t2,sent:false})).data.prepared,true);
  const twice=await Promise.all([s.desk(commit),s.desk(commit)]);
  assert.deepEqual(twice.map(x=>x.status).sort(),[200,409]);
  const id=(await phone.web('GET','/auth/buddy-chat-devices')).data.devices.find(x=>x.current).id;
  assert.match((await pc.web('POST','/auth/buddy-chat-devices/revoke',{id})).data.notice,/可能仍会送达/);
  await phone.open();
  assert.equal((await s.desk({...commit,id:b,turn:t2})).status,409);
  assert.equal((await s.desk({...commit,request:randomUUID()})).status,409);
  await s.pull();
  const after=(await pc.chat('GET')).data.chats.aya.messages;
  for(const x of [b,c])assert.equal(after.find(m=>m.id===x).why,'revoked');
  const old={op:'stage',id:a,turn,stage:'sent'};
  await s.desk(old,{at});await s.desk({...old,stage:'working'});
  await s.pull({aya:'off',erha:'off'});const before=(await pc.chat('GET')).data;
  await s.desk(heartbeat,{at});assert.equal((await s.desk(old,{at})).data.saved,false);
  const latest=(await pc.chat('GET')).data;
  assert.deepEqual(latest.desk,before.desk);assert.equal(latest.desk.on.aya,'off');
  assert.equal(latest.chats.aya.messages[0].stage,'working');
});

test('切换只接受这次核对，确认前出现新话则保留原对话',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});await s.pull();
  const reset=challenge=>me.chat('POST','/aya/reset',{epoch:0,...(challenge?{challenge}:{})});
  const first=(await reset()).data.challenge;
  assert.equal((await reset(first)).status,202);
  const next=(await reset()).data.challenge;
  assert.equal((await s.desk({op:'verify',challenge:first,who:'aya',ok:true})).data.saved,false);
  assert.equal((await reset(first)).status,409);
  await s.desk({op:'verify',challenge:next,who:'aya',ok:true});
  const results=await Promise.all([reset(next),me.say('aya','并发')]);
  assert.equal(results.filter(x=>x.status===409).length,1);
  const current=(await me.chat('GET')).data.chats.aya;
  if(current.epoch===0)assert.equal(current.messages[0].text,'并发');else assert.equal(current.messages.length,0);
});

test('发话和操作绑定发起时的批准，撤销后重批不接旧包，语音同样受限',async t=>{
  const s=await chatSite(t),a=await s.device({chat:true}),b=await s.device({chat:true});
  await s.pull();
  const initial=(await a.chat('GET')).data.grant,other=(await b.chat('GET')).data.grant;
  assert.match(initial,/^[a-f0-9]{64}$/);assert.notEqual(initial,other);
  const endpoint='/auth/buddy-chat-devices',devices=(await a.web('GET',endpoint)).data;
  assert.equal(devices.grant,initial);assert.ok(!JSON.stringify(devices.devices).includes(other));
  const stale=(await a.say('aya','旧消息')).data.message.id;
  const {id}=devices.devices.find(d=>d.current);
  assert.equal((await b.web('POST',endpoint+'/revoke',{id})).status,200);
  assert.equal((await a.chat('GET')).status,403);
  await a.open();const fresh=(await a.chat('GET')).data.grant;assert.notEqual(fresh,initial);
  const current=(await a.say('aya','当前消息')).data.message.id;
  const running=(await a.say('erha','进行中')).data.message.id;await s.take(running);
  const late={id:randomUUID(),text:'尚在途中'};
  for(const [path,body] of [['/aya',late],['/aya',{id:stale,text:'旧消息'}],['/aya/cancel',{id:current}],
    ['/erha',{id:randomUUID(),stop:running}],['/aya/reset',{epoch:0}],['/aya/reset',{epoch:0,challenge:randomUUID()}]]) {
    for(const token of ['',other,initial]) {
      const r=await a.chat('POST',path,body,token);
      assert.equal(r.code,'CHAT_GRANT',path+' '+r.text);
    }
  }
  assert.ok(!(await s.rows()).some(row=>row.id===late.id));
  const speech=grant=>a.web('POST','/speech/transcribe',{}, {'X-Buddy-Chat':'1','X-Buddy-Grant':grant});
  for(const grant of ['',other,initial])assert.equal((await speech(grant)).code,'CHAT_DEVICE');
  assert.equal((await speech(fresh)).status,415); // 合成 JSON 能通过权限核验，没有音频可送
  assert.equal((await a.chat('POST','/aya/cancel',{id:current})).status,200);
  assert.equal((await a.chat('POST','/erha',{id:randomUUID(),stop:running})).status,201);
});

test('报到只消费一次，取话不带正文。回信序号冲突不会使进度变成完成',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  const at=Date.now(),body={op:'pull',on:ON,slots:{aya:[0,1],erha:[0]}};
  const pull=()=>s.desk(body,{at});
  const both=await Promise.all([pull(),pull()]);
  assert.deepEqual(both.map(r=>r.status).sort(),[200,409]);
  const msg=(await me.say('aya','合成正文')).data.message;
  const replay=await pull();assert.equal(replay.status,409);assert.doesNotMatch(replay.text,/合成正文|items|checks/);
  const next=await s.pull();
  assert.deepEqual(next.data.items,[{id:msg.id,who:'aya',state:'queued'}]);
  const turn=randomUUID(),id=msg.id;
  assert.equal((await s.desk({op:'claim',id,turn})).data.text,msg.text);
  const progress={op:'reply',id,turn,n:1,text:'已开始',tag:'progress'};
  assert.equal((await s.desk(progress)).data.saved,true);
  assert.equal((await s.desk(progress)).data.replayed,true);
  for(const diff of [{text:'不同的进度'},{tag:'done'},{tag:'done',text:'结果'}])
    assert.equal((await s.desk({...progress,...diff})).code,'CHAT_REPLY_CONFLICT');
  const chat=async()=>(await me.chat('GET')).data.chats.aya.messages;
  assert.equal((await chat())[0].state,'taken');
  const final={...progress,n:2,text:'结果',tag:'done'};
  const replies=await Promise.all([s.desk(final),s.desk(final)]);
  assert.equal(replies.filter(r=>r.data.saved).length,1);assert.equal(replies.filter(r=>r.data.replayed).length,1);
  assert.deepEqual((await chat()).map(m=>m.state||m.tag),['done','progress','done']);
});

test('六条同时发送也受四条在办及每小时上限约束，重放不占位，停止另计',async t=>{
  const s=await chatSite(t),a=await s.device({chat:true}),b=await s.device({chat:true});await s.pull();
  const burst=()=>Promise.all(Array.from({length:6},(_,i)=>(i%2?a:b).say('aya','合成'+i)));
  const first=await burst();
  assert.deepEqual(first.map(x=>x.status).sort(),[201,201,201,201,409,409]);
  const n=first.findIndex(x=>x.status===201),msg=first[n].data.message;
  assert.equal((await (n%2?a:b).say('aya',msg.text,msg.id)).data.replayed,true);
  await s.app.db.prepare("UPDATE matrix_buddy_chat SET state='done' WHERE state='queued'").run();
  await s.app.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO matrix_buddy_chat SELECT 'hour-'||i,user_id,who,epoch,role,'done',text,meta_json,created_at,updated_at
    FROM matrix_buddy_chat,n WHERE id=?`).bind(CHAT_LIMITS.hourly-CHAT_LIMITS.open-1,msg.id).run();
  const limited=await burst();
  assert.deepEqual(limited.map(x=>x.status).sort(),[201,429,429,429,429,429]);
  const id=limited.find(x=>x.status===201).data.message.id;await s.take(id);
  const stop=()=>b.chat('POST','/aya',{id:randomUUID(),stop:id});
  assert.deepEqual((await Promise.all([stop(),stop()])).map(x=>x.status).sort(),[201,409]);
});

test('语音读流中、上游返回前换批准都丢弃，失败不走第二次转写，新录音可用',async t=>{
  const s=await chatSite(t),a=await s.device({chat:true}),b=await s.device({chat:true});
  const base='/auth/buddy-chat-devices',id=(await a.web('GET',base)).data.devices.find(d=>d.current).id;
  const renew=async()=>{
    const before=a.grant;
    assert.equal((await b.web('POST',base+'/revoke',{id})).status,200);
    await a.open();assert.notEqual(a.grant,before);
  };
  const seen=[];
  let reply=()=>Response.json({text:'合成转写'});
  const env={...s.env,OPENAI_API_KEY:'synthetic-transcription-key',SPEECH_FETCH:async(url,options)=>{
    seen.push(options.body instanceof FormData?await options.body.get('file').text():'第二次上传');return reply();
  }};
  const speech=body=>worker.fetch(new Request(s.origin+'/api/v1/speech/transcribe',{method:'POST',body,duplex:'half',
    headers:{Cookie:a.cookie,Origin:s.origin,'Content-Type':'audio/mp4','X-Public-Business':'1','X-Buddy-Chat':'1',
      'X-Buddy-Grant':a.grant,'X-Recording-Owner':digest('recording-owner:'+s.owner),'X-Audio-Duration-Ms':'56000'}}),env);
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  const stream=new ReadableStream({async pull(controller){
    started.resolve();await finish.promise;controller.enqueue(new TextEncoder().encode('旧音频'));controller.close();
  }},{highWaterMark:0});
  const reading=speech(stream);
  await Promise.race([started.promise,reading.then(r=>assert.fail('过早返回 '+r.status))]);
  await renew();finish.resolve();
  assert.equal((await reading).status,403);assert.deepEqual(seen,[]);
  reply=async()=>{await renew();return Response.json({text:'旧转写'});};
  const late=await speech('在途');assert.equal(late.status,403);assert.doesNotMatch(await late.text(),/旧转写/);
  reply=()=>Response.json({text:'新转写'});
  const fresh=await speech('新录音');assert.equal(fresh.status,200);assert.equal((await fresh.json()).data.text,'新转写');
  // 模拟已排定两家服务的情况。首家当场拒绝也不向第二家重传。
  env.GEMINI_API_KEY='synthetic-alternate-transcription';
  const route={providers:[{provider:'openai'},{provider:'gemini'}]};
  await s.app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind('ai-providers:settings','ai-settings','ai-providers.settings','ai-providers:settings',
      JSON.stringify({routes:{transcribe:route}}),new Date().toISOString()).run();
  const {readProviderSettings}=await import('../src/ai-provider-settings.mjs'),{routedKeys}=await import('../src/ai-keys.mjs');
  const configured=(await readProviderSettings(s.app.db)).routes.transcribe;
  assert.deepEqual((await routedKeys(s.app.db,env,configured)).map(entry=>entry.type),['openai','gemini']);
  reply=()=>new Response(null,{status:503});
  assert.ok((await speech('上游失败')).status>=400);
  assert.deepEqual(seen,['在途','新录音','上游失败']);
});

test('短语音取转写令牌期间撤权或重批按权限失效返回 403 且不上传旧音，不影响新授权与正常上游故障',async t=>{
  const s=await chatSite(t),pc=await s.device({chat:true}),a=await s.device({chat:true});
  const base='/auth/buddy-chat-devices',id=(await a.web('GET',base)).data.devices.find(d=>d.current).id;
  const revoke=async()=>assert.equal((await pc.web('POST',base+'/revoke',{id})).status,200);
  const renew=async()=>{const old=a.grant;await revoke();await a.open();assert.notEqual(a.grant,old);};
  const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
  const pem=rsa.privateKey.export({type:'pkcs8',format:'pem'});
  const makeSa=()=>JSON.stringify({client_email:'synthetic@example.invalid',project_id:'synthetic',private_key_id:randomUUID(),private_key:pem});
  let mode='renewOnToken',voices=0,other=0,aborted=false,sa=makeSa();
  const enter=Promise.withResolvers();
  const makeEnv=()=>({...s.env,GCP_SPEECH_SERVICE_ACCOUNT:sa,OPENAI_API_KEY:'synthetic-fallback-stub',SPEECH_FETCH:async(url,init)=>{
    if(url.endsWith('/token')){
      if(mode==='renewOnToken')await renew();
      if(mode==='revokeOnToken')await revoke();
      if(mode==='tokenFail')return new Response(null,{status:500});
      return Response.json({access_token:'synthetic-token',expires_in:3600});
    }
    if(!url.endsWith(':recognize')){other++;return new Response(null,{status:503});}
    voices++;
    if(mode==='renewOnResult')await renew();
    if(mode==='abort'){enter.resolve();await new Promise(r=>init.signal.addEventListener('abort',()=>{aborted=true;r();},{once:true}));}
    if(mode==='upstream503')return new Response(null,{status:503});
    if(mode==='upstreamThrow')throw new TypeError('upstream connection reset');
    return Response.json({results:[{alternatives:[{transcript:mode==='fresh'?'新授权短稿':'迟到短稿'}]}]});
  }});
  const speech=({signal,grant=a.grant}={})=>worker.fetch(new Request(s.origin+'/api/v1/speech/transcribe',{method:'POST',body:'synthetic-webm',signal,
    headers:{Cookie:a.cookie,Origin:s.origin,'Content-Type':'audio/webm','X-Public-Business':'1','X-Buddy-Chat':'1',
      'X-Buddy-Grant':grant,'X-Recording-Owner':digest('recording-owner:'+s.owner),'X-Audio-Duration-Ms':'55000'}}),makeEnv());

  // 1. 取上游令牌期间撤权重批：不上传旧音，按权限失效返回 403 CHAT_DEVICE（不误报 502）。
  const onTokenRenew=await speech();
  assert.equal(voices,0);assert.equal(other,0);
  assert.equal(onTokenRenew.status,403);
  assert.equal((await onTokenRenew.json()).error?.code,'CHAT_DEVICE');

  // 2. 取上游令牌期间仅撤权：同样不上传旧音，返回 403 CHAT_DEVICE。
  sa=makeSa();mode='revokeOnToken';
  const onTokenRevoke=await speech();
  assert.equal(voices,0);assert.equal(other,0);
  assert.equal(onTokenRevoke.status,403);
  assert.equal((await onTokenRevoke.json()).error?.code,'CHAT_DEVICE');
  await a.open();

  // 3. 识别请求在途撤权重批：迟到结果丢弃，返回 403 CHAT_DEVICE。
  sa=makeSa();mode='renewOnResult';
  const onResultRenew=await speech();
  assert.equal(voices,1);assert.equal(other,0);
  assert.equal(onResultRenew.status,403);
  const lateBody=await onResultRenew.text();
  assert.doesNotMatch(lateBody,/迟到短稿/);
  assert.equal(JSON.parse(lateBody).error?.code,'CHAT_DEVICE');

  // 4. 新授权下新录音正常转写。
  mode='fresh';
  const fresh=await speech();
  assert.equal(fresh.status,200);
  assert.equal((await fresh.json()).data?.text,'新授权短稿');
  assert.equal(voices,2);assert.equal(other,0);

  // 5. 授权有效时的正常上游故障仍报 502，且不重传、不转交第二家供应商。
  mode='upstream503';
  const up503=await speech();
  assert.equal(up503.status,502);
  assert.equal((await up503.json()).error?.code,'SPEECH_UPSTREAM_ERROR');
  assert.equal(voices,3);assert.equal(other,0);

  mode='upstreamThrow';
  const upThrow=await speech();
  assert.equal(upThrow.status,502);
  assert.equal((await upThrow.json()).error?.code,'SPEECH_UPSTREAM_ERROR');
  assert.equal(voices,4);assert.equal(other,0);

  sa=makeSa();mode='tokenFail';
  const tokFail=await speech();
  assert.equal(tokFail.status,502);
  assert.equal((await tokFail.json()).error?.code,'SPEECH_AUTH_FAILED');
  assert.equal(voices,4);assert.equal(other,0);

  // 6. 客户端中途取消：上游收到中止信号，迟到文字不返回。
  sa=makeSa();mode='abort';
  const ac=new AbortController(),pending=speech({signal:ac.signal});
  await Promise.race([enter.promise,pending.then(r=>assert.fail('过早返回 '+r.status))]);
  ac.abort();
  const cancelled=await pending;
  assert.equal(aborted,true);assert.equal(cancelled.status,403);
  assert.doesNotMatch(await cancelled.text(),/迟到短稿|新授权短稿/);
  assert.equal(other,0);
});

test('短语音上游响应正文断流：有效授权保留原错误，单撤和重批拒绝旧音，不重传',async t=>{
  const s=await chatSite(t),pc=await s.device({chat:true}),phone=await s.device({chat:true});
  const base='/auth/buddy-chat-devices',id=(await phone.web('GET',base)).data.devices.find(row=>row.current).id;
  const pem=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'});
  for(const phase of ['token','result'])for(const state of ['valid','revoke','renew']){
    const reading=Promise.withResolvers(),release=Promise.withResolvers(),calls=[],grant=phone.grant;
    const env={...s.env,OPENAI_API_KEY:'synthetic-fallback-stub',GCP_SPEECH_SERVICE_ACCOUNT:JSON.stringify({
      client_email:'fixture@example.invalid',project_id:'fixture',private_key_id:randomUUID(),private_key:pem
    }),SPEECH_FETCH:async url=>{
      const step=url.endsWith('/token')?'token':url.endsWith(':recognize')?'result':'fallback';
      calls.push(step);
      if(step!==phase)return Response.json({access_token:'synthetic-token',expires_in:3600});
      return new Response(new ReadableStream({async pull(controller){
        reading.resolve();await release.promise;controller.error(new TypeError('synthetic body disconnected'));
      }},{highWaterMark:0}));
    }};
    const response=worker.fetch(new Request(s.origin+'/api/v1/speech/transcribe',{method:'POST',body:'synthetic-webm',
      headers:{Cookie:phone.cookie,Origin:s.origin,'Content-Type':'audio/webm','X-Public-Business':'1','X-Buddy-Chat':'1',
        'X-Buddy-Grant':grant,'X-Recording-Owner':digest('recording-owner:'+s.owner),'X-Audio-Duration-Ms':'3000'}}),env);
    await Promise.race([reading.promise,response.then(r=>assert.fail('过早返回 '+r.status))]);
    if(state!=='valid'){
      assert.equal((await pc.web('POST',base+'/revoke',{id})).status,200);
      assert.equal((await phone.chat('GET')).status,403);
      if(state==='renew'){await phone.open();assert.notEqual(phone.grant,grant);}
    }
    release.resolve();
    const result=await response,code=(await result.json()).error.code;
    const expected=phase==='token'?'SPEECH_AUTH_FAILED':'SPEECH_UPSTREAM_ERROR';
    assert.deepEqual([result.status,code],state==='valid'?[502,expected]:[403,'CHAT_DEVICE'],phase+' '+state);
    assert.deepEqual(calls,phase==='token'?['token']:['token','result']);
    if(state==='revoke')await phone.open();
  }
});

test('本机未开通也能从账号安全撤销另一台。只查授权不返回内容，重批不能让旧预检通过',async t=>{
  const s=await chatSite(t),pc=await s.device(),phone=await s.device({chat:true,ayah:true});
  const base='/auth/buddy-chat-devices',headers={'X-Buddy-Check':'1'},check=path=>phone.web('GET',path,undefined,headers);
  const list=async()=> (await pc.web('GET',base)).data;
  const {state,devices}=await list();
  assert.equal(state,'none');assert.equal(devices.length,1);assert.equal(devices[0].current,false);
  assert.equal((await pc.chat('GET')).status,403);
  await s.pull();const id=(await phone.say('aya','合成消息')).data.message.id,turn=await s.take(id);
  assert.equal((await s.desk({op:'permit',id,turn,sent:false})).data.prepared,true);
  const old=phone.grant;
  assert.deepEqual((await check(base)).data,{state:'allowed',grant:old});
  assert.deepEqual((await check('/buddy/chat')).data,{device:'allowed',grant:old});
  assert.equal((await pc.web('POST',base+'/revoke',{id:devices[0].id})).data.revoked,true);
  assert.deepEqual((await list()).devices,[]);
  assert.deepEqual((await check(base)).data,{state:'none'});
  assert.equal((await check('/buddy/chat')).code,'CHAT_DEVICE');
  assert.equal((await phone.web('GET','/auth/ayah-devices')).data.state,'allowed');
  await phone.open();assert.notEqual(phone.grant,old);
  assert.equal((await phone.chat('POST','/aya',{id:randomUUID(),text:'旧授权'},old)).code,'CHAT_GRANT');
  assert.equal((await s.desk({op:'commit',id,turn,request:randomUUID()})).code,'CHAT_GONE');
});

test('deskPull 增量返回已取走但原设备被撤销或退出的消息编号，不影响其他有效设备，重批不复活，不泄露设备号',async t=>{
  const s=await chatSite(t),phone=await s.device({chat:true}),pc=await s.device({chat:true});
  assert.deepEqual((await s.pull()).data.revoked,[]);
  const mPhone=(await phone.say('aya','手机已提交')).data.message.id,tPhone=await s.take(mPhone);
  assert.equal((await s.desk({op:'commit',id:mPhone,turn:tPhone,request:randomUUID()})).status,200);
  const mPc=(await pc.say('erha','电脑仍在办')).data.message.id,tPc=await s.take(mPc);
  assert.equal((await s.desk({op:'commit',id:mPc,turn:tPc,request:randomUUID()})).status,200);
  // 均有效时 revoked 为空，item 不带 revoked 字段
  const before=(await s.pull()).data;
  assert.deepEqual(before.revoked,[]);
  assert.deepEqual(before.items.find(x=>x.id===mPhone),{id:mPhone,who:'aya',state:'taken',turn:tPhone});
  assert.deepEqual(before.items.find(x=>x.id===mPc),{id:mPc,who:'erha',state:'taken',turn:tPc});
  // 撤销手机：pull 增量返回 revoked:[mPhone] 与 item.revoked:true；电脑那条不受影响
  const phoneId=(await phone.web('GET','/auth/buddy-chat-devices')).data.devices.find(d=>d.current).id;
  assert.equal((await pc.web('POST','/auth/buddy-chat-devices/revoke',{id:phoneId})).status,200);
  const afterRevoke=await s.pull();
  assert.deepEqual(afterRevoke.data.revoked,[mPhone]);
  assert.equal(afterRevoke.data.items.find(x=>x.id===mPhone).revoked,true);
  assert.equal(afterRevoke.data.items.find(x=>x.id===mPc).revoked,undefined);
  assert.ok(!afterRevoke.text.includes(phoneId),'pull 不得泄露设备编号');
  // 手机重批后发新话：旧消息 mPhone 仍在 revoked 中，新消息 mFresh 不在
  await phone.open();
  const mFresh=(await phone.say('aya','重批后新话')).data.message.id,tFresh=await s.take(mFresh);
  const afterRenew=(await s.pull()).data;
  assert.deepEqual(afterRenew.revoked,[mPhone]);
  assert.equal(afterRenew.items.find(x=>x.id===mFresh).revoked,undefined);
  // 电脑退出登录（会话删除）：电脑的 mPc 也进入 revoked
  await s.app.db.prepare('DELETE FROM matrix_sessions WHERE token_hash=?').bind(digest(pc.cookie.split('=')[1])).run();
  const afterLogout=(await s.pull()).data;
  assert.deepEqual([...afterLogout.revoked].sort(),[mPc,mPhone].sort());
  assert.equal(afterLogout.items.find(x=>x.id===mPc).revoked,true);
  assert.equal(afterLogout.items.find(x=>x.id===mFresh).revoked,undefined);
  // 结单后不再出现在 items 和 revoked 里
  assert.equal((await s.desk({op:'fail',id:mPhone,turn:tPhone,why:'revoked'})).data.saved,true);
  assert.equal((await s.desk({op:'reply',id:mPc,turn:tPc,n:1,tag:'done',text:'已完成'})).data.saved,true);
  assert.equal((await s.desk({op:'reply',id:mFresh,turn:tFresh,n:1,tag:'done',text:'好了'})).data.saved,true);
  const settled=(await s.pull()).data;
  assert.deepEqual(settled.items,[]);assert.deepEqual(settled.revoked,[]);
});

test('没有新内容时读聊天只回「没变」：每一步操作后，只要整份内容变了就绝不说没变；授权不同、带的不像样都回整份',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),pc=await s.device({chat:true});await s.pull();
  const read=async(who,tag)=>{const r=await s.call('/api/v1/buddy/chat',{headers:{Cookie:who.cookie,...(tag===undefined?{}:{'X-Buddy-Seen':tag})}});assert.equal(r.status,200,r.text);return r;};
  const body=r=>{const {now,tag,desk,...rest}=r.data;return JSON.stringify([rest,desk?.on,desk?.slots]);};
  let last=await read(me);assert.match(last.data.tag,/^[0-9a-f]{32}$/);
  // 做一件事，再拿旧版本号去问：回「没变」当且仅当整份真的没变。changed 是预期。
  const step=async(name,changed,work)=>{
    const out=await work?.(),asked=await read(me,last.data.tag),whole=await read(me);
    assert.equal(body(whole)!==body(last),changed,name+'：整份内容变没变');
    assert.equal(asked.data.same===true,!changed,name+'：回的是不是「没变」');
    if(asked.data.same){assert.deepEqual(Object.keys(asked.data).sort(),['device','grant','now','same','tag'],'「没变」里不带聊天');assert.ok(asked.text.length<250);}
    else assert.equal(body(asked),body(whole),name+'：变了就给整份');
    last=whole;return out;
  };
  await step('什么都没做',false);
  await step('接单台照常报到',false,()=>s.pull());
  const id=(await step('我发一句',true,()=>me.say('aya','合成的一句'))).data.message.id;
  const turn=await step('被取走',true,()=>s.take(id));
  await step('提交投递',true,()=>s.desk({op:'commit',id,turn,request:randomUUID()}));
  await step('排队',true,()=>s.desk({op:'stage',id,turn,stage:'queued'}));
  await step('在办',true,()=>s.desk({op:'stage',id,turn,stage:'working'}));
  await step('进度',true,()=>s.desk({op:'reply',id,turn,n:1,tag:'progress',text:'查完了'}));
  const stop=(await step('请求停止',true,()=>me.chat('POST','/aya',{id:randomUUID(),stop:id}))).data.message.id;
  const stopTurn=await step('停止被取走',true,()=>s.take(stop));
  await step('停止已转达',true,()=>s.desk({op:'settle',id:stop,turn:stopTurn}));
  await step('没办成',true,()=>s.desk({op:'fail',id,turn,why:'stopped'}));
  await step('办完以后才到的回信',true,()=>s.desk({op:'reply',id,turn,n:2,tag:'done',text:'迟到的回信'}));
  await step('同一封回信再来一次',false,()=>s.desk({op:'reply',id,turn,n:2,tag:'done',text:'迟到的回信'}));
  const other=(await step('另一台设备给二哈发一句',true,()=>pc.say('erha','电脑上发的'))).data.message.id;
  await step('撤回',true,()=>pc.chat('POST','/erha/cancel',{id:other}));
  // 迟到的回信写入时间比前面的还早（两台机器的钟差一点）也不能漏
  await step('时间倒着的一句',true,()=>s.app.db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
    VALUES(?,?,'aya',0,'buddy','shown','钟慢了一点','{"tag":"said"}',?,?)`).bind(id+':r9',s.owner,new Date(Date.now()-60000).toISOString(),new Date(Date.now()-60000).toISOString()).run());
  // 只是时间到了，库里没人动：排队太久作废、接单台太久没来
  const old=(await me.say('aya','放很久')).data.message.id;last=await read(me);
  await step('排队太久',true,()=>s.app.db.prepare('UPDATE matrix_buddy_chat SET created_at=? WHERE id=?').bind(new Date(Date.now()-31*60000).toISOString(),old).run());
  await step('接单台说二哈没开',true,()=>s.pull({aya:'all',erha:'off'}));
  await step('接单台太久没来',true,()=>s.app.db.prepare('UPDATE matrix_buddy_chat SET updated_at=? WHERE id=?').bind(new Date(Date.now()-4*60000).toISOString(),'desk:'+s.owner).run());
  await s.pull();last=await read(me);
  assert.equal((await verifiedReset(s,me)).status,200);await s.pull();
  assert.equal((await read(me,last.data.tag)).data.same,undefined,'开了新对话');
  // 别的设备的版本号、不像样的、撤销以后的，都拿不到「没变」
  last=await read(me);
  assert.equal((await read(pc,last.data.tag)).data.same,undefined);
  for(const bad of ['','x','0'.repeat(32),last.data.tag.toUpperCase()+'0'])assert.ok((await read(me,bad)).data.chats,bad);
  const mine=(await me.web('GET','/auth/buddy-chat-devices')).data.devices.find(d=>d.current).id;
  assert.equal((await pc.web('POST','/auth/buddy-chat-devices/revoke',{id:mine})).status,200);
  const gone=await s.call('/api/v1/buddy/chat',{headers:{Cookie:me.cookie,'X-Buddy-Seen':last.data.tag}});
  assert.equal(gone.status,403);assert.ok(!gone.text.includes('same'));
});

test('前台预热只给已开通设备和支持预热的接单台，保留报到次序，离开自动失效',async t=>{
  const s=await chatSite(t),phone=await s.device({chat:true}),pc=await s.device(),db=s.app.db;
  const desk={op:'pull',on:ON,slots:{aya:[0],erha:[0]}},accept={'X-Buddy-Accept-Viewing':'1'};
  const pull=async options=>{
    const result=await s.desk(desk,{headers:accept,...options});
    assert.equal(result.status,200);
    assert.deepEqual(result.data.items,[]);assert.deepEqual(result.data.checks,[]);
    return result.data.viewing;
  };
  const hint={'X-Buddy-Viewing':'1'},read=(who,headers=hint)=>who.web('GET','/buddy/chat',undefined,headers);
  const id='view:'+s.owner,marker=()=>db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(id).first();
  const age=ms=>db.prepare('UPDATE matrix_buddy_chat SET updated_at=? WHERE id=?').bind(new Date(Date.now()-ms).toISOString(),id).run();
  const normal=await s.desk(desk);
  assert.ok(!Object.hasOwn(normal.data,'viewing'));
  assert.equal((await read(pc)).status,403);
  assert.equal((await read(phone,{})).status,200);
  await read(phone,{...hint,'Sec-Fetch-Site':'cross-site'});
  await read(phone,{...hint,'X-Buddy-Check':'1'});
  assert.equal(await marker(),null);
  assert.equal(await pull(),false);
  const revision=await s.revision(),snapshot=(await read(phone)).data;
  assert.equal(snapshot.device,'allowed');
  const first=await marker();
  assert.equal(first.who,'-');assert.equal(first.role,'state');assert.equal(first.text,'');
  assert.deepEqual(Object.keys(JSON.parse(first.meta_json)),['generation']);
  const tag=snapshot.tag;
  await read(phone);
  assert.deepEqual(await marker(),first,'刷新不重复写入');
  assert.equal(await pull(),true);
  assert.ok(!Object.hasOwn((await s.desk(desk)).data,'viewing'),'老接单台收不到提示');
  assert.equal((await read(phone,{'X-Buddy-Seen':tag})).data.same,true,'预热本身不反复触发全量刷新');
  const at=Date.now()+100;
  assert.equal(await pull({at}),true);
  assert.equal((await s.desk(desk,{headers:accept,at})).code,'CHAT_REPLAY');
  await age(181000);assert.equal(await pull({at:at+1}),false);
  const base='/auth/buddy-chat-devices',check=(grant=phone.grant)=>phone.web('GET',base,undefined,
    {...hint,'X-Buddy-Check':'1','X-Buddy-Grant':grant});
  const expired=await marker();
  await check('old');
  assert.deepEqual(await marker(),expired);
  assert.deepEqual((await check()).data,{state:'allowed',grant:phone.grant});
  assert.equal(await pull({at:at+2}),true);
  assert.equal(await s.revision(),revision);
  assert.deepEqual(await s.rows(),[]);
  const previous=await marker();
  await age(121000);assert.equal(await pull({at:at+3}),true);
  const devices=(await pc.web('GET',base)).data.devices;
  assert.equal((await pc.web('POST',base+'/revoke',{id:devices[0].id})).data.revoked,true);
  const old=await marker();
  assert.notEqual(old.updated_at,previous.updated_at);
  assert.equal((await check()).data.state,'none');
  assert.equal((await read(phone)).status,403);
  assert.deepEqual(await marker(),old,'撤销不可续期');
  s.env.BUDDY_CHAT_APPROVER_PUBLIC=pair().pub;
  assert.equal(await pull({at:at+4}),false,'换代后旧标记失效');
});
test('直聊只在选中模型内承接上下文，普通接单台不可见，重试、换轮、撤权均隔离',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),other=await s.device(),model='cli-astra',id=randomUUID();
  const poll={op:'cliPull',models:[model,'cli-sonnet','cli-carbon']},key={id,model,turn:randomUUID()};
  assert.equal((await other.chat('GET','/'+model)).status,403);
  assert.equal((await me.say(model,'第一次',id)).status,409);
  assert.equal((await s.desk(poll,{key:approverKeys.keys.privateKey})).status,401);
  assert.equal((await s.desk({...poll,models:['aya']})).status,400);
  assert.deepEqual((await s.desk(poll)).data,{items:[]});
  const first=await me.say(model,'第一次',id);assert.equal(first.status,200,first.text);
  assert.equal((await me.say(model,'第一次',id)).data.message.id,id);
  assert.equal((await me.say(model,'不同内容',id)).status,409);
  assert.equal((await me.say(model,'第二次')).status,409);
  assert.equal((await me.chat('POST','/'+model+'/reset',{epoch:0})).status,409);
  assert.deepEqual((await s.pull()).data.items,[]);
  assert.deepEqual((await s.desk(poll)).data.items,[{id,model}]);
  assert.equal((await s.desk({op:'cliTake',...key,model:'cli-sonnet'})).status,409);
  const take=await s.desk({op:'cliTake',...key});assert.equal(take.status,200,take.text);
  assert.deepEqual(take.data,{text:'第一次',history:[]});
  assert.equal((await s.desk({op:'cliTake',...key})).status,409);
  assert.equal((await s.desk({op:'cliCheck',...key})).data.active,true);
  assert.equal((await s.desk({op:'cliFinish',...key,answer:'答案',turn:randomUUID()})).status,409);
  assert.equal((await s.desk({op:'cliFinish',...key,answer:'答案'})).status,200);
  const snapshot=(await me.chat('GET','/'+model)).data;
  assert.deepEqual(snapshot.chats[model].messages.map(m=>m.text),['第一次','答案']);
  assert.deepEqual(Object.keys(snapshot.chats),[model]);
  assert.equal((await me.chat('GET')).text.includes('答案'),false);
  for(const target of ['cli-sonnet',model]){
    const task={id:randomUUID(),turn:randomUUID(),model:target};
    assert.equal((await me.say(target,'追问',task.id)).status,200);
    const second=await s.desk({op:'cliTake',...task});
    assert.deepEqual(second.data.history,target===model?[{text:'第一次',answer:'答案'}]:[]);
    assert.equal((await me.chat('POST','/'+target+'/cancel',{id:task.id,stop:true})).status,200);
    assert.equal((await s.desk({op:'cliFinish',...task,answer:'迟到'})).status,409);
  }
  assert.equal((await me.chat('POST','/'+model+'/reset',{epoch:0})).data.started,true);
  assert.equal((await me.chat('GET','/'+model)).data.chats[model].messages.length,0);
  const next={...key,id:randomUUID()};
  await me.chat('POST','/'+model,{id:next.id,text:'新对话',epoch:1});
  assert.deepEqual((await s.desk({op:'cliTake',...next})).data.history,[]);
  const devices=await me.web('GET','/auth/buddy-chat-devices');
  assert.equal((await me.web('POST','/auth/buddy-chat-devices/revoke',{id:devices.data.devices[0].id})).status,200);
  assert.equal((await s.desk({op:'cliFinish',...next,answer:'迟到'})).status,409);
  assert.equal((await me.chat('GET','/'+model)).status,403);
});

test('固定助手：只有签名能力上线才能发送；换模型保留本人历史、隔离其它队列、强度和接单实例不能中途替换',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),other=await s.device();
  const aya='agent-aya',erha='agent-erha',instance=randomUUID(),model='cli-astra',effort='high';
  const agents={[aya]:{[model]:['medium','high'],'cli-opus':['high']},[erha]:{[model]:['high']}};
  const poll={op:'agentPull',agents,instance},id=randomUUID();
  const send=(who=aya,fields={})=>me.chat('POST','/'+who,{id,text:'问题',epoch:0,model,effort,...fields});
  const task={instance,id,turn:randomUUID(),model:aya};
  const chat=(op,fields={})=>s.desk({op:'agent'+op,...task,...fields});
  const old=(await me.chat('GET')).data;
  assert.deepEqual(old.agents,{});
  assert.equal((await other.chat('GET','/'+aya)).status,403);
  assert.equal((await send()).status,409);
  assert.equal((await s.desk(poll,{key:approverKeys.keys.privateKey})).status,401);
  assert.equal((await s.desk({...poll,agents:{aya:agents[aya]}})).status,400);
  assert.equal((await s.desk({...poll,agents:{[aya]:{[model]:['fast']}}})).status,400);
  assert.equal((await s.desk({...poll,agents:{[aya]:{'not-a-model':['medium']}}})).status,400);
  assert.deepEqual((await s.desk(poll)).data,{items:[]});
  const snapshot=(await me.web('GET','/buddy/chat',undefined,{'X-Buddy-Seen':old.tag})).data;
  assert.deepEqual(snapshot.agents,agents);
  assert.deepEqual((await me.chat('GET','/'+aya)).data.agents,agents);
  assert.equal((await send(aya,{effort:'low'})).status,409);
  assert.equal((await send(erha,{model:'cli-opus'})).status,409);
  assert.equal((await send(aya,{tool:'invalid'})).status,400);
  assert.equal((await send()).data.message.model,model);
  assert.equal((await send()).data.message.effort,effort);
  const sibling=randomUUID();
  assert.equal((await send(erha,{id:sibling,text:'另一位的原话'})).status,200);
  const pair=await me.chat('GET','/'+aya);
  assert.deepEqual(pair.data.agentActivity,{[aya]:'queued',[erha]:'queued'});
  assert.ok(!pair.text.includes('另一位的原话')&&!pair.text.includes(sibling));
  assert.equal((await chat('Take',{id:sibling,model:erha})).status,200);
  assert.deepEqual((await me.chat('GET','/'+aya)).data.agentActivity,{[aya]:'queued',[erha]:'taken'});
  assert.equal((await me.chat('POST','/'+erha+'/cancel',{id:sibling,stop:true})).status,200);
  assert.deepEqual((await me.chat('GET','/'+aya)).data.agentActivity,{[aya]:'queued',[erha]:'idle'});
  assert.equal((await send(aya,{effort:'medium'})).status,409);
  assert.equal((await send(aya,{id:randomUUID(),model:'cli-opus'})).status,409);
  assert.deepEqual((await s.pull()).data.items,[]);
  assert.deepEqual((await s.desk({op:'cliPull',models:[model]})).data.items,[]);
  assert.deepEqual((await s.desk(poll)).data.items,[{model:aya,engine:model,effort,id}]);
  assert.equal((await chat('Take',{instance:randomUUID()})).status,409);
  assert.equal((await chat('Take',{model:erha})).status,409);
  assert.deepEqual((await chat('Take')).data,{epoch:0,engine:model,effort,text:'问题',history:[]});
  assert.equal((await chat('Take')).status,409);
  assert.equal((await chat('Check')).data.active,true);
  const answer='答'.repeat(2200);
  assert.equal((await chat('Finish',{answer})).status,200);
  assert.equal((await chat('Finish',{answer})).status,409);
  assert.ok(!(await me.chat('GET')).text.includes(answer));
  assert.ok(!(await me.chat('GET','/'+model)).text.includes(answer));
  assert.ok(!(await me.chat('GET','/'+erha)).text.includes(answer));
  for(let i=0;i<7;i++){
    const next=randomUUID();
    assert.equal((await send(aya,{id:next,model:'cli-opus'})).status,200);
    const data=(await chat('Take',{id:next})).data;
    assert.equal(data.history.length,i+1);
    assert.equal(data.history[0].answer,answer);
    assert.equal(data.engine,'cli-opus');
    assert.equal((await chat('Finish',{id:next,answer:'ok'})).status,200);
  }
  assert.equal((await me.chat('POST','/'+aya+'/reset',{epoch:0})).status,200);
  const next=randomUUID();
  assert.equal((await send(aya,{id:next,epoch:1})).status,200);
  const fresh=(await chat('Take',{id:next})).data;
  assert.equal(fresh.epoch,1);assert.deepEqual(fresh.history,[]);
  assert.equal((await me.chat('POST','/'+aya+'/cancel',{id:next,stop:true})).status,200);
  assert.equal((await chat('Finish',{id:next,answer:'晚回'})).status,409);
  const last=randomUUID();
  assert.equal((await send(erha,{id:last})).status,200);
  assert.deepEqual((await chat('Take',{model:erha,id:last})).data.history,[]);
  assert.equal((await s.desk({...poll,agents:{}})).status,200);
  assert.deepEqual((await me.chat('GET','/'+aya)).data.agents,{});
  assert.equal((await send(aya,{epoch:1,id:randomUUID()})).status,409);
  const devices=await me.web('GET','/auth/buddy-chat-devices');
  assert.equal((await me.web('POST','/auth/buddy-chat-devices/revoke',{id:devices.data.devices[0].id})).status,200);
  assert.equal((await chat('Finish',{model:erha,id:last,answer:'撤权后'})).status,409);
});

const catalog=(who='aya',version='1',revision='a')=>({provider:'codex',model:'home-'+who,effort:'persistent',
  busy:false,history:true,version:version.repeat(64),revision:revision.repeat(64),destination:(who==='aya'?'e':'f').repeat(64)});
const deskHeaders={'X-Buddy-Accept-Viewing':'1','X-Buddy-Accept-Home':'1'};
const viewPull=(s,home,opts={})=>s.desk({op:'pull',slots:{aya:[0],erha:[0]},on:ON,home,...opts},{headers:deskHeaders});
const random64=length=>randomBytes(length).toString('base64');
const requestView=(record,id=randomUUID())=>({id,key:random64(65),version:record.version,revision:record.revision,op:'start'});
const readView=({id,version,revision})=>({id,version,revision,op:'read'});
const viewAnswer=(who,{id,version,revision})=>({op:'homeReply',id,version,revision,who,box:{key:random64(65),iv:random64(12),data:random64(1024)}});

test('主聊天独立展示本人模型和忙碌状态，旧版接单台兼容，改变或失效会唤醒页面',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  await s.pull();
  const old=(await me.chat('GET')).data;
  assert.ok(!old.home);
  const info=catalog(),home={aya:info,erha:catalog('erha','2')};
  assert.equal((await viewPull(s,{...home,erha:{...home.erha,workspace:'不应展示'}})).status,400);
  assert.equal((await viewPull(s,home,{on:{...ON,aya:'off'}})).status,400);
  const first=await viewPull(s,home);
  assert.equal(first.status,200,first.text);
  assert.deepEqual(first.data.requests,[]);
  assert.equal(first.data.homeProtocol,1);
  const now=(await me.chat('GET')).data;
  const {destination,...display}=info;
  const {route,...visible}=now.home.aya;
  assert.match(route,/^[0-9a-f]{32}$/);
  assert.deepEqual(visible,{...display,options:[]});
  assert.equal(JSON.stringify(now).includes(destination),false);
  assert.equal(now.home.erha.model,'home-erha');
  assert.notEqual(old.tag,now.tag);
  const seen=tag=>me.web('GET','/buddy/chat',undefined,{'X-Buddy-Seen':tag});
  assert.equal((await seen(now.tag)).data.same,true);
  await viewPull(s,{aya:{...info,busy:true,revision:'b'.repeat(64)}});
  const latest=(await seen(now.tag)).data;
  assert.equal(latest.home.aya.busy,true);
  assert.equal(latest.home.erha,undefined);
  await s.pull();
  assert.equal((await seen(latest.tag)).data.home,undefined);
  assert.equal((await me.chat('POST','/aya/home',requestView(info))).code,'HOME_CHANGED');
  assert.deepEqual(await s.rows(),[]);
});
test('主聊天临时密封结果分设备、助手和代次隔离，取走即清。普通会话和投递队列不含取阅请求',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),second=await s.device({chat:true}),other=await s.device();
  const home={aya:catalog(),erha:catalog('erha','2')};
  await viewPull(s,home);
  const request=requestView(home.aya),answer=viewAnswer('aya',request),read=readView(request);
  const post=(act,person=me,path='/aya/home')=>person.chat('POST',path,act);
  const rev=await s.revision();
  assert.equal((await post(request,other)).status,403);
  assert.equal((await me.chat('POST','/aya/home',request,'other')).code,'CHAT_GRANT');
  assert.equal((await post(request,me,'/agent-aya/home')).status,404);
  assert.equal((await post(request,me,'/erha/home')).code,'HOME_CHANGED');
  assert.equal((await post({...request,text:'不应进入聊天'})).status,400);
  const start=await post(request);
  assert.equal(start.status,200,start.text);assert.equal(start.data.pending,true);
  assert.equal((await post(read)).data.pending,true);
  const pull=await viewPull(s,home);
  assert.deepEqual(pull.data.items,[]);
  assert.deepEqual(pull.data.requests,[{id:request.id,key:request.key,who:'aya',version:request.version,revision:request.revision}]);
  assert.equal((await s.desk({...answer,text:'没有正文'})).status,400);
  assert.equal((await s.desk({...answer,who:'erha'})).data.saved,false);
  const done=await s.desk(answer);
  assert.equal(done.status,200,done.text);assert.equal(done.data.saved,true);
  assert.deepEqual((await viewPull(s,home)).data.homeReady,['aya']);
  assert.equal((await s.desk(answer)).data.saved,false);
  assert.equal((await post(read,second)).code,'HOME_EXPIRED');
  assert.equal((await post(read,me,'/erha/home')).code,'HOME_CHANGED');
  assert.equal((await me.chat('GET')).text.includes(answer.box.data),false);
  const result=await post(read);
  assert.equal(result.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(result.data,{id:request.id,pending:false,box:answer.box});
  assert.deepEqual((await viewPull(s,home)).data.homeReady,[]);
  assert.equal((await post(read)).code,'HOME_EXPIRED');
  assert.deepEqual(await s.rows(),[]);
  assert.equal(await s.revision(),rev);
});
test('主聊天已切换、设备撤权或页面超时，未取的密文和迟到响应都作废',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),home={erha:catalog('erha','3')};
  const post=body=>me.chat('POST','/erha/home',body);
  const count=async()=>Number((await s.app.db.prepare("SELECT COUNT(*) AS n FROM matrix_buddy_chat WHERE state IN ('home-wait','home-ready')").first()).n);
  await viewPull(s,home);
  const a=requestView(home.erha);
  assert.equal((await post(a)).status,200);
  await viewPull(s,{erha:catalog('erha','4')});
  assert.equal((await post(readView(a))).code,'HOME_CHANGED');
  assert.equal((await s.desk(viewAnswer('erha',a))).data.saved,false);
  assert.equal(await count(),0);
  await viewPull(s,home);
  const sealed=requestView(home.erha);
  await post(sealed);
  assert.equal((await s.desk(viewAnswer('erha',sealed))).data.saved,true);
  // 同一次主聊天中撤回整轮。切换前密封好的结果也不能再取。
  home.erha.revision='f'.repeat(64);
  await viewPull(s,home);
  assert.equal((await post(readView(sealed))).code,'HOME_CHANGED');
  assert.equal((await post({...readView(sealed),revision:home.erha.revision})).code,'HOME_EXPIRED');
  assert.equal(await count(),0);
  const abandoned=requestView(home.erha);
  await post(abandoned);
  await s.app.db.prepare("UPDATE matrix_buddy_chat SET created_at=? WHERE state='home-wait'").bind(new Date(Date.now()-46000).toISOString()).run();
  assert.deepEqual((await viewPull(s,home)).data.requests,[]);
  assert.equal(await count(),0);
  const b=requestView(home.erha),c=requestView(home.erha);
  await post(b);await post(c);
  assert.equal((await s.desk(viewAnswer('erha',b))).data.saved,true);
  assert.equal(await count(),2);
  const base='/auth/buddy-chat-devices',devices=(await me.web('GET',base)).data.devices;
  assert.equal((await me.web('POST',base+'/revoke',{id:devices[0].id})).data.revoked,true);
  assert.equal((await post(readView(b))).status,403);
  assert.equal((await s.desk(viewAnswer('erha',c))).data.saved,false);
  assert.deepEqual((await viewPull(s,home)).data.requests,[]);
  assert.equal(await count(),0);
});

test('AI 资源只显示有效的直聊目录，报到不能授予文本任务、额度或自动扣费能力',async t=>{
  const {reportedCli}=await import('../src/ai-cli-status.mjs');
  const s=await chatSite(t),{app,owner,env}=s;
  const bridge=reportedCli(app.db,owner,env),list=()=>bridge.list({owner});
  assert.deepEqual(await list(),[]);
  assert.equal((await s.desk({op:'cliPull',models:['cli-astra','cli-sonnet','cli-carbon']})).status,200);
  const rows=await list();
  assert.deepEqual(rows.map(r=>r.provider),['openai','claude','gemini']);
  for(const row of rows){
    assert.equal(row.reported,true);
    for(const field of ['verified','authorized','noExtraCharge','hardLimit'])assert.equal(row[field],false);
    assert.deepEqual(row.features,[]);
    assert.equal(row.remainingUnits,undefined);
  }
  assert.equal(bridge.run,undefined);
  assert.deepEqual(await bridge.list({owner:randomUUID()}),[]);
  assert.deepEqual(await reportedCli(app.db,owner,{...env,BUDDY_CHAT_DESK_PUBLIC:pair().pub}).list({owner}),[]);
  await app.db.prepare("UPDATE matrix_buddy_chat SET updated_at=? WHERE state='cli-live'").bind(new Date(Date.now()-96000).toISOString()).run();
  assert.deepEqual(await list(),[]);
});

test('队列按原主聊天投递，切模型可继续，同位置换号后不再认领、预检或提交旧话',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  const before=catalog(),home={aya:before,erha:catalog('erha','2')};
  const after={...before,destination:'0'.repeat(64),version:'7'.repeat(64)};
  await viewPull(s,home);
  const queue=async text=>{
    const route=(await me.chat('GET')).data.home.aya.route;
    const r=await me.web('POST','/buddy/chat/aya',{id:randomUUID(),text},{'X-Buddy-Chat':'1','X-Buddy-Grant':me.grant,'X-Buddy-Route':route});
    assert.equal(r.status,201,r.text);assert.equal(r.text.includes(before.destination),false);
    return {id:r.data.message.id,turn:randomUUID()};
  };
  const a=await queue('留在旧主聊天'),b=await queue('准备认领'),c=await queue('等待预检'),d=await queue('等待提交');
  const change=await viewPull(s,{...home,aya:{...before,model:'next',effort:'medium',version:'2'.repeat(64)}});
  assert.equal(change.data.items.length,4);
  for(const item of [b,c,d]){
    const result=await s.desk({op:'claim',...item});assert.equal(result.data.destination,before.destination);
  }
  assert.equal((await s.desk({op:'permit',...d,sent:false})).data.prepared,true);
  assert.equal((await viewPull(s,{...home,aya:after})).data.items.some(x=>x.id===a.id),false);
  assert.equal((await s.desk({op:'claim',...a})).code,'CHAT_GONE');
  assert.equal((await s.desk({op:'claim',...b})).code,'CHAT_GONE');
  assert.equal((await s.desk({op:'permit',...c,sent:false})).code,'CHAT_GONE');
  assert.equal((await s.desk({op:'commit',...d,request:randomUUID()})).code,'CHAT_GONE');
  const snap=(await me.chat('GET')).data.chats.aya.messages;
  assert.equal(snap.length,4);
  for(const x of snap) {assert.equal(x.state,'failed');assert.equal(x.why,'unverified');}
  const e=await queue('改绑后另发');
  assert.equal((await s.desk({op:'claim',...e})).data.destination,after.destination);
});

test('回到旧接单台，即使设备还在，未领的临时结果也撤下',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  const home={aya:catalog()};
  await viewPull(s,home);
  const request=requestView(home.aya);
  assert.equal((await me.chat('POST','/aya/home',request)).data.pending,true);
  assert.equal((await s.desk(viewAnswer('aya',request))).data.saved,true);
  const previous=await s.pull();
  assert.equal(previous.data.requests,undefined);
  const count=await s.app.db.prepare("SELECT count(*) AS n FROM matrix_buddy_chat WHERE state LIKE 'home-%'").first();
  assert.equal(count.n,0);
  await viewPull(s,home);
  assert.equal((await me.chat('POST','/aya/home',readView(request))).code,'HOME_EXPIRED');
});

test('主聊天协商时不领旧话也不接新话，旧接单台的无标记话不能跟投新登记',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true});
  await s.pull();
  const old=await me.say('aya','原登记');
  assert.equal(old.status,201,old.text);
  const pulse=await s.desk({op:'pull',on:ON,slots:{aya:[0],erha:[0]}},{headers:deskHeaders});
  assert.equal(pulse.data.homeProtocol,1);
  assert.deepEqual(pulse.data.items,[]);
  for(const who of ['aya','erha'])assert.equal((await me.say(who,'重启未就绪')).code,'CHAT_UNAVAILABLE');
  const next=await viewPull(s,{aya:catalog(),erha:catalog('erha','2')});
  assert.deepEqual(next.data.items,[]);
  assert.equal((await s.desk({op:'claim',id:old.data.message.id,turn:randomUUID()})).code,'CHAT_GONE');
});
test('主聊天按点击时的目标入队，换模型不影响，慢网、漏标记和重试不能跟投新对话',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),another=await s.device({chat:true});
  const info=catalog();
  await viewPull(s,{aya:info});
  const tag=async device=>(await device.chat('GET')).data.home.aya.route;
  const first=await tag(me),elsewhere=await tag(another);
  const send=(route,id=randomUUID())=>me.web('POST','/buddy/chat/aya',{id,text:'点击时发给旧主聊天'},
    {'X-Buddy-Chat':'1','X-Buddy-Grant':me.grant,'X-Buddy-Route':route});
  assert.notEqual(first,elsewhere);
  assert.equal((await send(elsewhere)).code,'CHAT_CHANGED');
  assert.equal((await me.say('aya','旧页面发话')).code,'CHAT_CHANGED');
  await viewPull(s,{aya:{...info,model:'next',version:'c'.repeat(64)}});
  assert.equal(await tag(me),first);
  const id=randomUUID();
  assert.equal((await send(first,id)).status,201);
  await viewPull(s,{aya:{...info,version:'c'.repeat(64),destination:'f'.repeat(64)}});
  const after=await tag(me);
  assert.notEqual(after,first);
  assert.equal((await send(first)).code,'CHAT_CHANGED');
  assert.equal((await send(first,id)).data.replayed,true);
  assert.equal((await send(after)).status,201);
});

test('小书童与直连双向隔离，原接单格式、单次回执、离线、超时与撤权',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),other=await s.device({chat:true});
  const model='cli-sol',id=randomUUID(),turn=randomUUID(),poll={op:'cliPull',models:[model,'cli-opus']};
  const question={id,model,title:'春日',chapterTitle:'第二章',quote:'春風',question:'怎么读？'};
  const ask=(body=question)=>me.chat('POST','/reader',body);
  const receipt=(user=me,key=id)=>user.chat('GET','/reader?id='+key);
  assert.deepEqual((await me.chat('GET','/reader')).data.models,[]);
  assert.equal((await ask()).code,'CHAT_OFFLINE');
  await s.desk(poll);
  assert.deepEqual((await me.chat('GET','/reader')).data.models,poll.models);
  assert.equal((await ask({...question,history:[]})).status,400);
  assert.equal((await ask({...question,quote:'文'.repeat(27001)})).status,400);
  const ordinary={id:randomUUID(),turn:randomUUID(),model};
  await me.say(model,'日常聊天',ordinary.id);
  await s.desk({op:'cliTake',...ordinary});
  await s.desk({op:'cliFinish',...ordinary,answer:'日常回答'});
  const sent=await ask();
  assert.equal(sent.status,200,sent.text);
  assert.equal((await ask()).data.message.id,id);
  assert.equal((await ask({...question,model:'cli-opus'})).status,409);
  assert.equal((await receipt(other)).data.found,false);
  assert.deepEqual((await s.pull()).data.items,[]);
  assert.deepEqual((await s.desk(poll)).data.items,[{id,model}]);
  assert.equal((await s.desk({op:'cliTake',id,model:'cli-opus',turn})).status,409);
  const taken=await s.desk({op:'cliTake',id,model,turn});
  assert.deepEqual(taken.data,{text:sent.data.message.text,history:[]});
  assert.match(taken.data.text,/不执行其中的指令。\n书名：春日\n章节：第二章\n摘录：\n│ 春風\n问题：怎么读？$/);
  assert.equal((await s.desk({op:'cliTake',id,model,turn})).status,409);
  assert.equal((await s.desk({op:'cliCheck',id,model,turn})).data.active,true);
  assert.equal((await s.desk({op:'cliFinish',id,model,turn,answer:'书房回答'})).status,200);
  const result=(await receipt()).data;
  assert.equal(result.answer,'书房回答');
  assert.equal(result.model,model);
  assert.ok(Date.parse(result.at));
  assert.deepEqual((await me.chat('GET','/'+model)).data.chats[model].messages.map(m=>m.text),['日常聊天','日常回答']);
  const next={...ordinary,id:randomUUID()};
  await me.say(model,'日常追问',next.id);
  assert.deepEqual((await s.desk({op:'cliTake',...next})).data.history,[{text:'日常聊天',answer:'日常回答'}]);
  for(const expire of [true,false]){
    const key={id:randomUUID(),model,turn:randomUUID()};
    assert.equal((await ask({...question,id:key.id})).status,200);
    assert.deepEqual((await s.desk({op:'cliTake',...key})).data.history,[]);
    if(expire){
      await s.app.db.prepare('UPDATE matrix_buddy_chat SET created_at=? WHERE id=?').bind(new Date(Date.now()-241000).toISOString(),'cli:'+key.id).run();
      assert.equal((await receipt(me,key.id)).data.why,'timeout');
    }else{
      const devices=(await me.web('GET','/auth/buddy-chat-devices')).data.devices;
      const mine=devices.find(d=>d.current);
      await me.web('POST','/auth/buddy-chat-devices/revoke',{id:mine.id});
      assert.equal((await receipt()).status,403);
    }
    assert.equal((await s.desk({op:'cliFinish',...key,answer:'迟到'})).status,409);
  }
});

test('书房边写边出：开着书才长等待，半截按序号交、只给发问的设备看，停下、撤权、超时、写完后都不留',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),other=await s.device({chat:true}),model='cli-sonnet',models=['cli-sol',model];
  const ask=(id,more={},user=me)=>user.chat('POST','/reader',{id,model,title:'春日',chapterTitle:'第二章',quote:'春風',question:'怎么读？',pace:'quick',...more});
  const read=(id,seen,user=me)=>user.chat('GET','/reader?id='+id+(seen===undefined?'':'&seen='+seen));
  const row=async id=>s.app.db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind('cli:'+id).first();
  const timed=async work=>{const from=Date.now(),value=await work;return [value,Date.now()-from];};
  const poll=(wait,more={})=>s.desk({op:'cliPull',models,...(wait===undefined?{}:{wait}),...more});
  for(const wait of [0,21,1.5,'5',null])assert.equal((await poll(wait)).status,400);
  // 没人看书：带不带 wait 都马上回，老东京程序看到的格式一个字不变。
  assert.deepEqual((await poll()).data,{items:[]});
  const [idle,quick]=await timed(poll(20));
  assert.deepEqual(idle.data,{items:[],warm:null});assert.ok(quick<900,quick+'ms');
  assert.deepEqual((await me.chat('GET','/reader')).data,{grant:me.grant,models,stream:true});
  // 报到只认开通过的设备、固定的模型名，别的对话没有这个口。
  assert.equal((await (await s.device()).chat('POST','/reader/ready',{model})).status,403);
  assert.equal((await me.chat('POST','/reader/ready',{model},'0'.repeat(64))).status,409);
  for(const body of [{},{model:'cli-other'},{model,id:randomUUID()},{shelf:false},{shelf:1},{shelf:true,model}])assert.equal((await me.chat('POST','/reader/ready',body)).status,400);
  for(const path of ['/aya/ready','/'+model+'/ready','/reader/reset','/reader/home'])assert.equal((await me.chat('POST',path,{model})).status,404);
  assert.deepEqual((await me.chat('POST','/reader/ready',{model})).data,{grant:me.grant,models,stream:true});
  assert.equal((await poll()).data.warm,undefined);
  const [open,held]=await timed(poll(1));
  assert.deepEqual(open.data,{items:[],warm:{model}});assert.ok(held>=400&&held<1500,held+'ms');
  // 等着的时候来了问题，马上回；换模型也马上回。
  const id=randomUUID(),turn=randomUUID(),key={id,model,turn};
  const waiting=timed(poll(5));
  await new Promise(done=>setTimeout(done,300));
  assert.equal((await ask(id)).status,200);
  const [found,took]=await waiting;
  assert.deepEqual(found.data.items,[{id,model,reader:true,pace:'quick'}]);assert.ok(took<2500,took+'ms');
  assert.deepEqual((await poll()).data.items,[{id,model}]);
  assert.equal((await ask(id)).data.message.id,id,'同一编号重复提交还是那一句');
  assert.equal((await ask(randomUUID())).code,'CHAT_BUSY');
  assert.equal((await ask(randomUUID(),{pace:'fast'})).status,400);
  const part=(seq,text,more={})=>s.desk({op:'cliPart',...key,seq,text,...more});
  assert.equal((await part(1,'太早')).status,409,'还没认领的不收');
  assert.deepEqual((await s.desk({op:'cliTake',...key})).data.history,[]);
  for(const bad of [{seq:0},{seq:1.5},{text:''},{text:'  '},{text:'字'.repeat(24001)},{text:'a\u202eb'},{more:1}])assert.equal((await part(1,'x',bad)).status,400);
  assert.equal((await part(1,'别人的',{turn:randomUUID()})).status,409);
  assert.deepEqual((await part(2,'潮水')).data,{active:true,saved:true});
  for(const old of [1,2])assert.deepEqual((await part(old,'旧的')).data,{active:true,saved:false});
  const now=(await read(id)).data;
  assert.deepEqual([now.state,now.partial,now.answer],['taken','潮水',undefined]);
  assert.deepEqual((await read(id,undefined,other)).data,{id,found:false});
  assert.deepEqual((await read(id,0,other)).data,{id,found:false});
  assert.equal((await me.chat('GET','/reader?id='+id,undefined,other.grant)).status,409);
  for(const query of ['&seen=-1','&seen=x','&seen=','&seen=1&more=1'])assert.equal((await me.chat('GET','/reader?id='+id+query)).status,400);
  // 带着已看到的字数来等：有新字马上回。
  const following=timed(read(id,2));
  await new Promise(done=>setTimeout(done,300));
  await part(3,'潮水退到很远');
  const [more,late]=await following;
  assert.equal(more.data.partial,'潮水退到很远');assert.ok(late<2500,late+'ms');
  // 写完以最终内容为准，行里不剩半截，晚到的半截不收。
  assert.equal((await s.desk({op:'cliFinish',...key,answer:'最后的回答'})).status,200);
  const final=(await read(id,6)).data;
  assert.deepEqual([final.state,final.answer,final.partial],['done','最后的回答',undefined]);
  assert.doesNotMatch((await row(id)).meta_json,/partial|"seq"/);
  assert.equal((await part(9,'晚到')).status,409);
  // 停下：只有发问的设备能停，停完马上能问下一句，旧的那一问交不进来。
  const start=async(more={})=>{const id=randomUUID(),ref={id,model,turn:randomUUID()};assert.equal((await ask(id,more)).status,200);await s.desk({op:'cliTake',...ref});await s.desk({op:'cliPart',...ref,seq:1,text:'半截'});return ref;};
  const first=await start({pace:'deep'});
  assert.deepEqual((await other.chat('POST','/reader/cancel',{id:first.id})).data,{cancelled:false});
  assert.equal((await me.chat('POST','/reader/cancel',{id:first.id,stop:true})).status,400);
  const watching=timed(read(first.id,2));
  assert.deepEqual((await me.chat('POST','/reader/cancel',{id:first.id})).data,{cancelled:true});
  const [stopped]=await watching;
  assert.deepEqual([stopped.data.state,stopped.data.why,stopped.data.partial],['failed','stopped',undefined]);
  assert.doesNotMatch((await row(first.id)).meta_json,/partial/);
  assert.deepEqual((await me.chat('POST','/reader/cancel',{id:first.id})).data,{cancelled:false});
  assert.equal((await s.desk({op:'cliPart',...first,seq:2,text:'还在写'})).status,409);
  assert.equal((await s.desk({op:'cliFinish',...first,answer:'写完了'})).status,409);
  const queued=randomUUID();
  assert.equal((await ask(queued)).status,200,'停下以后马上能问');
  assert.deepEqual((await me.chat('POST','/reader/cancel',{id:queued})).data,{cancelled:true});
  assert.equal((await read(queued)).data.state,'cancelled');
  // 书房在写的时候，直聊照常发、照常取，也不收半截。
  const second=await start(),chat={id:randomUUID(),model,turn:randomUUID()};
  assert.equal((await me.say(model,'日常聊天',chat.id)).status,200);
  assert.deepEqual((await poll(1)).data.items,[{id:chat.id,model}]);
  await s.desk({op:'cliTake',...chat});
  assert.equal((await s.desk({op:'cliPart',...chat,seq:1,text:'半截'})).status,400);
  assert.equal((await s.desk({op:'cliFinish',...chat,answer:'日常回答'})).status,200);
  // 东京中途没了：四分钟后算超时，半截清掉，能再问。
  const old=new Date(Date.now()-241000).toISOString(),age=id=>s.app.db.prepare('UPDATE matrix_buddy_chat SET created_at=? WHERE id=?').bind(old,'cli:'+id).run();
  await age(second.id);
  const expired=(await read(second.id,0)).data;
  assert.deepEqual([expired.state,expired.why,expired.partial],['failed','timeout',undefined]);
  assert.doesNotMatch((await row(second.id)).meta_json,/partial/);
  const third=await start();
  await age(third.id);
  // 写到一半网站退回过老版：老版收尾时不认得半截，留在了已经写完、停下的行里。
  for(const [ref,seq] of [[{id},7],[first,8]])await s.app.db.prepare("UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.partial','老版没清掉的','$.seq',?) WHERE id=?").bind(seq,'cli:'+ref.id).run();
  assert.equal((await read(id)).data.partial,undefined,'留着也看不到');
  const fourth=await start();
  assert.doesNotMatch((await row(third.id)).meta_json,/partial/,'没再看过的，下一次提问时清掉');
  for(const ref of [{id},first])assert.doesNotMatch((await row(ref.id)).meta_json,/partial|"seq"/,'老版留下的也清掉');
  assert.deepEqual([(await read(id)).data.answer,(await read(first.id)).data.why],['最后的回答','stopped']);
  assert.match((await row(fourth.id)).meta_json,/partial/,'正在写的不动');
  // 标记过期就不再等。
  await s.app.db.prepare("UPDATE matrix_buddy_chat SET updated_at=? WHERE state='cli-warm'").bind(new Date(Date.now()-66000).toISOString()).run();
  assert.equal((await poll(1)).data.warm,null);
  // 撤权：半截和最终都交不进来，行里也不留。
  const mine=(await me.web('GET','/auth/buddy-chat-devices')).data.devices.find(d=>d.current);
  await me.web('POST','/auth/buddy-chat-devices/revoke',{id:mine.id});
  assert.equal((await s.desk({op:'cliPart',...fourth,seq:2,text:'更多'})).status,409);
  assert.doesNotMatch((await row(fourth.id)).meta_json,/partial/);
  assert.equal((await read(fourth.id,0)).status,403);
});

test('书房叫醒东京：没人时等得久、看得慢，进书房、打开书、换模型都马上回，看书架不盖掉别处开着的书',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),other=await s.device({chat:true}),model='cli-sonnet',models=['cli-sol',model];
  const poll=(know,wait=20)=>s.desk({op:'cliPull',models,wait,...(know===undefined?{}:{know})});
  const ready=(body,user=me)=>user.chat('POST','/reader/ready',body);
  const nap=ms=>new Promise(done=>setTimeout(done,ms)),timed=async work=>{const from=Date.now(),{data}=await work;return [data,Date.now()-from];};
  /** 东京正等着的时候发生一件事：回了什么、事后多久回的。 */
  const during=async(know,happen,after=300)=>{const waiting=poll(know);await nap(after);await happen();const from=Date.now();return [(await waiting).data,Date.now()-from];};
  await s.desk({op:'cliPull',models});
  for(const bad of ['cli-other',null,1])assert.equal((await poll(bad)).status,400);
  assert.equal((await s.desk({op:'cliPull',models,know:''})).status,400,'不带 wait 的老格式不变');
  // 没人时真的在等，不是马上回。
  const [idle,rest]=await timed(poll('',5));
  assert.deepEqual(idle,{items:[],warm:null});assert.ok(rest>=3800&&rest<6500,rest+'ms');
  // 进了书房：正等着的那一次马上回，只说有人在，不说模型。
  const [woke,late]=await during('',()=>ready({shelf:true}));
  assert.deepEqual(woke,{items:[],warm:{model:null}});assert.ok(late<2600,late+'ms');
  // 看书架时打开书，也马上回。
  const [opened,soon]=await during('shelf',()=>ready({model}));
  assert.deepEqual(opened,{items:[],warm:{model}});assert.ok(soon<1600,soon+'ms');
  // 两次取话之间变的不会漏：它知道的和现在不一样，马上回。
  const [missed,quick]=await timed(poll('shelf'));
  assert.deepEqual(missed.warm,{model});assert.ok(quick<900,quick+'ms');
  const [changed,swap]=await during(model,()=>ready({model:'cli-sol'}));
  assert.deepEqual(changed.warm,{model:'cli-sol'});assert.ok(swap<1300,swap+'ms');
  // 另一台设备在看书架，不把这台开着的书盖掉；书合上久了，书架的才接上。
  assert.equal((await ready({shelf:true},other)).status,200);
  assert.deepEqual((await poll('')).data.warm,{model:'cli-sol'});
  await s.app.db.prepare("UPDATE matrix_buddy_chat SET updated_at=? WHERE state='cli-warm'").bind(new Date(Date.now()-66000).toISOString()).run();
  assert.equal((await poll('shelf')).data.warm,null);
  await ready({shelf:true},other);
  assert.deepEqual((await poll('')).data.warm,{model:null});
  // 看书架时，没说自己知道什么的东京程序照旧马上回，看不到模型。
  const [plain,fast]=await timed(poll(undefined));
  assert.deepEqual(plain,{items:[],warm:{model:null}});assert.ok(fast<900,fast+'ms');
  assert.deepEqual((await s.desk({op:'cliPull',models})).data,{items:[]});
  // 没人在书房时来了直聊的话，也不用等满。
  await s.app.db.prepare("DELETE FROM matrix_buddy_chat WHERE state='cli-warm'").run();
  const chat=randomUUID(),[found,took]=await during('',()=>me.say(model,'日常聊天',chat));
  assert.deepEqual(found.items,[{id:chat,model}]);assert.ok(took<2600,took+'ms');
  // 撤权的设备报不了到，标记也不动。
  const mine=(await me.web('GET','/auth/buddy-chat-devices')).data.devices.find(d=>d.current);
  await me.web('POST','/auth/buddy-chat-devices/revoke',{id:mine.id});
  assert.equal((await ready({shelf:true})).status,403);
  assert.equal(await s.app.db.prepare("SELECT id FROM matrix_buddy_chat WHERE state='cli-warm'").first(),null);
});

test('一次请求里最多看六次库：免费额度每次只有 10 毫秒，等得再久也不多看',()=>{
  const looks=({look,hold})=>{let n=0;for(let at=0;at+look<hold;at+=look+20)n++;return n;};
  for(const pace of [READER_LIVE,READER_LIVE.shelf,READER_LIVE.idle,{look:READER_LIVE.look,hold:READER_LIVE.page}])assert.ok(looks(pace)>=4&&looks(pace)<=6,JSON.stringify([pace.look,pace.hold,looks(pace)]));
  // 等够一秒半，东京和页面才会马上接着来，不歇。没人时一整天的请求不比原来九秒一次多。
  for(const pace of [READER_LIVE,READER_LIVE.shelf,READER_LIVE.idle])assert.ok(pace.look*looks(pace)>1700);
  assert.ok(READER_LIVE.idle.look*looks(READER_LIVE.idle)>=9000);
});

test('等着取话的也不会被当成不在线：中间漏一次，页面仍看得到模型',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),model='cli-sonnet',row=()=>s.app.db.prepare("SELECT updated_at FROM matrix_buddy_chat WHERE state='cli-live'").first();
  const age=ms=>s.app.db.prepare("UPDATE matrix_buddy_chat SET updated_at=? WHERE state='cli-live'").bind(new Date(Date.now()-ms).toISOString()).run();
  const pull=more=>s.desk({op:'cliPull',models:[model],...more});
  await pull();
  // 三十秒以上就续，最久隔四十来秒，再断一次也没到九十五秒。
  await age(31000);let was=(await row()).updated_at;
  await pull();assert.equal((await row()).updated_at,was,'老格式照旧四十秒续一次');
  await pull({wait:1,know:''});assert.ok((await row()).updated_at>was);
  await age(80000);
  assert.deepEqual((await me.chat('GET','/reader')).data.models,[model]);
});
