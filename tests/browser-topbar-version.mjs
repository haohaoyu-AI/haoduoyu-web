// Run with playwright-core and Chromium. Use the shipped shell without init or page data.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {frontendSource} from './frontend-client.mjs';

const html = (await readFile('public/index.html', 'utf8')).replace(/<script[^>]*><\/script>/g, '');
const source = await frontendSource();
const browser = await chromium.launch({executablePath:process.env.CHROMIUM});
try {
  for (const width of [320,360,375,380,389,390,393,412,844,1280]) {
    const mobile = width < 1000;
    const page = await browser.newPage({viewport:{width,height:width === 844 ? 390 : 800},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'});
    await page.route('**/*', route => {
      const {pathname} = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({contentType:'text/html',body:html});
      if (/^\/[\w-]+\.(css|webp|svg)$/.test(pathname)) return route.fulfill({path:'public'+pathname});
      return route.abort();
    });
    await page.goto('https://shell.invalid/');
    await page.addScriptTag({content:source});
    for (const name of ['diary','notes','todos']) {
      await page.evaluate(name => {
        document.querySelector('#app').replaceChildren();
        renderPage = () => {};
        phoneRecorder = () => true;
        atHome = () => name === 'todos';
        state.me = {id:'synthetic',login:true};
        state.recordingLibrary = true;
        state.page = name;
        focus.session = null;
        renderShell();
      }, name);
      await page.locator('.mobile-bar .buddy-entry img').evaluate(img => img.decode());
      for (const running of [false,true]) {
        if (running) await page.evaluate(() => {
          focus.fetchedAt = Date.now();
          focus.session = {status:'running',focused_seconds:0,planned_seconds:1500};
          paintFocusChips();
        });
        const row = await page.evaluate(() => {
          const bar = document.querySelector('.mobile-bar');
          const info = bar.querySelector('.mobile-build-info');
          const box = el => {
            const {x,y,width,height} = el.getBoundingClientRect();
            return [x,y,width,height];
          };
          const selectors = ['.site-back','.module-menu summary','.buddy-entry','.buddy-entry img',
            '.focus-chip','.mobile-search-trigger','.mobile-settings-trigger','.nav-record','.sidebar-record','.sidebar-search'];
          const controls = [...document.querySelectorAll(selectors.join(','))]
            .filter(el => el.offsetWidth).map(el => [selectors.find(s => el.matches(s)),...box(el)]);
          // scrollWidth rounds fractional pixels. Measure the actual pseudo-element at its natural width.
          const probe = info.cloneNode(true);
          probe.style.cssText = 'position:absolute;width:max-content;visibility:hidden';
          info.after(probe);
          const need = probe.getBoundingClientRect().width;
          probe.remove();
          const short = getComputedStyle(info,'::before').content;
          return {controls,room:box(info)[2],need,short,back:!!bar.querySelector('.site-back').offsetWidth};
        });
        if (process.env.SHOTS) console.log(JSON.stringify({width,name,running,...row}));
        if (process.env.SHOTS && name === 'diary') await page.screenshot({path:process.env.SHOTS+'/'+width+(running?'-focus':'')+'.png'});
        const context = JSON.stringify({width,name,running,...row});
        const seen = key => row.controls.find(([id]) => id === '.'+key);
        assert.ok(seen('buddy-entry') && seen('buddy-entry img') && seen('focus-chip'),context);
        if (mobile) {
          assert.ok(seen('nav-record'),context);
          let right = 0;
          for (const key of ['site-back','module-menu summary','buddy-entry','focus-chip','mobile-search-trigger','mobile-settings-trigger']) {
            if (key === 'site-back' && !row.back) continue;
            const [,x,,w] = seen(key);
            assert.ok(x >= right && x+w <= width,context);
            right = x+w;
          }
          assert.equal(row.back,name !== 'todos',context);
          if (width <= 430 && row.back) {
            if (running) assert.equal(row.room,0,context);
            else if ([375,390,393,412].includes(width)) {
              assert.ok(row.room > 0 && row.need > 0,context);
              assert.match(row.short,/网站\s+\d+/,context);
            }
          }
          if (row.room && row.short !== 'none') assert.ok(row.need <= row.room,context);
        }
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
}
