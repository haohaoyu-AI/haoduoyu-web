// 只跑前端。每例一份页面状态，所有返回值和先后顺序都由内存夹具控制。
import test from 'node:test';
import {registerHooks} from 'node:module';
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
  const events={},stored=new Map(),calls=[],timers=[],tracks=[],notices=[];
  const field={classList:{contains:()=>true},value:'',style:{},matches:()=>false,setAttribute(){},focus(){}};
  const mic={classList:{toggle(){}}},send={},form={dataset:{},querySelector:q=>nodes[q]};
  const part=()=>({querySelector:()=>null,setAttribute(){}});
  const log=part(),menu=part(),banner=part(),voice=part(),waits=[];
  const nodes={'#buddy-chat-problem':{textContent:''},'#buddy-chat-log':log,'#buddy-chat-menu':menu,'#buddy-chat-options':menu,'#buddy-chat-banner':banner,
    '#buddy-model':part(),'#buddy-chat-more':part(),'#buddy-chat-tabs':part(),'#buddy-chat-form':form,'#buddy-chat-voice':voice,'#buddy-chat-foot':part(),
    '.buddy-chat-text':field,'.buddy-chat-mic':mic,'.buddy-chat-send':send};
  const root={dataset:{},contains:()=>true,querySelector:q=>nodes[q]};
  const install=(key,value)=>{
    const prev=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(prev)Object.defineProperty(globalThis,key,prev);else delete globalThis[key];});
  };
  const original=setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    const timer=original(fn,ms,...args);timers.push(timer);waits.push({fn,ms,timer});return timer;
  });
  t.after(()=>{chat.buddyChatVoiceCancel();timers.forEach(clearTimeout);});
  install('document',{hidden:false,createElement:()=>({setAttribute(){},remove(){}}),getElementById:()=>null,
    querySelector:q=>q==='#buddy-chat'?root:q==='#toasts'?{append:node=>notices.push(node.textContent),children:[]}:null,addEventListener:(k,f)=>{events[k]=f;}});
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
    calls.push({path,opts,url});
    if(next.has(path)){const result=next.get(path);next.delete(path);return result;}
    if(path==='buddy-chat-devices')return list();
    if(path==='chat')return snapshot();
    if(path==='history')return ok({messages:[row('h','旧历史')]});
    throw new Error('没有设置内存返回 '+path);
  });
  await chat.loadBuddyChat();await tick();
  assert.match(menu.innerHTML,/>2 台/);
  const type=text=>{field.value=text;events.input({target:field});};
  type('本人草稿');
  const open=()=>{if(!menu.hidden)chat.buddyChatMenu();chat.buddyChatMenu();};
  const locked=(draft='本人草稿')=>{
    assert.doesNotMatch(log.innerHTML,/原会话|旧历史|在办|未显示|迟到记录/);
    assert.doesNotMatch(menu.innerHTML,/\d 台|开新对话/);
    assert.equal(menu.hidden,true);
    assert.equal(form.hidden,true);assert.equal(field.readOnly,true);
    assert.equal(mic.disabled,true);assert.equal(send.disabled,true);
    assert.equal(field.value,draft);
  };
  // 最后排的那次「过一会儿再看」：看它等多久，或者马上让它到点。
  const next5=()=>waits.filter(w=>w.ms>=3000&&w.ms<=20000).at(-1);
  return {notices,model:nodes['#buddy-model'],tabs:nodes['#buddy-chat-tabs'],stored,send,timer:ms=>waits.filter(w=>w.ms===ms).at(-1),next5,waits,events,voice,banner,foot:nodes['#buddy-chat-foot'],chat,form,field,problem:nodes["#buddy-chat-problem"],data,snapshot,list,log,menu,calls,once,hold,open,locked,type,tracks};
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
  assert.ok(!p.form.hidden);assert.match(p.menu.innerHTML,/>2 台/);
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
  assert.ok(!p.form.hidden&&!p.tracks[0].stopped);assert.match(p.log.innerHTML,/旧历史/);assert.match(p.menu.innerHTML,/>1 台/);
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

test('设备数说明是上次读取的结果，打开右上角菜单时再查另一端的变动',async t=>{
  const p=await page(t);
  assert.match(p.menu.innerHTML,/>2 台/);
  p.data.other=false;p.open();await tick();
  assert.match(p.menu.innerHTML,/>1 台/);
  assert.doesNotMatch(p.menu.innerHTML,/>2 台/);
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

// 2026-12-25 反重力验收 F1：等本人核对 6 位码时，每 5 秒看一次不抹码、不闪错；断一次网接着看。
async function waiting(t) {
  const p=await page(t),none=()=>p.once('chat',denied()),list=state=>p.once('buddy-chat-devices',ok({state,devices:[]}));
  none();list('none');await p.chat.loadBuddyChat();await tick();assert.match(p.log.innerHTML,/还没开通鱼搭子聊天/);
  p.once('apply',ok({code:'204816',expires_at:new Date(Date.now()+600000).toISOString()}));none();list('waiting');
  await p.chat.buddyChatApplyDevice();await tick();assert.match(p.log.innerHTML,/204816/);
  // 开通办法（2026-12-25 主人定）：整句发到 Orca 里阿雅的主聊天，不发别处、不写进网页聊天框。
  assert.match(p.log.innerHTML,/Orca 里阿雅的主聊天，单独发这一句.*允许这台设备聊天 <strong>204816<\/strong>/);
  assert.match(p.log.innerHTML,/只发到 Orca 里阿雅的主聊天，别发到别处，也别写进网页聊天框/);
  assert.doesNotMatch(p.log.innerHTML,/批准端|发给助手/);
  const shown=[];let html=p.log.innerHTML;
  Object.defineProperty(p.log,'innerHTML',{configurable:true,get:()=>html,set:next=>{html=next;shown.push(next);}});
  return {...p,none,list,shown};
}
test('等 6 位码时轮询不改画面；设备接口、聊天接口各断一次都接着看，批准后自己打开',async t=>{
  const p=await waiting(t);
  assert.equal(p.next5().ms,5000);
  const slow=p.hold('buddy-chat-devices');p.none();const polling=p.next5().fn();await tick();
  assert.match(p.log.innerHTML,/204816/);slow.resolve(ok({state:'waiting',devices:[]}));await polling;
  for(const fail of [()=>{p.none();p.once('buddy-chat-devices',Promise.reject(new TypeError('offline')));},
    ()=>p.once('chat',Promise.reject(new TypeError('offline'))),()=>p.once('chat',Response.json({error:{code:'X'}},{status:503})),
    ()=>{p.none();p.list('allowed');}]) { // 最后一种：两次读之间刚好批准，设备列表自己不能打开聊天
    fail();await p.next5().fn();await tick();assert.equal(p.next5().ms,5000);assert.ok(p.form.hidden);
  }
  assert.deepEqual(p.shown,[]);
  p.data.grant='two';p.data.text='批准后';await p.next5().fn();await tick();
  assert.match(p.log.innerHTML,/批准后/);assert.ok(!p.form.hidden);assert.doesNotMatch(p.log.innerHTML,/204816/);
});
test('等 6 位码时登录没了（401）或申请没了，照实收起，不接着显示旧码',async t=>{
  const p=await waiting(t);p.none();p.list('none');await p.next5().fn();await tick();
  assert.match(p.log.innerHTML,/还没开通鱼搭子聊天/);assert.doesNotMatch(p.log.innerHTML,/204816/);
  p.once('chat',denied(401));const before=p.next5();await p.chat.loadBuddyChat();await tick();
  assert.match(p.log.innerHTML,/重新读取/);assert.ok(p.form.hidden);assert.equal(p.next5(),before,'明确拒绝的不自动重试');
});
test('撤权后的复核恰好断网：仍关着，5、10、20 秒地自己再问，问到完整授权才打开',async t=>{
  const p=await page(t);p.once('chat',denied());p.once('buddy-chat-devices',Promise.reject(new TypeError('offline')));
  await p.chat.loadBuddyChat();await tick();p.locked();
  for(const ms of [5000,10000,20000,20000]){
    assert.equal(p.next5().ms,ms);p.once('chat',Promise.reject(new TypeError('offline')));await p.next5().fn();await tick();p.locked();
  }
  p.data.grant='two';p.data.text='恢复';await p.next5().fn();await tick();assert.match(p.log.innerHTML,/恢复/);assert.ok(!p.form.hidden);
});
test('点话筒后把输入区滚到看得见的地方；同一步不重复滚',async t=>{
  const p=await page(t),moves=[];
  p.form.scrollIntoView=o=>moves.push(['form',o.block]);p.voice.scrollIntoView=o=>moves.push(['voice',o.block]);
  await p.chat.buddyChatMic();assert.match(p.voice.innerHTML,/说完了，转成字/);
  assert.deepEqual(moves.slice(-2),[['form','nearest'],['voice','nearest']]);
  const count=moves.length;await p.chat.loadBuddyChat();await tick();assert.equal(moves.length,count);
});

test('前台复核不等卡住的设备请求。另一条路收到撤销，旧答复不能恢复聊天或继续录音',async t=>{
  const p=await page(t),slow=p.hold('buddy-chat-devices');
  await p.chat.buddyChatMic();
  const reading=p.timer(2000).fn();await tick();
  assert.equal(p.calls.at(-1).opts.headers['X-Buddy-Check'],'1');
  const stale=p.list(),next=p.hold('chat'),fallback=p.timer(500).fn();await tick();
  assert.equal(p.calls.at(-1).opts.headers['X-Buddy-Check'],'1');
  const fresh=p.hold('chat');
  next.resolve(denied());await fallback;await tick();
  p.locked();assert.ok(p.tracks[0].stopped);
  slow.resolve(stale);await reading;p.locked();
  await p.chat.submitBuddyChat({form:p.form});assert.ok(!p.calls.some(c=>c.opts.method==='POST'));
  p.once('buddy-chat-devices',ok({state:'none'}));fresh.resolve(denied());await tick();p.locked();
});
test('文字聊天也定时复核。两条路都卡住时下一轮照常查，换批准后旧拒绝不影响新授权',async t=>{
  const p=await page(t),slow=p.hold('buddy-chat-devices'),first=p.timer(2000),pending=first.fn();
  const fallback=p.hold('chat'),other=p.timer(500).fn();await tick();
  assert.ok(p.timer(10000));assert.equal(p.timer(2000),first);
  const fresh=p.hold('chat');
  p.once('buddy-chat-devices',ok({state:'none'}));await p.timer(10000).fn();p.locked();
  p.data.grant='two';p.data.text='新批准';fresh.resolve(p.snapshot());await tick();
  slow.resolve(denied());fallback.resolve(denied());await Promise.all([pending,other]);
  assert.match(p.log.innerHTML,/新批准/);assert.equal(p.form.hidden,false);
  const n=p.calls.length;document.hidden=true;await p.timer(2000).fn();assert.equal(p.calls.length,n);
});

for(const [name,miss] of [
  ['快速 503',()=>new Response(null,{status:503})],
  ['连接断开',()=>Promise.reject(new TypeError('offline'))],
  ['超时',()=>Promise.reject(new DOMException('超时','TimeoutError'))],
])test('设备查询'+name+'，备用核对发现撤权后立即停录清屏，旧授权不能发',async t=>{
  const p=await page(t);t.mock.method(globalThis,'clearTimeout');await p.chat.buddyChatMic();
  p.once('buddy-chat-devices',miss());
  const probe=p.timer(2000);await probe.fn();assert.equal(p.form.hidden,false);
  const fallback=p.timer(500);
  assert.ok(probe.ms+fallback.ms<3000);
  assert.ok(!clearTimeout.mock.calls.some(c=>c.arguments[0]===fallback.timer));
  const call=p.calls.length,gate=p.hold('chat'),read=fallback.fn(),fresh=p.hold('chat');
  gate.resolve(denied());await read;p.locked();assert.ok(p.tracks[0].stopped);
  assert.equal(p.calls[call].path,'chat');assert.equal(p.calls[call].opts.headers['X-Buddy-Check'],'1');
  await p.chat.submitBuddyChat({form:p.form});assert.ok(!p.calls.some(c=>c.opts.method==='POST'));
  p.once('buddy-chat-devices',ok({state:'none'}));fresh.resolve(denied());await tick();p.locked();
});
test('正常复核省去备用。连续快速 503 且两路都不通时保留本机录音，备用恢复后立即执行撤销',async t=>{
  const p=await page(t);t.mock.method(globalThis,'clearTimeout');await p.chat.buddyChatMic();
  const cancelled=timer=>clearTimeout.mock.calls.some(c=>c.arguments[0]===timer);
  await p.timer(2000).fn();assert.ok(cancelled(p.timer(500).timer));
  for(const round of [1,2,3]){
    p.once('buddy-chat-devices',new Response(null,{status:503}));await p.timer(2000).fn();
    const fallback=p.timer(500);assert.ok(!cancelled(fallback.timer));
    const gate=p.hold('chat'),pending=fallback.fn();
    if(round<3){
      gate.resolve(new Response(null,{status:503}));await pending;
      assert.ok(!p.tracks[0].stopped);assert.equal(p.form.hidden,false);
    }else{
      const fresh=p.hold('chat');gate.resolve(denied());await pending;
      assert.ok(p.tracks[0].stopped);p.locked();
      fresh.reject(new TypeError('offline'));await tick();p.locked();
    }
  }
  assert.ok(!p.calls.some(c=>c.opts.method==='POST'));
});

test('返回第一帧没有旧记录。快照挂起时独立复核，迟到的旧批准和上次页面的读取都不能放行',async t=>{
  const p=await page(t),oldData=p.snapshot(),held=p.hold('chat'),old=p.chat.loadBuddyChat();await tick();
  const first=p.chat.renderBuddyChat({enter:true});
  assert.doesNotMatch(first,/原会话|旧历史|在办/);
  assert.match(first,/class="buddy-chat-send" disabled/);assert.match(first,/buddy-chat-mic" disabled/);p.locked();
  const slow=p.hold('chat'),pending=p.chat.loadBuddyChat();await tick();
  held.resolve(p.snapshot());await old;p.locked();
  p.data.grant='two';p.data.text='新批准';await p.timer(2000).fn();p.locked();
  const fresh=p.hold('chat');slow.resolve(oldData);await pending;await tick();p.locked();
  fresh.resolve(p.snapshot());await tick();assert.match(p.log.innerHTML,/新批准/);
  assert.equal(p.field.value,'本人草稿');assert.ok(!p.calls.some(c=>c.opts.method==='POST'));
});

test('极简界面与快轮询：待回前 3 分钟 1.2 秒一次，切后台立停；进度折叠、确认按钮与红感叹号按需展开',async t=>{
  const p=await page(t);
  // 页面已有在办消息（<3分钟），应排 1200ms 轮询，且正常聊天顶栏轻提示为空、无名字行和技术状态条
  assert.equal(p.timer(1200).ms,1200);
  assert.equal(p.banner.innerHTML,'');
  assert.doesNotMatch(p.log.innerHTML,/buddy-chat-from|已存到网站|接单台已取走/);
  assert.match(p.log.innerHTML,/正在输入/);
  // 切后台立刻清掉轮询，不再发请求
  const before=p.calls.length;
  document.hidden=true;p.events.visibilitychange();
  await p.timer(1200).fn();assert.equal(p.calls.length,before);
  document.hidden=false;p.events.visibilitychange();await tick();
  // 新接单台状态：queued 显示排队轻提示，hold-quota 显示额度轻提示，主聊天单槽隐藏「开新对话」
  p.once('chat',ok({device:'allowed',grant:'one',can:{aya:'',erha:''},desk:{on:{aya:'all',erha:'all'},slots:{aya:[1],erha:[0,1]}},
    chats:{aya:{epoch:1,messages:[
      {id:'m1',role:'me',kind:'say',state:'done',text:'查一下',at:new Date().toISOString()},
      {id:'m1:r1',role:'buddy',to:'m1',tag:'progress',text:'正在翻周报记录',at:new Date().toISOString()},
      {id:'m1:r2',role:'buddy',to:'m1',tag:'done',text:'整理好了',at:new Date().toISOString()},
      {id:'m3',role:'me',kind:'say',state:'failed',why:'timeout',text:'没回的那句',at:new Date().toISOString()},
      {id:'m2',role:'me',kind:'say',state:'done',text:'发出去吗',at:new Date().toISOString()},
      {id:'m2:r1',role:'buddy',to:'m2',tag:'need',text:'正式发出属于对外发送，确认现在发出去吗？',at:new Date().toISOString()},
    ]},erha:{epoch:0,messages:[{id:'e1',role:'me',kind:'say',state:'taken',stage:'hold-quota',text:'写稿',at:new Date().toISOString()}]}}}));
  await p.chat.loadBuddyChat();await tick();
  assert.doesNotMatch(p.menu.innerHTML,/开新对话/,'主聊天无备用槽隐藏开新对话');
  assert.match(p.log.innerHTML,/buddy-chat-prog.*正在翻周报记录.*整理好了/);
  assert.match(p.log.innerHTML,/确认发出.*先不发/);
  assert.match(p.log.innerHTML,/buddy-chat-bang/);
  assert.doesNotMatch(p.log.innerHTML,/阿雅很久没有回信/,'失败原因默认收起，点感叹号再看');
  p.chat.buddyChatInspect('m3');
  assert.match(p.log.innerHTML,/阿雅很久没有回信/);
  // 点内嵌确认按钮立刻发出并上屏，确认按钮自动收起
  const qReply=p.hold('aya');
  p.chat.buddyChatQuickReply('m2:r1','确认发出');await tick();
  const sentBody=JSON.parse(p.calls.find(c=>c.path==='aya').opts.body);
  assert.equal(sentBody.text,'确认发出');
  assert.doesNotMatch(p.log.innerHTML,/buddy-chat-confirm-bar/,'点击后气泡立刻上屏且确认按钮自动收起');
  qReply.resolve(ok({message:row(sentBody.id,'确认发出','queued')}));await tick();await tick();
  // 切到二哈：专用支线保留开新对话，且额度用完时显示轻提示
  p.chat.buddyChatChoose('erha');
  p.once('chat',ok({device:'allowed',grant:'one',can:{aya:'',erha:''},desk:{on:{aya:'all',erha:'all'},slots:{aya:[1],erha:[0,1]}},
    chats:{aya:{epoch:1,messages:[]},erha:{epoch:0,messages:[{id:'e1',role:'me',kind:'say',state:'taken',stage:'hold-quota',text:'写稿',at:new Date().toISOString()}]}}}));
  await p.chat.loadBuddyChat();await tick();
  assert.match(p.menu.innerHTML,/开新对话/,'二哈专用支线有备用槽，菜单内保留开新对话');
  assert.match(p.banner.innerHTML,/额度已用完/);
});

test('没有新内容时只问一句：带版本号去问，回「没变」就不重画；对不上就整份重读；离开再进来不带旧版本号',async t=>{
  const p=await page(t),seen=()=>p.calls.filter(c=>c.path==='chat'&&!c.opts?.headers?.['X-Buddy-Check']).map(c=>new Headers(c.opts?.headers).get('X-Buddy-Seen'));
  const full=(tag,text)=>ok({device:'allowed',grant:'one',tag,can:{aya:'',erha:''},desk:{on:{aya:'all',erha:'all'}},
    chats:{aya:{epoch:1,messages:[row('q',text),row('t','在办','taken')]},erha:{epoch:0,messages:[]}}});
  assert.deepEqual(seen(),[null],'第一次读整份');
  p.once('chat',full('v1','第一版'));await p.chat.loadBuddyChat();
  p.once('chat',ok({device:'allowed',grant:'one',same:true,tag:'v1',now:new Date().toISOString()}));await p.chat.loadBuddyChat();
  assert.equal(seen().at(-1),'v1');assert.match(p.log.innerHTML,/第一版/);assert.ok(!p.form.hidden);
  // 说的不是手上这份：马上不带版本号整份重读
  const before=seen().length;
  p.once('chat',ok({device:'allowed',grant:'one',same:true,tag:'v0',now:new Date().toISOString()}));
  p.data.text='重读回来的';await p.chat.loadBuddyChat();
  assert.deepEqual(seen().slice(before),['v1',null]);assert.match(p.log.innerHTML,/重读回来的/);
  // 切后台再回来：旧聊天先收起，整份重读
  p.once('chat',full('v2','第二版'));await p.chat.loadBuddyChat();
  document.hidden=true;p.events.visibilitychange();document.hidden=false;p.events.visibilitychange();await tick();
  assert.equal(seen().at(-1),null);
});

test('前台首读报到，续期搭设备复核，不增请求，隐藏和备用核对不续',async t=>{
  let now=1;
  t.mock.method(performance,'now',()=>now);
  const p=await page(t),hint=call=>new Headers(call.opts?.headers).get('X-Buddy-Viewing');
  assert.equal(hint(p.calls.find(c=>c.path==='chat')),'1');
  const start=p.calls.length;
  await p.timer(2000).fn();
  assert.equal(p.calls.length,start+1);
  assert.equal(hint(p.calls.at(-1)),null);
  now+=60000;
  await p.timer(10000).fn();
  assert.equal(p.calls.length,start+2);
  const call=p.calls.at(-1);
  assert.equal(call.path,'buddy-chat-devices');assert.equal(hint(call),'1');
  assert.equal(call.opts.headers['X-Buddy-Grant'],'one');
  assert.equal(call.opts.headers['X-Buddy-Check'],'1');
  now+=60000;
  const slow=p.hold('buddy-chat-devices'),pending=p.timer(10000).fn();await tick();
  assert.equal(hint(p.calls.at(-1)),'1');
  await p.timer(500).fn();assert.equal(hint(p.calls.at(-1)),null);
  slow.resolve(p.list());await pending;
  document.hidden=true;p.events.visibilitychange();now+=60000;
  const n=p.calls.length;
  await p.timer(10000).fn();assert.equal(p.calls.length,n);
  document.hidden=false;p.events.visibilitychange();await tick();
  assert.equal(hint(p.calls.slice(n).find(c=>c.path==='chat')),'1');
});

test('普通复核十秒，刷新和点击不推迟。开始录音会提前到两秒，停录后恢复十秒',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  const p=await page(t);t.mock.method(globalThis,'clearTimeout');
  const cancelled=timer=>clearTimeout.mock.calls.some(c=>c.arguments[0]===timer);
  now=2000;const first=p.timer(2000);await first.fn();
  const regular=p.timer(10000);assert.ok(regular);
  now+=1000;p.events.click({});p.type('新草稿');await p.chat.loadBuddyChat();
  assert.equal(p.timer(10000),regular);assert.ok(!cancelled(regular.timer));
  await p.chat.buddyChatMic();
  const fast=p.timer(2000);assert.notEqual(fast,first);assert.ok(cancelled(regular.timer));
  now+=2000;await fast.fn();assert.notEqual(p.timer(2000),fast);assert.ok(!p.tracks[0].stopped);
  p.chat.buddyChatVoiceCancel();now+=2000;await p.timer(2000).fn();
  assert.notEqual(p.timer(10000),regular);
});

test('闲置十分钟先清屏，停复核、聊天和预热。迟到回包和概览不唤醒，继续时整份重读并保留草稿',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  const p=await page(t);now=2000;await p.timer(2000).fn();
  now=599999;const old=p.hold('chat'),read=p.chat.loadBuddyChat();await tick();
  const signal=p.calls.at(-1).opts.signal,n=p.calls.length,check=p.timer(10000),watch=p.timer(1200);
  assert.equal(p.form.hidden,false);
  now=600000;await check.fn();p.locked();assert.match(p.log.innerHTML,/继续聊天/);assert.ok(signal.aborted);
  old.resolve(p.snapshot());await read;p.locked();
  now+=86400000;await watch.fn();await check.fn();await p.chat.loadBuddyChat();
  assert.equal(p.calls.length,n);p.locked();
  const fresh=p.hold('chat');p.events.pointerdown();p.events.click({});p.events.touchmove();await tick();
  assert.equal(p.calls.length,n+1);p.locked();
  const headers=new Headers(p.calls.at(-1).opts.headers);
  assert.equal(headers.get('X-Buddy-Viewing'),'1');assert.equal(headers.get('X-Buddy-Seen'),null);
  p.data.text='新内容';fresh.resolve(p.snapshot());await tick();
  assert.match(p.log.innerHTML,/新内容/);assert.equal(p.field.value,'本人草稿');
  assert.equal(p.form.hidden,false);assert.ok(!p.calls.some(c=>c.opts.method==='POST'));
});

test('点击、输入、滚轮和滑动延长查看，停查后被撤销的设备不能靠唤醒恢复原聊天',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  const p=await page(t);
  for(const event of ['click','input','keydown','wheel','touchmove','pointerdown']){
    now+=599000;p.events[event]({});now+=1000;await p.chat.loadBuddyChat();
    assert.equal(p.form.hidden,false);
  }
  now+=600000;await p.chat.loadBuddyChat();p.locked();assert.match(p.log.innerHTML,/已暂停刷新/);
  const n=p.calls.length;
  document.hidden=true;p.events.wheel();p.events.click({});assert.equal(p.calls.length,n);
  document.hidden=false;p.once('chat',denied());p.once('buddy-chat-devices',ok({state:'none'}));
  p.events.wheel();await tick();p.locked();assert.match(p.log.innerHTML,/还没开通/);
  assert.ok(!p.calls.some(c=>c.opts.method==='POST'));
});

test('闲置页切回前台重新核对，旧授权和旧画面都不能先放行',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  const p=await page(t);now=601000;await p.timer(1200).fn();p.locked();
  document.hidden=true;p.events.visibilitychange();
  const fresh=p.hold('chat');document.hidden=false;p.events.visibilitychange();await tick();
  p.locked();assert.match(p.log.innerHTML,/正在核对/);
  p.data.text='重新核实';fresh.resolve(p.snapshot());await tick();
  assert.match(p.log.innerHTML,/重新核实/);assert.equal(p.field.value,'本人草稿');
});

test('没有 performance 也能载入聊天、核对授权、闲置暂停和重新验权',async t=>{
  // 先初始化 Node 的原生响应对象，避免其内部首次载入依赖全局计时器。
  Response.json({});
  const original=Object.getOwnPropertyDescriptor(globalThis,'performance');
  Object.defineProperty(globalThis,'performance',{configurable:true,value:undefined});
  try {
    let now=Date.now();t.mock.method(Date,'now',()=>now);
    const p=await page(t);
    now+=2000;await p.timer(2000).fn();
    const check=p.timer(10000),n=p.calls.length;
    now+=598000;await check.fn();
    assert.equal(p.calls.length,n);p.locked();assert.match(p.log.innerHTML,/继续聊天/);
    const fresh=p.hold('chat');p.events.pointerdown();await tick();
    assert.equal(p.calls.length,n+1);p.locked();
    const headers=new Headers(p.calls.at(-1).opts.headers);
    assert.equal(headers.get('X-Buddy-Viewing'),'1');assert.equal(headers.get('X-Buddy-Seen'),null);
    fresh.resolve(p.snapshot());await tick();assert.equal(p.form.hidden,false);assert.equal(p.field.value,'本人草稿');
    assert.ok(!p.calls.some(c=>c.opts.method==='POST'));
  } finally {
    if(original)Object.defineProperty(globalThis,'performance',original);
    else delete globalThis.performance;
  }
});

test('直聊切换保留草稿，上一模型迟到不覆盖，显式对照只填草稿不自动发',async t=>{
  const p=await page(t);
  const modelView=(model,text)=>ok({model,device:'allowed',grant:p.data.grant,can:{[model]:''},
    desk:{on:{[model]:'all'}},chats:{[model]:{epoch:0,messages:[row(model,text,'done')]}}});
  const late=p.hold('cli-astra');
  p.chat.buddyChatChoose('cli-astra');
  p.once('cli-neon',modelView('cli-neon','对照问题'));
  p.chat.buddyChatChoose('cli-neon');await tick();
  late.resolve(modelView('cli-astra','迟到的记录'));await tick();
  assert.equal(p.form.dataset.who,'cli-neon');
  assert.match(p.log.innerHTML,/对照问题/);assert.doesNotMatch(p.log.innerHTML,/迟到的记录/);
  p.type('单独草稿');
  p.once('cli-sonnet',modelView('cli-sonnet','另一个模型'));
  p.chat.buddyChatChoose('cli-sonnet');await tick();
  assert.equal(p.field.value,'');
  p.chat.buddyCompareQuestion();assert.equal(p.field.value,'对照问题');
  p.once('cli-neon',modelView('cli-neon','对照问题'));
  p.chat.buddyChatChoose('cli-neon');await tick();
  assert.equal(p.field.value,'单独草稿');
  p.chat.buddyChatChoose('aya');await tick();
  assert.equal(p.field.value,'本人草稿');
  assert.equal(p.calls.filter(c=>c.opts.method==='POST').length,0);
});

const agentWho='agent-aya';
const agentCaps={[agentWho]:{'cli-astra':['medium','high'],'cli-opus':['high'],'cli-invalid':['bad']},'agent-erha':{'cli-neon':['high']}};
function agentView(p,agents=agentCaps,messages=[row('old','固定助手的上文','done')],epoch=2){
  return ok({model:agentWho,agents,grant:p.data.grant,device:'allowed',desk:{on:{[agentWho]:agents[agentWho]?'all':'off'}},
    can:{[agentWho]:agents[agentWho]?'':'cli-offline'},chats:{[agentWho]:{epoch,messages}}});
}
const chooseOption=(p,value,id='buddy-model-select')=>p.events.change({target:{id,value}});
test('首开优先同名固定助手，保留两个入口；只展示实际能力，掉线或档位撤下不会改投',async t=>{
  const p=await page(t);
  p.type('');
  p.chat.renderBuddyChat({enter:true});
  const base=(await p.snapshot().json()).data;
  base.chats.aya.messages=[];
  p.once('chat',ok({...base,agents:agentCaps}));
  p.once(agentWho,agentView(p));
  await p.chat.loadBuddyChat();await tick();
  assert.equal(p.form.dataset.who,agentWho);
  assert.equal(p.tabs.innerHTML.match(/role="tab"/g).length,3);
  assert.match(p.tabs.innerHTML,/buddy-avatar-aya.webp/);
  assert.match(p.tabs.innerHTML,/data-who="agent-erha"/);
  assert.match(p.model.innerHTML,/cli-astra:medium/);
  assert.doesNotMatch(p.model.innerHTML,/cli-invalid|cli-neon|cli-astra:xhigh/);
  p.type('这份只给阿雅');
  chooseOption(p,'cli-opus:high');
  assert.equal(p.field.value,'这份只给阿雅');
  p.once(agentWho,agentView(p,{[agentWho]:{'cli-astra':['high']}}));
  await p.chat.loadBuddyChat();
  assert.equal(p.send.disabled,true);
  assert.match(p.banner.innerHTML,/重新选择/);
  chooseOption(p,'cli-astra:high');
  assert.equal(p.send.disabled,false);
  p.once(agentWho,agentView(p,{}));
  await p.chat.loadBuddyChat();
  assert.equal(p.send.disabled,true);
  assert.equal(p.form.dataset.who,agentWho);
  assert.equal(p.field.value,'这份只给阿雅');
  assert.match(p.log.innerHTML,/固定助手的上文/);
  assert.match(p.menu.innerHTML,/buddy-history-select/);
  chooseOption(p,'aya','buddy-history-select');await tick();
  assert.equal(p.form.dataset.who,'aya');
  assert.equal(p.field.value,'');
  assert.match(p.log.innerHTML,/原会话/);
  p.once(agentWho,agentView(p));
  p.chat.buddyChatChoose(agentWho);await tick();
  assert.equal(p.field.value,'这份只给阿雅');
  assert.equal(p.calls.filter(c=>c.opts.method==='POST').length,0);
});
test('切换模型不切换固定助手。未收回执的原话带原模型、强度和对话编号重试，后续发送使用新设置',async t=>{
  const p=await page(t);
  p.once(agentWho,agentView(p));
  p.chat.buddyChatChoose(agentWho);await tick();
  p.type('接着聊');
  const pending=p.hold(agentWho);
  const sent=p.chat.submitBuddyChat({form:p.form});await tick();
  const writes=()=>p.calls.filter(c=>c.opts.method==='POST').map(c=>({path:c.path,body:JSON.parse(c.opts.body)}));
  const first=writes()[0],id=first.body.id;
  assert.deepEqual(first,{path:agentWho,body:{text:'接着聊',epoch:2,id,model:'cli-astra',effort:'medium'}});
  chooseOption(p,'cli-opus:high');
  const kept=JSON.parse([...p.stored.values()][0]);
  assert.equal(kept.outbox[agentWho][0].model,'cli-astra');
  assert.equal(kept.choices[agentWho].model,'cli-opus');
  pending.reject(new TypeError('offline'));await sent;await tick();
  assert.match(p.log.innerHTML,/固定助手的上文/);
  p.once(agentWho,agentView(p));
  const retried=p.chat.buddyChatRetry(id);await retried;await tick();
  assert.deepEqual(writes()[1],first);
  p.type('用新档位继续');
  await p.chat.submitBuddyChat({form:p.form});await tick();
  assert.equal(writes()[2].body.model,'cli-opus');
  assert.equal(writes()[2].body.effort,'high');
  assert.equal(writes()[2].body.epoch,2);
  assert.equal(writes()[2].path,agentWho);
  p.once(agentWho,agentView(p,agentCaps,[],3));
  await p.chat.buddyChatRetry(id);await tick();
  assert.equal(writes().length,3);
  p.once(agentWho,denied());
  await p.chat.loadBuddyChat();await tick();
  assert.equal(p.form.hidden,true);
  assert.equal(p.model.innerHTML,'');
  assert.doesNotMatch(p.log.innerHTML,/固定助手的上文|接着聊/);
});

test('切换按钮按两个助手的已确认任务判断排队、回复和休息，离线、撤权及原对话不会冒认',async t=>{
  const p=await page(t);
  const label=()=>p.tabs.innerHTML.match(/id="buddy-chat-tab-aya".*?<small>(.*?)<\/small>/)?.[1];
  assert.equal(p.chat.currentBuddyAgent('aya'),null);
  p.once(agentWho,agentView(p,agentCaps,[row('queued-id','合成请求')]));
  p.chat.buddyChatChoose(agentWho);await tick();
  assert.equal(p.chat.currentBuddyAgent('aya').busy,true);
  assert.equal(label(),'排队中');
  assert.equal(p.chat.currentBuddyAgent('erha').label,'未读取');
  const active=(await agentView(p,agentCaps,[row('queued-id','合成请求','taken')]).json()).data;
  active.agentActivity={[agentWho]:'taken','agent-erha':'queued'};
  p.once(agentWho,ok(active));
  await p.chat.loadBuddyChat();
  assert.equal(label(),'回复中');
  assert.equal(p.chat.currentBuddyAgent('erha').label,'排队中');
  p.once(agentWho,agentView(p));
  await p.chat.loadBuddyChat();
  assert.equal(label(),'休息中');
  p.once(agentWho,agentView(p,{},[row('queued-id','过时的合成请求','taken')]));
  await p.chat.loadBuddyChat();
  assert.equal(label(),'未连接');
  assert.equal(p.chat.currentBuddyAgent('aya').busy,false);
  p.chat.buddyChatChoose('aya');await tick();
  assert.equal(p.chat.currentBuddyAgent('aya'),null);
  p.once(agentWho,denied());
  p.chat.buddyChatChoose(agentWho);await tick();
  assert.equal(p.chat.currentBuddyAgent('aya'),null);
});

test('手动选 Orca 后切后台再回仍留在原会话，缓存模型选项不能冒充当前可用能力',async t=>{
  const p=await page(t);
  p.type('');
  p.once(agentWho,agentView(p));
  p.chat.buddyChatChoose(agentWho);await tick();
  const base=(await p.snapshot().json()).data;
  base.chats.aya.messages=[row('prev','原来的工具会话','done')];
  p.once('chat',ok({...base,agents:{}}));
  chooseOption(p,'aya','buddy-history-select');await tick();
  assert.match(p.menu.innerHTML,/模型直连和原来的记录/);
  assert.match(p.tabs.innerHTML,/data-who="aya"/);
  assert.match(p.log.innerHTML,/原来的工具会话/);
  for(const agents of [{},agentCaps]){
    document.hidden=true;p.events.visibilitychange();
    p.once('chat',ok({...base,agents}));
    document.hidden=false;p.events.visibilitychange();await tick();
    assert.equal(p.form.dataset.who,'aya');
    assert.match(p.log.innerHTML,/原来的工具会话/);
    assert.equal(JSON.parse([...p.stored.values()][0]).pinned,true);
  }
  assert.equal(p.calls.filter(c=>c.path===agentWho).length,1);
});

// 只替换本例页面的链接层，网站快照和发送仍走原有的内存 fetch 夹具。
async function homePage(t) {
  const link={reads:[],changes:[],clears:0,read:()=>null,change:()=>({pending:true})};
  globalThis.__testBuddyHome={
    readBuddyHome:async args=>{
      link.reads.push(args);
      const data=await link.read(args);
      return data?{revision:args.revision,...data}:data;
    },
    changeBuddyHome:async args=>{link.changes.push(args);return link.change(args);},
    clearBuddyHome:()=>{link.clears++;},
  };
  t.after(()=>{delete globalThis.__testBuddyHome;});
  const hook=registerHooks({resolve(specifier,ctx,next){
    if(specifier!=='../buddy-home-link.mjs')return next(specifier,ctx);
    const source='export const {readBuddyHome,changeBuddyHome,clearBuddyHome}=globalThis.__testBuddyHome';
    return {url:'data:text/javascript,'+encodeURIComponent(source)+'#'+instance,shortCircuit:true};
  }});
  let p;
  try{p=await page(t);}finally{hook.deregister();}
  p.type('');
  p.chat.renderBuddyChat({enter:true});
  const base=(await p.snapshot().json()).data;
  const info={version:'opaque-a',revision:'first',provider:'合成服务',model:'蓝山',effort:'max',busy:false,history:true,options:[]};
  base.home={aya:info,erha:{...info,model:'湖畔',version:'opaque-b',busy:null,effort:'persistent'}};
  base.agents=agentCaps;
  base.tag='website';
  base.chats.aya={epoch:0,more:true,messages:[{...row('web','站内原话','done'),at:'2026-01-01T12:00:00Z'}]};
  const full=()=>p.once('chat',ok(base));
  const poll=async()=>{full();await p.chat.loadBuddyChat();await tick();};
  const pick=(value='1',who='aya')=>{
    const target={id:'buddy-home-select',dataset:{who},value};
    p.events.change({target});return target.value;
  };
  const same=async()=>{
    p.once('chat',ok({same:true,tag:base.tag,device:'allowed',grant:base.grant}));
    await p.chat.loadBuddyChat();await tick();
  };
  return {...p,link,base,info,full,poll,same,pick};
}
const remote=(id,text,more={})=>({id,role:'buddy',epoch:0,state:'done',text,at:'2026-01-01T11:00:00Z',...more});
const historyResult=(messages,version='opaque-a')=>({messages,version,more:true,busy:false});
const realPairs=[{model:'蓝山',effort:'max'},{model:'碧潭',effort:'medium'}];

test('主聊天优先，按编号合并，网站分页游标独立，没变时照常同步，版本和历史权限随快照收回',async t=>{
  const p=await homePage(t);
  const result=historyResult([remote('r1','相同的两句话'),remote('r2','相同的两句话'),remote('r1','多出的副本'),
    remote('web','覆盖站内的副本'),remote('last','<合成回信>',{at:'2026-01-01T13:00:00Z',tag:'need'})]);
  p.link.read=()=>result;
  await p.poll();
  assert.equal(p.form.dataset.who,'aya');
  assert.match(p.tabs.innerHTML,/data-who="aya".*data-who="erha"/);
  assert.match(p.menu.innerHTML,/value="agent-aya"/);
  assert.doesNotMatch(p.menu.innerHTML,/开新对话/);
  assert.match(p.model.innerHTML,/蓝山.*最高.*Orca.*阿雅/);
  assert.doesNotMatch(p.model.innerHTML,/select/);
  assert.deepEqual({...p.link.reads[0],signal:null},{who:'aya',grant:'one',version:'opaque-a',revision:'first',signal:null,refresh:true});
  assert.match(p.log.innerHTML,/看更早的.*只同步最近.*相同的两句话.*相同的两句话.*站内原话.*&lt;合成回信&gt;/);
  assert.doesNotMatch(p.log.innerHTML,/副本|buddy-chat-quick/);
  await p.chat.buddyChatOlder();
  assert.equal(new URL(p.calls.at(-1).url,'https://example.invalid').searchParams.get('before'),p.base.chats.aya.messages[0].at);
  p.link.read=()=>null;
  await p.same();
  assert.equal(p.link.reads.length,2);
  assert.match(p.log.innerHTML,/合成回信/);
  assert.doesNotMatch([...p.stored.values()].join(''),/合成回信|站内原话|相同的两句话|蓝山|opaque-a/);
  p.info.version='updated';await p.poll();assert.doesNotMatch(p.log.innerHTML,/合成回信/);
  p.link.read=()=>result;await p.same();assert.doesNotMatch(p.log.innerHTML,/合成回信/);
  p.link.read=()=>({...result,version:'updated'});await p.same();assert.match(p.log.innerHTML,/合成回信/);
  p.info.history=false;const n=p.link.reads.length;await p.poll();
  assert.doesNotMatch(p.log.innerHTML,/合成回信/);assert.equal(p.link.reads.length,n);
  p.base.can.aya='off';await p.poll();assert.match(p.tabs.innerHTML,/data-who="agent-aya".*data-who="erha"/);
  assert.equal(p.form.dataset.who,'aya');assert.equal(p.send.disabled,true);
});

test('切换与回切隔离两人的迟到同步、临时草稿和写入，轮询不重叠',async t=>{
  const p=await homePage(t),late=Promise.withResolvers();
  p.link.read=()=>late.promise;
  await p.poll();await p.same();assert.equal(p.link.reads.length,1);
  await p.chat.draftBuddyExcerpt('aya','书房合成摘录',()=>true);
  p.type('改过的书房合成摘录');
  await assert.rejects(p.chat.draftBuddyExcerpt('aya','另一份',()=>true),/原稿已保留/);
  p.link.read=({who,version})=>historyResult([remote('r',who==='aya'?'新的蓝山记录':'湖畔记录')],version);
  p.full();await p.chat.draftBuddyExcerpt('erha','碎碎念合成摘录',()=>true);await tick();
  assert.ok(p.link.reads[0].signal.aborted);
  assert.match(p.model.innerHTML,/湖畔.*持续/);assert.match(p.log.innerHTML,/湖畔记录/);
  assert.equal(p.field.value,'碎碎念合成摘录');assert.equal(p.calls.filter(c=>c.opts.method==='POST').length,0);
  p.full();p.chat.buddyChatChoose('aya');await tick();
  late.resolve(historyResult([remote('late','过期原文')]));await tick();
  assert.equal(p.field.value,'改过的书房合成摘录');assert.match(p.log.innerHTML,/新的蓝山记录/);
  assert.doesNotMatch(p.log.innerHTML,/湖畔记录|过期原文/);
  const held=p.hold('aya'),sending=p.chat.submitBuddyChat({form:p.form});await tick();
  const body=JSON.parse(p.calls.at(-1).opts.body);
  assert.deepEqual(body,{id:body.id,text:'改过的书房合成摘录',epoch:0});
  p.type('自己新写的一条');p.full();
  held.resolve(Response.json({error:{code:'CHAT_BUSY'}},{status:409}));await sending;await tick();
  assert.equal(p.field.value,'自己新写的一条');
  p.chat.buddyChatDrop(body.id);assert.equal(p.field.value,body.text);
  assert.doesNotMatch([...p.stored.values()].join(''),/合成摘录|蓝山记录|湖畔记录/);
  p.chat.renderBuddyChat({enter:true});await p.poll();assert.equal(p.field.value,body.text);
  p.base.grant=p.data.grant='two';await p.poll();assert.equal(p.field.value,'');
});

test('主聊天只接受实际选项，提交一次等回读，忙碌、状态未知和网站在办都不能改',async t=>{
  const p=await homePage(t);
  p.info.options=[...realPairs,realPairs[1],{model:'无效',effort:'invalid'}];
  await p.poll();
  assert.equal(p.model.innerHTML.match(/<option /g).length,2);
  assert.doesNotMatch(p.model.innerHTML,/无效|cli-/);
  for(const busy of [true,null]){
    p.info.busy=busy;await p.poll();assert.match(p.model.innerHTML,/select[^>]+disabled/);p.pick();
  }
  p.info.busy=false;p.base.chats.aya.messages.push(row('active','在办','taken'));await p.poll();p.pick();
  p.base.chats.aya.messages.pop();await p.poll();
  p.pick('0');p.pick('8');p.pick('1','erha');assert.equal(p.link.changes.length,0);
  const change=Promise.withResolvers();p.link.change=()=>change.promise;
  p.type('不动这份草稿');
  assert.equal(p.pick(),'0');p.pick();
  assert.equal(p.link.changes.length,1);
  assert.deepEqual({...p.link.changes[0],signal:null},{who:'aya',grant:'one',version:'opaque-a',...realPairs[1],signal:null});
  p.full();change.resolve({pending:true});await tick();await tick();
  assert.match(p.model.innerHTML,/value="0" selected/);
  assert.ok(p.send.disabled);assert.deepEqual(p.notices,[]);
  Object.assign(p.info,realPairs[1]);await p.poll();
  assert.match(p.model.innerHTML,/value="1" selected/);assert.equal(p.send.disabled,false);
  assert.equal(p.field.value,'不动这份草稿');assert.match(p.notices.at(-1),/已核实/);
  p.link.change=()=>({pending:false});p.full();p.pick('0');await tick();await tick();
  p.timer(20000).fn();await tick();
  assert.match(p.notices.at(-1),/未能确认/);assert.match(p.model.innerHTML,/value="1" selected/);
  assert.equal(p.link.changes.length,2);assert.equal(p.calls.filter(c=>c.opts.method==='POST').length,0);
});

for(const reason of [{status:401},{status:403},{code:'CHAT_DEVICE'},{code:'CHAT_GRANT'}]){
  test('主聊天链接层撤权清屏，旧同步不能补画 '+(reason.code||reason.status),async t=>{
    const p=await homePage(t),late=Promise.withResolvers();
    p.info.options=realPairs;
    p.link.read=()=>historyResult([remote('s','受保护的记录')]);await p.poll();
    assert.match(p.log.innerHTML,/受保护的记录/);
    const before=p.link.clears;
    if(reason.code){
      p.link.read=()=>late.promise;await p.same();
      p.link.change=()=>{throw reason;};p.pick();
    }else{
      p.link.change=()=>late.promise;p.pick();
      p.link.read=()=>{throw reason;};await p.same();
    }
    await tick();assert.ok(p.link.clears>before);assert.ok(p.form.hidden);
    assert.doesNotMatch(p.log.innerHTML,/受保护的记录|站内原话/);
    late.resolve(historyResult([remote('late','旧内容')]));await tick();
    assert.doesNotMatch(p.log.innerHTML,/旧内容/);assert.equal(p.model.innerHTML,'');
  });
}

test('旧线路默认固定助手，有草稿或在办时保留，空闲后下次进入才选本人的主聊天',async t=>{
  const p=await homePage(t);
  delete p.base.home.aya;
  p.once(agentWho,agentView(p));await p.poll();
  assert.equal(p.form.dataset.who,agentWho);
  assert.match(p.tabs.innerHTML,/data-who="agent-aya".*data-who="erha"/);
  p.base.home.aya=p.info;
  p.type('固定助手的旧稿');
  p.chat.renderBuddyChat({enter:true});p.once(agentWho,agentView(p));await p.poll();
  assert.equal(p.form.dataset.who,agentWho);assert.equal(p.field.value,'固定助手的旧稿');
  assert.match(p.tabs.innerHTML,/data-who="aya"/);
  p.type('');
  p.chat.renderBuddyChat({enter:true});
  p.once(agentWho,agentView(p,agentCaps,[row('working','原来在做的事','taken')]));await p.poll();
  assert.equal(p.form.dataset.who,agentWho);assert.match(p.log.innerHTML,/原来在做的事/);
  p.once(agentWho,agentView(p));await p.chat.loadBuddyChat();
  assert.equal(p.form.dataset.who,agentWho);
  p.chat.renderBuddyChat({enter:true});
  const first=p.hold('chat'),reading=p.chat.loadBuddyChat();await tick();
  p.once(agentWho,agentView(p));p.full();first.resolve(ok(p.base));
  await reading;await tick();
  assert.equal(p.form.dataset.who,'aya');assert.match(p.log.innerHTML,/站内原话/);
  assert.equal(p.calls.filter(c=>c.opts.method==='POST').length,0);
});

test('切人、换登录或换授权后，旧设置回执和迟到原文均不能修改当前页面',async t=>{
  const p=await homePage(t);
  const change=Promise.withResolvers(),late=Promise.withResolvers();
  p.info.options=realPairs;
  p.link.read=()=>late.promise;p.link.change=()=>change.promise;
  await p.poll();p.pick();
  const read=p.link.reads.at(-1),write=p.link.changes.at(-1);
  p.full();p.chat.buddyChatChoose('erha');await tick();
  assert.ok(write.signal.aborted&&read.signal.aborted);
  const n=p.calls.length;change.reject({code:'CHAT_GRANT'});await tick();
  assert.equal(p.calls.length,n);assert.equal(p.form.hidden,false);assert.match(p.model.innerHTML,/湖畔/);
  await p.chat.draftBuddyExcerpt('erha','只给当前身份的合成原文',()=>true);
  const clears=p.link.clears;
  p.link.read=()=>null;
  state.me={...state.me,recordingScope:'B'};
  p.base.grant=p.data.grant='new';await p.poll();assert.ok(p.link.clears>clears);
  assert.equal(p.field.value,'');assert.equal(p.link.reads.at(-1).grant,'new');
  late.resolve(historyResult([remote('z','迟到的旧同步')]));await tick();
  assert.doesNotMatch(p.log.innerHTML,/迟到的旧同步/);
  assert.doesNotMatch([...p.stored.values()].join(''),/只给当前身份/);
});

test('带原文跳转时若已经手动切换，既不抢回选择也不写错草稿',async t=>{
  const p=await homePage(t);await p.poll();
  const gate=p.hold('chat'),loading=p.chat.loadBuddyChat();await tick();
  const draft=p.chat.draftBuddyExcerpt('aya','稍后才到的摘录',()=>true);
  p.full();p.chat.buddyChatChoose('erha');await tick();
  p.type('当前正在写的稿子');
  gate.resolve(ok(p.base));await loading;
  await assert.rejects(draft,/未放入草稿/);
  assert.equal(p.form.dataset.who,'erha');assert.equal(p.field.value,'当前正在写的稿子');
  assert.equal(p.calls.filter(c=>c.opts.method==='POST').length,0);
});

test('新修订到达时旧读取作废，暂时读不到时保留同版记录，换授权时立即收起',async t=>{
  const p=await homePage(t),late=Promise.withResolvers();
  p.link.read=()=>late.promise;await p.poll();
  p.info.revision='second';
  p.link.read=()=>historyResult([remote('latest','新修订内容')]);await p.poll();
  assert.equal(p.link.reads.at(-1).revision,'second');
  assert.ok(p.link.reads[0].signal.aborted);
  late.resolve(historyResult([remote('stale','旧修订内容')]));await tick();
  p.link.read=()=>{throw Error('不可暴露的合成错误');};await p.same();
  assert.match(p.log.innerHTML,/新修订内容/);assert.doesNotMatch(p.log.innerHTML,/旧修订内容/);
  assert.match(p.notices.at(-1),/暂时没读到/);assert.doesNotMatch(p.notices.join(''),/不可暴露/);
  const held=p.hold('chat'),reading=p.chat.loadBuddyChat();await tick();
  const check=p.hold('chat');
  held.resolve(ok({same:true,tag:p.base.tag,device:'allowed',grant:'new'}));
  await reading;await tick();
  assert.ok(p.form.hidden);assert.doesNotMatch(p.log.innerHTML,/新修订内容/);
  check.resolve(p.snapshot());await tick();
});

test('同一主聊天换修订先撤下旧原文，空回包和旧回包都不能恢复',async t=>{
  const p=await homePage(t),late=Promise.withResolvers();
  p.link.read=()=>historyResult([remote('r','待撤回的旧原文')]);await p.poll();
  assert.match(p.log.innerHTML,/待撤回的旧原文/);
  p.link.read=()=>late.promise;await p.same();
  p.info.revision='revision-after-withdrawal';
  p.link.read=()=>null;await p.poll();
  assert.doesNotMatch(p.log.innerHTML,/旧原文/);
  late.resolve(historyResult([remote('r','迟到的旧原文')]));await tick();
  assert.doesNotMatch(p.log.innerHTML,/旧原文/);assert.match(p.log.innerHTML,/站内原话/);
  p.link.read=()=>({...historyResult([remote('r','错误修订的旧原文')]),revision:'first'});await p.same();
  assert.doesNotMatch(p.log.innerHTML,/旧原文/);assert.equal(p.link.reads.at(-1).refresh,true);
  p.link.read=()=>historyResult([remote('s','新的授权记录')]);await p.same();
  assert.match(p.log.innerHTML,/新的授权记录/);
  await p.same();assert.equal(p.link.reads.at(-1).refresh,false);
});

for(const code of ['HOME_CHANGED','HOME_EXPIRED'])test(code+' 收起失效的近况，等下次完整快照再读',async t=>{
  const p=await homePage(t);
  p.link.read=()=>historyResult([remote('r','已失效的同步记录')]);await p.poll();
  assert.match(p.log.innerHTML,/已失效的同步记录/);
  p.link.read=()=>{throw {code};};await p.same();
  assert.doesNotMatch(p.log.innerHTML,/已失效的同步记录/);
  assert.match(p.log.innerHTML,/站内原话/);assert.equal(p.form.hidden,false);
  assert.deepEqual(p.notices,[]);assert.equal(p.link.reads.length,2);
  p.link.read=()=>null;await p.poll();
  const request=p.calls.filter(c=>c.path==='chat').at(-1);
  assert.equal(new Headers(request.opts.headers).has('X-Buddy-Seen'),false);
  assert.doesNotMatch(p.log.innerHTML,/已失效的同步记录/);
});

// ---- 三位的前台 ----
const frontCaps=Object.fromEntries(['aya','erha','shutong'].map(who=>['agent-'+who,{'cli-astra':['low'],'cli-sol':['low']}]));
const mains=(can='')=>({aya:{epoch:3,can,busy:false,route:'a'.repeat(32)},erha:{epoch:0,can,busy:null,route:'b'.repeat(32)}});
async function frontPage(t,{who='agent-aya'}={}) {
  const p=await page(t),view={agents:frontCaps,messages:[],mains:mains(),news:{},activity:{},epoch:0};
  const screen=(who=view.who)=>ok({model:who,front:true,agents:view.agents,agentActivity:view.activity,mains:view.mains,news:view.news,grant:p.data.grant,device:'allowed',tag:String(++view.tag),
    desk:{on:{[who]:view.agents[who]?'all':'off'}},can:{[who]:view.agents[who]?'':'cli-offline'},chats:{[who]:{epoch:view.epoch,messages:view.messages}}});
  Object.assign(view,{who,tag:0});
  p.type('');p.chat.renderBuddyChat({enter:true});
  const base=(await p.snapshot().json()).data;base.chats.aya.messages=[];
  p.once('chat',ok({...base,agents:frontCaps}));p.once('agent-aya',screen('agent-aya'));
  await p.chat.loadBuddyChat();await tick();
  assert.equal(p.form.dataset.who,'agent-aya','前台上线，原来看主聊天的改看这一位');
  const load=async()=>{p.once(view.who,screen());await p.chat.loadBuddyChat();await tick();};
  if(who!=='agent-aya'){p.once(who,screen());p.chat.buddyChatChoose(who);await tick();}
  const posts=()=>p.calls.filter(c=>c.opts.method==='POST').map(c=>[c.path,JSON.parse(c.opts.body),c.opts.headers]);
  return {...p,view,screen,load,posts};
}
const settle=async(n=6)=>{for(let i=0;i<n;i++)await tick();};

test('三个头像，直接切换订阅模型。发一句以后边写边出，写的时候不另外读整屏，写完换成正式回答',async t=>{
  const p=await frontPage(t),{view}=p;
  assert.equal(p.tabs.innerHTML.match(/role="tab"/g).length,3);
  assert.match(p.tabs.innerHTML,/data-who="agent-aya".*data-who="agent-erha".*data-who="agent-shutong"/s);
  assert.equal(p.model.innerHTML,'');
  assert.doesNotMatch(p.chat.renderBuddyChat(),/buddy-direct|对话方式/);
  assert.match(p.menu.innerHTML,/optgroup label="模型直连".*cli-astra.*cli-carbon.*optgroup label="Orca 主聊天"/s);
  assert.equal(p.calls.findLast(c=>c.path==='agent-aya').opts.headers['X-Buddy-Front'],'1');
  assert.match(p.chat.renderBuddyChat(),/id="buddy-front-model".*buddy-model-select.*Astra.*Sol/);
  chooseOption(p,'cli-sol:low');
  p.type('今天累不累');
  let sent;
  p.once('agent-aya',{then:done=>{sent=JSON.parse(p.calls.at(-1).opts.body);done(ok({message:{...row(sent.id,sent.text),cli:true}}));}});
  const send=p.chat.submitBuddyChat({form:p.form});
  await settle();
  const path='agent-aya?id='+sent.id;
  assert.deepEqual([sent.model,sent.effort],['cli-sol','low']);
  const asked=()=>p.calls.filter(c=>c.path.startsWith(path)).map(c=>c.path.split('seen=')[1]);
  assert.deepEqual(asked(),['0']);
  await send;
  // 没设返回的那次当网络断了：接着问，不当成没答。
  p.once(path+'&seen=0',ok({id:sent.id,found:true,state:'taken',partial:'还行'}));
  p.waits.findLast(w=>w.ms===700).fn();await settle();
  assert.match(p.log.innerHTML,/is-live.*还行/s);assert.match(p.log.innerHTML,/buddy-chat-stop"/);
  p.once(path+'&seen=2',ok({id:sent.id,found:true,state:'taken',partial:'还行，你<b>呢'}));
  p.waits.findLast(w=>w.ms===250).fn();await settle();
  assert.match(p.log.innerHTML,/还行，你&lt;b&gt;呢/);
  const screens=()=>p.calls.filter(c=>c.path==='agent-aya'&&c.opts.method!=='POST').length,before=screens();
  p.once(path+'&seen=8',ok({id:sent.id,found:true,state:'done',answer:'还行，你呢？'}));
  view.messages=[{...row(sent.id,'今天累不累','done'),cli:true,hand:true},{id:sent.id+':answer',role:'buddy',tag:'said',to:sent.id,text:'还行，你呢？',at:new Date().toISOString(),state:'done'}];
  p.once('agent-aya',p.screen());
  p.waits.findLast(w=>w.ms===250).fn();await settle(10);
  assert.equal(screens(),before+1,'写的时候没读整屏，写完只读一次');
  assert.match(p.log.innerHTML,/还行，你呢？/);assert.doesNotMatch(p.log.innerHTML,/is-live/);
  // 没听出是要办事的，点一下这句可以自己转。
  p.chat.buddyChatInspect(sent.id);
  assert.match(p.log.innerHTML,/data-action="buddy-chat-hand" data-id="[^"]+" data-to="aya"[^>]*>交给阿雅办，回这里看结果/);
});

test('第一份回执就是短答，整屏还没回来也能看，重画不消失、不重复发送',async t=>{
  const p=await frontPage(t),who='agent-aya';
  p.type('你好');
  let sent,screen;
  p.once(who,{then:done=>{
    const {id,text}=p.posts().at(-1)[1];
    sent={...row(id,text),cli:true};
    p.once(who+'?id='+id+'&seen=0',ok({id,found:true,state:'done',answer:'你好呀'}));
    screen=p.hold(who);
    done(ok({message:sent}));
  }});
  await p.chat.submitBuddyChat({form:p.form});await settle();
  assert.match(p.log.innerHTML,/你好呀/);
  assert.doesNotMatch(p.log.innerHTML,/正在输入|buddy-chat-stop|buddy-chat-cancel/);
  chooseOption(p,'cli-sol:low');
  assert.match(p.log.innerHTML,/你好呀/);
  p.view.messages=[{...sent,state:'done',hand:true},{id:sent.id+':answer',role:'buddy',tag:'said',to:sent.id,text:'你好呀',at:sent.at}];
  screen.resolve(p.screen());await settle();
  assert.equal(p.log.innerHTML.match(/你好呀/g).length,1);
  assert.equal(p.posts().length,1);
});

for(const [state,details,expected] of [
  ['done',{answer:'短答已到'},/短答已到/],['failed',{why:'cli-quota'},/额度用完了.*核对回执/s]
])test(state+' 回执后整屏断线，旧快照不能恢复输入状态或重复投递，换轮清掉回执',async t=>{
  const p=await frontPage(t),who='agent-aya';
  p.type('测试断线');
  let sent;
  p.once(who,{then:done=>{
    const {id,text}=p.posts().at(-1)[1];
    sent={...row(id,text),cli:true};
    p.once(who+'?id='+id+'&seen=0',ok({id,found:true,state,...details}));
    p.once(who,{then:(_,reject)=>reject(new TypeError('offline'))});
    done(ok({message:sent}));
  }});
  await p.chat.submitBuddyChat({form:p.form});await settle(12);
  const check=()=>{
    assert.match(p.log.innerHTML,expected);
    assert.doesNotMatch(p.log.innerHTML,/正在输入|buddy-chat-stop|buddy-chat-cancel|buddy-chat-retry/);
    assert.equal(p.posts().length,1);
    assert.equal(p.calls.filter(c=>c.path.startsWith(who+'?id=')).length,1);
  };
  assert.match(p.banner.innerHTML,/连不上/);check();
  for(const old of [[],[sent],[{...sent,state:'taken',stage:'working'}]]){
    p.view.messages=old;await p.load();check();
  }
  p.view.epoch++;p.view.messages=[];await p.load();
  assert.doesNotMatch(p.log.innerHTML,/测试断线|短答已到|额度用完/);
});

test('快聊旧队列未结束先保留新稿，收到超时回执后不重投，下一句由本人发出',async t=>{
  const p=await frontPage(t),who='agent-aya',old={...row('old','上一句'),cli:true};
  p.type('新稿');
  p.once(who,{then:done=>{
    p.view.messages=[old];p.once(who,p.screen());
    p.once(who+'?id=old&seen=0',ok({id:'old',found:false}));
    done(Response.json({error:{code:'CHAT_BUSY',message:'仍在回复'}},{status:409}));
  }});
  await p.chat.submitBuddyChat({form:p.form});await settle(12);
  assert.match(p.problem.textContent,/没发出.*草稿.*不会自动重发/);assert.equal(p.field.value,'新稿');
  await p.chat.submitBuddyChat({form:p.form});assert.equal(p.posts().length,1);
  p.view.messages=[{...old,state:'failed',why:'timeout'}];await p.load();
  assert.match(p.log.innerHTML,/超时.*核对回执/s);assert.doesNotMatch(p.log.innerHTML,/正在输入|buddy-chat-retry/);
  assert.equal(p.field.value,'新稿');assert.equal(p.posts().length,1);
  p.once(who,{then:done=>{
    const {id,text}=p.posts().at(-1)[1];
    p.once(who+'?id='+id+'&seen=0',ok({id,found:true,state:'done',answer:'收到新稿'}));
    done(ok({message:{...row(id,text),cli:true}}));
  }});
  await p.chat.submitBuddyChat({form:p.form});await settle(12);
  assert.match(p.log.innerHTML,/收到新稿/);assert.equal(p.posts().length,2);
});

test('转进主聊天的只照那边的状态说；没转成写明没人办，再转还是原编号；停下、撤回发给主聊天',async t=>{
  const p=await frontPage(t),{view}=p;
  view.messages=[{...row('one','把首页改了','taken'),stage:'working',via:'aya',by:'agent-aya'}];await p.load();
  assert.match(p.log.innerHTML,/阿雅正在办/);assert.doesNotMatch(p.log.innerHTML,/正在输入/);
  view.messages[0].state='queued';delete view.messages[0].stage;await p.load();
  assert.match(p.log.innerHTML,/已转给阿雅，等它接单/);assert.doesNotMatch(p.log.innerHTML,/正在办/);
  view.messages[0].state='taken';view.messages[0].stage='working';await p.load();
  // 主聊天在办的时候照样能接着聊。
  p.type('顺便问一句');p.once('agent-aya',Response.json({error:{code:'X',message:'先不收'}},{status:409}));p.once('agent-aya?x',null);
  await p.chat.submitBuddyChat({form:p.form});
  assert.equal(p.posts().at(-1)[1].text,'顺便问一句');
  p.once('aya',ok({message:row('s','','queued')}));p.once('agent-aya',p.screen());
  await p.chat.buddyChatStop('one');
  const [path,body,headers]=p.posts().at(-1);
  assert.deepEqual([path,body.stop,body.epoch,headers['X-Buddy-Route']],['aya','one',3,'a'.repeat(32)]);
  view.messages=[{...row('two','把首页改了','failed'),cli:true,why:'hand-silent',want:'aya'}];await p.load();
  assert.match(p.log.innerHTML,/没转给阿雅：现在联系不上接单台。这件事还没人办。/);assert.match(p.log.innerHTML,/再转一次/);
  const tell=p.hold('tell'),a=p.chat.buddyChatHand('two','aya');p.chat.buddyChatHand('two','aya');await tick();
  p.once('agent-aya',p.screen());tell.resolve(ok({sent:true}));await a;
  assert.deepEqual(p.posts().filter(c=>c[0]==='tell').map(c=>c[1]),[{id:'two',to:'aya'}],'连点只送一次，编号还是原来的');
  view.messages=[{...row('three','在吗','failed'),cli:true,why:'cli-quota'}];await p.load();
  assert.match(p.log.innerHTML,/额度用完了，这句没有答，也没有改用收费的/);
});

test('主聊天来问要不要办：按钮直接回给它，中间闲聊过也还在，回过就收起；小书童忘掉之前问一句，回话一字不差',async t=>{
  const p=await frontPage(t,{who:'agent-shutong'}),{view}=p,time=n=>new Date(Date.now()-60000+n*1000).toISOString();
  const need={id:'11111111-1111-4111-8111-111111111111:r2',role:'buddy',from:'aya',tag:'need',to:'one',text:'改好了，现在发布吗？',at:time(2),state:'done'};
  const work={...row('one','改首页','taken'),stage:'working',via:'aya',by:'agent-shutong',at:time(1)};
  view.messages=[work,need,{...row('chat','今天真冷','done'),cli:true,at:time(3)}];await p.load();
  assert.match(p.log.innerHTML,/buddy-chat-from">阿雅</);
  assert.match(p.log.innerHTML,/data-reply="确认发布"/,'中间说过别的，按钮还在');
  p.once('tell',ok({sent:true}));p.once('agent-shutong',p.screen());
  await p.chat.buddyChatQuickReply(need.id,'确认发布');
  const told=p.posts().at(-1)[1];
  assert.deepEqual([told.to,told.text,told.epoch,told.reply],['aya','确认发布',0,need.id]);
  view.messages=[work,need,{...row('ok','确认发布','queued'),via:'aya',by:'agent-shutong',at:time(4)}];await p.load();
  assert.doesNotMatch(p.log.innerHTML,/buddy-chat-confirm-pill/);
  view.messages=[{...row('f','忘掉搬家那件事','done'),cli:true,at:time(5)},{id:'f:answer',role:'buddy',tag:'need',ask:'forget',to:'f',text:'要忘掉「搬家」这一条吗？',at:time(6),state:'done'}];await p.load();
  assert.match(p.log.innerHTML,/data-reply="确认忘掉".*data-reply="先不"/s);
  p.chat.buddyChatQuickReply('f:answer','随便说的');
  p.once('agent-shutong',ok({}));p.chat.buddyChatQuickReply('f:answer','确认忘掉');await settle();
  assert.deepEqual([p.posts().at(-1)[0],p.posts().at(-1)[1].text],['agent-shutong','确认忘掉']);
});

test('小书童找到的书列在回答下面，书名只当文字；点「存」直接走网站，连点一次',async t=>{
  const p=await frontPage(t,{who:'agent-shutong'}),{view}=p;
  const book=(ref,title,more={})=>({ref,title,author:'某人',edition:'',format:'epub',source:'wikisource',size:1,have:false,save:null,...more});
  const said=find=>[{...row('a','找一本潮汐论','done'),cli:true},{id:'a:answer',role:'buddy',tag:'done',to:'a',text:'去找了，找到写在下面。',at:new Date().toISOString(),state:'done',find}];
  view.messages=said({id:'a',waiting:true,books:[],down:[]});await p.load();
  assert.match(p.log.innerHTML,/正在找…/);
  assert.equal(p.waits.at(-1).ms<=8000||p.waits.some(w=>w.ms===8000),true);
  view.messages=said({id:'a',waiting:false,down:['drive'],books:[book('w:1','潮汐论<img>'),book('w:2','潮汐论续',{save:{waiting:true}}),book('d:3','旧书',{have:true}),book('d:4','怪格式',{format:'other'}),book('d:5','没成',{save:{done:'failed'}})]});await p.load();
  const html=p.log.innerHTML;
  assert.match(html,/潮汐论&lt;img&gt;/);assert.match(html,/正在存…/);assert.match(html,/在书架上了/);assert.match(html,/没存成，再试/);assert.match(html,/这次没连上：云盘/);
  assert.equal(html.match(/data-action="buddy-chat-save"/g).length,2);
  const tell=p.hold('tell'),a=p.chat.buddyChatSave('a','w:1');p.chat.buddyChatSave('a','w:1');await tick();
  p.once('agent-shutong',p.screen());tell.resolve(ok({find:null}));await a;
  assert.deepEqual(p.posts().map(c=>[c[0],c[1]]),[['tell',{find:'a',ref:'w:1'}]]);
});

test('前台掉线：草稿留着，能一下改去主聊天；从「⋯」进主聊天的下次还在那里，能一下回来；新回信有红点',async t=>{
  const p=await frontPage(t),{view}=p;
  p.type('这句留着');
  view.agents={};view.news={'agent-shutong':'2999-01-01T00:00:00.000Z'};await p.load();
  assert.equal(p.send.disabled,true);assert.equal(p.field.value,'这句留着');
  assert.match(p.banner.innerHTML,/主聊天还在.*data-who="aya"[^>]*>改和主聊天说/s);
  assert.match(p.tabs.innerHTML,/小书童.*有新回信/s);
  view.agents=frontCaps;await p.load();assert.equal(p.send.disabled,false);
  p.type('');
  const base=(await p.snapshot().json()).data,main=()=>ok({...base,agents:frontCaps});
  p.once('chat',main());chooseOption(p,'aya','buddy-history-select');await tick();
  assert.match(p.banner.innerHTML,/阿雅的 Orca 主聊天.*data-who="agent-aya"[^>]*>回到阿雅/s);
  p.chat.renderBuddyChat({enter:true});p.once('chat',main());await p.chat.loadBuddyChat();await tick();
  assert.equal(p.form.dataset.who,'aya','自己选的主聊天，不自动换走');
  p.once('agent-aya',p.screen('agent-aya'));p.chat.buddyChatChoose('agent-aya');await tick();
  p.chat.renderBuddyChat({enter:true});
  const count=p.calls.filter(c=>c.path==='chat').length;
  p.once('agent-aya',p.screen('agent-aya'));await p.chat.loadBuddyChat();await tick();
  assert.equal(p.calls.filter(c=>c.path==='chat').length,count,'再进来直接读这一位，不多读一趟');
});

test('小书童只给有对应原文出处的编号和章节加书房入口',async t=>{
  const p=await frontPage(t,{who:'agent-shutong'});
  const reply={id:'r:answer',role:'buddy',tag:'said',at:new Date().toISOString(),
    text:'看灯塔 [1]\n\n出处\n[1] 《江畔来信》第 2 章 第二章 灯塔'};
  p.view.messages=[reply];await p.load();
  assert.match(p.log.innerHTML,/data-book-candidate/);
  assert.doesNotMatch(p.log.innerHTML,/href="\/reading\/#cite=/);
  for(const other of [{from:'aya'},{text:'《江畔来信》第 2 章 [1]'},{text:'看这里 [1]\n\n出处\n[1] 日记 2026-12-30'}]){
    p.view.messages=[{...reply,...other}];await p.load();
    assert.doesNotMatch(p.log.innerHTML,/href="\/reading\/#cite=/);
  }
});
