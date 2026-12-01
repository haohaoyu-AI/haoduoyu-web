// Compare the whole control, including the transparent area around its icon or label.
const assert = require('node:assert/strict');
const {record} = require('./pwa-press-probe.cjs');

async function pixelDifference(page, idle, pressed) {
  return page.evaluate(async encoded => {
    const bitmaps = await Promise.all(encoded.map(base64 => createImageBitmap(new Blob([
      Uint8Array.from(atob(base64), char => char.charCodeAt(0))
    ], {type:'image/png'}))));
    const {width, height} = bitmaps[0];
    const ctx = new OffscreenCanvas(width, height).getContext('2d', {willReadFrequently:true});
    const [before, after] = bitmaps.map(bitmap => {
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      return ctx.getImageData(0, 0, width, height).data;
    });
    let total = 0, changed = 0;
    for (let i = 0; i < before.length; i += 4) {
      const delta = (Math.abs(before[i] - after[i]) + Math.abs(before[i+1] - after[i+1]) + Math.abs(before[i+2] - after[i+2])) / 3;
      total += delta;
      if (delta >= 8) changed++;
    }
    return {mean:total/(width*height), fractionChanged:changed/(width*height)};
  }, [idle, pressed].map(bytes => bytes.toString('base64')));
}

async function checkTransparentPress(page) {
  const cdp = await page.context().newCDPSession(page);
  const controls = {
    navigation:page.locator('.mobile-nav-item[data-nav=notes]'),
    segment:page.locator('.todo-page-tab[data-panel=history]'),
    menu:page.locator('#todo-items .todo-row-menu').first()
  };
  const results = {};
  try {
    for (const [name, control] of Object.entries(controls)) {
      await control.scrollIntoViewIfNeeded();
      const shot = state => control.screenshot({scale:'css', path:`artifacts/pwa-press/${name}-${state}.png`});
      const idle = await shot('idle');
      const box = await control.boundingBox();
      await control.evaluate(el => {
        el.addEventListener('pointerdown', () => {
          const tint = getComputedStyle(el,'::after');
          const painted = el.hasAttribute('data-touch-pressed') && !['none','normal'].includes(tint.content);
          window.tintAtContact = painted ? Number(tint.opacity) : 0;
        }, {once:true});
      });
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}]});
      const opacity = await page.evaluate(()=>window.tintAtContact);
      const pressed = await shot('pressed');
      await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
      assert.equal(opacity,1,name+' must be tinted in the pointerdown event');
      const diff = await pixelDifference(page,idle,pressed);
      assert.ok(diff.mean >= 8 && diff.fractionChanged >= .55, name+' has insufficient visible press: '+JSON.stringify(diff));
      await page.waitForFunction(el => getComputedStyle(el,'::after').opacity === '0', await control.elementHandle());
      results[name] = {opacityAtContact:opacity, ...diff};
    }
    record('transparent-press',results);
  } finally { await cdp.detach(); }
}
module.exports = {checkTransparentPress};
