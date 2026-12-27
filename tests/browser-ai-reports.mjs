// Synthetic, in-memory API only. Serve the built workbench and its assets from local files.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {frontendSource} from './frontend-client.mjs';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const origin = 'http://127.0.0.1:8792';
const rows = [
  {id:'a',author:'阿雅',content:'2026-12-03\n# 读书笔记整理好了\n\n核对了上个月的摘录。',created_at:'2026-12-04T02:19:00Z'},
  {id:'b',author:'二哈',content:'2026-12-03\n把周末的选题分了组。下周讨论。',created_at:'2026-12-04T01:10:00Z'},
  {id:'c',author:'二哈',content:'2026-12-03\n## 校对进展\n**第二份**\n- 跨月检查',created_at:'2026-12-04T01:05:00Z'},
  {id:'d',author:'ChatGPT-dot小鱼',content:'2026-12-02\n复核了三篇文章的配图。明天继续。',created_at:'2026-12-03T01:05:00Z'},
  ...Array.from({length:96},(_,i)=>({id:'r'+i,author:'阿雅',content:'2026-10-31\n历史记录 '+i,created_at:'2026-12-02T17:00:00Z'})),
  {id:'late',author:'二哈',content:'2026-11-30\n# 补交稿\n只在第二页的正文。跨月检查',created_at:'2026-12-02T16:00:00Z'},
  {id:'x',author:'"><img src=x onerror=alert(1)>',content:'2026-11-30\n# <svg onload=alert(1)>\n<script>alert(1)</script>',created_at:'2026-12-02T15:59:00Z'}
];
const weekly = [
  {account:'V字',period_type:'weekly',period_start:'2026-12-14',period_end:'2026-12-20',summary_md:'署名：二哈\n状态：等主人确认\n## 写作技能包升级草案\n本周先调整标题。'},
  {account:'V字',period_type:'weekly',period_start:'2026-12-07',period_end:'2026-12-13',summary_md:'作者：二哈\n状态：已生效\n## 生效步骤\n已更换写作规则。'},
  {account:'V字',period_type:'weekly',period_start:'2026-11-30',period_end:'2026-12-06',summary_md:'往期记录，保留原文。'}
];
const source = await frontendSource() + `
  const probe = globalThis.probe = {rows:${JSON.stringify(rows)},weekly:${JSON.stringify(weekly)},paths:[],loadAiReports,state,runtime};
  api = async path => {
    probe.paths.push(path);
    const list = path.startsWith('/review/reports?') ? probe.weekly : probe.rows;
    const offset = Number(path.split('offset=')[1]);
    const response = {items:list.slice(offset,offset+100),has_more:list.length>offset+100};
    if (probe.hold) await probe.hold;
    return response;
  };
  state.me={id:'synthetic',login:true};
  readRoute();
  renderShell();
`;
const browser = await chromium.launch();
try {
  for (const [width,skin] of [[320,'sketch'],[390,'night'],[1366,'journal'],[390,'warm'],[1366,'plain']]) {
    const mobile = width < 768;
    const context = await browser.newContext({serviceWorkers:'block',viewport:{width,height:900},isMobile:mobile,hasTouch:mobile,
      locale:'zh-CN',timezoneId:'America/Los_Angeles'});
    const errors = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.href === origin+'/api/v1/sync-marker') return route.fulfill({json:{data:{revision:1}}});
      if (url.origin !== origin || !/^\/(?:[\w.-]+\.(?:css|js|svg|webp|webmanifest))?$/.test(url.pathname)) {
        errors.push(url.pathname); return route.abort();
      }
      if (url.pathname === '/app.js') return route.fulfill({contentType:'text/javascript',body:source});
      return route.fulfill({path:new URL('../public'+(url.pathname === '/' ? '/index.html' : url.pathname),import.meta.url).pathname});
    });
    await context.addInitScript(value => localStorage.setItem('haoduoyu.skin',value),skin);
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2026-12-04T03:00:00Z'));
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { errors.push(dialog.message()); void dialog.dismiss(); });
    const el = s => page.locator(s), click = s => mobile ? el(s).tap() : el(s).click();
    const snapshot = async name => {
      const over = await page.evaluate(() => [...document.querySelectorAll('#ai-reports, #ai-reports *')].filter(el =>
        el.clientWidth && el.scrollWidth > el.clientWidth + 1 && !el.matches('#ai-report-panel-title,select,input,.ai-read-title,.review-weekly-preview')).map(el=>el.className || el.id));
      assert.deepEqual(over,[],name+' '+width+' '+over);
      assert.ok(await el(".ai-read-copy:visible").evaluateAll(nodes => nodes.every(node => node.clientWidth >= 150)), name+" title width "+width);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      if (process.env.SHOTS) await page.screenshot({path:process.env.SHOTS+'/'+width+'-'+skin+'-'+name+'.png'});
    };
    await page.goto(origin+'/?page=ai-reports');
    await el('#page-content[aria-busy=false]').waitFor();
    assert.deepEqual(errors,[]);
    assert.equal(await el('[data-ai-row]').count(),4);
    assert.equal(await el('[data-ai-row][open],.ai-report-markdown').count(),0);
    await snapshot('reader');
    await click('[data-ai-row=b] summary');
    await el('[data-ai-row=b] .ai-report-markdown').waitFor();
    assert.equal(await el('[data-ai-row][open]').count(),1);
    await click('[data-ai-unfold]');
    assert.equal(await el('[data-ai-row][open] .ai-report-markdown').count(),4);
    await snapshot('expanded');
    await click('[data-ai-unfold]');
    assert.equal(await el('[data-ai-row][open]').count(),0);
    await click('[data-ai-report-month="-1"]');
    await click('#ai-report-date-title');
    await snapshot('calendar');
    await click('[data-ai-report-select="2026-11-30"]');
    await click('[data-ai-unfold]');
    const original = await el('[data-ai-row=late] .ai-report-markdown').innerText();
    assert.match(original,/只在第二页/);
    assert.equal(await el('[data-ai-row=x] img, [data-ai-row=x] script, [data-ai-row=x] svg[onload]').count(),0);
    await snapshot('work');
    await el('#ai-read-by').selectOption('二哈');
    await el('#ai-read-axis').selectOption('submitted');
    assert.equal(await el('[data-ai-row]').count(),0);
    await click('[data-ai-report-month="1"]');
    await click('#ai-report-date-title');
    await click('[data-ai-report-select="2026-12-03"]');
    assert.equal(await el('[data-ai-row]').count(),1);
    await click('[data-ai-row=late] summary');
    await el('[data-ai-row=late] .ai-report-markdown').waitFor();
    assert.equal(await el('[data-ai-row=late] .ai-report-markdown').innerText(),original);
    assert.match(await el('[data-ai-row=late] summary').innerText(),/2026-11-30.*00:00/s);
    await snapshot('submitted');
    await el('#ai-read-axis').selectOption('work');
    // Android keyboards may finish the composition without a further input event.
    await el('#ai-read-query').evaluate(field => {
      field.value='跨月检查';
      field.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
      field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
    });
    assert.equal(await el('[data-ai-row]').count(),2);
    await snapshot('search');
    await el('#ai-read-query').fill('只在第二页');
    assert.equal(await el('[data-ai-row]').count(),1);
    await el('#ai-read-query').fill('二哈');
    assert.equal(await el('[data-ai-row]').count(),3);
    await click('[data-ai-clear]');
    assert.deepEqual(await page.evaluate(()=>probe.paths),['/ai-reports?offset=0','/ai-reports?offset=100']);
    await click('[data-ai-row=b] summary');
    await el('[data-ai-row=b] .ai-report-markdown').waitFor();
    assert.equal(await page.evaluate(async () => {
      const before = document.querySelector('[data-ai-row=b]');
      await probe.loadAiReports({silent:true});
      return before === document.querySelector('[data-ai-row=b]');
    }),true);
    await page.evaluate(async () => {
      probe.rows[1] = {...probe.rows[1],content:'2026-12-03\n更新了分组。核对后补记。'};
      await probe.loadAiReports({silent:true});
    });
    assert.match(await el('[data-ai-row=b][open] .ai-report-markdown').innerText(),/核对后补记/);
    await click('[data-ai-daily-tab=weekly]');
    await click('.review-weekly-older > summary');
    assert.deepEqual(await el('.ai-weekly-state').allTextContents(),['等主人确认','已生效','状态未注明']);
    assert.deepEqual(await el('.ai-weekly-sign').allTextContents(),['二哈','二哈','未署名']);
    await snapshot('weekly');
    // The previous login's slow daily and weekly reads finish only after a fresh login on the same DOM.
    await page.evaluate(async () => {
      probe.hold=new Promise(resolve=>probe.release=resolve);
      probe.old=probe.loadAiReports({silent:true});
      probe.state.me=null;
      probe.runtime.sessionEpoch++;
      probe.hold=null;
      probe.rows=[]; probe.weekly=[];
      probe.state.me={id:'synthetic',login:true};
      await probe.loadAiReports({silent:true});
      probe.release();
      await probe.old;
    });
    assert.equal(await el('#ai-weekly-status').innerText(),'还没有周报。');
    await click('[data-ai-daily-tab=reports]');
    assert.equal(await el('#ai-report-list-status').innerText(),'还没有日报。');
    assert.equal(await el('[data-ai-row], .review-weekly, #ai-read-by option:not([value=""])').count(),0);
    await snapshot('empty');
    // Reject late data even when an identity switch precedes the epoch change.
    await page.evaluate(async () => {
      probe.rows = [{id:'old',author:'前一个身份',content:'2026-12-03\n旧回包',created_at:'2026-12-04T01:00:00Z'}];
      probe.hold=new Promise(resolve=>probe.release=resolve);
      const old=probe.loadAiReports({silent:true});
      probe.hold=null;
      probe.state.me={id:'second',login:true};
      probe.release();
      await old;
    });
    assert.doesNotMatch(await el('#ai-reports').textContent(),/前一个身份|旧回包/);
    assert.deepEqual(errors,[]);
    console.log(width,skin,'ok');
    await context.close();
  }
} finally { await browser.close(); }
