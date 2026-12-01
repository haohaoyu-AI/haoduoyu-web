// Reproduce the independent review in Chromium, using only an isolated synthetic site.
const assert = require('node:assert/strict');
const {devices} = require('playwright-core');
const {record} = require('./pwa-press-probe.cjs');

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
    await touch('touchStart',point);
    assert.equal(await nav.evaluate(el=>getComputedStyle(el).filter),'brightness(0.88)');
    await touch('touchEnd');
    await page.waitForFunction(()=>!document.querySelector('[data-touch-pressed]'));
    await page.evaluate(()=>{
      const list=document.createElement('ul');list.style.cssText='height:170px;overflow:auto;position:fixed;top:100px;left:20px;z-index:100000;background:white';
      for(let i=0;i<30;i++) { const li=document.createElement('li'); li.className='daily-todo-row';
        li.innerHTML='<button class="daily-todo-text" style="height:50px">合成待办</button>';list.append(li); }
      list.id='drag-fixture'; document.body.append(list);
      window.dragPainted=false;
      new MutationObserver(records=>{if(records.length) window.dragPainted=true;})
        .observe(list,{attributes:true,subtree:true,attributeFilter:['data-touch-pressed']});
    });
    const row=page.locator('#drag-fixture button').nth(2),start=await center(row);
    await touch('touchStart',start);
    for (let step=1;step<=12;step++) {
      await page.waitForTimeout(step===1?16:30);
      await touch('touchMove',{x:start.x,y:start.y-8*step});
    }
    await touch('touchEnd');
    assert.equal(await page.evaluate(()=>window.dragPainted),false);
    assert.ok(await page.locator('#drag-fixture').evaluate(el=>el.scrollTop)>0);
    const tap=page.locator('#drag-fixture button').nth(6);
    await tap.evaluate(el=>{
      el.addEventListener('pointerup',()=>{window.tapReleaseFilter=getComputedStyle(el).filter;},{once:true});
    });
    await touch('touchStart',await center(tap)); await touch('touchEnd');
    assert.equal(await page.evaluate(()=>window.tapReleaseFilter),'brightness(0.88)');
    await page.waitForFunction(()=>!document.querySelector('[data-touch-pressed]'));
    await page.locator('#drag-fixture').evaluate(el=>el.remove());
  } finally {await cdp.detach();}
}
async function checkReview(browser,origin) {
  const desktop=await installedContext(browser,false);
  try {
    const p=await desktop.newPage(); await p.goto(origin+'/?page=settings');
    await p.locator('#page-content[aria-busy=false]').waitFor();
    assert.equal(await p.locator('#touch-vibration').count(),0);
    assert.equal(await p.evaluate(()=>matchMedia('(pointer:coarse)').matches),false);
  } finally {await desktop.close();}
  const context=await installedContext(browser,true);
  try {
    const page=await context.newPage();
    let ideas=0, changed=false, reminders=0;
    await context.route('**/api/v1/ideas',async route=>{
      ideas++;
      return route.fulfill({json:{data:{items:changed ? [{id:'test',text:'更新后的想法',todos:[],status:'idea',date:'2026-01-01'}] : []}}});
    });
    await context.route('**/api/v1/work-reminders?*',async route=>{
      reminders++;
      return route.fulfill({json:{data:{items:[],date:'2026-01-01'}}});
    });
    await page.goto(origin+'/?page=todos');
    await page.locator('#page-content[aria-busy=false]').waitFor();
    await checkGestures(page);
    await page.goto(origin+'/?page=settings');
    await page.locator('#touch-vibration').waitFor();
    await page.locator('[data-action=settings-tab][data-tab=ai]:visible').tap();
    await page.waitForFunction(()=>document.activeElement?.dataset.tab==='ai');
    await page.goto(origin+'/?page=ideas');
    await page.locator('#page-content[aria-busy=false]').waitFor();
    const first=ideas;assert.ok(first>=1);
    await page.evaluate(()=>{
      window.before=document.querySelector('.ideas-page');
      for(let i=0;i<4;i++) window.trip(1000);
    });
    await page.waitForTimeout(150);assert.equal(ideas,first);
    await page.evaluate(()=>window.trip(31000)); await page.waitForTimeout(250);
    assert.equal(ideas,first+1);
    assert.ok(await page.evaluate(()=>window.before===document.querySelector('.ideas-page')));
    changed=true;
    await page.evaluate(()=>window.trip(31000));
    await page.getByText('更新后的想法',{exact:true}).waitFor();
    assert.equal(await page.locator('.ideas-page.entry-ready').count(),0);
    await page.goto(origin+'/?page=ai-reports');
    await page.locator('#page-content[aria-busy=false]').waitFor();
    const reads=reminders;
    await page.evaluate(()=>{
      window.before=document.querySelector('#ai-reminder-list').firstElementChild;
      window.blinked=false;
      new MutationObserver(()=>{if(document.querySelector('#ai-reminder-status')?.textContent.includes('正在读取')) window.blinked=true;})
        .observe(document.querySelector('#ai-reminder-status'),{childList:true,subtree:true});
      window.trip(31000);
    });
    await page.waitForTimeout(300);
    assert.equal(reminders,reads+1);
    assert.ok(await page.evaluate(()=>!window.blinked && window.before && window.before===document.querySelector('#ai-reminder-list').firstElementChild));
    record('independent-review',{settingsFocus:'ai',quickTaps:'brightness(0.88)',slowDragPressed:false,rapidTrips:4,
      rapidIdeaReads:0,unchangedIdeaReads:1,unchangedNodePreserved:true,changedIdeasAnimated:false,reminderLoadingFlash:false,desktopVibrationSetting:false});
  } finally {await context.close();}
}
module.exports={checkReview};
