// Exercise actual released shells and their unmodified service workers on one isolated origin.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createServer} = require('node:http');
const {readFileSync} = require('node:fs');
const {chromium, devices} = require('playwright-core');
const {hold,verifyPressed,hash,record} = require('./pwa-press-probe.cjs');
const released = '133d4fef121c10475bf134547751a91aff5c8bbc';
const rejected = 'be22121f1ccfdcec74040e013a64d26e73737fcc';

function shell(ref) {
  const read = name => ref ? execFileSync('git',['show',ref+':public/'+name],{maxBuffer:4*1024*1024}) : readFileSync('public/'+name);
  const worker = read('sw.js');
  const config = JSON.parse(/HAODUOYU_SHELL_START \*\/ (.*?) \/\* HAODUOYU_SHELL_END/.exec(worker.toString())[1]);
  const assets = new Map(config.assets.map(({url}) => [url,read(url==='/'?'index.html':url.slice(1))]));
  assets.set('/sw.js',worker);
  return {config,assets};
}
const mime = {js:'application/javascript',css:'text/css',svg:'image/svg+xml',webmanifest:'application/manifest+json'};
async function waitForWorker(page, observe, arg) {
  const deadline = Date.now()+30000;
  while (!await page.evaluate(observe,arg)) {
    if (Date.now()>deadline) throw new Error('Timed out waiting for shell activation');
    await page.waitForTimeout(100);
  }
}
async function checkDeviceSkins(browser, origin) {
  const context = await browser.newContext({...devices['Pixel 7'], serviceWorkers:'block'});
  try {
    const page = await context.newPage(), peer = await context.newPage();
    await Promise.all([page,peer].map(tab=>tab.goto(origin+'/?page=settings')));
    for (const tab of [page,peer]) {
      assert.equal(await tab.locator('[data-tab="todo"]').getAttribute('aria-pressed'),'true');
      const firstTab = tab.locator('[data-action="settings-tab"]').first();
      assert.equal(await firstTab.innerText(),'通用');
      assert.equal(await tab.locator('.skin-picker').count(),0);
      await firstTab.click();
    }
    // 没选过就是素描（默认）
    assert.equal(await page.locator('html').getAttribute('data-skin'),'sketch');
    for (const skin of ['night','plain','journal','warm','sketch']) {
      const picker = page.locator('input[name="workbench-skin"][value="'+skin+'"]');
      await picker.check();
      await peer.waitForFunction(id=>document.querySelector('input[name="workbench-skin"]:checked')?.value===id,skin);
      await page.reload();
      await picker.waitFor();
      assert.equal(await picker.isChecked(),true);
      assert.equal(await page.locator('html').getAttribute('data-skin'),skin==='warm'?null:skin);
      const categories = page.locator('[data-action="settings-picker"]');
      assert.equal(await categories.getAttribute('aria-expanded'),'false');
      await categories.tap();
      assert.equal(await categories.getAttribute('aria-expanded'),'true');
      const settingsTab = page.locator('[data-action="settings-tab"]').first();
      assert.equal(await settingsTab.innerText(),'通用');
      assert.equal(await settingsTab.getAttribute('aria-pressed'),'true');
      verifyPressed(await hold(page,settingsTab,'skin-'+skin,{cancel:true}));
    }
  } finally {await context.close();}
}
async function run() {
  const original = shell(released), broken = shell(rejected), fixed = shell();
  let current = original, denyApi = false, previewApiRequests = 0;
  const server = createServer((req,res) => {
    const path = new URL(req.url,'http://localhost').pathname;
    res.setHeader('Cache-Control','no-store');
    if (req.method !== 'GET') {res.writeHead(405).end();return;}
    if (current.assets.has(path)) {
      res.setHeader('Content-Type',(path==='/'?'text/html':mime[path.split('.').pop()])+'; charset=utf-8');
      res.end(current.assets.get(path));return;
    }
    if (path.startsWith('/api/v1/')) {
      if (denyApi) {previewApiRequests++;res.writeHead(401).end();return;}
      let data = {items:[],has_more:false};
      if (path.endsWith('/auth/me')) data = {id:'fixture',username:'合成测试',publicBusiness:true};
      if (path.endsWith('/accounts')) data = [];
      if (path.includes('/workbench-snapshot/')) data = {scope_id:'a'.repeat(64),complete:true,projection:'current'};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data}));return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:'+server.address().port;
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
    for (const [label,previous] of [['rolled-back',original],['235',broken]]) {
      current = previous;
      const ctx = await browser.newContext(devices['Pixel 7']);
      const page = await ctx.newPage();
      const nav = page.locator('.mobile-nav-item[data-nav=todos]');
      const assets = new Map();
      page.on('response', response => {
        const url = new URL(response.url());
        if (['/app.js','/mobile.css'].includes(url.pathname)) assets.set(url.pathname,response);
      });
      await page.goto(origin+'/?page=todos');
      await waitForWorker(page,async () => (await navigator.serviceWorker.getRegistration())?.active?.state==='activated');
      await page.reload();await nav.waitFor();
      assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0));
      async function verifyShell(expected,phase) {
        const version = expected.config.version;
        assert.equal(await page.locator('meta[name=haoduoyu-shell-version]').getAttribute('content'),version);
        for (const path of ['/app.js','/mobile.css']) {
          const response = assets.get(path), url = new URL(response.url());
          assert.equal(url.searchParams.get('__shell'),version);assert.ok(response.fromServiceWorker());
          const digest = hash(await response.body());
          const cached = await page.evaluate(async ({version,path}) => {
            const cache = await caches.open('haoduoyu-shell-v1-'+version), item = await cache.match(path);
            return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await item.arrayBuffer())),
              byte => byte.toString(16).padStart(2,'0')).join('');
          }, {version,path});
          assert.equal(digest,hash(expected.assets.get(path)));
          assert.equal(digest,cached);
          record(phase+'-'+path.slice(1),{version,requested:url.pathname+url.search,fromServiceWorker:true,served:digest,cached});
        }
      }
      await verifyShell(previous,label);
      const old = await hold(page,nav,label);
      assert.equal(old.held.filter,'none');
      if (previous===broken) {
        await nav.evaluate(el=>{
          window.tapTrace=[];
          for (const type of ['touchstart','touchend','mousedown','click'])
            el.addEventListener(type,event=>window.tapTrace.push({type:event.type,time:event.timeStamp,
              active:el.matches(':active'),filter:getComputedStyle(el).filter}),{once:true,passive:true});
        });
        await nav.tap();record('235-playwright-tap',await page.evaluate(()=>window.tapTrace));
        // Same element, stylesheets and media. Force only :active to isolate selector timing from CSS precedence.
        const devtools = await ctx.newCDPSession(page);
        await devtools.send('DOM.enable');await devtools.send('CSS.enable');
        const {root} = await devtools.send('DOM.getDocument');
        const {nodeId} = await devtools.send('DOM.querySelector',{nodeId:root.nodeId,selector:'.mobile-nav-item[data-nav=todos]'});
        await devtools.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['active']});
        await page.waitForTimeout(180);
        const forced = await nav.evaluate(el => getComputedStyle(el).filter);
        record('235-forced-active',{forced});assert.equal(forced,'brightness(0.88)');
        await devtools.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]});await devtools.detach();
      }
      current = fixed;
      await page.evaluate(async () => {const registration=await navigator.serviceWorker.ready;await registration.update();});
      await waitForWorker(page,async target => {
        const pins=await caches.open('haoduoyu-shell-clients-v1');
        const active=await pins.match('/__haoduoyu_sw_internal__/active');
        return active && (await active.json()).version===target;
      },fixed.config.version);
      // An already-open document keeps its original assets until navigation.
      await verifyShell(previous,label+'-still-open');
      await page.reload();await nav.waitFor();
      await verifyShell(fixed,label+'-upgraded');
      verifyPressed(await hold(page,nav,label+'-fixed'));
      verifyPressed(await hold(page,nav,label+'-cancel',{cancel:true}));
      await ctx.close();
    }
    await require('./browser-pwa-review.cjs').checkReview(browser,origin);
    await checkDeviceSkins(browser,origin);
    await require('./browser-pwa-public.cjs').checkPublicWorkbench(browser,origin);
    await require('./browser-pwa-navigation.cjs').checkNavigation(browser,origin);
    await require('./browser-pwa-focus.cjs').checkFocusResume(browser,origin);
    await require('./browser-pwa-outbox.cjs').checkOutbox(browser,shell,waitForWorker,mime);
    denyApi = true;
    await require('./browser-pwa-preview.cjs').inspectPreview(browser,origin);
    assert.equal(previewApiRequests,0,'candidate UI check must not contact business APIs');
  } finally {await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
