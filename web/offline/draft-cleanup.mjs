// 「本机保留草稿」的后台清理：只看早就关掉的页面留下的备份，正开着的页面（包括这一页）的草稿归它自己管。
//   网站上已经有这些字（同一条里有，或同一天别的条里原样有）→ 删掉手机里这份；
//   网站上没有 → 传上去，网站回了原样才删；
//   传不了、拿不准 → 一份不删，留给「n 条待上传」，由主人重试或自己删。
// 这里不碰网络和页面，读写都由调用方传进来，方便单独测。
const DRAFT_MAX_BYTES = 65536;
const squeezeDraft = text => typeof text === 'string' ? text.normalize('NFC').replace(/\s+/gu, '') : '';
// 空白不算内容；part 的字原样出现在 whole 里，就算网站上已经有了。
export const coveredBy = (whole, part) => !squeezeDraft(part) || typeof whole === 'string' && squeezeDraft(whole).includes(squeezeDraft(part));
const plainDraft = text => text.replace(/\r\n?/g, '\n');
const draftBytes = text => new TextEncoder().encode(text).length;
const labelsKey = labels => JSON.stringify([...labels].sort());
const draftLabelValid = value => typeof value === 'string' && value.isWellFormed() && value === value.trim().normalize('NFC') &&
  [...value].length >= 1 && [...value].length <= 32 && !/[\u0000-\u001f\u007f]/.test(value);
const draftLabelsUsable = labels => Array.isArray(labels) && labels.length <= 200 && labels.every(draftLabelValid) && new Set(labels).size === labels.length;
const draftUnreachable = error => error?.name === 'AbortError' || error?.code === 'NETWORK_UNAVAILABLE' || error?.notFromSite === true ||
  !(error?.status >= 400) || error.status === 408 || error.status === 429 || error.status >= 500;
// 网站说「没有这条」和「一时连不上」要分开：前者才可以补传，后者什么都不动。
async function tryDraftRequest(work) {
  try { return {value: await work()}; }
  catch (error) {
    if (error?.status === 404) return {missing: true};
    return {error, reason: [401, 403].includes(error?.status) ? 'readonly' : draftUnreachable(error) ? 'offline' : 'failed'};
  }
}
function draftFailure(error) {
  if (error?.status === 413) return {reason: 'large'};
  if (error?.status === 409 && error.code === 'NOTE_ENTRY_DELETED') return {reason: 'deleted'};
  if (error?.status === 409 && (!error.code || ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT'].includes(error.code))) return {reason: 'changed'};
  if ([401, 403].includes(error?.status)) return {reason: 'readonly'};
  if (draftUnreachable(error)) return {reason: 'offline'};
  return {reason: 'failed', message: typeof error?.message === 'string' ? error.message : ''};
}
// 「另存一条」用的编号由这份备份本身算出来：重试几次都是同一条，网站不会多出重复的。
export async function copyId(record) {
  const source = JSON.stringify(['haoduoyu-draft-copy', record.key, record.write_id ?? '', record.saved_at ?? 0]);
  const hex = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const variant = (8 + parseInt(hex[16], 16) % 4).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
// 发送那一下其实存上了（网站上正好是那一版、那几个字），后来又接着写的：接在那一版后面。
function draftBaseVersion(row, server) {
  const put = row.pending?.kind === 'put' ? row.pending : null;
  if (put && Number.isSafeInteger(put.version) && server.version === put.version + 1 && server.text === put.text) return server.version;
  return Number.isSafeInteger(row.version) ? row.version : -1;
}
const draftSavedAs = (value, id, version, text) => value?.id === id && value.version === version && value.text === text &&
  value.deleted !== true && value.labels_version === 3;
function newDraftBody(row, io) {
  return {version: 0, save_id: io.uuid(), category: row.category, date: io.today, text: plainDraft(row.draft),
    ...(row.kind === 'note_entry' && row.labelKnown === true && draftLabelsUsable(row.labels) ? {labels: [...row.labels]} : {})};
}
async function uploadDraft(io, id, body) {
  const result = await tryDraftRequest(() => io.put(id, body));
  if (result.value && draftSavedAs(result.value, id, body.version + 1, body.text)) return {value: result.value};
  if (result.value) return {reason: 'failed', message: '网站回的内容对不上，留着下次再核对。'};
  return draftFailure(result.error || Object.assign(new Error(''), {status: 404}));
}
function createDraftRun(io) {
  const statuses = new Map(), uploaded = [], drops = [], days = new Map();
  const keep = (records, status) => { for (const record of records) statuses.set(record.key, status); };
  // 同一天的列表一次运行只读一遍。
  const day = (category, date) => {
    const key = category + '|' + date;
    if (!days.has(key)) days.set(key, tryDraftRequest(() => io.readDay(category, date)));
    return days.get(key);
  };
  async function dayHas(row, dates) {
    for (const date of [...new Set(dates)]) {
      const list = await day(row.category, date);
      if (!list.value) return list.missing ? false : null;
      if ((list.value.entries || []).some(entry => entry?.id !== row.id && entry?.deleted !== true && coveredBy(entry?.text, row.draft))) return true;
    }
    return false;
  }
  return {io, statuses, uploaded, drops, keep, dayHas};
}
const draftLabelsChanged = (row, server) => row.labelKnown === true && draftLabelsUsable(row.labels) &&
  labelsKey(row.labels) !== labelsKey(server.labels || []);
// 主人点过发送、网站还停在发送时那一版：这一下没传到，补完它（删过字的也照传）。
const draftSentAgainst = (row, server) => row.pending?.kind === 'put' && row.pending.version === server.version &&
  typeof row.pending.text === 'string' && plainDraft(row.pending.text) === plainDraft(row.draft);
// 网站上已有这一条时怎么办。返回 'drop' / 'upload' / 不处理的原因。
// 只有网站上那条还停在这份草稿起笔时的版本，才可能往上传；而且只在「只多不少」或主人点过发送时自动传，
// 其余删过字、改过字的不自动替换网站上的原文（主人点 ↻ 才替换）。
function draftAgainstServer(row, server, replace) {
  const sameBase = !server.deleted && server.can_edit && server.version === draftBaseVersion(row, server);
  if (sameBase && plainDraft(row.draft) === server.text) return draftLabelsChanged(row, server) ? 'upload' : 'drop';
  if (sameBase && draftSentAgainst(row, server)) return 'upload';
  if (coveredBy(server.text, row.draft)) return 'drop';
  if (sameBase && (replace || coveredBy(row.draft, server.text))) return 'upload';
  return server.deleted ? 'deleted' : !server.can_edit ? 'readonly' : sameBase ? 'edited' : 'changed';
}
async function draftQueueBusy(io, id) {
  try { return await io.queueBusy(id); } catch { return true; }
}
// 一条碎碎念（同一个编号）的几份备份，新的在前。
async function settleDraftNote(run, records) {
  const {io, keep, drops, uploaded} = run, id = records[0].data.id;
  const quick = records.filter(record => io.confirmed.has(record.key) || !squeezeDraft(record.data.draft));
  drops.push(...quick);
  const rest = records.filter(record => !quick.includes(record));
  if (!rest.length) return;
  let entry = await tryDraftRequest(() => io.readEntry(id));
  if (!io.active()) return;
  if (entry.error) return keep(rest, {reason: entry.reason, message: entry.reason === 'failed' ? entry.error?.message : ''});
  for (const record of rest) {
    const row = record.data, server = entry.value;
    const verdict = server ? draftAgainstServer(row, server, io.replace) : row.version > 0 ? 'missing' : 'upload';
    if (verdict === 'drop') { drops.push(record); continue; }
    // 断网时记进离线队列的修改，队列还没发完：等队列，别另传一遍。
    if ((row.localQueued || row.localBacked) && await draftQueueBusy(io, id)) { keep([record], {reason: 'queued'}); continue; }
    if (verdict !== 'upload') { keep([record], {reason: verdict}); continue; }
    if (draftBytes(row.draft) > DRAFT_MAX_BYTES) { keep([record], {reason: 'large'}); continue; }
    if (!server) {
      const found = await run.dayHas(row, [row.date, io.today]);
      if (found) { drops.push(record); continue; }
      if (found === null) { keep([record], {reason: 'offline'}); continue; }
    }
    if (!io.active()) return;
    const body = server ? {version: server.version, save_id: io.uuid(), category: server.category, date: server.date, text: plainDraft(row.draft),
      ...(draftLabelsChanged(row, server) ? {labels: [...row.labels]} : {})} : newDraftBody(row, io);
    const result = await uploadDraft(io, id, body);
    if (!result.value) { keep([record], result); continue; }
    entry = {value: result.value}; drops.push(record);
    uploaded.push({id, category: result.value.category, date: result.value.date});
  }
}
// 旧格式的逐日碎碎念只读，没法补传：网站那天的原文或当天的条目里有这些字就删，没有就留给主人。
async function settleDraftLegacy(run, records) {
  const {io, keep, drops} = run, {category, date} = records[0].data;
  const quick = records.filter(record => !squeezeDraft(record.data.draft));
  drops.push(...quick);
  const rest = records.filter(record => !quick.includes(record));
  if (!rest.length) return;
  const legacy = await tryDraftRequest(() => io.readLegacy(category, date));
  if (!io.active()) return;
  if (legacy.error) return keep(rest, {reason: legacy.reason});
  for (const record of rest) {
    if (legacy.value && legacy.value.deleted !== true && coveredBy(legacy.value.text, record.data.draft)) { drops.push(record); continue; }
    const found = await run.dayHas({...record.data, id: ''}, [date]);
    if (found) drops.push(record); else keep([record], {reason: found === null ? 'offline' : 'legacy'});
  }
}
export function groupRetainedDrafts(records) {
  const groups = new Map();
  for (const record of [...records].sort((a, b) => (b.saved_at || 0) - (a.saved_at || 0))) {
    const row = record?.data;
    if (!row || !['note_entry', 'legacy'].includes(row.kind)) continue;
    const key = row.kind === 'legacy' ? 'legacy:' + row.category + ':' + row.date : 'note:' + row.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return [...groups.values()];
}
/**
 * records：早就关掉的页面留下的备份；confirmed：已核实存上的那几份的 key；busy(id)：这条正有人在写，先不动。
 * 读写：readEntry(id)、readDay(category, date)、readLegacy(category, date)、queueBusy(id)、put(id, body)、drop(records)。
 * 返回每份没处理掉的原因（statuses，按 key），传上去的条目，和还有没看完的（more）。
 */
export async function cleanRetainedDrafts(io) {
  const run = createDraftRun({uuid: () => crypto.randomUUID(), confirmed: new Set(), busy: () => false,
    queueBusy: async () => false, active: () => true, limit: 40, workers: 3, ...io});
  const groups = groupRetainedDrafts(io.records), queue = groups.slice(0, run.io.limit);
  let next = 0;
  await Promise.all(Array.from({length: Math.min(run.io.workers, queue.length)}, async () => {
    while (run.io.active() && next < queue.length) {
      const records = queue[next++];
      if (records[0].data.kind === 'note_entry' && run.io.busy(records[0].data.id)) continue;
      await (records[0].data.kind === 'legacy' ? settleDraftLegacy(run, records) : settleDraftNote(run, records));
    }
  }));
  const dropped = run.io.active() && run.drops.length ? await run.io.drop(run.drops) : 0;
  return {statuses: run.statuses, uploaded: run.uploaded, dropped, more: groups.length > queue.length};
}
/**
 * 主人点「↻」：先照常再看一遍，手机上改过没发的这版直接替换网站上那条；
 * 网站上那条后来改过、已删、找不到，或是旧格式的，就另存成今天的一条（不覆盖网站上的）。
 */
export async function retryRetainedDraft(io, records) {
  const first = await cleanRetainedDrafts({...io, records, limit: 1, workers: 1, busy: () => false, replace: true});
  const left = records.filter(record => first.statuses.has(record.key));
  const reason = left.length ? first.statuses.get(left[0].key).reason : '';
  if (!left.length || !['changed', 'deleted', 'missing', 'legacy'].includes(reason) || !io.active()) return first;
  const record = left[0], id = await copyId(record), statuses = new Map(first.statuses), uploaded = [...first.uploaded];
  const existing = await tryDraftRequest(() => io.readEntry(id));
  let result;
  if (existing.value) result = coveredBy(existing.value.text, record.data.draft) ? {value: existing.value} : {reason: 'failed', message: '另存的那条对不上。'};
  else if (existing.missing) result = await uploadDraft(io, id, newDraftBody(record.data, {uuid: io.uuid || (() => crypto.randomUUID()), today: io.today}));
  else result = {reason: existing.reason};
  if (!result.value) { for (const each of left) statuses.set(each.key, result); return {...first, statuses}; }
  // 同一份字的几份副本一起清掉；别的字（同一条的更早版本）照旧留着。
  const same = left.filter(each => each.data.draft === record.data.draft);
  const dropped = io.active() ? await io.drop(same) : 0;
  for (const each of same) statuses.delete(each.key);
  if (!existing.value) uploaded.push({id, category: result.value.category, date: result.value.date});
  return {statuses, uploaded, dropped: first.dropped + dropped, more: false};
}
