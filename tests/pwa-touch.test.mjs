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
