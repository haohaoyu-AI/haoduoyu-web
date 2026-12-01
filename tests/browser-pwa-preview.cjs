// Run from the checked-out candidate source. Version URLs use the live Worker's bindings.
const {chromium,devices} = require('playwright-core');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {hold,verifyPressed,hash} = require('./pwa-press-probe.cjs');

async function inspect() {
  const id = process.env.UPLOADED_VERSION;
  assert.match(id||'',/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  const subdomain = process.env.CLOUDFLARE_WORKERS_SUBDOMAIN;
  assert.match(subdomain||'',/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
  const origin = 'https://'+id.slice(0,8)+'-haoduoyu-prod.'+subdomain+'.workers.dev';
  const expected = /name="haoduoyu-shell-version" content="([a-f0-9]{64})"/.exec(readFileSync('public/index.html','utf8'))[1];
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({...devices['Pixel 7'],serviceWorkers:'block',acceptDownloads:false});
    await context.routeWebSocket('**/*',socket=>socket.close());
    await context.route('**/*',async route=>{
      const req=route.request();
      if (new URL(req.url()).origin!==origin || !['GET','HEAD'].includes(req.method())) return route.abort();
      const response=await route.fetch({maxRedirects:0});
      if (response.status()>=300 && response.status()<400) return route.abort();
      return route.fulfill({response});
    });
    const page=await context.newPage(), assets=new Map();
    page.on('response',r=>assets.set(new URL(r.url()).pathname,r));
    assert.equal((await page.goto(origin+'/?page=todos')).status(),200);
    const nav=page.locator('.mobile-nav-item[data-nav=todos]');await nav.waitFor();
    assert.ok(await page.evaluate(()=>matchMedia('(pointer:coarse)').matches && navigator.maxTouchPoints>0));
    assert.equal(await page.locator('meta[name=haoduoyu-shell-version]').getAttribute('content'),expected);
    for (const path of ['/mobile.css','/app.js']) {
      const response=assets.get(path);
      assert.equal(new URL(response.url()).searchParams.get('__shell'),expected);
      assert.equal(hash(await response.body()),hash(readFileSync('public'+path)));
    }
    verifyPressed(await hold(page,nav,'candidate-press'));
    await page.evaluate(()=>{
      window.previewTransitions=0;const start=document.startViewTransition.bind(document);
      document.startViewTransition=(...args)=>{window.previewTransitions++;return start(...args);};
    });
    await page.locator('.mobile-nav-item[data-nav=ideas]').tap();await page.locator('.ideas-page').waitFor();
    assert.ok(await page.evaluate(()=>window.previewTransitions>0));
    console.log('Verified read-only version preview: candidate '+id+', shell '+expected+', held feedback and navigation.');
  } finally {await browser.close();}
}
inspect().catch(error=>{console.error(error);process.exitCode=1;});
