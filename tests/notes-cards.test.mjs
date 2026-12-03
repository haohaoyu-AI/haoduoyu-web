import test from 'node:test';
import assert from 'node:assert/strict';

const saved = new Map();
globalThis.localStorage = {getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, String(value))};
const {cardLabels, historyModeFor, noteCardKind, rememberHistoryMode, weekStart, weeklyTally} = await import('../web/notes-cards.mjs');

test('timeline is default and a single device preference survives reopening', async () => {
  saved.set('haoduoyu.notes.historyView', 'invalid');
  assert.equal(historyModeFor(), 'timeline');
  rememberHistoryMode('cards');
  const reopened = await import('../web/notes-cards.mjs?reopen');
  assert.equal(reopened.historyModeFor(), 'cards');
  rememberHistoryMode('timeline');
  assert.equal(saved.get('haoduoyu.notes.historyView'), 'timeline');
});

test('only explicit labels count, including legacy labeled entries', () => {
  assert.deepEqual(cardLabels({label:null, displayLabels:['生活']}), []);
  assert.deepEqual(cardLabels({labels:[], displayLabels:['工作']}), []);
  assert.deepEqual(cardLabels({label:'重要信息'}), ['重要信息']);
  assert.deepEqual(cardLabels({labels:['项目','置顶']}), ['项目','置顶']);
});

test('card styles come from a short label rule table; everything else is a plain card', () => {
  assert.equal(noteCardKind('大小便记录'), 'weekly');
  assert.equal(noteCardKind('排便'), 'weekly');
  assert.equal(noteCardKind('重要信息'), 'pinned');
  assert.equal(noteCardKind('心情'), 'plain');
  assert.equal(noteCardKind(''), 'plain');
});

test('weekly tally counts Monday-to-Sunday weeks across month edges and compares with the week before', () => {
  assert.equal(weekStart('2026-11-30'), '2026-11-30');
  assert.equal(weekStart('2026-12-06'), '2026-11-30');
  assert.equal(weekStart('2026-11-01'), '2026-10-26');
  const row = labels => ({labels, displayLabels: labels});
  const days = new Map([
    ['2026-11-23', [row(['大小便记录']), row(['心情'])]],
    ['2026-11-25', [row(['大小便记录']), row(['大小便记录'])]],
    ['2026-11-30', [row(['大小便记录'])]],
    ['2026-12-02', [row(['大小便记录'])]],
  ]);
  const shown = item => item.displayLabels.includes('大小便记录');
  const onlyNovember = weeklyTally(days, shown, '2026-11', new Set(['2026-11','2026-12']));
  assert.deepEqual(onlyNovember.map(week => week.monday), ['2026-11-23', '2026-11-30']);
  assert.equal(onlyNovember[0].total, 3);
  assert.equal(onlyNovember[0].previous, 0);
  assert.deepEqual(onlyNovember[1].perDay, [1, 0, 1, 0, 0, 0, 0]);
  assert.equal(onlyNovember[1].previous, 3);
  const partial = weeklyTally(days, shown, '2026-11').at(-1);
  assert.equal(partial.total, null);
  assert.equal(partial.perDay[1], null);
  assert.equal(weeklyTally(new Map(), shown, '2026-12', new Set(['2026-12']), '2026-12-15')[0].total, 0);
  // The week before 11/2 reaches into October: no comparison until October is known.
  const early = weeklyTally(new Map([['2026-11-02', [row(['大小便记录'])]]]), shown, '2026-11');
  assert.equal(early[0].previous, null);
  const known = weeklyTally(new Map([['2026-11-02', [row(['大小便记录'])]], ['2026-10-27', [row(['大小便记录'])]]]),
    shown, '2026-11', new Set(['2026-10', '2026-11']));
  assert.equal(known[0].previous, 1);
});
