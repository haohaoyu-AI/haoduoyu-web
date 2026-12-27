// 实际前端包，静态资源来自本地，设备、语音、书房和所有接口均为合成样本。
const assert = require('node:assert/strict');
const {mkdirSync} = require('node:fs');
const {join} = require('node:path');
const {chromium} = require('playwright-core');
const {response} = require('./browser-pwa-outbox.cjs');

const folder = process.env.BUG_SCREENSHOT_DIR;
async function shot(page, name, clip) {
  if (!folder) return;
  mkdirSync(folder,{recursive:true});
  await page.screenshot({path:join(folder,name+'.png'),animations:'disabled',clip});
}
async function layout(page) {
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const boxes = await page.evaluate(()=>{
    const rect = selector => {
      const node=document.querySelector(selector), {x,y,right,bottom,width,height}=node.getBoundingClientRect();
      const hit = document.elementFromPoint(x+width/2,y+height/2);
      return {x,y,right,bottom,width,height,hit:node.contains(hit),overflow:node.scrollWidth-node.clientWidth};
    };
    const top = ['.buddy-chat-head .site-back','#buddy-chat-tab-aya','#buddy-chat-tab-erha','#buddy-direct-select','#buddy-chat-more'].map(rect);
    return {top,head:rect('.buddy-chat-head'),log:rect('#buddy-chat-log'),send:rect('.buddy-chat-send'),input:rect('.buddy-chat-text'),
      direct:rect('#buddy-direct > label > span'),nav:rect('.mobile-nav'),form:rect('#buddy-chat-form'),mic:rect('.buddy-chat-mic'),
      max:visualViewport.height+visualViewport.offsetTop,wide:document.documentElement.scrollWidth-innerWidth,scroll:scrollY};
  });
  const {top,head,log,send,input,direct,nav,form,mic,max,wide,scroll}=boxes, label=JSON.stringify(boxes);
  assert.ok(!wide && !scroll && head.height <= 64 && head.overflow <= 1 && direct.overflow <= 1,label);
  for(const [index,box] of top.entries()) {
    assert.ok(box.hit && box.height>=34 && box.y>=head.y && box.bottom<=head.bottom,label);
    if(index)assert.ok(box.x>=top[index-1].right,label);
  }
  assert.ok(send.hit && mic.hit && input.hit && send.bottom<=max && form.overflow<=1,label);
  assert.ok(!nav.height || form.bottom<=nav.y+1,label);
  assert.ok(log.y>=head.bottom && log.height>=36 && log.bottom<=input.y,label);
  assert.equal(await page.locator('.buddy-hero,.mobile-bar:visible,#page-header:visible,.buddy-entry:visible').count(),0);
  assert.equal(await page.locator('.site-back:visible').count(),1);
  return boxes;
}
async function check(browser, app) {
  const origin='http://127.0.0.1:50124', width=app?390:1280, height=app?844:800;
  const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce',hasTouch:app,isMobile:app,serviceWorkers:'block'});
  page.setDefaultTimeout(9000);
  const errors=[], writes=[];
  let pose=0, stale=false, login=true, opened=true, agents={}, voice=0, reads=0;
  await page.addInitScript(app=>{
    if(app) {
      window.HaoduoyuApp={version:'synthetic'};
      Object.defineProperty(AbortSignal,'any',{value:undefined});
    } else {
      window.__haoduoyuDesktopVersion=1;
      window.chrome.webview={postMessage() {},addEventListener() {}};
    }
    window.mics=0;
    navigator.mediaDevices.getUserMedia=async()=>{
      window.mics++;
      const track={stop(){window.mics--;}};
      return {getTracks:()=>[track]};
    };
    window.MediaRecorder=class {
      static isTypeSupported(){return true;}
      start(){this.state='recording';}
      stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['fake'])});this.onstop?.();}
    };
  },app);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), path=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(path==='/')return route.fulfill({path:'public/index.html'});
    if(/^\/[\w.-]+\.(css|js|webp|svg|webmanifest)$/.test(path))return route.fulfill({path:'public'+path});
    if(path==='/reading/')return route.fulfill({contentType:'text/html',body:'<div id="reading-app"><button id="return-home">返回工作台</button></div>'});
    if(path==='/reading/app.js')return route.fulfill({contentType:'application/javascript',
      body:'export function mountReading(){return {back:()=>false,destroy(){}}}'});
    if(path==='/reading/style.css')return route.fulfill({contentType:'text/css',body:''});
    if(!path.startsWith('/api/v1/'))return route.abort();
    const ok=data=>route.fulfill({json:{data}}).catch(()=>{});
    if(path.endsWith('/speech/transcribe') && req.method()==='POST'){
      voice++;assert.equal(req.postData(),'fake');assert.equal(req.headers()['x-buddy-grant'],'synthetic');
      return ok({text:'周五下午有空。'});
    }
    if(req.method()!=='GET'){writes.push(path);return route.abort();}
    const now=new Date().toISOString();
    if(path.endsWith('/auth/me'))return ok({...response(path,{url:req.url(),headers:req.headers()}),login});
    if(path.endsWith('/focus/current'))return ok({session:{id:'demo',status:'running',focused_seconds:80,planned_seconds:1500,started_at:now}});
    if(path.endsWith('/buddy'))return ok({chat:opened,now,tasks:[{id:'one',who:'二哈',created_at:now,date:now.slice(0,10),
      text:'二哈，选三个选题\n【二哈已接单 · 在等你批准】'}],signal:{
      at:new Date(Date.now()-(stale?600000:0)).toISOString(),desk:'ok',
      aya:{on:true,busy:Boolean(pose&1),kind:'digest'},erha:{on:true,busy:Boolean(pose&2),kind:'writing'}
    }});
    if(path.endsWith('/auth/ayah-devices'))return ok({state:'allowed'});
    if(path.endsWith('/auth/buddy-chat-devices'))return ok({state:'allowed',grant:'synthetic',devices:[{current:true}]});
    if(path.endsWith('/buddy/chat')) {
      reads++;
      const lines=[
        '周末想出去走走。','想逛热闹的街区，还是找个安静的地方？',
        '想找个安静的地方看书。','那就去湖边吧。早上沿湖走一圈，再找个能晒到太阳的长椅。',
        '带哪本书呢？','带你上次读到一半的散文集怎么样？篇幅短，走累了就能读一篇。',
        '好，再带个小本子。','可以画一画水边的树，或者记几句当天听见的话。',
        '要是下雨呢？','可以去图书馆，挑个靠窗的座位。下雨也能看见湖面。',
        '我想中午前回来。','九点出门，散步半小时，看一小时书，再慢慢走回来。十一点半前能到家。',
        '帮我列个随身清单。','散文集、小本子、笔、水杯和折叠伞。出门前再看一眼天气。',
        '还有相机，想拍几张照片。','那就带上相机和备用电池。湖边风大，记得多带件外套。'
      ];
      const chat=who=>({epoch:0,messages:lines.map((text,i)=>({id:who+i,role:i%2?'buddy':'me',state:'done',kind:'say',
        text,at:new Date(Date.now()-(lines.length-i)*60000).toISOString()}))});
      return ok({device:'allowed',grant:'synthetic',agents,chats:{aya:chat('aya'),erha:chat('erha')},
        desk:{on:{aya:'all',erha:'all'},slots:{aya:[0],erha:[0,1]}},can:{aya:'',erha:''}});
    }
    return ok(response(path,{url:req.url(),headers:req.headers()}));
  });
  const input=page.locator('.buddy-chat-text:not([readonly])'), more=page.locator('#buddy-chat-more'), menu=page.locator('#buddy-chat-menu');
  const back=()=>page.evaluate(()=>window.__haoduoyuBack());
  const close=async()=>{await back();await page.locator('#overlay .modal').waitFor({state:'detached'});};
  const ready=async()=>{await input.waitFor();await page.locator('.buddy-chat-more-dot').waitFor();};
  const entry=page.locator(app?'.mobile-bar .buddy-entry':'#page-header .buddy-entry');
  try {
    await page.goto(origin+'/?page=settings&tab=todo');
    await entry.click();await ready();
    assert.equal(await page.locator('#buddy-model-select').count(),0);
    await page.locator('.buddy-model-retry').filter({hasText:'暂无可切换模型'}).waitFor();
    await input.fill('还没发出的草稿');
    await page.locator('#buddy-chat-tab-erha').click();
    await page.locator('#buddy-chat-tab-aya').click();
    assert.equal(await input.inputValue(),'还没发出的草稿');
    const windows=app?[[390,844],[320,640],[360,720],[412,915],[667,375],[844,390]]:[[1280,800],[900,600],[768,600],[767,600]];
    for(const [w,h] of windows) {
      await page.setViewportSize({width:w,height:h});
      const {log}=await layout(page);
      assert.ok(log.height>=h-265,JSON.stringify({w,h,log}));
      await shot(page,'buddy-'+w);
    }
    await page.setViewportSize({width,height});
    await more.click();await menu.locator('.focus-chip b').waitFor();
    assert.equal(await menu.locator('#buddy-chat-new').count(),0);
    assert.match(await menu.textContent(),/1 件待确认/);
    await shot(page,'more-'+width);
    await menu.locator('.focus-chip').click();await page.locator('#focus-panel .focus-now-clock').waitFor();
    assert.ok(await menu.isHidden());await close();
    await more.click();await menu.locator('.reading-entry').click();
    await page.locator('dialog.reading-room #return-home').waitFor();
    assert.ok(await menu.isHidden());await back();await page.locator('dialog.reading-room').waitFor({state:'detached'});
    await more.click();await menu.locator('[data-action=buddy-chat-tasks]').click();
    await page.locator('#buddy-tasks-modal .buddy-row-head').click();await page.locator('.buddy-back').waitFor();
    await page.locator('.buddy-modal-ask summary').click();await page.locator('#buddy-ask-form .buddy-text:enabled').waitFor();
    await close();
    if(app) {
      await more.click();
      for(const item of ['review','ai-reports','settings'])assert.ok(await menu.locator('[data-nav='+item+']').isVisible());
      await menu.locator('[data-action=site-search]').click();await page.locator('#gs-input').waitFor();await close();
    }
    await more.click();await page.keyboard.press('Escape');assert.ok(await menu.isHidden());
    await more.click();await back();assert.ok(await menu.isHidden());await ready();
    await more.click();await page.goBack();await menu.waitFor({state:'hidden'});await page.waitForURL('**/*page=buddy*');
    await page.locator('.buddy-chat-head .site-back').click();await entry.waitFor();
    assert.match(page.url(),/page=settings/);
    assert.ok(await page.locator(app?'.mobile-bar .reading-entry':'#page-header h1').isVisible());
    await entry.click();await ready();assert.equal(await input.inputValue(),'还没发出的草稿');
    if(app) {
      await input.fill('随身清单\n散文集\n小本子和笔\n折叠伞\n水杯\n相机和备用电池\n外套');
      for (const [w,h,visible] of [[390,844,336],[844,390,240]]) {
        await page.setViewportSize({width:w,height:h});
        await page.evaluate(value=>{
          Object.defineProperty(visualViewport,'height',{configurable:true,value});
          visualViewport.dispatchEvent(new Event('resize'));
        },visible);
        const small=await layout(page);assert.equal(small.nav.height,0);
        const caret=await input.evaluate(el=>({scroll:el.scrollTop,max:el.scrollHeight-el.clientHeight,end:el.selectionStart===el.value.length}));
        assert.ok(caret.max>0 && caret.end && Math.abs(caret.scroll-caret.max)<=1,JSON.stringify(caret));
        assert.ok(await page.locator('#buddy-chat-log').evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<=1));
        await shot(page,'keyboard-'+w,{x:0,y:0,width:w,height:visible});
        await page.evaluate(()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'));});
      }
      await page.setViewportSize({width:844,height:240});await layout(page);
      await page.setViewportSize({width:320,height:560});
      await input.fill('我想说，');
      await page.locator('.buddy-chat-mic').tap();
      await page.locator('#buddy-chat-rec-time').waitFor();
      await shot(page,'recording-320');
      await page.locator('[data-action=buddy-chat-voice-cancel]').tap();
      assert.equal(await input.inputValue(),'我想说，');assert.equal(voice,0);
      await page.locator('.buddy-chat-mic').tap();await page.locator('#buddy-chat-rec-time').waitFor();
      await back();await entry.waitFor();await page.waitForFunction(()=>window.mics===0);
      await entry.click();await ready();
      assert.equal(await input.inputValue(),'我想说，');assert.equal(voice,0);
      await page.locator('.buddy-chat-mic').tap();await page.locator('[data-action=buddy-chat-voice-done]').tap();
      await page.locator('.buddy-chat-heard').waitFor();assert.equal(voice,1);
      assert.equal(await input.inputValue(),'我想说，周五下午有空。');
      assert.equal(await page.evaluate(()=>window.mics),0);
      await layout(page);
      await page.setViewportSize({width,height});
      await page.evaluate(()=>localStorage.setItem('haoduoyu.skin','night'));
    }
    for(pose=0;pose<4;pose++){
      await page.reload();await ready();
      for(const [person,bit,word] of [['aya',1,'整理中'],['erha',2,'写作中']]){
        const tab=page.locator('#buddy-chat-tab-'+person);
        assert.equal(await tab.getAttribute('data-state'),pose&bit?'busy':'idle');
        assert.equal(await tab.locator('small').textContent(),pose&bit?word:'休息中');
      }
      if(pose===1)await shot(page,'status-'+width);
    }
    stale=true;await page.reload();await ready();
    assert.equal(await page.locator('.buddy-chat-tab[data-state=nosignal] small').count(),2);
    await more.click();assert.match(await menu.textContent(),/没有报状态/);await more.click();
    await page.locator('.buddy-model-retry').click();
    await page.locator('#toasts').getByText(/暂时没有可切换的模型/).waitFor();
    const count=reads, draft=await input.inputValue();
    agents={'agent-aya':{'cli-opus':['high']}};
    await page.locator('.buddy-model-retry').click();
    await page.locator('#buddy-model [data-who="agent-aya"]').waitFor();
    await layout(page);
    assert.ok(reads>count);assert.equal(await input.inputValue(),draft);
    assert.equal(await page.locator('#buddy-chat-form').getAttribute('data-who'),'aya');
    assert.equal(await page.locator('#buddy-chat-tab-aya').getAttribute('aria-selected'),'true');
    assert.equal(await page.locator('#buddy-model-select').count(),0);
    if(app) {
      await page.setViewportSize({width:320,height:640});await page.reload();await ready();
      await layout(page);
      await shot(page,'model-offer-320');
    }
    const before=reads;
    opened=false;await page.evaluate(()=>localStorage.removeItem('hdy-buddy-chat-on'));
    await page.reload();await page.locator('#fish-buddy[data-chat=false] .buddy-hero').waitFor();
    await page.locator('#buddy-ask-form .buddy-text:enabled').waitFor();
    assert.equal(await page.locator('#buddy-chat').count(),0);
    assert.equal(reads,before);
    login=false;
    await page.reload();await page.locator('.shell').waitFor();
    assert.equal(await page.locator('#fish-buddy,.buddy-entry,.reading-entry').count(),0);
    assert.equal(reads,before);
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,[]);
  } finally { await page.close(); }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',headless:true,args:['--disable-dev-shm-usage']});
  try { for (const app of [true,false]) await check(browser,app); }
  finally { await browser.close(); }
  console.log('单排聊天、状态、键盘、录音、菜单、返回与模型能力复核通过');
})().catch(error=>{console.error(error);process.exitCode=1;});
