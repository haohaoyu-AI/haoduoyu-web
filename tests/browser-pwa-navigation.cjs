// Restore a signed-in cold tab. Resolve the real scope/feature probes between contact and release.
const assert = require('node:assert/strict');
const {devices} = require('playwright-core');
const {response} = require('./browser-pwa-outbox.cjs');

// Android paints the status and clock into the existing button. Check its actual
// hit area, including the transparent strips above and below the visible shape.
async function checkRecordButton(page) {
  for (const width of [320,390,844]) {
    await page.setViewportSize({width,height:width === 844 ? 390 : 800});
    const button = page.locator('.mobile-nav .nav-record');
    await button.waitFor();
    const measurements = await button.evaluate(key => {
      const label = key.querySelector('.nav-label');
      const status = document.createElement('span');
      status.className = 'nav-record-status';
      status.textContent = '已暂停';
      function measure() {
        const box = key.getBoundingClientRect();
        const hit = y => document.elementFromPoint(box.x + box.width/2,y)?.closest('.nav-record') === key;
        return {
          aligned:[...key.parentNode.children].every(item => {
            const rect = item.getBoundingClientRect();
            return rect.top === box.top && rect.bottom === box.bottom;
          }),
          edges:hit(box.top + 1) && hit(box.bottom - 1),
          fits:label.scrollWidth <= label.clientWidth && key.scrollWidth <= key.clientWidth,
        };
      }
      const idle = measure();
      key.classList.add('is-recording');
      key.prepend(status);
      label.textContent = '02:59:59';
      const clock = measure();
      key.classList.remove('is-recording');
      status.remove();
      label.textContent = '录音';
      return {idle,clock};
    });
    for (const [state,measurement] of Object.entries(measurements))
      assert.deepEqual(measurement,{aligned:true,edges:true,fits:true},width+' '+state);
  }
}

exports.checkNavigation = async (browser, origin) => {
  for (const scenario of ['scope','flag','cancel','revoke','ready','desktop']) {
    const mouse = scenario === 'desktop', cancel = scenario === 'cancel', revoke = scenario === 'revoke';
    const context = await browser.newContext({...mouse ? {viewport:{width:1366,height:900}} :
      {...devices['Pixel 7'], viewport:{width:480,height:760}, deviceScaleFactor:2.25}, serviceWorkers:'block'});
    const scope = Promise.withResolvers(), flag = Promise.withResolvers(), writes = [], reads = [];
    let cold = false, page;
    const tabs = mouse ? '.nav-list' : '.mobile-nav', other = mouse ? '.mobile-nav' : '.nav-list';
    const notes = tabs+' [data-nav=notes]';
    try {
      await context.addInitScript(() => {
        window.HaoduoyuApp = {nativeRecord:true,nativeLecture:true,version:'fixture'};
        window.__haoduoyuTextPending = [];
        window.starts = [];
        window.HaoduoyuVoicePort = {postMessage(raw) {
          const cmd = JSON.parse(raw);
          if (cmd.action === 'start') window.starts.push(cmd.action);
        }};
        window.addEventListener('haoduoyu:native-record', event => window.starts.push(event.detail.action));
        navigator.mediaDevices.getUserMedia = () => { window.starts.push('microphone'); return Promise.reject(Error('Unexpected microphone')); };
      });
      await context.route('**/api/v1/**', async route => {
        const req = route.request(), path = new URL(req.url()).pathname;
        if (cold) {
          if (path.endsWith('/workbench-snapshot/scope')) await scope.promise;
          if (path.endsWith('/recordings/enabled')) await flag.promise;
          if (path.endsWith('/note-entries')) reads.push(path);
          if (req.method() !== 'GET' && path !== '/api/v1/todo-carry') writes.push(path);
        }
        const data = response(path, {url:req.url(),headers:req.headers()});
        if (path.endsWith('/recordings/enabled')) {
          data.lecture = null;
          if (cold && revoke) return route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'未授权'}}});
        }
        return route.fulfill({json:{data}});
      });
      const open = async () => {
        page = await context.newPage();
        page.setDefaultTimeout(8000);
        await page.goto(origin+'/?page=todos');
      };
      await open();
      await page.locator(tabs+' [data-nav=diary]').waitFor();
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('haoduoyu.session.v1')).diaryPage);
      await page.close();
      cold = true;
      await open();
      const cdp = await context.newCDPSession(page);
      if (['ready','flag','revoke'].includes(scenario)) {
        scope.resolve();
        await page.locator(tabs+' .library-link:disabled').waitFor();
      }
      if (scenario === 'ready') {
        flag.resolve();
        await page.locator(tabs+' [data-nav=diary]').waitFor();
      }
      await page.locator(notes).waitFor();
      const point = await page.locator(notes).evaluate(link => {
        const rect = link.getBoundingClientRect(), x = rect.x+rect.width/2, y = rect.y+rect.height/2;
        const name = node => node?.closest('[data-nav]')?.dataset.nav || node?.closest('[data-rl-action]')?.dataset.rlAction;
        window.gestures = [];
        window.hit = () => ({connected:link.isConnected, target:name(document.elementFromPoint(x,y))});
        for (const type of ['pointerdown','pointerup','pointercancel','click']) document.addEventListener(type,event => {
          window.gestures.push([type,name(event.target),event.isTrusted]);
        },true);
        return {x,y,ready:document.readyState,...window.hit()};
      });
      assert.equal(point.ready,'complete');
      assert.equal(point.target,'notes');
      const {x,y} = point;
      if (mouse) { await page.mouse.move(x,y); await page.mouse.down(); }
      else await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await page.waitForFunction(() => window.gestures.some(([type]) => type === 'pointerdown'));
      // The other navigation updates immediately, proving that the response was processed before release.
      if (scenario === 'flag' || revoke) {
        flag.resolve();
        await page.locator(other+' '+(revoke ? '.library-link' : '[data-nav=diary]')).waitFor({state:revoke?'detached':'attached'});
        if (revoke) assert.equal(await page.locator(tabs+' .nav-record:visible,'+tabs+' .library-link:visible').count(),0);
      } else if (scenario !== 'ready') {
        scope.resolve();
        await page.locator(other+' .library-link:disabled').waitFor({state:'attached'});
      }
      const during = await page.evaluate(() => window.hit());
      const requested = !cancel && !revoke && page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/note-entries'));
      if (mouse) await page.mouse.up();
      else await cdp.send('Input.dispatchTouchEvent',{type:cancel?'touchCancel':'touchEnd',touchPoints:[]});
      flag.resolve();
      if (requested) await requested;
      if (!revoke) await page.locator(tabs+' [data-nav=diary]').waitFor();
      else await page.locator(tabs+' .library-link').waitFor({state:'detached'});
      const trace = await page.evaluate(() => ({events:window.gestures,starts:window.starts,route:location.search}));
      console.log('Cold navigation',JSON.stringify({scenario,point,during,trace}));
      assert.deepEqual(during,{connected:true,target:'notes'});
      assert.deepEqual(trace.events,[['pointerdown','notes',true],...(cancel ?
        [['pointercancel','notes',true]] : [['pointerup','notes',true],['click','notes',true]])]);
      if (cancel) {
        assert.equal(new URL(page.url()).searchParams.get('page'),'todos');
        assert.deepEqual(reads,[]);
      } else {
        assert.equal(new URL(page.url()).searchParams.get('page'),'notes');
        // 电脑没有手机底部输入栏。一次导航进入碎碎念后，语音按钮在「写一条」编辑框里。
        if (mouse) {
          await page.locator('#daily-notes [data-notes-action=new]').click();
          await page.locator('#notes-active-entry #app-voice-button').waitFor();
        }
        await page.locator('#app-voice-button').waitFor();
        if (!revoke) assert.ok(reads.length);
      }
      assert.deepEqual(await page.evaluate(() => window.starts),[]);
      assert.deepEqual(writes,[]);
      if (scenario === 'ready') await checkRecordButton(page);
    } finally {
      scope.resolve(); flag.resolve();
      await page?.close();
      await context.unrouteAll({behavior:'wait'});
      await context.close();
    }
  }
};
