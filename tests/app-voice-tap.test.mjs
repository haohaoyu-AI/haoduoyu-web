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
  assert.match(source, /再点一下保存/);
  assert.match(source, /VOICE_TAP_MAX_MS = 10 \* 60 \* 1000/);
  const css = await readFile(new URL('../public/mobile.css', import.meta.url), 'utf8');
  assert.match(css, /\.app-voice-button\.is-tap/);
});

test('App 录音按钮：实时转写连上得晚时改用完整录音，开头不丢字', async () => {
  const { voiceUseRecording } = await import('../web/app-voice-button.mjs');
  const recorder = {};
  const now = 1000 + 10000;
  assert.equal(voiceUseRecording({ recorder, recordingAt: 1000, live: true, liveAt: 1200 }, now), false, '连得快就用实时文字');
  assert.equal(voiceUseRecording({ recorder, recordingAt: 1000, live: true, liveAt: 2500 }, now), true, '晚了 1.5 秒就用完整录音');
  assert.equal(voiceUseRecording({ recorder, recordingAt: 1000, live: false }, now), true, '没连上也用完整录音');
  assert.equal(voiceUseRecording({ recorder: null, recordingAt: 1000, live: true, liveAt: 3000 }, now), false, '没有本地录音只能用实时文字');
  // Preconnect starts captions with the microphone. Up to 55 seconds that text is what gets saved.
  const preconnected = { recorder, recordingAt: 5000, live: true, liveAt: 5000 };
  assert.equal(voiceUseRecording(preconnected, 5000 + 55000), false, '55 秒整仍用实时文字');
  assert.equal(voiceUseRecording(preconnected, 5000 + 55001), true, '超过 55 秒改用整段录音');
  assert.equal(voiceUseRecording({ ...preconnected, recorder: null }, 5000 + 67000), false, '没有本地录音时超长也只能留字幕');
  const source = await readFile(new URL('../web/app-voice-button.mjs', import.meta.url), 'utf8');
  assert.match(source, /准备麦克风…/);
});
