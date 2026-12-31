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
  let pause,directory;
  await ctx.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname.endsWith('/assistant/monthly')) {
      if(request.method()!=='GET'||!request.headers()['x-diary-owner'])errors.push('月稿请求有误');
      months.push(url.search);
      if(!url.search&&directory)await directory.promise;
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
    // 刷新会恢复上次的月份，返回列表时可能复用页面刚打开就发出的九月请求。
    const release=Promise.withResolvers();
    pause=release.promise;
    const waiting=page.waitForRequest(request=>new URL(request.url()).searchParams.get('dates')?.includes('2025-09-05'));
    await page.goto(origin+'/?page=diary');
    await el('.dj-top [data-dj=calendar]').click();
    await el('.dj-calendar-title').click();
    await el('.dj-calendar-title').click();
    for(let i=0;i<Math.floor(Number(today.slice(0,4))/10)-202;i++)await el('.dj-period [data-value=prev]').click();
    await el('.dj-decade [data-value="2025"]').click();
    await el('.dj-months [data-value="9"]').click();
    await el('.dj-days [data-value="2025-09-'+day+'"]').click();
    await el('.dj-read').getByText(/仿真日记/).first().waitFor();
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
  const keys=()=>el('.dj-tl .dj-day').evaluateAll(nodes=>nodes.map(n=>n.dataset.month||n.dataset.date||'week-'+n.dataset.week));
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
  const weeks=['2025-09-15','2025-09-22','2025-09-29','2025-10-06','2025-10-13'];
  for(const week of weeks){
    const result=await ctx.request.post(origin+'/api/v1/assistant/weekly',{headers:{Origin:origin,'X-Public-Business':'1'},
      data:{week,version:0,markdown:'## 合成周小结\n\n这一周，我沿湖走了三次，和朋友喝了茶。'}});
    assert.equal(result.status(),200);
  }
  months.length=0;
  await page.reload();
  await el('.dj-when').getByText('全部').waitFor();
  const cards=el('.dj-month-summary');
  const visible=()=>cards.evaluateAll(nodes=>nodes.map(n=>n.dataset.month));
  let previous=[];
  for(const n of [6,12,13]) {
    if(n!==6){
      await el('.dj-more').evaluate(n=>n.scrollIntoView({block:'center',behavior:'instant'}));
      await el('.dj-more').click();
    }
    await cards.nth(n-1).waitFor();
    assert.deepEqual(await visible(),[...year,'2025-07'].slice(0,n));
    if(n===13)await el('.dj-week').nth(weeks.length-1).waitFor();
    const now=await keys();
    assert.deepEqual(now.slice(0,previous.length),previous);
    if(n<13)assert.equal(await el('.dj-week').count(),0);
    if(n===13){
      assert.deepEqual(now.slice(previous.length,previous.length+2),['2025-07','2025-09-01']);
      assert.deepEqual(now.filter(k=>k.startsWith('week-')),weeks.map(week=>'week-'+week));
      const added=await monthly('2025-07').boundingBox();
      assert.ok(added.y>0&&added.y<700,'首条新月稿应在旧页尾下方可见');
      await shot('more');
    }
    previous=now;
  }
  assert.equal(await el('.dj-more').count(),0);
  assert.deepEqual(months,['','?from=2024-01&to=2024-06','?from=2024-07&to=2024-12','?from=2025-07&to=2025-07']);
  console.log('合成月稿分页',months);
  // 刷新详情或列表都会丢失内存月稿。分开控制目录到达时机，不能只验证恢复的像素数字。
  const at=locator=>locator.evaluate(node=>node.getBoundingClientRect().top);
  const center=async locator=>{
    await locator.evaluate(n=>n.scrollIntoView({block:'center',behavior:'instant'}));
    return at(locator);
  };
  const settled=async()=>{
    await cards.nth(12).waitFor();
    await el('.dj-week').nth(weeks.length-1).waitFor();
    await row('05').getByText(/湖边有风/).waitFor();
    await page.waitForTimeout(250);
  };
  const checkPosition=async(locator,before,label)=>{
    const after=await at(locator);
    console.log(label,{before,after});
    assert.ok(Math.abs(after-before)<2,label);
  };
  await settled();
  for(const mode of ['直接返回','刷新详情','刷新列表','返回后手动滚动']){
    const target=row('05'), before=await center(target);
    if(mode!=='刷新列表'){
      await target.click();
      await el('.dj-read').getByText(/仿真日记/).first().waitFor();
      if(mode!=='直接返回'){
        await page.reload();
        await el('.dj-read').getByText(/仿真日记/).first().waitFor();
      }
    }
    if(mode!=='直接返回')directory=Promise.withResolvers();
    const requested=directory&&page.waitForRequest(request=>request.url().endsWith('/assistant/monthly'));
    if(mode==='刷新列表')await page.reload();else await page.goBack();
    await requested;
    await target.waitFor();
    if(directory)assert.equal(await cards.count(),0);
    const manual=mode==='返回后手动滚动';
    if(manual)await row('20').getByText(/湖边有风/).waitFor();
    const saved=manual?await center(row('20')):before;
    directory?.resolve();
    directory=null;
    await settled();
    await checkPosition(manual?row('20'):target,saved,mode);
    assert.deepEqual(await keys(),previous);
    assert.equal(await el('.dj-more').count(),0);
    await shot(mode);
  }
  for(const [label,card] of [['月稿',monthly('2024-07')],['周稿',el('.dj-week[data-week="2025-09-15"]')]]){
    const before=await center(card);
    await page.reload();
    await settled();
    await checkPosition(card,before,label);
  }
  // 周稿早于首篇日记，但已有更早的月稿。冷启动和刷新「全部」都必须能读回相同的周稿。
  const early='2024-09-02';
  const response=await ctx.request.post(origin+'/api/v1/assistant/weekly',{headers:{Origin:origin,'X-Public-Business':'1'},
    data:{week:early,version:0,markdown:'早期独立周稿，留在九月的月稿之前。'}});
  assert.equal(response.status(),200);
  weeks.unshift(early);
  const earlyCard=el('.dj-week[data-week="'+early+'"]');
  await page.reload();
  await settled();
  const earlyOrder=await keys();
  assert.deepEqual(earlyOrder.filter(k=>k.startsWith('week-')),weeks.map(week=>'week-'+week));
  assert.equal(earlyOrder.indexOf('week-'+early)+1,earlyOrder.indexOf('2024-09'));
  const savedWeek=await center(earlyCard);
  await page.reload();
  await settled();
  assert.deepEqual(await keys(),earlyOrder);
  await checkPosition(earlyCard,savedWeek,'早于首篇日记的周稿');
  assert.deepEqual(errors,[]);
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
