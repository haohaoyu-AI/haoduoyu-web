// 真页面配假话筒、假网络和内存草稿。没有真实录音，不访问外网。
import assert from 'node:assert/strict';
import test from 'node:test';
import {state,runtime} from '../web/core/state.mjs';
import {buddyChatOlder,buddyChatRetry,buddyChatDrop,buddyChatCancel,buddyChatChoose,buddyChatMic,buddyChatVoiceCancel,buddyChatVoiceDone,loadBuddyChat,renderBuddyChat,submitBuddyChat} from '../web/pages/fish-buddy-chat.mjs';

const settle=()=>new Promise(done=>setImmediate(done));
test('语音在开麦、录音、转写每一步都可以中断；失败不重传，成功只发送主人核过的文字',async t=>{
  const events={},stored=new Map(),posts=[],uploads=[],timers=new Map();
  let defer,active=true,allowed=true,open,respond,track,recorder;
  const field={classList:{contains:()=>true},value:'',style:{},matches:()=>false,setAttribute(){},focus(){}};
  const form={dataset:{},querySelector:q=>q==='.buddy-chat-text'?field:null};
  let painted=0;const foot={querySelector:()=>null,set innerHTML(html){painted++;}};
  const root={contains:()=>true,dataset:{},querySelector:q=>q==='#buddy-chat-form'?form:q==='#buddy-chat-foot'?foot:form.querySelector(q)};
  const doc={hidden:false,createElement:()=>({setAttribute(){},remove(){}}),querySelector:q=>q==='#toasts'?{append(){},children:[]}:q==='#buddy-chat'&&active?root:null,getElementById:()=>null,addEventListener:(k,f)=>{events[k]=f;}};
  const original=setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    const timer=original(fn,ms,...args);if(ms>=1000){timer.unref();timers.set(ms,fn);}return timer;
  });
  const me={login:true,id:'public-business',publicBusiness:true,recordingScope:'owner-A'};
  Object.assign(state,{page:'buddy',me});
  const install=(name,value)=>{
    const before=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{if(before)Object.defineProperty(globalThis,name,before);else delete globalThis[name];});
  };
  install('document',doc);
  install('localStorage',{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)});
  install('navigator',{mediaDevices:{getUserMedia:async()=>{track={stop(){this.stopped=true;}};await open;return {getTracks:()=>[track]};}}});
  install('MediaRecorder',class {
    static isTypeSupported(){return true;}
    constructor(){recorder=this;}
    start(){this.state='recording';}
    stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['fake-audio'])});this.onstop?.();}
  });
  let grant='first',getOverride;
  const chat={epoch:0,messages:[],more:false};
  const response=text=>Response.json({data:{text}});
  install('fetch',async(url,options)=>{
    if(url.endsWith('/speech/transcribe')){uploads.push(options);return respond();}
    if(getOverride&&options.method!=='POST'){
      const check=getOverride(url,options);if(check)return check;
    }
    if(url.endsWith('/buddy-chat-devices'))return Response.json({data:{grant,state:allowed?'allowed':'none',devices:[{id:'test',current:true}]}});
    if(options.method==='POST'){
      const row=JSON.parse(options.body);posts.push({url,row,grant:new Headers(options.headers).get('X-Buddy-Grant')});if(defer)return defer.promise;return Response.json({data:{message:{...row,role:'me',state:'queued'}}});
    }
    assert.equal(url,'/api/v1/buddy/chat');
    return allowed?Response.json({data:{grant,device:'allowed',chats:{aya:chat,erha:chat},desk:{on:{aya:'all',erha:'all'}},can:{aya:'',erha:''}}}):
      Response.json({error:{code:'CHAT_DEVICE'}},{status:403});
  });
  t.after(()=>{active=false;buddyChatVoiceCancel();});
  await loadBuddyChat();
  field.value='原草稿';
  for(const mode of ['断网',429,503,'超时','空白']){
    respond=()=>{if(mode==='断网')throw new Error();if(mode==='超时')return new Promise(()=>{});return mode==='空白'?response(''):new Response(null,{status:mode});};
    await buddyChatMic();buddyChatVoiceDone();await settle();
    if(mode==='超时')timers.get(70000)();
    assert.ok(track.stopped);assert.equal(recorder.onstop,null);assert.equal(recorder.ondataavailable,null);
    assert.match(renderBuddyChat(),/请重新录/);assert.doesNotMatch(renderBuddyChat(),/再转一次/);
    assert.equal(field.value,'原草稿');buddyChatVoiceCancel();
  }
  for(const stage of ['asking','recording','transcribing'])for(const action of ['取消','后台','离开','关闭','退出','换账号','换人','撤销','重批','轮询重批','会话失效']){
    const before=uploads.length,gate=Promise.withResolvers(),late=Promise.withResolvers();
    open=stage==='asking'?gate.promise:null;respond=()=>late.promise;
    const asking=buddyChatMic();
    if(stage!=='asking')await asking;
    if(stage==='transcribing'){buddyChatVoiceDone();await settle();assert.equal(uploads.length,before+1);}
    if(action==='取消')buddyChatVoiceCancel();
    if(action==='后台'){doc.hidden=true;events.visibilitychange();}
    if(action==='离开')state.page='review';
    if(action==='关闭')active=false;
    if(action==='退出')state.me=null;
    if(action==='换账号'){state.me={...me,recordingScope:'owner-B'};assert.doesNotMatch(renderBuddyChat(),/原草稿/);}
    if(action==='换人')buddyChatChoose('erha');
    if(action==='轮询重批'){grant=crypto.randomUUID();await timers.get(2000)();await settle();}
    if(action==='重批'){grant=crypto.randomUUID();await loadBuddyChat();}
    if(action==='撤销'){allowed=false;await loadBuddyChat();}
    if(action==='会话失效')runtime.sessionEpoch++;
    if(['离开','关闭','退出','会话失效'].includes(action))await new Promise(r=>original(r,230));
    if(stage==='transcribing')assert.equal(uploads.at(-1).signal.aborted,true,action);
    gate.resolve();await asking;late.resolve(response('迟到的文字'));await settle();
    assert.equal(track.stopped,true,stage+action);assert.equal(uploads.length,before+Number(stage==='transcribing'));
    assert.equal(posts.length,0);assert.doesNotMatch([...stored.values()].join(),/迟到的文字|fake-audio/);
    buddyChatVoiceCancel();active=allowed=true;doc.hidden=false;state.me=me;state.page='buddy';
    await loadBuddyChat();buddyChatChoose('aya');assert.equal(field.value,'原草稿',stage+action);
  }
  open=null;
  for(const phase of ['录音','转写']){
    const before=uploads.length,late=Promise.withResolvers(),originalGrant=grant;
    respond=()=>late.promise;await buddyChatMic();
    if(phase==='录音')grant=crypto.randomUUID();
    buddyChatVoiceDone();await settle();
    if(phase==='转写'){
      assert.equal(uploads.at(-1).headers['X-Buddy-Grant'],originalGrant);
      grant=crypto.randomUUID();late.resolve(response('上代迟到'));await settle();
    }
    assert.equal(uploads.length,before+Number(phase==='转写'));assert.equal(field.value,'原草稿');
    assert.ok(track.stopped);assert.equal(recorder.onstop,null);assert.equal(posts.length,0);
    buddyChatVoiceCancel();await loadBuddyChat();
  }
  const before=uploads.length;
  open=null;await buddyChatMic();timers.get(55000)();assert.ok(track.stopped);assert.equal(uploads.length,before);
  buddyChatVoiceCancel();await buddyChatMic();track.onended();assert.ok(track.stopped);assert.equal(uploads.length,before);
  buddyChatVoiceCancel();
  open=null;await buddyChatMic();allowed=false;buddyChatVoiceDone();await settle();
  assert.equal(uploads.length,before,'另一个设备刚撤销，上传前复核不通过');
  allowed=true;buddyChatVoiceCancel();
  assert.equal(form.hidden,true);await buddyChatMic();assert.equal(uploads.length,before);
  grant=crypto.randomUUID();await loadBuddyChat();assert.equal(form.hidden,false);
  respond=()=>response('口述');await buddyChatMic();buddyChatVoiceDone();await settle();
  assert.equal(field.value,'原草稿口述');assert.equal(posts.length,0);
  field.value='本人改过的最终文字';await Promise.all([submitBuddyChat({form}),submitBuddyChat({form})]);await settle();
  assert.equal(posts.length,1);assert.equal(posts[0].grant,grant);assert.equal(posts[0].url,'/api/v1/buddy/chat/aya');assert.equal(posts[0].row.text,'本人改过的最终文字');

  // 口述后修改为满长文字。等待期间又写了另一份草稿并换人，409 后两稿都能原样找回。
  await buddyChatMic();buddyChatVoiceDone();await settle();
  const long='甲'.repeat(1998)+'😀';
  field.value=long;defer=Promise.withResolvers();
  const sending=submitBuddyChat({form});await settle();
  const id=posts.at(-1).row.id;
  field.value='新三字';buddyChatChoose('erha');field.value='另一位';events.input({target:field});
  defer.resolve(Response.json({error:{code:'CHAT_BUSY',message:'暂时忙'}},{status:409}));
  await sending;await settle();defer=null;
  assert.equal(field.value,'另一位');buddyChatChoose('aya');assert.equal(field.value,'新三字');
  buddyChatDrop(id);assert.equal(field.value,long);
  const kept=()=>JSON.parse(stored.get('hdy-buddy-chat:public-business:owner-A'));
  assert.equal(kept().heard.aya,true);assert.equal(kept().outbox.aya[0].text,'新三字');
  buddyChatDrop(id);assert.equal(field.value,'新三字');assert.equal(kept().heard.aya,false);
  assert.equal(posts.length,2);
  const queued=crypto.randomUUID();
  chat.messages=[{id:queued,kind:'say',role:'me',state:'queued',text:long,at:new Date().toISOString()}];
  await loadBuddyChat();await buddyChatCancel(queued);
  assert.equal(field.value,'新三字');assert.equal(kept().outbox.aya.length,2);
  buddyChatDrop(kept().outbox.aya[1].id);
  assert.equal(field.value,long);assert.ok(kept().heard.aya);assert.equal(posts.length,3);
  field.value='在途旧话';defer=Promise.withResolvers();
  const stale=submitBuddyChat({form});await settle();
  assert.equal(posts.at(-1).grant,grant);grant=crypto.randomUUID();
  field.value='新稿同样保留';events.input({target:field});
  defer.resolve(Response.json({error:{code:'CHAT_GRANT',message:'授权已变'}},{status:409}));
  await stale;await settle();assert.equal(field.value,'新稿同样保留');
  assert.ok(kept().outbox.aya.some(row=>row.text==='在途旧话'&&row.state==='draft'));
  field.value='结果不确定';defer=Promise.withResolvers();
  const lost=submitBuddyChat({form});await settle();defer.reject(new TypeError('offline'));await lost;
  const pendingRow=posts.at(-1);assert.equal(pendingRow.grant,grant);
  grant=crypto.randomUUID();install('confirm',()=>true);await buddyChatRetry(pendingRow.row.id);await settle();
  assert.equal(posts.length,5);assert.ok(kept().outbox.aya.some(row=>row.id===pendingRow.row.id&&row.grant===pendingRow.grant));

  // 转写接口因取令牌期间撤权重批返回 403 CHAT_DEVICE（早于 2 秒轮询）：按权限失效刷新授权，旧音不重传，新授权直接可用。
  await loadBuddyChat();
  field.value='保留草稿';events.input({target:field});
  const uploadsBefore=uploads.length,postsBefore=posts.length,staleVoiceGrant=grant,nextVoiceGrant=crypto.randomUUID();
  respond=()=>{
    grant=nextVoiceGrant;
    return Response.json({error:{code:'CHAT_DEVICE',message:'这台设备现在不能用聊天语音'}},{status:403});
  };
  await buddyChatMic();buddyChatVoiceDone();
  await settle();await settle();
  assert.equal(uploads.length,uploadsBefore+1);
  assert.equal(uploads.at(-1).headers['X-Buddy-Grant'],staleVoiceGrant);
  assert.equal(posts.length,postsBefore);
  assert.equal(field.value,'保留草稿');
  respond=()=>response('新授权口述');
  await buddyChatMic();buddyChatVoiceDone();
  await settle();await settle();
  assert.equal(uploads.length,uploadsBefore+2);
  assert.equal(uploads.at(-1).headers['X-Buddy-Grant'],nextVoiceGrant);
  assert.equal(field.value,'保留草稿新授权口述');
  assert.equal(posts.length,postsBefore);

  // 转写接口因纯撤权返回 403 CHAT_DEVICE：页面立即切换到未开通态并保留本机草稿，不自动上传或发话。
  respond=()=>{
    allowed=false;
    return Response.json({error:{code:'CHAT_DEVICE',message:'这台设备现在不能用聊天语音'}},{status:403});
  };
  await buddyChatMic();buddyChatVoiceDone();
  await settle();await settle();
  assert.equal(uploads.length,uploadsBefore+3);
  assert.equal(posts.length,postsBefore);
  assert.match(renderBuddyChat(),/还没开通鱼搭子聊天/);
  assert.equal(kept().drafts.aya,'保留草稿新授权口述');

  // 在途快照、历史与设备 GET 均不能被拒绝后的读取复用。复核未返回或断网时旧动作都不可用。
  const denied=status=>Response.json({error:{code:'CHAT_DEVICE'}},{status});
  const protectedRow=text=>({id:crypto.randomUUID(),role:'me',kind:'say',text,at:new Date().toISOString(),state:'queued'});
  const lastPosts=posts.length;
  for(const step of ['转写401','转写403','录音轮询','上传前','收字后']){
    const before=uploads.length,old=Promise.withResolvers(),history=Promise.withResolvers(),fresh=Promise.withResolvers();
    let rechecks=0,held=false,voiceReads=0,checking=false,oldSignal;
    allowed=true;grant=crypto.randomUUID();chat.messages=[protectedRow('撤权前的消息')];
    await loadBuddyChat();await settle();assert.match(renderBuddyChat(),/撤权前的消息/);
    field.value='仅本人草稿'+step;events.input({target:field});
    getOverride=(url,options)=>{
      if(url.includes('?who='))return history.promise;
      if(url.endsWith('/buddy-chat-devices'))return step==='录音轮询'?denied(403):null;
      if(!options.headers){
        voiceReads++;
        if(step==='上传前'||step==='收字后'&&voiceReads===2){checking=true;return denied(403);}
        return null;
      }
      if(!held){held=true;oldSignal=options.signal;return old.promise;}
      if(checking){rechecks++;return fresh.promise;}
    };
    const pending=loadBuddyChat(),older=buddyChatOlder();await settle();
    respond=()=>{if(step==='收字后')return response('拒绝时迟到的字');checking=true;return denied(step==='转写401'?401:403);};
    await buddyChatMic();
    if(step==='录音轮询'){checking=true;await timers.get(2000)();}else buddyChatVoiceDone();
    await settle();await settle();
    assert.equal(rechecks,1,step);assert.ok(oldSignal.aborted);assert.ok(track.stopped);
    assert.equal(form.hidden,true);assert.equal(field.readOnly,true);
    assert.doesNotMatch(renderBuddyChat(),/撤权前的消息|buddy-chat-revoke|拒绝时迟到的字/);
    const prior=track;await buddyChatMic();await submitBuddyChat({form});assert.equal(track,prior);
    fresh.reject(new TypeError('offline'));await settle();
    assert.equal(form.hidden,true);assert.equal(field.value,'仅本人草稿'+step);
    assert.equal(kept().drafts.aya,field.value);assert.match(renderBuddyChat(),/重新读取/);
    getOverride=null;grant=crypto.randomUUID();chat.messages=[protectedRow('恢复后的消息')];
    await loadBuddyChat();await settle();assert.equal(form.hidden,false);
    old.resolve(Response.json({data:{device:'allowed',grant:'obsolete',chats:{aya:{messages:[protectedRow('过期快照')]}}}}));
    history.resolve(Response.json({data:{messages:[protectedRow('过期历史')]}}));
    await Promise.all([pending,older]);await settle();
    assert.match(renderBuddyChat(),/恢复后的消息/);assert.doesNotMatch(renderBuddyChat(),/过期快照|过期历史|拒绝时迟到的字/);
    assert.equal(field.value,'仅本人草稿'+step);assert.equal(posts.length,lastPosts);
    assert.equal(uploads.length,before+Number(!['录音轮询','上传前'].includes(step)));
  }

  // 已取消、换人、换号、换对话或新授权后的迟到拒绝不能清掉新画面或写入新账号。
  for(const step of ['取消','换人','换号','换会话','新授权']){
    const late=Promise.withResolvers(),before=uploads.length;
    respond=()=>late.promise;await buddyChatMic();buddyChatVoiceDone();await settle();assert.equal(uploads.length,before+1);
    if(step==='取消')buddyChatVoiceCancel();
    if(step==='换人')buddyChatChoose('erha');
    if(step==='换号'){runtime.sessionEpoch++;state.me={...me,recordingScope:'owner-B'};}
    if(step==='换会话')chat.epoch++;
    if(step==='新授权'||step==='换号')grant=crypto.randomUUID();
    chat.messages=[protectedRow('当前会话')];await loadBuddyChat();await settle();
    if(step==='换号'){assert.equal(field.value,'');assert.doesNotMatch(renderBuddyChat(),/仅本人草稿/);}
    field.value='当前草稿'+step;events.input({target:field});
    let reads=0;getOverride=()=>{reads++;return null;};late.resolve(denied(401));await settle();
    assert.equal(reads,0);getOverride=null;assert.equal(form.hidden,false);assert.match(renderBuddyChat(),/当前会话/);
    assert.equal(field.value,'当前草稿'+step);assert.equal(posts.length,lastPosts);
    if(step==='换号'){runtime.sessionEpoch++;state.me=me;await loadBuddyChat();assert.doesNotMatch(field.value,/当前草稿换号/);}
    buddyChatChoose('aya');
  }

  // 2026-12-25 反重力验收 F4：复核一时没问到（断网、超时、网站出错）不掐录音；上传前、收字后要问到明确的「可以」才往下走。
  const again=async()=>{const run=timers.get(1000);timers.delete(1000);await run?.();await settle();await settle();};
  const misfits=[()=>Promise.reject(new TypeError('offline')),()=>Promise.reject(new DOMException('慢','TimeoutError')),()=>new Response('坏了',{status:502}),
    ()=>new Response(null,{status:429}),()=>new Response('<p>网关</p>')];
  allowed=true;grant=crypto.randomUUID();await loadBuddyChat();await settle();field.value='弱网草稿';events.input({target:field});
  respond=()=>response('没丢');await buddyChatMic();
  for(const fail of misfits){getOverride=url=>url.endsWith('/buddy-chat-devices')?fail():null;await timers.get(2000)();await settle();assert.ok(!track.stopped);assert.equal(form.hidden,false);}
  let misses=2,uploadedBefore=uploads.length;
  getOverride=(url,options)=>!options.headers&&url.endsWith('/buddy/chat')&&misses-->0?misfits[misses]():null;
  buddyChatVoiceDone();await settle();assert.equal(uploads.length,uploadedBefore,'没核实过就不上传');
  await again();assert.equal(uploads.length,uploadedBefore);await again();
  assert.equal(uploads.length,uploadedBefore+1);assert.equal(field.value,'弱网草稿没丢');assert.equal(posts.length,lastPosts);
  // 断断续续之后真撤权：下一次问到就停，不上传。
  await buddyChatMic();getOverride=url=>url.endsWith('/buddy-chat-devices')?misfits[0]():null;await timers.get(2000)();assert.ok(!track.stopped);
  getOverride=null;allowed=false;await timers.get(2000)();await settle();await settle();
  assert.ok(track.stopped);assert.equal(form.hidden,true);assert.match(renderBuddyChat(),/还没开通鱼搭子聊天/);assert.equal(uploads.length,uploadedBefore+1);
  // 上传前一直问不到：放弃这一段，不上传；聊天不因断网收起。
  allowed=true;grant=crypto.randomUUID();await loadBuddyChat();await settle();await buddyChatMic();
  getOverride=(url,options)=>options.headers?null:misfits[0]();const clock=Date.now;buddyChatVoiceDone();await settle();
  t.mock.method(Date,'now',()=>clock()+30000);await again();
  assert.match(renderBuddyChat(),/没能核实聊天授权。 这段录音没有保留/);assert.equal(uploads.length,uploadedBefore+1);assert.equal(form.hidden,false);
  // 转好之后还没核实完就被撤权：转出来的字不放进输入框。
  Date.now.mock?.restore();getOverride=null;buddyChatVoiceCancel();await loadBuddyChat();await settle();await buddyChatMic();
  respond=()=>{allowed=false;return response('撤权后的字');};buddyChatVoiceDone();await settle();await settle();
  assert.equal(uploads.length,uploadedBefore+2);assert.doesNotMatch(field.value,/撤权后的字/);assert.equal(form.hidden,true);

  // F5：口述转好的字全部删掉，「还没有发出」的提示马上没有。
  allowed=true;grant=crypto.randomUUID();await loadBuddyChat();await settle();field.value='';events.input({target:field});
  respond=()=>response('要删的字');await buddyChatMic();buddyChatVoiceDone();await settle();await settle();
  assert.match(renderBuddyChat(),/这份草稿还没有发出/);const paints=painted;
  field.value='';events.input({target:field});assert.ok(painted>paints);assert.doesNotMatch(renderBuddyChat(),/这份草稿还没有发出/);
});
