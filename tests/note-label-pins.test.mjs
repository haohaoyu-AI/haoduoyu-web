// 2026-12-08 Claude：置顶默认钉「大便统计」；旧版本被清空的记录不再挡住默认。
import test from 'node:test';
import assert from 'node:assert/strict';

function useStorage(initial) {
  const data = new Map(Object.entries(initial));
  globalThis.localStorage = {getItem: key => data.has(key) ? data.get(key) : null, setItem: (key, value) => data.set(key, String(value))};
  return data;
}
const {readPins, togglePin, prunePins} = await import('../web/note-label-pins.mjs');

test('a device with no pin record gets 大便统计 pinned', () => {
  useStorage({});
  assert.deepEqual(readPins(), ['大便统计']);
});
test('an old record emptied by the old default no longer hides the default', () => {
  useStorage({'hdy-note-label-pins': '[]'});
  assert.deepEqual(readPins(), ['大便统计']);
});
test('old non-empty pins carry over, and unpinning everything sticks', () => {
  const data = useStorage({'hdy-note-label-pins': '["写作"]'});
  assert.deepEqual(readPins(), ['写作']);
  assert.equal(togglePin('写作'), '');
  assert.equal(data.get('hdy-note-label-pins-v2'), '[]');
  assert.deepEqual(readPins(), []);
});
test('pruning keeps the default when the label exists', () => {
  const data = useStorage({});
  prunePins(new Set(['生活', '工作', '大便统计']));
  assert.equal(data.has('hdy-note-label-pins-v2'), false);
  assert.deepEqual(readPins(), ['大便统计']);
});
