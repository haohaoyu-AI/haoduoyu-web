import {entityKey} from './db.mjs';
import {isNoteApiRow} from './notes.mjs';
import {matchesDeletedEntry} from './retained-drafts.mjs';

const fields = ['kind', 'id', 'category', 'date', 'draft', 'version', 'serverText', 'contentHash', 'label', 'labels', 'labelKnown', 'createdAt', 'updatedAt',
  'dirty', 'phase', 'pending', 'remote', 'deleted', 'localVersion', 'durableText', 'localBacked', 'localQueued', 'recoveredBaseline'];
const unresolved = row => row.dirty || row.pending || ['unknown', 'conflict', 'error', 'oversize'].includes(row.phase);
// Recovery reconstructs transient flags and property order, but must retain
// every semantic field of a pending operation before treating it as unchanged.
function samePendingOperation(original, restored) {
  if (!original || !restored) return !original && !restored;
  const fields=['kind','version','saveId','text','labels','label','expectedLabel'];
  const permitted=new Set([...fields,'uncertain','checking','retryReady']);
  if (typeof original!=='object'||typeof restored!=='object'||Array.isArray(original)||Array.isArray(restored)||
      Object.keys(original).some(key=>!permitted.has(key))||Object.keys(restored).some(key=>!permitted.has(key))||
      !['put','delete','restore'].includes(original.kind)) return false;
  return fields.every(key=>JSON.stringify(original[key]??null)===JSON.stringify(restored[key]??null));
}
function safeDraft(row) {
  if (!row || !['legacy', 'note_entry'].includes(row.kind) || !['life', 'work'].includes(row.category) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || typeof row.draft !== 'string' || row.draft.length > 262144 ||
      row.kind === 'note_entry' && !/^[a-f0-9-]{36}$/i.test(row.id)) throw new Error('本机草稿字段无效。');
  return Object.fromEntries(fields.filter(key => row[key] !== undefined).map(key => [key, structuredClone(row[key])]));
}
const noteDigest = row => digest(JSON.stringify([row.id, row.category, row.date, row.draft, [...row.labels].sort()]));
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
// Only a checked v3 PUT response or its matching operation receipt can retire an
// automatic recovery. Neither a list hit nor a queued local document is evidence.
const saveIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sameLabels = (a, b) => Array.isArray(a) && Array.isArray(b) && JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
export async function verifiedPut({operation, value, receipt}) {
  if (operation?.kind !== 'put' || !saveIdPattern.test(operation.saveId) ||
      !isNoteApiRow(value) || !value.can_edit || value.deleted || value.labels_version !== 3 ||
      value.version !== operation.version + 1 || value.text !== operation.text || value.change_seq < 1 ||
      value.save_id !== undefined && value.save_id !== operation.saveId ||
      operation.labels !== undefined && !sameLabels(value.labels, operation.labels)) return false;
  if (receipt !== null && (receipt?.found !== true || receipt.id !== value.id || receipt.version !== value.version ||
      receipt.deleted_at !== null || receipt.change_seq !== value.change_seq || receipt.content_hash !== value.content_hash ||
      receipt.save_id !== undefined && receipt.save_id !== operation.saveId ||
      receipt.labels_version !== 3 || !sameLabels(receipt.labels, value.labels))) return false;
  // Match the exact server fields and ordering used by entityHash in src/note-entries.mjs.
  const fields = ['category','change_seq','created_at','date','deleted_at','id','text','updated_at','version'];
  return value.content_hash === await digest(JSON.stringify(Object.fromEntries(fields.map(key => [key, value[key]]))));
}
// A 503 on an edit can leave the unchanged, editable base in remote after the
// receipt check. A different version or a conflict must still be recovered.
function matchesRetryBase(row, operation, value) {
  const base = row.remote;
  return isNoteApiRow(base) && base.can_edit && !base.deleted && base.id === row.id && base.category === row.category && base.date === row.date &&
    base.version === operation.version && base.version === row.version && base.text === row.serverText && base.content_hash === row.contentHash &&
    base.created_at === value.created_at && base.change_seq < value.change_seq && base.labels_version === 3 &&
    Array.isArray(base.labels) && (operation.labels !== undefined || sameLabels(base.labels, row.labels));
}
function matchesConfirmedPut({data: row, write_id}, {operation, value}) {
  if (!write_id || row?.kind !== 'note_entry' || row.id !== value.id || row.category !== value.category ||
      row.date !== value.date || row.draft !== value.text || row.labelKnown !== true || !sameLabels(row.labels, value.labels) ||
      row.label !== '' && !row.labels.includes(row.label) || row.deleted || row.localBacked || row.localQueued ||
      row.localVersion !== row.version || row.remote && !matchesRetryBase(row, operation, value) ||
      !['saving','unknown'].includes(row.phase) || !samePendingOperation(row.pending, operation)) return false;
  // A reload can see the committed version before the missing receipt arrives.
  return row.version === operation.version || row.version === value.version &&
    row.contentHash === value.content_hash && row.serverText === value.text && row.recoveredBaseline?.version === operation.version;
}
// Bind the original write to this confirmation without changing the original
// or claiming its (possibly unfinished) text was sent. Keep old stamps readable.
const sourceStamp = (actor, source) => digest(JSON.stringify([actor, source]));
const validStamp = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function putStamp(actor, row, {hash, source_stamp, ancestor_stamps}) {
  const parts = [actor, row.scope, row.key, row.write_id, row.data, hash];
  if (source_stamp !== undefined) parts.push(source_stamp);
  if (ancestor_stamps !== undefined) parts.push(ancestor_stamps);
  return digest(JSON.stringify(parts));
}
async function needsRecovery(row, actor) {
  const proof = row.confirmed_put;
  if (!proof || !validStamp(proof.hash) || proof.source_stamp !== undefined && !validStamp(proof.source_stamp) ||
      proof.ancestor_stamps !== undefined && (!proof.source_stamp || !Array.isArray(proof.ancestor_stamps) ||
        !proof.ancestor_stamps.every(validStamp))) return true;
  try { return proof.stamp !== await putStamp(actor, row, proof); }
  catch { return true; }
}
function directSource({source, operation, value, receipt}, owner) {
  const row = source?.data;
  return receipt === null && source?.scope === owner && source.draft_kind === 'note_entry' && saveIdPattern.test(source.write_id) &&
    source.key === entityKey(owner, 'draft:note_entry:' + value.id + ':' + source.draft_owner) &&
    row?.kind === 'note_entry' && row.id === value.id && row.date === value.date && row.category === value.category &&
    Number.isSafeInteger(row.version) && row.version >= 0 && row.version <= operation.version;
}
// A follow-up edit can use a different journal slot, or a fresh page with
// no recoveredBaseline. Refresh the offline read copy, never the saved proof
// or a queued edit. Only advance notes with an existing verified recovery.
async function cacheFollowup(db, owner, rows, actor, value, active) {
  for (const row of rows) {
    if (row.data?.id !== value.id || row.data.category !== value.category || row.data.date !== value.date ||
        !row.confirmed_put || row.data.pending?.version + 1 >= value.version || await needsRecovery(row, actor)) continue;
    const entity_id = 'note-entry:' + value.id, key = entityKey(owner, entity_id);
    await db.transaction(['entities'], 'readwrite', async tx => {
      const old = await tx.get('entities', key);
      if (!active() || old?.dirty || old?.conflict || old?.remote_missing ||
          Math.max(old?.server?.version || 0, old?.api_server?.version || 0) >= value.version) return;
      await tx.put('entities', {...old, key, scope:owner, entity_id, server:value, api_server:value,
        followup_put:{version:value.version, hash:value.content_hash}, remote_missing:false, snapshot_hash:null, window_exclusion:null});
      if (!active()) throw new Error('草稿身份范围已变化。');
    });
    return;
  }
}
async function confirmPut({db, getScope, getGeneration, pending, draftOwner}, records, proof, actor, stillActive) {
  const owner = getScope(), generation = getGeneration();
  const active = () => owner === getScope() && generation === getGeneration() && stillActive();
  if (!owner || !actor || !active()) return;
  await Promise.all([...pending]);
  if (!active() || !await verifiedPut(proof) || !active()) return;
  const direct = proof.operation.uncertain !== true;
  const rows = await records('note_entry');
  if (!proof.cacheOnly && direct && !directSource(proof, owner)) return;
  if (proof.value.version > 1 && active()) {
    // A cache failure must not prevent the original receipt being marked.
    await cacheFollowup(db, owner, rows, actor, proof.value, active).catch(() => {});
  }
  if (proof.cacheOnly) return;
  const snapshots = rows.filter(row => row.scope === owner && matchesConfirmedPut(row, proof) &&
    (!direct || row.draft_owner === draftOwner && row.key === entityKey(owner, 'draft:note_entry:' + proof.value.id + ':' + draftOwner) &&
      row.data.phase === 'saving' && !row.data.pending.uncertain &&
      !row.data.remote && row.data.version === proof.operation.version && row.data.recoveredBaseline?.version === row.data.version));
  if (!active() || !snapshots.length) return;
  const confirmation = {hash:proof.value.content_hash};
  if (direct) {
    confirmation.source_stamp = await sourceStamp(actor, proof.source);
    const ancestors = await verifiedAncestors(actor, proof.source, rows);
    if (ancestors.length) confirmation.ancestor_stamps = ancestors;
  } else {
    // A lost response can be checked on another page. Only follow a link
    // from the exact submitted snapshot that matched this receipt.
    const submitted = snapshots.find(row => row.recovered_from);
    if (submitted) {
      const [source, ...ancestors] = await verifiedAncestors(actor, submitted, rows);
      if (source) confirmation.source_stamp = source;
      if (ancestors.length) confirmation.ancestor_stamps = ancestors;
    }
  }
  const stamps = await Promise.all(snapshots.map(row => putStamp(actor, row, confirmation)));
  if (!active()) return;
  await db.transaction(['meta'], 'readwrite', async tx => {
    for (const [index, snapshot] of snapshots.entries()) {
      const current = await tx.get('meta', snapshot.key);
      if (JSON.stringify(current) !== JSON.stringify(snapshot)) continue;
      // Leave data and write_id intact for manual recovery and export.
      await tx.put('meta', {...current, confirmed_put:{...confirmation, stamp:stamps[index]}});
    }
    if (!active()) throw new Error('草稿身份范围已变化。');
  });
}
const eligible = row => row.kind === 'note_entry' && Array.isArray(row.labels) &&
  Number.isSafeInteger(row.version) && row.version >= 0 && !row.pending && !row.remote && !row.localQueued &&
  (!Number.isSafeInteger(row.localVersion) || row.localVersion <= row.version) && row.labelKnown !== false &&
  !['unknown', 'conflict'].includes(row.phase);

// Each edited, still-unsent copy may refer to the exact snapshot it came from.
// Neither this link nor a shared entry id is evidence of a successful save.
const uncertainPut = row => row.phase === 'unknown' && row.pending?.kind === 'put' && row.pending.uncertain === true &&
  saveIdPattern.test(row.pending.saveId) && typeof row.pending.text === 'string' && Array.isArray(row.labels) &&
  Number.isSafeInteger(row.pending.version) && row.pending.version >= 0 &&
  (row.version === row.pending.version || row.version === row.pending.version + 1);
const pendingContinuation = row => uncertainPut(row) && row.draft !== row.pending.text;
function handwritten(record, submitted = false) {
  const row = record?.data;
  return row && record.draft_kind === 'note_entry' && !record.confirmed_put && saveIdPattern.test(record.write_id) &&
    record.key === entityKey(record.scope, 'draft:note_entry:' + row.id + ':' + record.draft_owner) &&
    row.dirty === true && !row.localBacked && !row.localQueued && !row.remote && !row.deleted && row.localVersion === row.version &&
    row.labelKnown === true && (eligible(row) && ['dirty', 'error', 'oversize'].includes(row.phase) ||
      uncertainPut(row) && (submitted || row.draft !== row.pending.text));
}
function follows(child, parent) {
  const next = child.data, previous = parent?.data;
  if (child.scope !== parent?.scope || child.key === parent.key || !handwritten(parent) || !handwritten(child, true) ||
      next.id !== previous.id || next.category !== previous.category || next.date !== previous.date) return false;
  // Before reconciliation both edits must refer to the same pending PUT.
  // After it, require the same verified baseline as for ordinary handwriting.
  if (next.version < previous.version || next.version === previous.version &&
      (next.contentHash !== previous.contentHash || next.serverText !== previous.serverText)) return false;
  if (next.pending) {
    if (!pendingContinuation(previous)) return false;
    if (samePendingOperation(next.pending, previous.pending)) return pendingContinuation(next);
    if (next.pending.version !== next.version || next.pending.version <= previous.pending.version) return false;
  }
  return next.recoveredBaseline?.version === next.version && next.recoveredBaseline.contentHash === next.contentHash;
}
const linkStamp = (actor, child, parent) =>
  digest(JSON.stringify(['recovered_from', actor, child.scope, child.key, child.write_id, child.data, parent]));

// Verify each edge against the current records before attaching the proven
// fingerprints to a PUT. Later removal of a middle copy cannot promote its
// predecessors or transfer their proof to new text written under the same key.
async function verifiedAncestors(actor, source, rows) {
  if (!source.recovered_from) return [];
  const byKey = new Map(rows.map(row => [row.key, row]));
  if (JSON.stringify(byKey.get(source.key)) !== JSON.stringify(source)) return [];
  const seen = new Set([source.key]), stamps = [];
  let child = source;
  while (child.recovered_from) {
    const link = child.recovered_from, parent = byKey.get(link.key);
    if (!parent || seen.has(parent.key) || parent.write_id !== link.write_id || !follows(child, parent) ||
        !validStamp(link.stamp) || link.stamp !== await linkStamp(actor, child, parent)) break;
    seen.add(parent.key);
    stamps.push(await sourceStamp(actor, parent));
    child = parent;
  }
  return stamps;
}

// Rows are newest first and already scoped to one account. Removing a verified
// save must not promote an older handwritten draft to the front of that entry.
// A retry may have its own newer copy. Use the first write of that same PUT so
// edits made in another tab between attempts, and ties, stay recoverable.
async function recoveryCandidates(rows, keep, actor) {
  const key = row => JSON.stringify([row.category, row.date, row.id]);
  const confirmed = new Map(), sources = new Map();
  for (const [index, {data, saved_at, confirmed_put}] of rows.entries()) {
    if (keep[index]) continue;
    const id = key(data), latest = confirmed.get(id);
    // Direct sends identify the specific recovered copy. Never extend the
    // retry cutoff to another window's earlier, concurrent or later edits.
    if (confirmed_put.source_stamp !== undefined) {
      if (!sources.has(id)) sources.set(id, new Set());
      sources.get(id).add(confirmed_put.source_stamp);
      for (const stamp of confirmed_put.ancestor_stamps || []) sources.get(id).add(stamp);
      continue;
    }
    if (!Number.isSafeInteger(saved_at)) continue;
    if (!latest || latest.saveId === data.pending.saveId)
      confirmed.set(id, {saved_at, saveId:data.pending.saveId, version:data.pending.version});
  }
  const visible = await Promise.all(rows.map(async (row, index) => {
    const {data, saved_at} = row;
    if (!keep[index]) return false;
    if (!data || data.localBacked || data.localQueued || data.deleted || data.remote || !Number.isSafeInteger(saved_at)) return true;
    // A continuation may have been closed before its original PUT was
    // reconciled. Only an exact source fingerprint can retire that copy.
    const continuation = pendingContinuation(data);
    if (!continuation && !eligible(data)) return true;
    const links = sources.get(key(data));
    if (links && data.labelKnown === true && data.localVersion === data.version) {
      try { if (links.has(await sourceStamp(actor, row))) return false; }
      catch { return true; }
    }
    if (continuation) return true;
    const saved = confirmed.get(key(data));
    return !saved || saved_at >= saved.saved_at || data.version > saved.version;
  }));
  return rows.filter((row, index) => visible[index]);
}

async function purgeVerifiedDrafts({db, getScope, getGeneration}, snapshots, tombstones, stillActive = () => true) {
  const owner = getScope(), generation = getGeneration();
  if (!owner) return;
  const active = () => {
    if (owner !== getScope() || generation !== getGeneration() || !stillActive())
      throw new Error('Draft cleanup was cancelled');
  };
  const candidates = [];
  for (const snapshot of snapshots) {
    const value = tombstones.get(snapshot.data?.id);
    if (snapshot.scope === owner && matchesDeletedEntry(snapshot.data, value))
      candidates.push({snapshot, value, digest: await noteDigest(snapshot.data)});
  }
  active();
  await db.transaction(['meta'], 'readwrite', async tx => {
    active();
    for (const {snapshot, value, digest} of candidates) {
      active();
      const current = await tx.get('meta', snapshot.key);
      if (!current || current.scope !== owner || current.draft_kind !== 'note_entry' ||
          JSON.stringify(current) !== JSON.stringify(snapshot) || !matchesDeletedEntry(current.data, value)) continue;
      const key = entityKey(owner, 'deleted-note-proof:' + digest);
      const previous = await tx.get('meta', key);
      await tx.put('meta', {key, scope: owner, version: Math.max(previous?.version || 0, value.version)});
      await tx.delete('meta', current.key);
    }
    active();
  });
}
async function purgeUserDeletedDrafts({db, getScope, getGeneration}, raw, snapshots, value, stillActive = () => true) {
  const owner = getScope(), generation = getGeneration(), target = safeDraft(raw);
  const evidenceRow = {...target, draft:value?.text, labels:value?.labels};
  if (!owner || !eligible(target) || !matchesDeletedEntry(evidenceRow, value) || value.version !== target.version + 1) return;
  const digest = await noteDigest(target);
  const active = () => {
    if (owner !== getScope() || generation !== getGeneration() || !stillActive()) throw new Error('Draft cleanup was cancelled');
  };
  await db.transaction(['meta'], 'readwrite', async tx => {
    active();
    let removed = false;
    for (const snapshot of snapshots) {
      const row = snapshot.data;
      if (snapshot.scope !== owner || snapshot.draft_kind !== 'note_entry' || !row || !eligible(row) ||
          row.id !== target.id || row.category !== target.category || row.date !== target.date ||
          row.version !== target.version || row.draft !== target.draft ||
          JSON.stringify([...row.labels].sort()) !== JSON.stringify([...target.labels].sort())) continue;
      const current = await tx.get('meta', snapshot.key);
      if (current && JSON.stringify(current) === JSON.stringify(snapshot)) {
        await tx.delete('meta', current.key); removed = true;
      }
    }
    if (removed) {
      const key = entityKey(owner, 'deleted-note-proof:' + digest), previous = await tx.get('meta', key);
      await tx.put('meta', {key, scope:owner, version:Math.max(previous?.version || 0, value.version)});
    }
    active();
  });
}
async function discardUnsentDraft({db, getScope, getGeneration}, raw) {
  const owner = getScope(), generation = getGeneration(), row = safeDraft(raw);
  if (!owner || !eligible(row) || row.version !== 0 || (row.localVersion || 0) !== 0)
    throw new Error('本机草稿状态需要重新核对，内容已保留。');
  const digest = await noteDigest(row);
  const active = () => {
    if (owner !== getScope() || generation !== getGeneration()) throw new Error('草稿身份范围已变化。');
  };
  await db.transaction(['meta'], 'readwrite', async tx => {
    active();
    for (const stored of await tx.getAll('meta')) {
      const data = stored.data;
      if (stored.scope !== owner || stored.draft_kind !== 'note_entry' || !data ||
          !eligible(data) || data.version !== 0 || (data.localVersion || 0) !== 0 ||
          data.id !== row.id || data.category !== row.category || data.date !== row.date || data.draft !== row.draft ||
          JSON.stringify([...data.labels].sort()) !== JSON.stringify([...row.labels].sort())) continue;
      await tx.delete('meta', stored.key);
    }
    const key = entityKey(owner, 'deleted-note-proof:' + digest);
    const previous = await tx.get('meta', key);
    await tx.put('meta', {key, scope: owner, version: Math.max(previous?.version || 0, 1)});
    active();
  });
}
async function discardSelectedDraft({db, getScope, getGeneration, pending}, snapshot) {
  const owner = getScope(), generation = getGeneration();
  if (!owner || snapshot?.scope !== owner || !['legacy','note_entry'].includes(snapshot?.draft_kind))
    throw new Error('草稿身份范围已变化，请重新查看。');
  await Promise.all([...pending]);
  return db.transaction(['meta'], 'readwrite', async tx => {
    if (owner !== getScope() || generation !== getGeneration()) throw new Error('草稿身份范围已变化。');
    const current = await tx.get('meta', snapshot.key);
    if (!current || current.scope !== owner || current.draft_kind !== snapshot.draft_kind ||
        JSON.stringify(current) !== JSON.stringify(snapshot))
      throw new Error('草稿已变化，请重新查看后再删除。');
    await tx.delete('meta', snapshot.key);
    if (owner !== getScope() || generation !== getGeneration()) throw new Error('草稿身份范围已变化。');
    return true;
  });
}
async function prepareDraft(raw, owner, draftOwner) {
  const row = safeDraft(raw), recovered = structuredClone(raw.recoveryProof);
  const identity = row.kind === 'legacy' ? row.category + ':' + row.date : row.id;
  const key = entityKey(owner, 'draft:' + row.kind + ':' + identity + ':' + draftOwner);
  const snapshot = {key, scope:owner, draft_kind:row.kind, draft_owner:draftOwner, data:row};
  if (unresolved(row)) snapshot.write_id = crypto.randomUUID();
  const {actor, source} = raw.recoverySource || {};
  if (actor && source && follows(snapshot, source)) {
    const link = {key:source.key, write_id:source.write_id};
    try { snapshot.recovered_from = {...link, stamp:await linkStamp(actor, snapshot, source)}; }
    catch { /* A missing link must not prevent the text itself being backed up. */ }
  }
  return {snapshot, recovered, deletionHash:eligible(row) ? await noteDigest(row) : null};
}
// Keep the submitted snapshot exact while the user types new text.
// Its receipt can only confirm the submitted text.
function separateEdit(row) {
  return row.following || row.kind === 'note_entry' && row.recoveredBaseline && row.phase === 'saving' &&
    row.pending?.kind === 'put' && !row.pending.uncertain && row.draft !== row.pending.text;
}
// A failed first PUT, lost response, or revert while saving returns to the
// primary slot. Replace only this tab's current in-flight edit and only in
// the same transaction that writes its successor.
async function clearPendingFork(tx, snapshot, draftOwner, followingOwner) {
  const {key, data:row, scope} = snapshot;
  if (!followingOwner || snapshot.draft_owner !== draftOwner || row.kind !== 'note_entry' || !row.recoveredBaseline) return;
  const forkKey = entityKey(scope, 'draft:note_entry:' + row.id + ':' + followingOwner);
  const fork = await tx.get('meta', forkKey);
  if (fork?.data?.phase !== 'saving' || fork.data.pending?.kind !== 'put' || fork.confirmed_put) return;
  const saved = await tx.get('meta', key);
  if (saved?.data?.phase === 'saving' && !saved.confirmed_put &&
      samePendingOperation(saved.data.pending, fork.data.pending)) await tx.delete('meta', forkKey);
}
// 每个打开着的页面拿一把以自己格子编号命名的锁，页面关掉或被系统收掉，锁自动放开。
// 后台清理靠它分辨「别的页面正在写的」和「早就关掉的页面留下的」。
const OWNER_LOCK = 'haoduoyu-notes-draft:';
// 只动和读出来时一模一样的那几份，中途被改过的留着下次再看。change 给出新内容就换上
// （↻ 只存上了其中一版时，手机里只留下还没确认的另一版），不给就删掉。
async function rewriteSnapshots({db, getScope, getGeneration}, snapshots, change = () => null) {
  const owner = getScope(), generation = getGeneration();
  if (!owner || !snapshots.length) return 0;
  return db.transaction(['meta'], 'readwrite', async tx => {
    let done = 0;
    for (const snapshot of snapshots) {
      if (owner !== getScope() || generation !== getGeneration()) throw new Error('草稿身份范围已变化。');
      if (snapshot?.scope !== owner || !['legacy', 'note_entry'].includes(snapshot.draft_kind)) continue;
      const current = await tx.get('meta', snapshot.key);
      if (!current || JSON.stringify(current) !== JSON.stringify(snapshot)) continue;
      const data = change(current.data);
      if (data) await tx.put('meta', {...current, data: safeDraft(data)}); else await tx.delete('meta', snapshot.key);
      done++;
    }
    return done;
  });
}
function holdOwner(locks, mine, owner) {
  mine.add(owner);
  try { void locks?.request?.(OWNER_LOCK + owner, () => new Promise(() => {}))?.catch?.(() => {}); } catch { /* 没有锁就只认得自己 */ }
  return owner;
}
// complete 为假：这台浏览器不支持锁，别的页面是不是还开着不知道。
async function liveOwners(locks, mine) {
  const owners = new Set(mine);
  if (typeof locks?.query !== 'function') return {owners, complete: false};
  try {
    const {held = [], pending = []} = await locks.query();
    for (const {name} of [...held, ...pending]) if (typeof name === 'string' && name.startsWith(OWNER_LOCK)) owners.add(name.slice(OWNER_LOCK.length));
    return {owners, complete: true};
  } catch { return {owners, complete: false}; }
}
// 这几份还在手机里、和读出来时一模一样（后台补传前再看一眼：主人刚删了或它变过，就不传）。
async function sameSnapshots({db, getScope, getGeneration}, snapshots) {
  const owner = getScope(), generation = getGeneration();
  if (!owner || !snapshots.length) return false;
  return db.transaction(['meta'], 'readonly', async tx => {
    for (const snapshot of snapshots) {
      if (owner !== getScope() || generation !== getGeneration() || snapshot?.scope !== owner) return false;
      const current = await tx.get('meta', snapshot.key);
      if (!current || JSON.stringify(current) !== JSON.stringify(snapshot)) return false;
    }
    return true;
  });
}
export function createDraftJournal({db, getScope, getGeneration = () => 0, now = Date.now, draftOwner = crypto.randomUUID(),
  locks = globalThis.navigator?.locks}) {
  const pending = new Set(), mine = new Set(), hold = owner => holdOwner(locks, mine, owner); hold(draftOwner);
  // The confirmed PUT retains the proof for the original recovered drafts.
  // Use a separate, tab-local key for subsequent edits to that same note.
  let followingOwner;
  let writes = Promise.resolve();
  async function write(rows, previous) {
    const owner = getScope(), generation = getGeneration();
    if (!owner) return;
    const prepared = await Promise.all(rows.map(row => prepareDraft(row, owner,
      separateEdit(row) ? (followingOwner ??= hold(crypto.randomUUID())) : draftOwner)));
    await previous;
    const active = () => {
      if (owner !== getScope() || generation !== getGeneration())
        throw Object.assign(new Error('身份范围已变化，旧草稿保持原范围。'), {code: 'OFFLINE_SCOPE_CHANGED'});
    };
    await db.transaction(['meta'], 'readwrite', async tx => {
      active();
      for (const {snapshot, recovered, deletionHash} of prepared) {
        const {key, data:row} = snapshot;
        if (row.kind === 'note_entry' && unresolved(row) && recovered && typeof recovered.key === 'string' && typeof recovered.write_id === 'string') {
          const source = await tx.get('meta', recovered.key), original = source?.data;
          if (source?.scope === owner && source.draft_kind === row.kind && source.write_id === recovered.write_id &&
              original?.id === row.id && original.category === row.category && original.date === row.date && original.draft === row.draft &&
              JSON.stringify(original.labels ?? (original.label ? [original.label] : [])) === JSON.stringify(row.labels ?? (row.label ? [row.label] : [])) &&
              samePendingOperation(original.pending,row.pending) &&
              JSON.stringify(original.remote ?? null) === JSON.stringify(row.remote ?? null) &&
              (original.version === row.version || row.recoveredBaseline?.version === original.version &&
                row.recoveredBaseline?.serverText === (original.serverText ?? null) &&
                row.recoveredBaseline?.contentHash === (original.contentHash ?? null))) continue;
        }
        const proof = deletionHash && await tx.get('meta', entityKey(owner, 'deleted-note-proof:' + deletionHash));
        if (proof && row.version < proof.version) continue;
        await clearPendingFork(tx, snapshot, draftOwner, followingOwner);
        if (unresolved(row)) await tx.put('meta', {...snapshot, saved_at:now()});
        else if (row.kind === 'note_entry') {
          await tx.delete('meta', key);
        }
      }
      active();
    });
  }
  function track(work) {
    pending.add(work);
    work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  }
  function capture(rows) {
    // Freeze identity and data immediately. Digests may finish out of order,
    // but the next transaction must follow even a slow or failed capture.
    const work = write(rows, writes);
    writes = Promise.allSettled([writes, work]).then(() => {});
    return track(work);
  }
  async function records(kind, recoveryActor = '', covered = null) {
    const owner = getScope(), generation = getGeneration();
    if (!owner) return [];
    const rows = await db.transaction(['meta'], 'readonly', async tx =>
      (await tx.getAll('meta')).filter(row => row.scope === owner && row.draft_kind === kind)
        .sort((a, b) => b.saved_at - a.saved_at));
    if (recoveryActor && kind === 'note_entry') {
      const keep = await Promise.all(rows.map(row => covered && !covered(row) || needsRecovery(row, recoveryActor)));
      const candidates = await recoveryCandidates(rows, keep, recoveryActor);
      return owner === getScope() && generation === getGeneration() ? candidates : [];
    }
    return owner === getScope() && generation === getGeneration() ? rows : [];
  }
  async function list(kind) { return (await records(kind)).map(row => row.data); }
  // Verification is done over the network before this transaction. Delete only
  // snapshots which have not changed while that verification was in flight.
  const tools = {db, getScope, getGeneration, pending, draftOwner};
  const purgeVerified = (snapshots, tombstones, stillActive) => purgeVerifiedDrafts(tools, snapshots, tombstones, stillActive);
  const purgeUserDeleted = (raw, snapshots, value, stillActive) => purgeUserDeletedDrafts(tools, raw, snapshots, value, stillActive);
  const discardUnsent = raw => discardUnsentDraft(tools, raw), discardSelected = snapshot => discardSelectedDraft(tools, snapshot);
  const confirm = (proof, actor, stillActive) => track(confirmPut(tools, records, proof, actor, stillActive));
  return {capture, list, records, confirmPut:confirm, purgeVerified, purgeUserDeleted, discardUnsent, discardSelected,
    dropSnapshots: snapshots => rewriteSnapshots(tools, snapshots), trimSnapshots: (snapshots, change) => rewriteSnapshots(tools, snapshots, change),
    unchanged: snapshots => sameSnapshots(tools, snapshots), liveOwners: () => liveOwners(locks, mine), flush: () => Promise.all([...pending])};
}
