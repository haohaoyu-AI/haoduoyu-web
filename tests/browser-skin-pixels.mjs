// Render the base and candidate shell with the same frozen clock, browser and temporary D1.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fixture} from './harness.mjs';
import worker from '../dist/server/index.js';

const require = createRequire(import.meta.url);
const {chromium} = require('playwright-core');
const {PNG} = require('playwright-core/lib/utilsBundle');
const output = 'artifacts/skin-pixels';
const base = process.env.BASE_SHA;
assert.match(base || '', /^[a-f0-9]{40}$/, 'BASE_SHA must be the actual PR base commit');
const origin = 'http://127.0.0.1:8792';
const day = '2026-12-03';
const clock = new Date(day + 'T11:30:00+08:00');
const NativeDate = Date;
let stamp = clock.getTime();
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [stamp])); }
  static now() { return stamp; }
};

function changedPixels(before, after) {
  const a = PNG.sync.read(before), b = PNG.sync.read(after);
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data.readUInt32BE(i) !== b.data.readUInt32BE(i)) changed++;
  }
  return changed;
}

const app = await fixture(null, {origin});
let browser;
try {
  const session = await app.login();
  const owner = (await app.request('/api/v1/auth/me', {session})).data.id;
  const env = {DB:app.db, SITE_ORIGIN:origin, DAILY_NOTES_OWNER_ID:owner, MEMOS_OWNER_ID:owner,
    PUBLIC_BUSINESS_MODE:'1', PUBLIC_BUSINESS_USER_ID:owner, PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  async function seed(method, path, body) {
    const response = await worker.fetch(new Request(origin + '/api/v1' + path, {method,
      headers:{Origin:origin,'Content-Type':'application/json',Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,'X-Note-Labels-Version':'3'},
      body:JSON.stringify(body)}), env);
    assert.ok(response.ok, path + ' ' + await response.text());
  }
  for (const [index,text] of ['整理本周选题清单','回复编辑的排期邮件','下午三点和设计对一下封面','预约体检'].entries()) {
    stamp = Date.parse(day + 'T08:' + ['05','10','15','20'][index] + ':00+08:00');
    const id = randomUUID();
    await seed('POST','/todos',{id,date:day,text});
    if (index === 3) await seed('PATCH','/todos/'+id,{version:1,completed:true});
  }
  await seed('POST','/note-entries/labels',{name:'想法池',save_id:randomUUID()});
  for (const [date,time,text,labels] of [
    [day,'08:30','早上跑了三公里，状态不错',[]], [day,'10:15','评审了周报模板',[]],
    ['2026-12-02','14:30','记下封面配色',['想法池']],
    ['2026-12-02','15:30','旧版封面\n状态：已放弃',['想法池']]
  ]) {
    stamp = Date.parse(date + 'T' + time + ':00+08:00');
    const id = randomUUID();
    await seed('PUT','/note-entries/'+id,{date,category:'life',text,labels,version:0,save_id:randomUUID()});
    if (text==='记下封面配色') {
      const todo = randomUUID();
      await seed('POST','/unscheduled-todos',{id:todo,text:'旧方案打样'});
      await seed('POST','/ideas/'+id+'/todos',{todo_id:todo});
      await seed('DELETE','/unscheduled-todos/'+todo,{version:1});
    }
  }
  stamp = clock.getTime();
  await seed('POST','/unscheduled-todos',{id:randomUUID(),text:'预约牙医复诊'});
  for (let copy=0; copy<2; copy++) {
    const id=randomUUID();
    await seed('POST','/unscheduled-todos',{id,text:'每周整理素材'});
    // Both repetitions have rolled over to next week, so the current week's group is complete.
    await seed('PATCH','/unscheduled-todos/'+id+'/period',{period:'2026-W50',recurrence:'week',version:1});
  }
  await mkdir(output,{recursive:true});
  browser = await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH,args:['--disable-gpu','--disable-partial-raster','--num-raster-threads=1']});
  const apiHeaders = {'Content-Type':'application/json'};
  const mime = {html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml',webmanifest:'application/manifest+json',png:'image/png'};
  const evidence = {base, head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(), pages:[], firstPaint:[]};
  const expected = [
    ['todos','#todo-items .daily-todo-text','整理本周选题清单'],
    ['notes','#notes-entry-list .note-entry-saved','早上跑了三公里'],
    ['ideas','.idea-card','记下封面配色'], ['ai-reports','#ai-reports', '待拍板'],
    ['review','#review-secondary-panel',''], ['login','#login-form','']
  ];
  for (const [device,width,height] of [['desktop',1366,900],['mobile',360,800]]) {
    const baseline = new Map();
    for (const variant of ['main','candidate']) {
      const context = await browser.newContext({viewport:{width,height},deviceScaleFactor:1,locale:'zh-CN',reducedMotion:'reduce',
        timezoneId:'Asia/Shanghai',hasTouch:device==='mobile',isMobile:device==='mobile',serviceWorkers:'block'});
      try {
        const assets = new Map();
        let holdApp = false;
        await context.route('**/*',async route => {
          const request = route.request(), url = new URL(request.url());
          if (url.origin !== origin || request.method() !== 'GET') return route.abort();
          if (url.pathname.startsWith('/api/')) {
            // The owner's idea list includes deleted links; public previews deliberately redact them.
            const headers = new Headers(request.headers());
            if (url.pathname === '/api/v1/ideas') headers.set('Cookie',session.cookie);
            const response = await worker.fetch(new Request(url,{headers}),env);
            return route.fulfill({status:response.status,headers:apiHeaders,body:Buffer.from(await response.arrayBuffer())});
          }
          if (holdApp && url.pathname==='/app.js') return route.abort();
          const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
          if (!/^[a-z0-9.-]+$/.test(file)) return route.abort();
          if (!assets.has(file)) assets.set(file,variant==='main' ? execFileSync('git',['show',base+':public/'+file],{maxBuffer:8*1024*1024}) : await readFile('public/'+file));
          return route.fulfill({contentType:mime[file.split('.').at(-1)],body:assets.get(file)});
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        // Freeze calendar values only. Paint Timing and animation frames must stay native.
        await page.addInitScript(fixed => {
          const NativeDate = Date;
          window.Date = class extends NativeDate {
            constructor(...args) { super(...(args.length ? args : [fixed])); }
            static now() { return fixed; }
          };
        },clock.getTime());
        async function capture(name) {
          await page.mouse.move(0,0);
          await page.waitForLoadState('networkidle');
          await page.locator('html[data-touch-loading]').waitFor({state:'detached'});
          await page.evaluate(() => document.fonts.ready);
          // Flush incremental paints left by navigation, so both pages are rasterized at the final viewport.
          await page.setViewportSize({width:width+1,height});
          await page.evaluate(() => new Promise(requestAnimationFrame));
          await page.setViewportSize({width,height});
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
          const png = await page.screenshot({animations:'disabled',path:output+'/'+device+'-'+name+'-'+variant+'.png'});
          if (variant==='main') {baseline.set(name,png);return;}
          const changed = changedPixels(baseline.get(name),png);
          evidence.pages.push({device,width,height,page:name,changedPixels:changed});
          console.log(device,name,changed,'changed pixels');
        }
        for (const [name,selector,phrase] of expected) {
          await page.goto(origin+'/?page='+name);
          const control = page.locator(selector);
          await (phrase ? control.filter({hasText:phrase}) : control).first().waitFor();
          if (name==='ai-reports') await page.getByText(/还没有一页纸/).waitFor();
          if (name==='ideas') {
            assert.equal(await page.locator('.idea-todo.gone').evaluate(el=>getComputedStyle(el).opacity),'0.55');
          }
          await capture(name);
          if(name==='ideas'){
            await page.locator('[data-action="ideas-filter"][data-filter="dropped"]').click();
            await page.locator('.idea-card[data-status="dropped"]').waitFor();
            assert.equal(await page.locator('.idea-card[data-status="dropped"]').evaluate(el=>getComputedStyle(el).opacity),'0.7');
            await capture('ideas-dropped');
          }
          if(name==='todos'){
            await page.locator('[data-action="todo-panel"][data-panel="future"]').first().click();
            await page.getByText('预约牙医复诊',{exact:true}).first().waitFor();
            const completed = page.locator('.todo-future-times-row.is-complete .daily-todo-text');
            assert.equal(await completed.evaluate(el=>getComputedStyle(el).opacity),'0.6');
            await capture('todos-future');
          }
        }
        if(variant==='candidate'){
          // Register before the parser, then inspect the first animation frame with visible document content.
          await page.addInitScript(() => {
            window.firstSkinFrame = new Promise(resolve => {
              function inspect() {
                if (!document.body?.firstElementChild) return requestAnimationFrame(inspect);
                resolve(document.documentElement.dataset.skin);
              }
              requestAnimationFrame(inspect);
            });
          });
          // Keep the deferred app unavailable so it cannot repair a late or missing bootstrap.
          for(const [skin,color] of [['night','rgb(13, 23, 28)'],['plain','rgb(234, 234, 231)'],['journal','rgb(209, 189, 158)']]){
            holdApp=true;
            await page.evaluate(id=>localStorage.setItem('haoduoyu.skin',id),skin);
            await page.reload();
            assert.equal(await page.evaluate(()=>window.firstSkinFrame),skin);
            // A rAF may run while render-blocking CSS downloads. The CSS-only spinner produces first-paint.
            await page.waitForFunction(()=>performance.getEntriesByName('first-paint').length>0);
            const first=await page.evaluate(()=>({skin:document.documentElement.dataset.skin,
              background:getComputedStyle(document.body).backgroundColor,loading:!!document.querySelector('.initial-loading')}));
            assert.deepEqual(first,{skin,background:color,loading:true});
            evidence.firstPaint.push({device,...first});
            holdApp=false;
            await page.goto(origin+'/?page=todos');
            await page.getByText('整理本周选题清单',{exact:true}).first().waitFor();
            await page.waitForLoadState('networkidle');
            await page.locator('html[data-touch-loading]').waitFor({state:'detached'});
            await page.screenshot({animations:'disabled',path:output+'/'+device+'-todos-'+skin+'.png'});
          }
        }
      } finally {await context.close();}
    }
  }
  await writeFile(output+'/results.json',JSON.stringify(evidence,null,2)+'\n');
  assert.ok(evidence.pages.every(row=>row.changedPixels===0),'Default screenshots differ; see results.json and paired PNG files');
} finally {
  await browser?.close();
  await app.mf.dispose();
  globalThis.Date = NativeDate;
}
