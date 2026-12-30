// Reproduce the independent review in Chromium, using only an isolated synthetic site.
const assert = require('node:assert/strict');
const {devices} = require('playwright-core');
const {record} = require('./pwa-press-probe.cjs');
const {checkTransparentPress} = require('./pwa-transparent-press.cjs');

async function installedContext(browser, mobile) {
  const context = await browser.newContext({...mobile ? devices['Pixel 7'] : {viewport:{width:1366,height:900}},serviceWorkers:'block'});
  await context.addInitScript(() => {
    const native = window.matchMedia.bind(window);
    window.matchMedia = q => q === '(display-mode: standalone)' ? native('(min-width: 0px)') : native(q);
    let hidden = false;
    Object.defineProperty(document,'visibilityState',{get:() => hidden ? 'hidden' : 'visible'});
    Object.defineProperty(document,'hidden',{get:() => hidden});
    window.trip = duration => {
      // Only the synthetic visibility event sees the old time. Rendering, animation and request clocks stay real.
      const now = Date.now;
      hidden = true;
      try { Date.now = () => now() - duration; document.dispatchEvent(new Event('visibilitychange')); }
      finally { Date.now = now; }
      hidden = false; document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  return context;
}
async function checkGestures(page) {
  const nav = page.locator('.mobile-nav-item[data-nav=todos]');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type,point) => cdp.send('Input.dispatchTouchEvent',{type,touchPoints:point ? [point] : []});
  const center = async el => {
    await el.scrollIntoViewIfNeeded(); const box=await el.boundingBox();
    return {x:box.x+box.width/2,y:box.y+box.height/2};
  };
  try {
    const point=await center(nav);
    await nav.evaluate(el=>{
      const observer=new MutationObserver(()=>{
        if (el.hasAttribute('data-touch-pressed')) return;
        const effect=el.getAnimations().map(a=>a.effect).find(effect=>effect.getKeyframes().some(frame=>frame.filter));
        window.releaseDuration=effect?.getTiming().duration;
        observer.disconnect();
      });
      observer.observe(el,{attributes:true,attributeFilter:['data-touch-pressed']});
    });
    await nav.evaluate(el=>el.addEventListener('pointerdown',()=>{
      window.pressAtContact=getComputedStyle(el).filter;
    },{once:true}));
    await touch('touchStart',point);
    const pressAtContact=await page.evaluate(()=>window.pressAtContact);
    assert.equal(pressAtContact,'brightness(0.88)');
    await touch('touchEnd');
    await page.waitForFunction(()=>!document.querySelector('[data-touch-pressed]'));
    const releaseDuration=await page.evaluate(()=>window.releaseDuration);
    assert.equal(releaseDuration,100);
    const rows=page.locator('#todo-items .daily-todo-text');
    const start=await center(rows.nth(3));
    const initialScroll=await page.evaluate(()=>window.scrollY);
    await page.evaluate(()=>{
      window.dragPainted=false;
      new MutationObserver(records=>{if(records.length) window.dragPainted=true;})
        .observe(document.querySelector('#todo-items'),{attributes:true,subtree:true,attributeFilter:['data-touch-pressed']});
    });
    await touch('touchStart',start);
    for (let step=1;step<=12;step++) {
      await page.waitForTimeout(step===1?16:30);
      await touch('touchMove',{x:start.x,y:start.y-8*step});
    }
    await touch('touchEnd');
    const dragPainted=await page.evaluate(()=>window.dragPainted), scrolled=await page.evaluate(()=>window.scrollY)-initialScroll;
    assert.equal(dragPainted,false);
    assert.ok(scrolled>0);
    assert.equal(await page.locator('#todo-items input:checked').count(),0);
    const tap=rows.nth(6);
    await tap.evaluate(el=>{
      el.addEventListener('pointerup',()=>{window.tapReleaseFilter=getComputedStyle(el).filter;},{once:true});
    });
    await touch('touchStart',await center(tap)); await touch('touchEnd');
    const tapReleaseFilter=await page.evaluate(()=>window.tapReleaseFilter);
    assert.equal(tapReleaseFilter,'brightness(0.88)');
    await page.waitForFunction(()=>!document.querySelector('[data-touch-pressed]'));
    return {pressAtContact,tapReleaseFilter,releaseDuration,dragPainted,scrolled};
  } finally {await cdp.detach();}
}
async function checkDesktopBack(browser,origin) {
  const page=await browser.newPage({viewport:{width:1366,height:900},serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  try {
    await page.goto(origin+'/?page=review');
    await page.locator('#content-review').waitFor();
    await page.locator('#page-content[aria-busy=false]').waitFor();
    const reviewUrl=page.url();
    await page.locator('.nav-item[data-nav=todos]:visible').click();
    await page.locator('#daily-todos').waitFor();
    await page.goBack();
    await page.locator('#content-review').waitFor();
    await page.locator('#page-content[aria-busy=false]').waitFor();
    assert.equal(page.url(),reviewUrl);
    assert.deepEqual(errors,[]);
    record('desktop-review-back',{route:'review → todos → review',pageErrors:errors});
  } finally {await page.close();}
}
async function checkReview(browser,origin) {
  await checkDesktopBack(browser,origin);
  const desktop=await installedContext(browser,false);
  try {
    const p=await desktop.newPage(); await p.goto(origin+'/?page=settings&tab=appearance');
    await p.locator('#page-content[aria-busy=false]').waitFor();
    assert.equal(await p.locator('#touch-vibration').count(),0);
    assert.equal(await p.evaluate(()=>matchMedia('(pointer:coarse)').matches),false);
    const media=await p.evaluate(()=>[...document.styleSheets].filter(sheet=>sheet.href?.includes('/mobile.css'))
      .flatMap(sheet=>[...sheet.cssRules]).find(rule=>rule.conditionText && rule.cssText.includes('[data-touch-pressed]'))?.conditionText);
    assert.equal(media,'(pointer: coarse)');
  } finally {await desktop.close();}
  const context=await installedContext(browser,true);
  try {
    const page=await context.newPage();
    let ideas=0, changed=false, reports=0, reportText='合成汇报 第一版', revision=1, markers=0;
    // Auto sync asks this one number first; pages are re-read only after it moves (another device saved).
    await context.route('**/api/v1/sync-marker',route=>{markers++;return route.fulfill({json:{data:{revision}}});});
    // Returns closer than 5 s to the previous check count as the same return.
    const settle=()=>page.waitForTimeout(5500);
    await context.route('**/api/v1/todos?*',route=>{
      const date=new URL(route.request().url()).searchParams.get('date'), timestamp=date+'T01:00:00Z';
      const items=Array.from({length:35},(_,i)=>({id:'00000000-0000-4000-8000-'+String(i).padStart(12,'0'),
        date,text:'合成待办 '+i,completed:false,deleted_at:null,version:1,created_at:timestamp,updated_at:timestamp}));
      return route.fulfill({json:{data:{items,date,today:date,completed_mode:'strike',preferences_version:1}}});
    });
    await context.route('**/api/v1/ideas',async route=>{
      ideas++;
      return route.fulfill({json:{data:{items:changed ? [{id:'test',text:'更新后的想法',todos:[],status:'idea',date:'2026-01-01'}] : []}}});
    });
    // AI 日报（2026-12-16 起只有日报和周报）：一份说昨天工作的汇报，今天打开时整篇摆在最上面。
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
    const yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
    await context.route('**/api/v1/ai-reports?*',async route=>{
      reports++;
      return route.fulfill({json:{data:{items:[{id:'00000000-0000-4000-8000-000000000a01',author:'GPT',
        content:yesterday+'\n'+reportText,created_at:new Date().toISOString()}],has_more:false}}});
    });
    await page.goto(origin+'/?page=todos');
    await page.locator('#page-content[aria-busy=false]').waitFor();
    await checkTransparentPress(page);
    const gestures=await checkGestures(page);
    await page.goto(origin+'/?page=settings&tab=appearance');
    await page.locator('#touch-vibration').waitFor();
    const picker=page.locator('[data-action=settings-picker]');
    const ai=page.locator('[data-action=settings-tab][data-tab=ai]');
    assert.equal(await picker.getAttribute('aria-expanded'),'false');
    await picker.tap();
    assert.equal(await picker.getAttribute('aria-expanded'),'true');
    await ai.tap();
    await page.waitForFunction(()=>document.activeElement?.dataset.action==='settings-picker' &&
      document.activeElement.getAttribute('aria-expanded')==='false');
    assert.equal(await ai.getAttribute('aria-pressed'),'true');
    assert.equal(await ai.isVisible(),false);
    assert.match(await picker.innerText(),/API 管理/);
    assert.equal(new URL(page.url()).searchParams.get('tab'),'ai');
    await page.goto(origin+'/?page=ideas');
    await page.locator('#page-content[aria-busy=false]').waitFor();
    const first=ideas;assert.ok(first>=1);
    await page.evaluate(()=>{
      window.before=document.querySelector('.ideas-page');
      for(let i=0;i<4;i++) window.trip(1000);
    });
    await page.waitForTimeout(150);assert.equal(ideas,first);
    await settle(); const asked=markers;
    await page.evaluate(()=>window.trip(31000)); await page.waitForTimeout(400);
    assert.equal(markers,asked+1,'a return asks the change number once');
    assert.equal(ideas,first,'nothing changed elsewhere: no page re-read');
    assert.ok(await page.evaluate(()=>window.before===document.querySelector('.ideas-page')));
    changed=true; revision++;
    await settle(); await page.evaluate(()=>window.trip(31000));
    await page.getByText('更新后的想法',{exact:true}).waitFor();
    assert.equal(await page.locator('.ideas-page.entry-ready').count(),0);
    await page.goto(origin+'/?page=ai-reports');
    await page.locator('#page-content[aria-busy=false]').waitFor();
    await page.getByText('合成汇报 第一版',{exact:true}).waitFor();
    const reads=reports;
    await page.evaluate(()=>{
      window.before=document.querySelector('#ai-report-list').firstElementChild;
      window.blinked=false;
      new MutationObserver(()=>{if(!document.querySelector('#ai-report-list')?.childElementCount) window.blinked=true;})
        .observe(document.querySelector('#ai-report-list'),{childList:true,subtree:true});
      window.trip(31000);
    });
    await page.waitForTimeout(400);
    assert.equal(reports,reads,'unchanged number: AI 日报 is not re-read');
    assert.ok(await page.evaluate(()=>!window.blinked && window.before && window.before===document.querySelector('#ai-report-list').firstElementChild));
    reportText='合成汇报 第二版'; revision++;
    await settle(); await page.evaluate(()=>window.trip(31000));
    await page.getByText('合成汇报 第二版',{exact:true}).waitFor();
    assert.ok(reports>reads,'a moved number re-reads AI 日报');
    assert.equal(await page.locator('[data-ai-daily-tab]').count(),2);
    assert.equal(await page.locator('.ai-decision-top, [data-ai-decision-history], #ai-onepage').count(),0);
    assert.equal(await page.evaluate(()=>window.blinked),false);
    record('independent-review',{settingsFocus:'ai',...gestures,rapidTrips:4,
      rapidIdeaReads:0,unchangedIdeaReads:0,unchangedNodePreserved:true,changedIdeasAnimated:false,reportLoadingFlash:false,desktopVibrationSetting:false});
  } finally {await context.close();}
}
module.exports={checkReview};
