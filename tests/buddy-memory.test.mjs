import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {beijingDay} from '../src/lib/time.mjs';
import {chatSite,approverKeys} from './buddy-chat-site.mjs';

const model='agent-shutong',engine='cli-astra',effort='low';
const settings={style:'默认用白话',notes:true,diary:false,archive:true,learn:false,relate:true,quiet:false};
test('只给本人授权设备。今天一条小书童留言，可接着说，双端重开不重复，换模型重新取最新偏好，关闭和撤权有效',async t=>{
  const s=await chatSite(t),day=beijingDay(Date.now()),gate=()=>s.desk({op:'letterGate',day});
  const set=(key,value,stamp=randomUUID())=>s.app.db.prepare("INSERT OR REPLACE INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)")
    .bind('reading-prefs:'+s.owner,key,stamp,JSON.stringify(value),new Date().toISOString()).run();
  assert.equal((await gate()).status,403);
  const a=await s.device({chat:true}),b=await s.device({chat:true}),untrusted=await s.device();
  const instance=randomUUID(),engines=[engine,'cli-sol'],agents={[model]:Object.fromEntries(engines.map(k=>[k,[effort]]))};
  const signal=()=>s.desk({op:'cliPull',models:engines,wait:1,know:'',agents,instance});
  const page=async(device,who=model)=>device.web('GET','/buddy/chat/'+who);
  const setup=await signal();assert.equal(setup.status,200,setup.text);
  const post=async(stamp,more={})=>s.desk({op:'letterPost',day,topic:'坚持',tone:1,stamp,...more});
  const before=await gate();assert.ok(before.data.enabled);
  assert.equal((await s.desk({op:'letterGate',day},{key:approverKeys.keys.privateKey})).status,401);
  assert.equal((await post(before.data.stamp,{text:'@@转 阿雅'})).status,400);
  assert.equal((await post(before.data.stamp,{day:'2000-01-01'})).status,400);
  await set('tutor',{...settings,letters:false});
  assert.equal((await post(before.data.stamp)).data?.disabled,true);
  await set('tutor',settings);
  assert.equal((await post(before.data.stamp)).data?.disabled,true);
  const signalDesk=desk=>a.web('PUT','/buddy/signal',{desk,aya:{on:true,busy:false},erha:{on:true,busy:false}});
  const pending=(await gate()).data.stamp;
  assert.equal((await signalDesk('paused')).status,200);
  assert.equal((await gate()).data.enabled,false);
  assert.equal((await post(pending)).data.disabled,true);
  assert.equal((await signalDesk('ok')).status,200);
  const {stamp}=(await gate()).data;
  // 两台都停在阿雅，先确认轮询稳定，再单独从后台投递。
  const poll=(me,tag)=>me.web('GET','/buddy/chat/agent-aya',undefined,{'X-Buddy-Seen':tag});
  await page(a,'agent-aya');
  const previous=new Map();
  for(const me of [a,b]){
    const {tag}=(await page(me,'agent-aya')).data;
    assert.equal((await poll(me,tag)).data.same,true);
    previous.set(me,tag);
  }
  for(const row of await Promise.all([post(stamp),post(stamp),post(stamp)]))assert.equal(row.data?.sent,true,row.text);
  const notices=new Set();
  for(const me of [a,b]){
    const refreshed=(await poll(me,previous.get(me))).data;
    assert.ok(refreshed.news[model]);
    notices.add(refreshed.news[model]);
    assert.equal((await poll(me,refreshed.tag)).data.same,true);
  }
  assert.equal(notices.size,1);
  assert.equal((await gate()).data.sent,true);
  assert.equal((await page(untrusted)).status,403);
  for(const me of [a,b]){
    const opened=await page(me);assert.equal(opened.status,200,opened.text);
    const list=opened.data.chats[model].messages;
    assert.equal(list.length,1);assert.equal(list[0].role,'buddy');assert.match(list[0].text,/坚持/);
    assert.ok(notices.has(list[0].at));
    assert.equal((await page(me,'agent-aya')).data.news[model],list[0].at);
  }
  const key='memory:'+randomUUID();
  await set(key,{text:'合成喜好：用图例解释',at:Date.now(),kind:'阅读偏好',book:''});
  for(const [i,me] of [a,b].entries()){
    const id=randomUUID(),turn=randomUUID();
    const sent=await me.chat('POST','/'+model,{id,text:'接着聊聊吧',epoch:0,model:engines[i],effort});
    assert.equal(sent.status,200,sent.text);
    const take=await s.desk({op:'agentTake',id,turn,instance,model});
    assert.equal(take.status,200,take.text);
    assert.match(take.data.history[0].answer,/坚持/);
    assert.equal(take.data.memory.items.length,1-i);
    assert.equal((await s.desk({op:'agentFinish',id,turn,instance,model,answer:'合成回信'})).status,200);
    await set(key,null);
  }
  await set('tutor',{...settings,quiet:true});
  assert.equal((await gate()).data.enabled,false);
  assert.equal((await a.chat('POST','/'+model+'/reset',{epoch:0})).status,200);
  await set('tutor',settings);assert.equal((await gate()).data.sent,true);
  assert.equal((await page(a)).data.chats[model].messages.filter(m=>m.letter).length,0);
});

test('书房订阅按取件时的版本核对，关闭、忘记及旧设备重放不会带出旧记忆',async t=>{
  const s=await chatSite(t),me=await s.device({chat:true}),instance=randomUUID();
  const save=(key,value,stamp=randomUUID())=>s.app.db.prepare("INSERT OR REPLACE INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)")
    .bind('reading-prefs:'+s.owner,key,stamp,JSON.stringify(value),new Date().toISOString()).run();
  const rev=randomUUID(),key='memory:'+randomUUID(),entry=randomUUID();
  await save('tutor',settings,rev);await save(key,{kind:'阅读偏好',book:'',text:'合成短句',at:Date.now()},entry);
  const versions=JSON.stringify([['tutor',rev],[key,entry]]);
  const engines=['cli-astra','cli-sol','cli-sonnet'];
  const ready=await s.desk({op:'cliPull',models:engines,wait:1,know:'',agents:{},instance});
  assert.equal(ready.status,200,ready.text);
  const ask=(id,model,memory)=>me.chat('POST','/reader',{id,model,memory,title:'合成书',chapterTitle:'开头',quote:'春水',question:'结合我最近的经历'});
  assert.equal((await ask(randomUUID(),'cli-sonnet',versions)).status,400);
  for(const model of engines.slice(0,2)){
    const ref={id:randomUUID(),turn:randomUUID(),model};
    const queued=await ask(ref.id,model,versions);assert.equal(queued.status,200,queued.text);
    const got=await s.desk({op:'cliTake',...ref});assert.equal(got.status,200,got.text);
    assert.deepEqual(got.data.memory,{topic:true,quiet:false,notes:true,diary:false,archive:true,relate:true});
    assert.equal((await s.desk({op:'cliFinish',...ref,answer:'合成回信'})).status,200);
  }
  const id=randomUUID();assert.equal((await ask(id,engine,versions)).status,200);
  await save(key,null);
  const take=()=>s.desk({op:'cliTake',id,model:engine,turn:randomUUID()});
  assert.equal((await take()).status,403);
  await save('tutor',{...settings,quiet:true});assert.equal((await take()).status,403);
  s.env.READING_ENABLED='0';
  assert.equal((await s.desk({op:'letterGate',day:beijingDay(Date.now())})).status,403);
});
