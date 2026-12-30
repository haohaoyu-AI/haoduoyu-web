import {mountWriters,writerRefresh} from './pages/review-writers.mjs';
let writerState;
import {loadReviewAi, reviewAiClick, reviewAiInput, reviewAiView, watchReviewAi} from './review-ai-controller.mjs';
import {currentPrompts} from './core/review-rule-scopes.mjs';
import {normalizeReviewData} from './core/review-data.mjs';
import {renderContentReviewContent, REVIEW_VIEWS, REVIEW_SECTIONS, REVIEW_SECTION_GROUPS} from './pages/content-review.mjs';
import {reviewSortKeys} from './pages/review-article-list.mjs';
import {day,shiftDay} from './core/review-data.mjs';
import {commitRoute} from './core/router.mjs';
import {localCopies} from './core/local-first.mjs';
import {REVIEW_COPIES} from './offline/forget.mjs';
import {answeredFromPhone, countPageRead, markPageBehind} from './core/page-reads.mjs';

const resources = ['articles','snapshots','reports','playbooks','benchmark-accounts','benchmark-articles','notes','account-health','prompts/current'];
let data = normalizeReviewData(), sequence = 0, registered = false, identity = '';
// 每个账号读过的复盘资料留在这里（只在内存里，换登录就作废）：切回读过的账号直接显示，后台再核对一次。
const accountViews = new Map();
let vm = {
  account:'V字',view:'overview',secondary:'cockpit',week:'this',date:'',start:'',end:'',periods:[],filters:{},
  article:'',version:'',compare:'',loading:true,error:'',
};
const root = () => typeof document === 'undefined' ? null : document.querySelector('#content-review');
// 手机里存一份上次读到的复盘资料（按身份、账号分开）。重开时先画它，后台再问全站修改号：没变就不用读，变了再整份读、重画。
// 资料的样子改了就把 REVIEW_COPY_FORMAT 加一，旧的那份自然不认。身份失效时和别的副本一起删（offline/forget.mjs）。
const REVIEW_COPY_FORMAT = 1;
const reviewCopyKey = (me, account) => `${REVIEW_COPIES}${REVIEW_COPY_FORMAT}/${me}/${account}`;
// 摆着的是手机里那份、还没和网站核对过的；reviewCheck 是正在核对的那一次。
const unconfirmedReviewCopies = new WeakSet();
let reviewCheck = null;
// 读失败、页面摆着的不是最新的：记成「没核对上」，自动同步过一会儿补读，读成功才去掉。
let reviewBehind = false;
function reviewReadFailed() { reviewBehind = true; answeredFromPhone(); }
function reviewReadDone() { if (reviewBehind) { reviewBehind = false; markPageBehind(false); } }
/** 读手机里那份：最多等 400 毫秒，读不到、格式不对都当没有，照旧等网络。 */
async function readReviewCopy(me, account) {
  const key = reviewCopyKey(me, account);
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, 400, []); });
  const [copy, tags] = await Promise.race([Promise.all([localCopies.get(key), localCopies.get(key + '#tags')]), late])
    .catch(() => []).finally(() => clearTimeout(timer));
  if (copy?.format !== REVIEW_COPY_FORMAT || !copy.data?.loadedAt || !Array.isArray(copy.data.articles)) return null;
  const saved = {...normalizeReviewData(), ...copy.data};
  if (copy.playbooksRead) Object.defineProperty(saved,'playbooksRead',{value:copy.playbooksRead});
  unconfirmedReviewCopies.add(saved);
  return {data:saved, tags:tags && typeof tags === 'object' && Array.isArray(tags.dimensions) ? tags : null};
}
// 存这一份要把几 MB 资料复制一遍，会占住页面一下：等画完、手上没事时再存，别挡着刚读到的内容出来。
// still() 到存的时候再看一次还是不是这次登录、这个人：中间退出登录（副本已清空）就不再写回去。
function keepReviewCopy(me, account, read, still) {
  if (!me || !read?.loadedAt) return;
  const keep = () => still() && void localCopies.put(reviewCopyKey(me, account), {format:REVIEW_COPY_FORMAT, data:{...read},
    playbooksRead:read.playbooksRead}).catch(() => {});
  if (typeof requestIdleCallback === 'function') requestIdleCallback(keep, {timeout:3000}); else setTimeout(keep, 200);
}
function keepReviewTagsCopy(me, account, tags, still) {
  if (me && still()) void localCopies.put(reviewCopyKey(me, account) + '#tags', tags).catch(() => {});
}
function staleRead(message = '复盘资料在读取时发生变化，请重新读取。') {
  return Object.assign(new Error(message),{code:'READ_REVISION_CHANGED'});
}

/** 一页（或一次读完的一整类）里的每一条：要有编号、不能重复；不是这个账号的只记下编号，不放进来。 */
function acceptReviewRows(resource, rows, selectedAccount, {items, seen, foreignIds}) {
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.id === null || row.id === undefined || seen.has(String(row.id)))
      throw staleRead('复盘资料存在重复或无效记录，请重新读取。');
    seen.add(String(row.id));
    if (!['snapshots','playbooks','prompts/current'].includes(resource) && row.account !== selectedAccount) {
      foreignIds.add(String(row.id)); continue;
    }
    items.push(row);
  }
}
/** Pages fetched together once a collection has more than one page; each answer still pins the first page's revision. */
export const REVIEW_PAGE_AHEAD = 3;
/** Read-only, offset pagination. An invalid page is an error, never a partial success. */
export async function readReviewCollection(read, resource, selectedAccount, current = () => true) {
  if (!resources.includes(resource)) throw new Error('未知的复盘资料类型。');
  const items = [], seen = new Set(), foreignIds = new Set();
  const accountQuery = resource === 'playbooks' ? '' : `account=${encodeURIComponent(selectedAccount)}&`;
  let revision;
  const fetchPage = offset => read(`/review/${resource}?${accountQuery}offset=${offset}` +
    (revision === undefined ? '' : `&read_revision=${encodeURIComponent(revision)}`));
  const accept = page => {
    if (!Array.isArray(page?.items) || typeof page.has_more !== 'boolean' || page.items.length > 100 ||
      (page.has_more && page.items.length !== 100)) throw new Error('复盘分页资料不完整，请重新读取。');
    if (page.read_revision !== undefined) {
      if (revision !== undefined && revision !== page.read_revision) throw staleRead();
      revision = page.read_revision;
    }
    acceptReviewRows(resource, page.items, selectedAccount, {items, seen, foreignIds});
    return page.has_more;
  };
  const first = await fetchPage(0);
  if (!current()) return null;
  // Later pages are requested a few at a time instead of one after another; they are accepted strictly in order
  // and anything after the last page is ignored, so the result is the same as reading page by page.
  for (let offset = 100, more = accept(first); more; offset += 100 * REVIEW_PAGE_AHEAD) {
    const pages = await Promise.all(Array.from({length:REVIEW_PAGE_AHEAD},(_,index) => fetchPage(offset + index * 100)));
    if (!current()) return null;
    for (const page of pages) if (more) more = accept(page);
  }
  return {items,read_revision:revision,foreignIds};
}
/** 手册（playbooks）不分账号、又是最大的一份（一千多 KB）。换账号时，如果全站修改号还是上次读手册时那个，
 * 就用上次读到的，不再下载；号变了才重新读。最后照旧核对所有资料是同一个修改号，对不上就整份重读。 */
export async function readContentReviewData(read, selectedAccount, current = () => true, {playbooks: peer, revisionNow} = {}) {
  const tasks = resources.map(name => name === 'playbooks' && peer ?
    Promise.resolve().then(() => revisionNow?.()).catch(() => undefined).then(now => now !== undefined && now === peer.read_revision ?
      {items:[...peer.items],read_revision:peer.read_revision,foreignIds:new Set()} : readReviewCollection(read,name,selectedAccount,current)) :
    readReviewCollection(read,name,selectedAccount,current));
  const results = await Promise.all(tasks);
  if (!current() || results.some(result => result === null)) return null;
  return assembleReviewData(results);
}
/** 九类资料（按 resources 的顺序）合成页面用的一份：核对是同一个修改号、快照都有对应的文章，排好手册和报告。
 * partial：还缺手册、只给页面先画的那份，不记读取时间（不存进手机、不留给切号用、不借出手册）。 */
function assembleReviewData(results, {partial = false} = {}) {
  const revisions = results.map(result => result.read_revision).filter(value => value !== undefined);
  if (revisions.length && revisions.some(value => value !== revisions[0])) throw staleRead();
  const result = normalizeReviewData(Object.fromEntries(resources.map((key,index) => [key,results[index].items])));
  const articles = new Set(result.articles.map(row => String(row.id)));
  const foreignArticles = results[0].foreignIds;
  if (result.snapshots.some(row => !articles.has(String(row.article_id)) && !foreignArticles.has(String(row.article_id))))
    throw staleRead('快照对应的文章不完整，请重新读取。');
  result.snapshots = result.snapshots.filter(row => articles.has(String(row.article_id)));
  result.playbooks.sort((a,b) => String(b.published_on || '').localeCompare(String(a.published_on || '')) || 
    String(b.version).localeCompare(String(a.version),undefined,{numeric:true}));
  result.reports.sort((a,b) => String(b.period_end).localeCompare(String(a.period_end)) || String(b.id).localeCompare(String(a.id)));
  if (partial) return result;
  result.loadedAt = new Date().toISOString();
  result.readRevision = revisions[0];
  const playbooks = results[resources.indexOf('playbooks')];
  // 留一份网站原样顺序的手册，换账号时可以接着用（不可枚举，画页面时看不见）。
  Object.defineProperty(result,'playbooksRead',{value:{items:[...playbooks.items],read_revision:playbooks.read_revision}});
  return result;
}
// 一次读完（GET /review/bundle）：每类给的和一页页读接起来一样，一个请求就够。分两组同时取：
// 手册以外的（驾驶舱、文章库、对标都只靠它）和手册（最大的一份，只有规则、提示词两栏要）。手册那组让一让路（priority low）。
const REVIEW_MAIN_RESOURCES = resources.filter(name => name !== 'playbooks');
// 网站上还没有一次读完（比如退回了旧版），或一次读完出了错：这次打开起照旧一页页读，不再每次先碰一下。
let reviewBundleMissing = false;
const reviewBundlePath = (account, names) => `/review/bundle?account=${encodeURIComponent(account)}&resources=${names.join(',')}`;
// 手机里什么都没存的第一次打开：身份还在核实时就先把这一页的两组资料要过来，页面开出来时接着用（用不上就作废）。
let reviewEarly = null;
export async function prefetchContentReview() {
  const [{apiNetwork},{runtime}] = await Promise.all([import('./core/api.mjs'),import('./core/state.mjs')]);
  const reads = new Map(), {account} = route();
  for (const [names, options] of [[REVIEW_MAIN_RESOURCES, {}], [['playbooks'], {priority:'low'}]]) {
    const path = reviewBundlePath(account, names), asked = apiNetwork(path, {beforeSession:true, suppressAuthRedirect:true, ...options});
    asked.catch(() => {}); reads.set(path, asked);
  }
  reviewEarly = {epoch:runtime.sessionEpoch, reads};
}
async function readReviewBundle(read, names, selectedAccount, options) {
  const answer = await read(reviewBundlePath(selectedAccount, names), options);
  const lists = answer?.resources;
  // 答的不是一次读完的样子（不认得这个接口的网站）：和旧版网站回 404 一样，退回一页页读。
  if (!Number.isSafeInteger(answer?.read_revision) || !lists || typeof lists !== 'object')
    throw Object.assign(new Error('网站不能一次读完内容复盘。'), {status:404});
  if (names.some(name => !Array.isArray(lists[name]))) throw new Error('复盘资料不完整，请重新读取。');
  return Object.fromEntries(names.map(name => {
    const found = {items:[], seen:new Set(), foreignIds:new Set()};
    acceptReviewRows(name, lists[name], selectedAccount, found);
    return [name, {items:found.items, read_revision:answer.read_revision, foreignIds:found.foreignIds}];
  }));
}
// 一次读完不成：旧版网站回 404、出错 5xx（比如超了免费版的计算时间）、网关塞回来的页面。
const reviewBundleBroken = error => error?.status === 404 || error?.status >= 500 || error?.notFromSite === true;
/** 一组资料：能一次读完就一次读完；不成就只把这一组按原来一页页读，另一组读到的照用（这次打开以后都不再先碰一次读完）。 */
async function readReviewGroup(read, names, selectedAccount, current, options) {
  if (!reviewBundleMissing) {
    try { return await readReviewBundle(read, names, selectedAccount, options); }
    catch (error) { if (!reviewBundleBroken(error)) throw error; reviewBundleMissing = true; }
    if (!current()) return null;
  }
  const lists = await Promise.all(names.map(name => readReviewCollection(read, name, selectedAccount, current)));
  return lists.includes(null) ? null : Object.fromEntries(names.map((name, index) => [name, lists[index]]));
}
/** 两组同时取。手册以外那组先到、手册还在路上时交给 first（页面什么都还没摆着时先画）；手册照旧可以借上一个号读过的。
 * 最后照旧核对两组是同一个修改号，对不上才整份重读。 */
async function readReviewBundles(read, selectedAccount, current, {playbooks: peer, revisionNow} = {}, first) {
  const main = readReviewGroup(read, REVIEW_MAIN_RESOURCES, selectedAccount, current);
  const fetchBooks = () => readReviewGroup(read, ['playbooks'], selectedAccount, current, {priority:'low'});
  const books = peer ? Promise.resolve().then(() => revisionNow?.()).catch(() => undefined).then(now => now !== undefined &&
    now === peer.read_revision ? {playbooks:{items:[...peer.items],read_revision:peer.read_revision,foreignIds:new Set()}} : fetchBooks()) : fetchBooks();
  let booksIn = false;
  books.then(() => { booksIn = true; }, () => {});
  const lists = await main;
  if (!current() || !lists) return null;
  if (!booksIn) first?.(lists);
  const more = await books;
  if (!current() || !more) return null;
  return assembleReviewData(resources.map(name => (name === 'playbooks' ? more : lists)[name]));
}
/** 打开内容复盘时读资料：两组一次读完（哪组不成就那组一页页读）；对不上同一个修改号时和原来一样整份重读（借用的手册对不上多给一次）。 */
export async function readReviewDataOnce(read, selectedAccount, current = () => true, options = {}, first) {
  const tries = options.playbooks ? 3 : 2;
  for (let attempt = 0; ; attempt++) {
    try { return await readReviewBundles(read, selectedAccount, current, attempt ? {} : options, first); }
    catch (error) {
      if (!current()) return null;
      if (error.code !== 'READ_REVISION_CHANGED' || attempt >= tries - 1) throw error;
    }
  }
}
/** 手册以外那组合成的一份（手册先空着），合不上就不先画。 */
function reviewPartData(lists) {
  try {
    return assembleReviewData(resources.map(name => name === 'playbooks' ?
      {items:[], read_revision:lists.articles.read_revision, foreignIds:new Set()} : lists[name]), {partial:true});
  } catch { return null; }
}
export async function readContentReviewDataWithRetry(read, selectedAccount, current = () => true, options = {}) {
  // 借用的手册对不上号时多给一次机会，之后都整份重读，和原来一样最多重读一次。
  const tries = options.playbooks ? 3 : 2;
  for (let attempt = 0; attempt < tries; attempt++) {
    try { return await readContentReviewData(read,selectedAccount,current,attempt ? {} : options); }
    catch (error) {
      if (!current()) return null;
      if (error.code !== 'READ_REVISION_CHANGED' || attempt === tries - 1) throw error;
    }
  }
}
export function reviewRoute(href,defaultAccount = vm.account) {
  const p = new URL(href).searchParams, legacy = p.get('review_view');
  const requested = p.get('tab') || (legacy === 'playbooks' ? 'playbook' : legacy);
  const view = REVIEW_VIEWS.some(([id]) => id === requested) ? requested : 'overview';
  const section = p.get('review_section');
  const benchmark = p.get('review_benchmark') || '';
  const listed = REVIEW_SECTIONS.some(([id]) => id === section) ? section : '';
  const secondary = benchmark ? 'library' : listed || (section === 'trends' ? 'cockpit' : '') ||
    (section === 'review' || section === 'playbook' || view === 'playbook' ? 'rules' :
    view === 'articles' ? 'articles' : 'cockpit');
  const trendRange = p.get('review_trend_range');
  const trends = {range:['7d','30d','custom'].includes(trendRange) ? trendRange : '30d',
    from:p.get('review_trend_from') || '',to:p.get('review_trend_to') || ''};
  return {account:p.get('account')?.trim() || defaultAccount,view,secondary,trends,
    week:p.get('review_week') === 'last' ? 'last' : 'this',article:benchmark ? '' : p.get('review_article') || '',
    benchmark,version:p.get('review_version') || ''};
}
const route = () => reviewRoute(location.href);
function writeRoute(values) {
  const url = new URL(location.href);
  for (const [key,value] of Object.entries(values)) {
    const name = key === 'view' ? 'tab' : `review_${key}`;
    if (value) url.searchParams.set(name,value); else url.searchParams.delete(name);
  }
  for (const key of ['review_view','review_date','review_period','review_compare']) url.searchParams.delete(key);
  if (!url.searchParams.has('tab')) url.searchParams.set('tab',vm.view);
  commitRoute(url,'view');
}
function syncViewFromRoute() { vm = {...vm,...route(),loading:false,error:'',stale:false}; }
function focusBenchmark(id) {
  if (!id) return;
  const node = document.getElementById(`review-benchmark-${encodeURIComponent(id)}`);
  if (!node || !root()?.contains(node)) return;
  node.scrollIntoView({block:'start'});
  node.focus({preventScroll:true});
}
let searchTimer;
let returnFocusId = '', returnScroll = 0;
function syncReviewFullscreen() {
  const node = root(), button = node?.querySelector('[data-review-action="toggle-fullscreen"]');
  if (!button) return;
  const active = node.classList.contains('review-list-fullscreen');
  button.textContent = active ? '退出全屏' : '全屏展示';
  button.setAttribute('aria-pressed', String(active));
}
async function toggleReviewFullscreen() {
  const node = root();
  if (!node) return;
  if (node.classList.contains('review-list-fullscreen')) {
    node.classList.remove('review-list-fullscreen');
    if (document.fullscreenElement === node) await document.exitFullscreen().catch(() => {});
  } else {
    node.classList.add('review-list-fullscreen');
    if (node.requestFullscreen) await node.requestFullscreen().catch(() => {});
  }
  syncReviewFullscreen();
}
const aiContext = () => ({account:vm.account, playbooks:() => data.playbooks, reload:() => void reloadContentReview(),
  applyPlaybook:saved => { data = {...data, playbooks:data.playbooks.map(item => String(item.id) === String(saved.id) ? {...item, ...saved} : item)}; }});
// 重画会换掉整排按钮。只移动页签栏，避免把阅读中的正文滚回顶部。
function revealReviewTab(refocus = false) {
  const tab = root()?.querySelector('.review-secondary-tabs [aria-selected="true"]');
  if (refocus === true) tab?.focus({preventScroll:true});
  const bar = tab?.parentElement;
  if (!bar || bar.scrollWidth <= bar.clientWidth) return;
  const bounds = bar.getBoundingClientRect(), item = tab.getBoundingClientRect();
  if (item.left < bounds.left) bar.scrollLeft += item.left - bounds.left;
  else if (item.right > bounds.right) bar.scrollLeft += item.right - bounds.right;
}

export function paintContentReviewPage() {
  const node = root(); if (!node) return;
  vm.ai = reviewAiView();
  // Keep an open one-off selector and its focus across the repaint an AI update triggers.
  const focused = document.activeElement;
  const accountFocus = focused?.dataset?.reviewAccount;
  const aiSelection = focused?.dataset?.aiOnce;
  const search = focused?.matches('[data-review-search]') ? focused : null;
  const open = new Set([...node.querySelectorAll('[data-review-keep-open][open]')].map(el => el.dataset.reviewKeepOpen));
  vm.waiting = reviewParts.has(data);
  node.innerHTML = renderContentReviewContent(data,vm);
  revealReviewTab(Boolean(focused?.dataset?.reviewSecondary));
  const writers=node.querySelector(".writer-report");
  // 写手排行榜跟着这里的账号走。状态按账号分开记（筛选、排序、展开），换登录才整份丢；
  // 离开这一栏或复盘资料重读过，回来都重新问一次榜单，问的是当前这个号。
  if(!writers){if(writerState){writerState.node=null;writerRefresh(writerState,vm.account);}}
  else {
    const login=identity.slice(0,identity.lastIndexOf(':')+1);
    if(writerState?.login!==login)writerState={login};
    if(writerState.data!==data){writerState.data=data;writerRefresh(writerState);}
    void mountWriters(writers,reviewWrite,writerState,vm.account);
  }
  if (!reviewJustPainted && typeof requestAnimationFrame === 'function') {
    reviewJustPainted = true; requestAnimationFrame(() => { reviewJustPainted = false; });
  }
  for (const details of node.querySelectorAll('[data-review-keep-open]')) {
    details.open = open.has(details.dataset.reviewKeepOpen);
  }
  if (accountFocus) {
    const button = [...node.querySelectorAll('[data-review-account]')].find(item => item.dataset.reviewAccount === accountFocus);
    button?.focus({preventScroll:true});
  }
  if (aiSelection) node.querySelector(`[data-ai-once="${aiSelection}"]`)?.focus({preventScroll:true});
  const nextSearch = search && node.querySelector('[data-review-search]');
  if (nextSearch) {
    nextSearch.value = search.value;
    nextSearch.focus({preventScroll:true});
    if (search.selectionStart !== null) nextSearch.setSelectionRange(search.selectionStart,search.selectionEnd,search.selectionDirection);
  }
  syncReviewFullscreen();
  const dialog = node.querySelector('[role="dialog"]');
  for (const child of node.children) if (child !== dialog?.parentElement && dialog) child.inert = true;
  if (dialog) dialog.querySelector('.review-drawer-close')?.focus({preventScroll:true});
}
// 重画前后认同一个元素：同样的标签和类名（折叠块再加标题、提示词再加卡片标题）里的第几个。
const summaryOf = el => el.querySelector(':scope > summary')?.textContent || '';
const promptTitleOf = el => el.closest('.review-prompt-card')?.querySelector('h2')?.textContent || '';
const placeName = (el, extra) => `${typeof el.className === 'string' ? el.className : ''}|${extra(el)}`;
function placeOf(scope, el, extra) {
  const name = placeName(el, extra); let index = 0;
  for (const node of scope.getElementsByTagName(el.tagName)) {
    if (node === el) return {tag:el.tagName, name, index};
    if (placeName(node, extra) === name) index++;
  }
}
function findPlace(scope, {tag, name, index}, extra) {
  let seen = 0;
  for (const node of scope.getElementsByTagName(tag)) if (placeName(node, extra) === name && seen++ === index) return node;
  return null;
}
/** AI 结果回来整块重画时，看到哪、哪些展开着都照旧：页面和里面横着滚的表格留在原处，展开的折叠块、提示词全文还展开着。 */
// 刚画完、还没显示到屏幕上（同一帧里）就不用记：人还没来得及滚动、展开，去量反而要让浏览器多排一遍版。
let reviewJustPainted = false;
function keepReviewPlace(paint) {
  if (reviewJustPainted) { paint(); return; }
  const node = root(), top = window.scrollY, left = window.scrollX, plain = () => '';
  const kept = [
    ...[...node.querySelectorAll('*')].filter(el => el.scrollLeft || el.scrollTop)
      .map(el => [placeOf(node, el, plain), plain, {x:el.scrollLeft, y:el.scrollTop}]),
    ...[...node.querySelectorAll('details')].map(el => [placeOf(node, el, summaryOf), summaryOf, {open:el.open}]),
    ...[...node.querySelectorAll('.review-prompt-source')].map(el => [placeOf(node, el, promptTitleOf), promptTitleOf,
      {folded:el.classList.contains('is-folded')}])];
  paint();
  const after = root(); if (!after) return;
  for (const [place, extra, was] of kept) {
    const el = findPlace(after, place, extra); if (!el) continue;
    if (was.open !== undefined && el.open !== was.open) el.open = was.open;
    if (was.x !== undefined) { el.scrollLeft = was.x; el.scrollTop = was.y; }
    if (was.folded === undefined || el.classList.contains('is-folded') === was.folded) continue;
    el.classList.toggle('is-folded', was.folded);
    const toggle = el.nextElementSibling?.matches('[data-review-action="toggle-prompt"]') ? el.nextElementSibling : null;
    if (toggle) { toggle.textContent = was.folded ? '展开全文' : '收起'; toggle.setAttribute('aria-expanded', String(!was.folded)); }
  }
  if (window.scrollY !== top || window.scrollX !== left) window.scrollTo({top, left, behavior:'instant'});
}
/** 读取出错。被取消的：页面还在等（摆着「正在读取」、只画了一部分、摆着手机里那份还没核对上），等一轮，别处没接着读就自己重读。
 * 已经摆着东西（读过的、先画的一部分）就不整页换成出错，只在上面说一声没刷新成功。 */
function reviewLoadFailed(error, shown, current) {
  if (error.name === 'AbortError') {
    const waiting = () => vm.loading || reviewParts.has(data) || unconfirmedReviewCopies.has(data);
    if (waiting()) setTimeout(() => { if (current() && waiting()) void reloadContentReview(); });
    return;
  }
  reviewReadFailed();
  if (shown && data.loadedAt || reviewParts.has(data)) { vm.loading = false; vm.stale = true; paintContentReviewPage(); return; }
  vm.loading = false; vm.error = error.message || '读取失败，请稍后重试。'; paintContentReviewPage();
}
// 只画了一部分（手册还在路上）的那份：不当成读过，补齐前规则、提示词两栏先说「正在读取」。
const reviewParts = new WeakSet();
/** 什么都还没摆着时，手册以外那组先到就先画出来（驾驶舱、文章库、对标都只靠它）。 */
function showReviewPart(lists, current, focus) {
  if (data.loadedAt || !current()) return;
  const part = reviewPartData(lists);
  if (!part) return;
  data = part; reviewParts.add(part); syncViewFromRoute(); paintContentReviewPage();
  if (focus) focusBenchmark(vm.benchmark);
}
// 同时取 AI 设置、分类和主资料。只复用本次核实的同账号文章。
function reviewAiRequest(account, context) {
  let finishArticles;
  const page = new Promise(resolve => { finishArticles = resolve; });
  const readAi = () => void loadReviewAi(account, {force:true, page, ...(context?.controller ? {context} : {})});
  return {finishArticles, readAi};
}
export async function loadContentReview(context) {
  registerEvents();
  const [{apiNetwork},{state,runtime}] = await Promise.all([import('./core/api.mjs'),import('./core/state.mjs')]);
  const requested = route(), me = state.me?.id || '', currentIdentity = `${runtime.sessionEpoch}:${me}:${requested.account}`;
  if (identity !== currentIdentity) {
    clearTimeout(searchTimer);
    if (identity && data.loadedAt) accountViews.set(identity,{data,tags:vm.tags});
    for (const key of accountViews.keys()) if (!key.startsWith(`${runtime.sessionEpoch}:${state.me?.id || ''}:`)) accountViews.delete(key);
    const saved = accountViews.get(currentIdentity);
    data = saved?.data || normalizeReviewData(); vm.filters = savedArticleView(); vm.tags = saved?.tags ?? null; identity = currentIdentity;
  }
  const ticket = ++sequence, epoch = runtime.sessionEpoch, session = `${runtime.sessionEpoch}:${me}:`;
  const current = () => ticket === sequence && epoch === runtime.sessionEpoch && state.page === 'review' && route().account === requested.account && 
    Boolean(root());
  const sameLogin = () => epoch === runtime.sessionEpoch && (state.me?.id || '') === me;
  // 内容复盘谁都能读：不等身份核实完就去读。核实出来换了人，页面会重开，这次读到的就作废。
  // 第一次打开时核实身份那会儿先要的（prefetchContentReview）：同一个地址就接着用。没读到时，只有身份核实前被拒（401）、
  // 被取消、网络一时不通才再读一次；网站不能一次读完（404、5xx）就交给退回一页页读，不再碰它。
  const early = reviewEarly?.epoch === runtime.sessionEpoch ? reviewEarly.reads : null; reviewEarly = null;
  const send = (path, options) => apiNetwork(path,{beforeSession:true,...options,...(context ? {context} : {})});
  const again = error => error?.status === 401 || error?.name === 'AbortError' || error?.code === 'NETWORK_UNAVAILABLE';
  const read = (path, options) => {
    const asked = early?.get(path); early?.delete(path);
    return asked ? asked.catch(error => again(error) ? send(path, options) : Promise.reject(error)) : send(path, options);
  };
  // 全站修改号：每次保存都会加一，号没变就说明什么都没改。只读一行，很省。
  const revisionNow = () => read('/sync-marker').then(answer => Number.isSafeInteger(answer?.revision) ? answer.revision : undefined);
  // 这次打开还没读过这个账号：先拿手机里存的上次那份画出来，不等身份核实、不等网络。
  if (!data.loadedAt && !context?.silent && me) {
    const copy = await readReviewCopy(me, requested.account);
    // 等的这一下又开始了另一次读取（换号、刷新），交给那一次。
    if (ticket !== sequence || identity !== currentIdentity) return;
    if (copy && !data.loadedAt) { data = copy.data; vm.tags ??= copy.tags; }
  }
  // 读过的直接画出来，不再先摆「正在读取」；没读过的才等。摆着读过的：先问修改号（画的同时等答案），没变就不用再读整份资料。
  const shown = Boolean(data.loadedAt), checkFirst = shown && !context?.silent && data.readRevision !== undefined;
  const asking = checkFirst ? revisionNow().catch(() => undefined) : null;
  if (!context?.silent) {
    vm = {...vm,...requested,archiveAllowed:false,loading:!shown && !reviewParts.has(data),error:'',stale:false}; paintContentReviewPage();
  }
  const {finishArticles, readAi} = reviewAiRequest(requested.account,context);
  // 标题分类存在别处、改了不涨修改号，所以每次都读（很小），和 AI 结果一起，不等修改号。
  void loadArticleTags(read, requested.account, current, me, sameLogin);
  // 摆着手机里那份时，核对完之前顶上的同步状态不说「已同步」，自动同步也先不插进来另读一遍。
  let checked, checking;
  if (unconfirmedReviewCopies.has(data)) {
    checking = reviewCheck = new Promise(resolve => { checked = resolve; });
    void countPageRead(() => checking);
  }
  try {
    if (checkFirst) {
      readAi();
      const now = await asking;
      if (!current()) return;
      if (now === data.readRevision) { finishArticles(data); unconfirmedReviewCopies.delete(data); reviewReadDone(); return; }
    }
    const peer = [...accountViews].find(([key,view]) => key.startsWith(session) && view.data.playbooksRead)?.[1].data.playbooksRead;
    const reading = readReviewDataOnce(read,requested.account,current,peer ? {playbooks:peer,revisionNow} : {},
      shown ? undefined : lists => showReviewPart(lists, current, !context?.silent));
    if (!shown || context?.silent || data.readRevision === undefined) readAi();
    const result = await reading;
    if (!current() || !result) return;
    finishArticles(result);
    const same = shown && result.readRevision !== undefined && result.readRevision === data.readRevision && !vm.loading && !vm.error && !vm.stale;
    const part = reviewParts.has(data);
    data = result; accountViews.set(identity,{data,tags:vm.tags}); keepReviewCopy(me, requested.account, result, sameLogin); reviewReadDone();
    // 后台核对没变就不重画，免得正在看的地方跳一下。先画了一部分的，补齐时看到哪、哪些展开着都照旧。
    if (same) return;
    syncViewFromRoute();
    if (part) keepReviewPlace(paintContentReviewPage); else paintContentReviewPage();
    if (!context?.silent && !shown && !part) focusBenchmark(vm.benchmark);
  } catch (error) {
    if (current()) reviewLoadFailed(error, shown, current);
  } finally {
    finishArticles(null);
    checked?.();
    if (reviewCheck === checking) reviewCheck = null;
  }
}
/** 内容复盘顶上 V字 / Z极客 两个标签：只换这一块，不重画整页外壳；读过的账号马上显示。 */
async function switchReviewAccount(next) {
  next = String(next || '').trim();
  if (!next || next === vm.account) return;
  const [{state},{updateRoute}] = await Promise.all([import('./core/state.mjs'),import('./core/router.mjs')]);
  const url = new URL(location.href);
  url.searchParams.set('account',next);
  for (const key of ['review_article','review_benchmark','review_version']) url.searchParams.delete(key);
  commitRoute(url,'view');
  state.account = next; updateRoute(); syncReviewAccountLinks(next);
  vm = {...vm,article:'',benchmark:'',version:''};
  await reloadContentReview();
}
/** 切号、点刷新：用一份新的页面请求，不沿用可能已经被后台同步取消了的那份。 */
async function reloadContentReview() {
  const {beginPageRequests} = await import('./core/requests.mjs');
  const context = beginPageRequests();
  context.silent = false;
  await loadContentReview(context);
}
/** 侧栏、底栏里「内容复盘」的链接带上当前账号，换页再回来还是这个账号。 */
export function syncReviewAccountLinks(account) {
  if (typeof location === 'undefined' || !location.href || typeof document === 'undefined') return;
  for (const link of document.querySelectorAll('[data-nav=review]')) {
    const href = link.getAttribute('href');
    if (!href || /^https?:/i.test(href)) continue;
    let url;
    try { url = new URL(href, location.href); }
    catch { continue; }
    if (url.searchParams.get('account') === account) continue;
    url.searchParams.set('account', account);
    link.setAttribute('href', `?${url.searchParams.toString()}${url.hash}`);
  }
}
// The total table stays available when pattern tags cannot be read.
async function loadArticleTags(read, account, current, me, still) {
  try {
    const tags = await read('/review/ai/tags?account=' + encodeURIComponent(account));
    if (!current()) return;
    const next = tags && Array.isArray(tags.dimensions) ? tags : null;
    const saved = accountViews.get(identity);
    if (saved) saved.tags = next;
    if (JSON.stringify(next) === JSON.stringify(vm.tags)) return;
    keepReviewTagsCopy(me, account, next, still);
    vm.tags = next; if (!vm.loading) paintContentReviewPage();
  } catch (error) {
    // 被取消的不算读不到：留着现在的，下次进来、切回来或点刷新都会再读。
    if (error?.name === 'AbortError' || !current()) return;
    vm.tags = null; const saved = accountViews.get(identity); if (saved) saved.tags = null;
    if (!vm.loading) paintContentReviewPage();
  }
}
function closeArticle() {
  vm.article = ''; writeRoute({article:''}); paintContentReviewPage(); showArticlePlace();
}
// 从文章详情回来：停在刚才点的那一篇。
function showArticlePlace() {
  const node = [...(root()?.querySelectorAll('[data-review-article]') || [])].find(el => el.dataset.reviewArticle === returnFocusId);
  node?.focus({preventScroll:true}); window.scrollTo({top:returnScroll,behavior:'instant'});
}
function changeTrend(target) {
  const key = target.dataset.reviewTrend;
  if (!['range','from','to'].includes(key)) return;
  const today = day(new Date().toISOString());
  vm.trends = {...vm.trends,[key]:target.value};
  if (key === 'range' && vm.trends.range === 'custom') {
    vm.trends.from ||= shiftDay(today,-6); vm.trends.to ||= today;
  }
  // The metric picker is gone; drop its parameter from links saved before the redesign.
  writeRoute({...Object.fromEntries(Object.entries(vm.trends).map(([name,value]) => [`trend_${name}`,value])),trend_metric:''});
  paintContentReviewPage();
  root()?.querySelector(`[data-review-trend="${key}"]`)?.focus({preventScroll:true});
}
export async function copyReviewPrompt(prompts,account,id,clipboard = globalThis.navigator?.clipboard) {
  const prompt = currentPrompts(prompts,account).find(row => String(row.id) === String(id));
  if (!prompt) throw new Error('提示词已更新，请重新读取后复制。');
  if (!clipboard?.writeText) throw new Error('当前浏览器不支持剪贴板，请从页面上的全文手动复制。');
  try { await clipboard.writeText(String(prompt.content_md || '')); }
  catch { throw new Error('复制失败，请允许剪贴板访问，或从页面上的全文手动复制。'); }
}
async function reviewWrite(path, options) {
  const {apiNetwork} = await import('./core/api.mjs');
  return apiNetwork(path, options || {});
}
async function copyPromptText(button, text) {
  const status = button.closest('.review-prompt-card')?.querySelector('[data-prompt-copy-status]');
  button.disabled = true;
  if (status) status.textContent = '正在复制…';
  try {
    if (!navigator.clipboard?.writeText) throw new Error('当前浏览器不支持剪贴板，请从页面上的全文手动复制。');
    await navigator.clipboard.writeText(text);
    if (status?.isConnected) status.textContent = '已复制完整提示词。';
  } catch (error) {
    if (status?.isConnected) status.textContent = error.message || '复制失败，请从页面上的全文手动复制。';
  } finally { if (button.isConnected) button.disabled = false; }
}
// 摆着的是手机里那份、还在和网站核对：等核对完（状态处转一下小鱼）再复制，复制到的才是网站上现在的。
// 核对完页面可能整块重画过，relocate() 找回新画出来的那个按钮；核对没成、找不到或找到不止一个，都不复制，提示写在新按钮旁。
const promptCopyStatus = button => button?.closest('.review-prompt-card, .review-current-prompt')?.querySelector('[data-prompt-copy-status]');
function tellPromptCopy(button, message) {
  const status = promptCopyStatus(button);
  if (status?.isConnected) status.textContent = message; else import('./ui/toast.mjs').then(({toast}) => toast(message, true)).catch(() => {});
}
async function afterReviewCheck(button, relocate) {
  if (!unconfirmedReviewCopies.has(data)) return button;
  const status = promptCopyStatus(button), account = vm.account;
  button.disabled = true;
  if (status) { status.textContent = '正在核对最新内容…'; status.classList.add('hdy-wait'); }
  while (reviewCheck && unconfirmedReviewCopies.has(data)) await reviewCheck;
  button.disabled = false; status?.classList.remove('hdy-wait');
  if (status) status.textContent = '';
  const now = button.isConnected ? button : relocate();
  if (unconfirmedReviewCopies.has(data)) { tellPromptCopy(now || button, '还没和网站核对上，请稍后再复制。'); return null; }
  if (!now || vm.account !== account) { tellPromptCopy(now || button, '提示词刚更新过，请重新点一下复制。'); return null; }
  return now;
}
const promptButtons = action => [...(root()?.querySelectorAll(`[data-review-action="${action}"]`) || [])];
async function copyPromptBlock(button) {
  const place = button.dataset.promptBlock;
  const matches = () => promptButtons('copy-prompt-block').filter(next => next.dataset.promptBlock === place);
  button = await afterReviewCheck(button, () => { const found = place ? matches() : []; return found.length === 1 ? found[0] : null; });
  if (button) await copyPromptText(button, button.closest('.review-prompt-card')?.querySelector('pre')?.textContent || '');
}
async function copyPromptButton(button) {
  const id = String(button.dataset.promptId), account = vm.account;
  // 升了新版（编号变了）就按同一范围、同一种提示词找新版，只有一份才用。
  const before = currentPrompts(data.prompts,account).find(row => String(row.id) === id);
  const newest = () => {
    const rows = currentPrompts(data.prompts,account);
    if (rows.some(row => String(row.id) === id)) return id;
    const same = before ? rows.filter(row => row.scope === before.scope && row.prompt_key === before.prompt_key) : [];
    return same.length === 1 ? String(same[0].id) : '';
  };
  button = await afterReviewCheck(button, () => {
    const next = newest(), found = next ? promptButtons('copy-prompt').filter(node => node.dataset.promptId === next) : [];
    return found.length === 1 ? found[0] : null;
  });
  if (!button) return;
  const status = promptCopyStatus(button);
  button.disabled = true;
  if (status) status.textContent = '正在复制…';
  try {
    await copyReviewPrompt(data.prompts,vm.account,button.dataset.promptId);
    if (status?.isConnected) status.textContent = '已复制完整提示词。';
  } catch (error) {
    if (status?.isConnected) status.textContent = error.message;
  } finally { if (button.isConnected) button.disabled = false; }
}
// Hovering a chart point names the article under the plot; leaving restores the period's best one.
function describeTrendPoint(event,leaving) {
  const point = event.target.closest?.('[data-trend-readout]');
  const target = point?.closest('.review-trend-figure')?.querySelector('[data-trend-readout-target]');
  if (target && root()?.contains(target)) target.textContent = leaving ? target.dataset.default : point.dataset.trendReadout;
}
function onReviewClick(event) {
  const node = root();
  const benchmarkLink = event.target.closest?.('a[data-review-benchmark]');
  if (benchmarkLink && node?.contains(benchmarkLink)) {
    event.preventDefault();
    vm.article = ''; vm.secondary = 'library'; vm.benchmark = benchmarkLink.dataset.reviewBenchmark;
    writeRoute({section:'library',article:'',benchmark:vm.benchmark}); paintContentReviewPage();
    focusBenchmark(vm.benchmark); return;
  }
  if (event.target.closest?.('a')) return;
  const target = event.target.closest?.('button,[data-review-row]');
  if (!target || !node?.contains(target)) return;
  if (target.dataset.reviewAction === 'toggle-fullscreen') { void toggleReviewFullscreen(); return; }
  if (target.dataset.reviewAction === 'show-health') {
    vm.view = 'overview'; vm.secondary = 'attention'; vm.article = '';
    writeRoute({view:'overview',section:'attention',article:''}); paintContentReviewPage();
    const history = node.querySelector('#review-health-history');
    history?.scrollIntoView({behavior:'smooth',block:'start'});
    history?.focus({preventScroll:true});
    return;
  }
  if (target.dataset.reviewAccount) { void switchReviewAccount(target.dataset.reviewAccount); return; }
  if (target.dataset.reviewAction === 'refresh') { void reloadContentReview(); return; }
  if (vm.loading || vm.error) return;
  if (target.dataset.reviewView) { chooseArticleView(target.dataset.reviewView); return; }
  if (changeArticleList(target)) return;
  if (target.dataset.aiAction) { reviewAiClick(target, aiContext()); return; }
  if (target.dataset.reviewAction === 'toggle-prompt') {
    const source = target.closest('.review-prompt-card')?.querySelector('.review-prompt-source'), folded = source?.classList.toggle('is-folded');
    target.textContent = folded ? '展开全文' : '收起'; target.setAttribute('aria-expanded', String(!folded)); return;
  }
  if (target.dataset.reviewAction === 'copy-prompt') { void copyPromptButton(target); return; }
  if (target.dataset.reviewAction === 'copy-prompt-block') { void copyPromptBlock(target); return; }
  if (target.dataset.reviewSecondary) {
    vm.secondary = target.dataset.reviewSecondary; vm.benchmark = ''; writeRoute({section:vm.secondary,benchmark:''}); paintContentReviewPage();
    root()?.querySelector(`#review-secondary-${vm.secondary}`)?.focus({preventScroll:true}); return;
  }
  if (target.dataset.reviewWeek) { vm.week = target.dataset.reviewWeek; writeRoute({week:vm.week}); paintContentReviewPage();
    root()?.querySelector(`[data-review-week="${vm.week}"]`)?.focus({preventScroll:true}); return; }
  if (target.dataset.reviewAction === 'close-article') { closeArticle(); return; }
  const article = target.dataset.reviewArticle || target.dataset.reviewRow;
  if (article) { returnFocusId = article; returnScroll = window.scrollY; vm.article = article; vm.benchmark = ''; writeRoute({article,benchmark:''});
    paintContentReviewPage(); }
}
function onReviewKeydown(event) {
  const node = root(); if (!node?.contains(event.target)) return;
  const dialog = node.querySelector('[role="dialog"]');
  if (dialog) {
    if (event.key === 'Escape') { event.preventDefault(); closeArticle(); return; }
    if (event.key === 'Tab') {
      const focusable = [...dialog.querySelectorAll('button:not([disabled]),a[href],summary,[tabindex="0"]')].filter(el => !el.hidden &&
        el.getClientRects().length);
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    return;
  }
  if (event.key === 'Escape' && node.classList.contains('review-list-fullscreen')) {
    event.preventDefault(); void toggleReviewFullscreen(); return;
  }
  if (event.target.matches('[data-review-secondary]') && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) {
    event.preventDefault();
    const ids = REVIEW_SECTION_GROUPS.flatMap(([, , groupIds]) => groupIds)
      .filter(id => root()?.querySelector(`#review-secondary-${id}`)?.offsetWidth);
    const current = vm.secondary === 'review' ? 'rules' : vm.secondary, index = Math.max(0, ids.indexOf(current));
    vm.secondary = event.key === 'Home' ? ids[0] : event.key === 'End' ? ids.at(-1) : ids[(index + (event.key === 'ArrowRight' ? 1 : ids.length-1)) %
      ids.length];
    vm.benchmark = ''; writeRoute({section:vm.secondary,benchmark:''}); paintContentReviewPage();
      root()?.querySelector(`#review-secondary-${vm.secondary}`)?.focus({preventScroll:true}); return;
  }
  if (event.target.matches('[data-review-view]') && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) {
    event.preventDefault();
    const enabled = [...node.querySelectorAll('[data-review-view]:not([disabled])')];
    const index = enabled.indexOf(event.target), step = event.key === 'ArrowRight' ? 1 : -1;
    const next = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1) : enabled[(index + step + enabled.length) % enabled.length];
    if (next) chooseArticleView(next.dataset.reviewView);
  }
}
function registerEvents() {
  if (registered || typeof document === 'undefined') return;
  registered = true;
  globalThis.window?.addEventListener?.('resize',revealReviewTab);
  watchReviewAi(() => { if (root() && !vm.loading) keepReviewPlace(paintContentReviewPage); });
  document.addEventListener('fullscreenchange', () => {
    const node = root();
    if (node?.classList.contains('review-list-fullscreen') && !document.fullscreenElement && node.dataset.nativeFullscreen === 'true') {
      node.classList.remove('review-list-fullscreen'); node.dataset.nativeFullscreen = '';
    } else if (node && document.fullscreenElement === node) node.dataset.nativeFullscreen = 'true';
    syncReviewFullscreen();
  });
  document.addEventListener('input',onArticleSearch);
  document.addEventListener('compositionend',onArticleSearch);
  document.addEventListener('click', onReviewClick);
  document.addEventListener('mouseover',event => describeTrendPoint(event,false));
  document.addEventListener('mouseout',event => describeTrendPoint(event,true));
  document.addEventListener('change',event => {
    const target = event.target;
    const node = root();
    if (!node?.contains(target) || vm.loading || vm.error) return;
    if (target.matches('.review-more')) {
      node.querySelector(`#review-secondary-${target.value}`)?.click();
      root()?.querySelector('.review-more')?.focus({preventScroll:true});
      return;
    }
    if (reviewAiInput(target)) return;
    if (target.dataset.reviewTrend) { changeTrend(target); return; }
    if (!target.dataset.reviewFilter) return;
    const key = target.dataset.reviewFilter;
    vm.filters[key] = target.value;
    paintContentReviewPage();
    const filterRoot = target.closest('.review-trends') ? root()?.querySelector('.review-trends') : root();
    filterRoot?.querySelector(`[data-review-filter="${key}"]`)?.focus({preventScroll:true});
  });
  document.addEventListener('keydown', onReviewKeydown);
}
/** 返回、前进后还在内容复盘、还是这个账号：只换这一块，不整页重读。不归这里管时返回 false。 */
export function restoreReviewStep() {
  if (!root() || vm.error || route().account !== vm.account) return false;
  const opened = vm.article;
  if (vm.loading) vm = {...vm,...route()}; else syncViewFromRoute();
  paintContentReviewPage();
  if (opened && !vm.article) showArticlePlace(); else focusBenchmark(vm.benchmark);
  return true;
}
/** 直接打开的文章、栏目下面没有上一层：详情回列表，栏目回驾驶舱。 */
export function reviewUp() {
  if (vm.article) { closeArticle(); return; }
  vm.secondary = 'cockpit'; vm.benchmark = '';
  writeRoute({section:'cockpit',benchmark:''}); paintContentReviewPage();
}

const ARTICLE_VIEW_KEY = 'haoduoyu-review-article-view';
function savedArticleView() {
  try { return {group:localStorage.getItem(ARTICLE_VIEW_KEY) || ''}; }
  catch { return {}; }
}
function chooseArticleView(value) {
  vm.filters.group = value;
  try { localStorage.setItem(ARTICLE_VIEW_KEY,value); } catch { /* The VM still retains the choice. */ }
  paintContentReviewPage();
  root()?.querySelector(`[data-review-view="${CSS.escape(value)}"]`)?.focus({preventScroll:true});
}
function changeArticleList(target) {
  const {reviewSort,reviewPattern,reviewDimension,reviewPatternClear} = target.dataset;
  if (reviewSortKeys.includes(reviewSort)) {
    const current = vm.filters.sort;
    const ascending = current?.key === reviewSort && current.direction === 'descending';
    const group = target.closest('[data-review-keep-open]')?.dataset.reviewKeepOpen;
    vm.filters.sort = {key:reviewSort,direction:ascending ? 'ascending' : 'descending'};
    paintContentReviewPage();
    const container = group ? [...root().querySelectorAll('[data-review-keep-open]')].find(el => el.dataset.reviewKeepOpen === group) : root();
    container?.querySelector(`[data-review-sort="${reviewSort}"]`)?.focus({preventScroll:true});
    return true;
  }
  if (reviewPattern === undefined && reviewPatternClear === undefined) return false;
  vm.filters.pattern = reviewPattern === undefined ? null : {dimension:reviewDimension,name:reviewPattern};
  paintContentReviewPage();
  const selector = vm.filters.pattern ? '[data-review-pattern-clear]' : '[data-review-search]';
  root()?.querySelector(selector)?.focus({preventScroll:true});
  return true;
}
function onArticleSearch(event) {
  const target = event.target;
  if (!target.matches?.('[data-review-search]') || !root()?.contains(target)) return;
  clearTimeout(searchTimer);
  if (event.isComposing) return;
  const query = target.value;
  searchTimer = setTimeout(() => {
    vm.filters.query = query;
    if (!vm.loading && !vm.error) paintContentReviewPage();
  },200);
}
