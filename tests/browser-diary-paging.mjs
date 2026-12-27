// 隔离 Worker 和合成月稿。按住九月的一句话响应，等用户定位或滚动以后再放行。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {USERNAME,PASSWORD} from './harness.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const server=spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs','--calendar','--diary-list'],
  {cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit']});
const line='离开车站后去湖边看日落。找了个长椅坐下，翻到上次夹了书签的那一页，忽然想起了今天早上收到的信。';
let browser;
try {
  const {origin,today}=JSON.parse(String((await once(server.stdout,'data'))[0]));
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  browser=await chromium.launch();
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:412,height:760},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  const page=await ctx.newPage(), errors=[], months=[];
  const el=selector=>page.locator(selector), row=date=>el('.dj-tl [data-date="2025-09-'+date+'"]');
  const shot=name=>process.env.SHOTS&&page.screenshot({path:process.env.SHOTS+'/'+name+'.png'});
  const save=async month=>{
    const result=await ctx.request.post(origin+'/api/v1/assistant/monthly',{headers:{Origin:origin,'X-Public-Business':'1'},
      data:{month,version:0,markdown:'## 合成月小结\n\n'+month+' 的月稿，只有在这一页才读原文。'}});
    assert.equal(result.status(),200);
  };
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  let pause;
  await ctx.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname.endsWith('/assistant/monthly')) {
      if(request.method()!=='GET'||!request.headers()['x-diary-owner'])errors.push('月稿请求有误');
      months.push(url.search);
    }
    const dates=url.searchParams.get('dates')?.split(',');
    if(url.pathname.endsWith('/assistant/day-line')&&dates?.includes('2025-09-05')&&pause) {
      await pause;
      return route.fulfill({json:{data:{items:dates.map(date=>({date,text:line,version:1}))}}});
    }
    return route.continue();
  });
  await page.goto(origin+'/?page=todos');
  await page.fill('#username',USERNAME);
  await page.fill('#password',PASSWORD);
  await page.click('#login-form button[type=submit]');
  await el('.shell[data-user]').waitFor();
  await save('2025-07');
  const all=async()=>{
    await el('.dj-when').click();
    await el('[data-dj=allmonths]').click();
    await el('.dj-when').getByText('全部').waitFor();
  };
  const monthly=month=>el('.dj-month-summary[data-month="'+month+'"]');
  for(const [day,manual] of [['05',false],['01',false],['05',true]]){
    await page.goto(origin+'/?page=diary');
    const release=Promise.withResolvers();
    pause=release.promise;
    await el('.dj-top [data-dj=calendar]').click();
    await el('.dj-calendar-title').click();
    await el('.dj-calendar-title').click();
    for(let i=0;i<Math.floor(Number(today.slice(0,4))/10)-202;i++)await el('.dj-period [data-value=prev]').click();
    await el('.dj-decade [data-value="2025"]').click();
    await el('.dj-months [data-value="9"]').click();
    await el('.dj-days [data-value="2025-09-'+day+'"]').click();
    await el('.dj-read').getByText(/仿真日记/).first().waitFor();
    const waiting=page.waitForRequest(request=>new URL(request.url()).searchParams.get('dates')?.includes('2025-09-05'));
    await page.goBack();
    await el('.dj-calendar [data-dj=unpick]').click();
    await row(day).getByText(/湖边有风/).waitFor();
    await waiting;
    await page.waitForTimeout(300);
    const anchor=manual?row('20'):el('.dj-picked');
    if(manual)await anchor.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
    const pos=()=>anchor.evaluate(n=>n.getBoundingClientRect().top);
    const before=await pos();
    assert.ok(before>0&&before<650,before);
    const name=manual?'scrolled':'selected-'+day;
    await shot(name+'-before');
    release.resolve();
    await anchor.getByText(line).waitFor();
    await page.waitForTimeout(150);
    const after=await pos();
    console.log({day,manual,before,after});
    await shot(name+'-after');
    assert.ok(Math.abs(after-before)<2,'摘要晚到后应保留当前可见日期的位置');
    if(manual)assert.ok((await el('.dj-picked').boundingBox()).y>760);
    pause=null;
  }
  assert.ok(!months.includes(''),'普通月份不读目录');
  months.length=0;
  await all();
  await monthly('2025-07').waitFor();
  assert.deepEqual(months,['','?from=2025-07&to=2025-07']);
  assert.equal(await el('.dj-more').count(),0);
  await monthly('2025-07').click();
  await el('#monthly').getByText(/2025-07 的月稿/).waitFor();
  await page.keyboard.press('Escape');
  const keys=()=>el('.dj-tl .dj-day').evaluateAll(nodes=>nodes.map(n=>n.dataset.month||n.dataset.date));
  const desc=await keys();
  assert.ok(desc.indexOf('2025-09-01')<desc.indexOf('2025-07')&&desc.indexOf('2025-07')<desc.indexOf('2025-01-01'));
  await el('.dj-order button').click();
  await el('.dj-tl .dj-day').first().filter({hasText:'旧岁新笺'}).waitFor();
  assert.deepEqual(await keys(),desc.reverse());
  assert.equal(months.length,2);
  await shot('month-only');
  console.log('月稿独立月份、正反序和复用',months);
  // 目录里有连续十二个月的稿件，也只取已翻到的那几份。每个范围都走实际 HTTP 和隔离 Worker。
  const year=Array.from({length:12},(_,i)=>'2024-'+String(i+1).padStart(2,'0'));
  for(const month of year)await save(month);
  months.length=0;
  await page.reload();
  await el('.dj-when').getByText('全部').waitFor();
  const cards=el('.dj-month-summary');
  const visible=()=>cards.evaluateAll(nodes=>nodes.map(n=>n.dataset.month));
  for(const n of [6,12,13]) {
    if(n!==6)await el('.dj-more').click();
    await cards.nth(n-1).waitFor();
    assert.deepEqual(await visible(),[...year,'2025-07'].slice(0,n));
  }
  assert.equal(await el('.dj-more').count(),0);
  assert.deepEqual(months,['','?from=2024-01&to=2024-06','?from=2024-07&to=2024-12','?from=2025-07&to=2025-07']);
  console.log('合成月稿分页',months);
  assert.deepEqual(errors,[]);
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
