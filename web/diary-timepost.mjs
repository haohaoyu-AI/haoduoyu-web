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

const STYLE_ID = 'dj-timepost-style';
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

const TIMEPOST_CSS = [
  '.tp-book{--tp-paper:#faf8ef;--tp-ink:#342c24;--tp-red:#8c3927;--tp-gold:#c49c63;',
  '--tp-serif:Georgia,"Songti SC","Noto Serif CJK SC","SimSun",serif;border-radius:16px;',
  'overflow:hidden;container-type:inline-size;color-scheme:light;color:var(--tp-ink);',
  'background:#f5f1e8;margin:0 0 14px}',
  '.tp-book *{box-sizing:border-box}',
  '.tp-book button{font:inherit;color:inherit;border:0;background:none;cursor:pointer;padding:0}',
  '.tp-book button:focus-visible{outline:3px solid #c17c3d;outline-offset:2px}',
  '.tp-flex{display:flex;align-items:center;gap:10px}.tp-push{margin-left:auto}.tp-home{padding:20px}',
  '.tp-book h1,.tp-book h2,.tp-book h3,.tp-book p{margin:0}',
  '.tp-book h1,.tp-book h2,.tp-book h3{font-family:var(--tp-serif)}',
  '.tp-lead{margin-bottom:14px;justify-content:space-between;flex-wrap:wrap}',
  '.tp-lead h1{font-size:22px;letter-spacing:.06em}.tp-muted{color:#7d7467;font-size:12px}',
  '.tp-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
  '.tp-pill{border:1px solid #d2c8b8!important;border-radius:20px;padding:4px 11px!important;',
  'font-size:12px;color:#5a5143;background:#fbf8f1}.tp-pill:hover{background:#efe8da}',
  '.tp-pill[aria-pressed="false"]{opacity:.65}',
  '.tp-pair{display:grid;grid-template-columns:1fr 1fr;gap:14px}',
  '.tp-pair.tp-single{grid-template-columns:1fr}',
  '.tp-tile{position:relative;overflow:hidden;isolation:isolate;text-align:left;display:flex;',
  'flex-direction:column;border-radius:14px;padding:19px;height:225px;background:#e5ecde;',
  'color:#294b3c;box-shadow:inset 0 0 0 1px #4436210b,0 3px 9px #6556380a;min-width:0;',
  'transition:transform .2s;width:100%}.tp-tile:hover{transform:translateY(-2px)}',
  '.tp-tile h2{font-size:clamp(20px,3.7cqw,26px);font-weight:600;letter-spacing:.03em;',
  'line-height:1.35;margin:13px 0 6px}',
  '.tp-stamp{font-size:12px;letter-spacing:.13em;display:flex;gap:8px;align-items:center}',
  '.tp-stamp:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}',
  '.tp-read .tp-stamp:before{background:transparent;box-shadow:0 0 0 1px currentColor}',
  '.tp-date{font:13px Georgia,serif;letter-spacing:.04em}',
  '.tp-tile .tp-action{align-self:flex-start;margin-top:auto;background:#ffffffe8;',
  'padding:6px 14px;border-radius:30px;font-size:13px;color:#344a39;',
  'box-shadow:0 1px 4px #42391412;z-index:2}',
  '.tp-art{position:absolute;z-index:-2;bottom:0;right:0;width:100%;height:100%;pointer-events:none}',
  '.tp-tile.tp-month{background:#172f43;color:#ffefd4}',
  '.tp-tile.tp-month .tp-action{background:#132636d9;color:#fff4db;border:1px solid #fff3d557}',
  '.tp-tile.tp-year{margin-top:14px;width:100%;background:#632821;color:#ffe6b4;min-height:225px;',
  'height:auto;padding:25px;justify-content:center}',
  '.tp-tile.tp-year h2{font-size:clamp(23px,4cqw,30px);margin:11px 0}',
  '.tp-tile.tp-year .tp-action{color:#743022;background:#f5dfb2;margin-top:23px}',
  '.tp-tile.tp-year .tp-envelope{position:absolute;right:6%;width:36%;transform:rotate(-7deg);',
  'top:50%;translate:0 -50%;max-width:285px}.tp-tile.tp-year .tp-time{margin-left:10px}',
  '.tp-fine{font-size:12px;letter-spacing:.04em;opacity:.88}',
  '.tp-stage.tp-greet{background:#302c2a;color:#f6e7cf;min-height:490px}',
  '.tp-scene{max-width:620px;margin:0 auto;text-align:center;position:relative;padding:34px 0 20px}',
  '.tp-scene h2{font-size:clamp(23px,5.1cqw,33px);font-weight:500;letter-spacing:.09em;margin:8px 0}',
  '.tp-scene .tp-yearnum{font:italic 19px Georgia,serif;letter-spacing:.21em;color:#e6bd7c}',
  '.tp-scene p{font-family:var(--tp-serif);line-height:2;font-size:15px}',
  '.tp-letter{display:block;position:relative;isolation:isolate;width:76%;max-width:350px;',
  'margin:20px auto 19px;transition:transform .35s}.tp-letter:hover{transform:translateY(-5px)}',
  '.tp-envelope{width:100%;display:block;filter:drop-shadow(0 10px 10px #180b083b)}',
  '.tp-goldbtn{background:linear-gradient(115deg,#f4dfb9,#e6bf83)!important;border-radius:30px;',
  'padding:10px 28px!important;color:#5d2b1c!important;letter-spacing:.12em;font-weight:600}',
  '.tp-opening .tp-letter{animation:tp-unseal .66s ease-in forwards}',
  '.tp-opening .tp-wax{transform-origin:160px 105px;animation:tp-wax .48s forwards}',
  '@keyframes tp-wax{to{transform:translateY(-38px) rotate(-18deg);opacity:0}}',
  '@keyframes tp-unseal{50%{transform:scale(1.04)}100%{transform:translateY(74px);opacity:0}}',
  '.tp-time{font-size:11px;opacity:.84;margin-left:auto;letter-spacing:0}',
  '.tp-cardtop{display:flex;align-items:center;width:100%}',
  '.tp-grain:after{content:"";position:absolute;inset:0;',
  'background-image:repeating-linear-gradient(115deg,#73472129 0 1px,transparent 1px 4px);',
  'opacity:.11;pointer-events:none;mix-blend-mode:multiply;z-index:1}',
  '.tp-smallline{margin-top:14px;text-align:center;font-size:12px;color:#796d5d}',
  '.tp-smallline button{color:#94452d;border-bottom:1px solid #b69077}',
  '.tp-notice{border:1px solid #d9d2c5;border-radius:15px;padding:14px 16px;margin:0 0 14px;',
  'background:#fffdf7;font-size:13px;width:100%;text-align:left;display:block}',
  '.tp-notice p{margin-top:6px;color:#3e3930}.tp-notice b{color:#763c2d}',
  '.tp-stage{position:relative;isolation:isolate;min-height:440px;padding:18px;',
  'background:#e8e1d4;color:#5a5143;overflow:hidden}',
  '.tp-stage[hidden],.tp-home[hidden],.tp-notice-box[hidden]{display:none}',
  '.tp-close{font-size:13px;padding:6px 10px!important;border:1px solid #bfa57868!important;',
  'border-radius:18px}',
  '.tp-page{position:relative;isolation:isolate;overflow:hidden;background:#fffaf0;max-width:560px;',
  'padding:clamp(20px,5cqw,42px);margin:16px auto;border-radius:5px 14px 14px 5px;',
  'box-shadow:0 3px 0 -1px #f3ecdc,0 6px 0 -2px #c9bdab,0 8px 19px #4b381415;',
  'min-height:340px;animation:tp-turn .35s ease-out}',
  '.tp-page:before{content:"";position:absolute;left:6px;top:0;bottom:0;width:1px;background:#b3a27d44}',
  '.tp-page .tp-kicker{font-size:12px;letter-spacing:.14em;color:#8b6540}',
  '.tp-page h2{color:#382f22;font-size:clamp(22px,4.8cqw,29px);line-height:1.5;margin:12px 0 10px}',
  '.tp-page p{font:16px/2 var(--tp-serif);color:#3e3930;margin:12px 0;position:relative}',
  '.tp-page .tp-sign{text-align:right;color:#955437}',
  '.tp-page .tp-strip{position:relative;isolation:isolate;height:114px;margin:18px 0 0;',
  'border-radius:6px;overflow:hidden}',
  '.tp-page .tp-quote{padding:12px 16px;border-left:2px solid #b5864f;background:#eee1cc64;line-height:1.9}',
  '.tp-pnav{max-width:560px;margin:auto;justify-content:space-between}',
  '.tp-pnav button{padding:8px 12px!important;border-radius:20px}',
  '.tp-pnav button:last-child{background:#74422f;color:#fff8eb}',
  '.tp-pnav button:disabled{opacity:.35;cursor:default}',
  '.tp-pnav span{font:15px Georgia,serif;letter-spacing:.1em}',
  '@keyframes tp-turn{from{opacity:.15;transform:translateX(14px)}to{opacity:1;transform:none}}',
  '@container(max-width:620px){.tp-home{padding:16px}.tp-lead h1{font-size:20px}',
  '.tp-pair{grid-template-columns:1fr;gap:11px}.tp-tile{height:181px;padding:16px}',
  '.tp-tile h2{margin-top:9px}.tp-page p{font-size:15px}.tp-page{padding:22px 18px}',
  '.tp-smallline{font-size:11px}}',
  '@container(max-width:360px){.tp-tile h2{font-size:19px}.tp-stamp{letter-spacing:.04em}',
  '.tp-time{font-size:10px}.tp-lead .tp-muted{display:none}}',
  '@media(prefers-reduced-motion:reduce){.tp-book *{animation:none!important;transition:none!important}}',
].join('');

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

function createRemoteSync(getOpts, getLocal, applyRemote) {
  let syncing = false;
  const fetcher = () => getOpts().stateFetcher || getOpts().fetcher || apiNetwork;
  async function push() {
    if (getOpts().remoteSync === false || syncing) return;
    syncing = true;
    try {
      const { state, prefs, prefsUpdatedAt } = getLocal();
      const data = await fetcher()('/assistant/timepost-state', {
        method: 'POST', silent: true, headers: verifiedOwnerHeaders(),
        body: { state, prefs, prefsUpdatedAt },
      });
      if (data) applyRemote(data, false);
    } catch { /* 离线保留本地状态 */ } finally { syncing = false; }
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
      prefs = normalizeNotificationPrefs(data.prefs); prefsUpdatedAt = at;
      writeStorageJson(keyOf('prefs'), { prefs, updatedAt: at });
    }
    if (draw) render(); return ahead || prefsUpdatedAt > at;
  });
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
    togglePref: async () => {
      prefs = { ...prefs, enabled: !prefs.enabled }; savePrefs();
      if (!prefs.enabled) showNoticePanel = false; else await requestNotifyPermission(opts.skipPermissionPrompt); render();
    },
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
  if (!diaryRoot) return null;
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
  if (!doc) return null;
  let boundRoot = null;
  let bridge = null;
  const ensureBound = root => {
    if (!root || root === boundRoot) return bridge;
    if (bridge) bridge.destroy();
    boundRoot = root;
    bridge = attachDiaryTimepost(root, resolveOptions);
    return bridge;
  };
  const existing = doc.querySelector('#diary');
  if (existing) ensureBound(existing);
  const onEvent = ev => {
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
