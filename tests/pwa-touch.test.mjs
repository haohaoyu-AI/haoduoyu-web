import test from 'node:test';
import assert from 'node:assert/strict';
import {touchSubmit, transitionRoute, vibrationSetting} from '../web/core/touch-feedback.mjs';

test('desktop renders immediately without a vibration setting', () => {
  assert.equal(transitionRoute(() => 42), 42);
  assert.equal(vibrationSetting(), '');
});

test('touch ignores a second submission until the first settles, including failure', async t => {
  globalThis.window = {matchMedia: query => ({matches: query !== '(display-mode: standalone)'})};
  t.after(() => delete globalThis.window);
  const event = {target:{}, preventDefault:t.mock.fn()};
  let reject;
  const submit = t.mock.fn(() => new Promise((_, fail) => {reject = fail;}));
  const first = touchSubmit(event, submit);
  await touchSubmit(event, submit);
  assert.equal(event.preventDefault.mock.callCount(), 1);
  assert.equal(submit.mock.callCount(), 1);
  reject(new Error('fixture'));
  await assert.rejects(first, /fixture/);
  await touchSubmit(event, () => {});
});

test('progress waits for a slow request and stays visible until overlapping work finishes', async t => {
  const attrs = new Set();
  globalThis.window = {matchMedia: () => ({matches:true})};
  globalThis.document = {documentElement:{setAttribute: key => attrs.add(key), removeAttribute: key => attrs.delete(key)}};
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  t.mock.timers.enable({apis:['setTimeout']});
  const {beginTouchProgress} = await import('../web/core/touch-feedback.mjs');
  const fast = beginTouchProgress();
  t.mock.timers.tick(100); fast();
  t.mock.timers.tick(100);
  assert.equal(attrs.size, 0);
  const first = beginTouchProgress(), second = beginTouchProgress();
  t.mock.timers.tick(150);
  assert.ok(attrs.has('data-touch-loading'));
  second();
  assert.equal(attrs.size, 1);
  first();
  assert.equal(attrs.size, 0);
});

test('shipped maskable icon responses carry correctly sized PNG bytes', async () => {
  const {default:worker} = await import('../dist/server/index.js');
  for (const size of [192,512]) {
    const response = await worker.fetch(new Request('https://fixture.invalid/icon-' + size + '.png'), {});
    assert.equal(response.headers.get('Content-Type'), 'image/png');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(1,4).toString(), 'PNG');
    assert.equal(bytes.readUInt32BE(16), size);
    assert.equal(bytes.readUInt32BE(20), size);
  }
});
