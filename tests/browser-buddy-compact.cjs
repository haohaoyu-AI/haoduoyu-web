// Compact companion states on the actual bundle, with isolated synthetic replies.
const assert = require('node:assert/strict');
const {mkdirSync} = require('node:fs');
const {join} = require('node:path');
const {chromium} = require('playwright-core');
const {response} = require('./browser-pwa-outbox.cjs');

async function check(browser, width, height) {
  const origin = 'http://127.0.0.1:50124';
  const page = await browser.newPage({viewport:{width,height},serviceWorkers:'block'});
  page.setDefaultTimeout(7000);
  const errors = [], writes = [];
  let pose = 0, stale = false;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/') return route.fulfill({path:'public/index.html'});
    if (/^\/[\w.-]+\.(css|js|webp|svg|webmanifest)$/.test(path)) return route.fulfill({path:'public'+path});
    if (!path.startsWith('/api/v1/')) return route.abort();
    if (req.method() !== 'GET') { writes.push(path); return route.abort(); }
    const ok = data => route.fulfill({json:{data}});
    if (path.endsWith('/buddy')) return ok({chat:true,tasks:[],now:new Date().toISOString(),signal:{
      at:new Date(Date.now()-(stale?600000:0)).toISOString(),desk:'ok',
      aya:{on:true,busy:Boolean(pose&1),kind:'digest'},erha:{on:true,busy:Boolean(pose&2),kind:'writing'}
    }});
    if (path.endsWith('/auth/buddy-chat-devices')) return ok({state:'allowed',grant:'synthetic',devices:[]});
    if (path.endsWith('/buddy/chat')) return ok({device:'allowed',grant:'synthetic',
      chats:Object.fromEntries(['aya','erha'].map(who=>[who,{epoch:0,messages:[{
        id:who,role:'buddy',text:'合成对话，用于检查紧凑角色状态。',at:new Date().toISOString()
      }]}])),desk:{on:{aya:'all',erha:'all'}},can:{aya:'',erha:''}});
    return ok(response(path,{url:req.url(),headers:req.headers()}));
  });
  try {
    for (pose=0;pose<4;pose++) {
      await page.goto(origin+'/?page=buddy');
      await page.locator(`.buddy-hero-compact[data-pose="${pose}"][data-known="true"]`).waitFor();
      await page.locator('.buddy-chat-text:not([readonly])').waitFor();
      const hero = page.locator('.buddy-hero-compact');
      assert.ok((await hero.boundingBox()).height <= 90);
      await page.waitForFunction(p=>getComputedStyle(document.querySelector(`.buddy-hero-compact [data-pose-img="${p}"]`)).opacity==='1',pose);
      assert.equal(await hero.locator('.buddy-person[data-who=aya]').getAttribute('data-state'),pose&1?'busy':'idle');
      assert.equal(await hero.locator('.buddy-person[data-who=erha]').getAttribute('data-state'),pose&2?'busy':'idle');
      assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'));
      const send = await page.locator('.buddy-chat-send').boundingBox();
      assert.ok(send && send.y >= 0 && send.y+send.height <= height,{width,height,send});
      await page.locator('.buddy-chat-text').fill('尚未发送的合成草稿');
      await page.locator('#buddy-chat-tab-erha').click();
      await page.locator('#buddy-chat-tab-aya').click();
      assert.equal(await page.locator('.buddy-chat-text').inputValue(),'尚未发送的合成草稿');
      const folder = process.env.BUG_SCREENSHOT_DIR;
      if (folder) { mkdirSync(folder,{recursive:true}); await page.screenshot({path:join(folder,`buddy-${width}-${pose}.png`),animations:'disabled'}); }
    }
    stale = true;
    await page.reload();
    await page.locator('.buddy-hero-compact[data-known="false"]').waitFor();
    await page.waitForFunction(()=>document.querySelector('.buddy-pair')?.textContent.includes('无信号'));
    assert.match(await page.locator('.buddy-pair').textContent(),/无信号/);
    assert.equal(await page.locator('.buddy-zzz').evaluate(el=>getComputedStyle(el).opacity),'0');
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,[]);
  } finally { await page.close(); }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',headless:true,args:['--disable-dev-shm-usage']});
  try { for (const [w,h] of [[390,844],[1280,800],[900,600]]) await check(browser,w,h); }
  finally { await browser.close(); }
  console.log('四种角色动画、过期信号、输入草稿和三种窗口尺寸通过');
})().catch(error=>{console.error(error);process.exitCode=1;});
