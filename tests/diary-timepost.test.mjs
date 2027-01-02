import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPrivacyNotice,
  createTimepostState,
  detectNotificationCapabilities,
  evaluateTimepostDelivery,
  isPrivacySafeNotice,
  markLetterNotified,
  markLetterRead,
  mergeTimepostStates,
  parseTimepostPages,
  shouldDispatchNotice,
} from '../shared/diary-timepost.mjs';

// 辅助：构造北京时间时间戳（UTC+8）
const bjMs = (isoWithoutTz) => Date.parse(`${isoWithoutTz}+08:00`);

const synthWeekly = {
  week: '2026-12-28',
  version: 1,
  title: '合成测试周小结',
  markdown: '## 合成测试周小结\n\n第一段合成内容。\n\n> 「合成引用语。」\n\n—— 合成落款',
};

const synthMonthly = {
  month: '2026-12',
  version: 1,
  title: '合成测试月小结',
  markdown: '## 合成测试月小结\n\n第一页内容。\n\n---\n\n## 第二页标题\n\n第二页内容。',
};

test('周小结：未生成或周日未整理或未到周一上午均不送达且不空推', () => {
  // 1. 未生成
  const empty = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-04T09:00:00'),
    weekly: { week: '2026-12-28', version: 0, markdown: '' },
    sundayDiaryReady: true,
  });
  assert.equal(empty.visibleItems.length, 0);
  assert.equal(empty.pendingNotices.length, 0);

  // 2. 周日日记未整理
  const notReady = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-04T09:00:00'),
    weekly: synthWeekly,
    sundayDiaryReady: false,
  });
  assert.equal(notReady.visibleItems.length, 0);
  assert.equal(notReady.pendingNotices.length, 0);
  assert.equal(notReady.items[0].reason, 'waiting_sunday_diary');

  // 3. 周一上午 07:59 未到点
  const tooEarly = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-04T07:59:59'),
    weekly: synthWeekly,
    sundayDiaryReady: true,
  });
  assert.equal(tooEarly.visibleItems.length, 0);
  assert.equal(tooEarly.pendingNotices.length, 0);
  assert.equal(tooEarly.items[0].reason, 'before_monday_morning');

  // 4. 周一上午 08:00 且周日日记已整理 -> 送达并产生通用隐私通知
  const ready = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-04T08:00:00'),
    weekly: synthWeekly,
    sundayDiaryReady: true,
  });
  assert.equal(ready.visibleItems.length, 1);
  assert.equal(ready.visibleItems[0].kind, 'weekly');
  assert.equal(ready.visibleItems[0].deliveryLabel, '1 月 4 日 · 周一');
  assert.equal(ready.pendingNotices.length, 1);
  assert.equal(isPrivacySafeNotice(ready.pendingNotices[0]), true);
  assert.ok(!ready.pendingNotices[0].body.includes('合成测试周小结'));
});

test('月小结：下月 1 日起送达，跨年前一天不送达，未生成不空推', () => {
  const before = evaluateTimepostDelivery({
    nowMs: bjMs('2026-12-31T23:59:59'),
    monthly: synthMonthly,
  });
  assert.equal(before.visibleItems.length, 0);
  assert.equal(before.pendingNotices.length, 0);

  const onFirst = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-01T00:00:00'),
    monthly: synthMonthly,
  });
  assert.equal(onFirst.visibleItems.length, 1);
  assert.equal(onFirst.visibleItems[0].kind, 'monthly');
  assert.equal(onFirst.visibleItems[0].deliveryLabel, '1 月 1 日 · 周五');
  assert.equal(onFirst.pendingNotices.length, 1);
  assert.equal(isPrivacySafeNotice(onFirst.pendingNotices[0]), true);
});

test('跨端去重：A 端已读或已提醒后合并到 B 端，不重复提醒', () => {
  const base = createTimepostState();
  const deviceA = markLetterNotified(base, 'weekly:2026-12-28', 1, { at: 1000, deviceId: 'phone' });
  const merged = mergeTimepostStates(base, deviceA);

  const res = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-04T09:00:00'),
    weekly: synthWeekly,
    sundayDiaryReady: true,
    state: merged,
  });
  assert.equal(res.visibleItems.length, 1);
  assert.equal(res.visibleItems[0].notified, true);
  assert.equal(res.pendingNotices.length, 0);

  const readState = markLetterRead(merged, 'weekly:2026-12-28', 1, { at: 2000, deviceId: 'desktop' });
  const check = shouldDispatchNotice(res.visibleItems[0], readState, { enabled: true });
  assert.equal(check.allow, false);
  assert.equal(check.reason, 'already_read');
});

test('隐私通知仅通用文案，且关闭开关后绝不触发提醒', () => {
  const w = buildPrivacyNotice('weekly');
  const m = buildPrivacyNotice('monthly');
  assert.equal(isPrivacySafeNotice(w), true);
  assert.equal(isPrivacySafeNotice(m), true);
  assert.equal(isPrivacySafeNotice({ kind: 'weekly', title: '好多鱼', body: '泄露了日记正文' }), false);

  const disabled = evaluateTimepostDelivery({
    nowMs: bjMs('2027-01-04T09:00:00'),
    weekly: synthWeekly,
    monthly: synthMonthly,
    sundayDiaryReady: true,
    prefs: { enabled: false },
  });
  assert.equal(disabled.visibleItems.length, 2);
  assert.equal(disabled.pendingNotices.length, 0);
});

test('三端通知能力探测：Web、Android 桥接、Desktop', () => {
  const webCaps = detectNotificationCapabilities({
    Notification: { permission: 'granted' },
    navigator: { serviceWorker: {} },
  });
  assert.equal(webCaps.platform, 'web');
  assert.equal(webCaps.canUseSystemNotification, true);

  const androidCaps = detectNotificationCapabilities({
    HaoduoyuApp: {},
    Notification: { permission: 'default' },
  });
  assert.equal(androidCaps.platform, 'android');
  assert.equal(androidCaps.android.detected, true);
  assert.equal(androidCaps.android.nativeNotifyBridge, false);
  assert.equal(androidCaps.canUseSystemNotification, false);

  const desktopCaps = detectNotificationCapabilities({
    matchMedia: () => ({ matches: true }),
    Notification: { permission: 'denied' },
  });
  assert.equal(desktopCaps.platform, 'desktop');
  assert.equal(desktopCaps.desktop.detected, true);
  assert.equal(desktopCaps.canUseSystemNotification, false);
});

test('Markdown 书页拆分：支持多页、引用与落款', () => {
  const pages = parseTimepostPages(synthMonthly.markdown);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].heading, '合成测试月小结');
  assert.equal(pages[1].heading, '第二页标题');

  const wPages = parseTimepostPages(synthWeekly.markdown);
  assert.equal(wPages.length, 1);
  assert.equal(wPages[0].quote, '「合成引用语。」');
  assert.equal(wPages[0].sign, '合成落款');
});
