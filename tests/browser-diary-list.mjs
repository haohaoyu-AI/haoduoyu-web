// node scripts/build.mjs 后运行。只用本机合成 Worker，月稿和录音日期用合成只读响应，禁止访问外网。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {shift} from '../src/lib/time.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const shots=process.env.SHOTS;
const line='傍晚沿湖走了一圈，云散开的时候正好看见了久违的落日，回家后把这一周的照片整理成册，心也慢慢静下来了。';
const monthly='## 2025年9月 月小结\n\n这个月，我把散步变成了习惯，在湖边看见了白鹭和小船，雨后也找到了几段宁静的时间。\n\n## 九月收获\n\n- 闲下来听鸟鸣\n- 学会给自己留点时间\n\n月稿最后一句。';
const rows=[{month:'2024-12',markdown:'旧年最后一页',version:1},{month:'2025-01',markdown:'新年第一页',version:1},{month:'2025-09',markdown:monthly,version:2}];
const server=spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs','--calendar','--diary-list'],
  {cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit']});
let browser;
try {
  const {origin,today,historical}=JSON.parse(String((await once(server.stdout,'data'))[0]));
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  browser=await chromium.launch();
  for(const [width,height] of [[390,844],[1440,900],[320,568]]) {
    const mobile=width<768,errors=[],requests=[],lines=[];
    const ctx=await browser.newContext({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,viewport:{width,height},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
    // 先让焦点落到今天，等周签出现，再验证更新后的正反向 Tab 顺序。
    const weeklyGate=Promise.withResolvers();
    const monday=shift(today,-((new Date(today).getUTCDay()+6)%7));
    await ctx.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname.endsWith('/assistant/weekly')&&request.method()==='GET')await weeklyGate.promise;
      if(/\/assistant\/(monthly|weekly|day-line)$/.test(url.pathname)&&request.method()!=='GET') {
        errors.push('unexpected write '+url.pathname); return route.abort();
      }
      if(url.pathname.endsWith('/assistant/day-line'))lines.push(url.searchParams);
      if(url.pathname.endsWith('/assistant/monthly')) {
        const from=url.searchParams.get('from'),to=url.searchParams.get('to');
        requests.push([from,to]);
        if(!/^[a-f0-9]{64}$/.test(request.headers()['x-diary-owner']))errors.push('missing owner');
        if(!url.search)return route.fulfill({json:{data:{items:rows.map(({month,version})=>({month,version}))}}});
        if(from==='2023-01')return route.fulfill({status:503,json:{error:{message:'合成失败'}}});
        return route.fulfill({json:{data:{items:rows.filter(row=>row.month>=from&&row.month<=to)}}});
      }
      if(url.pathname.endsWith('/drive-archive/recordings/days'))return route.fulfill({json:{data:{days:[[today,1],[historical,2],['2025-09-30',1],['2025-09-25',2]]}}});
      return route.continue();
    });
    const page=await ctx.newPage(),el=s=>page.locator(s);
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push(String(e)));
    const shot=async name=>{
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(!shots)return;
      await page.mouse.move(0,0);
      await page.screenshot({path:shots+'/'+name+'-'+width+'.png',animations:'disabled'});
    };
    const batchUrl=origin+'/api/v1/assistant/day-line?dates='+today;
    assert.equal((await ctx.request.get(batchUrl)).status(),401);
    await page.goto(origin+'/?page=todos');
    await page.fill('#username','synthetic-admin');
    await page.fill('#password','Integration-only-password-2026!');
    await page.click('#login-form button[type=submit]');
    await page.waitForSelector('.shell[data-user]');
    assert.equal((await ctx.request.get(batchUrl,{headers:{'X-Diary-Owner':'wrong-owner'}})).status(),403);
    if(width===390) {
      const seed=async(path,data,method='PUT')=>{
        const response=await ctx.request.fetch(origin+'/api/v1/'+path,{method,headers:{Origin:origin,'X-Public-Business':'1'},data});
        assert(response.ok(),await response.text());
      };
      for(const date of [today,'2025-09-25','2025-09-21'])await seed('assistant/day-line',{date,text:line,version:0});
      for(const week of new Set([monday,'2025-09-01','2025-09-15','2025-09-22','2025-09-29']))await seed('assistant/weekly',
        {week,markdown:'## 一周小结\n\n这一周，我沿湖走了三次。周末和朋友喝了茶，还抽出空来整理旧相片，慢慢找回读书的节奏。\n\n## 一起走过的日子\n\n- 看了一场日落\n- 学会了折一艘小纸船\n\n周稿最后一句。',version:0},'POST');
      await seed('diary-titles/'+today,{title:'湖畔听风',version:0,save_id:randomUUID()});
      await seed('daily-scores/'+today,{score:8,version:0,save_id:randomUUID()});
    }
    await el('[data-nav=diary]:visible').first().click();
    await el('.is-today').getByText(line).waitFor();
    await el('.is-today .dj-ttl').filter({hasText:'湖畔听风'}).waitFor();
    await el('.is-today .dj-mic').waitFor();
    if(today.slice(0,7)===historical.slice(0,7))await el('.dj-tl').getByText('雨刚停，我沿着老街一路走回家。',{exact:true}).waitFor();
    assert(!lines.some(params=>params.has('date')));
    assert.deepEqual(requests,[[today.slice(0,7),today.slice(0,7)]]);
    await shot('today');
    await el('.dj-top [data-dj=calendar]').click();
    const frame=el('.dj-calendar'),title=el('.dj-calendar-title'),tag=el('.dj-week-tag[data-week="2025-09-15"]');
    const monthTag=el('.dj-period .dj-month-tag'),monthCell=el('.dj-months [data-value="9"]');
    const waitMotion=()=>page.waitForFunction(()=>!document.querySelector('.dj-calendar-body[inert]'));
    // 弹窗到下一帧才取得焦点，过早按 Esc 会把下面的日历也关掉。
    const closeSummary=async()=>{
      await el('#overlay .modal-head [data-action=close-modal]:focus').waitFor();
      await page.keyboard.press('Escape');
    };
    await el('.dj-calendar [data-dj=unpick]').focus();
    await page.keyboard.press('Shift+Tab');
    // 评分和书签可能分别重绘日历。在同一次页面求值中查当前节点和焦点，不拿已被替换的节点核对。
    const currentDay='.dj-days [aria-current="date"]',currentWeek=`.dj-week-tag[data-week="${monday}"]`;
    const focused=selector=>page.evaluate(s=>document.activeElement===document.querySelector('.dj-calendar '+s),selector);
    assert(await focused(currentDay));
    weeklyGate.resolve();
    await frame.locator(currentWeek).waitFor();
    assert(await focused(currentDay));
    await page.keyboard.press('Tab');
    assert(await focused(currentWeek));
    await page.keyboard.press('Tab');
    assert(await focused('button[data-dj=unpick]'));
    await page.keyboard.press('Shift+Tab');
    assert(await focused(currentWeek));
    assert(await page.evaluate(()=>document.querySelector('.dj-calendar')?.contains(document.activeElement)));
    await page.keyboard.press('Tab');
    assert(await focused('button[data-dj=unpick]'));
    await title.click();
    await title.click();
    for(let n=0;n<Math.floor(Number(today.slice(0,4))/10)-202;n++)await el('.dj-period [data-value=prev]').click();
    await el('.dj-decade [data-value="2025"]').click();
    await monthCell.click();
    await tag.waitFor();
    await monthTag.waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('.dj-rating').length>=25);
    await waitMotion();
    const stable=await frame.boundingBox();
    assert(await frame.evaluate(n=>n.scrollWidth<=n.clientWidth));
    assert(await page.evaluate(()=>{
      const days=document.querySelector('.dj-days'),buttons=days.querySelectorAll('button[data-value]');
      const widths=Array.from(buttons,b=>b.getBoundingClientRect().width);
      return getComputedStyle(days).gridTemplateColumns.split(' ').length===7&&Math.max(...widths)-Math.min(...widths)<1;
    }));
    await shot('calendar');
    if(width===390) {
      const skin=await el('html').getAttribute('data-skin');
      await page.evaluate(()=>document.documentElement.dataset.skin='night');
      await shot('night');
      await page.evaluate(s=>{if(s)document.documentElement.dataset.skin=s;else delete document.documentElement.dataset.skin;},skin);
    }
    const day=el('.dj-days [data-value="2025-09-21"]');
    await day.scrollIntoViewIfNeeded();
    const hit=await day.evaluate(button=>{
      const mark=button.nextElementSibling,rect=button.getBoundingClientRect(),tag=mark.getBoundingClientRect();
      const inside=tag.left>=rect.left&&tag.top>=rect.top&&tag.right<=rect.right+0.5&&tag.bottom<rect.bottom;
      const hits=node=>{
        const b=node.getBoundingClientRect();
        return [b.left+1,b.right-1,b.left+b.width/2].every(x=>document.elementFromPoint(x,b.top+b.height/2)?.closest('button')===button);
      };
      return {inside,date:hits(button.querySelector('span')),score:hits(button.querySelector('b')),button:tag.width>=24&&tag.height>=24};
    });
    assert.deepEqual(hit,{inside:true,date:true,score:true,button:true});
    await tag.click();
    await el('#weekly').getByText('周稿最后一句。').waitFor();
    await page.goBack();
    await el('#weekly').waitFor({state:'hidden'});
    await frame.waitFor();
    await monthTag.click();
    await el('#monthly').getByText('月稿最后一句。').waitFor();
    assert.equal(await el('#monthly button').count(),0);
    await shot('month-detail');
    await closeSummary();
    assert(await focused('.dj-period .dj-month-tag'));
    const animate=async (button,folding)=>button.evaluate((node,fold)=>{
      node.click();
      const root=document.querySelector('.dj-calendar');
      const zoom=root.getAnimations({subtree:true}).find(a=>a.effect.target.classList.contains('dj-calendar-body')&&a.effect.getKeyframes().some(frame=>frame.transform));
      if(!zoom)return false;
      zoom.pause();
      zoom.currentTime=fold?zoom.effect.getTiming().duration:0;
      const b=zoom.effect.target.getBoundingClientRect(),s=root.querySelector('.dj-months [data-value="9"]').getBoundingClientRect();
      const diff=Math.max(...['width','height','x','y'].map(k=>Math.abs(b[k]-s[k])));
      const stats=!!zoom.effect.target.querySelector('.dj-stats');
      zoom.play();
      return {diff,stats};
    },folding);
    const folded=await animate(title,true);
    assert(folded.stats&&folded.diff<1,JSON.stringify(folded));
    await waitMotion();
    assert.deepEqual(await frame.boundingBox(),stable);
    await el('.dj-month-cell [data-month="2025-01"]').waitFor();
    // 年度书签会改变标题在窄屏上的位置。点上一页与年份之间的实际空隙，保留全年视图。
    const gap=await el('.dj-period').evaluate(header=>{
      const {left,height}=header.getBoundingClientRect();
      const prev=header.querySelector('[data-value=prev]').getBoundingClientRect();
      const title=header.querySelector('.dj-calendar-title').getBoundingClientRect();
      return {x:(prev.right+title.left)/2-left,y:height/2};
    });
    await el('.dj-period').click({position:gap});
    await el('.dj-year-tag[data-year="2025"]').waitFor();
    await shot('year');
    await el('.dj-month-cell [data-month="2025-09"]').click();
    await el('#monthly').getByText('月稿最后一句。').waitFor();
    await closeSummary();
    const expanded=await animate(monthCell,false);
    assert(expanded.stats&&expanded.diff<1,JSON.stringify(expanded));
    await waitMotion();
    assert.deepEqual(await frame.boundingBox(),stable);
    await page.evaluate(()=>{
      for(let i=0;i<6;i++)for(const value of ['year','month'])document.querySelector('.dj-calendar [data-value="'+value+'"]').click();
    });
    await waitMotion();
    await day.waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await animate(title,true),false);
    await el('.dj-period [data-value=prev]').click();
    await el('.dj-month-cell [data-month="2024-12"]').waitFor();
    await el('.dj-period [data-value=prev]').click();
    await el('.dj-week-error').filter({hasText:'月小结暂未读到'}).waitFor();
    assert.equal(await el('.dj-month-tag').count(),0);
    for(let n=0;n<2;n++)await el('.dj-period [data-value=next]').click();
    assert.equal(await animate(monthCell,false),false);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await day.locator('span').click();
    await el('.dj-read').getByText(/仿真日记/).first().waitFor();
    await el('.dj-line').getByText(line).waitFor();
    await page.goBack();
    await el('.dj-days [data-value="2025-09-21"][aria-pressed=true]').waitFor();
    await page.goForward();
    await el('.dj-back').waitFor();
    await page.goBack();
    await day.locator('.dj-rating').click();
    await el('.dj-back').waitFor();
    assert(await page.evaluate(()=>window.__haoduoyuBack()));
    await day.waitFor();
    await el('.dj-calendar [data-dj=unpick]').click();
    await el('.dj-picked[data-date="2025-09-21"]').waitFor();
    await el('.dj-month-summary').waitFor();
    await el('.dj-week').first().waitFor();
    await el('.dj-tl').getByText('巷口的桂花开了，花香一路跟着我走到车站。',{exact:true}).waitFor();
    await el('.dj-tl [data-date="2025-09-25"]').getByText(line).waitFor();
    await page.waitForTimeout(250);
    assert(await el('.dj-picked').evaluate(n=>n.getBoundingClientRect().top>0&&n.getBoundingClientRect().bottom<innerHeight));
    await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
    await shot('list');
    const dates=()=>el('.dj-tl .dj-day').evaluateAll(ns=>ns.map(n=>n.dataset.month||n.dataset.week||n.dataset.date));
    assert.deepEqual((await dates()).slice(0,2),['2025-09','2025-09-30']);
    assert(await el('.dj-day .p').evaluateAll(ns=>ns.every(n=>n.clientHeight<=Math.ceil(2*parseFloat(getComputedStyle(n).lineHeight))+2)));
    await el('.dj-month-summary').click();
    await el('#monthly').getByText('月稿最后一句。').waitFor();
    await closeSummary();
    await el('.dj-order button').click();
    assert.deepEqual((await dates()).slice(-2),['2025-09-30','2025-09']);
    await el('.dj-order button').click();
    const rated=page.waitForResponse(r=>r.url().endsWith('/daily-scores?date=2025-09-30'));
    await el('.dj-tl [data-date="2025-09-30"]').click();
    await el('.dj-read').getByText(/我给今天打八分/).waitFor();
    const response=await rated;
    assert.equal(response.status(),200);
    // 详情刷新可能取消第一条读请求。单日评分已经生效时才能编辑，归档和月历只能先显示只读分数。
    const detailScore=el('button[data-dj="score"][data-date="2025-09-30"]');
    await detailScore.waitFor();
    assert.equal(await detailScore.textContent(),'8分');
    await page.goBack();
    await el('.dj-top [data-dj=calendar]').click();
    await el('.dj-days [data-value="2025-09-30"]').waitFor();
    assert.equal(await el('.dj-days [data-value="2025-09-30"]').getAttribute('data-points'),'8');
    await page.keyboard.press('Escape');
    await frame.waitFor({state:'hidden'});
    await el('.dj-when').click();
    const indexRead=page.waitForResponse(response=>response.url().endsWith('/assistant/monthly'));
    await el('[data-dj=allmonths]').click();
    await indexRead;
    await el('.dj-month-summary[data-month="2024-12"]').waitFor();
    await el('.dj-month-summary[data-month="2025-01"]').waitFor();
    await el('.dj-week[data-week="2025-09-15"]').waitFor();
    assert.equal(await el('.dj-month-summary[data-month="2025-09"]').count(),1);
    assert.equal(requests.filter(([from])=>from===null).length,1);
    assert.equal(requests.filter(([from,to])=>from<='2025-09'&&to>='2025-09').length,1);
    assert(lines.some(params=>params.get('dates')?.includes('2025-09-30')));
    assert.deepEqual(errors,[]);
    console.log(width,'passed',JSON.stringify({hit,folded,expanded,requests}));
    await ctx.close();
  }
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
