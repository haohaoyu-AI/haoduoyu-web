import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { voiceClock, voiceIsTap } from '../web/app-voice-button.mjs';

test('App 录音按钮：快点一下进入点按录音，按住或上滑仍按原来处理', () => {
  assert.equal(voiceIsTap(150, false, 'pointerup'), true);
  assert.equal(voiceIsTap(399, false, 'pointerup'), true);
  assert.equal(voiceIsTap(400, false, 'pointerup'), false, '按住超过 0.4 秒是按住说话');
  assert.equal(voiceIsTap(150, true, 'pointerup'), false, '上滑取消不算点按');
  assert.equal(voiceIsTap(150, false, 'pointercancel'), false);
});

test('App 录音按钮：计时显示分:秒', () => {
  assert.equal(voiceClock(0), '00:00');
  assert.equal(voiceClock(5400), '00:05');
  assert.equal(voiceClock(65000), '01:05');
  assert.equal(voiceClock(10 * 60 * 1000), '10:00');
});

test('App 录音按钮：点按模式有取消按钮、计时和再点保存的提示', async () => {
  const source = await readFile(new URL('../web/app-voice-button.mjs', import.meta.url), 'utf8');
  assert.match(source, /'取消'/);
  assert.match(source, /再点一下麦克风保存/);
  assert.match(source, /VOICE_TAP_MAX_MS = 10 \* 60 \* 1000/);
  const css = await readFile(new URL('../public/mobile.css', import.meta.url), 'utf8');
  assert.match(css, /\.app-voice-button\.is-tap/);
});
