// 合成日记与打分。只访问回环地址，不接触正式数据。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {shift} from '../src/lib/time.mjs';
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const server = spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs','--calendar','--diary-list'],
  {cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit']});
const entry = '.dj-top [data-dj="calendar"]';
const tab = name => '.dj-calendar-tabs [data-value="' + name + '"]';
async function snapshot(page,name) {
  if (process.env.SHOTS) await page.screenshot({path:process.env.SHOTS + '/' + name + '.png',animations:'disabled'});
}
async function checkBar(page,width,back = false) {
  const bar = page.locator('.dj-top');
  const rects = await bar.evaluate(node => {
    const text = document.createRange();
    text.selectNodeContents(node.querySelector('.dj-when b'));
    const buttons = [...node.querySelectorAll('button')].filter(b => b.offsetWidth);
    const boxes = buttons.map(b => b.getBoundingClientRect());
    return {lines:text.getClientRects().length,positions:boxes.map(b=>[b.left,b.right]),
      overlap:boxes.some((b,i)=>i && b.left + 0.5 < boxes[i-1].right)};
  });
  assert.equal(rects.lines,1,JSON.stringify(rects));
  assert(!rects.overlap && rects.positions.every(([l,r]) => l>=0 && r<=width+0.5 && r-l>=32),JSON.stringify(rects));
  assert(await bar.evaluate(el => el.scrollWidth<=el.clientWidth+1),'月份工具栏超出实际内容宽度 '+width);
  assert.equal(await bar.locator('[data-dj="scores"]').count(),0);
  assert.equal(await bar.locator('[data-dj="calendar"]').count(),1);
  assert.equal(await bar.locator('[data-dj="today"]').isVisible(),back);
  assert(await bar.locator('[data-dj="find"]').isVisible());
  if (await bar.locator('[data-dj=order]').count()) assert(await bar.locator('[data-dj=order]').isVisible());
  console.log(width,back ? '非当月' : '当月',JSON.stringify(rects));
}
async function noOverflow(page) {
  const overflow = await page.locator('.dj-sheet [role=dialog]').evaluate(el =>
    [el,...el.querySelectorAll('header,summary,.ds-content,.ds-over,.ds-detail,.ds-heading,.ds-month,.ds-dist,.ds-trend,.ds-nav')]
      .filter(n=>n.clientWidth && n.scrollWidth > n.clientWidth+1).map(n=>[n.className,n.clientWidth,n.scrollWidth]));
  assert.deepEqual(overflow,[]);
}
async function login(page,origin) {
  await page.goto(origin+'/?page=todos');
  await page.fill('#username','synthetic-admin');
  await page.fill('#password','Integration-only-password-2026!');
  await page.click('#login-form button[type=submit]');
  await page.waitForSelector('.shell[data-user]');
  await page.locator('[data-nav=diary]:visible').first().click();
  // 每月 1 日「今天」单列，本月时间线还没有往日条目。
  await page.locator('.dj-day.is-today [data-dj=day]').waitFor();
}
async function changeMonth(page) {
  const el = s => page.locator(s);
  await el('[data-score-year]').selectOption('2025');
  await el('[data-score-month]').selectOption('09');
  await el('[data-value="bar:2025-09-30"]').waitFor();
  await el(tab('year')).click();
  await el('.dj-months [data-value="9"][aria-pressed=true]').waitFor();
  await el(tab('month')).click();
  await el('.dj-days [data-value="2025-09-30"]').waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.dj-rating').length>=25);
  const average = await el('.dj-stats b').first().innerText();
  await el(tab('stats')).click();
  await el('[data-value="bar:2025-09-30"]').waitFor();
  assert.equal(await el('.ds-over b').first().innerText(),average);
  assert.equal(await el('[data-score-month]').inputValue(),'09');
  await el('.ds-nav [data-value=prev]').click();
  await el('.ds-empty').waitFor();
  await el('.ds-nav [data-value=next]').click();
  await el('[data-value="bar:2025-09-29"]').click();
  assert.equal(await el('[data-score-day]').inputValue(),'2025-09-29');
  await el('[data-score-day]').selectOption('2025-09-30');
  assert.equal(await el('[data-value="bar:2025-09-30"]').getAttribute('aria-pressed'),'true');
}
async function details(page,width) {
  const el = s => page.locator(s);
  assert.equal(await el('.ds-block[open]').count(),0);
  await el('.ds-block > summary').first().click();
  await el('.ds-block > summary').last().click();
  await noOverflow(page);
  const bars = await el('.ds-bar rect:visible').evaluateAll(rects => rects.map(n=>n.getBoundingClientRect().width));
  assert(bars.length>5 && bars.every(n=>n>0));
  await el('[data-value="bar:2025-09-21"]').click();
  assert.equal(await el('.ds-block[open]').count(),2);
  await el('.ds-month[data-value="month:2025-01"]').click();
  assert.equal(await el('[data-score-month]').inputValue(),'01');
  assert.equal(await el('.ds-content').evaluate(el=>el.scrollTop),0);
  await el(tab('latest')).click();
  assert.equal(await el('.ds-trend button').count(),30);
  await noOverflow(page);
  await el(tab('current')).click();
  assert.equal(await el('.ds-heading h2').innerText(),'本月走势');
  await el('[data-score-year]').selectOption('2025');
  await el('[data-score-month]').selectOption('09');
  await el('[data-score-day]').selectOption('2025-09-30');
  await el('.ds-detail button').click();
  await el('.dj-read').getByText(/我给今天打八分/).first().waitFor();
  await page.goBack();
  await el('.dj-days [data-value="2025-09-30"][aria-pressed=true]').waitFor();
  await el(tab('stats')).click();
  await el('[data-score-month]').waitFor();
  await page.keyboard.press('Escape');
  await el('.dj-sheet').waitFor({state:'hidden'});
  assert(await el(entry).evaluate(el=>document.activeElement===el));
  await checkBar(page,width,true);
  if (width===360) await widths(page);
}
async function widths(page) {
  // 用最宽的双位月份，逐档测量按钮宽度及行末位置，返回今天可见时也要放得下。
  const original = await page.locator('.dj-when b').innerText();
  await page.locator('.dj-when b').evaluate(n=>n.textContent='2025年12月');
  for (const width of [320,350,351,375,385,386,400,401,425,426,500,501]) {
    await page.setViewportSize({width,height:785});
    await checkBar(page,width,true);
  }
  await page.setViewportSize({width:360,height:785});
  await page.locator('.dj-when b').evaluate((n,txt)=>n.textContent=txt,original);
}
async function delayed(page,io) {
  const el = s => page.locator(s);
  await el(entry).click();
  io.hold = Promise.withResolvers();
  await el(tab('stats')).click();
  await el('.dj-scores [role=status]').waitFor();
  await el(tab('month')).click();
  await el(tab('stats')).click();
  await el('.dj-scores [role=status]').waitFor();
  await el(tab('year')).click();
  const response = page.waitForResponse(r=>r.url().endsWith('/daily-scores?all=1'));
  io.hold.resolve();
  await response;
  io.hold = null;
  await el('.dj-months').waitFor();
  await el(tab('stats')).click();
  await el('.ds-over').waitFor();
  await page.keyboard.press('Escape');
  io.fail = true;
  const count = io.months;
  await el(entry).click();
  await el(tab('stats')).click();
  await el('.dj-scores [role=status]').filter({hasText:'部分记录'}).waitFor();
  assert(io.months-count<=1,'读取失败时禁止轮询历史月份');
  await el(tab('month')).click();
  await el('.dj-days').waitFor();
  // 请求失败时已切回月历，恢复后第一次进入统计就重新读取。
  io.hold = Promise.withResolvers();
  const started = page.waitForRequest(r=>r.url().endsWith('/daily-scores?all=1'));
  await el(tab('stats')).click();
  await started;
  await el(tab('year')).click();
  const failed = page.waitForResponse(r=>r.url().endsWith('/daily-scores?all=1'));
  io.hold.resolve();
  const reply = await failed;
  assert.equal(reply.status(),503);
  await reply.finished();
  await el('.dj-months').waitFor();
  io.hold = null;
  io.fail = false;
  await el(tab('stats')).click();
  await el('.ds-over').waitFor();
  assert.equal(await el('.dj-scores [role=status]').count(),0,'恢复联网后的第一次切回不能复用失败结果');
}
async function walk(browser,origin,today,width,height) {
  const errors = [], mobile = width<768;
  const ctx = await browser.newContext({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,viewport:{width,height},
    reducedMotion:'reduce',locale:'zh-CN',timezoneId:'Asia/Shanghai',deviceScaleFactor:width===360 ? 2 : 1});
  const io = {all:0,months:0};
  await ctx.route('**/*',async route=>{
    const url = new URL(route.request().url());
    if (url.origin!==origin) return route.abort();
    if (url.pathname.endsWith('/daily-scores')) {
      if (url.searchParams.has('month')) io.months++;
      if (url.searchParams.has('all')) {
        io.all++;
        if (io.hold) await io.hold.promise;
        if (io.fail) return route.fulfill({status:503,json:{error:{message:'合成离线'}}});
      }
    }
    return route.continue();
  });
  const page = await ctx.newPage(), el = s => page.locator(s);
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push(String(e)));
  await login(page,origin);
  if (today.slice(-2)>'01') await el('.dj-tl [data-date="' + shift(today,-1) + '"]').first().waitFor();
  await checkBar(page,width);
  if (today.slice(-2)>'01') await el('.dj-tl').getByText(/雨刚停/).first().waitFor();
  await snapshot(page,width+'-bar');
  await el(entry).click();
  await el('.dj-days').waitFor();
  assert.equal(io.all,0);
  await noOverflow(page);
  // 周月稿到达时会替换日历节点，一次量取完整的在屏尺寸。
  const bounds = await el('.dj-calendar').evaluate(node => {
    const {x,y,width,height} = node.getBoundingClientRect();
    return {x,y,width,height};
  });
  await el(tab('stats')).click();
  await el('.ds-over').waitFor();
  assert.equal(await el('[data-score-month]').inputValue(),today.slice(5,7));
  assert.deepEqual(await el('.dj-scores').boundingBox(),bounds);
  await changeMonth(page);
  assert.equal(io.all,1,'一个弹窗只读一次总表');
  await noOverflow(page);
  const ratios = await el('.ds-trend button').evaluateAll(buttons=>buttons.map(button => {
    const r = button.querySelector('rect');
    return Math.abs(r.getBoundingClientRect().height / button.getBoundingClientRect().height - Number(button.title.split('·')[1].trim().slice(0,-1))/10);
  }));
  assert(ratios.length>=25 && ratios.every(diff=>diff<0.015),'实际柱高要与分数对应');
  await el('.ds-heading').click();
  await snapshot(page,width+'-stats');
  await el(tab('month')).click();
  await el('.dj-days [data-value="2025-09-30"]').waitFor();
  await snapshot(page,width+'-calendar');
  await el(tab('stats')).click();
  if (width===360) {
    await page.evaluate(()=>document.documentElement.dataset.skin='night');
    await snapshot(page,width+'-night');
    await page.evaluate(()=>delete document.documentElement.dataset.skin);
  }
  await el('.dj-scores header [data-dj=unpick]').focus();
  await page.keyboard.press('Shift+Tab');
  assert(await el('.ds-block > summary').last().evaluate(n=>n===document.activeElement));
  await page.keyboard.press('Tab');
  assert(await el('.dj-scores header [data-dj=unpick]').evaluate(n=>n===document.activeElement));
  await details(page,width);
  if (width===360) {
    const count = io.all;
    await delayed(page,io);
    assert.equal(io.all-count,4);
  }
  assert.deepEqual(errors,[]);
  await ctx.close();
  console.log('通过',width);
}
let browser;
try {
  const {origin,today} = JSON.parse(String((await once(server.stdout,'data'))[0]));
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  browser = await chromium.launch();
  for (const [w,h] of [[360,785],[320,568],[390,844],[1440,900]]) await walk(browser,origin,today,w,h);
} finally {
  await browser?.close();
  server.kill();
}
