// Run from the checked-out candidate source. Version URLs use the live Worker's bindings.
const {chromium,devices} = require('playwright-core');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {hold,verifyPressed,hash} = require('./pwa-press-probe.cjs');

function candidateOrigin() {
  const id = process.env.UPLOADED_VERSION;
  assert.match(id||'',/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  const subdomain = process.env.CLOUDFLARE_WORKERS_SUBDOMAIN;
  assert.match(subdomain||'',/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
  return 'https://'+id.slice(0,8)+'-haoduoyu-prod.'+subdomain+'.workers.dev';
}
async function inspectPreview(browser,origin,verifiedAssets) {
  const expected = /name="haoduoyu-shell-version" content="([a-f0-9]{64})"/.exec(readFileSync('public/index.html','utf8'))[1];
  const sw = readFileSync('public/sw.js','utf8');
  const shell = JSON.parse(/HAODUOYU_SHELL_START \*\/ (.*?) \/\* HAODUOYU_SHELL_END/.exec(sw)[1]);
  const staticPaths = new Set(shell.assets.map(asset => asset.url));
  const context = await browser.newContext({...devices['Pixel 7'],serviceWorkers:'block',acceptDownloads:false});
  try {
    await context.routeWebSocket('**/*',socket=>socket.close());
    await context.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url());
      if (url.origin!==origin || !['GET','HEAD'].includes(req.method())) return route.abort();
      if (url.pathname.startsWith('/api/v1/')) {
        // The candidate supplies the real shell. Only the test browser sees this synthetic session.
        let data = {items:[]};
        if (url.pathname==='/api/v1/auth/me') data={id:'touch-fixture',username:'预览验收',publicBusiness:true};
        if (url.pathname==='/api/v1/accounts') data=[];
        if (url.pathname.includes('/workbench-snapshot/')) data={scope_id:'a'.repeat(64),complete:true,projection:'current'};
        return route.fulfill({json:{data}});
      }
      if (!staticPaths.has(url.pathname)) return route.abort();
      // Protected previews run in a fresh context with no network fallback or Access headers.
      if (verifiedAssets) {
        const asset=verifiedAssets.get(req.url());
        if (!asset) return route.abort();
        return route.fulfill({contentType:asset.contentType,body:req.method()==='HEAD'?'':asset.body});
      }
      try {
        const response=await route.fetch({maxRedirects:0});
        if (response.status()>=300 && response.status()<400) return route.abort();
        return route.fulfill({response});
      } catch { await route.abort().catch(()=>{}); }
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
    console.log('Verified candidate shell '+expected+', held feedback and navigation with synthetic data.');
  } finally {await context.close();}
}
async function main() {
  const origin=candidateOrigin(), browser=await chromium.launch();
  try {await inspectPreview(browser,origin);} finally {await browser.close();}
}
module.exports={inspectPreview};
if (require.main===module) main().catch(()=>{console.error('Candidate preview failed. Check Version URL access, shell identity and touch assertions.');process.exitCode=1;});
