import test from 'node:test';
import assert from 'node:assert/strict';
import {page,plain} from './recording-page.mjs';
import {fakeCaptionApp,talking} from './helpers/fake-caption-app.mjs';
import {renderFeatureRows} from '../web/pages/ai-feature-rows.mjs';
import {captionBlocks,captionText,captionTurns} from '../web/cloud-caption-text.mjs';

// 真的打包代码，假的手机、假的 WebRTC 和 OpenAI、假的钟。不连外网，不花钱。
const OWNER='a'.repeat(64),USAGE='/api/v1/speech/captions/usage';
const ON={on:true,stop:null,remaining_seconds:108000};
class Channel extends EventTarget {
  constructor(peer){super();this.peer=peer;this.readyState='connecting';this.sent=[];}
  open(){this.readyState='open';this.dispatchEvent(new Event('open'));}
  send(text){if(this.readyState!=='open')throw new Error('closed');const data=JSON.parse(text);this.sent.push(data);this.peer.heard?.(data);}
  say(data){if(this.readyState==='open')this.dispatchEvent(Object.assign(new Event('message'),{data:JSON.stringify(data)}));}
  close(){this.readyState='closed';}
}
async function setup({cloud=true,policy=ON,connectMs=1000,answer,keep={}}={}) {
  const base=await page({site:async()=>({})}),{shared,run}=base;
  await base.settle();
  Object.assign(shared,{timers:[],peers:[],contexts:[],posts:[],gets:0,connects:0,kept:keep,policy,connectMs,answer,atob,source:''});
  const window=run('window'),document=run('document');
  Object.assign(window,{btoa,__recordingOwner:()=>OWNER});
  const every=(fn,ms)=>{const one={fn,at:shared.t+ms,every:ms};shared.timers.push(one);return one;},off=one=>{shared.timers=shared.timers.filter(x=>x!==one);};
  const phone=fakeCaptionApp(window,{setInterval:every,clearInterval:off},{cloud});
  phone.pcm=talking();
  shared.Peer=class extends EventTarget {
    constructor(){super();shared.peers.push(this);this.connectionState='new';this.items=0;this.answering=true;}
    addTrack(track){this.track=track;}
    createDataChannel(){return this.channel=new Channel(this);}
    async createOffer(){return {sdp:'v=0 offer'};}
    async setLocalDescription(){}
    async setRemoteDescription(){this.connectionState='connected';this.dispatchEvent(new Event('connectionstatechange'));if(shared.connectMs!==null)shared.timers.push({fn:()=>this.channel.readyState==='connecting'&&this.channel.open(),
      at:shared.t+shared.connectMs});}
    close(){this.connectionState='closed';this.closed=shared.t;}
    fail(state='disconnected'){this.connectionState=state;this.dispatchEvent(new Event('connectionstatechange'));}
    // 假的 OpenAI：每次提交回一句定稿。
    say(delta,id='item-'+this.items){this.channel.say({type:'conversation.item.input_audio_transcription.delta',item_id:id,delta});}
    heard(data){
      if(data.type!=='input_audio_buffer.commit'||!this.answering)return;
      const id='item-'+this.items++,name=shared.peers.indexOf(this)+'-'+this.items;
      this.channel.say({type:'input_audio_buffer.committed',item_id:id});
      if(this.answers){for(const event of this.answers)this.channel.say({item_id:id,...event});return;}
      this.channel.say({type:'conversation.item.input_audio_transcription.completed',item_id:id,transcript:'第'+name+'句。'});
    }
  };
  shared.Audio=class {
    constructor(){this.state='running';shared.contexts.push(this);}
    createMediaStreamDestination(){const track={stop(){}};return {stream:{getAudioTracks:()=>[track],getTracks:()=>[track]}};}
    createScriptProcessor(size){
      const node={connect(){},disconnect:()=>off(node.timer)};
      node.timer=every(()=>{if(this.state==='running'&&!shared.frozen)node.onaudioprocess?.({outputBuffer:{getChannelData:()=>new Float32Array(size)}});},64);
      return node;
    }
    async resume(){} async close(){this.state='closed';}
  };
  shared.fetch=async(url,init={})=>{
    assert.match(String(url),/^\/api\/v1\/speech\/captions/,'没有别的请求');
    if(shared.offline)throw new TypeError('offline');
    if(url===USAGE){const body=JSON.parse(init.body);shared.posts.push({at:shared.t,...body});assert.equal(init.keepalive,true);return Response.json({data:shared.policy});}
    if((init.method||'GET')==='GET'){shared.gets++;return Response.json({data:shared.policy});}
    shared.connects++;
    assert.equal(init.headers['Content-Type'],'application/sdp');
    const reply=shared.answer?.(shared.connects);if(reply)return reply;
    return new Response('v=0 answer',{status:201,headers:{'X-Haoduoyu-Caption-Session':'2026-12.s'+shared.connects,
      'X-Haoduoyu-Caption-Remaining':String(shared.policy.remaining_seconds),'X-Haoduoyu-Speech-Session':'full'}});
  };
  run(`Object.assign(globalThis,{performance:{now:()=>shared.t-1e6},atob:shared.atob,AudioContext:shared.Audio,RTCPeerConnection:shared.Peer,localStorage:{
      getItem:()=>JSON.stringify(shared.kept),setItem:(_,value)=>{shared.kept=JSON.parse(value)}}});
    Object.assign(window,{AudioContext:shared.Audio,RTCPeerConnection:shared.Peer});fetch=shared.fetch;
    state.me={id:'owner',csrfToken:'x',login:true,recordingScope:'${OWNER}'};shared.source='';setCaptionSource=text=>{shared.source=text};`);
  /** 让时间走，step 毫秒一格。 */
  const pass=async(ms,step=50)=>{
    for(const end=shared.t+ms;shared.t<end;){
      shared.t+=step;
      for(const one of [...shared.timers])while(one.at<=shared.t&&shared.timers.includes(one)){if(one.every)one.at+=one.every;else off(one);one.fn();}
      for(let i=0;i<6;i++)await Promise.resolve();
      await new Promise(resolve=>setImmediate(resolve));
    }
  };
  run('registerCloudCaptions()');
  await pass(50);
  const hide=hidden=>{document.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'));};
  return {...base,window,document,phone,pass,hide,peer:(at=-1)=>shared.peers.at(at),
    of:action=>plain(phone.sent.filter(one=>one.action===action)),commits:peer=>peer.channel.sent.filter(one=>one.type==='input_audio_buffer.commit').length,
    status:(code,error,stop)=>Response.json({error:{code:error||'X'}},{status:code})};
}

test('没开、旧手机、旧网站：不建连接、不要声音；没开时只问一次，连钟都不走',async()=>{
  const off=await setup({policy:{on:false,stop:'off',remaining_seconds:0}});
  off.phone.record('take');await off.pass(60000,250);
  assert.equal(off.shared.gets,1);assert.equal(off.shared.connects,0);assert.equal(off.shared.contexts.length,0);
  assert.equal(off.shared.timers.length,0);assert.deepEqual(off.phone.sent.map(one=>one.action),['watch']);
  off.phone.pause();off.phone.resume();await off.pass(2000);assert.equal(off.shared.gets,1,'同一段录音不再问');
  const old=await setup({cloud:false});
  old.phone.record('take');await old.pass(5000);
  assert.equal(old.shared.gets+old.shared.connects,0);assert.deepEqual(old.phone.sent,[]);
  assert.equal(old.window.__phoneCloudCaptions,undefined);
  const site=await setup();
  site.shared.fetch=async()=>Response.json({error:{code:'NOT_FOUND'}},{status:404});site.run('fetch=shared.fetch');
  site.phone.record('take');await site.pass(60000,250);assert.equal(site.shared.timers.length,0);assert.equal(site.phone.stream,null);
});

test('连得慢：先一直是手机字幕，连上才要声音；云端出字以后同一段不重复，说过的都在',async()=>{
  const {phone,pass,peer,of,shared,commits}=await setup({connectMs:9000});
  phone.record('take');phone.local('大家好',0,true);phone.local('今天讲',30000);
  await pass(8000);assert.equal(phone.stream,null);assert.equal(phone.shown(),'大家好\n今天讲');
  await pass(1500);
  assert.equal(of('start').length,1);assert.equal(phone.shown(),'大家好\n今天讲','换过去时已经出的字留着');
  phone.local('手机听的光线',phone.position+100,true);assert.equal(phone.shown(),'大家好\n今天讲\n手机听的光线');
  await pass(2000);peer().say('光线');await pass(300);
  assert.equal(phone.shown(),'大家好\n今天讲\n光线','同一段声音只留云端的');assert.equal(shared.source,'云端字幕');
  peer().say('从哪里来');await pass(200);assert.equal(phone.shown(),'大家好\n今天讲\n光线从哪里来');
  assert.ok(!phone.draft().includes('手机听的'));
  await pass(15000);assert.ok(commits(peer())>=2,'停顿处自己提交');assert.match(phone.shown(),/^大家好\n今天讲\n第0-1句。\n第0-2句。/);
  assert.equal(phone.draft(),phone.shown());
});

test('说到一半断了：出过的字都在，马上接手机字幕，隔一会儿再连，越隔越久',async()=>{
  const {phone,pass,peer,of,shared}=await setup();
  phone.record('take');await pass(3000);peer().say('前半句');await pass(300);
  await pass(1000);const covered=phone.position; // 云端最多听到这里
  phone.local('旧的重复',phone.stream.base+100);phone.local('断开后面的',covered+20000,true);
  peer().fail();await pass(100);
  assert.equal(phone.stream,null);assert.equal(phone.shown(),'前半句\n断开后面的');assert.equal(shared.source,'云端字幕没连上，先用手机字幕');
  assert.equal(of('stop').at(-1).reason,'P1');
  phone.local('手机接着听',phone.position,true);assert.equal(phone.draft(),'前半句\n断开后面的\n手机接着听');
  assert.equal(shared.connects,1);await pass(3000);assert.equal(shared.connects,2,'两秒后再连');
  shared.answer=()=>Response.json({error:{code:'SPEECH_UPSTREAM_FAILED'}},{status:500});
  peer().fail();const at=shared.t,times=[];
  for(let seen=shared.connects;shared.t<at+400000;){await pass(1000,250);if(shared.connects>seen){seen=shared.connects;times.push(Math.round((shared.t-at)/1000));}}
  const gaps=times.map((time,i)=>time-(times[i-1]||0));
  assert.ok(gaps.every((gap,i)=>!i||gap>=gaps[i-1]-1),'越隔越久 '+gaps);assert.ok(times.length<=7,String(gaps));
  // 网站说钥匙不行、限流：五分钟以后再说。
  const calm=await setup({answer:()=>Response.json({error:{code:'AI_KEYS_UNAVAILABLE'}},{status:503})});
  calm.phone.record('take');await calm.pass(280000,250);assert.equal(calm.shared.connects,1);
});

test('到了上限只停云端；报的时长是累计的；开关在录的时候关掉马上停，打开马上用',async()=>{
  const {phone,pass,peer,shared,window}=await setup({policy:{on:true,stop:null,remaining_seconds:130}});
  phone.record('take');await pass(10000);
  await pass(55000,100);assert.equal(shared.posts.length,1,'一分钟报一次');
  assert.ok(shared.posts[0].seconds>=59&&shared.posts[0].seconds<=61);assert.ok(shared.kept['2026-12.s1']>=50,'手机里也留了一份');
  shared.policy={on:true,stop:null,remaining_seconds:70};await pass(60000,100);
  shared.policy={on:true,stop:'minutes',remaining_seconds:0};await pass(60000,100);
  assert.equal(phone.stream,null);assert.equal(shared.source,'本月云端字幕用满了，先用手机字幕');assert.ok(peer().closed);
  const last=shared.posts.at(-1);assert.ok(shared.posts.every((one,i,all)=>!i||one.seconds>=all[i-1].seconds));
  assert.ok(last.seconds>=130&&last.seconds<=190,String(last.seconds));assert.deepEqual(plain(shared.kept),{},'报完就不留了');
  await pass(60000,250);assert.equal(shared.connects,1);assert.equal(shared.timers.length,0,'停了就不再走钟');
  phone.local('手机照常',phone.position,true);assert.match(phone.shown(),/手机照常$/);
  shared.policy=ON;window.dispatchEvent(new Event('haoduoyu:cloud-captions'));await pass(3000);
  assert.equal(shared.connects,2);assert.ok(phone.stream);
  shared.policy={on:false,stop:'off',remaining_seconds:0};window.dispatchEvent(new Event('haoduoyu:cloud-captions'));await pass(1500);
  assert.equal(phone.stream,null);assert.equal(shared.source,'');
  // 连的时候网站说花费到顶。
  const cap=await setup({answer:()=>Response.json({error:{code:'CAPTIONS_CAP'}},{status:409})});
  cap.phone.record('take');await cap.pass(600000,250);assert.equal(cap.shared.connects,1);assert.equal(cap.shared.source,'OpenAI 到了每月上限，先用手机字幕');
});

test('切到后台、锁屏马上断开不计时；回来接着用；收起录音页十秒后才断',async()=>{
  const {phone,pass,hide,peer,shared}=await setup();
  phone.record('take');await pass(5000);peer().say('一句');await pass(300);
  phone.background();hide(true);await pass(100);
  assert.equal(phone.stream,null);assert.ok(peer().closed);assert.equal(phone.draft(),'一句');
  const posts=shared.posts.length;assert.equal(posts,1);await pass(120000,250);assert.equal(shared.posts.length,posts);assert.equal(shared.timers.filter(one=>!/paintSyncStatus/.test(one.fn)).length,0);
  phone.local('后台听到的',phone.position,true);
  hide(false);phone.back();await pass(3000);assert.equal(shared.connects,2);peer().say('回来了');await pass(300);
  assert.equal(phone.shown(),'一句\n后台听到的\n回来了');
  phone.show(false);await pass(5000);assert.equal(peer().closed,undefined);phone.show(true);await pass(12000);assert.equal(peer().closed,undefined);
  phone.show(false);await pass(12000);assert.ok(peer().closed);phone.show(true);await pass(3000);assert.equal(shared.connects,3);
  // 正在连的时候切走：连好了也不要。
  const slow=await setup({connectMs:5000});
  slow.phone.record('take');await slow.pass(2000);slow.phone.background();slow.hide(true);await slow.pass(10000);
  assert.ok(slow.peer().closed);assert.deepEqual(slow.of('start'),[]);assert.ok(slow.shared.posts.every(one=>one.seconds<=2));
});

test('暂停马上停、继续再连；录完就停；换一段录音重新问一次',async()=>{
  const {phone,pass,peer,shared,of}=await setup();
  phone.record('one');await pass(3000);peer().say('暂停前');await pass(300);
  phone.pause();await pass(100);assert.ok(peer().closed);assert.equal(phone.draft(),'暂停前');assert.deepEqual(of('stop'),[],'手机先停的，不用回话');
  await pass(60000,250);assert.equal(shared.connects,1);
  phone.resume();await pass(3000);assert.equal(shared.connects,2);peer().say('继续后');await pass(300);assert.equal(phone.shown(),'暂停前\n继续后');
  phone.finish();await pass(100);assert.ok(peer().closed);assert.equal(shared.gets,1);await pass(5000);assert.equal(shared.timers.length,0);
  phone.record('two');await pass(3000);assert.equal(shared.gets,2);assert.equal(of('start').at(-1).id,'two');
});

test('50 分钟先连好下一条，在停顿处换过去：手机看着还是同一段，字按先后，旧的断掉',async()=>{
  const {phone,pass,shared,of,commits}=await setup();
  phone.record('take');await pass(49*60000,100);assert.equal(shared.connects,1);
  await pass(3*60000,100);
  assert.equal(shared.connects,2);assert.equal(of('start').length,1);assert.deepEqual(of('stop'),[]);
  const [first,second]=shared.peers;assert.ok(first.closed);assert.equal(second.closed,undefined);assert.ok(commits(second)>3);
  const lines=phone.lines.filter(line=>line.startsWith('第'));
  assert.equal(new Set(lines).size,lines.length);assert.equal(lines.length,first.items+second.items);
  assert.ok(lines.findIndex(line=>line.startsWith('第1-'))===first.items,'新的都排在旧的后面');
  const sessions=new Map();for(const one of shared.posts)sessions.set(one.session,Math.max(sessions.get(one.session)||0,one.seconds));
  assert.equal(sessions.size,2);assert.ok(sessions.get('2026-12.s1')<51*60);
});

test('卡住、没声音、没回应、记不上时长：各自停掉重连，不影响手机',async()=>{
  let app=await setup();
  app.phone.record('take');await app.pass(3000);app.phone.drop=()=>true;await app.pass(6500);
  assert.equal(app.of('stop').at(-1).reason,'no-audio');
  app=await setup();app.phone.record('take');await app.pass(3000);app.phone.stall();await app.pass(1000);
  assert.equal(app.phone.stream,null);await app.pass(3000);assert.equal(app.shared.connects,2);
  app=await setup();app.phone.record('take');await app.pass(3000);app.peer().answering=false;await app.pass(40000);
  assert.equal(app.of('stop')[0].reason,'silent');
  app=await setup();app.phone.record('take');await app.pass(3000);app.shared.frozen=true;await app.pass(8000);
  assert.equal(app.of('stop')[0].reason,'behind','页面跟不上：声音不越积越多');
  app=await setup();app.phone.record('take');await app.pass(3000);
  const fetch=app.shared.fetch;app.run(`fetch=async(url,init)=>{if(url==='${USAGE}')throw new TypeError('x');return shared.fetch(url,init)}`);
  await app.pass(6*60000,100);assert.equal(app.of('stop')[0].reason,'unreported');assert.ok(app.shared.kept['2026-12.s1']>200);void fetch;
});

test('只回「收到了」、每句都失败、每句都是空的：很快换回手机字幕，不让画面停着还计时；没人说话的空句不算',async()=>{
  const name='conversation.item.input_audio_transcription.',failed={type:name+'failed',error:{code:'server_error'}},blank={type:name+'completed',transcript:' '};
  for(const answers of [[],[failed],[blank]]) {
    const {phone,pass,peer,of,shared}=await setup();
    phone.record('take');await pass(3000);peer().say('开头');await pass(300);peer().answers=answers;
    const from=shared.t;while(!of('stop').length&&shared.t<from+60000)await pass(500);
    assert.equal(of('stop')[0]?.reason,'silent',JSON.stringify(answers));assert.ok(shared.t-from<=30000,String(shared.t-from));
    assert.ok(phone.stream===null&&shared.peers[0].closed);
    phone.local('手机接着听',phone.position,true);assert.equal(phone.shown(),'开头\n手机接着听');
  }
  // 中间失败过一句、后面又出字：不停。
  const one=await setup();
  one.phone.record('take');await one.pass(3000);one.peer().answers=[failed];
  for(let i=0;i<4;i++){one.peer().heard({type:'input_audio_buffer.commit'});one.peer().say('有字'+i,'word-'+i);}
  assert.deepEqual(one.of('stop'),[]);assert.ok(one.phone.stream);
  // 课间：偶尔响一下，回来的都是空句，这很正常。
  const rest=await setup();
  rest.phone.pcm=talking(400,5000);rest.phone.record('take');await rest.pass(3000);rest.peer().answers=[blank];
  await rest.pass(120000,100);assert.ok(rest.commits(rest.peer())>5);assert.deepEqual(rest.of('stop'),[]);
});

test('额度用完隔五分钟再连；重新问开关时没等到回答，时长和上限照样看着；没连成的也按接通算时长',async()=>{
  const quota=await setup();
  quota.phone.record('take');await quota.pass(3000);quota.peer().channel.say({type:'error',error:{code:'insufficient_quota'}});await quota.pass(280000,250);
  assert.equal(quota.of('stop')[0].reason,'quota');assert.equal(quota.shared.connects,1);await quota.pass(30000,250);assert.equal(quota.shared.connects,2);
  const stuck=await setup({policy:{on:true,stop:null,remaining_seconds:100}});
  stuck.phone.record('take');await stuck.pass(3000);
  stuck.run(`fetch=(url,init)=>(init?.method||'GET')==='GET'?new Promise(()=>{}):shared.fetch(url,init)`);
  stuck.window.dispatchEvent(new Event('haoduoyu:cloud-captions'));await stuck.pass(65000,250);
  assert.equal(stuck.shared.posts.length,1);assert.ok(stuck.phone.stream);
  const never=await setup({connectMs:null});
  never.phone.record('take');await never.pass(21000,250);assert.deepEqual(never.of('start'),[]);
  assert.ok(never.shared.posts[0].seconds>=18,JSON.stringify(never.shared.posts));
});

test('上次没报完的时长，下次打开补报一次；没有就不发请求',async()=>{
  const {shared}=await setup({keep:{'2026-12.old':47}});
  assert.deepEqual(shared.posts.map(({session,seconds})=>[session,seconds]),[['2026-12.old',47]]);assert.deepEqual(plain(shared.kept),{});
  assert.deepEqual((await setup()).shared.posts,[]);
});

test('API 管理：开关在「实时字幕」那一行，默认没勾；打开后能改小时数，看得到用了多少',()=>{
  const html=(cloud_captions,busy='')=>renderFeatureRows({view:{providers:[],info:[],features:[{id:'realtime',name:'实时字幕',capability:'realtime',live:true,fixed:true,
    custom:false,effort:'',providers:[],choices:[],now:null,cloud_captions}]},models:{},busy},{drafts:{},messages:{},dirty:()=>false});
  const off={on:false,hours:30,used_minutes:0,price_per_minute:0.017};
  assert.match(html(off),/data-f="switch:cloud_captions">长录音用云端字幕[\s\S]*不花钱。[\s\S]*从 OpenAI 账号扣，约 \$1\.02 一小时。先确认/);assert.doesNotMatch(html(off),/ai-hours/);
  assert.match(html({...off,on:true,used_minutes:72}),/checked>[\s\S]*max="300" step="0.5" value="30"[\s\S]*本月已用 1 小时 12 分，还能用 28 小时 48 分（约 \$29\.38）/);
  assert.match(html({...off,on:true,used_minutes:1800}),/is-warn">本月已用 30 小时，已用满/);
  assert.match(html(off,'switch::cloud_captions'),/checked disabled/);
});

// ---- 只管算的那两样 ----
const feed=(turns,pcm,ms,from=0)=>{const acts=[];for(let at=from*16;at<(from+ms)*16;at+=1600){
  const act=turns.hear(Float32Array.from(pcm(at,1600),value=>value/32768));if(act)acts.push([act,at/16-from+100]);}return acts;};
test('提交：停顿处一句一句交，不停地说最多 25 秒，没人说话的清掉',()=>{
  const steady=feed(captionTurns(),talking(3000,800),40000);
  assert.ok(steady.length>=5&&steady.every(([act])=>act==='commit'),JSON.stringify(steady));
  const nonstop=feed(captionTurns(),talking(1e9,0),60000);assert.deepEqual(nonstop,[['commit',25000],['commit',50000]]);
  const silent=()=>new Int16Array(1600);assert.deepEqual(feed(captionTurns(),silent,60000),[['clear',25000],['clear',50000]]);
  const faint=captionTurns();feed(faint,silent,1000);faint.words();assert.equal(feed(faint,silent,10000)[0][0],'commit','出过字的不算没人说话');
  assert.deepEqual(captionBlocks(new Float32Array(3300)).map(block=>block.length),[1600,1600,100]);
});
test('每句只交一次，按先后；提交换了编号不当成两句；等不到定稿用已经出的字',()=>{
  const text=captionText(),a=text.leg(),say=(leg,type,id,more={},now=1000)=>text.apply(leg,{type:type==='committed'?'input_audio_buffer.committed':
    'conversation.item.input_audio_transcription.'+type,item_id:id,...more},now);
  say(a,'delta','x',{delta:'你'});say(a,'delta','x',{delta:'好'});assert.deepEqual(text.take(),{final:[],partial:'你好'});
  say(a,'committed','y');say(a,'delta','z',{delta:'第二'});assert.deepEqual(text.take(),{final:[],partial:'你好第二'});
  say(a,'committed','z');say(a,'completed','z',{transcript:'第二句。'});assert.deepEqual(text.take().final,[],'前一句没定，后一句先等着');
  say(a,'completed','y',{transcript:'你好。\n'});assert.deepEqual(text.take(),{final:['你好。','第二句。'],partial:''});
  assert.equal(say(a,'completed','y',{transcript:'你好。'}),false);assert.deepEqual(text.take(),{final:[],partial:''});
  say(a,'delta','k',{delta:'没定稿'});say(a,'committed','k');assert.equal(text.sweep(15000),false);assert.equal(text.sweep(17000),true);
  assert.deepEqual(text.take().final,['没定稿']);
  say(a,'delta','e',{delta:'出过的'});say(a,'completed','e',{transcript:''});assert.deepEqual(text.take().final,['出过的']);
  const b=text.leg();say(a,'delta','m',{delta:'旧'});say(b,'completed','n',{transcript:'新。'});assert.deepEqual(text.take(),{final:[],partial:'旧新。'});
  text.end(a);assert.deepEqual(text.take(),{final:['旧','新。'],partial:''});
});
