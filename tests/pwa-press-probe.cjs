// A real Chromium touch contact. Read the rendered control while the finger is still down.
const assert = require('node:assert/strict');
const {mkdirSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const output = 'artifacts/pwa-press';
mkdirSync(output, {recursive:true});
function record(name, value) {
  writeFileSync(join(output, name + '.json'), JSON.stringify(value, null, 2));
}

async function hold(page, nav, label, {cancel = false} = {}) {
  await nav.scrollIntoViewIfNeeded();
  const box = await nav.boundingBox();
  const point = {x:box.x + box.width / 2, y:box.y + box.height / 2};
  const cdp = await page.context().newCDPSession(page);
  const sample = () => nav.evaluate(el => ({filter:getComputedStyle(el).filter, active:el.matches(':active')}));
  const result = {idle:await sample()};
  await nav.evaluate(el => {
    window.pressListeners?.abort();window.pressListeners = new AbortController();
    window.pressEvents = [];
    for (const name of ['touchstart','touchend','touchcancel']) {
      el.addEventListener(name, event => window.pressEvents.push([event.type,event.isTrusted]), {once:true,passive:true,signal:window.pressListeners.signal});
    }
  });
  try {
    await nav.screenshot({path:join(output,label + '-idle.png')});
    await cdp.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[point]});
    await page.waitForTimeout(140);
    result.early = await sample();
    await page.waitForTimeout(410);
    result.held = await sample();
    await nav.screenshot({path:join(output,label + '-held.png')});
    await cdp.send('Input.dispatchTouchEvent', {type:cancel?'touchCancel':'touchEnd', touchPoints:[]});
    // Chromium can acknowledge the command before the renderer delivers the release event.
    await page.waitForFunction(type => window.pressEvents.some(([name, trusted]) => name === type && trusted),
      cancel ? 'touchcancel' : 'touchend', {timeout:2000});
    assert.equal(await nav.getAttribute('data-touch-pressed'),null);
    await nav.evaluate((el,idle) => new Promise((resolve,reject) => {
      const end=performance.now()+1000;
      function sample() {
        if (getComputedStyle(el).filter===idle) return resolve();
        if (performance.now()>=end) return reject(new Error('press filter did not return to rest'));
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }),result.idle.filter);
    result.released = await sample();
    result.events = await page.evaluate(() => window.pressEvents);
    record(label, result);
    assert.deepEqual(result.events[0], ['touchstart',true]);
    assert.deepEqual(result.events.at(-1), [cancel?'touchcancel':'touchend',true]);
    assert.equal(result.released.filter, result.idle.filter);
    return result;
  } finally { await cdp.detach(); }
}
function verifyPressed(result) {
  assert.equal(result.idle.filter, 'none');
  for (const frame of [result.early, result.held]) {
    const brightness = /^brightness\(([\d.]+)\)$/.exec(frame.filter);
    assert.ok(brightness && Number(brightness[1]) <= .93, 'held control must visibly darken: ' + frame.filter);
  }
}
module.exports = {hold, verifyPressed, record, hash};
