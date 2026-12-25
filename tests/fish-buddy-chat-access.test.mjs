// 只跑前端。每例一份页面状态，所有返回值和先后顺序都由内存夹具控制。
import test from 'node:test';
import assert from 'node:assert/strict';
import {state,runtime} from '../web/core/state.mjs';
import {apiNetwork} from '../web/core/api.mjs';

const tick=()=>new Promise(done=>setImmediate(done));
const ok=data=>Response.json({data});
const denied=(status=403)=>Response.json({error:{code:'CHAT_DEVICE'}},{status});
const row=(id,text,state='queued')=>({id,text,state,role:'me',kind:'say',at:new Date().toISOString()});
let instance=0;
async function page(t) {
  const chat=await import('../web/pages/fish-buddy-chat.mjs?memory='+ ++instance);
  const events={},stored=new Map(),calls=[],timers=[],tracks=[];
  const field={classList:{contains:()=>true},value:'',style:{},matches:()=>false,setAttribute(){},focus(){}};
  const mic={classList:{toggle(){}}},send={},form={dataset:{},querySelector:q=>nodes[q]};
  const part=()=>({querySelector:()=>null,setAttribute(){}});
  const log=part(),devices=part();
  const nodes={'#buddy-chat-problem':{textContent:''},'#buddy-chat-log':log,'#buddy-chat-devices':devices,'#buddy-chat-form':form,
    '.buddy-chat-text':field,'.buddy-chat-mic':mic,'.buddy-chat-send':send};
  const root={dataset:{},contains:()=>true,querySelector:q=>nodes[q]};
  const install=(key,value)=>{
    const prev=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(prev)Object.defineProperty(globalThis,key,prev);else delete globalThis[key];});
  };
  const original=setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    const timer=original(fn,ms,...args);timers.push(timer);return timer;
  });
  t.after(()=>{chat.buddyChatVoiceCancel();timers.forEach(clearTimeout);});
  install('document',{hidden:false,createElement:()=>({setAttribute(){},remove(){}}),getElementById:()=>null,
    querySelector:q=>q==='#buddy-chat'?root:q==='#toasts'?{append(){},children:[]}:null,addEventListener:(k,f)=>{events[k]=f;}});
  install('localStorage',{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)});
  install('confirm',()=>true);
  install('navigator',{mediaDevices:{getUserMedia:async()=>{
    const track={stop(){this.stopped=true;}};tracks.push(track);return {getTracks:()=>[track]};
  }}});
  install('MediaRecorder',class {
    static isTypeSupported(){return true;}
    start(){this.state='recording';}
    stop(){this.state='inactive';}
  });
  const {me,page}=state,session=runtime.sessionEpoch;
  t.after(()=>{Object.assign(state,{me,page});runtime.sessionEpoch=session;});
  Object.assign(state,{page:'buddy',me:{login:true,id:'demo',publicBusiness:true,recordingScope:'A'}});
  const data={grant:'one',epoch:1,text:'原会话',other:true};
  const snapshot=()=>ok({device:'allowed',grant:data.grant,can:{aya:'',erha:''},desk:{on:{aya:'all',erha:'all'}},
    chats:{aya:{epoch:data.epoch,more:true,messages:[row('q',data.text),row('t','在办','taken')]},erha:{epoch:0,messages:[]}}});
  const list=()=>ok({state:'allowed',grant:data.grant,devices:[{id:'self',label:'本机',current:true},
    ...(data.other?[{id:'other',label:'其他设备'}]:[])]});
  const next=new Map();
  const once=(path,result)=>{assert.ok(!next.has(path),path);next.set(path,result);};
  const hold=path=>{const gate=Promise.withResolvers();once(path,gate.promise);return gate;};
  install('fetch',async(url,opts)=>{
    const path=url.includes('?who=')?'history':url.split('/').at(-1);
    calls.push({path,opts});
    if(next.has(path)){const result=next.get(path);next.delete(path);return result;}
    if(path==='buddy-chat-devices')return list();
    if(path==='chat')return snapshot();
    if(path==='history')return ok({messages:[row('h','旧历史')]});
    throw new Error('没有设置内存返回 '+path);
  });
  await chat.loadBuddyChat();await tick();
  assert.match(devices.innerHTML,/本机/);
  const type=text=>{field.value=text;events.input({target:field});};
  type('本人草稿');
  const open=()=>events.toggle({target:{classList:{contains:()=>true},open:true}});
  const locked=(draft='本人草稿')=>{
    assert.doesNotMatch(log.innerHTML,/原会话|旧历史|在办|未显示|迟到记录/);
    assert.equal(devices.innerHTML,'');
    assert.equal(form.hidden,true);assert.equal(field.readOnly,true);
    assert.equal(mic.disabled,true);assert.equal(send.disabled,true);
    assert.equal(field.value,draft);
  };
  return {chat,form,field,problem:nodes["#buddy-chat-problem"],data,snapshot,list,log,devices,calls,once,hold,open,locked,type,tracks};
}

test('未开通先返回，后发的读取仍在途或断网，都不能保留旧记录和开麦',async t=>{
  const p=await page(t),device=p.hold('buddy-chat-devices');p.open();
  const newer=p.hold('chat'),reading=p.chat.loadBuddyChat();await tick();
  const signal=p.calls.at(-1).opts.signal;
  await p.chat.buddyChatMic();device.resolve(ok({state:'none',devices:[]}));await tick();
  p.locked();assert.ok(signal.aborted&&p.tracks[0].stopped);
  newer.reject(new TypeError('offline'));await reading;p.locked();
  p.data.grant='two';p.data.text='重新核实';await p.chat.loadBuddyChat();await tick();
  assert.match(p.log.innerHTML,/重新核实/);assert.equal(p.field.value,'本人草稿');assert.ok(!p.form.hidden);
});

test('快照拒绝先到，另一份快照虽然已发起也不能补画；设备列表不能单独开通',async t=>{
  const p=await page(t),a=p.hold('chat'),first=p.chat.loadBuddyChat();
  const b=p.hold('chat'),second=p.chat.loadBuddyChat();
  a.resolve(denied());await tick();p.locked();
  b.resolve(p.snapshot());await Promise.all([first,second]);p.locked();
});

for(const change of ['登录','账号','批准','对话'])test(change+'已切换，旧设备结果和旧操作拒绝不清新内容',async t=>{
  const p=await page(t),device=p.hold('buddy-chat-devices'),pending=p.hold('cancel');
  p.open();const action=p.chat.buddyChatCancel('q');await tick();
  if(change==='登录')runtime.sessionEpoch++;
  if(change==='账号')state.me={...state.me,recordingScope:'B'};
  if(change==='批准')p.data.grant='two';
  if(change==='对话')p.data.epoch++;
  p.data.text='新会话';await p.chat.loadBuddyChat();await tick();
  assert.equal(p.field.value,change==='账号'?'':'本人草稿');p.type('新稿');
  const count=p.calls.length;
  device.resolve(ok({state:'none',devices:[]}));pending.resolve(denied(401));await action;await tick();
  assert.equal(p.calls.length,count);assert.match(p.log.innerHTML,/新会话/);assert.equal(p.field.value,'新稿');
  assert.ok(!p.form.hidden);assert.match(p.devices.innerHTML,/本机/);
});

const actions={
  history:p=>p.chat.buddyChatOlder(),reset:p=>p.chat.buddyChatNew(),cancel:p=>p.chat.buddyChatCancel('q'),
  stop:p=>p.chat.buddyChatStop('t'),send:p=>p.chat.submitBuddyChat({form:p.form}),revoke:p=>p.chat.buddyChatRevoke('other')
};
for(const [name,run] of Object.entries(actions))test(name+' 拒绝后清空当前与历史，已发起的成功回包不能补画，复核断网仍关闭',async t=>{
  const p=await page(t);await p.chat.buddyChatOlder();assert.match(p.log.innerHTML,/旧历史/);
  const old=p.hold('chat'),reading=p.chat.loadBuddyChat();await tick();
  const oldSignal=p.calls.at(-1).opts.signal;
  const fresh=p.hold('chat'),path=['send','stop'].includes(name)?'aya':name;
  p.once(path,denied());await run(p);await tick();
  p.locked();assert.ok(oldSignal.aborted);
  assert.deepEqual(p.calls.slice(-2).map(c=>c.path),[path,'chat']);
  assert.equal(p.calls.at(-1).opts.cache,'no-store');
  const count=p.calls.length;
  await p.chat.buddyChatMic();await p.chat.submitBuddyChat({form:p.form});await p.chat.buddyChatOlder();
  await p.chat.buddyChatNew();await p.chat.buddyChatCancel('q');p.chat.buddyChatStop('t');await p.chat.buddyChatRevoke('self');
  assert.equal(p.calls.length,count);assert.equal(p.tracks.length,0);
  p.data.text='未显示';old.resolve(p.snapshot());await reading;p.locked();
  fresh.reject(new TypeError('offline'));await tick();p.locked();
});

test('本机移除成功先锁再等复核，移除其他设备仍可聊天和录音',async t=>{
  const p=await page(t);await p.chat.buddyChatOlder();await p.chat.buddyChatMic();
  p.data.other=false;p.once('revoke',ok({revoked:true}));await p.chat.buddyChatRevoke('other');
  assert.ok(!p.form.hidden&&!p.tracks[0].stopped);assert.match(p.log.innerHTML,/旧历史/);assert.doesNotMatch(p.devices.innerHTML,/其他设备/);
  const fresh=p.hold('chat');p.once('revoke',ok({revoked:true}));
  const revoking=p.chat.buddyChatRevoke('self');await tick();p.locked();assert.ok(p.tracks[0].stopped);
  fresh.reject(new TypeError('offline'));await revoking;await tick();p.locked();
});

for(const status of [401,403])for(const mode of ['断流','挂起'])test(status+' 正文'+mode+'，读写都只等响应头',async t=>{
  const p=await page(t);
  const make=()=>new Response(new ReadableStream({start(c){if(mode==='断流')c.error(new TypeError('offline'));}}),{status});
  p.once('chat',make());const read=p.chat.loadBuddyChat();await tick();p.locked();await read;
  await p.chat.loadBuddyChat();await tick();
  const next=p.hold('chat');p.once('cancel',make());const cancel=p.chat.buddyChatCancel('q');
  await tick();p.locked();next.resolve(denied());await cancel;await tick();p.locked();
});

test('网络失败保留原画面，非聊天接口仍读取原错误正文，重试复核遭拒不重发',async t=>{
  const p=await page(t),offline=p.hold('chat'),read=p.chat.loadBuddyChat();
  offline.reject(new TypeError('offline'));await read;assert.match(p.log.innerHTML,/原会话/);assert.ok(!p.form.hidden);
  p.once('other',Response.json({error:{code:'OTHER',message:'原提示'}},{status:403}));
  await assert.rejects(apiNetwork('/other',{silent:true}),{status:403,code:'OTHER',message:'原提示'});
  await p.chat.loadBuddyChat();
  const failed=p.hold('aya'),send=p.chat.submitBuddyChat({form:p.form});
  const id=JSON.parse(p.calls.at(-1).opts.body).id;failed.reject(new TypeError('offline'));await send;
  p.type('另写的稿');p.once('chat',denied());await p.chat.buddyChatRetry(id);await tick();
  p.locked('另写的稿');assert.equal(p.calls.filter(c=>c.path==='aya').length,1);
});

test('发送的编号已从待发移除，随后明确拒绝仍须收起，保留下一份草稿',async t=>{
  const p=await page(t),late=p.hold('aya'),sending=p.chat.submitBuddyChat({form:p.form});
  const id=JSON.parse(p.calls.at(-1).opts.body).id;
  p.type('新的草稿');
  p.once('chat',ok({grant:p.data.grant,device:'allowed',chats:{aya:{epoch:1,messages:[row(id,'原会话')]}}}));
  await p.chat.loadBuddyChat();
  const fresh=p.hold('chat');late.resolve(denied());await sending;p.locked('新的草稿');
  fresh.reject(new TypeError('offline'));await tick();p.locked('新的草稿');
});

test('旧撤销成功晚于新批准，旧历史也不能写入新会话',async t=>{
  const p=await page(t),history=p.hold('history'),remove=p.hold('revoke');
  const older=p.chat.buddyChatOlder(),revoking=p.chat.buddyChatRevoke('self');
  p.data.grant='two';p.data.text='新消息';await p.chat.loadBuddyChat();await tick();p.type('保留新稿');
  const count=p.calls.length;
  remove.resolve(ok({revoked:true}));history.resolve(ok({messages:[row('h','迟到记录')]}));
  await Promise.all([older,revoking]);await tick();
  assert.equal(p.calls.length,count);assert.equal(p.field.value,'保留新稿');
  assert.match(p.log.innerHTML,/新消息/);assert.doesNotMatch(p.log.innerHTML,/迟到记录/);assert.ok(!p.form.hidden);
});

test('设备列表明确拒绝后，同批旧历史作废，重新核实后按助手取回两稿',async t=>{
  const p=await page(t);
  p.chat.buddyChatChoose('erha');p.type('另一份稿');p.chat.buddyChatChoose('aya');
  const previous=p.hold('history'),older=p.chat.buddyChatOlder();
  p.once('buddy-chat-devices',denied(401));p.open();await tick();p.locked();
  p.data.text='新消息';p.data.grant='two';await p.chat.loadBuddyChat();await tick();
  previous.resolve(ok({messages:[row('h','迟到记录')]}));await older;
  assert.equal(p.field.value,'本人草稿');assert.doesNotMatch(p.log.innerHTML,/迟到记录/);
  p.chat.buddyChatChoose('erha');assert.equal(p.field.value,'另一份稿');
});

test('正常重试先核对再用原编号，重复点击不会新增提交',async t=>{
  const p=await page(t),late=p.hold('aya'),sending=p.chat.submitBuddyChat({form:p.form});
  const body=JSON.parse(p.calls.at(-1).opts.body);
  late.reject(new TypeError('offline'));await sending;
  p.once('aya',ok({message:row(body.id,body.text)}));
  await Promise.all([p.chat.buddyChatRetry(body.id),p.chat.buddyChatRetry(body.id)]);await tick();
  const sends=p.calls.filter(c=>c.path==='aya').map(c=>JSON.parse(c.opts.body));
  assert.deepEqual(sends,[body,body]);assert.equal(p.field.value,'');assert.equal(p.form.hidden,false);
});

test('撤权中止在途写入，迟到结果不再重读、重发或替换新账号的草稿',async t=>{
  const p=await page(t),late=p.hold('aya'),sending=p.chat.submitBuddyChat({form:p.form});
  const {signal,body}=p.calls.at(-1).opts;
  p.type('新写的一句');p.once('buddy-chat-devices',ok({state:'none'}));p.open();
  await tick();p.locked('新写的一句');assert.ok(signal.aborted);
  state.me={...state.me,recordingScope:'B'};p.data.grant='another';p.data.text='另一账号';
  await p.chat.loadBuddyChat();await tick();assert.equal(p.field.value,'');p.type('另一账号的稿');
  const count=p.calls.length;
  late.resolve(ok({message:row(JSON.parse(body).id,'迟到记录')}));await sending;await tick();
  assert.equal(p.calls.length,count);assert.equal(p.field.value,'另一账号的稿');
  assert.doesNotMatch(p.log.innerHTML,/本人草稿|迟到记录|新写的一句/);assert.ok(!p.form.hidden);
});

test('等待复核时旧设备列表不能补画，新批准就绪后原设备拒绝也不能覆盖',async t=>{
  const p=await page(t),list=p.hold('buddy-chat-devices');p.open();await tick();
  const oldSignal=p.calls.at(-1).opts.signal;
  p.once('history',denied());const fresh=p.hold('chat');await p.chat.buddyChatOlder();await tick();
  assert.ok(oldSignal.aborted);p.locked();
  list.resolve(p.list());await tick();p.locked();
  p.data.grant='next';p.data.text='新记录';fresh.resolve(p.snapshot());await tick();
  assert.match(p.log.innerHTML,/新记录/);assert.equal(p.field.value,'本人草稿');assert.ok(!p.form.hidden);
});

for(const status of [401,403])test('发送收到 '+status+' 后重新核准，提示只说上次发送，双稿可换、编辑清提示',async t=>{
  const p=await page(t),reply=p.hold('aya'),fresh=p.hold('chat');
  const problem=()=>p.form.querySelector('#buddy-chat-problem').textContent;
  const sending=p.chat.submitBuddyChat({form:p.form});
  const id=JSON.parse(p.calls.at(-1).opts.body).id;
  if(status===403)p.type('另起一稿');
  reply.resolve(denied(status));await sending;await tick();
  p.locked(status===403?'另起一稿':'本人草稿');
  p.data.grant='new';fresh.resolve(p.snapshot());await tick();
  p.chat.buddyChatChoose('erha');assert.equal(problem(),'');
  p.chat.buddyChatChoose('aya');await p.chat.loadBuddyChat();
  assert.ok(!p.form.hidden&&!p.form.querySelector('.buddy-chat-send').disabled);
  assert.equal(problem(),'上一条发送时未获授权，原稿已保留。');
  if(status===403){
    assert.equal(p.field.value,'另起一稿');p.chat.buddyChatDrop(id);
    assert.match(p.log.innerHTML,/另起一稿/);
  }
  assert.equal(p.field.value,'本人草稿');
  p.type('亲自编辑');assert.equal(problem(),'');
  assert.equal(p.calls.filter(c=>c.path==='aya').length,1);
});

test('正常回执和回执不明都不提示未获授权，回执不明只提示核对',async t=>{
  const p=await page(t);
  for(const lost of [false,true]){
    const reply=p.hold('aya'),sending=p.chat.submitBuddyChat({form:p.form});
    const {id,text}=JSON.parse(p.calls.at(-1).opts.body);
    if(lost)reply.reject(new TypeError('offline'));
    else reply.resolve(ok({message:row(id,text)}));
    await sending;await tick();
    assert.equal(p.form.querySelector('#buddy-chat-problem').textContent,'');
    assert.doesNotMatch(p.log.innerHTML,/未获授权|没送出|没有送出/);
    if(lost)assert.match(p.log.innerHTML,/不确定这句存没存上.*核对这句/);
    else p.type('下一句');
  }
  assert.equal(p.calls.filter(c=>c.path==='aya').length,2);
});

test('设备数说明是上次读取的结果，展开时再查另一端的变动',async t=>{
  const p=await page(t);
  assert.match(p.devices.innerHTML,/上次查到 2 台/);
  p.data.other=false;p.open();await tick();
  assert.match(p.devices.innerHTML,/上次查到 1 台/);
  assert.doesNotMatch(p.devices.innerHTML,/其他设备/);
});

test('在办时重开被拒只说明那次未切换，原任务办完后仍可重试，其他拒绝保留原提示',async t=>{
  const p=await page(t);
  const refuse=(code,message)=>p.once('reset',Response.json({error:{code,message}},{status:409}));
  refuse('CHAT_BUSY','还有话在办。等它回了再开新对话。');
  await p.chat.buddyChatNew();
  assert.match(p.problem.textContent,/上次.*在办.*未切换/);
  p.once('chat',ok({device:'allowed',grant:'one',chats:{aya:{epoch:1,messages:[row('t','已收尾','done')]},erha:{epoch:0,messages:[]}}}));
  await p.chat.loadBuddyChat();await tick();
  assert.match(p.log.innerHTML,/已收尾/);
  assert.doesNotMatch(p.problem.textContent,/^还有话在办/);
  assert.equal(p.field.value,'本人草稿');
  p.type('接着聊');assert.equal(p.problem.textContent,'');
  refuse('CHAT_NO_SPARE','没有备用对话');await p.chat.buddyChatNew();
  assert.equal(p.problem.textContent,'没有备用对话');
});

test('另一端重开后只清对应对话的未切换提示，另一位的错误与两份草稿不动',async t=>{
  const p=await page(t);
  const refuse=async(code,message)=>{
    p.once('reset',Response.json({error:{code,message}},{status:409}));
    await p.chat.buddyChatNew();
  };
  await refuse('CHAT_BUSY','还有话在办');
  assert.match(p.problem.textContent,/未切换/);
  p.chat.buddyChatChoose('erha');p.type('另一份草稿');
  await refuse('CHAT_NO_SPARE','没有可用的备用对话');
  p.data.epoch++;
  await p.chat.loadBuddyChat();
  assert.equal(p.problem.textContent,'没有可用的备用对话');
  assert.equal(p.field.value,'另一份草稿');
  p.chat.buddyChatChoose('aya');
  assert.equal(p.problem.textContent,'');assert.equal(p.field.value,'本人草稿');
  assert.doesNotMatch(p.chat.renderBuddyChat(),/未切换/);
  await refuse('CHAT_NO_SPARE','没有可用的备用对话');
  p.data.epoch++;await p.chat.loadBuddyChat();
  assert.equal(p.problem.textContent,'没有可用的备用对话');
});

test('发送受限说明上次发送时的具体原因，办完后保留第五句且不自动重试',async t=>{
  const p=await page(t),why='前面还有 4 句没办完，等回了再发';
  const snapshot=state=>ok({device:'allowed',grant:'one',can:{aya:''},desk:{on:{aya:'all'}},
    chats:{aya:{epoch:1,messages:Array.from({length:4},(_,i)=>row(String(i),'在办'+i,state))},erha:{epoch:0,messages:[]}}});
  p.once('chat',snapshot('taken'));await p.chat.loadBuddyChat();
  p.type('第五句');p.once('aya',Response.json({error:{code:'CHAT_BUSY',message:why}},{status:409}));
  p.once('chat',snapshot('taken'));await p.chat.submitBuddyChat({form:p.form});await tick();
  assert.ok(p.problem.textContent.includes(why));assert.equal(p.field.value,'第五句');
  p.once('chat',snapshot('done'));await p.chat.loadBuddyChat();
  assert.match(p.problem.textContent,/上次发送时.*前面还有 4 句没办完/);
  assert.match(p.chat.renderBuddyChat(),/上次发送时.*前面还有 4 句没办完/);
  assert.equal(p.field.value,'第五句');assert.equal(p.calls.filter(c=>c.path==='aya').length,1);
  p.type('第五句修改稿');assert.equal(p.problem.textContent,'');
});
