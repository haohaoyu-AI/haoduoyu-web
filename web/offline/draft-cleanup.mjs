// 「本机保留草稿」的后台清理：只看早就关掉的页面留下的备份，正开着的页面（包括这一页）的草稿归它自己管。
// 宁可多留给主人看，也不替主人做主，规矩只有三条：
//   1. 自动删手机里这份只有一种情况：网站上同一条（或同一天同分类的别的条）字一模一样（只统一换行符）、
//      要紧的标签也一样、而且没被删。同一条以按编号刚读到的为准；别的条要按它的编号再读一次核实。
//      点发送后又改过字的，两版都得这样对上才删。不用问网站就删的，只有确知没内容的占位。
//   2. 自动补传只限从没存上过的新条：一条一条来，传之前再看一眼手机里这份还在、没变，网站回的原样对上了才删。
//      同分类同字同标签的几份新条算一组：先查组里每份的原编号，有一份已经存上就整组一起清掉，不再传。
//   3. 其他一律不动，留给「n 条待上传」，由主人点 ↻ 或自己删。
// 这里不碰网络和页面，读写都由调用方传进来，方便单独测。
const DRAFT_MAX_BYTES = 65536;
// 和网站一样只统一换行符，别的空白都算字。
const draftText = text => typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : null;
const draftBytes = text => new TextEncoder().encode(text).length;
const draftLabelsKey = labels => JSON.stringify([...labels].sort());
const draftSameLabels = (a, b) => Array.isArray(a) && Array.isArray(b) && draftLabelsKey(a) === draftLabelsKey(b);
const draftLabelValid = value => typeof value === 'string' && value.isWellFormed() && value === value.trim().normalize('NFC') &&
  [...value].length >= 1 && [...value].length <= 32 && !/[\u0000-\u001f\u007f]/.test(value);
// 和网站一样：最多 202 个（含「生活」「工作」），不重复。
const draftLabelsUsable = labels => Array.isArray(labels) && labels.length <= 202 && labels.every(draftLabelValid) &&
  new Set(labels).size === labels.length;
// 这份备份的标签要不要和网站核对：新条的标签、改过没发的、点发送时带着的，都要一模一样才算存上。
const draftLabelsMatter = row => row.version === 0 || row.dirty === true || Array.isArray(row.pending?.labels);
const draftLabelsOk = (row, entry) => !draftLabelsMatter(row) ||
  row.labelKnown === true && entry?.labels_version === 3 && draftSameLabels(row.labels, entry.labels);
// 主人确实改了标签（字没动、只改了标签；或点发送时带着标签）：替换网站上那条时标签才一起传，
// 别拿可能不全、可能是旧的标签盖掉网站上的。
const draftLabelsEdited = row => row.labelKnown === true && draftLabelsUsable(row.labels) &&
  (Array.isArray(row.pending?.labels) ? draftSameLabels(row.pending.labels, row.labels) :
    row.dirty === true && draftText(row.draft) === draftText(row.serverText ?? ''));
// 一份备份里要保住的字：手机里最后的字；点发送后又改过的，发送时那版也算一份。空的也算一版（清空了也是改动）。
function draftVersions(row) {
  const draft = draftText(row.draft) ?? '', sent = row.pending?.kind === 'put' ? draftText(row.pending.text) : null;
  return sent !== null && sent !== draft ? [{tag: 'draft', text: draft}, {tag: 'sent', text: sent}] : [{tag: 'draft', text: draft}];
}
export const retainedDraftVersions = row => draftVersions(row);
// 确知没有内容的占位（比如旧版读失败留下的空草稿）：没改过、没待提交（包括清空）、没字、没选过标签。只有它不用问网站就删。
const draftPlaceholder = row => row.dirty !== true && !row.pending && !(draftText(row.draft) ?? '').trim() && !row.label &&
  !(Array.isArray(row.labels) && row.labels.length);
// 「简单的新条」：从没存上过、只有一版、有字、标签清楚、不归离线队列管。只有它会自动补传；
// 同分类同字同标签的几份（不同编号）算一组，互相能作证。
const draftSimpleNew = row => row?.kind === 'note_entry' && row.version === 0 && !row.localBacked && !row.localQueued &&
  row.labelKnown === true && draftLabelsUsable(row.labels) && draftVersions(row).length === 1 && Boolean(draftText(row.draft)?.trim());
const draftTwinKey = row => JSON.stringify([row.category, draftText(row.draft), draftLabelsKey(row.labels)]);
const draftUnreachable = error => error?.name === 'AbortError' || error?.code === 'NETWORK_UNAVAILABLE' || error?.notFromSite === true ||
  !(error?.status >= 400) || error.status === 408 || error.status === 429 || error.status >= 500;
function draftFailure(error) {
  if (error?.status === 413) return {reason: 'large'};
  if ([401, 403].includes(error?.status)) return {reason: 'readonly'};
  if (error?.code === 'NOTES_TODAY_ONLY') return {reason: 'later'};
  if (draftUnreachable(error)) return {reason: 'offline'};
  return {reason: 'failed', message: typeof error?.message === 'string' ? error.message : ''};
}
// 网站说「没有这条」和「一时连不上」要分开：前者才可能补传，后者什么都不动。
async function tryDraftRequest(work) {
  try { return {value: await work()}; }
  catch (error) { return error?.status === 404 ? {missing: true} : {error, ...draftFailure(error)}; }
}
// 「另存一条」用的编号由这份备份和是哪一版算出来：重试几次都是同一条，网站不会多出重复的。
export async function copyId(record, tag = 'draft') {
  const source = JSON.stringify(['haoduoyu-draft-copy', record.key, record.write_id ?? '', record.saved_at ?? 0, tag]);
  const hex = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const variant = (8 + parseInt(hex[16], 16) % 4).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
// 发送那一下其实存上了（网站上正好是那一版、那几个字），后来又接着写的：接在那一版后面。
function draftBaseVersion(row, server) {
  const put = row.pending?.kind === 'put' ? row.pending : null;
  if (put && Number.isSafeInteger(put.version) && server.version === put.version + 1 &&
      draftText(server.text) === draftText(put.text)) return server.version;
  return Number.isSafeInteger(row.version) ? row.version : -1;
}
export const draftGroupKey = row => row.kind === 'legacy' ? 'legacy:' + row.category + ':' + row.date : 'note:' + row.id;
function createDraftRun(io) {
  const days = new Map(), dayKey = (category, date) => category + '|' + date, twins = new Map();
  for (const record of io.records || []) {
    if (!draftSimpleNew(record?.data)) continue;
    const sign = draftTwinKey(record.data);
    twins.set(sign, [...twins.get(sign) || [], record]);
  }
  // 同一天的列表一轮只读一遍；这一轮传上去的也记进去，同样的字不会再传第二份。
  const day = (category, date) => {
    if (!days.has(dayKey(category, date))) days.set(dayKey(category, date), tryDraftRequest(() => io.readDay(category, date)));
    return days.get(dayKey(category, date));
  };
  async function remember(value) {
    const list = days.has(dayKey(value.category, value.date)) ? await days.get(dayKey(value.category, value.date)) : null;
    if (list?.value) list.value = {...list.value, entries: [...(list.value.entries || []).filter(entry => entry?.id !== value.id), value]};
  }
  // tried：这一轮试过的字（分类、全文、标签）：前一份没传成或不知道传没传成，同样的另一份这轮先不传，下次再看。
  // done：这一轮已经删掉的几份，后面不再看。
  return {io, day, remember, twins, tried: new Set(), done: new Set(), statuses: new Map(), uploaded: [], dropped: 0};
}
// 按编号再读一次核实：没删、字一模一样、要紧的标签一样、分类一样（给了日期的话日期也一样）。读不到返回 null。
async function draftVerify(run, row, version, id, date) {
  const got = await tryDraftRequest(() => run.io.readEntry(id)), value = got.value;
  if (got.error) return null;
  return Boolean(value && value.id === id && value.deleted !== true && draftText(value.text) === version.text &&
    draftLabelsOk(row, value) && value.category === row.category && (!date || value.date === date));
}
// 这一版的字网站上有没有；有就返回核实它的那个编号，读不到返回 null。先看同一条（以按编号刚读到的为准，列表里的旧样子不算），
// 再看同一天同分类的别的条（新条还看今天，补传都传到今天），新条再看同一组新条的原编号；别的编号都按编号再读一次核实。
async function draftOnSite(run, row, version, server) {
  if (server && server.deleted !== true && draftText(server.text) === version.text && draftLabelsOk(row, server)) return row.id;
  if (!version.text.trim()) return false;
  const others = new Map();
  for (const date of new Set(row.version === 0 ? [row.date, run.io.today] : [row.date])) {
    const list = await run.day(row.category, date);
    if (list.missing) continue;
    if (!list.value) return null;
    for (const entry of list.value.entries || []) {
      if (entry?.id !== row.id && entry?.deleted !== true && draftText(entry?.text) === version.text && draftLabelsOk(row, entry) &&
        !others.has(entry.id)) others.set(entry.id, date);
    }
  }
  if (draftSimpleNew(row)) {
    for (const twin of run.twins.get(draftTwinKey(row)) || []) if (twin.data.id !== row.id && !others.has(twin.data.id)) others.set(twin.data.id, '');
  }
  for (const [id, date] of others) {
    const found = await draftVerify(run, row, version, id, date);
    if (found !== false) return found ? id : null;
  }
  return false;
}
async function draftQueueBusy(io, id) {
  try { return await io.queueBusy(id); } catch { return true; }
}
// 一份备份现在什么情况：drop 表示每一版网站上都有了（by 是核实它的编号）；否则给出留着的原因、还没存上的几版（open）、能不能自动补传。
async function assessDraft(run, record, entry) {
  const row = record.data;
  if (draftPlaceholder(row)) return {drop: true};
  if (entry.error) return {reason: entry.reason, message: entry.message};
  const server = entry.value, open = [];
  let by = '';
  for (const version of draftVersions(row)) {
    const found = await draftOnSite(run, row, version, server);
    if (found === null) return {reason: 'offline'};
    if (found) by = found; else open.push(version);
  }
  if (!open.length) return {drop: true, by};
  // 删光了的字不用另存：另存的只有还有字的那几版。
  const solid = open.filter(version => version.text.trim());
  const verdict = reason => ({reason, open: open.map(version => version.tag), versions: solid, server});
  if (!solid.length) return verdict('empty');
  if (solid.length > 1) return verdict('twoVersions');
  const [version] = solid;
  if (version.tag === 'sent') return verdict('sent');
  if (draftBytes(version.text) > DRAFT_MAX_BYTES) return verdict('large');
  if ((row.localQueued || row.localBacked) && await draftQueueBusy(run.io, row.id)) return verdict('queued');
  if (!server) return row.version === 0 ? {...verdict('new'), auto: draftSimpleNew(row)} : verdict('missing');
  if (server.deleted) return verdict('deleted');
  if (!server.can_edit) return verdict('readonly');
  const sameBase = server.version === draftBaseVersion(row, server);
  if (draftText(server.text) === version.text) return verdict(sameBase && draftLabelsEdited(row) ? 'edited' : 'labels');
  return verdict(sameBase ? 'edited' : 'changed');
}
const draftStatus = verdict => ({reason: verdict.reason, ...(verdict.message ? {message: verdict.message} : {}),
  ...(verdict.open ? {open: verdict.open} : {})});
const draftSavedAs = (value, id, body) => value?.id === id && value.version === body.version + 1 && value.deleted !== true &&
  draftText(value.text) === body.text && value.labels_version === 3 && (!body.labels || draftSameLabels(value.labels, body.labels));
// 传一笔。撞上别处刚写的（409）：重读原编号，一模一样才算存上；不一样就留给主人，不会自动改成另存。
async function draftPutChecked(io, id, body, matches, conflict = 'changed') {
  const result = await tryDraftRequest(() => io.put(id, body)), error = result.error;
  if (result.value) {
    return draftSavedAs(result.value, id, body) ? {value: result.value} : {reason: 'failed', message: '网站回的内容对不上，留着下次再核对。'};
  }
  if (error?.status === 409 && error.code === 'NOTE_ENTRY_DELETED') return {reason: 'deleted'};
  if (error?.status === 409 && (!error.code || ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT'].includes(error.code))) {
    const again = await tryDraftRequest(() => io.readEntry(id));
    if (again.value) return again.value.deleted !== true && matches(again.value) ? {value: again.value, already: true} : {reason: conflict};
    return again.missing ? {reason: conflict} : {reason: again.reason, message: again.message};
  }
  return result.missing ? {reason: 'failed', message: ''} : {reason: result.reason, message: result.message};
}
const draftLabelBody = row => row.kind === 'note_entry' && row.labelKnown === true && draftLabelsUsable(row.labels) ? {labels: [...row.labels]} : {};
const draftMatches = body => value => draftText(value.text) === body.text && (!body.labels || draftSameLabels(value.labels, body.labels));
// 新条：按原编号存到今天（网站只收当天新建的）。
function draftCreate(io, row, version) {
  const body = {version: 0, save_id: io.uuid(), category: row.category, date: io.today, text: version.text, ...draftLabelBody(row)};
  return draftPutChecked(io, row.id, body, draftMatches(body));
}
// 改过没发、网站还停在起笔那一版：替换。标签只在主人确实改过时才带；没带的标签要是对不上，字存上了也照样留着。
async function draftReplace(io, row, server, version) {
  const body = {version: server.version, save_id: io.uuid(), category: server.category, date: server.date, text: version.text,
    ...(draftLabelsEdited(row) ? {labels: [...row.labels]} : {})};
  const result = await draftPutChecked(io, row.id, body, value => draftMatches(body)(value) && draftLabelsOk(row, value));
  return result.value && !draftLabelsOk(row, result.value) ? {...result, keep: {reason: 'labels', open: ['draft']}} : result;
}
// 另存成今天的一条：不碰网站上原来那条。
async function draftCopy(io, record, version) {
  const row = record.data, id = await copyId(record, version.tag);
  const body = {version: 0, save_id: io.uuid(), category: row.category, date: io.today, text: version.text, ...draftLabelBody(row)};
  const existing = await tryDraftRequest(() => io.readEntry(id));
  if (existing.value) {
    return existing.value.deleted !== true && draftMatches(body)(existing.value) ?
      {value: existing.value, already: true} : {reason: 'failed', message: '另存的那条对不上，请看一眼网站上今天的记录。'};
  }
  if (!existing.missing) return {reason: existing.reason, message: existing.message};
  return draftPutChecked(io, id, body, draftMatches(body), 'failed');
}
// 删掉已经核实在网站上的几份，每份都在它那一条的锁里删（和主人手动删、重传互斥；held 是已经拿着的那把）。
// 同一组新条一起删：先删靠别的编号核实的，核实所用编号（by）的那几份最后删——中途被打断，剩下的下次还能按编号查到。
async function draftDropConfirmed(run, records, by = '', held = '') {
  const {io} = run, list = new Map(records.map(record => [record.key, record]));
  for (const record of records) {
    if (!draftSimpleNew(record.data)) continue;
    for (const twin of run.twins.get(draftTwinKey(record.data)) || []) if (!list.has(twin.key) && !io.busy(twin.data.id)) list.set(twin.key, twin);
  }
  for (const each of [...list.values()].sort((a, b) => (a.data.id === by) - (b.data.id === by))) {
    if (!io.active()) return;
    if (run.done.has(each.key)) continue;
    const key = draftGroupKey(each.data), drop = async () => io.active() ? io.drop([each]) : 0;
    const removed = await (key === held ? drop() : io.lock(key, drop));
    if (removed) { run.done.add(each.key); run.statuses.delete(each.key); run.dropped += removed; }
  }
}
// 一条碎碎念（同一个编号）的几份备份，新的在前，一份一份看。
async function settleDraftNote(run, key, records) {
  const {io} = run, id = records[0].data.id;
  let entry = null;
  for (const record of records) {
    if (!io.active()) return;
    if (run.done.has(record.key)) continue;
    // 确知没内容的占位不用问网站。
    if (!entry && !draftPlaceholder(record.data)) entry = await tryDraftRequest(() => io.readEntry(id));
    const verdict = await assessDraft(run, record, entry);
    if (verdict.drop) { await draftDropConfirmed(run, [record], verdict.by); continue; }
    if (!verdict.auto) { run.statuses.set(record.key, draftStatus(verdict)); continue; }
    const sign = draftTwinKey(record.data);
    if (run.tried.has(sign)) { run.statuses.set(record.key, draftStatus({...verdict, reason: 'later'})); continue; }
    run.tried.add(sign);
    // 传之前再看一眼：主人刚在这里删了这份，或它变过，就不传了。传成了在锁里接着删，主人这时点删除会等这里做完。
    const result = await io.lock(key, async () => {
      if (!io.active() || !await io.current([record])) return {gone: true};
      const done = await draftCreate(io, record.data, verdict.versions[0]);
      if (done.value) await draftDropConfirmed(run, [record], id, key);
      return done;
    });
    if (result.gone) continue;
    if (!result.value) { run.statuses.set(record.key, draftStatus({...verdict, ...result})); continue; }
    entry = {value: result.value};
    await run.remember(result.value);
    run.uploaded.push({id, category: result.value.category, date: result.value.date});
  }
}
function assessLegacy(record, legacy, text) {
  if (draftPlaceholder(record.data)) return {drop: true};
  const open = draftVersions(record.data).filter(version => version.text !== text);
  if (!open.length) return {drop: true};
  if (legacy.error) return {reason: legacy.reason, message: legacy.message};
  const solid = open.filter(version => version.text.trim());
  return {reason: solid.length ? 'legacy' : 'empty', open: open.map(version => version.tag), versions: solid};
}
async function readLegacyText(io, category, date) {
  const legacy = await tryDraftRequest(() => io.readLegacy(category, date));
  return [legacy, legacy.value && legacy.value.deleted !== true ? draftText(legacy.value.text) : null];
}
// 旧格式的逐日碎碎念只读，没法补传：每一版都和网站那天的原文一模一样才删，否则留给主人。
async function settleDraftLegacy(run, records) {
  const {io} = run, {category, date} = records[0].data;
  let site = null;
  for (const record of records) {
    if (!io.active()) return;
    if (!site && !draftPlaceholder(record.data)) site = await readLegacyText(io, category, date);
    const verdict = assessLegacy(record, ...site || [{}, null]);
    if (verdict.drop) await draftDropConfirmed(run, [record]);
    else run.statuses.set(record.key, draftStatus(verdict));
  }
}
// 按编号（旧格式按分类和日期）分组，组里新的在前；组按编号排好，一轮从头走到尾，每组只看一次。
export function groupRetainedDrafts(records) {
  const groups = new Map();
  for (const record of [...records].sort((a, b) => (b.saved_at || 0) - (a.saved_at || 0))) {
    const row = record?.data;
    if (!row || !['note_entry', 'legacy'].includes(row.kind)) continue;
    const key = draftGroupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return [...groups].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, list]) => ({key, records: list}));
}
// 「待上传」里一行一份：同一条、同样的字（连点发送时那版）、同样的标签的几份副本算一行，删和传都一起。
export function displayRetainedDrafts(records) {
  const groups = new Map();
  const order = (a, b) => String(b.data?.date).localeCompare(String(a.data?.date)) || (b.saved_at || 0) - (a.saved_at || 0);
  for (const record of [...records].sort(order)) {
    const row = record.data;
    if (!row || !['note_entry', 'legacy'].includes(row.kind)) continue;
    const key = JSON.stringify([draftGroupKey(row), draftVersions(row).map(version => [version.tag, version.text]),
      row.labelKnown === true && Array.isArray(row.labels) ? [...row.labels].sort() : null]);
    if (!groups.has(key)) groups.set(key, {key, lock: draftGroupKey(row), row, records: []});
    groups.get(key).records.push(record);
  }
  return [...groups.values()];
}
const draftIo = io => ({uuid: () => crypto.randomUUID(), busy: () => false, queueBusy: async () => false, active: () => true,
  current: async () => true, lock: (key, work) => work(), ...io});
/**
 * records：早就关掉的页面留下的备份（↻ 时也传全部，用来找同一组新条）；busy(id)：这条有开着的页面在写，先不动。
 * 读写：readEntry(id)、readDay(category, date)、readLegacy(category, date)、queueBusy(id)、put(id, body)、drop(records)；
 * current(records)：手机里这几份还在、没变；lock(key, work)：同一条一次只做一件事（和主人手动删、重传互斥）。
 * 返回每份没处理掉的原因（statuses，按 key）、传上去的条目、删掉了几份。
 */
export async function cleanRetainedDrafts(options) {
  const io = draftIo(options), run = createDraftRun(io);
  for (const {key, records} of groupRetainedDrafts(io.records)) {
    if (!io.active()) break;
    const row = records[0].data;
    if (row.kind === 'note_entry' && io.busy(row.id)) {
      for (const record of records) run.statuses.set(record.key, {reason: 'inUse'});
      continue;
    }
    await (row.kind === 'legacy' ? settleDraftLegacy(run, records) : settleDraftNote(run, key, records));
  }
  return {statuses: run.statuses, uploaded: run.uploaded, dropped: run.dropped};
}
const draftTransient = new Set(['offline', 'later', 'failed', 'readonly']);
// 「↻」能做的事：新条存成今天的一条、改过没发的替换网站上那条、其余另存成今天的（不盖网站上的）。
const draftAction = reason => ({new: 'create', edited: 'replace', changed: 'copy', deleted: 'copy', missing: 'copy', legacy: 'copy',
  twoVersions: 'copy', sent: 'copy'})[reason] || '';
/**
 * 主人点「↻」：records 是「待上传」里的一行，expected 是主人看到的原因。先照常看一遍网站现在的样子：
 * 网站上都有了就删；要做的事和主人看到的不一样（网站上刚变过）就先不动，换上新的原因让主人再看一眼。
 * 原因本来是「连不上」之类、现在是没存上过的新条，就照自动补传的做法存上。
 */
export async function retryRetainedDraft(options, records, expected = '') {
  const io = draftIo(options), run = createDraftRun(io), record = records[0], row = record.data, key = draftGroupKey(row);
  const outcome = {statuses: new Map(), uploaded: [], dropped: 0, changed: false};
  const keep = status => { for (const each of records) outcome.statuses.set(each.key, status); };
  const verdict = row.kind === 'legacy' ? assessLegacy(record, ...await readLegacyText(io, row.category, row.date)) :
    await assessDraft(run, record, await tryDraftRequest(() => io.readEntry(row.id)));
  if (!io.active()) return outcome;
  if (verdict.drop) { await draftDropConfirmed(run, records, verdict.by); outcome.dropped = run.dropped; return outcome; }
  const action = draftAction(verdict.reason), promised = draftAction(expected);
  if (!action || action !== promised && !(action === 'create' && !promised)) {
    // 连不上之类不算「网站上变了」，只是这次没做成。
    keep(draftStatus(verdict)); outcome.changed = verdict.reason !== expected && !draftTransient.has(verdict.reason); return outcome;
  }
  const saved = [];
  const result = await io.lock(key, async () => {
    if (!io.active() || !await io.current(records)) return {gone: true};
    let done;
    if (action === 'create') done = await draftCreate(io, row, verdict.versions[0]);
    else if (action === 'replace') done = await draftReplace(io, row, verdict.server, verdict.versions[0]);
    else for (const version of verdict.versions) { done = await draftCopy(io, record, version); if (!done.value) break; saved.push(done.value); }
    if (done.value && action !== 'copy') saved.push(done.value);
    // 全都存上了才删手机里这份；替换后标签对不上的（keep），字虽然存上了也照样留着。
    if (done.value && !done.keep) await draftDropConfirmed(run, records, action === 'copy' ? '' : row.id, key);
    return done;
  });
  if (result.gone) return outcome;
  outcome.dropped = run.dropped;
  outcome.uploaded = saved.map(value => ({id: value.id, category: value.category, date: value.date}));
  if (!result.value || result.keep) keep(draftStatus({...verdict, ...result.keep || result}));
  return outcome;
}
