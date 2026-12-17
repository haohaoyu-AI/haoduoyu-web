import {entityKey, offlineValue} from './db.mjs';
import {createNotesCache, noteReadRoute} from './notes.mjs';
import {readOnlyRoute, readOnlySnapshot, latestCompleteSnapshot, latestGlobalSnapshot,
  matchesSnapshotEntity, snapshotHasUnverifiedRows} from './read-only.mjs';

const dayPattern = /^(?!0000)\d{4}-\d{2}-\d{2}$/;
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const clone = value => structuredClone(value);
const missing = () => Object.assign(new Error('此内容尚未保存在本机，请联网读取一次。'), {code: 'OFFLINE_CACHE_MISS'});
const active = row => row && !row.deleted && !row.deleted_at;
export function offlineReadRoute(path) {
  const url = new URL(path, 'https://offline.invalid');
  if (url.origin !== 'https://offline.invalid' || url.hash) return null;
  const route = url.pathname, query = url.searchParams;
  if (['/work-reminders', '/note-entries/dates', '/daily-notes/dates'].includes(route)) return readOnlyRoute(path);
  if (route === '/todos' && [...query.keys()].every(key => key === 'date') &&
      query.getAll('date').length === 1 && dayPattern.test(query.get('date'))) return {kind: 'todo', date: query.get('date')};
  if (route === '/unscheduled-todos' && !url.search) return {kind: 'unscheduled_todo'};
  if (route === '/todo-templates' && !url.search) return {kind: 'template'};
  if (route === '/accounts' && !url.search) return {kind: 'accounts'};
  if (route === '/overview') return {kind: 'overview'};
  if (route === '/daily-notes' && query.getAll('date').length === 1 && dayPattern.test(query.get('date')) &&
      [...query.keys()].every(key => ['date', 'category'].includes(key)) && query.getAll('category').length <= 1 &&
      (!query.has('category') || ['life', 'work'].includes(query.get('category'))))
    return {kind: 'legacy', date: query.get('date'), category: query.get('category') || 'life'};
  if (route === '/note-entries' || route.startsWith('/note-entries/')) return noteReadRoute(path);
  if (route === '/memos' && !url.search) return {kind: 'memos'};
  if (/^\/memos\/notes\/[a-f0-9-]{36}$/i.test(route)) return {kind: 'memo_note'};
  return null;
}

export function safeIdentity(value) {
  if (!value || typeof value.id !== 'string' || !value.id || typeof value.username !== 'string')
    throw new Error('身份读取不完整，未启用本机数据。');
  return {id: value.id, username: value.username, ...(value.publicBusiness === true ? {publicBusiness: true} : {}),
    ...(value.login === true ? {login: true} : {}),
    ...(value.login === true && /^[a-f0-9]{64}$/.test(value.recordingScope || '') ? {recordingScope: value.recordingScope} : {})};
}
// 网站要登录以后（2026-12-17）：登录后核实的身份和公开时期的身份算两个人，公开时期存下的不能接着当登录用。
export const identityFingerprint = value => JSON.stringify([value.id, value.publicBusiness === true,
  ...(value.login === true ? ['login', value.recordingScope || ''] : [])]);
function safeAccounts(value) {
  if (!Array.isArray(value)) throw new Error('账户读取不完整。');
  if (value.some(row => !row || ![0, 1].includes(row.active))) throw new Error('账户状态读取不完整。');
  const fields = ['id', 'name', 'platform', 'active', 'account_name', 'position', 'created_at', 'updated_at'];
  return value.map(row => Object.fromEntries(fields.filter(key => row[key] !== undefined).map(key => [key, row[key]])));
}
function checkedResponse(route, value) {
  const invalid = () => Object.assign(new Error('读取结果不完整，未覆盖本机数据。'), {code: 'OFFLINE_RESPONSE_INVALID'});
  if (value === undefined || value === null) throw invalid();
  if (['todo', 'template', 'unscheduled_todo'].includes(route.kind) && (!Array.isArray(value.items) ||
      value.items.some(row => !row || !uuidPattern.test(row.id) || !Number.isSafeInteger(row.version) || row.version < 1 ||
        typeof row.text !== 'string' || !row.text.trim() || row.text.length > 500 ||
        !Number.isFinite(Date.parse(row.created_at)) || !Number.isFinite(Date.parse(row.updated_at)) ||
        route.kind === 'todo' && (row.date !== route.date || typeof row.completed !== 'boolean' || row.deleted_at !== null) ||
        route.kind === 'unscheduled_todo' && (typeof row.completed !== 'boolean' || row.deleted_at !== null || Object.hasOwn(row, 'date')))))
    throw invalid();
  return route.kind === 'accounts' ? safeAccounts(value) : clone(value);
}
function belongs(row, route) {
  const value = offlineValue(row);
  return row.entity_id.startsWith(route.kind + ':') && value && (route.kind !== 'todo' || value.date === route.date);
}
function todoFence(value) {
  if (!value) return null;
  return [value.id || value.source_id, value.date, value.text ?? null, value.completed === true || value.completed === 1,
    value.version, value.created_at, value.updated_at, value.deleted_at ?? null, Boolean(value.deleted || value.deleted_at),
    value.template_id ?? null, value.template_version ?? null, value.template_active ?? null];
}
function serverFence(rows, route, owner) {
  if (!['todo', 'template', 'unscheduled_todo'].includes(route.kind)) return null;
  return JSON.stringify(rows.filter(row => row.scope === owner && belongs(row, route)).map(row =>
    [row.entity_id, route.kind === 'todo' ? todoFence(row.server) : row.server || null, row.remote_missing === true])
    .sort((a, b) => a[0].localeCompare(b[0])));
}
function overlay(value, route, entities, dirtyOnly) {
  if (!['todo', 'template', 'unscheduled_todo'].includes(route.kind)) return value;
  const items = new Map(value.items.map(row => [row.id, row]));
  for (const entity of entities) {
    if (!belongs(entity, route) || dirtyOnly && !entity.dirty) continue;
    const row = offlineValue(entity);
    if (active(row) && !entity.remote_missing || entity.dirty && active(row)) items.set(row.id, clone(row));
    else items.delete(row.id);
  }
  return {...value, items: [...items.values()].filter(active).sort((a, b) =>
    String(a.created_at || '').localeCompare(String(b.created_at || '')) || a.id.localeCompare(b.id))};
}
function identityMethods(db, now) {
  const key = JSON.stringify(['haoduoyu-offline', 'last-verified-identity']);
  return {
    readIdentity: () => db.transaction(['meta'], 'readonly', tx => tx.get('meta', key)),
    async saveIdentity(me, scope) {
      const identity = safeIdentity(me);
      await db.transaction(['meta'], 'readwrite', tx => tx.put('meta', {key, identity, scope, verified_at: now()}));
      return identity;
    },
    forgetIdentity: () => db.transaction(['meta'], 'readwrite', tx => tx.delete('meta', key)),
  };
}
async function legacySnapshot(db, owner, route) {
  return db.transaction(['entities', 'meta'], 'readonly', async tx => {
    const snapshot = await latestCompleteSnapshot(tx,owner,route.date);
    if (snapshot?.value?.index?.complete !== true || snapshot.value.index.scope_id !== owner) throw missing();
    const entity = await tx.get('entities', entityKey(owner, 'legacy-' + route.category + ':' + route.date));
    const represented=snapshot.value.index.entities?.find(value=>value.entity_id==='legacy-'+route.category+':'+route.date);
    if (snapshotHasUnverifiedRows(snapshot,entity?[entity]:[],route.date)) throw missing();
    const row = !entity?.remote_missing && (!snapshot.value.partial||matchesSnapshotEntity(represented,entity,route.date)) && entity?.server;
    if (!row && snapshot.value.index.entities?.some(value => value.entity_id === 'legacy-' + route.category + ':' + route.date)) throw missing();
    if (row && (!Number.isSafeInteger(row.version) || row.version < 1 || !row.deleted_at && typeof row.text !== 'string')) throw missing();
    const data = {date: route.date, text: row?.text || '', version: row?.version || 0, updated_at: row?.updated_at || null,
      deleted: Boolean(row?.deleted_at), can_edit: false, snapshot_complete: true};
    return {data, saved_at: snapshot.value.verified_at || null};
  });
}
async function todoSnapshot(db,owner,route,now) {
  return db.transaction(['entities','meta'],'readonly',async tx=>{
    const snapshot=await latestCompleteSnapshot(tx,owner,route.date),index=snapshot?.value?.index;
    if(!index)throw missing();
    const rows=(await tx.getAll('entities')).filter(row=>row.scope===owner),byId=new Map(rows.map(row=>[row.entity_id,row]));
    if(snapshotHasUnverifiedRows(snapshot,rows.filter(row=>row.entity_id.startsWith('todo:')),route.date))throw missing();
    const items=index.entities.filter(row=>row.entity_type==='todo'&&row.date===route.date&&!row.deleted_at).map(expected=>{
      const entity=byId.get(expected.entity_id);
      if(!entity?.server||entity.remote_missing||entity.snapshot_hash!==expected.content_hash||
        entity.server.date!==route.date||entity.server.deleted_at||
        snapshot.value.partial&&!matchesSnapshotEntity(expected,entity,route.date))throw missing();
      return {...entity.server,id:entity.server.id||entity.server.source_id,completed:Boolean(entity.server.completed)};
    });
    const data={date:route.date,today:new Date(now()+8*3600000).toISOString().slice(0,10),
      completed_mode:'strike',preferences_version:0,items,snapshot_complete:true};
    return {data:overlay(data,route,rows,true),saved_at:snapshot.value.verified_at||null};
  });
}
async function undatedSnapshot(db,owner,route) {
  return db.transaction(['entities','meta'],'readonly',async tx=>{
    const snapshot=await latestGlobalSnapshot(tx,owner),index=snapshot?.value?.index;
    if(!index)throw missing();
    const rows=(await tx.getAll('entities')).filter(row=>row.scope===owner&&row.entity_id.startsWith('unscheduled_todo:'));
    if(snapshotHasUnverifiedRows(snapshot,rows,null))throw missing();
    const byId=new Map(rows.map(row=>[row.entity_id,row]));
    const items=index.entities.filter(row=>row.entity_type==='unscheduled_todo'&&row.date===null&&!row.deleted_at).map(expected=>{
      const entity=byId.get(expected.entity_id);
      if(!matchesSnapshotEntity(expected,entity,null))throw missing();
      return {...entity.server,id:entity.server.id||entity.server.source_id,completed:Boolean(entity.server.completed)};
    });
    return {data:overlay({items,snapshot_complete:true},route,rows,true),saved_at:snapshot.value.verified_at||null};
  });
}
// 整份快照里的未来待办只有文字和完成没完成，不带截止日、大概时间、重复和备注。同一条、同一版上次单独读到过的，从那份补上，
// 不然快到期的会从今日里消失，等网站回来又冒出来。
export function withSchedule(saved,cached) {
  const known=new Map((cached?.data?.items||[]).map(row=>[row.id,row]));
  return {...saved,data:{...saved.data,items:saved.data.items.map(row=>known.get(row.id)?.version===row.version?{...known.get(row.id),...row}:row)}};
}
async function availableSnapshot(db,owner,route,now) {
  try {
    if(route.kind==='legacy')return await legacySnapshot(db,owner,route);
    if(route.kind==='todo')return await todoSnapshot(db,owner,route,now);
    if(route.kind==='unscheduled_todo')return await undatedSnapshot(db,owner,route);
    return null;
  }
  catch(error){if(error.code!=='OFFLINE_CACHE_MISS')throw error;return null;}
}
export function createOfflineCache({db, getScope, now = Date.now, getGeneration = () => 0, labelsV1 = false}) {
  const notes = createNotesCache({db, getScope, now, getGeneration, labelsV1});
  const scope = () => {
    const value = getScope();
    if (!value) throw Object.assign(new Error('请先联网核实当前身份，本机内容已保留。'), {code: 'OFFLINE_SCOPE_REQUIRED'});
    return value;
  };
  async function write(path, value, {baseline} = {}) {
    const route = offlineReadRoute(path);
    if (!route) return value;
    if (['note_entries', 'note_entry'].includes(route.kind)) return notes.write(path, route, value, {baseline});
    const owner = scope(), generation = getGeneration(), data = checkedResponse(route, value), key = entityKey(owner, 'get:' + path);
    const active = () => {
      if (scope() !== owner || getGeneration() !== generation)
        throw Object.assign(new Error('身份范围已变化，本次读取未保存。'), {code: 'OFFLINE_SCOPE_CHANGED'});
    };
    await db.transaction(['meta', 'entities'], 'readwrite', async tx => {
      active();
      const rows = await tx.getAll('entities');
      if (baseline !== undefined && baseline !== serverFence(rows, route, owner))
        throw Object.assign(new Error('本机刚同步了新版本，请重新读取完整列表。'), {code: 'OFFLINE_CACHE_CHANGED'});
      await tx.put('meta', {key, scope: owner, path, data, saved_at: now()});
      if (!['todo', 'template', 'unscheduled_todo'].includes(route.kind)) { active(); return; }
      const found = new Set(data.items.map(row => row.id));
      for (const old of rows) {
        if (old.scope === owner && belongs(old, route) && !found.has(offlineValue(old).id))
          await tx.put('entities', {...old, remote_missing: true});
      }
      for (const row of data.items) {
        const entity_id = route.kind + ':' + row.id, storageKey = entityKey(owner, entity_id);
        const old = await tx.get('entities', storageKey);
        if (old?.server?.version > row.version)
          throw Object.assign(new Error('读取结果早于本机已确认版本，请重新读取。'), {code: 'OFFLINE_CACHE_CHANGED'});
        await tx.put('entities', {...old, key: storageKey, scope: owner, entity_id, server: row,
          remote_missing: false, snapshot_hash:null, window_exclusion:null, ...(route.kind === 'todo' ? {needs_api_refresh: false} : {})});
      }
      active();
    });
    const result = overlay(route.kind === 'accounts' ? value : data, route, await entities(owner), true); active(); return result;
  }
  const entities = owner => db.transaction(['entities'], 'readonly', async tx =>
    (await tx.getAll('entities')).filter(row => row.scope === owner));
  async function read(path) {
    const route = offlineReadRoute(path);
    if (!route) throw missing();
    if (['note_entries', 'note_entry'].includes(route.kind)) return notes.read(path, route);
    const owner = scope(), generation = getGeneration();
    const cached = await db.transaction(['meta'], 'readonly', tx => tx.get('meta', entityKey(owner, 'get:' + path)));
    if (['reminders', 'dates'].includes(route.kind)) {
      try { return await readOnlySnapshot({db, scope: owner, route, getScope, getGeneration}); }
      catch (error) { if (error.code !== 'OFFLINE_CACHE_MISS' || !cached) throw error; }
    }
    const saved=await availableSnapshot(db,owner,route,now);
    if(saved&&(!cached||!Number.isFinite(cached.saved_at)||saved.saved_at>=cached.saved_at)) {
      if(scope()!==owner||getGeneration()!==generation)throw missing();
      return route.kind==='unscheduled_todo'?withSchedule(saved,cached):saved;
    }
    if (!cached || cached.data === undefined) {
      const local = ['todo', 'unscheduled_todo'].includes(route.kind) ? (await entities(owner)).filter(row => row.dirty && belongs(row, route)) : [];
      if (!local.length) throw missing();
      const data = route.kind === 'todo' ? {date: route.date, today: new Date(now() + 8 * 3600000).toISOString().slice(0, 10),
        completed_mode: 'strike', preferences_version: 0, items: [], offline_partial: true} : {items: [], offline_partial: true};
      if (scope() !== owner || getGeneration() !== generation) throw missing();
      return {data: overlay(data, route, local, false), saved_at: null};
    }
    const result = route.kind === 'legacy' ? {...clone(cached.data), can_edit: false} :
      route.kind === 'dates' ? {...clone(cached.data),snapshot_complete:false,offline_partial:true} :
        overlay(clone(cached.data), route, await entities(owner), false);
    if (scope() !== owner || getGeneration() !== generation) throw missing();
    return {data: result, saved_at: cached.saved_at};
  }
  const entity = id => db.transaction(['entities'], 'readonly', tx => tx.get('entities', entityKey(scope(), id)));
  const fence = async path => {
    const route = offlineReadRoute(path);
    return ['note_entries', 'note_entry'].includes(route?.kind) ? notes.fence(route) :
      serverFence(await entities(scope()), route, scope());
  };
  return {read, write, entity, fence, entities: () => entities(scope()), noteCapability: notes.capability,
    captureDocuments: notes.captureAcknowledged, ...identityMethods(db, now)};
}
