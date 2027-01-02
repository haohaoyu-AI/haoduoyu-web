// 运行 npm run build 后走隔离 Worker。只使用合成日记和本机回环地址。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {USERNAME,PASSWORD} from './harness.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const server=spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs','--calendar','--diary-list'],
  {cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit']});
const path='/api/v1/assistant/yearly';
const sample=`# 窗台上的四季

这一年，我在窗台上养了三盆香草，也开始留心一天里光线的变化。

## 春天，从一颗种子开始

三月播下罗勒，等了整整九天，才看见第一片嫩叶。那天我给它拍了张照片。

## 留下来的小习惯

- **清晨**，浇水前先摸一摸土。
- **周末**，用铅笔记下新长出的叶子。
- **换季**，把多出的枝条送给朋友。

> 明年，想试着种一株迷迭香。

## 一些值得记住的日子

| 时节 | 小事 |
| --- | --- |
| 初夏 | 第一次做薄荷茶 |
| 深秋 | 收好第一袋种子 |

## 冬天的收获

十二月整理照片，把春天的第一片叶子和秋天的最后一枝薄荷排在一起，刚好做成一张书签。那天的阳光，从窗台一直照到餐桌。

## 给明年的小纸条

窗台很小，摆下三盆已经刚好。明年试试给每盆植物写张卡片，把它们开花的日子也记下来。

`+Array.from({length:24},(_,i)=>'第 '+(i+1)+' 张观察卡片。').join('\n\n')+'\n\n最后一页。';
const tag='.dj-year-tag',close='.modal-head [data-action=close-modal]',editor='#yearly textarea',submit='#yearly .primary';
const tab=name=>'.dj-calendar-tabs [data-value="'+name+'"]';

async function walk(browser,{origin,today},width,height,offset) {
  const mobile=width<768,errors=[],visits=[],diaryReads=[];
  const ctx=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:width===360?2:1,
    locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block',reducedMotion:'reduce'});
  const page=await ctx.newPage(),el=s=>page.locator(s);
  const use=async s=>mobile?el(s).tap():el(s).click();
  const year=String(Number(today.slice(0,4))-offset),prior=String(Number(year)-1);
  const io={};
  const shot=async name=>{
    if (process.env.SHOTS) await page.screenshot({path:process.env.SHOTS+'/'+width+'-year-'+name+'.png',animations:'disabled'});
  };
  const write=async (which,body)=>{
    const response=await ctx.request.post(origin+'/api/v1/assistant/'+which,{headers:{Origin:origin,'X-Public-Business':'1'},data:body});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).data;
  };
  page.setDefaultTimeout(20000);
  page.on('pageerror',e=>errors.push(e.message));
  await ctx.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if (url.origin!==origin) {
      if (url.hostname==='external.invalid') errors.push('请求了 Markdown 图片');
      return route.abort();
    }
    if (url.pathname===path) {
      const method=request.method();
      visits.push(method+' '+(url.search||request.postDataJSON().year));
      if (!/^[a-f0-9]{64}$/.test(request.headers()['x-diary-owner'])) errors.push('缺少主人标识');
      if (io.fail===method) return route.fulfill({status:503,json:{error:{message:'合成断网'}}});
      if (io.hold) {
        const gate=io.hold;
        io.hold=null;
        await gate.release.promise;
        return route.fulfill({json:{data:{year,version:9,markdown:'已关闭的窗口'}}});
      }
    }
    if (/\/(drive-archive\/diaries|assistant\/(?:days|week|monthly|weekly)|daily-scores)(?:\/|$)/.test(url.pathname))
      diaryReads.push(url.pathname+url.search);
    if (/\/(ai|ai-reports|generate)(\/|$)/.test(url.pathname) && request.method()==='POST') errors.push('意外调用 AI');
    return route.continue();
  });
  try {
    await page.goto(origin+'/?page=todos');
    await page.fill('#username',USERNAME);
    await page.fill('#password',PASSWORD);
    await page.click('#login-form button[type=submit]');
    await el('.shell[data-user]').waitFor();
    await write('monthly',{month:prior+'-12',markdown:'合成月小结',version:0});
    await write('yearly',{year:prior,markdown:sample,version:0});
    await use(mobile?'.mobile-nav [data-nav=diary]':'.nav-list [data-nav=diary]');
    await el('.dj-top [data-dj=calendar]').waitFor();
    await use('.dj-top [data-dj=calendar]');
    await el('.dj-days').waitFor();
    assert.equal(await el(tag).count(),0);
    await use(tab('year'));
    for (let i=0;i<offset;i++) await use('.dj-period [data-value=prev]');
    await el(tag+'[data-year="'+year+'"]').waitFor();
    await use('.dj-calendar-title');
    await el('.dj-decade').waitFor();
    assert.equal(await el(tag).count(),0);
    if (year.endsWith('0')) await use('.dj-period [data-value=prev]');
    await use('.dj-decade [data-value="'+prior+'"]');
    await el(tag+'[data-year="'+prior+'"]').waitFor();
    await el('.dj-month-cell [data-month="'+prior+'-12"]').waitFor();
    // 时间来信模块在进入日记页时仅按需查询上一年度（如 2026）一次，切换月份和年份不再触发额外年度查询。
  const prevYear = String(Number(today.slice(0, 4)) - 1);
  assert.ok(visits.every(v => v === 'GET ?year=' + prevYear) && visits.length <= 1, '日常切换月份和年份不查额外年度总结');
  visits.length = 0;
    assert.ok(await el('.dj-period').evaluate(n=>{
      const boxes=[...n.querySelectorAll('button')].map(b=>b.getBoundingClientRect());
      return n.scrollWidth<=n.clientWidth+1 && boxes.every((b,i)=>!i||b.left>=boxes[i-1].right-1);
    }),'窄屏上书签不挤压其他按钮');
    await shot('bookmark');
    const before=diaryReads.slice();
    await use(tag);
    await el('#yearly h1').getByText('窗台上的四季').waitFor();
    assert.deepEqual(visits,['GET ?year='+prior]);
    assert.equal(await el('#yearly strong').count(),3);
    assert.equal(await el('#yearly table').count(),1);
    assert.match(await el('#modal-title').innerText(),new RegExp(prior));
    assert.equal(await el('#modal-title').evaluate(title=>{
      const range=document.createRange();
      range.selectNodeContents(title);
      return range.getClientRects().length;
    }),1,'标题不换行');
    assert.deepEqual(await el('#overlay .modal').boundingBox(),{x:0,y:0,width,height});
    assert.ok(await el('#overlay .modal-body').evaluate(n=>n.scrollWidth<=n.clientWidth+1 && n.scrollHeight>n.clientHeight));
    await shot('read');
    await el('#yearly').getByText('最后一页。').scrollIntoViewIfNeeded();
    assert.ok((await el(close).boundingBox()).y<80);
    await use(close);
    await el('#yearly').waitFor({state:'detached'});
    assert.equal(await el(tag).getAttribute('data-year'),prior);
    assert.deepEqual(diaryReads,before,'打开、滚动和关闭年稿不重复读取日记、评分或周月稿');
    await use('.dj-month-cell [data-month="'+prior+'-12"]');
    await el('#monthly').getByText('合成月小结').waitFor();
    await use(close);
    await use('.dj-period [data-value=next]');
    await el(tag+'[data-year="'+year+'"]').waitFor();
    io.fail='GET';
    await use(tag);
    await el('#yearly [role=alert]').waitFor();
    assert.equal(await el('#yearly .dj-year-empty').count(),0,'读取失败不能误认为空年');
    delete io.fail;
    await use('#yearly button');
    await el('.dj-year-empty').waitFor();
    await use('#yearly button');
    await el(editor).fill('未保存的练习');
    await use(close);
    await use('[data-action=keep-modal]');
    assert.equal(await el(editor).inputValue(),'未保存的练习');
    const original='## 新一年的练习\n\n- **第一周** 读一本书。\n\n<script>throw 1</script>\n\n![示例](https://external.invalid/a)';
    await el(editor).fill(original);
    io.fail='POST';
    await use(submit);
    await el('#yearly [role=alert]').getByText(/未能确认保存/).waitFor();
    assert.equal(await el(editor).inputValue(),original);
    delete io.fail;
    await use(submit);
    await el('#yearly h2').waitFor();
    assert.equal(await el('#yearly script, #yearly img').count(),0);
    assert.deepEqual(visits,['GET ?year='+prior,'GET ?year='+year,'GET ?year='+year,'POST '+year,'POST '+year]);
    await use('.dj-year-edit');
    assert.equal(await el(editor).inputValue(),original);
    const mine='## 我的修订\n\n周末去图书馆。';
    await el(editor).fill(mine);
    const theirs='## 另一端的修订\n\n保留这段文字。';
    await write('yearly',{year,markdown:theirs,version:1});
    await use(submit);
    await el('.dj-year-compare button').waitFor();
    assert.equal(await el(editor).inputValue(),mine);
    assert.ok(await el(submit).isDisabled());
    await use('.dj-year-compare button');
    await el('.dj-year-compare h2').getByText('另一端的修订').waitFor();
    assert.ok(await el(submit).isDisabled());
    assert.equal(await el(editor).inputValue(),mine);
    await el(editor).fill(theirs+'\n\n'+mine);
    await el('.dj-year-compare input').check();
    await use(submit);
    await el('#yearly .dj-markdown').getByText('周末去图书馆。').waitFor();
    assert.equal(await el('#yearly h2').count(),2);
    await use(close);
    const get=async query=>(await (await ctx.request.get(origin+path+'?year='+year+query)).json()).data;
    assert.deepEqual(await get(''),{year,version:3,markdown:theirs+'\n\n'+mine});
    assert.equal((await get('&version=1')).markdown,original);
    assert.equal((await get('&version=2')).markdown,theirs);
    // 旧弹窗的迟到响应不能盖住另一年的年稿。
    const gate=io.hold={release:Promise.withResolvers()};
    const requested=page.waitForRequest(origin+path+'?year='+year);
    await use(tag);
    await requested;
    await use(close);
    await use('.dj-period [data-value=prev]');
    await use(tag);
    await el('#yearly h1').waitFor();
    gate.release.resolve();
    await use('.dj-year-edit');
    assert.equal(await el(editor).inputValue(),sample);
    await shot('edit');
    await use('#yearly .form-actions [type=button]');
    await el('#yearly h1').waitFor();
    await page.keyboard.press('Escape');
    await el('#yearly').waitFor({state:'detached'});
    assert.deepEqual(visits.slice(5),['POST '+year,'GET ?year='+year,'POST '+year,'GET ?year='+year,'GET ?year='+prior]);
    assert.deepEqual(errors,[]);
    console.log('通过',width,height,'空稿、读写、年度切换、网络失败、冲突核对、版本及月小结');
  } catch(error) {
    await shot('error');
    console.error({width,errors,visits,diaryReads});
    throw error;
  } finally { await ctx.close(); }
}

let browser;
try {
  const site=JSON.parse(String((await once(server.stdout,'data'))[0]));
  assert.equal(new URL(site.origin).hostname,'127.0.0.1');
  browser=await chromium.launch();
  for (const size of [[360,785,0],[320,568,2],[1440,900,4],[390,844,6]]) await walk(browser,site,...size);
} finally {
  await browser?.close();
  server.kill();
}
