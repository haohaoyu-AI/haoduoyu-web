import {nav, diaryNav} from '../core/constants.mjs';
import {e, icon} from '../core/dom.mjs';
import {runtime, state} from '../core/state.mjs';
import {sameIdentity} from '../core/saved-session.mjs';
import {storage} from '../core/storage.mjs';
import {dailyNotesRouteCategory} from '../core/daily-notes-state.mjs';
import {isMobileLayout, activeNavigation} from '../core/router.mjs';
import {phoneRecorder, recordingLibraryHooks, recordingOpen} from '../recording-hooks.mjs';

const mediaPages = new Set(['review']);
// 冷启动时，范围和录音开关可能在按下和松手之间返回。此时替换底栏会把“碎碎念”换成“录音”。
let navPress;
export function paintNavigation(nav, render = mobileItems) {
  if (!nav) return;
  if (navPress?.nav === nav && navPress.epoch === runtime.sessionEpoch && sameIdentity(navPress.me, state.me)) {
    // 只保留位置。撤权立即让旧入口不可用，正在录音的计时仍可打开。
    const revoke = selector => {
      for (const item of nav.querySelectorAll(selector)) {
        item.inert = true;
        item.style.visibility = 'hidden';
        if (item.tagName === 'BUTTON') item.disabled = true;
      }
    };
    if (!state.diaryPage) revoke('[data-nav=diary]');
    if (!recordingOpen()) {
      revoke('.library-link');
      if (!recordingLibraryHooks().navClock()) revoke('[data-rl-action=nav-record]');
    }
    navPress.render = render;
    return;
  }
  nav.innerHTML = render();
}
export function registerNavigationPress() {
  function finish(press) {
    if (!press || press !== navPress) return;
    navPress = null;
    if (press.render && press.nav.isConnected && press.epoch === runtime.sessionEpoch && sameIdentity(press.me, state.me))
      press.nav.innerHTML = press.render();
  }
  const clear = () => finish(navPress);
  const capture = {capture:true, passive:true};
  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    const nav = event.target.closest?.('.mobile-nav,.nav-list');
    if (nav !== navPress?.nav || event.button !== 0) clear();
    if (nav && event.button === 0)
      navPress = {nav, id:event.pointerId, epoch:runtime.sessionEpoch, me:state.me, render:navPress?.render};
  }, capture);
  document.addEventListener('pointercancel', event => { if (event.pointerId === navPress?.id) clear(); }, capture);
  document.addEventListener('pointerup', event => {
    const press = navPress;
    if (!press || press.id !== event.pointerId) return;
    // 触屏的兼容 click 可能晚于下一帧。拖出导航直接收尾，正常抬手等实际点击完成。
    if (!press.nav.contains(document.elementFromPoint(event.clientX, event.clientY))) clear();
    else press.released = true;
  }, capture);
  document.addEventListener('click', event => { if (navPress?.released && event.isTrusted) clear(); });
  document.addEventListener('contextmenu', clear, capture);
  document.addEventListener('keydown', clear, capture);
  window.addEventListener('blur', clear);
  window.addEventListener('pagehide', clear);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
}
function navigationLink(item, mobile = false) {
  if (state.diaryPage && item.id === 'ideas') item = diaryNav;
  const compact = mobile && (recordingOpen() || recordingLibraryHooks().taking()) && ({review:'复盘', todos:'待办', 'ai-reports':'日报'})[item.id];
  const selected = item.id === activeNavigation() && (!item.category || item.category === dailyNotesRouteCategory());
  const query = item.id === 'settings' ? '&amp;tab=workspace' : item.id === 'review' ?
    '&amp;account=' + encodeURIComponent(item.account || state.account || 'V字') :
    item.category ? '&amp;notes_category=' + item.category : '';
  return `<a href="?page=${e(item.id)}${query}" data-nav="${e(item.id)}" ${item.category ? `data-notes-category="${item.category}"` : ''}
title="${e(item.label)}"
class="${mobile ? 'mobile-nav-item' : 'nav-item'}${selected ? ' active' : ''}" aria-label="${e(item.label)}"
${selected ? 'aria-current="page"' : ''}>${icon(item.icon, 18)}<span class="nav-label">${e(compact || item.label)}</span></a>`;
}
export function mediaNavigation(mobile = false) {
  const item = nav.find(entry => entry.id === 'review');
  return navigationLink({...item, account: state.account || 'V字'}, mobile);
}
export function renderMediaTabs() { return ''; }
export function notesNavigation(mobile = false) {
  return navigationLink({id:'notes',icon:'edit',label:'碎碎念'}, mobile);
}
function libraryLink(mobile) {
  if (!recordingOpen()) return '';
  return `<button type="button" class="${mobile ? 'mobile-nav-item' : 'nav-item'} library-link"
    data-rl-action="open-library"${state.recordingLibrary ? '' : ' disabled'}>
    <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-linecap="round" stroke-width="2" aria-hidden="true">
      <path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/></svg>
    <span class="nav-label">录音库</span><i class="rl-new-dot" aria-hidden="true"></i></button>`;
}
export function sidebarNavigation() {
  const clock = recordingLibraryHooks().navClock();
  const recorder = (clock || recordingOpen() && phoneRecorder()) && !window.HaoduoyuApp?.nativeLecture ?
    `<button type="button" class="nav-item sidebar-record${clock ? ' is-recording' : ''}" data-rl-action="nav-record">
      ${icon('mic',18)}<span class="nav-label">${clock ? e(clock.time) : '开始录音'}</span></button>` : '';
  return mediaNavigation() + nav.filter(item => !mediaPages.has(item.id) && item.id !== 'settings')
    .map(item => item.id === 'notes' ? notesNavigation() : navigationLink(item) + (item.id === 'ideas' ? libraryLink(false) : '')).join('') + recorder;
}
export function settingsNavigation() { return navigationLink(nav.find(item => item.id === 'settings')); }
// 手机上鱼搭子放在顶栏「更多」里，底栏不动。只给登录着的主人；小头像 1KB，点开「更多」才下载。
function buddyLink() {
  if (state.me?.login !== true) return '';
  const selected = state.page === 'buddy';
  return `<a href="?page=buddy" data-nav="buddy" title="鱼搭子" class="nav-item buddy-link${selected ? ' active' : ''}" aria-label="鱼搭子"
${selected ? 'aria-current="page"' : ''}><img src="/buddy-thumb-1.webp" alt="" width="20" height="20" loading="lazy" decoding="async">` +
    `<span class="nav-label">鱼搭子</span></a>`;
}
export function mobileModuleMenu() {
  return `<details class="mobile-media-nav module-menu">
    <summary aria-label="${state.me?.login === true ? '复盘、日报和鱼搭子' : '复盘和日报'}" aria-expanded="false">${icon('menu',18)}更多</summary>
    <nav aria-label="更多模块">${mediaNavigation()}${navigationLink(nav.find(item => item.id === 'ai-reports'))}${buddyLink()}</nav>
  </details>`;
}
export function mobileItems() {
  // 开关晚到时仍给当前这段保留入口。普通浏览器保持原来的导航。
  const clock = recordingLibraryHooks().navClock();
  const record = clock || recordingOpen() && phoneRecorder();
  const items = nav.filter(item => item.id !== 'settings' && !(record && ['review','ai-reports'].includes(item.id)))
    .map(item => item.id === 'review' ? mediaNavigation(true) : navigationLink(item, true));
  if (recordingOpen()) items.splice(record ? 3 : 4, 0, libraryLink(true));
  if (record) {
    const label = clock ? `${clock.status} ${clock.time}，点按返回录音` : '开始录音';
    items.splice(2, 0, `<button type="button" class="mobile-nav-item nav-record${clock ? ' is-recording' : ''}"
      data-rl-action="nav-record" aria-label="${e(label)}">${clock ? `<span class="nav-record-status">${e(clock.status)}</span>` : ''}
      <svg width="24" height="24" viewBox="0 0 24 24" stroke="currentColor" stroke-linecap="round" stroke-width="2.6" aria-hidden="true">
        <path d="M2 10v4m5-9v14m5-17v20m5-16v12m5-9v6"/></svg><span class="nav-label">${clock ? e(clock.time) : '录音'}</span></button>`);
  }
  return items.join('');
}
export function mobileNavigation() {
  return `<nav class="mobile-nav workbench-navigation" aria-label="切换模块">${mobileItems()}</nav>`;
}
export function mobileSettingsMenu() {
  return `<nav id="mobile-settings-menu" class="mobile-settings-menu" aria-label="设置菜单" hidden>
${settingsNavigation()}${state.me?.publicBusiness ? '' : `<button class="btn text" data-action="logout">${icon('logout',18)}退出登录</button>`}</nav>`;
}
export function syncWorkbenchNavigation() {
  const active = mediaPages.has(state.page);
  for (const link of document.querySelectorAll('[data-nav=review]')) {
    link.classList.toggle('active',active);
    if (active) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
  }
  for (const menu of document.querySelectorAll('.notes-nav,.mobile-notes-nav')) {
    menu.open = state.page === 'notes' && menu.classList.contains('notes-nav');
    menu.classList.toggle('active', state.page === 'notes'); syncMediaExpanded(menu);
  }
  for (const link of document.querySelectorAll('[data-notes-category]')) {
    const selected = state.page === 'notes' && link.dataset.notesCategory === dailyNotesRouteCategory();
    link.classList.toggle('active', selected);
    if (selected) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  const mobile = document.querySelector('.mobile-media-nav');
  if (mobile) {
    mobile.open = false; mobile.classList.toggle('active', active || ['ai-reports','buddy'].includes(state.page)); syncMediaExpanded(mobile);
    const buddy = mobile.querySelector('.buddy-link');
    if (buddy) {
      buddy.classList.toggle('active', state.page === 'buddy');
      if (state.page === 'buddy') buddy.setAttribute('aria-current', 'page'); else buddy.removeAttribute('aria-current');
    }
  }
}
export function closeMediaNavigation(target = null) {
  for (const menu of document.querySelectorAll('.mobile-media-nav[open],.mobile-notes-nav[open]'))
    if (!target || !menu.contains(target)) { menu.open = false; syncMediaExpanded(menu); }
}

function syncMediaExpanded(menu) {
  menu?.querySelector?.('summary')?.setAttribute('aria-expanded', String(menu.open));
}
const sidebarWidthKey = 'haoduoyu.workbench.sidebar-width.v1';
let sidebarPreference, sidebarDrag = null, sidebarResizeEvents = false;
function readSidebarWidth() {
  if (sidebarPreference === undefined) {
    const saved = Number(storage.get(sidebarWidthKey));
    sidebarPreference = Number.isFinite(saved) && saved >= 88 && saved <= 420 ? saved : null;
  }
  return sidebarPreference;
}
export function sidebarWidthLimits(viewport, shellWidth) {
  if (viewport < 768) return null;
  const min = viewport < 1200 ? 88 : 200;
  return {min, max: Math.max(min, Math.min(420, Math.floor(shellWidth - (viewport < 1200 ? 420 : 540))))};
}
export function renderSidebarResizer() {
  return '<div id="sidebar-resizer" class="sidebar-resizer" role="separator" tabindex="0" aria-orientation="vertical" ' +
    'aria-label="调整导航宽度" aria-controls="site-nav main" aria-valuemin="200" aria-valuemax="420" aria-valuenow="232" ' +
    'title="拖动调整导航宽度；方向键微调，Home / End 调到最小 / 最大"></div>';
}
function applySidebarWidth(value = readSidebarWidth(), persist = false) {
  const shell = document.querySelector('.shell'), handle = document.querySelector('#sidebar-resizer');
  if (!shell?.style?.setProperty || !handle || typeof window.innerWidth !== 'number') return null;
  const limits = sidebarWidthLimits(window.innerWidth, shell.clientWidth);
  handle.hidden = !limits;
  if (!limits) { shell.style.removeProperty('--sidebar-w'); delete shell.dataset.sidebarExpanded; return null; }
  const fallback = window.innerWidth < 1200 ? 88 : 232;
  const width = Math.round(Math.max(limits.min, Math.min(limits.max, value ?? fallback)));
  shell.style.setProperty('--sidebar-w', width + 'px'); shell.dataset.sidebarExpanded = String(width >= 200);
  for (const [name, number] of Object.entries({min: limits.min, max: limits.max, now: width}))
    handle.setAttribute('aria-value' + name, String(number));
  handle.setAttribute('aria-valuetext', '导航宽度 ' + width + ' 像素');
  if (persist) { sidebarPreference = width; storage.set(sidebarWidthKey, String(width)); }
  return width;
}
function finishSidebarDrag(cancel = false) {
  const drag = sidebarDrag; if (!drag) return;
  sidebarDrag = null;
  if (cancel) { sidebarPreference = drag.preference; applySidebarWidth(drag.width); }
  else applySidebarWidth(Number(drag.handle.getAttribute('aria-valuenow')), true);
  drag.shell.classList.remove('sidebar-resizing');
  if (drag.handle.hasPointerCapture?.(drag.pointer)) drag.handle.releasePointerCapture(drag.pointer);
}
function startSidebarDrag(event) {
  const handle = event.target.closest?.('#sidebar-resizer');
  if (!handle || event.button !== 0 || event.isPrimary === false || window.innerWidth < 768) return;
  event.preventDefault(); finishSidebarDrag();
  const shell = handle.closest('.shell');
  sidebarDrag = {handle, shell, pointer: event.pointerId, x: event.clientX,
    width: Number(handle.getAttribute('aria-valuenow')), preference: readSidebarWidth()};
  shell.classList.add('sidebar-resizing'); handle.focus({preventScroll: true});
  handle.setPointerCapture(event.pointerId);
}
function moveSidebarDrag(event) {
  if (!sidebarDrag || event.pointerId !== sidebarDrag.pointer) return;
  event.preventDefault(); applySidebarWidth(sidebarDrag.width + event.clientX - sidebarDrag.x);
}
function keySidebarResize(event) {
  if (sidebarDrag && event.key === 'Escape') {
    event.preventDefault(); event.stopPropagation(); finishSidebarDrag(true); return;
  }
  const handle = event.target.closest?.('#sidebar-resizer');
  if (!handle || handle.hidden || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault(); event.stopPropagation();
  const current = Number(handle.getAttribute('aria-valuenow')), step = event.shiftKey ? 32 : 16;
  const next = event.key === 'Home' ? Number(handle.getAttribute('aria-valuemin')) :
    event.key === 'End' ? Number(handle.getAttribute('aria-valuemax')) : current + (event.key === 'ArrowRight' ? step : -step);
  applySidebarWidth(next, true);
}
export function setupSidebarResize() {
  if (applySidebarWidth() === null && typeof window.innerWidth !== 'number') return;
  if (sidebarResizeEvents) return;
  sidebarResizeEvents = true;
  document.addEventListener('toggle', event => {
    if (event.target.matches?.('.media-nav,.mobile-media-nav,.notes-nav,.mobile-notes-nav')) syncMediaExpanded(event.target);
  }, true);
  document.addEventListener('pointerdown', startSidebarDrag);
  document.addEventListener('pointermove', moveSidebarDrag);
  document.addEventListener('pointerup', event => { if (event.pointerId === sidebarDrag?.pointer) finishSidebarDrag(); });
  document.addEventListener('pointercancel', event => { if (event.pointerId === sidebarDrag?.pointer) finishSidebarDrag(true); });
  document.addEventListener('lostpointercapture', event => { if (event.pointerId === sidebarDrag?.pointer) finishSidebarDrag(); });
  document.addEventListener('keydown', keySidebarResize, true);
  window.addEventListener('resize', () => { finishSidebarDrag(true); applySidebarWidth(); syncMobileViewport(); });
}

let mobileViewportEvents = false;
function keepMobileInputVisible() {
  const field = document.activeElement, viewport = window.visualViewport;
  if (!isMobileLayout() || !viewport || !field?.matches?.('input,textarea,select,[contenteditable="true"]')) return;
  requestAnimationFrame(() => {
    if (document.activeElement !== field || !field.isConnected) return;
    const rect = field.getBoundingClientRect(), top = viewport.offsetTop || 0;
    if (rect.bottom > top + viewport.height - 16 || rect.top < top + 12) field.scrollIntoView?.({block:'nearest'});
  });
}
export function syncMobileViewport() {
  const root = document.documentElement;
  if (!root?.style?.setProperty) return;
  if (!isMobileLayout()) {
    for (const key of ['height','top','keyboard']) root.style.removeProperty('--mobile-viewport-' + key);
    delete root.dataset.mobileKeyboard;
    return;
  }
  const viewport = window.visualViewport, height = viewport?.height || window.innerHeight, top = viewport?.offsetTop || 0;
  if (!Number.isFinite(height) || height <= 0) return;
  const editing = document.activeElement?.matches?.('input,textarea,select,[contenteditable="true"]');
  const keyboard = editing ? Math.max(0,(window.innerHeight || height) - height - top) : 0;
  root.style.setProperty('--mobile-viewport-height',Math.round(height) + 'px');
  root.style.setProperty('--mobile-viewport-top',Math.round(top) + 'px');
  root.style.setProperty('--mobile-viewport-keyboard',Math.round(keyboard) + 'px');
  root.dataset.mobileKeyboard = String(keyboard > 80);
  keepMobileInputVisible();
}
export function setupMobileViewport() {
  syncMobileViewport();
  if (mobileViewportEvents) return;
  mobileViewportEvents = true;
  window.visualViewport?.addEventListener('resize',syncMobileViewport);
  window.visualViewport?.addEventListener('scroll',syncMobileViewport);
  document.addEventListener('focusin',syncMobileViewport);
  document.addEventListener('focusout',() => requestAnimationFrame(syncMobileViewport));
}

export function paintMobileBuildInfo() {
  const app = window.HaoduoyuApp;
  const version = typeof app?.version === 'string' ? app.version.trim() : '';
  // 在 App 里（2026-12-06）：顶栏的同步那行只在断网时出现。这个标记每次都要先打上，不管这一页有没有版本行。
  document.documentElement?.classList?.toggle('in-haoduoyu-app', Boolean(version));
  const meta = document.querySelector('meta[name="haoduoyu-web-build"]');
  if (!meta?.content || !meta.dataset?.beijing) return;
  const time = meta.dataset.beijing;
  // The App reports e.g. "5.2.3 发布于 2026-12-06 12:37:08（北京时间）"; these lines show only "5.2.3".
  const shortVersion = version.match(/^\d+(?:\.\d+)+/)?.[0] || version.split(/\s/)[0];
  const appTime = typeof app?.buildTime === 'string' ? app.buildTime : '';
  const title = `网站第 ${meta.content} 版 · 北京时间 ${time}` + (version && appTime ? ` · App ${version} ${appTime}` : '');
  // 手机顶栏「好多鱼工作台」旁边（2026-12-17 主人要回原来的样子）：App 里是「5.3.1 · 12-17 10:00」，网页里是「网站 161 · 12-17 10:00」。
  // 设置页最下面那行照旧写全。
  // 有返回箭头时地方更窄，只留版本号（data-short，mobile.css），时间在「关于与更新」里看，同步那行照样在。
  // 顶栏那行只在「·」后面能换行（手机太窄时时间换到第二行）：别处用不换行的空格，「12-17」横杠后面也接上（看不见的连接符）。
  const clock = time.slice(5).replace('-', '-\u2060').replace(' ', '\u00a0');
  for (const label of document.querySelectorAll?.('.mobile-build-info') || []) {
    const text = label.classList?.contains('settings-build-info')
      ? (version ? `App ${shortVersion} · ` : '') + `网站 ${meta.content} · 更新于 ${time.slice(5)}`
      : version ? `${shortVersion}\u00a0· ${clock}` : `网站\u00a0${meta.content}\u00a0· ${clock}`;
    if (label.textContent !== text) label.textContent = text;
    if (label.title !== title) label.title = title;
    if (label.dataset) label.dataset.short = version ? shortVersion : `网站\u00a0${meta.content}`;
  }
}
