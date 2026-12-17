// 网站要登录以后（2026-12-17）的页面小规矩：设置链接页不能被「登录没了」换成登录框。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runtime} from '../web/core/state.mjs';
import {sessionEnded, siteLoginSetupWanted} from '../web/pages/login.mjs';

test('the one-time setup page stays while the site answers "please sign in"', async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'location'), lost = runtime.loginLost;
  t.after(() => {
    runtime.loginLost = lost;
    if (before) Object.defineProperty(globalThis, 'location', before); else delete globalThis.location;
  });
  let calls = 0;
  runtime.loginLost = () => { calls++; };
  Object.defineProperty(globalThis, 'location', {configurable: true, value: {search: '?page=setup', hash: '#' + 'a'.repeat(64)}});
  assert.equal(siteLoginSetupWanted(), true);
  sessionEnded(true);
  sessionEnded(false);
  assert.equal(calls, 0);
  // 提交设置时直接发给网站，不经过本机离线那层（那层第一次用会先问「我是谁」，没登录就回登录框）。
  const forms = await readFile(new URL('../web/forms.mjs', import.meta.url), 'utf8');
  assert.match(forms, /await apiNetwork\("\/auth\/setup"/);
});
