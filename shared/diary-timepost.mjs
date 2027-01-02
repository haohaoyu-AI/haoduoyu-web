// 时间来信（周 / 月 / 年）纯逻辑模块：北京时间送达门控、跨端去重、隐私通用文案、权限开关与三端能力探测。
// 不依赖 DOM，可在浏览器与 Node 自动测试中直接复用。

const BJ_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

export const GENERIC_NOTICE_COPY = Object.freeze({
  weekly: Object.freeze({
    title: '好多鱼',
    body: '上周的日记小结已经备好，点开看看。',
    timeLabel: '周一 · 上午',
  }),
  monthly: Object.freeze({
    title: '好多鱼',
    body: '上个月的日记小结已经备好，点开看看。',
    timeLabel: '月初 · 1 日',
  }),
  yearly: Object.freeze({
    title: '好多鱼',
    body: '你的年度来信已经备好，点开看看。',
    timeLabel: '元旦 · 惊喜',
  }),
});

export function beijingParts(nowMs = Date.now()) {
  const d = new Date(nowMs + BJ_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const weekday = d.getUTCDay(); // 0=周日, 1=周一, ...
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const pad = n => String(n).padStart(2, '0');
  const dateStr = `${year}-${pad(month)}-${pad(day)}`;
  const monthStr = `${year}-${pad(month)}`;
  return { year, month, day, weekday, hour, minute, dateStr, monthStr };
}

export function shiftDateStr(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  const pad = n => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function nextMonthFirstDay(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-01`;
}

export function formatWeekRange(mondayStr) {
  if (!mondayStr || !/^\d{4}-\d{2}-\d{2}$/.test(mondayStr)) return '';
  const sundayStr = shiftDateStr(mondayStr, 6);
  const [, m1, d1] = mondayStr.split('-').map(Number);
  const [, m2, d2] = sundayStr.split('-').map(Number);
  return `${m1} 月 ${d1} 日 — ${m2} 月 ${d2} 日`;
}

export function formatDeliveryStamp(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const zhDay = '日一二三四五六'[wd];
  return `${m} 月 ${d} 日 · 周${zhDay}`;
}

export function letterIdOf(kind, period) {
  return `${kind}:${period}`;
}

export function createTimepostState(initial = null) {
  const base = initial && typeof initial === 'object' ? initial : {};
  return {
    read: { ...(base.read || {}) },
    notified: { ...(base.notified || {}) },
    updatedAt: Number(base.updatedAt) || 0,
  };
}

export function isLetterRead(state, letterId, version = 1) {
  const rec = state?.read?.[letterId];
  return Boolean(rec && Number(rec.version) >= Number(version));
}

export function isLetterNotified(state, letterId, version = 1) {
  const rec = state?.notified?.[letterId];
  return Boolean(rec && Number(rec.version) >= Number(version));
}

export function markLetterRead(state, letterId, version = 1, { at = Date.now(), deviceId = 'local' } = {}) {
  const next = createTimepostState(state);
  const prev = next.read[letterId];
  if (!prev || version > prev.version || (version === prev.version && at < prev.at)) {
    next.read[letterId] = { version, at, deviceId };
    next.updatedAt = Math.max(next.updatedAt, at);
  }
  return next;
}

export function markLetterNotified(state, letterId, version = 1, { at = Date.now(), deviceId = 'local' } = {}) {
  const next = createTimepostState(state);
  const prev = next.notified[letterId];
  if (!prev || version > prev.version || (version === prev.version && at < prev.at)) {
    next.notified[letterId] = { version, at, deviceId };
    next.updatedAt = Math.max(next.updatedAt, at);
  }
  return next;
}

export function mergeTimepostStates(localState, remoteState) {
  const a = createTimepostState(localState);
  const b = createTimepostState(remoteState);
  const mergeMap = (m1, m2) => {
    const out = { ...m1 };
    for (const [k, rec] of Object.entries(m2)) {
      if (!rec || typeof rec !== 'object') continue;
      const cur = out[k];
      if (!cur || Number(rec.version) > Number(cur.version) ||
          (Number(rec.version) === Number(cur.version) && Number(rec.at) < Number(cur.at))) {
        out[k] = { version: Number(rec.version) || 1, at: Number(rec.at) || 0, deviceId: String(rec.deviceId || 'remote') };
      }
    }
    return out;
  };
  return {
    read: mergeMap(a.read, b.read),
    notified: mergeMap(a.notified, b.notified),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  };
}

export function defaultNotificationPrefs() {
  return { enabled: true, weekly: true, monthly: true, yearly: true };
}

export function normalizeNotificationPrefs(raw) {
  const d = defaultNotificationPrefs();
  if (!raw || typeof raw !== 'object') return d;
  return {
    enabled: raw.enabled !== false,
    weekly: raw.weekly !== false,
    monthly: raw.monthly !== false,
    yearly: raw.yearly !== false,
  };
}

/**
 * 隐私通知严格仅使用通用文案，绝不包含任何日记正文、标题、原话、人名或地点。
 */
export function buildPrivacyNotice(kind) {
  const tpl = GENERIC_NOTICE_COPY[kind];
  if (!tpl) return null;
  return { kind, title: tpl.title, body: tpl.body, timeLabel: tpl.timeLabel };
}

export function isPrivacySafeNotice(notice) {
  if (!notice || typeof notice !== 'object') return false;
  const tpl = GENERIC_NOTICE_COPY[notice.kind];
  return Boolean(tpl && notice.title === tpl.title && notice.body === tpl.body);
}

/**
 * 三端通知能力核实：Web/PWA、Android App 桥接、Desktop 桌面端。
 */
export function detectNotificationCapabilities(env = typeof window !== 'undefined' ? window : null) {
  const hasAndroidBridge = Boolean(env && (env.HaoduoyuApp || env.HaoduoyuNative || env.Android));
  const androidNativeNotify = Boolean(
    hasAndroidBridge &&
    (typeof env.HaoduoyuApp?.notifyTimepost === 'function' ||
     typeof env.HaoduoyuNative?.notifyTimepost === 'function' ||
     typeof env.Android?.notifyTimepost === 'function')
  );
  const isDesktop = Boolean(
    env && !hasAndroidBridge &&
    typeof env.matchMedia === 'function' &&
    env.matchMedia('(hover:hover) and (pointer:fine)').matches
  );
  const hasWebNotification = Boolean(env && typeof env.Notification !== 'undefined');
  const permission = hasWebNotification ? String(env.Notification.permission || 'default') : 'unsupported';
  const hasServiceWorker = Boolean(env && env.navigator && 'serviceWorker' in env.navigator);

  const platform = hasAndroidBridge ? 'android' : (isDesktop ? 'desktop' : 'web');
  return {
    platform,
    web: { supported: hasWebNotification, permission, serviceWorker: hasServiceWorker },
    android: { detected: hasAndroidBridge, nativeNotifyBridge: androidNativeNotify },
    desktop: { detected: isDesktop, usesWebNotification: isDesktop && hasWebNotification },
    canUseSystemNotification: androidNativeNotify || (hasWebNotification && permission === 'granted'),
  };
}

function hasGeneratedContent(row) {
  return Boolean(row && Number(row.version) > 0 && typeof row.markdown === 'string' && row.markdown.trim().length > 0);
}

/**
 * 评估当前时间点下周/月/年时间来信的送达状态与提醒资格。
 * - 周小结：下周一上午（默认 08:00 北京时间起）且周日日记已整理后送达；未生成绝不空推。
 * - 月小结：下月 1 日（北京时间起）送达；未生成绝不空推。
 * - 年小结：需 enableAnnual === true，元旦（次年 1 月 1 日）起送达；未生成绝不空推。
 */
export function evaluateTimepostDelivery({
  nowMs = Date.now(),
  weekly = null,
  monthly = null,
  yearly = null,
  sundayDiaryReady = false,
  mondayHour = 8,
  enableAnnual = false,
  state = null,
  prefs = null,
} = {}) {
  const bj = beijingParts(nowMs);
  const st = createTimepostState(state);
  const pf = normalizeNotificationPrefs(prefs);
  const items = [];
  const pendingNotices = [];

  // 1. 周小结
  if (hasGeneratedContent(weekly) && typeof weekly.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(weekly.week)) {
    const nextMonday = shiftDateStr(weekly.week, 7);
    const afterMondayMorning = bj.dateStr > nextMonday || (bj.dateStr === nextMonday && bj.hour >= mondayHour);
    const deliverable = Boolean(sundayDiaryReady && afterMondayMorning);
    const reason = !sundayDiaryReady ? 'waiting_sunday_diary' : (!afterMondayMorning ? 'before_monday_morning' : 'ready');
    const id = letterIdOf('weekly', weekly.week);
    const read = isLetterRead(st, id, weekly.version);
    const notified = isLetterNotified(st, id, weekly.version);
    const item = {
      kind: 'weekly',
      letterId: id,
      period: weekly.week,
      version: weekly.version,
      title: weekly.title || extractFirstHeading(weekly.markdown) || '上周小结',
      dateLabel: weekly.dateRange || formatWeekRange(weekly.week),
      deliveryLabel: formatDeliveryStamp(nextMonday),
      actionLabel: '翻开这一周',
      markdown: weekly.markdown,
      deliverable,
      reason,
      read,
      notified,
    };
    items.push(item);
    const check = shouldDispatchNotice(item, st, pf);
    if (check.allow) pendingNotices.push({ letterId: id, version: weekly.version, ...buildPrivacyNotice('weekly') });
  }

  // 2. 月小结
  if (hasGeneratedContent(monthly) && typeof monthly.month === 'string' && /^\d{4}-\d{2}$/.test(monthly.month)) {
    const firstDay = nextMonthFirstDay(monthly.month);
    const deliverable = bj.dateStr >= firstDay;
    const reason = deliverable ? 'ready' : 'before_month_first';
    const id = letterIdOf('monthly', monthly.month);
    const read = isLetterRead(st, id, monthly.version);
    const notified = isLetterNotified(st, id, monthly.version);
    const item = {
      kind: 'monthly',
      letterId: id,
      period: monthly.month,
      version: monthly.version,
      title: monthly.title || extractFirstHeading(monthly.markdown) || `${Number(monthly.month.slice(5))}月小结`,
      dateLabel: monthly.month.replace('-', '.'),
      deliveryLabel: formatDeliveryStamp(firstDay),
      actionLabel: `回看${Number(monthly.month.slice(5))}月`,
      markdown: monthly.markdown,
      deliverable,
      reason,
      read,
      notified,
    };
    items.push(item);
    const check = shouldDispatchNotice(item, st, pf);
    if (check.allow) pendingNotices.push({ letterId: id, version: monthly.version, ...buildPrivacyNotice('monthly') });
  }

  // 3. 年小结（仅在 enableAnnual === true 时启用，草稿送审独立可控）
  if (enableAnnual && hasGeneratedContent(yearly) && typeof yearly.year === 'string' && /^\d{4}$/.test(yearly.year)) {
    const newYearDay = `${Number(yearly.year) + 1}-01-01`;
    const deliverable = bj.dateStr >= newYearDay;
    const reason = deliverable ? 'ready' : 'before_new_year';
    const id = letterIdOf('yearly', yearly.year);
    const read = isLetterRead(st, id, yearly.version);
    const notified = isLetterNotified(st, id, yearly.version);
    const item = {
      kind: 'yearly',
      letterId: id,
      period: yearly.year,
      version: yearly.version,
      title: yearly.title || extractFirstHeading(yearly.markdown) || '致走过这一年的你',
      dateLabel: `${yearly.year} · 年度来信`,
      deliveryLabel: '元旦 · 首次打开',
      actionLabel: '拆开这封信',
      markdown: yearly.markdown,
      deliverable,
      reason,
      read,
      notified,
      shouldAutoGreet: deliverable && !read,
    };
    items.push(item);
    const check = shouldDispatchNotice(item, st, pf);
    if (check.allow) pendingNotices.push({ letterId: id, version: yearly.version, ...buildPrivacyNotice('yearly') });
  }

  return {
    beijing: bj,
    items,
    visibleItems: items.filter(it => it.deliverable),
    pendingNotices,
  };
}

export function shouldDispatchNotice(item, state, prefs) {
  if (!item || !item.deliverable) return { allow: false, reason: 'not_ready_no_empty_push' };
  const pf = normalizeNotificationPrefs(prefs);
  if (!pf.enabled || !pf[item.kind]) return { allow: false, reason: 'disabled_by_user' };
  if (isLetterRead(state, item.letterId, item.version)) return { allow: false, reason: 'already_read' };
  if (isLetterNotified(state, item.letterId, item.version)) return { allow: false, reason: 'deduped_cross_device' };
  return { allow: true, reason: 'ok' };
}

export function extractFirstHeading(markdown) {
  if (typeof markdown !== 'string') return '';
  const match = markdown.match(/^#{1,3}\s+(.+)$/m);
  return match ? match[1].trim() : '';
}

/**
 * 将 Markdown 小结拆分为适合书页翻阅的页面数组，不硬编码任何样例内容。
 * 支持按 `---` 或 `## ` 分页。
 */
export function parseTimepostPages(markdown, fallbackHeading = '', fallbackKicker = '') {
  if (typeof markdown !== 'string' || !markdown.trim()) return [];
  const rawSections = markdown.trim().split(/\n---\n|\n(?=#{2}\s+)/).map(s => s.trim()).filter(Boolean);
  return rawSections.map((sec, idx) => {
    const lines = sec.split('\n').map(l => l.trim()).filter(Boolean);
    let heading = '';
    let kicker = fallbackKicker;
    const paragraphs = [];
    let quote = '';
    let sign = '';

    for (const line of lines) {
      if (!heading && /^#{1,3}\s+/.test(line)) {
        heading = line.replace(/^#{1,3}\s+/, '').trim();
      } else if (/^>\s*/.test(line)) {
        const q = line.replace(/^>\s*/, '').trim();
        quote = quote ? `${quote} ${q}` : q;
      } else if (/^——\s*/.test(line)) {
        sign = line.replace(/^——\s*/, '').trim();
      } else {
        paragraphs.push(line);
      }
    }
    return {
      index: idx,
      heading: heading || fallbackHeading || `第 ${idx + 1} 页`,
      kicker: kicker || `第 ${idx + 1} 页`,
      paragraphs,
      quote,
      sign,
    };
  });
}
