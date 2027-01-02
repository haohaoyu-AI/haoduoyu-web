import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPrivacyNotice,
  createTimepostState,
  evaluateTimepostDelivery,
  isPrivacySafeNotice,
  markLetterRead,
  parseTimepostPages,
} from '../shared/diary-timepost.mjs';

const bjMs = (iso) => Date.parse(`${iso}+08:00`);

const synthYearly = {
  year: '2026',
  version: 1,
  title: '合成年度来信',
  markdown: '## 壹 · 合成足迹\n\n第一页正文。\n\n---\n\n## 贰 · 合成原话\n\n> 「合成年度原话。」\n\n—— 小鱼 于元旦',
};

const synthWeekly = {
  week: '2026-12-28',
  version: 1,
  title: '合成跨年周小结',
  markdown: '## 合成跨年周小结\n\n周日整理后的合成正文。',
};

test('年度来信：元旦前不送达，元旦首次打开触发拆信，拆后不再自动首开且不空推', () => {
  const before = evaluateTimepostDelivery({
    nowMs: bjMs('2026-12-31T23:59:59'),
    yearly: synthYearly,
    enableAnnual: true,
  });
  assert.equal(before.visibleItems.length, 0);
  assert.equal(before.pendingNotices.length, 0);

  const newYear = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-01T00:00:00'),
    yearly: synthYearly,
    enableAnnual: true,
  });
  assert.equal(newYear.visibleItems.length, 1);
  assert.equal(newYear.visibleItems[0].kind, 'yearly');
  assert.equal(newYear.visibleItems[0].shouldAutoGreet, true);
  assert.equal(newYear.pendingNotices.length, 1);
  assert.equal(isPrivacySafeNotice(newYear.pendingNotices[0]), true);
  assert.deepEqual(buildPrivacyNotice('yearly').body, '你的年度来信已经备好，点开看看。');

  const afterRead = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-01T10:00:00'),
    yearly: synthYearly,
    enableAnnual: true,
    state: markLetterRead(createTimepostState(), 'yearly:2026', 1, { at: bjMs('2027-01-01T08:00:00') }),
  });
  assert.equal(afterRead.visibleItems[0].read, true);
  assert.equal(afterRead.visibleItems[0].shouldAutoGreet, false);
  assert.equal(afterRead.pendingNotices.length, 0);

  const pages = parseTimepostPages(synthYearly.markdown);
  assert.equal(pages.length, 2);
  assert.equal(pages[1].sign, '小鱼 于元旦');
});

test('周日 1 月 3 日 23:48 日记整理后，周一 1 月 4 日上午才呈现周卡', () => {
  const sunNight = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-03T23:48:00'),
    weekly: synthWeekly,
    sundayDiaryReady: true,
  });
  assert.equal(sunNight.visibleItems.length, 0);

  const monMorning = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-04T08:00:00'),
    weekly: synthWeekly,
    sundayDiaryReady: true,
  });
  assert.equal(monMorning.visibleItems.length, 1);
  assert.equal(monMorning.visibleItems[0].deliveryLabel, '1 月 4 日 · 周一');
});
