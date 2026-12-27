// Run from the project root, after building. Synthetic D1, actual HTTP routes, no production connections.
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');

async function check(browser,origin,today,width,first) {
  const mobile=width<768,month=today.slice(0,7);
  const ctx=await browser.newContext({viewport:{width,height:mobile?width===320?568:840:900},locale:'zh-CN',
    timezoneId:'America/Los_Angeles',isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',reducedMotion:width===320?'reduce':'no-preference'});
  const errors=[],monthlyReads=[],archiveCalls=[];
  let legacyIndex=0;
  await ctx.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(width===320 && url.pathname.endsWith('/assistant/heart-dialogue') && url.searchParams.get('index')==='1'){
      legacyIndex++;
      return route.fulfill({json:{data:{items:[]}}});
    }
    if(url.pathname.endsWith('/assistant/monthly'))monthlyReads.push(url.search);
    if(url.pathname.includes('/drive-archive/diaries'))archiveCalls.push(req.url()+(req.postData()||''));
    return route.continue();
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(16000);
  page.on('pageerror',err=>errors.push(err.message));
  const el=css=>page.locator(css),wait=async css=>el(css).first().waitFor();
  async function shot(name){
    if(!process.env.DIARY_SCREENSHOTS)return;
    await page.mouse.move(1,1);
    await page.waitForTimeout(360);
    await page.screenshot({path:process.env.DIARY_SCREENSHOTS+'/'+name+'-'+width+'.png'});
  }
  try{
    const {USERNAME,PASSWORD}=await import('./harness.mjs');
    await page.goto(origin+'/?page=todos');
    await page.fill('#username',USERNAME);
    await page.fill('#password',PASSWORD);
    await page.click('#login-form button[type=submit]');
    await wait('.shell[data-user]');
    async function post(path,data){
      const response=await ctx.request.post(origin+'/api/v1/assistant/'+path,{data,headers:{Origin:origin,'X-Public-Business':'1'}});
      assert.equal(response.status(),200);
      return (await response.json()).data;
    }
    const markdown='## 这个月的收获\n\n开始沿着湖畔散步，也养成了睡前阅读的习惯。\n\n## 写给下个月\n\n给每天的阅读留一小段安静的时间。';
    const nav=el('[data-nav=diary]:visible').first();
    if(await nav.count())await nav.click();else await page.goto(origin+'/?page=diary');
    await wait('.dj-memory-head');
    if(first){
      await page.waitForFunction(()=>document.querySelector('.dj-day.is-today'));
      assert.equal(await el('.dj-month-summary').count(),0);
      const old=await post('monthly',{month,version:0,markdown:'这个月的旧版，只在历史中保留。'});
      assert.equal((await post('monthly',{month,version:old.version,markdown})).version,2);
      const {shift}=await import('../src/lib/time.mjs');
      const sunday=shift(today,-new Date(today).getUTCDay());
      await post('weekly',{week:shift(sunday,-6),version:0,markdown:'## 一周小结\n\n周末去公园看了落日，路过书店带回来一本新书。'});
      await post('weekly',{week:'2025-09-29',version:0,markdown:'## 秋色渐浓\n\n九月末到十月初，桂花开了。'});
      await page.reload();
    }
    await wait('.dj-month-summary');
    await wait('.dj-memory-head[aria-expanded=false]');
    assert.ok(monthlyReads.length);
    assert.equal(await el('.dj-memory-story').count(),0);
    assert.ok(!archiveCalls.some(url=>url.includes('revisit-'+(Number(month.slice(0,4))-6)+'-')),'收起时不预取往年原文');
    await shot('list');
    await el('.dj-memory-head').click();
    const point=el('.dj-memory-points button[aria-pressed=true]');
    assert.equal(await point.innerText(),'上周');
    await el('.dj-memory-story').getByText(/我在湖边散步/).waitFor();
    await shot('memories');
    const gaps=await el('.dj-memory-story').evaluate(node=>{
      const card=node.closest('.dj-memories'), adjacent=document.querySelector('.dj-day.is-today .c');
      const rect=element=>element.getBoundingClientRect();
      return [rect(card).left-rect(adjacent).left,rect(node.firstElementChild).left-rect(card).left];
    });
    assert.ok(Math.abs(gaps[0])<1 && gaps[1]>=10,'回顾框与日记对齐且正文有内边距');
    await point.press('End');
    await page.waitForFunction(()=>document.querySelector('.dj-memory-points button:last-child')?.getAttribute('aria-pressed')==='true');
    const oldest=await point.getAttribute('data-date');
    await el('.dj-memory-story').getByText(/我在湖边散步/).waitFor();
    await point.press('ArrowLeft');
    assert.notEqual(await point.getAttribute('data-date'),oldest);
    await point.press('End');
    assert.equal(await point.getAttribute('data-date'),oldest);
    assert.ok(await point.evaluate(n=>n.getBoundingClientRect().right<=n.parentNode.getBoundingClientRect().right+1));
    await el('.dj-memory-story').click();
    await wait('.dj-back');
    await el('.dj-read').getByText(/我在湖边散步/).first().waitFor();
    await page.goBack();
    await wait('.dj-memory-story');
    assert.equal(await point.getAttribute('data-date'),oldest);
    await el('.dj-memory-head').click();
    assert.equal(await el('.dj-memory-story').count(),0);
    async function viewMonthly(selector){
      await el(selector).click();
      await wait('#monthly');
      assert.ok((await el('#monthly').innerText()).includes('给每天的阅读'));
      assert.doesNotMatch(await el('#monthly').innerText(),/旧版/);
      await page.keyboard.press('Escape');
      await el('#monthly').waitFor({state:'hidden'});
    }
    await viewMonthly('.dj-tl [data-dj=monthly][data-month="'+month+'"]');
    await el('.dj-top [data-dj=calendar]').click();
    const mark='.dj-calendar .dj-month-tag[data-month="'+month+'"]';
    await wait(mark);
    await shot('month');
    await viewMonthly(mark);
    await el('.dj-calendar-title').click();
    await wait('.dj-month-cell .dj-month-tag');
    assert.equal(await el('.dj-month-cell .dj-month-tag').count(),1);
    await shot('year');
    await viewMonthly('.dj-month-cell .dj-month-tag');
    await el('.dj-calendar-title').click();
    await el('.dj-decade [data-value="2025"]').click();
    await el('.dj-months [data-value="9"]').click();
    const cross=el('.dj-calendar .dj-week-tag[data-week="2025-09-29"]');
    await cross.click();
    await el('#weekly').getByText(/九月末到十月初/).first().waitFor();
    await page.keyboard.press('Escape');
    await el('#weekly').waitFor({state:'hidden'});
    assert.equal(await el('.dj-calendar .dj-month-tag').count(),0);
    if(width===320)assert.ok(legacyIndex>0,'旧目录缺 dates 时，月稿加载和返回都应正常');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,monthlyReads);
  }catch(err){
    await shot('failed');
    console.error({width,errors,monthlyReads});
    throw err;
  }finally{await ctx.close();}
}
(async()=>{
  const server=spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs','--revisit'],{stdio:['ignore','pipe','inherit']});
  let browser;
  try{
    const {origin,today}=JSON.parse(String((await once(server.stdout,'data'))[0]));
    assert.equal(new URL(origin).hostname,'127.0.0.1');
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    let first=true;
    for(const width of (process.env.DIARY_WIDTHS||'390,1440,320').split(',').map(Number)){
      await check(browser,origin,today,width,first);first=false;
    }
  }finally{await browser?.close();server.kill('SIGTERM');}
})().catch(error=>{console.error(error);process.exitCode=1;});
