// 与 tests/browser-pwa-press.cjs 使用相同的 playwright-core。只跑本地静态资源，所有请求都由合成数据接管。
const assert = require('node:assert/strict');
const {chromium,devices} = require('playwright-core');
const {response} = require('./browser-pwa-outbox.cjs');

async function check(browser) {
  const page=await browser.newPage({...devices['Pixel 7'],serviceWorkers:'block'});
  page.setDefaultTimeout(7000);
  const errors=[],writes=[],origin='http://127.0.0.1:50123';
  let grant='one',overview,held,offline=false,checks=0,reads=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(path==='/')return route.fulfill({path:'public/index.html'});
    if(/^\/[\w.-]+\.(css|js|webp|svg|webmanifest)$/.test(path))return route.fulfill({path:'public'+path});
    if(!path.startsWith('/api/v1/'))return route.abort();
    const ok=data=>route.fulfill({json:{data}}).catch(()=>{});
    if(req.method()!=='GET'&&/\/buddy\/chat|\/speech\//.test(path)){writes.push(path);return route.abort();}
    if(path.endsWith('/auth/me'))return ok({...response(path,{url:req.url(),headers:req.headers()}),publicBusiness:true});
    if(path.endsWith('/buddy')){
      if(overview)await overview.promise;
      return ok({chat:true,tasks:[],now:new Date().toISOString()});
    }
    if(path.endsWith('/auth/buddy-chat-devices')){
      if(req.headers()['x-buddy-check']==='1')checks++;
      if(offline)return route.abort();
      return ok(grant?{state:'allowed',grant,devices:[{id:'demo',current:true,label:'测试手机'}]}:{state:'none',devices:[]});
    }
    if(path.endsWith('/buddy/chat')){
      reads++;
      if(offline)return route.abort();
      if(!grant){
        if(held)await held.promise;
        return route.fulfill({status:403,json:{error:{code:'CHAT_DEVICE'}}}).catch(()=>{});
      }
      const chat=who=>({epoch:0,messages:[{id:who,role:'buddy',text:'合成记录-'+who+'-'+grant,at:new Date().toISOString()}]});
      const snapshot={device:'allowed',grant,chats:{aya:chat('aya'),erha:chat('erha')},desk:{on:{aya:'all',erha:'all'}},can:{aya:'',erha:''}};
      if(held)await held.promise;
      return ok(snapshot);
    }
    return ok(response(path,{url:req.url(),headers:req.headers()}));
  });
  const log=page.locator('#buddy-chat-log'),draft=page.locator('.buddy-chat-text');
  const leave=async()=>{
    await page.click('#buddy-chat-more');
    await page.click('#buddy-chat-menu [data-nav=settings]');
    await page.locator('#buddy-chat').waitFor({state:'detached'});
  };
  const enter=async()=>{await page.click('.mobile-bar .buddy-entry');await log.waitFor();};
  const locked=async()=>{
    assert.doesNotMatch(await log.textContent(),/合成记录/);
    assert.ok(await page.locator('#buddy-chat-form').isHidden());
    for(const selector of ['.buddy-chat-mic','.buddy-chat-send'])assert.ok(await page.locator(selector).isDisabled());
    await page.evaluate(()=>document.querySelector('#buddy-chat-form').requestSubmit());
    assert.deepEqual(writes,[]);
  };
  try {
    await page.goto(origin+'/?page=buddy');
    await log.getByText('合成记录-aya-one').waitFor();
    await draft.fill('阿雅草稿');await page.click('#buddy-chat-tab-erha');await draft.fill('二哈草稿');
    await leave();overview=Promise.withResolvers();held=Promise.withResolvers();
    await enter();await locked();held.resolve();held=null;
    await log.getByText('合成记录-erha-one').waitFor();assert.equal(await draft.inputValue(),'二哈草稿');
    await page.click('#buddy-chat-tab-aya');assert.equal(await draft.inputValue(),'阿雅草稿');
    await leave();offline=true;await enter();await log.getByText('重新读取').waitFor();await locked();
    await leave();offline=false;await enter();await log.getByText('合成记录-aya-one').waitFor();
    assert.equal(await draft.inputValue(),'阿雅草稿');
    // 只有聊天快照卡住。离开超过一次复核间隔，撤销后再回来，设备接口仍能独立收起聊天。
    await leave();overview.resolve();overview=null;await page.waitForTimeout(2400);
    grant=null;held=Promise.withResolvers();const lastCheck=checks,lastRead=reads;
    await enter();await locked();
    await log.getByText('开通这台设备',{exact:true}).waitFor({timeout:3000});
    assert.ok(checks>lastCheck&&reads>lastRead);await page.waitForTimeout(1600);await locked();
    held.resolve();held=null;grant='one';await leave();await enter();
    await log.getByText('合成记录-aya-one').waitFor();assert.equal(await draft.inputValue(),'阿雅草稿');
    // 概览和这次聊天快照都卡住，设备复核仍能关掉本次读取，迟到的旧快照不能把聊天打开。
    await leave();overview=Promise.withResolvers();held=Promise.withResolvers();const before=checks;
    await enter();await locked();grant=null;
    await log.getByText('开通这台设备',{exact:true}).waitFor({timeout:3000});
    assert.ok(checks>before);held.resolve();held=null;await page.waitForTimeout(200);await locked();
    grant='two';await leave();await enter();await log.getByText('合成记录-aya-two').waitFor();
    // 原复现：离开超过一个复核周期，另一端撤销，返回时只有概览卡死。
    await leave();await page.waitForTimeout(2400);grant=null;
    const last=reads;await enter();await locked();await page.waitForTimeout(3500);
    assert.ok(reads>last);await locked();assert.deepEqual(errors,[]);
  } finally {
    overview?.resolve();held?.resolve();await page.close();
  }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM,args:['--disable-gpu','--disable-dev-shm-usage']});
  try {await check(browser);console.log('返回鱼搭子、切换助手、断网草稿、概览与快照挂起、撤销和迟到响应均通过');}
  finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
