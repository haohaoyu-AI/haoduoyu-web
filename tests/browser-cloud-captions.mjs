// 云端字幕走一遍真浏览器：真的 Web Audio 和 WebRTC，另一头是同一页里的第二个连接，量收到的声音。假手机见 helpers/fake-caption-app.mjs。
// 不连外网、不用真钥匙。先 node scripts/build.mjs，再 node tests/browser-cloud-captions.mjs；截图放在 SHOTS 指的目录。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {fakeCaptionApp,talking} from './helpers/fake-caption-app.mjs';
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT||'playwright');
const root=fileURLToPath(new URL('../',import.meta.url)),shots=process.env.SHOTS||'';
const server=spawn(process.env.NODE24||process.execPath,['tests/heart-dialogue-browser-server.mjs','--captions'],{cwd:root,stdio:['ignore','pipe','inherit']});
const {origin}=await new Promise(resolve=>{let text='';server.stdout.on('data',data=>{text+=data;if(text.includes('\n'))resolve(JSON.parse(text.split('\n')[0]));});});

/** 页面里的假 OpenAI：真的接通、真的收声音，每次提交回一句定稿；说话时先出几个字。 */
function fakeOpenAi() {
  window.openai={peers:[],rtc:0};
  const plainFetch=window.fetch.bind(window);
  window.fetch=async(url,init)=>{
    if(String(url)!=='/api/v1/speech/captions'||init?.method!=='POST')return plainFetch(url,init);
    openai.rtc++;
    const reply=await plainFetch(url,init);
    if(reply.status!==201)return reply;
    const peer=new RTCPeerConnection(),mine={peer,commits:0,clears:0,loud:0,quiet:0,mute:false,item:0};
    openai.peers.push(mine);
    peer.ondatachannel=({channel})=>{
      mine.channel=channel;
      mine.say=(type,more)=>channel.readyState==='open'&&channel.send(JSON.stringify({type,item_id:'i'+mine.item,...more}));
      channel.onmessage=({data})=>{
        const event=JSON.parse(data);
        if(event.type==='input_audio_buffer.clear')mine.clears++;
        if(event.type!=='input_audio_buffer.commit')return;
        mine.commits++;mine.say('input_audio_buffer.committed');
        mine.say('conversation.item.input_audio_transcription.completed',{transcript:`这是云端听到的第 ${mine.commits} 句，光线从侧面来。`});mine.item++;
      };
    };
    peer.ontrack=({streams:[stream]})=>{
      const context=mine.context=new AudioContext(),meter=context.createAnalyser(),data=new Float32Array(2048),sink=new Audio();
      sink.muted=true;sink.srcObject=stream;void sink.play().catch(()=>{});
      context.createMediaStreamSource(stream).connect(meter);
      mine.timer=setInterval(()=>{meter.getFloatTimeDomainData(data);const level=Math.sqrt(data.reduce((sum,x)=>sum+x*x,0)/data.length);
        if(level>0.02){mine.loud++;if(mine.loud%5===0&&!mine.mute)mine.say('conversation.item.input_audio_transcription.delta',{delta:'光线'});}else mine.quiet++;},100);
    };
    await peer.setRemoteDescription({type:'offer',sdp:init.body});
    await peer.setLocalDescription(await peer.createAnswer());
    for(let i=0;i<50&&!/a=candidate/.test(peer.localDescription.sdp);i++)await new Promise(resolve=>setTimeout(resolve,50));
    return new Response(peer.localDescription.sdp,{status:201,headers:reply.headers});
  };
}
/** 照安卓 shell-recorder.js 画出录音页（样式摘自那里），字由假手机给。 */
function drawRecorder() {
  document.getElementById('phone-pause')?.remove();
  const bar=document.createElement('div');bar.id='phone-pause';bar.className='card';
  bar.style.cssText='position:fixed;z-index:9999;inset:0;box-sizing:border-box;display:flex;flex-direction:column;gap:14px;padding:18px 20px calc(22px + env(safe-area-inset-bottom));border-radius:0;background:var(--bg,#fffcf6);color:var(--text,#282725);text-align:center';
  bar.innerHTML='<header style="display:flex;align-items:center;justify-content:space-between"><button class="btn">收起</button><b>新录音</b><button class="btn">收起文字</button></header>'+
    '<div style="flex:1;min-height:0;overflow:hidden"><div id="phone-words" style="height:100%;max-height:40vh;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;text-align:left;font-size:19px;line-height:1.85"></div></div>'+
    '<div id="phone-level" style="height:20px"></div><strong style="font:500 42px/1.1 monospace">00:12</strong><span style="font-size:13px">可锁屏录音</span>'+
    '<div style="display:flex;justify-content:space-between;align-items:center"><button class="btn">取消</button><button class="btn" style="border-radius:50%;width:68px;height:68px;background:#c64e2a;color:white">暂停</button><button class="btn">完成</button></div>';
  document.body.append(bar);
  clearInterval(window.painter);
  window.painter=setInterval(()=>{const words=document.getElementById('phone-words'),text=phone.shown();if(words&&words.textContent!==text)words.textContent=text;},80);
}
const browser=await chromium.launch({args:['--autoplay-policy=no-user-gesture-required','--disable-features=WebRtcHideLocalIpsWithMdns',
  '--allow-loopback-in-peer-connection']}),errors=[];
const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block',locale:'zh-CN',timezoneId:'Asia/Shanghai'});
await context.route('**/*',route=>route.request().url().startsWith(origin+'/')||route.request().url().startsWith('blob:')?route.continue():route.abort());
// 和 shell-recorder.js 里的一样：现在登录的是谁。
const recordingOwner=()=>{try{const me=JSON.parse(localStorage.getItem('haoduoyu.session.v1'))?.me;return me?.login===true?me.recordingScope:'';}catch{return '';}};
await context.addInitScript(`if(window===top){window.__recordingOwner=${recordingOwner};(${fakeOpenAi})();window.phone=(${fakeCaptionApp})(window,{setInterval:(f,ms)=>setInterval(f,ms),clearInterval:id=>clearInterval(id)},
  {cloud:!location.search.includes('oldapp')});phone.pcm=(${talking})(3000,800);}`);
const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(String(error)));
const asked=[];page.on('request',request=>{if(/speech/.test(request.url()))asked.push(request.method()+' '+new URL(request.url()).pathname);});
const shot=name=>shots?page.screenshot({path:`${shots}/${name}.png`}):null;
const until=(check,timeout=15000)=>page.waitForFunction(check,null,{timeout});
const settings=async()=>{await page.goto(origin+'/?page=settings&tab=ai');await page.click('[data-ai-feature-fold="realtime"] > summary');await page.waitForSelector('[data-ai-switch="cloud_captions"]');};
try {
  await page.goto(origin+'/?page=todos');
  await page.fill('#username','synthetic-admin');await page.fill('#password','Integration-only-password-2026!');
  await page.click('#login-form button[type=submit]');await page.waitForSelector('.shell[data-user]');
  // 没开：只问一次，什么都不连。
  await until(()=>Boolean(window.__recordingOwner()));
  await page.evaluate(()=>phone.record('off-take'));await page.waitForTimeout(2500);
  assert.deepEqual(asked,['GET /api/v1/speech/captions']);assert.equal(await page.evaluate(()=>openai.rtc),0);
  await page.evaluate(()=>phone.finish());
  await settings();await page.locator('[data-ai-switch="cloud_captions"]').scrollIntoViewIfNeeded();await shot('captions-off');
  await page.click('[data-ai-switch="cloud_captions"]');await page.waitForSelector('[data-ai-hours]');
  await page.fill('[data-ai-hours]','0');await page.press('[data-ai-hours]','Tab');await page.getByText('请填 1 到 300 小时').waitFor();
  await page.fill('[data-ai-hours]','20');await page.press('[data-ai-hours]','Tab');await page.getByText('还能用 20 小时').waitFor();
  await page.locator('[data-ai-hours]').scrollIntoViewIfNeeded();await shot('captions-on');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);

  await page.goto(origin+'/?page=todos');await page.waitForSelector('.shell[data-user]');await page.waitForTimeout(500);
  await page.evaluate(drawRecorder);
  await page.evaluate(()=>{phone.record('11111111-1111-4111-8111-111111111111');phone.local('手机先听到的一句',0,true);});
  await until(()=>phone.stream);await until(()=>phone.stream?.shown);
  assert.match(await page.evaluate(()=>phone.shown()),/^手机先听到的一句\n光线/);
  await until(()=>openai.peers[0].commits>=2,20000);await page.waitForTimeout(400);await shot('captions-live');
  const live=await page.evaluate(()=>({loud:openai.peers[0].loud,quiet:openai.peers[0].quiet,source:document.querySelector('.live-cap-source').textContent,text:phone.shown(),
    words:document.getElementById('phone-words').textContent}));
  assert.ok(live.loud>30&&live.quiet>8,'声音真的送到了，停顿也在 '+JSON.stringify(live));assert.equal(live.source,'云端字幕');
  assert.match(live.text,/第 1 句[\s\S]*第 2 句/);assert.equal(live.text.match(/第 1 句/g).length,1);

  // 说到一半断开：手机字幕马上接上，过两秒重连。
  await page.evaluate(()=>{phone.local('断开后手机听的',phone.position+1e6);openai.peers[0].channel.close();});
  await until(()=>!phone.stream);await page.waitForTimeout(150);await shot('captions-dropped');
  assert.match(await page.evaluate(()=>phone.shown()),/断开后手机听的$/);
  await until(()=>openai.peers.length===2&&phone.stream?.shown);
  assert.match(await page.evaluate(()=>phone.shown()),/断开后手机听的\n/);

  // 暂停、继续；切后台、回来。
  await page.evaluate(()=>phone.pause());await until(()=>openai.peers[1].channel.readyState==='closed');
  await page.waitForTimeout(3000);assert.equal(await page.evaluate(()=>openai.peers.length),2);
  await page.evaluate(()=>phone.resume());await until(()=>openai.peers.length===3&&phone.stream?.shown);
  await page.evaluate(()=>{phone.background();Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  await until(()=>openai.peers[2].channel.readyState==='closed');await page.waitForTimeout(3000);assert.equal(await page.evaluate(()=>openai.peers.length),3);
  await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));phone.back();});
  await until(()=>openai.peers.length===4&&phone.stream?.shown);

  // 用了的时长记到网站；上限改小、再打开设置看得到。
  await page.evaluate(()=>phone.finish());await page.waitForTimeout(800);
  const kept=await page.evaluate(()=>JSON.parse(localStorage.getItem('haoduoyu:caption-seconds')||'{}'));assert.deepEqual(kept,{});
  assert.equal(asked.filter(one=>one==='POST /api/v1/speech/captions/usage').length,4,'四条连接各报一次');
  await settings();assert.match(await page.locator('[data-ai-feature-row="realtime"]').innerText(),/本月已用 1 分钟/);

  // 旧手机：一个请求都没有。
  const before=asked.length;await page.goto(origin+'/?page=todos&oldapp=1');await page.waitForSelector('.shell[data-user]');await page.waitForTimeout(500);
  await page.evaluate(()=>phone.record('22222222-2222-4222-8222-222222222222'));await page.waitForTimeout(2000);
  assert.equal(asked.length,before);assert.deepEqual(await page.evaluate(()=>phone.sent),[]);
  assert.deepEqual(errors,[]);
  console.log('云端字幕走查通过',JSON.stringify({loud:live.loud,quiet:live.quiet}));
}catch(error) {
  await shot('captions-failed');
  console.log('状态',JSON.stringify(await page.evaluate(()=>({sent:phone.sent.slice(-6),peers:openai.peers.map(one=>[one.commits,one.loud,one.channel?.readyState]),shown:phone.shown()})).catch(()=>null)),errors);
  throw error;
}finally{await browser.close();server.kill();}
