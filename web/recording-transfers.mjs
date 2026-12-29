// 「导入进度」窗口：一个文件一格，分清正在上传、已上传（后面是网站在转文字、整理）、需处理。
// 这里只管看得见的进度和这台设备上的一份名单；原声、登记、补传还是录音库原来那条路，网站上哪条是导入的由网站记着。
const TRANSFER_KEY = 'hdy-import-transfers', TRANSFER_KEEP_MS = 7 * 86400000, TRANSFER_MAX = 60, TRANSFER_POLL_MS = 30000;
// 传完超过两小时还没转好的，窗口不再自己去问（少读网站），回到录音库读列表时照样会更新。
const TRANSFER_ASK_MS = 2 * 3600000;
const TRANSFER_TABS = [['sending', '正在上传'], ['sent', '已上传'], ['attention', '需处理']];
const TRANSFER_ICONS = {
  wave: '<path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>', up: '<path d="M12 16V4m-5 5 5-5 5 5M4.5 15v3.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V15"/>',
};
// reading：正在读、切段，还没存进这台设备（只在内存里）。live：这一页量到的上传进度。asking：选了已经导入过的文件，等本人定。
const transferView = { open: false, tab: 'sending', reading: new Map(), live: new Map(), asking: null, timer: 0, painting: 0, hooks: null };

const transferEsc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const transferIcon = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" `
  + `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TRANSFER_ICONS[name]}</svg>`;
export function transferSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : (n ? Math.max(1, Math.round(n / 1024)) : 0) + ' KB';
}
function transferClock(ms) {
  const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000)), h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(seconds % 60).padStart(2, '0');
}
/** 认同一个文件：名字、大小、改动时间都一样。 */
export const transferFileKey = file => [String(file?.name || ''), Number(file?.size) || 0, Number(file?.lastModified) || 0].join('|');

function transferStored() {
  try {
    const rows = JSON.parse(localStorage.getItem(TRANSFER_KEY));
    return Array.isArray(rows) ? rows.filter(row => row?.id && row.owner && Date.now() - row.at < TRANSFER_KEEP_MS) : [];
  } catch { return []; }
}
/** 改名单：每次都先读最新的（别的标签页也会写），改完整份存回去。存不下就只是这台设备上少一格进度，上传不受影响。 */
function transferChange(change) {
  const rows = transferStored(), next = change(rows) || rows;
  try { localStorage.setItem(TRANSFER_KEY, JSON.stringify(next.slice(-TRANSFER_MAX))); } catch { /* 见上 */ }
  transferPaintSoon();
  return next;
}
const transferOwner = () => transferView.hooks?.owner() || '';
/** 这个人的每一格：还在读的排最前，其余新的在前。 */
function transferRows() {
  const owner = transferOwner();
  if (!owner) return [];
  return [...[...transferView.reading.values()].filter(row => row.owner === owner),
    ...transferStored().filter(row => row.owner === owner).sort((a, b) => b.at - a.at)];
}
/** 这一条传到哪了：这一页量到的优先。页面重开后还没和待传队列核对上时，用上次存下的那份
 *  （只记网站确认收下的整段、网站明确不收的原因），进度和「需处理」不会因为重开就没了。 */
function transferLive(row) {
  return transferView.live.get(row.id) || (Number.isFinite(row.left) ? { left: row.left, staged: 0, size: 0, refused: row.refused || '' } : null);
}
/** 现在这个人网站核实过没有。缓存的身份、离线、网站还没答的时候是没有：这时只照着上次存下的画，什么都不改。 */
const transferSure = owner => Boolean(owner && transferView.hooks?.verified?.(owner));
function transferTabOf(row) {
  if (row.state === 'reading') return 'sending';
  if (row.state === 'failed') return 'attention';
  if (row.state === 'sending') return transferLive(row)?.refused ? 'attention' : 'sending';
  return row.site?.status === 'failed' ? 'attention' : 'sent';
}
/** 已经确认收下的字节占多少。分块传的那一段只算一半，整段确认了才算满；没确认的一个字节都不算。 */
export function transferPercent(row) {
  if (row.state === 'sent') return 100;
  if (row.state !== 'sending' || !(row.bytes > 0)) return 0;
  const live = transferLive(row);
  if (!live) return 0;
  const done = row.bytes - Math.min(row.bytes, live.left) + Math.min(live.staged || 0, live.size || 0) / 2;
  return Math.max(0, Math.min(99, Math.floor(100 * done / row.bytes)));
}
const transferPending = row => row.state === 'sent' && !['done', 'failed'].includes(row.site?.status);
export function transferSummary() {
  const rows = transferRows(), by = { sending: [], sent: [], attention: [] };
  for (const row of rows) by[transferTabOf(row)].push(row);
  const sized = by.sending.filter(row => row.state === 'sending' && row.bytes > 0);
  const total = sized.reduce((sum, row) => sum + row.bytes, 0);
  const done = sized.reduce((sum, row) => sum + row.bytes * transferPercent(row) / 100, 0);
  return { rows, by, total, done, percent: total ? Math.floor(100 * done / total) : 0,
    reading: by.sending.filter(row => row.state === 'reading').length, processing: by.sent.filter(transferPending).length };
}

// ---- 录音库那边报来的 ----
/** 开始读一个文件。返回这一格的临时编号。 */
export function transferBegin(owner, file, name) {
  const slot = 'reading:' + Math.random().toString(36).slice(2);
  transferView.reading.set(slot, { id: slot, owner, name, key: transferFileKey(file), bytes: Number(file?.size) || 0, at: Date.now(), state: 'reading' });
  transferPaintSoon();
  return slot;
}
/** 切好、存进这台设备了：换成正式编号，记下一共多少字节、几段。 */
export function transferStoredFile(slot, id, parts) {
  const reading = transferView.reading.get(slot);
  transferView.reading.delete(slot);
  if (!reading) return;
  const bytes = parts.reduce((sum, part) => sum + (part.blob?.size || 0), 0), last = parts.at(-1);
  transferView.live.set(id, { left: bytes, staged: 0, size: 0 });
  transferChange(rows => [...rows.filter(row => row.id !== id), { id, owner: reading.owner, name: reading.name, key: reading.key, bytes,
    parts: parts.length, durationMs: last ? last.startMs + last.durationMs : 0, at: Date.now(), state: 'sending', left: bytes }]);
}
/** 这个文件没读成（格式不对、太大、空间不够）：留一格说明原因，没法重试，只能换个文件再选。 */
export function transferFailedFile(slot, problem) {
  const reading = transferView.reading.get(slot);
  transferView.reading.delete(slot);
  if (!reading) return;
  transferChange(rows => [...rows, { ...reading, id: 'failed:' + reading.at + ':' + Math.random().toString(36).slice(2), state: 'failed', problem }]);
}
/** 拿这台设备的待传队列核对一遍。outboxRows 必须是整份队列（没按身份滤过、没读失败），别人的行这里自己跳过。
 *  三样都成立才核对，否则一格都不改、返回假：现在这个人网站核实过；整份队列读出来了；读完还是同一个人（后两样由录音库那边把关）。
 *  身份没核实时，本人的段在录音库那边是被滤掉的，那种空名单不是「都传完了」——原声还在这台设备上。
 *  核对的结果：本人没剩段的才算传完；本人还有段、却被记成「已上传」的改回「正在上传」；本人确认不要（记了待删）的不再留；
 *  带着导入标记却没有格子的补一格。每格顺手存下还剩多少、网站不收的原因，页面重开后先照这份画。 */
export function transferOutbox(owner, outboxRows) {
  if (!transferSure(owner) || !Array.isArray(outboxRows)) return false;
  const groups = new Map(), dropped = new Set();
  for (const row of outboxRows) {
    if (row.owner !== owner) continue;
    if (row.drop) { dropped.add(row.recordingId); continue; }
    const group = groups.get(row.recordingId) || { left: 0, parts: 0, refused: '', finish: false, first: row };
    if (row.finish) group.finish = true;
    else {
      group.left += row.blob?.size || 0; group.parts++;
      if (row.refused) group.refused = row.refused.message || '网站没收';
      if (!group.first.fileBytes && row.fileBytes) group.first = row;
    }
    groups.set(row.recordingId, group);
  }
  for (const id of dropped) { groups.delete(id); transferView.live.delete(id); }
  const stored = transferStored(), known = new Set(stored.map(row => row.id));
  const added = [];
  for (const [id, group] of groups) {
    const live = transferView.live.get(id) || { staged: 0, size: 0 };
    transferView.live.set(id, { ...live, left: group.left, refused: group.refused });
    if (known.has(id) || !group.first.imported || !group.parts) continue;
    added.push({ id, owner, name: group.first.fileName || group.first.title || '导入的录音', key: '', bytes: group.first.fileBytes || group.left,
      parts: group.first.fileParts || group.parts, durationMs: 0, at: Date.now(), state: 'sending', left: group.left, refused: group.refused });
  }
  // 每格该怎么改：null 是拿掉这一格。只动本人的、状态是「正在上传 / 已上传」的；没读成的文件（failed）那几格不碰。
  const fix = row => {
    if (row.owner !== owner || !['sending', 'sent'].includes(row.state)) return row;
    if (dropped.has(row.id)) return null;
    const group = groups.get(row.id);
    if (!group?.parts) return row.state === 'sent' ? row : { ...row, state: 'sent', sentAt: Date.now(), left: 0, refused: '' };
    if (row.state === 'sent') { // 还有段没传，却记成了已上传：改回来，网站那边的状态等真传完再认
      const { sentAt, site, ...rest } = row;
      return { ...rest, state: 'sending', left: group.left, refused: group.refused };
    }
    return row.left === group.left && (row.refused || '') === group.refused ? row : { ...row, left: group.left, refused: group.refused };
  };
  for (const row of stored) if (row.owner === owner && row.state === 'sending' && !groups.get(row.id)?.parts) transferView.live.delete(row.id);
  if (added.length || stored.some(row => fix(row) !== row)) transferChange(rows => [...rows.map(fix).filter(Boolean),
    ...added.filter(one => !rows.some(row => row.id === one.id))]);
  else transferPaintSoon();
  return true;
}
/** 网站确认收下一整段、或明确不收：把还剩多少、为什么不收存进这一格（见 transferLive）。 */
function transferKeep(id) {
  const live = transferView.live.get(id), before = transferStored().find(row => row.id === id);
  if (!live || before?.state !== 'sending' || before.left === live.left && (before.refused || '') === (live.refused || '')) return;
  transferChange(rows => rows.map(row => row.id === id && row.state === 'sending' ? { ...row, left: live.left, refused: live.refused || '' } : row));
}
/** 新的一轮补传开始：上一轮「稍后重试」的说法先收起来，这一轮再没成会重新写上。retry 是人点了「重试」的那一条。 */
export function transferRound(retry = '') {
  for (const [id, live] of transferView.live) { live.waiting = ''; if (id === retry) live.refused = ''; }
  transferPaintSoon();
}
/** 一段开始传（size 是这一段多大）、分块确认了多少（bytes 累计）、整段确认了。
 *  同一轮里前一段没成、后一段接着传：前一段的「稍后重试」留着，等这一段传完照样说。 */
export function transferSegment(id, size) {
  const live = transferView.live.get(id);
  if (!live) return;
  Object.assign(live, { staged: 0, size, active: true });
  transferPaintSoon();
}
export function transferPart(id, bytes) {
  const live = transferView.live.get(id);
  if (!live) return;
  live.staged = bytes;
  transferPaintSoon();
}
export function transferSegmentDone(id, size) {
  const live = transferView.live.get(id);
  if (!live) return;
  Object.assign(live, { left: Math.max(0, live.left - size), staged: 0, size: 0, active: false });
  transferKeep(id);
  transferPaintSoon();
}
/** 这一段这回没传成。temporary：过一会儿自己会再试；不是的话网站明确不收，要人来看。 */
export function transferMissed(id, error, temporary) {
  const live = transferView.live.get(id);
  if (!live) return;
  Object.assign(live, { staged: 0, size: 0, active: false });
  if (!temporary) live.refused = error?.message || '网站没收';
  else live.waiting = error?.status === 401 ? '登录过期了，重新登录后自动接着传' : error?.status === 429 ? '网站让等一会儿，到点自动接着传'
    : error?.code === 'AUDIO_CACHE_FULL' ? '网站的临时音频库快满了，腾出来以后自动接着传' : '连接中断，稍后自动重试';
  transferKeep(id);
  transferPaintSoon();
}
/** 网站说这条现在什么状态（收尾的回执、录音列表、窗口开着时自己问的）。 */
export function transferSite(id, item) {
  if (!item || typeof item.status !== 'string') return;
  const site = { status: item.status, label: String(item.status_label || ''), organized: Boolean(item.organized || item.markdown) };
  const before = transferStored().find(row => row.id === id);
  if (!before || before.site?.status === site.status && before.site.label === site.label && before.site.organized === site.organized) return;
  transferChange(rows => rows.map(row => row.id === id ? { ...row, site } : row));
}
/** 这条录音删掉了（本机拿掉或放进最近删除）：进度里不再留它。 */
export function transferForget(id) {
  transferView.live.delete(id);
  if (transferStored().some(row => row.id === id)) transferChange(rows => rows.filter(row => row.id !== id));
}
/** 又选了同一个文件：正在传的直接不要；传完的要本人点头才再导入一次（再转写一次就再花一次钱）。 */
export function transferDuplicates(owner, files) {
  const rows = [...[...transferView.reading.values()], ...transferStored()].filter(row => row.owner === owner && row.key && row.state !== 'failed');
  const fresh = [], busy = [], again = [];
  for (const file of files) {
    const found = rows.find(row => row.key === transferFileKey(file));
    if (!found) fresh.push(file);
    else if (found.state === 'sent') again.push(file);
    else busy.push(file);
  }
  return { fresh, busy, again };
}
export function transferAsk(files) {
  transferView.asking = files.length ? { owner: transferOwner(), files } : null;
  transferPaintSoon();
}

// ---- 画出来 ----
const transferNameOf = file => String(file?.name || '').replace(/\.[^.]+$/, '').trim() || '导入的录音';
function transferStage(row) {
  const site = row.site, id = row.id;
  if (transferView.hooks?.organizing(id)) return ['wait', '文字稿已完成 · 正在整理'];
  if (!site) return ['wait', '已上传 · 等待转文字'];
  if (site.status === 'done') return ['ok', site.organized || /整理好/.test(site.label) ? '文字稿和整理稿都好了' : '文字稿已完成'];
  if (site.status === 'organizing') return ['wait', '文字稿已完成 · 正在整理'];
  if (site.status === 'failed') return ['bad', site.label || '没转成文字，点「查看录音」处理'];
  return ['wait', '已上传 · ' + (site.label && !/上传|录音/.test(site.label) ? site.label : '正在转文字')];
}
function transferCard(row) {
  const live = transferLive(row), tab = transferTabOf(row), id = transferEsc(row.id), percent = transferPercent(row);
  const info = [row.bytes ? transferSize(row.bytes) : '', row.durationMs ? transferClock(row.durationMs) : ''].filter(Boolean).join(' · ');
  const button = (action, label, kind = 'text') => `<button type="button" class="btn ${kind}" data-rl-action="${action}" data-id="${id}">${label}</button>`;
  // meta 是纯文字（下面统一转义），extra 才是放在它后面的钮。
  let side = '', bar = '', meta = '', extra = '', tone = '';
  if (row.state === 'reading') { side = '<span class="rl-tf-pct">读取中</span>'; meta = '正在读取文件、切成小段。这一步请先别关页面。'; tone = 'wait'; }
  else if (row.state === 'failed') { side = button('transfer-dismiss', '知道了'); meta = row.problem || '没能导入'; tone = 'bad'; }
  else if (tab === 'attention' && row.state === 'sending') {
    side = button('transfer-retry', '重试', '');
    meta = '网站没收：' + (live?.refused || '原因不明') + (percent ? ' · 传好的 ' + percent + '% 不用重传，重试只传剩下的' : ' · 原声还在这台设备上，可以重试');
    tone = 'bad';
  } else if (row.state === 'sending') {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false, unsure = !transferSure(row.owner);
    const waiting = offline ? '现在没有网络，联网后自动接着传' : unsure ? '还没核对上登录身份，先不传' : !live?.active && live?.waiting || '';
    const queued = !waiting && !live?.active && !percent;
    // 几段都确认收下了，只差网站把这一条收尾：不再摆着 99% 让人以为卡住。
    const closing = !waiting && Boolean(live) && live.left === 0 && !live.active;
    side = `<span class="rl-tf-pct${waiting ? ' is-wait' : ''}">${queued ? '排队中' : closing ? '收尾中' : percent + '%'}</span>`;
    bar = `<div class="rl-progress"><i data-rl-pct="${closing ? 100 : percent}"></i></div>`;
    meta = waiting ? waiting + (percent ? ' · 传好的 ' + percent + '% 不用重传' : ' · 原声还在这台设备上')
      : queued ? '等待上传' : closing ? '原声已全部传上去，等网站确认收下'
      : '已上传 ' + transferSize(row.bytes * percent / 100) + ' / ' + transferSize(row.bytes);
    if (waiting && !offline && !unsure) extra = button('transfer-retry', '现在重试');
    tone = waiting ? 'wait' : '';
  } else {
    const [kind, text] = transferStage(row);
    side = button('transfer-view', '查看录音');
    meta = text; tone = kind;
  }
  return `<article class="rl-tf-card" data-id="${id}">
    <div class="rl-tf-row"><span class="rl-tf-wave">${transferIcon('wave', 20)}</span>
      <div class="rl-tf-name"><b>${transferEsc(row.name)}</b>${info ? `<small>${transferEsc(info)}</small>` : ''}</div>${side}</div>
    ${bar}<div class="rl-tf-meta${tone ? ' ' + tone : ''}"${tone ? ' role="status"' : ''}>${transferEsc(meta)}${extra}</div>
  </article>`;
}
function transferAskHtml() {
  const ask = transferView.asking;
  if (!ask || ask.owner !== transferOwner()) return '';
  const names = ask.files.map(file => '「' + transferNameOf(file) + '」').join('、');
  return `<div class="rl-tf-ask" role="alert"><p>${transferEsc(names)}已经导入过。再导入会再转写、再整理一次，也就再算一次钱。</p>
    <div class="rl-actions"><button type="button" class="btn" data-rl-action="transfer-dup-skip">不重复导入</button>
    <button type="button" class="btn text" data-rl-action="transfer-dup-again">仍要再导入一次</button></div></div>`;
}
function transferTotalHtml(summary) {
  const { by, total, done, percent, reading } = summary;
  if (!by.sending.length) return `<div class="rl-tf-total"><p>${by.attention.length ? `有 ${by.attention.length} 个文件需要处理` : by.sent.length
    ? '没有正在上传的文件' : '还没有导入过文件。点「导入录音」从这台设备选。'}</p></div>`;
  const paused = typeof navigator !== 'undefined' && navigator.onLine === false || !transferSure(transferOwner());
  return `<div class="rl-tf-total"><p><b>${paused ? '已暂停' : '正在上传'} ${by.sending.length} 个文件</b>${total
    ? ` · ${transferSize(done)} / ${transferSize(total)} · ${percent}%` : ''}${reading ? ` · ${reading} 个还在读取` : ''}</p>
    ${total ? `<div class="rl-progress"><i data-rl-pct="${percent}"></i></div>` : ''}</div>`;
}
function transferHtml() {
  const summary = transferSummary(), { by } = summary;
  if (!by[transferView.tab].length) transferView.tab = TRANSFER_TABS.map(([tab]) => tab).find(tab => by[tab].length) || transferView.tab;
  const tabs = TRANSFER_TABS.map(([tab, label]) => `<button type="button" data-rl-action="transfer-tab" data-tab="${tab}"
    aria-pressed="${tab === transferView.tab}">${label}<i>${by[tab].length}</i></button>`).join('');
  const cards = by[transferView.tab].map(transferCard).join('') || '<p class="rl-note">这里暂时没有文件。</p>';
  const settled = by.sent.some(row => row.site?.status === 'done');
  return `<header class="rl-tf-head"><h3 id="rl-tf-title">导入进度</h3><div class="rl-tf-head-actions">
      <button type="button" class="btn primary rl-tf-pick" data-rl-action="import">${transferIcon('plus', 16)}导入录音</button>
      <button type="button" class="rl-tf-close" data-rl-action="transfer-close" aria-label="收起进度窗口" title="收起，回到录音库">${transferIcon('x', 20)}</button>
    </div></header>
    ${transferTotalHtml(summary)}${transferAskHtml()}
    <div class="rl-tf-tabs" role="group" aria-label="导入的文件">${tabs}</div>
    <div class="rl-tf-list">${cards}</div>
    <footer class="rl-tf-foot"><p>上传只是第一步：传完以后网站再转文字、整理，在「已上传」里看。</p>
      <p>收起这个窗口、切到别的页面都不会中断上传。关掉好多鱼，或手机切到后台、锁屏时会先暂停，回来自动接着传，传完的部分不重传。</p>
      <div class="rl-actions">${settled ? '<button type="button" class="btn text" data-rl-action="transfer-clear">清掉已完成的记录</button>' : ''}
        <button type="button" class="btn text" data-rl-action="transfer-close">回到录音库</button></div></footer>`;
}
function transferLayer() { try { return document.getElementById('rl-transfer-layer'); } catch { return null; } }
function transferPaint() {
  transferView.painting = 0;
  try {
    transferPaintButton();
    const layer = transferLayer();
    if (transferView.open && transferView.hooks && !transferView.hooks.shown()) { transferClose(); return; } // 人已经不在录音库了
    if (!transferView.open || !layer) return;
    const panel = layer.querySelector('.rl-transfer'), list = panel.querySelector('.rl-tf-list'), top = list?.scrollTop || 0;
    const focused = document.activeElement?.closest?.('.rl-transfer') ? document.activeElement.dataset : null;
    const html = transferHtml();
    if (panel.dataset.html === html) return;
    panel.innerHTML = html;
    panel.dataset.html = html;
    transferView.hooks?.metrics(panel);
    const next = panel.querySelector('.rl-tf-list');
    if (next) next.scrollTop = top;
    // 重画以后焦点还在原来那个钮上，键盘、读屏不会被甩回页面开头。
    if (focused?.rlAction) [...panel.querySelectorAll('[data-rl-action]')].find(node => node.dataset.rlAction === focused.rlAction
      && (node.dataset.id || '') === (focused.id || '') && (node.dataset.tab || '') === (focused.tab || ''))?.focus?.();
  } catch { /* 画进度出了错也不能挡住上传 */ }
}
function transferPaintSoon() {
  if (transferView.painting) return;
  try { transferView.painting = setTimeout(transferPaint, 120); } catch { transferView.painting = 0; }
}
/** 空闲时不留进度按钮。只在筛选「导入」时给已经完成的文件留一个入口。 */
export function transferButtonHtml() {
  const { by, percent, total, processing } = transferSummary();
  const badge = by.attention.length ? `<i class="rl-tf-badge bad">${by.attention.length}</i>`
    : by.sending.length ? `<i class="rl-tf-badge">${total ? percent + '%' : by.sending.length}</i>`
    : processing ? '<i class="rl-tf-badge">处理中</i>' : '';
  const history = !badge && by.sent.length && transferView.hooks?.importSource?.();
  const label = by.attention.length ? `导入进度，${by.attention.length} 个需要处理` : by.sending.length ? `导入进度，正在上传 ${by.sending.length} 个`
    : processing ? `导入进度，正在处理 ${processing} 个` : '导入记录';
  return `<button type="button" class="btn text rl-tf-open" data-rl-action="transfer-open"${badge || history ? '' : ' hidden'} aria-label="${label}">${
    transferIcon('up', 16)}${badge ? '导入进度' : '导入记录'}${badge}</button>`;
}
export function transferPaintButton() {
  const button = document.querySelector?.('#notes-recordings .rl-tf-open');
  if (!button) return;
  transferWatch();
  const next = transferButtonHtml();
  if (button.dataset.html === next) return;
  button.outerHTML = next;
  const fresh = document.querySelector('#notes-recordings .rl-tf-open');
  if (fresh) fresh.dataset.html = next;
}
/** 窗口收起后，只在录音库可见、还有文件正在处理时，沿用窗口的刷新频率。 */
export function transferWatch() {
  if (transferView.open || transferView.watch || !transferView.hooks?.shown() || !transferRows().some(transferRecent)) return;
  transferView.watch = setTimeout(async () => {
    try { if (!transferView.open && transferView.hooks?.shown()) await transferPoll(true); }
    finally { transferView.watch = 0; transferPaintSoon(); }
  }, TRANSFER_POLL_MS);
}
const transferRecent = row => transferPending(row) && Date.now() - (row.sentAt || row.at) < TRANSFER_ASK_MS;
/** 一次最多 3 条。转好了、失败了、传完太久的就不再问。 */
async function transferPoll(background = false) {
  const hooks = transferView.hooks;
  if (transferView.open && hooks && !hooks.shown()) transferClose();
  if ((!transferView.open && !background) || !hooks || document.hidden || navigator.onLine === false) return;
  const waiting = transferRows().filter(transferRecent).slice(0, 3);
  for (const row of waiting) {
    if (transferOwner() !== row.owner) return;
    try {
      const item = await hooks.read(row.id);
      if (transferOwner() !== row.owner) return;
      if (item?.deleted_at) transferForget(row.id); else transferSite(row.id, item);
    } catch (error) { if (error?.status === 404) transferForget(row.id); /* 没问到：下次再问 */ }
  }
}
export function transferOpen(tab = '') {
  if (!transferView.hooks || !transferOwner() || typeof document === 'undefined' || !document.body) return false;
  let layer = transferLayer();
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'rl-transfer-layer';
    layer.innerHTML = '<div class="rl-backdrop" data-rl-action="transfer-close"></div>'
      + '<section class="rl-transfer" role="dialog" aria-modal="true" aria-labelledby="rl-tf-title" tabindex="-1"></section>';
    document.body.append(layer);
  }
  transferView.open = true;
  if (tab) transferView.tab = tab;
  delete layer.querySelector('.rl-transfer').dataset.html;
  transferPaint();
  layer.querySelector('.rl-tf-close')?.focus?.();
  clearInterval(transferView.timer);
  transferView.timer = setInterval(() => { void transferPoll(); }, TRANSFER_POLL_MS);
  void transferPoll();
  return true;
}
export function transferClose() {
  if (!transferView.open) return;
  transferView.open = false;
  clearInterval(transferView.timer);
  transferLayer()?.remove();
  transferWatch();
  try { document.querySelector('#notes-recordings .rl-tf-open:not([hidden]), #notes-recordings .rl-tf-open[hidden] + .rl-new')?.focus?.(); }
  catch { /* 入口不在就算了 */ }
}
export const transferIsOpen = () => transferView.open;
/** 进度窗口和入口上的几样。认得的返回真。 */
export function transferAction(action, target) {
  const hooks = transferView.hooks, id = target?.dataset?.id || '';
  if (!hooks || !action?.startsWith('transfer-')) return false;
  if (action === 'transfer-open') {
    const { by } = transferSummary();
    transferOpen(by.attention.length ? 'attention' : by.sending.length ? 'sending' : 'sent');
  }
  else if (action === 'transfer-close') transferClose();
  else if (action === 'transfer-tab') {
    transferView.tab = TRANSFER_TABS.some(([tab]) => tab === target.dataset.tab) ? target.dataset.tab : 'sending';
    transferPaint();
  }
  else if (action === 'transfer-retry') { const live = transferView.live.get(id); if (live) live.waiting = ''; hooks.retry(id); transferPaintSoon(); }
  else if (action === 'transfer-view') { transferClose(); hooks.view(id); }
  else if (action === 'transfer-dismiss') transferChange(rows => rows.filter(row => row.id !== id));
  else if (action === 'transfer-clear') transferChange(rows => rows.filter(row =>
    !(row.owner === transferOwner() && row.state === 'sent' && row.site?.status === 'done')));
  else if (action === 'transfer-dup-skip') transferAsk([]);
  else if (action === 'transfer-dup-again') { const files = transferView.asking?.files || []; transferAsk([]); if (files.length) hooks.again(files); }
  else return false;
  return true;
}
/** hooks：owner() 现在是谁；verified(owner) 这个人网站核实过没有；shown() 人还在录音库吗；read(id) 问网站这一条；retry(id)、view(id)、again(files)；resume() 回到页面接着传；
 *  organizing(id) 这一页正在整理它吗；metrics(root) 把进度条画上。 */
export function installTransfers(hooks) {
  transferView.hooks = hooks;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  for (const name of ['online', 'offline']) window.addEventListener?.(name, transferPaintSoon);
  window.addEventListener?.('storage', event => { if (event.key === TRANSFER_KEY) transferPaintSoon(); });
  window.addEventListener?.('popstate', transferPaintSoon);
  document.addEventListener?.('keydown', event => { if (event.key === 'Escape' && transferView.open && !event.defaultPrevented) transferClose(); });
  document.addEventListener?.('visibilitychange', () => { if (!document.hidden && transferRows().some(row => row.state === 'sending')) hooks.resume(); });
}
/** 给 Windows 客户端的原生录音库看的一小份：正在传几个、百分之几、几个要处理。 */
export function transferBrief(refresh = false) {
  const { by, percent, total, processing } = transferSummary();
  // Windows 录音页有独立的五秒查询。网站窗口没开时也能更新已转好的状态。
  if (refresh && processing && !transferView.open && Date.now() - (transferView.lastBrief || 0) >= TRANSFER_POLL_MS) {
    transferView.lastBrief = Date.now();
    void transferPoll(true);
  }
  return { sending: by.sending.length, sent: by.sent.length, attention: by.attention.length, percent: total ? percent : 0,
    ...(processing ? { processing } : {}) };
}
