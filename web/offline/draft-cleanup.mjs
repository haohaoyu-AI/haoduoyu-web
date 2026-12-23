// 「本机保留草稿」的后台清理：只看早就关掉的页面留下的备份，正开着的页面（包括这一页）的草稿归它自己管。
// 宁可多留给主人看，也不替主人做主。每份备份只看它自己，规矩只有三条：
//   1. 按它自己的编号（旧格式按分类和日期）单独、现读一次网站：网站上这一条在、没删、字一模一样（只统一换行符）、
//      要紧的标签也一样，才删手机里这份；点发送后又改过字的，两版都得对上。不用问网站就删的，只有确知没内容的占位。
//   2. 从没存上过的新条：按它自己的编号补传（重试几次都是同一条），传之前再看一眼手机里这份还在、没变，
//      网站回的原样对上了才删。编号不同、字一样的几份各传各的：多一条主人看得见、能自己删，不丢东西。
//   3. 其他一律不动，留给「n 条待上传」，由主人点 ↻ 或自己删。
// 整轮清理和主人点的 ↻、删除由调用方用同一把锁排队，一次只做一件，这里不再加锁。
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
// 会自动补传的只有「简单的新条」：从没存上过、只有一版、有字、标签清楚、不归离线队列管。
const draftSimpleNew = row => row?.kind === 'note_entry' && row.version === 0 && !row.localBacked && !row.localQueued &&
  row.labelKnown === true && draftLabelsUsable(row.labels) && draftVersions(row).length === 1 && Boolean(draftText(row.draft)?.trim());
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
const draftGroupKey = row => row.kind === 'legacy' ? 'legacy:' + row.category + ':' + row.date : 'note:' + row.id;
// 这一版的字在不在网站上它自己那一条里（按它的编号刚读到的）：没删、字一模一样、要紧的标签一样。
const draftOnSite = (row, version, server) => Boolean(server && server.deleted !== true && draftText(server.text) === version.text &&
  draftLabelsOk(row, server));
async function draftQueueBusy(io, id) {
  try { return await io.queueBusy(id); } catch { return true; }
}
// 一份备份对照网站上它自己那一条（entry：按编号刚读到的）：drop 表示每一版都在了；
// 否则给出留着的原因、还没存上的几版（open）、能不能自动补传（auto）。
async function assessDraft(io, record, entry) {
  const row = record.data;
  if (entry.error) return {reason: entry.reason, message: entry.message};
  const server = entry.value, open = draftVersions(row).filter(version => !draftOnSite(row, version, server));
  if (!open.length) return {drop: true};
  // 删光了的字不用另存：另存的只有还有字的那几版。
  const solid = open.filter(version => version.text.trim());
  const verdict = reason => ({reason, open: open.map(version => version.tag), versions: solid, server});
  if (!solid.length) return verdict('empty');
  if (solid.length > 1) return verdict('twoVersions');
  const [version] = solid;
  if (version.tag === 'sent') return verdict('sent');
  if (draftBytes(version.text) > DRAFT_MAX_BYTES) return verdict('large');
  if ((row.localQueued || row.localBacked) && await draftQueueBusy(io, row.id)) return verdict('queued');
  if (!server) return row.version === 0 ? {...verdict('new'), auto: draftSimpleNew(row)} : verdict('missing');
  if (server.deleted) return verdict('deleted');
  if (!server.can_edit) return verdict('readonly');
  const sameBase = server.version === draftBaseVersion(row, server);
  if (draftText(server.text) === version.text) return verdict(sameBase && draftLabelsEdited(row) ? 'edited' : 'labels');
  return verdict(sameBase ? 'edited' : 'changed');
}
// 旧格式的逐日碎碎念只读，没法补传：每一版都和网站那天的原文一模一样才删，否则留给主人。
function assessLegacy(record, legacy, text) {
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
// 一份备份现在怎么办：按它自己的编号（旧格式按分类和日期）现读一次网站再定，不借别的备份、别的条、别的日子作证。
async function checkRetainedDraft(io, record) {
  const row = record.data;
  if (draftPlaceholder(row)) return {drop: true};
  if (row.kind === 'legacy') return assessLegacy(record, ...await readLegacyText(io, row.category, row.date));
  return assessDraft(io, record, await tryDraftRequest(() => io.readEntry(row.id)));
}
const draftStatus = verdict => ({reason: verdict.reason, ...(verdict.message ? {message: verdict.message} : {}),
  ...(verdict.open ? {open: verdict.open} : {})});
const draftSavedAs = (value, id, body) => value?.id === id && value.version === body.version + 1 && value.deleted !== true &&
  draftText(value.text) === body.text && value.labels_version === 3 && (!body.labels || draftSameLabels(value.labels, body.labels));
// 传一笔。撞上别处刚写的（409）：重读原编号，一模一样才算存上；不一样就留给主人，不会自动改成另存。
async function draftPutChecked(io, id, body, matches, conflict = 'changed', recordedDay) {
  const result = await tryDraftRequest(() => io.put(id, body, recordedDay)), error = result.error;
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
  return draftPutChecked(io, row.id, body, draftMatches(body),'changed',row.date||'unknown');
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
  return draftPutChecked(io, id, body, draftMatches(body), 'failed',row.date||'unknown');
}
const draftDrop = async (io, records) => io.active() ? io.drop(records) : 0;
// ↻ 只存上了有字的那一版：手机里这份只留下还没确认的另一版（清空），单独一行留给主人。两版并成那一版，也不会被当成没内容的占位。
const draftOnly = (row, tag) => tag === 'sent' ? {...row, draft: draftText(row.pending.text) ?? ''} : {...row, pending: null, dirty: true};
const draftUploaded = value => ({id: value.id, category: value.category, date: value.date});
// 后台一份一份看：网站上有了就删；从没存上过的简单新条按它自己的编号补传，网站回的对上了才删；其余记下原因。
async function settleRetainedDraft(io, run, record) {
  const verdict = await checkRetainedDraft(io, record);
  if (!io.active()) return;
  if (verdict.drop) { run.dropped += await draftDrop(io, [record]); return; }
  if (!verdict.auto) { run.statuses.set(record.key, draftStatus(verdict)); return; }
  // 传之前再看一眼：手机里这份还在、没变才传（刚被删了或又变了，就不传）。
  if (!await io.current([record]) || !io.active()) return;
  const result = await draftCreate(io, record.data, verdict.versions[0]);
  if (!result.value) { run.statuses.set(record.key, draftStatus({...verdict, ...result})); return; }
  run.uploaded.push(draftUploaded(result.value));
  run.dropped += await draftDrop(io, [record]);
}
// 按编号（旧格式按分类和日期）分组，组里新的在前；组按编号排好，一轮从头走到尾，每份只看一次。
function groupRetainedDrafts(records) {
  const groups = new Map();
  for (const record of [...records].sort((a, b) => (b.saved_at || 0) - (a.saved_at || 0))) {
    const row = record?.data;
    if (!row || !['note_entry', 'legacy'].includes(row.kind)) continue;
    const key = draftGroupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return [...groups].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, list]) => list);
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
    if (!groups.has(key)) groups.set(key, {key, row, records: []});
    groups.get(key).records.push(record);
  }
  return [...groups.values()];
}
const draftIo = io => ({uuid: () => crypto.randomUUID(), busy: () => false, queueBusy: async () => false, active: () => true,
  current: async () => true, trim: async () => 0, ...io});
/**
 * records：早就关掉的页面留下的备份；busy(id)：这条有开着的页面在写，先不动。
 * 读写：readEntry(id)、readLegacy(category, date)、queueBusy(id)、put(id, body)、drop(records)、trim(records, change)；
 * current(records)：手机里这几份还在、没变；active()：身份没换。调用方拿着那把锁来调，和主人的 ↻、删除互斥。
 * 返回每份没处理掉的原因（statuses，按 key）、传上去的条目、删掉了几份。
 */
export async function cleanRetainedDrafts(options) {
  const io = draftIo(options), run = {statuses: new Map(), uploaded: [], dropped: 0};
  for (const records of groupRetainedDrafts(io.records)) {
    const row = records[0].data;
    if (row.kind === 'note_entry' && io.busy(row.id)) {
      for (const record of records) run.statuses.set(record.key, {reason: 'inUse'});
      continue;
    }
    for (const record of records) {
      if (!io.active()) return run;
      await settleRetainedDraft(io, run, record);
    }
  }
  return run;
}
const draftTransient = new Set(['offline', 'later', 'failed', 'readonly']);
// 「↻」能做的事：新条存成今天的一条、改过没发的替换网站上那条、其余另存成今天的（不盖网站上的）。
const draftAction = reason => ({new: 'create', edited: 'replace', changed: 'copy', deleted: 'copy', missing: 'copy', legacy: 'copy',
  twoVersions: 'copy', sent: 'copy'})[reason] || '';
// 「↻」做那件事：新条按原编号存、改过没发的替换、其余每一版各另存成今天的一条。saved：存上了的几条。
async function draftRetryAction(io, record, verdict, action) {
  if (action !== 'copy') {
    const done = await (action === 'create' ? draftCreate(io, record.data, verdict.versions[0]) :
      draftReplace(io, record.data, verdict.server, verdict.versions[0]));
    return {...done, saved: done.value ? [done.value] : []};
  }
  const saved = [];
  for (const version of verdict.versions) {
    const done = await draftCopy(io, record, version);
    if (!done.value) return {...done, saved};
    saved.push(done.value);
  }
  return {value: saved.at(-1), saved};
}
/**
 * 主人点「↻」：records 是「待上传」里的一行（同一条、同样的字和标签的几份），expected 是主人看到的原因。
 * 先照常一份一份按自己的编号现读网站，已经在网站上的删掉；剩下的，要做的事和主人看到的一样才做
 * （网站上刚变过就先不动，换上新的原因让主人再看一眼），传成了这几份一起删。
 * 只存上了有字的那一版、另一版是还没确认的清空：不删，手机里只留下清空那版（kept 记几份）。调用方拿着那把锁来调。
 */
export async function retryRetainedDraft(options, records, expected = '') {
  const io = draftIo(options), outcome = {statuses: new Map(), uploaded: [], dropped: 0, kept: 0, changed: false}, left = [];
  let verdict = null;
  for (const record of records) {
    const each = await checkRetainedDraft(io, record);
    if (!io.active()) return outcome;
    if (each.drop) outcome.dropped += await draftDrop(io, [record]);
    else { left.push(record); verdict ||= each; }
  }
  if (!left.length) return outcome;
  const keep = status => { for (const each of left) outcome.statuses.set(each.key, status); };
  const action = draftAction(verdict.reason), promised = draftAction(expected);
  if (!action || action !== promised && !(action === 'create' && !promised)) {
    // 连不上之类不算「网站上变了」，只是这次没做成。
    keep(draftStatus(verdict)); outcome.changed = verdict.reason !== expected && !draftTransient.has(verdict.reason); return outcome;
  }
  // 传之前再看一眼：手机里这几份还在、没变。
  if (!await io.current(left) || !io.active()) return outcome;
  const done = await draftRetryAction(io, left[0], verdict, action);
  outcome.uploaded = done.saved.map(draftUploaded);
  // 替换后标签对不上的（keep），字虽然存上了也照样留着。
  if (!done.value || done.keep) { keep(draftStatus({...verdict, ...done.keep || done})); return outcome; }
  // 每一版都存上了才删手机里这几份；没确认的清空那版留着。
  const rest = verdict.open.filter(tag => !verdict.versions.some(version => version.tag === tag));
  if (!rest.length) { outcome.dropped += await draftDrop(io, left); return outcome; }
  outcome.kept = io.active() ? await io.trim(left, row => draftOnly(row, rest[0])) : 0;
  if (outcome.kept) keep({reason: 'empty', open: ['draft']});
  return outcome;
}
