// Widget opens a paused session. Deliver the actual chart between contact and release.
const assert = require('node:assert/strict');
const {devices} = require('playwright-core');

exports.checkFocusResume = async (browser,origin) => {
  for (const mobile of [true,false]) {
    const context=await browser.newContext({...mobile ? devices['Pixel 7'] : {viewport:{width:1366,height:900}},serviceWorkers:'block'});
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    const writes=[], summary=Promise.withResolvers();
    const id='11111111-aaaa-4bbb-8000-222222222222';
    let session={id,status:'paused',version:2,planned_seconds:1500,focused_seconds:70,
      started_at:new Date().toISOString(),device:'手机挂件'};
    try {
      await page.route('**/api/v1/focus/**',async route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        let data={};
        if (path==='/api/v1/focus/current') data={session,today:{total_seconds:70}};
        if (path==='/api/v1/focus/summary') {
          await summary.promise;
          data={total_seconds:70,days:[{date:'2026-12-20',seconds:70}]};
        }
        if (req.method()!=='GET') {
          writes.push([req.method(),path,req.postDataJSON().version]);
          session={...session,status:'running',version:3};
          data=session;
        }
        await route.fulfill({json:{data}});
      });
      await page.goto(origin+'/?page=focus');
      const resume=page.locator('[data-action=focus-resume]');
      await resume.click({trial:true});
      const point=await resume.evaluate(button=>{
        window.resumeButton=button;
        window.focusEvents=[];
        for(const type of ['pointerdown','pointerup','click']) document.addEventListener(type,event=>{
          window.focusEvents.push([type,event.target.closest('[data-action]')?.dataset.action,event.isTrusted]);
        },true);
        const rect=button.getBoundingClientRect(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
        return {x,y,ready:document.readyState,enabled:!button.disabled,hit:button===document.elementFromPoint(x,y)};
      });
      assert.equal(point.ready,'complete');
      assert.ok(point.enabled && point.hit);
      assert.equal(await page.locator('.focus-bars .focus-bar-fill').count(),0);
      const {x,y}=point, cdp=await context.newCDPSession(page);
      if (mobile) await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      else { await page.mouse.move(x,y); await page.mouse.down(); }
      await page.waitForFunction(()=>window.focusEvents.some(([type])=>type==='pointerdown'));
      summary.resolve();
      await page.locator('.focus-bars .focus-bar-fill').waitFor();
      const redraw=await page.evaluate(({x,y})=>({connected:window.resumeButton.isConnected,
        hit:document.elementFromPoint(x,y)===window.resumeButton,now:document.elementFromPoint(x,y)?.outerHTML.slice(0,120)}),point);
      if (mobile) await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      else await page.mouse.up();
      try {
        await page.locator('[data-action=focus-pause]').waitFor({timeout:4000});
      } finally {
        console.log('Resume across chart',JSON.stringify({mobile,point,redraw,writes,events:await page.evaluate(()=>window.focusEvents)}));
      }
      assert.ok(redraw.connected && redraw.hit);
      assert.deepEqual(writes,[['POST','/api/v1/focus/sessions/'+id+'/resume',2]]);
      assert.deepEqual(await page.evaluate(()=>window.focusEvents.filter(([type])=>type==='click')),[['click','focus-resume',true]]);
    } finally {
      summary.resolve();
      await page.close();
      await context.unrouteAll({behavior:'wait'});
      await context.close();
    }
  }
};
