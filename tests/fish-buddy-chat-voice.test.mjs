// 真页面配假话筒、假网络和内存草稿。没有真实录音，不访问外网。
import assert from 'node:assert/strict';
import test from 'node:test';
import {state,runtime} from '../web/core/state.mjs';
import {buddyChatChoose,buddyChatMic,buddyChatVoiceCancel,buddyChatVoiceDone,loadBuddyChat,renderBuddyChat,submitBuddyChat} from '../web/pages/fish-buddy-chat.mjs';

const settle=()=>new Promise(done=>setImmediate(done));
test('语音在开麦、录音、转写每一步都可以中断；失败不重传，成功只发送主人核过的文字',async t=>{
  const events={},stored=new Map(),posts=[],uploads=[],timers=new Map();
  let active=true,allowed=true,open,respond,track,recorder;
  const field={value:'',style:{},matches:()=>false,setAttribute(){},focus(){}};
  const form={dataset:{},querySelector:q=>q==='.buddy-chat-text'?field:null};
  const root={dataset:{},querySelector:q=>q==='#buddy-chat-form'?form:form.querySelector(q)};
  const doc={hidden:false,createElement:()=>({setAttribute(){},remove(){}}),querySelector:q=>q==='#toasts'?{append(){},children:[]}:q==='#buddy-chat'&&active?root:null,getElementById:()=>null,addEventListener:(k,f)=>{events[k]=f;}};
  const original=setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    const timer=original(fn,ms,...args);if(ms>=3000){timer.unref();timers.set(ms,fn);}return timer;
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
  const chat={epoch:0,messages:[],more:false};
  const response=text=>Response.json({data:{text}});
  install('fetch',async(url,options)=>{
    if(url.endsWith('/speech/transcribe')){uploads.push(options);return respond();}
    if(url.endsWith('/buddy-chat-devices'))return Response.json({data:{state:allowed?'allowed':'none',devices:[{id:'test',current:true}]}});
    if(options.method==='POST'){
      const row=JSON.parse(options.body);posts.push({url,row});return Response.json({data:{message:{...row,role:'me',state:'queued'}}});
    }
    assert.equal(url,'/api/v1/buddy/chat');
    return allowed?Response.json({data:{device:'allowed',chats:{aya:chat,erha:chat},desk:{on:{aya:'all',erha:'all'}},can:{aya:'',erha:''}}}):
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
  for(const stage of ['asking','recording','transcribing'])for(const action of ['取消','后台','离开','关闭','退出','换账号','换人','撤销','会话失效']){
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
  const before=uploads.length;
  open=null;await buddyChatMic();timers.get(55000)();assert.ok(track.stopped);assert.equal(uploads.length,before);
  buddyChatVoiceCancel();await buddyChatMic();track.onended();assert.ok(track.stopped);assert.equal(uploads.length,before);
  buddyChatVoiceCancel();
  open=null;await buddyChatMic();allowed=false;buddyChatVoiceDone();await settle();
  assert.equal(uploads.length,before,'另一个设备刚撤销，上传前复核不通过');
  allowed=true;buddyChatVoiceCancel();
  respond=()=>response('口述');await buddyChatMic();buddyChatVoiceDone();await settle();
  assert.equal(field.value,'原草稿口述');assert.equal(posts.length,0);
  field.value='本人改过的最终文字';await Promise.all([submitBuddyChat({form}),submitBuddyChat({form})]);await settle();
  assert.equal(posts.length,1);assert.equal(posts[0].url,'/api/v1/buddy/chat/aya');assert.equal(posts[0].row.text,'本人改过的最终文字');
});
