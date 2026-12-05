import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTodoDayRefresh} from '../web/core/todo-live-refresh.mjs';

test('the visible day updates in place, but never across an edit, a day change or a busy day', async () => {
  let key = 'today', answer, reads = 0;
  const painted = [];
  const refresh = createTodoDayRefresh({selection: () => key && {date: '2026-11-18', key},
    read: () => { reads++; return new Promise(resolve => { answer = resolve; }); }, apply: (_, data) => painted.push(data)});
  let pass = refresh(); answer('first');
  assert.equal(await pass, true);
  assert.deepEqual(painted, ['first']);
  // Two triggers at once share one read.
  pass = refresh(); const again = refresh(); assert.equal(pass, again); key = 'tomorrow'; answer('stale');
  assert.equal(await pass, false, 'the day changed during the read: nothing painted');
  assert.equal(reads, 2); assert.deepEqual(painted, ['first']);
  key = null;
  assert.equal(await refresh(), false, 'busy (typing / pending save / menu open): no read at all');
  assert.equal(reads, 2);
  key = 'today'; pass = refresh(); answer('current');
  assert.equal(await pass, true); assert.deepEqual(painted, ['first', 'current']);
});
