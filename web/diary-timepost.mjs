// 日记 · 时间来信独立模块（周 / 月卡片、书页翻阅、收起重读、跨端同步与隐私通知开关）
// 视觉风格与响应式断点对齐 timepost-4m7.html；样式完全隔离在 .tp-book 命名空间。

import {
  beijingParts,
  buildPrivacyNotice,
  createTimepostState,
  defaultNotificationPrefs,
  detectNotificationCapabilities,
  evaluateTimepostDelivery,
  markLetterNotified,
  markLetterRead,
  mergeTimepostStates,
  normalizeNotificationPrefs,
  parseTimepostPages,
  shiftDateStr,
} from '../shared/diary-timepost.mjs';
import { apiNetwork } from './core/api.mjs';
import { state as appState } from './core/state.mjs';
import { hasVoiceDay, rowsOfDay } from './diary-book.mjs';

const STORAGE_PREFIX = 'haoduoyu:timepost:';

const esc = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const svg = (w, h, content, aspect = 'xMidYMid slice', cls = 'tp-art') =>
  `<svg aria-hidden="true" class="${cls}" viewBox="0 0 ${w} ${h}" ` +
  `preserveAspectRatio="${aspect}" xmlns="http://www.w3.org/2000/svg">${content}</svg>`;
const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');

const hill = (y, a, c, phase) =>
  `<path fill="${c}" d="M-10 260 ` +
  seq(44, i => {
    const px = i * 10 - 10;
    const py = y + a * Math.sin(i / 7 + phase) + a * 0.36 * Math.cos(i / 2.3 + phase) + Math.sin(i * 4) * 2;
    return `L${px} ${py}`;
  }) + ' V260Z"/>';

const leafPalette = ['#3a654f', '#76926f', '#53785a', '#a2ac76'];
const leafAt = i => {
  const tx = i * i * 0.13 - i * 0.7;
  const ty = -14 - i * 11;
  const rot = i % 2 ? -54 : 47;
  const sc = 1.1 - i * 0.045;
  return `<g transform="translate(${tx} ${ty}) rotate(${rot}) scale(${sc})">` +
    `<path d="M0 0 Q-12 -23 0 -44 Q17 -26 0 0" fill="${leafPalette[i % 4]}"/>` +
    `<path d="M0 0L0 -35" stroke="#eaf0c0" opacity=".55" stroke-width=".8"/></g>`;
};

const branch = (x, y, angle, k) =>
  `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${k})">` +
  `<path d="M0 0 Q-8 -60 10 -149" fill="none" stroke="#345c48" stroke-width="1.3"/>` +
  seq(11, leafAt) +
  `<path d="M10 -144q-7 -22 8 -37q9 20 -8 37" fill="#4a715e"/></g>`;

export function greenArt() {
  const berries = '<g stroke="#8b6749" fill="#c5673c">' +
    '<path d="M252 230q14-37 42-61m-25 26l-10-28m10 27l33-5" fill="none"/>' +
    '<circle cx="294" cy="168" r="4"/><circle cx="258" cy="166" r="5"/>' +
    '<circle cx="301" cy="189" r="4"/></g>';
  return svg(400, 240,
    '<rect width="400" height="240" fill="#e5ebde"/><circle cx="321" cy="100" r="62" fill="#f6efd7"/>' +
    hill(185, 16, '#c7d7c5', 0.6) + hill(203, 18, '#99b29b', 1.3) + hill(224, 19, '#75917d', 4.1) +
    branch(356, 270, -38, 1.23) + branch(308, 270, 13, 1.12) + branch(370, 252, 32, 0.8) + berries,
    'xMaxYMid slice'
  );
}

export function nightArt() {
  const stars = seq(48, i =>
    `<circle cx="${(i * 67) % 398}" cy="${(i * i * 19 + 6) % 146}" ` +
    `r="${(i % 4) * 0.24 + 0.28}" fill="#ffe4ac" opacity=".65"/>`
  );
  const ripples = seq(20, i =>
    `<path stroke="#efcc8c" opacity=".6" stroke-width="1.45" ` +
    `d="M${286 + Math.sin(i * 9) * 13 + (i % 6) * 6} ${193 + i * 2.4}h${10 + (i * 13) % 31}"/>`
  );
  const houses = seq(7, i =>
    `<g transform="translate(${145 + i * 21} ${191 - (i % 2) * 6})">` +
    `<rect width="21" height="${16 + (i % 2) * 6}" y="-16" fill="#142b39"/>` +
    '<path d="M-4 -15l14 -10 15 10z" fill="#101f2b"/>' +
    '<rect x="4" y="-11" width="5" height="7" fill="#ebc485"/></g>'
  );
  return svg(400, 240,
    '<rect width="400" height="240" fill="#1c3548"/>' + stars +
    '<circle cx="314" cy="94" r="44" fill="#ecce8f" opacity=".08"/>' +
    '<circle cx="314" cy="94" r="29" fill="#f7dfaa"/>' +
    hill(163, 19, '#39546a', 0.7) + hill(179, 15, '#2b4559', 2.7) +
    '<path d="M0 191H400V240H0Z" fill="#3f6070"/>' + ripples + houses +
    '<path d="M0 179Q123 144 217 204L0 240M400 148L351 204L400 220Z" fill="#122a38"/>',
    'xMaxYMid slice'
  );
}

export function redArt() {
  const waves = seq(16, i =>
    `<path d="M-20 ${175 + i * 6} C130 ${132 + i * 8} 208 ${260 + i * 3} 405 ${158 + i * 7} ` +
    `S600 ${135 + i * 10} 735 ${96 + i * 6}" fill="none" stroke="#d39a63" opacity=".3" stroke-width=".8"/>`
  );
  const sparks = seq(40, i =>
    `<circle cx="${(i * 111) % 690}" cy="${(i * i * 17) % 245}" ` +
    `r="${(i % 3) * 0.52 + 0.4}" fill="#ffdc9d" opacity=".5"/>`
  );
  return svg(690, 250,
    '<rect width="690" height="250" fill="#742e26"/>' +
    '<circle cx="522" cy="85" r="191" fill="#943e2d"/>' + waves + sparks
  );
}

export function envelopeArt(year = '2026') {
  const body = '<rect x="5" y="6" width="310" height="198" rx="6" fill="#e9cf9e"/>' +
    '<path d="M5 6L160 119L315 6" fill="#b28b5e"/>' +
    '<path d="M5 204L143 84Q160 69 177 84L315 204" fill="#f4dfb6" stroke="#c9a574"/>' +
    '<path d="M5 6L150 127Q160 136 170 127L315 6" fill="#c29e6a" opacity=".5"/>' +
    '<path d="M5 6L148 117Q160 129 172 117L315 6" fill="#fdf0d3" stroke="#c5a574"/>' +
    '<path d="M17 12L149 111Q160 119 171 111L303 12" stroke="#c39d5a" fill="none"/>' +
    '<rect x="14" y="15" width="292" height="180" rx="2" fill="none" stroke="#bb985c" opacity=".62"/>' +
    `<text x="160" y="49" font-family="Georgia,serif" font-size="25" text-anchor="middle" ` +
    `letter-spacing="5" fill="#946a36">${esc(year)}</text>`;
  const wax = '<g class="tp-wax"><circle cx="160" cy="109" r="31" fill="#5f231a" opacity=".3"/>' +
    '<path d="M158 76Q171 75 179 83T191 103T185 126T162 138T139 130T129 108T138 86T158 76" ' +
    'fill="#a83524" stroke="#7e2819" stroke-width="2"/>' +
    '<circle cx="160" cy="107" r="24" fill="#8d281b" stroke="#d57450" stroke-width="1.4"/>' +
    '<path d="M142 107Q158 89 174 108Q157 125 142 107L139 98L139 116Z" fill="none" ' +
    'stroke="#e9ac73" stroke-width="2"/><circle cx="167" cy="105" r="1.8" fill="#e9ac73"/></g>';
  return svg(320, 210, body + wax, 'xMidYMid meet', 'tp-envelope');
}

function ensureStyles() { /* 样式已静态打包至 public/workbench.css，避免被严格 CSP 拦截 */ }

function readStorageJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorageJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* 隐私模式或空间满时静默降级 */ }
}

function verifiedOwnerHeaders() {
  const scope = appState?.me?.recordingScope;
  return scope ? { 'X-Diary-Owner': scope } : undefined;
}

function renderTile(item) {
  const isMonth = item.kind === 'monthly', isYear = item.kind === 'yearly';
  const art = isYear ? redArt() : (isMonth ? nightArt() : greenArt());
  const stampLabel = isYear ? '年小结' : (isMonth ? '月小结' : '周小结');
  const cls = isYear ? 'tp-year' : (isMonth ? 'tp-month' : 'tp-week');
  const actionText = item.read ? '再次阅读' : item.actionLabel;
  return `<button type="button" class="tp-grain tp-tile ${cls} ${item.read ? 'tp-read' : ''}" ` +
    `data-tp-open="${esc(item.letterId)}">${art}` +
    `<span class="tp-cardtop"><span class="tp-stamp">${stampLabel}</span>` +
    `<span class="tp-time">${esc(item.deliveryLabel)}</span></span>` +
    `<h2>${esc(item.title)}</h2><span class="${isYear ? 'tp-fine' : 'tp-date'}">${esc(item.dateLabel)}</span>` +
    `${isYear ? envelopeArt(item.period) : ''}` +
    `<span class="tp-action">${esc(actionText)}　→</span></button>`;
}

function renderGreet(item) {
  return `<div class="tp-stage tp-greet tp-grain" data-tp-stage>${redArt()}` +
    '<div class="tp-flex"><span class="tp-fine">元旦　·　年度惊喜</span>' +
    '<button type="button" class="tp-close tp-push" data-tp-close>稍后再看　×</button></div>' +
    `<div class="tp-scene"><div class="tp-yearnum">—　${esc(item.period)}　—</div>` +
    '<h2>这是你的这一年</h2><p>有些画面，你也许已经忘了。<br>翻开这一封信，再去看看吧。</p>' +
    `<button type="button" class="tp-letter" aria-label="拆开信封" data-tp-unseal>${envelopeArt(item.period)}</button>` +
    '<button type="button" class="tp-goldbtn" data-tp-unseal>拆开这封信</button></div></div>';
}

function renderNoticeBox(delivery, prefs, showNoticePanel) {
  if (!prefs.enabled || !showNoticePanel) return '';
  const fallback = delivery.visibleItems[0]
    ? { letterId: delivery.visibleItems[0].letterId, ...buildPrivacyNotice(delivery.visibleItems[0].kind) }
    : null;
  const notice = delivery.pendingNotices[0] || fallback;
  if (!notice) return '';
  return `<button type="button" class="tp-notice" data-tp-open="${esc(notice.letterId)}">` +
    `<div class="tp-flex"><b>${esc(notice.title)}</b>` +
    `<span class="tp-muted tp-push">${esc(notice.timeLabel)}</span></div>` +
    `<p>${esc(notice.body)}</p></button>`;
}

function renderReader(item, pageIndex) {
  const pages = parseTimepostPages(item.markdown, item.title, item.dateLabel);
  const total = Math.max(1, pages.length);
  const idx = Math.max(0, Math.min(pageIndex, total - 1));
  const page = pages[idx] || { heading: item.title, kicker: item.dateLabel, paragraphs: [], quote: '', sign: '' };
  const stripArt = (item.kind === 'monthly' ? idx % 2 === 0 : idx % 2 === 1) ? nightArt() : greenArt();
  const kindLabel = item.kind === 'monthly' ? '月小结' : '周小结';
  const nextBtn = idx + 1 < total
    ? `<button type="button" data-tp-page="${idx + 1}">下一页 →</button>`
    : '<button type="button" data-tp-close>读完收起</button>';
  return `<div class="tp-stage" data-tp-stage>` +
    `<div class="tp-flex"><span class="tp-muted">${kindLabel}　·　${esc(item.dateLabel)}</span>` +
    '<button type="button" class="tp-close tp-push" data-tp-close>收起 ×</button></div>' +
    `<article class="tp-page tp-grain"><div class="tp-kicker">${esc(page.kicker)}</div>` +
    `<h2>${esc(page.heading)}</h2><div class="tp-strip">${stripArt}</div>` +
    page.paragraphs.map(p => `<p>${esc(p)}</p>`).join('') +
    (page.quote ? `<p class="tp-quote">${esc(page.quote)}</p>` : '') +
    (page.sign ? `<p class="tp-sign">${esc(page.sign)}</p>` : '') +
    `</article><div class="tp-flex tp-pnav">` +
    `<button type="button" data-tp-page="${idx - 1}" ${idx === 0 ? 'disabled' : ''}>← 上一页</button>` +
    `<span>${idx + 1} / ${total}</span>${nextBtn}</div></div>`;
}

function renderHome(delivery, prefs, showNoticePanel) {
  const caps = detectNotificationCapabilities(typeof window !== 'undefined' ? window : null);
  const noticeHtml = renderNoticeBox(delivery, prefs, showNoticePanel);
  const pairItems = delivery.visibleItems.filter(it => it.kind !== 'yearly');
  const yearItem = delivery.visibleItems.find(it => it.kind === 'yearly');
  const singleCls = pairItems.length === 1 ? ' tp-single' : '';
  const permText = !prefs.enabled ? '提醒已关' : (caps.canUseSystemNotification ? '提醒已开' : '安静提醒');
  const toggleBtn = prefs.enabled && delivery.visibleItems.length > 0
    ? `<button type="button" class="tp-pill" data-tp-toggle-notice>${showNoticePanel ? '隐藏通知' : '看通知'}</button>`
    : '';
  const subtitle = yearItem ? '日记里的周、月、年小结' : '日记里的周、月小结';
  const greetBtn = yearItem ? '　·　<button type="button" data-tp-greet>模拟元旦首次打开</button>' : '';
  return `<div class="tp-home"><div class="tp-flex tp-lead">` +
    `<div><h1>时间来信</h1><span class="tp-muted">${subtitle}</span></div>` +
    `<div class="tp-controls">${toggleBtn}` +
    `<button type="button" class="tp-pill" data-tp-toggle-pref ` +
    `aria-pressed="${prefs.enabled ? 'true' : 'false'}">${permText}</button></div></div>` +
    `<div class="tp-notice-box" ${noticeHtml ? '' : 'hidden'}>${noticeHtml}</div>` +
    (pairItems.length ? `<div class="tp-pair${singleCls}">${pairItems.map(renderTile).join('')}</div>` : '') +
    (yearItem ? `<div class="tp-annual">${renderTile(yearItem)}</div>` : '') +
    `<div class="tp-smallline">拆过的信随时可重读${greetBtn}</div></div>`;
}

async function requestNotifyPermission(skip) {
  if (skip || typeof window === 'undefined') return;
  const N = window.Notification;
  if (typeof N?.requestPermission === 'function' && N.permission === 'default') {
    try { await N.requestPermission(); } catch { /* 静默降级 */ }
  }
}

function dispatchSystemNotices(pending, claimedIds, demoMode) {
  if (demoMode || typeof window === 'undefined' || !claimedIds?.length) return;
  const N = window.Notification;
  if (typeof N !== 'function' || N.permission !== 'granted') return;
  const allowed = new Set(claimedIds);
  for (const notice of pending) {
    if (!allowed.has(notice.letterId)) continue;
    try { new N(notice.title, { body: notice.body, tag: notice.letterId }); } catch { /* 静默降级 */ }
  }
}

function createNoticeFlusher(getCtx) {
  let notifying = false;
  return async () => {
    const { pending, prefs, opts, buildCandidate, markAll, push } = getCtx();
    if (notifying || !pending.length || !prefs.enabled || opts.demoMode) return;
    if (typeof window === 'undefined' || window.Notification?.permission !== 'granted') return;
    notifying = true;
    try {
      if (opts.remoteSync === false) {
        markAll(pending);
        dispatchSystemNotices(pending, pending.map(n => n.letterId), opts.demoMode);
        return;
      }
      const res = await push(buildCandidate(pending));
      if (res) dispatchSystemNotices(pending, res.newlyNotified || [], opts.demoMode);
    } finally { notifying = false; }
  };
}

function createRemoteSync(getOpts, getLocal, applyRemote) {
  let inFlight = null;
  const fetcher = () => getOpts().stateFetcher || getOpts().fetcher || apiNetwork;
  async function push(overrideState = null) {
    if (getOpts().remoteSync === false) return null;
    while (inFlight) {
      try { await inFlight; } catch { /* ignore */ }
    }
    const task = (async () => {
      try {
        const { state, prefs, prefsUpdatedAt } = getLocal();
        const data = await fetcher()('/assistant/timepost-state', {
          method: 'POST', silent: true, headers: verifiedOwnerHeaders(),
          body: { state: overrideState || state, prefs, prefsUpdatedAt },
        });
        if (data) applyRemote(data, false);
        return data || null;
      } catch { return null; }
    })();
    inFlight = task;
    try { return await task; } finally { if (inFlight === task) inFlight = null; }
  }
  async function pull() {
    if (getOpts().remoteSync === false) return;
    try {
      const data = await fetcher()('/assistant/timepost-state', {
        silent: true, headers: verifiedOwnerHeaders(),
      });
      if (!data) return;
      if (applyRemote(data, true)) void push();
    } catch { /* 离线静默降级 */ }
  }
  return { push, pull };
}

function makeClickHandler(root, ctx) {
  return async ev => {
    const btn = ev.target.closest('button');
    if (!btn || !root.contains(btn)) return;
    if (btn.hasAttribute('data-tp-open')) {
      const item = ctx.delivery()?.visibleItems.find(it => it.letterId === btn.getAttribute('data-tp-open'));
      if (!item) return;
      ctx.openItem(item);
    } else if (btn.hasAttribute('data-tp-close')) ctx.close();
    else if (btn.hasAttribute('data-tp-page')) ctx.turnPage(Number(btn.getAttribute('data-tp-page')));
    else if (btn.hasAttribute('data-tp-toggle-notice')) ctx.toggleNotice();
    else if (btn.hasAttribute('data-tp-toggle-pref')) await ctx.togglePref();
    else if (btn.hasAttribute('data-tp-greet')) ctx.greet();
    else if (btn.hasAttribute('data-tp-unseal')) ctx.unseal();
  };
}

async function toggleNotifyPref(prefs, opts, savePrefs, clearNotice) {
  const needPerm = prefs.enabled && !opts.skipPermissionPrompt && typeof window !== 'undefined' &&
    typeof window.Notification?.requestPermission === 'function' && window.Notification.permission === 'default';
  if (needPerm) { await requestNotifyPermission(opts.skipPermissionPrompt); return prefs; }
  const next = { ...prefs, enabled: !prefs.enabled }; savePrefs(next);
  if (!next.enabled) clearNotice(); else await requestNotifyPermission(opts.skipPermissionPrompt);
  return next;
}

function scheduleUnseal(root, onDone) {
  root.querySelector('[data-tp-stage]')?.classList.add('tp-opening');
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  setTimeout(onDone, reduced ? 0 : 660);
}

function initTimepostStore(opts) {
  const keyOf = t => `${STORAGE_PREFIX}${t}:${String(opts.owner || 'default')}`;
  const state = mergeTimepostStates(createTimepostState(readStorageJson(keyOf('state'), null)), createTimepostState(opts.remoteState || null));
  const saved = readStorageJson(keyOf('prefs'), null);
  const prefs = normalizeNotificationPrefs(saved?.prefs || saved || opts.prefs || defaultNotificationPrefs());
  return { keyOf, state, prefs, prefsUpdatedAt: Number(saved?.updatedAt) || 0 };
}

function buildNotifiedCandidate(tpState, list, opts) {
  const m = { at: opts.nowMs ?? Date.now(), deviceId: opts.deviceId || 'web' };
  let next = tpState;
  for (const n of list) next = markLetterNotified(next, n.letterId, n.version, m);
  return next;
}

/**
 * 独立挂载「时间来信」卡片与翻页阅读器，支持跨端状态同步（/assistant/timepost-state）。
 */
export function mountDiaryTimepost(container, initialOptions = {}) {
  if (!container) return null;
  ensureStyles();
  let opts = { ...initialOptions };
  const store = initTimepostStore(opts);
  let tpState = store.state, prefs = store.prefs, prefsUpdatedAt = store.prefsUpdatedAt;
  let activeView = null, showNoticePanel = false, lastDelivery = null;
  const keyOf = t => `${STORAGE_PREFIX}${t}:${String(opts.owner || 'default')}`;
  const root = document.createElement('section');
  root.className = 'tp-book'; root.setAttribute('aria-label', '时间来信');
  container.innerHTML = ''; container.appendChild(root);
  const remote = createRemoteSync(() => opts, () => ({ state: tpState, prefs, prefsUpdatedAt }), (data, draw) => {
    const merged = mergeTimepostStates(tpState, data.state);
    const ahead = JSON.stringify(merged) !== JSON.stringify(createTimepostState(data.state));
    tpState = merged; writeStorageJson(keyOf('state'), tpState);
    const at = Number(data.prefsUpdatedAt) || 0;
    if (data.prefs && at > prefsUpdatedAt) {
      prefs = normalizeNotificationPrefs(data.prefs); prefsUpdatedAt = at; writeStorageJson(keyOf('prefs'), { prefs, updatedAt: at });
    }
    if (draw) render();
    return ahead || prefsUpdatedAt > at;
  });
  const buildCandidate = list => buildNotifiedCandidate(tpState, list, opts);
  const markNotified = list => { tpState = buildCandidate(list); writeStorageJson(keyOf('state'), tpState); };
  const flush = createNoticeFlusher(() => ({
    pending: lastDelivery?.pendingNotices || [], prefs, opts, push: remote.push, buildCandidate, markAll: markNotified,
  }));
  function render() {
    lastDelivery = evaluateTimepostDelivery({
      nowMs: opts.nowMs ?? Date.now(), weekly: opts.weekly || null, monthly: opts.monthly || null,
      yearly: opts.enableAnnual ? (opts.yearly || null) : null,
      sundayDiaryReady: Boolean(opts.sundayDiaryReady), enableAnnual: Boolean(opts.enableAnnual), state: tpState, prefs,
    });
    root.hidden = !lastDelivery.visibleItems.length;
    if (root.hidden) { root.innerHTML = ''; return; }
    root.innerHTML = activeView
      ? (activeView.mode === 'greet' ? renderGreet(activeView.item) : renderReader(activeView.item, activeView.pageIndex))
      : renderHome(lastDelivery, prefs, showNoticePanel);
    void flush();
  }
  const saveState = () => { writeStorageJson(keyOf('state'), tpState); opts.onStateChange?.(tpState); void remote.push(); };
  const savePrefs = () => {
    prefsUpdatedAt = opts.nowMs ?? Date.now();
    writeStorageJson(keyOf('prefs'), { prefs, updatedAt: prefsUpdatedAt }); opts.onPrefsChange?.(prefs); void remote.push();
  };
  const openGreet = item => { activeView = { mode: 'greet', item, pageIndex: 0 }; render(); };
  const openItem = (item, skip = false) => {
    if (item.kind === 'yearly' && !item.read && !skip) return openGreet(item);
    const m = { at: opts.nowMs ?? Date.now(), deviceId: opts.deviceId || 'web' };
    tpState = markLetterNotified(markLetterRead(tpState, item.letterId, item.version, m), item.letterId, item.version, m);
    saveState(); showNoticePanel = false; activeView = { mode: 'reader', item, pageIndex: 0 }; render();
  };
  const onClick = makeClickHandler(root, {
    delivery: () => lastDelivery, openItem, close: () => { activeView = null; render(); },
    turnPage: n => { if (activeView) { activeView = { ...activeView, pageIndex: n }; render(); } },
    toggleNotice: () => { showNoticePanel = !showNoticePanel; render(); },
    togglePref: async () => { prefs = await toggleNotifyPref(prefs, opts, p => { prefs = p; savePrefs(); }, () => { showNoticePanel = false; }); render(); },
    greet: () => { const y = lastDelivery?.visibleItems.find(i => i.kind === 'yearly'); if (y) openGreet(y); },
    unseal: () => { const t = activeView?.mode === 'greet' && activeView.item; if (t) scheduleUnseal(root, () => activeView?.item === t && openItem(t, 1)); },
  });
  const onKeydown = ev => { if (ev.key === 'Escape' && activeView) { activeView = null; render(); } };
  const onOnline = () => { void remote.pull(); };
  root.addEventListener('click', onClick); document.addEventListener('keydown', onKeydown);
  if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
  render(); void remote.pull();
  return {
    syncRemote: remote.pull,
    update(next = {}) {
      opts = { ...opts, ...next };
      if (next.remoteState) { tpState = mergeTimepostStates(tpState, next.remoteState); writeStorageJson(keyOf('state'), tpState); }
      render();
    },
    destroy() {
      root.removeEventListener('click', onClick); document.removeEventListener('keydown', onKeydown);
      if (typeof window !== 'undefined') window.removeEventListener('online', onOnline); root.remove();
    },
    getState: () => ({ state: tpState, prefs, prefsUpdatedAt, delivery: lastDelivery }),
  };
}

export function targetSummaryPeriods(todayStr) {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(todayStr || '')) ? todayStr : beijingParts().dateStr;
  const [y, m, d] = today.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const prevMonday = shiftDateStr(shiftDateStr(today, -((wd + 6) % 7)), -7);
  const prevSunday = shiftDateStr(prevMonday, 6);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  return { prevMonday, prevSunday, prevMonth: `${py}-${String(pm).padStart(2, '0')}`, prevYear: String(y - 1) };
}

/**
 * 接通普通网页会话合法接口（/assistant/weekly、/assistant/monthly、/assistant/yearly、/assistant/day-line）
 * 并优先复用日记页已有本地日期数据（rowsOfDay/hasVoiceDay）判定周日落盘，绝不加载全年日记。
 */
export async function fetchTimepostSummaries({ today, fetcher = apiNetwork, signal, enableAnnual = true } = {}) {
  const { prevMonday, prevSunday, prevMonth, prevYear } = targetSummaryPeriods(today);
  const reqOpts = { silent: true, signal, headers: verifiedOwnerHeaders() };
  const safeGet = async path => {
    try { return await fetcher(path, reqOpts); } catch { return null; }
  };
  let localSunday = false;
  try { localSunday = rowsOfDay(prevSunday).length > 0 || hasVoiceDay(prevSunday); } catch { /* 未载入日记本 */ }
  const [wRaw, mRaw, lRaw, yRaw] = await Promise.all([
    safeGet(`/assistant/weekly?week=${prevMonday}`),
    safeGet(`/assistant/monthly?month=${prevMonth}`),
    localSunday ? Promise.resolve(null) : safeGet(`/assistant/day-line?date=${prevSunday}`),
    enableAnnual ? safeGet(`/assistant/yearly?year=${prevYear}`) : Promise.resolve(null),
  ]);
  const valid = r => r && Number(r.version) > 0 && typeof r.markdown === 'string' && r.markdown.trim() ? r : null;
  const lineReady = Boolean(lRaw && (Number(lRaw.version) > 0 || (typeof lRaw.text === 'string' && lRaw.text.trim())));
  const sundayDiaryReady = localSunday || lineReady;
  return { weekly: valid(wRaw), monthly: valid(mRaw), yearly: valid(yRaw), sundayDiaryReady, prevMonday, prevSunday, prevMonth, prevYear };
}

export function attachDiaryTimepost(diaryRoot, resolveOptions = null) {
  if (!diaryRoot || typeof diaryRoot.addEventListener !== 'function') return null;
  let controller = null;
  let mountedSlot = null;
  let fetchedKey = '';
  let fetchedData = { weekly: null, monthly: null, yearly: null, sundayDiaryReady: false };
  let inflight = null;

  async function ensureFetched(detail, baseOpts) {
    if (baseOpts.autoFetch === false || (baseOpts.weekly !== undefined && baseOpts.monthly !== undefined && baseOpts.yearly !== undefined)) return;
    const key = `${detail.owner || ''}|${detail.today || ''}`;
    if (fetchedKey === key || inflight) return;
    fetchedKey = key;
    const job = inflight = fetchTimepostSummaries({
      today: detail.today,
      fetcher: baseOpts.fetcher || apiNetwork,
      enableAnnual: baseOpts.enableAnnual !== false,
    }).then(res => {
      if (fetchedKey !== key) return;
      fetchedData = res;
      if (controller) {
        const ready = baseOpts.sundayDiaryReady !== undefined ? baseOpts.sundayDiaryReady : res.sundayDiaryReady;
        controller.update({ weekly: res.weekly, monthly: res.monthly, yearly: res.yearly, sundayDiaryReady: ready });
      }
    }).finally(() => { if (inflight === job) inflight = null; });
    await job;
  }

  function sync(ev) {
    const detail = ev?.detail || {};
    const root = detail.root || diaryRoot;
    const slot = root.querySelector('[data-dj-slot="timepost"], [data-dj-timepost]');
    if (!slot) return;
    if (detail.mode && detail.mode !== 'list') { slot.hidden = true; return; }
    slot.hidden = false;
    const baseOpts = typeof resolveOptions === 'function' ? (resolveOptions(detail) || {}) : (resolveOptions || {});
    const merged = {
      owner: detail.owner,
      today: detail.today,
      enableAnnual: baseOpts.enableAnnual !== false,
      weekly: baseOpts.weekly !== undefined ? baseOpts.weekly : fetchedData.weekly,
      monthly: baseOpts.monthly !== undefined ? baseOpts.monthly : fetchedData.monthly,
      yearly: baseOpts.yearly !== undefined ? baseOpts.yearly : fetchedData.yearly,
      sundayDiaryReady: baseOpts.sundayDiaryReady !== undefined ? baseOpts.sundayDiaryReady : fetchedData.sundayDiaryReady,
      ...baseOpts,
    };
    if (controller && mountedSlot === slot) controller.update(merged);
    else {
      if (controller) controller.destroy();
      mountedSlot = slot;
      controller = mountDiaryTimepost(slot, merged);
    }
    void ensureFetched(detail, baseOpts);
  }

  diaryRoot.addEventListener('diary:mounted', sync);
  diaryRoot.addEventListener('diary:rendered', sync);
  return {
    sync,
    getController: () => controller,
    destroy() {
      diaryRoot.removeEventListener('diary:mounted', sync);
      diaryRoot.removeEventListener('diary:rendered', sync);
      if (controller) controller.destroy();
      controller = null;
      mountedSlot = null;
    },
  };
}

export function wireDiaryTimepost(doc = typeof document !== 'undefined' ? document : null, resolveOptions = null) {
  if (!doc || typeof doc.addEventListener !== 'function') return null;
  let boundRoot = null;
  let bridge = null;
  const ensureBound = root => {
    if (!root || root === boundRoot) return bridge;
    if (bridge) bridge.destroy();
    boundRoot = root;
    bridge = attachDiaryTimepost(root, resolveOptions);
    return bridge;
  };
  const existing = typeof doc.querySelector === 'function' ? doc.querySelector('#diary') : null;
  if (existing) ensureBound(existing);
  const onEvent = ev => {
    const root = ev?.detail?.root || (typeof doc.querySelector === 'function' ? doc.querySelector('#diary') : null);
    if (root) ensureBound(root)?.sync(ev);
  };
  doc.addEventListener('diary:mounted', onEvent, true);
  doc.addEventListener('diary:rendered', onEvent, true);
  const onAppReady = () => {
    const owner = appState.me?.id ? String(appState.me.id) : '';
    if (owner) void checkAppTimepostNotices({ owner });
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('haoduoyu:session-ready', onAppReady);
    window.addEventListener('online', onAppReady);
  }
  return {
    getBridge: () => bridge,
    destroy() {
      doc.removeEventListener('diary:mounted', onEvent, true);
      doc.removeEventListener('diary:rendered', onEvent, true);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('haoduoyu:session-ready', onAppReady);
        window.removeEventListener('online', onAppReady);
      }
      if (bridge) bridge.destroy();
      bridge = null;
      boundRoot = null;
    },
  };
}

let appCheckedKey = '';
let appCheckInFlight = null;

function periodHandled(st, id) {
  return Boolean(st?.notified?.[id] || st?.read?.[id]);
}

async function runAppTimepostCheck({ owner, nowMs, fetcher, stateFetcher, deviceId, checkKey }) {
  const store = initTimepostStore({ owner });
  const bj = beijingParts(nowMs);
  const { prevMonday, prevMonth, prevYear } = targetSummaryPeriods(bj.dateStr);
  const wId = `weekly:${prevMonday}`, mId = `monthly:${prevMonth}`, yId = `yearly:${prevYear}`;
  const sf = stateFetcher || fetcher;
  let tpState = store.state, prefs = store.prefs, prefsUpdatedAt = store.prefsUpdatedAt;
  try {
    const remote = await sf('/assistant/timepost-state', { silent: true, headers: verifiedOwnerHeaders() });
    if (remote) {
      tpState = mergeTimepostStates(tpState, remote.state);
      writeStorageJson(store.keyOf('state'), tpState);
      const at = Number(remote.prefsUpdatedAt) || 0;
      if (remote.prefs && at > prefsUpdatedAt) {
        prefs = normalizeNotificationPrefs(remote.prefs); prefsUpdatedAt = at;
        writeStorageJson(store.keyOf('prefs'), { prefs, updatedAt: at });
      }
    }
  } catch { return { checked: true, fetchedSummaries: false, dispatched: 0 }; }
  if (!prefs.enabled || (periodHandled(tpState, wId) && periodHandled(tpState, mId) && periodHandled(tpState, yId))) {
    appCheckedKey = checkKey;
    return { checked: true, fetchedSummaries: false, dispatched: 0 };
  }
  const summaries = await fetchTimepostSummaries({ today: bj.dateStr, fetcher });
  const delivery = evaluateTimepostDelivery({
    nowMs, weekly: summaries.weekly, monthly: summaries.monthly, yearly: summaries.yearly,
    sundayDiaryReady: summaries.sundayDiaryReady, enableAnnual: true, state: tpState, prefs,
  });
  if (!delivery.pendingNotices.length) {
    appCheckedKey = checkKey;
    return { checked: true, fetchedSummaries: true, dispatched: 0 };
  }
  const candidate = buildNotifiedCandidate(tpState, delivery.pendingNotices, { nowMs, deviceId });
  try {
    const res = await sf('/assistant/timepost-state', {
      method: 'POST', silent: true, headers: verifiedOwnerHeaders(),
      body: { state: candidate, prefs, prefsUpdatedAt },
    });
    if (!res) return { checked: true, fetchedSummaries: true, dispatched: 0 };
    tpState = mergeTimepostStates(tpState, res.state);
    writeStorageJson(store.keyOf('state'), tpState);
    appCheckedKey = checkKey;
    const claimed = res.newlyNotified || [];
    dispatchSystemNotices(delivery.pendingNotices, claimed, false);
    return { checked: true, fetchedSummaries: true, dispatched: claimed.length };
  } catch { return { checked: true, fetchedSummaries: true, dispatched: 0 }; }
}

/**
 * 应用级（未进入日记页）一次性来信提醒检查：
 * 仅在已授权、提醒开启且当前周/月存在本地未处理来信时，才向后端核对状态并按需拉取周/月摘要；
 * 无后台轮询，仅成功核对后才记录本会话周期，失败不锁死，绝不夹带年度。
 */
export async function checkAppTimepostNotices({
  owner = '', nowMs = Date.now(), fetcher = apiNetwork, stateFetcher = null, deviceId = 'web', force = false,
} = {}) {
  if (!owner || typeof window === 'undefined' || window.Notification?.permission !== 'granted') {
    return { checked: false, fetchedSummaries: false, dispatched: 0 };
  }
  const store = initTimepostStore({ owner });
  if (!store.prefs.enabled) return { checked: false, fetchedSummaries: false, dispatched: 0 };
  const bj = beijingParts(nowMs);
  const { prevMonday, prevMonth, prevYear } = targetSummaryPeriods(bj.dateStr);
  const wId = `weekly:${prevMonday}`, mId = `monthly:${prevMonth}`, yId = `yearly:${prevYear}`;
  if (periodHandled(store.state, wId) && periodHandled(store.state, mId)) {
    return { checked: false, fetchedSummaries: false, dispatched: 0 };
  }
  const checkKey = `${owner}|${prevMonday}|${prevMonth}`;
  if (!force && appCheckedKey === checkKey) return { checked: false, fetchedSummaries: false, dispatched: 0 };
  if (appCheckInFlight) return appCheckInFlight;
  const task = runAppTimepostCheck({ owner, nowMs, fetcher, stateFetcher, deviceId, checkKey });
  appCheckInFlight = task;
  try { return await task; } finally { if (appCheckInFlight === task) appCheckInFlight = null; }
}
