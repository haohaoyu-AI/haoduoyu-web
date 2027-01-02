// 日记 · 时间来信独立模块（周 / 月卡片、书页翻阅、收起重读、跨端去重与隐私通知开关）
// 视觉风格与响应式断点对齐 timepost-4m7.html；样式完全隔离在 .tp-book 命名空间，不污染正常日记页。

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

const STYLE_ID = 'dj-timepost-style';
const STORAGE_PREFIX = 'haoduoyu:timepost:';

const esc = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const svg = (w, h, content, aspect = 'xMidYMid slice', cls = 'tp-art') =>
  `<svg aria-hidden="true" class="${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="${aspect}" xmlns="http://www.w3.org/2000/svg">${content}</svg>`;
const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const hill = (y, a, c, phase) =>
  '<path fill="' + c + '" d="M-10 260 ' +
  seq(44, i => 'L' + (i * 10 - 10) + ' ' + (y + a * Math.sin(i / 7 + phase) + a * 0.36 * Math.cos(i / 2.3 + phase) + Math.sin(i * 4) * 2)) +
  ' V260Z"/>';
const branch = (x, y, angle, k) =>
  `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${k})"><path d="M0 0 Q-8 -60 10 -149" fill="none" stroke="#345c48" stroke-width="1.3"/>${
    seq(11, i => `<g transform="translate(${i * i * 0.13 - i * 0.7} ${-14 - i * 11}) rotate(${i % 2 ? -54 : 47}) scale(${1.1 - i * 0.045})"><path d="M0 0 Q-12 -23 0 -44 Q17 -26 0 0" fill="${['#3a654f', '#76926f', '#53785a', '#a2ac76'][i % 4]}"/><path d="M0 0L0 -35" stroke="#eaf0c0" opacity=".55" stroke-width=".8"/></g>`)
  }<path d="M10 -144q-7 -22 8 -37q9 20 -8 37" fill="#4a715e"/></g>`;

export function greenArt() {
  return svg(400, 240,
    `<rect width="400" height="240" fill="#e5ebde"/><circle cx="321" cy="100" r="62" fill="#f6efd7"/>` +
    hill(185, 16, '#c7d7c5', 0.6) + hill(203, 18, '#99b29b', 1.3) + hill(224, 19, '#75917d', 4.1) +
    branch(356, 270, -38, 1.23) + branch(308, 270, 13, 1.12) + branch(370, 252, 32, 0.8) +
    `<g stroke="#8b6749" fill="#c5673c"><path d="M252 230q14-37 42-61m-25 26l-10-28m10 27l33-5" fill="none"/><circle cx="294" cy="168" r="4"/><circle cx="258" cy="166" r="5"/><circle cx="301" cy="189" r="4"/></g>`,
    'xMaxYMid slice'
  );
}

export function nightArt() {
  return svg(400, 240,
    `<rect width="400" height="240" fill="#1c3548"/>` +
    seq(48, i => `<circle cx="${(i * 67) % 398}" cy="${(i * i * 19 + 6) % 146}" r="${(i % 4) * 0.24 + 0.28}" fill="#ffe4ac" opacity=".65"/>`) +
    `<circle cx="314" cy="94" r="44" fill="#ecce8f" opacity=".08"/><circle cx="314" cy="94" r="29" fill="#f7dfaa"/>` +
    hill(163, 19, '#39546a', 0.7) + hill(179, 15, '#2b4559', 2.7) +
    `<path d="M0 191H400V240H0Z" fill="#3f6070"/>` +
    seq(20, i => `<path stroke="#efcc8c" opacity=".6" stroke-width="1.45" d="M${286 + Math.sin(i * 9) * 13 + (i % 6) * 6} ${193 + i * 2.4}h${10 + (i * 13) % 31}"/>`) +
    seq(7, i => `<g transform="translate(${145 + i * 21} ${191 - (i % 2) * 6})"><rect width="21" height="${16 + (i % 2) * 6}" y="-16" fill="#142b39"/><path d="M-4 -15l14 -10 15 10z" fill="#101f2b"/><rect x="4" y="-11" width="5" height="7" fill="#ebc485"/></g>`) +
    `<path d="M0 179Q123 144 217 204L0 240M400 148L351 204L400 220Z" fill="#122a38"/>`,
    'xMaxYMid slice'
  );
}

const TIMEPOST_CSS = `
.tp-book{--tp-paper:#faf8ef;--tp-ink:#342c24;--tp-red:#8c3927;--tp-gold:#c49c63;--tp-serif:Georgia,"Songti SC","Noto Serif CJK SC","SimSun",serif;border-radius:16px;overflow:hidden;container-type:inline-size;color-scheme:light;color:var(--tp-ink);background:#f5f1e8;margin:0 0 14px}
.tp-book *{box-sizing:border-box}
.tp-book button{font:inherit;color:inherit;border:0;background:none;cursor:pointer;padding:0}
.tp-book button:focus-visible{outline:3px solid #c17c3d;outline-offset:2px}
.tp-flex{display:flex;align-items:center;gap:10px}
.tp-push{margin-left:auto}
.tp-home{padding:20px}
.tp-book h1,.tp-book h2,.tp-book h3,.tp-book p{margin:0}
.tp-book h1,.tp-book h2,.tp-book h3{font-family:var(--tp-serif)}
.tp-lead{margin-bottom:14px;justify-content:space-between;flex-wrap:wrap}
.tp-lead h1{font-size:22px;letter-spacing:.06em}
.tp-muted{color:#7d7467;font-size:12px}
.tp-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tp-pill{border:1px solid #d2c8b8!important;border-radius:20px;padding:4px 11px!important;font-size:12px;color:#5a5143;background:#fbf8f1}
.tp-pill:hover{background:#efe8da}
.tp-pill[aria-pressed="false"]{opacity:.65}
.tp-pair{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.tp-pair.tp-single{grid-template-columns:1fr}
.tp-tile{position:relative;overflow:hidden;isolation:isolate;text-align:left;display:flex;flex-direction:column;border-radius:14px;padding:19px;height:225px;background:#e5ecde;color:#294b3c;box-shadow:inset 0 0 0 1px #4436210b,0 3px 9px #6556380a;min-width:0;transition:transform .2s;width:100%}
.tp-tile:hover{transform:translateY(-2px)}
.tp-tile h2{font-size:clamp(20px,3.7cqw,26px);font-weight:600;letter-spacing:.03em;line-height:1.35;margin:13px 0 6px}
.tp-stamp{font-size:12px;letter-spacing:.13em;display:flex;gap:8px;align-items:center}
.tp-stamp:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.tp-read .tp-stamp:before{background:transparent;box-shadow:0 0 0 1px currentColor}
.tp-date{font:13px Georgia,serif;letter-spacing:.04em}
.tp-tile .tp-action{align-self:flex-start;margin-top:auto;background:#ffffffe8;padding:6px 14px;border-radius:30px;font-size:13px;color:#344a39;box-shadow:0 1px 4px #42391412;z-index:2}
.tp-art{position:absolute;z-index:-2;bottom:0;right:0;width:100%;height:100%;pointer-events:none}
.tp-tile.tp-month{background:#172f43;color:#ffefd4}
.tp-tile.tp-month .tp-action{background:#132636d9;color:#fff4db;border:1px solid #fff3d557}
.tp-time{font-size:11px;opacity:.84;margin-left:auto;letter-spacing:0}
.tp-cardtop{display:flex;align-items:center;width:100%}
.tp-grain:after{content:"";position:absolute;inset:0;background-image:repeating-linear-gradient(115deg,#73472129 0 1px,transparent 1px 4px);opacity:.11;pointer-events:none;mix-blend-mode:multiply;z-index:1}
.tp-smallline{margin-top:14px;text-align:center;font-size:12px;color:#796d5d}
.tp-smallline button{color:#94452d;border-bottom:1px solid #b69077}
.tp-notice{border:1px solid #d9d2c5;border-radius:15px;padding:14px 16px;margin:0 0 14px;background:#fffdf7;font-size:13px;width:100%;text-align:left;display:block}
.tp-notice p{margin-top:6px;color:#3e3930}
.tp-notice b{color:#763c2d}
.tp-stage{position:relative;isolation:isolate;min-height:440px;padding:18px;background:#e8e1d4;color:#5a5143;overflow:hidden}
.tp-stage[hidden],.tp-home[hidden],.tp-notice-box[hidden]{display:none}
.tp-close{font-size:13px;padding:6px 10px!important;border:1px solid #bfa57868!important;border-radius:18px}
.tp-page{position:relative;isolation:isolate;overflow:hidden;background:#fffaf0;max-width:560px;padding:clamp(20px,5cqw,42px);margin:16px auto;border-radius:5px 14px 14px 5px;box-shadow:0 3px 0 -1px #f3ecdc,0 6px 0 -2px #c9bdab,0 8px 19px #4b381415;min-height:340px;animation:tp-turn .35s ease-out}
.tp-page:before{content:"";position:absolute;left:6px;top:0;bottom:0;width:1px;background:#b3a27d44}
.tp-page .tp-kicker{font-size:12px;letter-spacing:.14em;color:#8b6540}
.tp-page h2{color:#382f22;font-size:clamp(22px,4.8cqw,29px);line-height:1.5;margin:12px 0 10px}
.tp-page p{font:16px/2 var(--tp-serif);color:#3e3930;margin:12px 0;position:relative}
.tp-page .tp-sign{text-align:right;color:#955437}
.tp-page .tp-strip{position:relative;isolation:isolate;height:114px;margin:18px 0 0;border-radius:6px;overflow:hidden}
.tp-page .tp-quote{padding:12px 16px;border-left:2px solid #b5864f;background:#eee1cc64;line-height:1.9}
.tp-pnav{max-width:560px;margin:auto;justify-content:space-between}
.tp-pnav button{padding:8px 12px!important;border-radius:20px}
.tp-pnav button:last-child{background:#74422f;color:#fff8eb}
.tp-pnav button:disabled{opacity:.35;cursor:default}
.tp-pnav span{font:15px Georgia,serif;letter-spacing:.1em}
@keyframes tp-turn{from{opacity:.15;transform:translateX(14px)}to{opacity:1;transform:none}}
@container(max-width:620px){
  .tp-home{padding:16px}
  .tp-lead h1{font-size:20px}
  .tp-pair{grid-template-columns:1fr;gap:11px}
  .tp-tile{height:181px;padding:16px}
  .tp-tile h2{margin-top:9px}
  .tp-page p{font-size:15px}
  .tp-page{padding:22px 18px}
  .tp-smallline{font-size:11px}
}
@container(max-width:360px){
  .tp-tile h2{font-size:19px}
  .tp-stamp{letter-spacing:.04em}
  .tp-time{font-size:10px}
  .tp-lead .tp-muted{display:none}
}
@media(prefers-reduced-motion:reduce){.tp-book *{animation:none!important;transition:none!important}}
`;

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = TIMEPOST_CSS;
  document.head.appendChild(style);
}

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

/**
 * 独立挂载「时间来信」卡片与翻页阅读器。
 * 供日记页（B 组）或独立预览页调用。
 */
export function mountDiaryTimepost(container, initialOptions = {}) {
  if (!container) return null;
  ensureStyles();

  let opts = { ...initialOptions };
  const ownerKey = () => String(opts.owner || 'default');
  const stateKey = () => `${STORAGE_PREFIX}state:${ownerKey()}`;
  const prefsKey = () => `${STORAGE_PREFIX}prefs:${ownerKey()}`;

  let tpState = mergeTimepostStates(
    createTimepostState(readStorageJson(stateKey(), null)),
    createTimepostState(opts.remoteState || null)
  );
  let prefs = normalizeNotificationPrefs(readStorageJson(prefsKey(), opts.prefs || defaultNotificationPrefs()));
  let activeView = null; // { item, pageIndex }
  let showNoticePanel = false;
  let lastDelivery = null;

  const root = document.createElement('section');
  root.className = 'tp-book';
  root.setAttribute('aria-label', '时间来信');
  container.innerHTML = '';
  container.appendChild(root);

  function persistState() {
    writeStorageJson(stateKey(), tpState);
    if (typeof opts.onStateChange === 'function') opts.onStateChange(tpState);
  }

  function persistPrefs() {
    writeStorageJson(prefsKey(), prefs);
    if (typeof opts.onPrefsChange === 'function') opts.onPrefsChange(prefs);
  }

  function compute() {
    lastDelivery = evaluateTimepostDelivery({
      nowMs: opts.nowMs ?? Date.now(),
      weekly: opts.weekly || null,
      monthly: opts.monthly || null,
      yearly: null, // 周月提交默认不启用年度
      sundayDiaryReady: Boolean(opts.sundayDiaryReady),
      enableAnnual: false,
      state: tpState,
      prefs,
    });
    return lastDelivery;
  }

  function openItem(letterId, pageIndex = 0) {
    const item = lastDelivery?.visibleItems.find(it => it.letterId === letterId);
    if (!item) return;
    tpState = markLetterRead(tpState, item.letterId, item.version, { at: opts.nowMs ?? Date.now(), deviceId: opts.deviceId || 'web' });
    tpState = markLetterNotified(tpState, item.letterId, item.version, { at: opts.nowMs ?? Date.now(), deviceId: opts.deviceId || 'web' });
    persistState();
    showNoticePanel = false;
    activeView = { item, pageIndex };
    render();
  }

  function closeReader() {
    activeView = null;
    render();
  }

  async function toggleNotifyPrefs() {
    const nextEnabled = !prefs.enabled;
    prefs = { ...prefs, enabled: nextEnabled };
    persistPrefs();
    if (!prefs.enabled) {
      showNoticePanel = false;
    } else if (typeof window !== 'undefined' && typeof window.Notification?.requestPermission === 'function' && window.Notification.permission === 'default' && !opts.skipPermissionPrompt) {
      try { await window.Notification.requestPermission(); } catch { /* 静默降级为页内安静提醒 */ }
    }
    render();
  }

  function renderTile(item) {
    const isMonth = item.kind === 'monthly';
    const art = isMonth ? nightArt() : greenArt();
    const stampLabel = isMonth ? '月小结' : '周小结';
    const actionText = item.read ? '再次阅读' : item.actionLabel;
    return `<button type="button" class="tp-grain tp-tile ${isMonth ? 'tp-month' : 'tp-week'} ${item.read ? 'tp-read' : ''}" data-tp-open="${esc(item.letterId)}">
      ${art}
      <span class="tp-cardtop"><span class="tp-stamp">${stampLabel}</span><span class="tp-time">${esc(item.deliveryLabel)}</span></span>
      <h2>${esc(item.title)}</h2>
      <span class="tp-date">${esc(item.dateLabel)}</span>
      <span class="tp-action">${esc(actionText)}　→</span>
    </button>`;
  }

  function renderNoticeBox(delivery) {
    if (!prefs.enabled || !showNoticePanel) return '';
    const notice = delivery.pendingNotices[0] || (delivery.visibleItems[0] ? {
      letterId: delivery.visibleItems[0].letterId,
      ...buildPrivacyNotice(delivery.visibleItems[0].kind),
    } : null);
    if (!notice) return '';
    return `<button type="button" class="tp-notice" data-tp-open="${esc(notice.letterId)}">
      <div class="tp-flex"><b>${esc(notice.title)}</b><span class="tp-muted tp-push">${esc(notice.timeLabel)}</span></div>
      <p>${esc(notice.body)}</p>
    </button>`;
  }

  function renderReader(item, pageIndex) {
    const pages = parseTimepostPages(item.markdown, item.title, item.dateLabel);
    const total = Math.max(1, pages.length);
    const idx = Math.max(0, Math.min(pageIndex, total - 1));
    const page = pages[idx] || { heading: item.title, kicker: item.dateLabel, paragraphs: [], quote: '', sign: '' };
    const stripArt = (item.kind === 'monthly' ? idx % 2 === 0 : idx % 2 === 1) ? nightArt() : greenArt();
    const kindLabel = item.kind === 'monthly' ? '月小结' : '周小结';
    return `<div class="tp-stage" data-tp-stage>
      <div class="tp-flex">
        <span class="tp-muted">${kindLabel}　·　${esc(item.dateLabel)}</span>
        <button type="button" class="tp-close tp-push" data-tp-close>收起 ×</button>
      </div>
      <article class="tp-page tp-grain">
        <div class="tp-kicker">${esc(page.kicker)}</div>
        <h2>${esc(page.heading)}</h2>
        <div class="tp-strip">${stripArt}</div>
        ${page.paragraphs.map(p => `<p>${esc(p)}</p>`).join('')}
        ${page.quote ? `<p class="tp-quote">${esc(page.quote)}</p>` : ''}
        ${page.sign ? `<p class="tp-sign">${esc(page.sign)}</p>` : ''}
      </article>
      <div class="tp-flex tp-pnav">
        <button type="button" data-tp-page="${idx - 1}" ${idx === 0 ? 'disabled' : ''}>← 上一页</button>
        <span>${idx + 1} / ${total}</span>
        ${idx + 1 < total
          ? `<button type="button" data-tp-page="${idx + 1}">下一页 →</button>`
          : `<button type="button" data-tp-close>读完收起</button>`}
      </div>
    </div>`;
  }

  function render() {
    const delivery = compute();
    if (!delivery.visibleItems.length) {
      root.hidden = true;
      root.innerHTML = '';
      return;
    }
    root.hidden = false;

    if (activeView) {
      root.innerHTML = renderReader(activeView.item, activeView.pageIndex);
      return;
    }

    const caps = detectNotificationCapabilities(typeof window !== 'undefined' ? window : null);
    const hasPending = delivery.pendingNotices.length > 0;
    const noticeHtml = renderNoticeBox(delivery);
    const singleCls = delivery.visibleItems.length === 1 ? ' tp-single' : '';
    const permText = !prefs.enabled
      ? '提醒已关'
      : (caps.canUseSystemNotification ? '提醒已开' : '安静提醒');

    root.innerHTML = `<div class="tp-home">
      <div class="tp-flex tp-lead">
        <div><h1>时间来信</h1><span class="tp-muted">日记里的周、月小结</span></div>
        <div class="tp-controls">
          ${prefs.enabled && (hasPending || delivery.visibleItems.length > 0)
            ? `<button type="button" class="tp-pill" data-tp-toggle-notice>${showNoticePanel ? '隐藏通知' : '看通知'}</button>`
            : ''}
          <button type="button" class="tp-pill" data-tp-toggle-pref aria-pressed="${prefs.enabled ? 'true' : 'false'}">${permText}</button>
        </div>
      </div>
      <div class="tp-notice-box" ${noticeHtml ? '' : 'hidden'}>${noticeHtml}</div>
      <div class="tp-pair${singleCls}">${delivery.visibleItems.map(renderTile).join('')}</div>
      <div class="tp-smallline">拆过的信随时可重读</div>
    </div>`;
  }

  function onClick(ev) {
    const btn = ev.target.closest('button');
    if (!btn || !root.contains(btn)) return;
    if (btn.hasAttribute('data-tp-open')) {
      openItem(btn.getAttribute('data-tp-open'), 0);
    } else if (btn.hasAttribute('data-tp-close')) {
      closeReader();
    } else if (btn.hasAttribute('data-tp-page') && activeView) {
      const nextIdx = Number(btn.getAttribute('data-tp-page'));
      activeView = { ...activeView, pageIndex: nextIdx };
      render();
    } else if (btn.hasAttribute('data-tp-toggle-notice')) {
      showNoticePanel = !showNoticePanel;
      render();
    } else if (btn.hasAttribute('data-tp-toggle-pref')) {
      toggleNotifyPrefs();
    }
  }

  function onKeydown(ev) {
    if (ev.key === 'Escape' && activeView) closeReader();
  }

  root.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeydown);
  render();

  return {
    update(nextOptions = {}) {
      opts = { ...opts, ...nextOptions };
      if (nextOptions.remoteState) {
        tpState = mergeTimepostStates(tpState, nextOptions.remoteState);
        persistState();
      }
      render();
    },
    destroy() {
      root.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKeydown);
      root.remove();
    },
    getState() {
      return { state: tpState, prefs, delivery: lastDelivery };
    },
  };
}

/**
 * 计算相对于北京时间 today 的上一周周一（YYYY-MM-DD）与上一月（YYYY-MM）。
 */
export function targetSummaryPeriods(todayStr) {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(todayStr || '')) ? todayStr : beijingParts().dateStr;
  const [y, m, d] = today.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun, 1=Mon
  const daysSinceMonday = (wd + 6) % 7;
  const thisMonday = shiftDateStr(today, -daysSinceMonday);
  const prevMonday = shiftDateStr(thisMonday, -7);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const prevMonth = `${py}-${String(pm).padStart(2, '0')}`;
  return { prevMonday, prevMonth };
}

/**
 * 接通实际周/月小结读取接口（/assistant/weekly、/assistant/monthly），
 * 仅读取最新一版，失败或未生成时静默返回 null，绝不空推。
 */
export async function fetchTimepostSummaries({ today, owner, fetcher = apiNetwork, signal } = {}) {
  const { prevMonday, prevMonth } = targetSummaryPeriods(today);
  const reqOpts = { silent: true, signal, headers: owner ? { 'X-Diary-Owner': owner } : undefined };
  const safeGet = async (path) => {
    try {
      const data = await fetcher(path, reqOpts);
      return data && Number(data.version) > 0 && typeof data.markdown === 'string' && data.markdown.trim() ? data : null;
    } catch {
      return null;
    }
  };
  const [weekly, monthly] = await Promise.all([
    safeGet(`/assistant/weekly?week=${prevMonday}`),
    safeGet(`/assistant/monthly?month=${prevMonth}`),
  ]);
  return { weekly, monthly, prevMonday, prevMonth };
}

/**
 * 按 B 组约定监听 `#diary` 的 `diary:mounted` / `diary:rendered` 事件，
 * 挂载到单一容器 `[data-dj-slot="timepost"]`（兼容 `[data-dj-timepost]`），
 * 自动接通 `/assistant/weekly` 与 `/assistant/monthly` 读取，切月与返回无漏卡、无重复。
 */
export function attachDiaryTimepost(diaryRoot, resolveOptions = null) {
  if (!diaryRoot) return null;
  let controller = null;
  let mountedSlot = null;
  let fetchedKey = '';
  let fetchedData = { weekly: null, monthly: null };
  let inflight = null;

  async function ensureFetched(detail, baseOpts) {
    if (baseOpts.autoFetch === false || baseOpts.weekly !== undefined || baseOpts.monthly !== undefined) return;
    const key = `${detail.owner || ''}|${detail.today || ''}`;
    if (fetchedKey === key || inflight) return;
    fetchedKey = key;
    const job = inflight = fetchTimepostSummaries({
      today: detail.today,
      owner: detail.owner,
      fetcher: baseOpts.fetcher || apiNetwork,
    }).then((res) => {
      if (fetchedKey !== key) return;
      fetchedData = res;
      if (controller) controller.update({ weekly: res.weekly, monthly: res.monthly });
    }).finally(() => {
      if (inflight === job) inflight = null;
    });
    await job;
  }

  function sync(ev) {
    const detail = ev?.detail || {};
    const root = detail.root || diaryRoot;
    const slot = root.querySelector('[data-dj-slot="timepost"], [data-dj-timepost]');
    if (!slot) return;
    if (detail.mode && detail.mode !== 'list') {
      slot.hidden = true;
      return;
    }
    slot.hidden = false;
    const baseOpts = typeof resolveOptions === 'function' ? (resolveOptions(detail) || {}) : (resolveOptions || {});
    const merged = {
      owner: detail.owner,
      today: detail.today,
      weekly: baseOpts.weekly !== undefined ? baseOpts.weekly : fetchedData.weekly,
      monthly: baseOpts.monthly !== undefined ? baseOpts.monthly : fetchedData.monthly,
      ...baseOpts,
    };
    if (controller && mountedSlot === slot) {
      controller.update(merged);
    } else {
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

/**
 * 供 G 合流使用的唯一入口：在应用启动时调用一次 `wireDiaryTimepost()` 即可。
 */
export function wireDiaryTimepost(doc = typeof document !== 'undefined' ? document : null, resolveOptions = null) {
  if (!doc) return null;
  let boundRoot = null;
  let bridge = null;

  const ensureBound = (root) => {
    if (!root || root === boundRoot) return bridge;
    if (bridge) bridge.destroy();
    boundRoot = root;
    bridge = attachDiaryTimepost(root, resolveOptions);
    return bridge;
  };

  const existing = doc.querySelector('#diary');
  if (existing) ensureBound(existing);

  const onEvent = (ev) => {
    const root = ev?.detail?.root || doc.querySelector('#diary');
    if (root) ensureBound(root)?.sync(ev);
  };
  doc.addEventListener('diary:mounted', onEvent, true);
  doc.addEventListener('diary:rendered', onEvent, true);

  return {
    getBridge: () => bridge,
    destroy() {
      doc.removeEventListener('diary:mounted', onEvent, true);
      doc.removeEventListener('diary:rendered', onEvent, true);
      if (bridge) bridge.destroy();
      bridge = null;
      boundRoot = null;
    },
  };
}
