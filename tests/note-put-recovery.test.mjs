import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createWindowSnapshotSync} from '../web/offline/window-sync.mjs';
import {projectWorkbenchSnapshot} from '../src/workbench-snapshot.mjs';
import {snapshotBudget} from '../src/snapshot-budget.mjs';
import {createNotesCache} from '../web/offline/notes.mjs';
import {createDraftJournal} from '../web/offline/drafts.mjs';
import {dailyNotesToday} from '../web/core/daily-notes-state.mjs';
import {frontendSource} from './frontend-client.mjs';

const scope = 'a'.repeat(64), actor = '["one",true]', date = dailyNotesToday(), stamp = date + 'T00:00:00.000Z';
const journal = (db, draftOwner, owner = scope, now = Date.now) => createDraftJournal({db, getScope: () => owner, draftOwner, now});
const active = () => true;
function sample(labels = []) {
  const id = randomUUID(), text = '合成文字';
  const operation = {kind:'put', saveId:randomUUID(), version:0, text, labels, uncertain:true};
  const row = {kind:'note_entry', id, date, category:'life', draft:text, version:0, localVersion:0, serverText:'', contentHash:'',
    pending:operation, phase:'unknown', dirty:true, labelKnown:true, label:labels[0] || '', labels, deleted:false, localBacked:false, localQueued:false};
  const entity = {id, date, category:'life', version:1, text, change_seq:7, created_at:stamp, updated_at:stamp, deleted_at:null};
  const hash = createHash('sha256').update(JSON.stringify(entity, Object.keys(entity).sort())).digest('hex');
  const value = {...entity, deleted:false, can_edit:true, labels_version:3, labels, content_hash:hash};
  const receipt = {found:true, id, version:1, change_seq:7, deleted_at:null, content_hash:hash, labels_version:3, labels};
  return {row, proof:{operation, value, receipt}};
}
function revision(base, text, labels = base.labels) {
  const {id, date, category, created_at, updated_at, deleted_at} = base;
  const entity = {id, date, category, version:base.version + 1, text, change_seq:base.change_seq + 1, created_at, updated_at, deleted_at};
  const content_hash = createHash('sha256').update(JSON.stringify(entity, Object.keys(entity).sort())).digest('hex');
  return {...base, ...entity, content_hash, labels};
}
// Use the actual controller and sync guard. Each new VM gets its own page and draft owner.
async function reopen(db, request, cache = null) {
  const drafts = journal(db, randomUUID());
  const offline = {state:{scope, online:!cache, verifiedScope:cache ? null : scope, identity:{id:'one', publicBusiness:true}},
    retainDrafts:drafts.capture, retainedDraftRecords:drafts.records, retainedDrafts:drafts.list,
    confirmRecoveredPut:drafts.confirmPut, purgeUserDeletedNoteDrafts:drafts.purgeUserDeleted,
    discardSelectedDraft:drafts.discardSelected, flushDrafts:drafts.flush};
  const document = {addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }};
  const context = vm.createContext({offline, syntheticRequest:request, syntheticCache:cache, document, window:new EventTarget(), location:{href:'http://localhost/'},
    setTimeout() {}, clearTimeout() {}, EventTarget, Event, AbortController, DOMException, URLSearchParams, URL, crypto, Blob, structuredClone, TextEncoder});
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  await run(`
    state.me = offline.state.identity; state.page = 'notes'; getOfflineRuntime = () => offline;
    apiNetwork = syntheticRequest;
    api = syntheticCache ? async path => path.startsWith('/note-entries') ? (await syntheticCache.read(path)).data : syntheticRequest(path) : apiNetwork;
    paintDailyNotesPage = () => {};
    readNoteLabels = readDailyScore = diaryTitle.load = async () => {};
    const recoveredStore = () => entryStores.get('life');
    loadFloatingNotes()
  `);
  await drafts.flush();
  return run;
}

for (const retry of [true, false]) test('重开后' + (retry ? '用原保存号重试' : '核对晚到回执') + '，备份不再挡自动同步', async () => {
  const db = createMemoryDB(), {row, proof} = sample(retry ? ['工作','甲'] : []), {operation, value, receipt} = proof;
  const first = journal(db, 'first'), puts = [], checks = [];
  let committed = !retry;
  const half = {...row, draft:'半截', pending:null, phase:'dirty'};
  await journal(db, 'before', scope, () => 123).capture([half]);
  await first.capture([row]);
  async function request(path, options = {}) {
    const {pathname, searchParams} = new URL(path, 'http://localhost/');
    const category = searchParams.get('category') || 'life';
    if (pathname === '/daily-notes') return {date, category, version:0, text:'', can_edit:false, deleted:false};
    if (pathname === '/note-entries') return {date, category, labels_version:3, can_edit:true,
      entries:committed && category === 'life' ? [value] : []};
    if (pathname.includes('/operations/')) {
      checks.push(pathname.split('/').at(-1));
      return committed ? receipt : {found:false, labels_version:3};
    }
    if (options.method === 'PUT') {
      puts.push([pathname, options.body.save_id]);
      committed = true;
    }
    if (!committed) throw Object.assign(Error(), {status:404});
    return value;
  }
  const run = await reopen(db, request), id = JSON.stringify(row.id);
  assert.equal(run('syncBusy()'), true);
  await run(`recoveredStore().reconcile(${id})`);
  if (retry) await run(`recoveredStore().retryPending(${id})`);
  await run('offline.flushDrafts()');
  assert.equal(run(`recoveredStore().entry(${id}).phase`), 'saved');
  const saved = await first.records('note_entry');
  assert.equal(saved.length, 3);
  const old = saved.find(d => d.draft_owner === 'before');
  assert.equal(old.confirmed_put, undefined);
  assert.deepEqual(old.data, half);
  assert.ok(saved.filter(d => d !== old).every(d => d.data.pending.saveId === operation.saveId && d.data.draft === row.draft));
  for (let i = 0; i < 3; i++) {
    const visit = await reopen(db, request);
    assert.equal(visit(`recoveredStore().entry(${id}).phase`), 'saved');
    assert.equal(visit(`recoveredStore().entry(${id}).draft`), row.draft);
    assert.equal(visit('syncBusy()'), false);
    assert.deepEqual(await first.records('note_entry'), saved);
  }
  // Deleting the server row must not bring the archived PUT back as a composer.
  committed = false;
  const removed = await reopen(db, request);
  assert.equal(removed(`recoveredStore().entry(${id})`), undefined);
  assert.equal(removed('syncBusy()'), false);
  committed = true;
  const edited = await reopen(db, request);
  edited(`recoveredStore().edit(${id}, '手写后续修改')`);
  await edited('offline.flushDrafts()');
  const later = await reopen(db, request);
  assert.equal(later(`recoveredStore().entry(${id}).draft`), '手写后续修改');
  assert.equal(later('syncBusy()'), true);
  assert.deepEqual(puts, retry ? [['/note-entries/' + row.id, operation.saveId]] : []);
  assert.deepEqual(checks, [operation.saveId]);
  assert.deepEqual(await db.transaction(['outbox'], 'readonly', tx => tx.getAll('outbox')), []);
});
test('只跳过同一笔已核实的 PUT，其他页的编辑、标签、保存号、删除和撤销仍可找回', async () => {
  const db = createMemoryDB(), {row, proof} = sample(['甲']), first = journal(db, 'first');
  await first.capture([row]);
  const others = [{draft:'改过'}, {date:'2025-01-01'}, {category:'work'}, {id:randomUUID()}, {labels:[]}, {label:'乙'},
    {labelKnown:false}, {version:5, localVersion:5}, {remote:proof.value}, {phase:'conflict'}, {localQueued:true},
    {pending:null}, ...[{kind:'delete'}, {kind:'restore'}, {saveId:randomUUID()}, {labels:[]}, {version:1}, {text:'改过'}]
      .map(change => ({pending:{...row.pending, ...change}}))];
  for (const [index, other] of others.entries()) await journal(db, 'tab' + index).capture([{...row, ...other}]);
  const foreign = journal(db, 'first', 'b'.repeat(64));
  await foreign.capture([row]);
  const originals = await first.records('note_entry');
  const before = originals.map(record => record.data);
  await first.confirmPut(proof, actor, active);
  assert.deepEqual(await first.list('note_entry'), before);
  assert.equal((await first.records('note_entry', actor)).length, others.length);
  assert.equal((await first.records('note_entry', '["two",true]')).length, before.length);
  assert.equal((await first.records('note_entry', '["one",false]')).length, before.length);
  assert.equal((await foreign.records('note_entry', actor)).length, 1);
  const marked = (await first.records('note_entry')).find(record => record.confirmed_put);
  const {confirmed_put, ...original} = marked;
  assert.deepEqual(original, originals.find(record => record.draft_owner === 'first'));
  for (const change of [{write_id:randomUUID()}, {data:{...row, labels:['乙']}}, {data:{...row, pending:null}},
    {confirmed_put:{...confirmed_put, stamp:'0'.repeat(64)}}]) {
    await db.transaction(['meta'], 'readwrite', tx => tx.put('meta', {...marked, ...change}));
    assert.equal((await first.records('note_entry', actor)).length, before.length);
  }
});
test('离线或无法核实正文、标签、版本、身份、回执时继续恢复', async () => {
  const db = createMemoryDB(), {row, proof} = sample(), first = journal(db, 'first');
  await first.capture([row]);
  const fake = 'b'.repeat(64);
  const changes = [
    ...[{found:false}, {save_id:randomUUID()}, {deleted_at:stamp}, {labels_version:1}, {labels:['异']}, {version:2}, {change_seq:6},
      {content_hash:fake}, {id:randomUUID()}].map(change => ({receipt:{...proof.receipt, ...change}})),
    ...[{can_edit:false}, {deleted:true}, {labels_version:1}, {text:'改过'}, {labels:['异']}]
      .map(change => ({value:{...proof.value, ...change}})),
    {value:{...proof.value, content_hash:fake}, receipt:{...proof.receipt, content_hash:fake}},
    {receipt:undefined}, {operation:{...proof.operation, kind:'restore'}}
  ];
  for (const change of changes) await first.confirmPut({...proof, ...change}, actor, active);
  await first.confirmPut(proof, actor, () => false);
  await first.confirmPut(proof, '', active);
  assert.deepEqual((await first.records('note_entry', actor)).map(record => record.data), [row]);
});
test('核对写入前另一页删除、改写或改后撤销时，旧快照不能替它作证', async () => {
  const db = createMemoryDB(), {row, proof} = sample();
  const tabs = ['discarded','edited','reverted'].map(name => journal(db, name));
  for (const tab of tabs) await tab.capture([row]);
  const original = (await tabs[0].records('note_entry')).find(record => record.draft_owner === 'discarded');
  const racing = journal({async transaction(names, mode, body) {
    if (mode === 'readwrite') {
      await tabs[0].discardSelected(original);
      for (const tab of tabs.slice(1)) await tab.capture([{...row, draft:'后续编辑'}]);
      await tabs[2].capture([row]);
    }
    return db.transaction(names, mode, body);
  }}, 'racing');
  await racing.confirmPut(proof, actor, active);
  const remaining = await tabs[0].records('note_entry', actor);
  assert.equal(remaining.length, 2);
  assert.equal(remaining.find(record => record.draft_owner === 'edited').data.draft, '后续编辑');
  assert.deepEqual(remaining.find(record => record.draft_owner === 'reverted').data, row);
});
test('核对落盘时切换身份，整笔标记回滚', async () => {
  const db = createMemoryDB(), {row, proof} = sample(), first = journal(db, 'first');
  await first.capture([row]);
  let current = true;
  const racing = journal({transaction: (names, mode, body) => db.transaction(names, mode, tx => body({...tx,
    async put(...args) { await tx.put(...args); current = false; }
  }))}, 'racing');
  await assert.rejects(racing.confirmPut(proof, actor, () => current));
  assert.deepEqual((await first.records('note_entry', actor)).map(record => record.data), [row]);
});

test('同条旧手稿只留在备份，首次保存同时及另窗随后写入的稿件仍自动恢复', async () => {
  const db = createMemoryDB(), {row, proof} = sample();
  const half = {...row, draft:'半截', phase:'dirty', pending:null};
  const write = (name, time, data) => journal(db, name, scope, () => time).capture([data]);
  await write('old', 1, half);
  await write('other-day', 1, {...half, date:'2025-01-01'});
  await write('other-category', 1, {...half, category:'work'});
  await write('other-entry', 1, {...half, id:randomUUID()});
  await write('first', 2, row);
  await write('tie', 2, {...half, draft:'同时写下'});
  await write('elsewhere', 3, {...half, draft:'核对前补充'});
  await write('extra', 3, {...row, draft:'同号后来改字'});
  await write('retry', 4, row);
  await write('new', 5, {...half, draft:'核对后编辑'});
  const dbView = journal(db, 'read');
  const all = await dbView.list('note_entry');
  await dbView.confirmPut(proof, actor, active);
  assert.deepEqual(await dbView.list('note_entry'), all);
  assert.equal((await dbView.records('note_entry', '["two",true]')).length, all.length);
  const retained = (await dbView.records('note_entry', actor)).map(r => r.draft_owner);
  assert.deepEqual(retained.sort(), ['elsewhere','extra','new','other-category','other-day','other-entry','tie']);
});

for (const relabel of [false, true]) test('已有条目遇 503，核对旧版后重试' + (relabel ? '改标签' : '改字'), async () => {
  const db = createMemoryDB(), {proof:{value:base}} = sample(['原标签']), id = JSON.stringify(base.id);
  const draft = relabel ? base.text : '合成修改', labels = relabel ? ['新标签'] : base.labels;
  const puts = [];
  let current = base;
  async function request(path, options = {}) {
    const {pathname, searchParams} = new URL(path, 'http://localhost/');
    const category = searchParams.get('category') || 'life';
    if (pathname === '/daily-notes') return {date, category, version:0, text:'', can_edit:false, deleted:false};
    if (pathname === '/note-entries') return {date, category, labels_version:3, can_edit:true, entries:category === 'life' ? [current] : []};
    if (pathname.includes('/operations/')) return {labels_version:3, found:false};
    if (options.method === 'PUT') {
      puts.push(options.body.save_id);
      if (puts.length === 1) throw Object.assign(Error(), {status:503});
      current = revision(base, draft, labels);
    }
    return current;
  }
  const edit = await reopen(db, request);
  edit(relabel ? `recoveredStore().relabelDraft(${id}, ['新标签'])` : `recoveredStore().edit(${id}, '合成修改')`);
  await edit("offline.flushDrafts()");
  await edit(`recoveredStore().save(${id})`);
  await edit('offline.flushDrafts()');
  const retry = await reopen(db, request);
  await retry(`recoveredStore().reconcile(${id})`);
  await retry(`recoveredStore().retryPending(${id})`);
  await retry('offline.flushDrafts()');
  assert.equal(puts.length, 2);
  assert.equal(puts[0], puts[1]);
  const next = await reopen(db, request);
  assert.equal(next(`recoveredStore().entry(${id}).phase`), 'saved');
  assert.equal(next(`recoveredStore().entry(${id}).draft`), draft);
  assert.deepEqual([...next(`recoveredStore().entry(${id}).labels`)], labels);
  assert.equal(next('syncBusy()'), false);
  const all = await journal(db, 'read').records('note_entry');
  assert.equal(all.length, 2);
  assert.ok(all.every(r => r.confirmed_put && r.data.remote?.version === 1 && r.data.pending.saveId === puts[0]));
});

test('重试只接受已被本次写入覆盖的原版，版本、编辑权或标签对不上则保留', async () => {
  const db = createMemoryDB(), {row, proof:{value:base}} = sample(['原标签']);
  const value = revision(base, '修改后'), operation = {kind:'put', text:value.text, version:1, saveId:randomUUID(), uncertain:true};
  const retry = {...row, version:1, localVersion:1, draft:value.text, pending:operation, serverText:base.text, contentHash:base.content_hash};
  const first = journal(db, 'first');
  await first.capture([{...retry, remote:base}]);
  const invalid = [{version:2}, {can_edit:false}, {text:'换过'}, {labels:['不同']}, {content_hash:'a'.repeat(64)},
    {id:randomUUID()}, {change_seq:8}, {deleted:true, deleted_at:stamp}, {labels_version:1}];
  for (const [i, other] of invalid.entries()) await journal(db, 'tab' + i).capture([{...retry, remote:{...base, ...other}}]);
  await first.confirmPut({operation, value, receipt:null}, actor, active);
  const rest = await first.records('note_entry', actor);
  assert.equal(rest.length, invalid.length);
  assert.ok(rest.every(r => r.draft_owner !== 'first'));
});

for (const scenario of ['同页继续写','核对中改字','另一端已更新','过时回执']) test('核对后再发 · ' + scenario, async () => {
  const db = createMemoryDB(), {row, proof:{value, receipt}} = sample(['甲']), id = JSON.stringify(row.id);
  const journalView = journal(db, 'original');
  await journalView.capture([row]);
  const puts = [];
  let current = value;
  async function request(path, options = {}) {
    const {pathname, searchParams} = new URL(path, 'http://localhost/');
    const category = searchParams.get('category') || 'life';
    if (pathname === '/daily-notes') return {date, category, version:0, text:'', can_edit:false, deleted:false};
    if (pathname === '/note-entries') return {date, category, labels_version:3, can_edit:true, entries:category === 'life' ? [current] : []};
    if (pathname.includes('/operations/')) return scenario === '过时回执' ? {...receipt, change_seq:6} : receipt;
    if (options.method === 'PUT') {
      puts.push(options.body);
      current = revision(current, options.body.text);
    }
    return current;
  }
  const run = await reopen(db, request);
  const item = `recoveredStore().entry(${id})`, edit = () => run(`recoveredStore().edit(${id}, '本机续写')`);
  if (scenario === '核对中改字') edit();
  await run(`recoveredStore().reconcile(${id})`);
  await run('offline.flushDrafts()');
  if (scenario !== '核对中改字') edit();
  if (scenario === '另一端已更新') current = revision(current, '另一端写入');
  assert.deepEqual(puts, []);
  assert.equal(run(item + '.recoveredBaseline.version'), scenario === '过时回执' ? 0 : 1);
  await run(`recoveredStore().save(${id})`);
  await run('offline.flushDrafts()');
  assert.equal(run(item + '.draft'), '本机续写');
  if (scenario === '同页继续写' || scenario === '核对中改字') {
    assert.deepEqual(puts.map(p => [p.version, p.text]), [[1, '本机续写']]);
    assert.notEqual(puts[0].save_id, row.pending.saveId);
    assert.equal(run(item + '.recoveredBaseline.contentHash'), current.content_hash);
    assert.equal(run('syncBusy()'), false);
  } else {
    assert.deepEqual(puts, []);
    assert.match(run(item + '.error'), /线上状态发生变化/);
    assert.equal(run('syncBusy()'), true);
  }
  const original = (await journalView.records('note_entry')).find(r => r.draft_owner === 'original');
  assert.deepEqual(original.data, row);
  assert.equal(Boolean(original.confirmed_put), scenario !== '过时回执');
});

async function recoveredHandwriting({unchanged = false, existing = false} = {}) {
  const db = createMemoryDB(), {row, proof:{value}} = sample(['生活','甲']);
  const draft = unchanged ? value.text : '半稿';
  const source = journal(db, 'original', scope, () => 10);
  const original = {...row, draft, phase:'dirty', pending:null, ...(existing ? {
    version:value.version, localVersion:value.version, serverText:value.text, contentHash:value.content_hash,
    createdAt:value.created_at, updatedAt:value.updated_at, durableText:value.text
  } : {})};
  await source.capture([original]);
  const [snapshot] = await source.records('note_entry');
  const server = {current:existing ? value : null, puts:[], deletes:[]};
  async function request(path, options = {}) {
    const {pathname, searchParams} = new URL(path, 'http://localhost/');
    const category = searchParams.get('category') || 'life';
    if (pathname === '/daily-notes') return {date, category, version:0, text:'', can_edit:false, deleted:false};
    if (pathname === '/note-entries') return {date, category, labels_version:3, can_edit:true,
      entries:server.current && !server.current.deleted && category === 'life' ? [server.current] : []};
    assert.equal(pathname, '/note-entries/' + row.id);
    if (options.method === 'DELETE') {
      assert.equal(options.body.version, server.current.version);
      server.deletes.push(structuredClone(options.body));
      server.current = revision({...server.current, deleted:true, deleted_at:stamp}, server.current.text);
      if (server.loseDelete) throw Object.assign(Error(), {status:503});
    }
    if (options.method === 'PUT') {
      const body = options.body;
      assert.equal(body.version, server.current?.version || 0);
      server.puts.push(structuredClone(body));
      await server.duringPut?.();
      server.current = server.current ? revision(server.current, body.text, body.labels) : value;
      assert.equal(server.current.text, body.text);
      if (server.response) return server.response(server.current);
    }
    if (!server.current) throw Object.assign(Error(), {status:404});
    return server.current;
  }
  const visit = () => reopen(db, request), run = await visit(), id = JSON.stringify(row.id);
  const item = 'recoveredStore().entry(' + id + ')';
  assert.equal(run(item + '.draft'), original.draft);
  const edit = (page, text) => page('recoveredStore().edit(' + id + ',' + JSON.stringify(text) + ')');
  const send = page => page('recoveredStore().save(' + id + ')');
  return {db, original, source, snapshot, server, run, visit, item, edit, send, value};
}

for (const scenario of ['原样发出','补完后本机再改','补完后另一端改','补完后同页改','已有条目继续改']) {
  test('找回手稿直接发送，晚到的旧备份不能盖住连续两次重开 · ' + scenario, async t => {
    const existing = scenario === '已有条目继续改', unchanged = scenario === '原样发出';
    const {source, snapshot, server, run, visit, item, edit, send, value} = await recoveredHandwriting({unchanged, existing});
    if (!unchanged) edit(run, existing ? '改好的原条目' : value.text);
    await run('offline.flushDrafts()');
    // Stall the final preflight backup's digest until after the server returns.
    const gate = Promise.withResolvers(), digest = crypto.subtle.digest.bind(crypto.subtle);
    let stalled = 0;
    t.mock.method(crypto.subtle, 'digest', async (algorithm, bytes) => {
      if (new TextDecoder().decode(bytes).startsWith('["' + value.id + '"')) {
        stalled++;
        await gate.promise;
      }
      return digest(algorithm, bytes);
    });
    try { await send(run); } finally { gate.resolve(); }
    await run('offline.flushDrafts()');
    assert.ok(stalled > 0);
    assert.equal(server.puts.length, 1);
    assert.equal(run('syncBusy()'), false);
    const all = await source.records('note_entry');
    assert.equal(all.length, 2);
    assert.deepEqual(all.find(r => r.key === snapshot.key), snapshot);
    const sent = all.find(r => r.confirmed_put);
    assert.equal(sent.data.pending.saveId, server.puts[0].save_id);
    assert.equal(sent.data.draft, server.current.text);
    assert.match(sent.confirmed_put.source_stamp, /^[a-f0-9]{64}$/);
    assert.deepEqual(await source.records('note_entry', actor), []);
    assert.deepEqual(await source.records('note_entry', '["other",true]'), all);
    assert.deepEqual(await source.records('note_entry', '["one",false]'), all);
    assert.deepEqual(await run('archivedDrafts()').then(rows => structuredClone(rows)), all.map(r => r.data));

    const second = '另一版文字';
    if (scenario === '补完后本机再改' || scenario === '补完后同页改') {
      const page = scenario === '补完后本机再改' ? await visit() : run;
      assert.equal(page(item + '.phase'), 'saved');
      edit(page, second);
      await send(page);
      await page('offline.flushDrafts()');
      assert.deepEqual(server.puts.map(p => p.version), [0,1]);
    } else server.current = revision(server.current, second, ['新标签']);
    const count = server.puts.length;
    for (let i = 0; i < 2; i++) {
      const page = await visit();
      assert.equal(page(item + '.phase'), 'saved');
      assert.equal(page(item + '.draft'), second);
      assert.deepEqual([...page(item + '.labels')], server.current.labels);
      assert.equal(page('syncBusy()'), false);
      assert.equal(server.puts.length, count);
      assert.deepEqual((await source.records('note_entry')).find(r => r.key === snapshot.key), snapshot);
    }
  });
}

test('直接发送期间继续写，最新手稿仍自动找回，不把它当成刚发出的文字', async () => {
  const {run, edit, send, server, value, visit, item, source} = await recoveredHandwriting();
  edit(run, value.text);
  server.duringPut = () => edit(run, '尚未发出的续写');
  await send(run);
  await run('offline.flushDrafts()');
  assert.equal(server.current.text, value.text);
  for (const page of [run, await visit(), await visit()]) {
    assert.equal(page(item + '.draft'), '尚未发出的续写');
    assert.equal(page('syncBusy()'), true);
  }
  const copies = await source.records('note_entry'), confirmed = copies.filter(r => r.confirmed_put);
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].data.draft, value.text);
  assert.equal(confirmed[0].data.pending.saveId, server.puts[0].save_id);
  assert.equal(confirmed[0].confirmed_put.hash, server.current.content_hash);
  const latest = copies.filter(r => r.data.draft === '尚未发出的续写');
  assert.equal(latest.length, 1);
  assert.equal(latest[0].confirmed_put, undefined);
  assert.deepEqual(await source.records('note_entry', actor), latest);
  assert.equal(copies.find(r => r.draft_owner === 'original').confirmed_put, undefined);
  assert.equal(server.puts.length, 1);
});

test('直接发送只关联当初找回的那一份，其他窗口和改过又改回的来源仍可恢复', async () => {
  const {db, source, original, snapshot, run, send, server} = await recoveredHandwriting({unchanged:true});
  server.duringPut = async () => {
    for (const [name, time] of [['early', 1], ['same', 10], ['late', 20]])
      await journal(db, name, scope, () => time).capture([{...original, draft:name}]);
  };
  await send(run);
  await run('offline.flushDrafts()');
  const names = async () => (await source.records('note_entry', actor)).map(r => r.draft_owner).sort();
  assert.deepEqual(await names(), ['early','late','same']);
  await source.discardSelected(snapshot);
  assert.deepEqual(await names(), ['early','late','same']);
  await source.capture([original]);
  assert.deepEqual(await names(), ['early','late','original','same']);
  const sent = (await source.records('note_entry')).find(r => r.confirmed_put);
  const {source_stamp, ...legacy} = sent.confirmed_put;
  for (const changed of [{...legacy, source_stamp:'0'.repeat(64)}, legacy]) {
    await db.transaction(['meta'], 'readwrite', tx => tx.put('meta', {...sent, confirmed_put:changed}));
    assert.equal((await names()).length, 5);
  }
});

test('发送期间来源被改写，原页确认不能让另一页的新字消失', async () => {
  const {run, visit, source, original, server, item, send} = await recoveredHandwriting({unchanged:true});
  server.duringPut = () => source.capture([{...original, draft:'另一个窗口的新字'}]);
  await send(run);
  await run('offline.flushDrafts()');
  const next = await visit();
  assert.equal(next(item + '.draft'), '另一个窗口的新字');
  assert.equal(next('syncBusy()'), true);
  assert.equal(server.puts.length, 1);
});

test('未核准的直接响应不产生来源证明，只有列表命中也不能推断已发', async () => {
  for (const change of [{content_hash:'0'.repeat(64)}, {save_id:randomUUID()}, {can_edit:false}, {change_seq:0}]) {
    const {run, send, server, source} = await recoveredHandwriting({unchanged:true});
    server.response = value => ({...value, ...change});
    await send(run);
    await run('offline.flushDrafts()');
    assert.equal(server.puts.length, 1);
    assert.equal((await source.records('note_entry', actor)).length, 2);
    assert.ok((await source.records('note_entry')).every(r => !r.confirmed_put));
  }
});

const firstReopenShowsSentText = async ({visit, item, server}) => {
  for (let i = 0; i < 2; i++) {
    const page = await visit();
    assert.equal(page(item + '.draft'), server.current.text);
    assert.equal(page(item + '.phase'), 'saved');
    assert.equal(page('syncBusy()'), false);
  }
};

test('分三次打开才写完，直接发送后最早的半稿不能再冒出来', async () => {
  const page = await recoveredHandwriting(), {run, visit, edit, send, server, item, value} = page;
  edit(run, '半稿加一句');                       // 第二次打开：接着写，没发就关
  await run('offline.flushDrafts()');
  const third = await visit();                   // 第三次打开：写完，发出
  assert.equal(third(item + '.draft'), '半稿加一句');
  edit(third, value.text);
  await send(third);
  await third('offline.flushDrafts()');
  assert.equal(server.puts.length, 1);
  await firstReopenShowsSentText(page);
});

test('第二次打开已写完但没发，第三次打开原样发出，最早的半稿不能再冒出来', async () => {
  const page = await recoveredHandwriting(), {run, visit, edit, send, server, item, value} = page;
  edit(run, value.text);
  await run('offline.flushDrafts()');
  const third = await visit();
  assert.equal(third(item + '.draft'), value.text);
  await send(third);
  await third('offline.flushDrafts()');
  assert.equal(server.puts.length, 1);
  await firstReopenShowsSentText(page);
});

test('发出后同页又写几句没发就关，重开把它发出，最早的半稿不能再冒出来', async () => {
  const page = await recoveredHandwriting(), {run, visit, edit, send, server, item, value} = page;
  edit(run, value.text);
  await send(run);
  edit(run, '后来补的几句');
  await run('offline.flushDrafts()');
  const third = await visit();
  assert.equal(third(item + '.draft'), '后来补的几句');
  await send(third);
  await third('offline.flushDrafts()');
  assert.deepEqual(server.puts.map(put => put.version), [0, 1]);
  await firstReopenShowsSentText(page);
});

async function continuedHandwriting(steps = 2) {
  const page = await recoveredHandwriting(), {visit, edit, source, item} = page;
  let run = page.run;
  const copies = [page.snapshot];
  for (let i = 0; i < steps; i++) {
    const text = '第' + (i + 1) + '次续写';
    edit(run, text);
    await run('offline.flushDrafts()');
    const middle = (await source.records('note_entry')).find(r => r.data.draft === text);
    assert.equal(middle.recovered_from.key, copies.at(-1).key);
    assert.equal(middle.recovered_from.write_id, copies.at(-1).write_id);
    copies.push(middle);
    run = await visit();
    assert.equal(run(item + '.draft'), text);
  }
  const finish = async () => {
    edit(run, page.value.text);
    await page.send(run);
    await run('offline.flushDrafts()');
    assert.equal(page.server.puts.length, 1);
  };
  return {...page, run, copies, finish};
}

test('多次续写只关联逐份验证的来源，其他窗口的旧稿、同刻稿和新稿都保留', async () => {
  const {db, original, source, run, copies, finish} = await continuedHandwriting(4);
  for (const [name, time] of [['旧', 1], ['同刻', copies[2].saved_at], ['新', copies.at(-1).saved_at + 1000]])
    await journal(db, name, scope, () => time).capture([{...original, draft:name}]);
  await finish();
  const all = await source.records('note_entry');
  assert.equal(all.length, 9);
  const sent = all.find(r => r.confirmed_put);
  assert.equal(sent.confirmed_put.ancestor_stamps.length, 4);
  for (const copy of copies) assert.deepEqual(all.find(r => r.key === copy.key), copy);
  assert.deepEqual((await source.records('note_entry', actor)).map(r => r.data.draft), ['新','同刻','旧']);
  assert.deepEqual(await source.records('note_entry', '["two",true]'), all);
  assert.deepEqual(await source.records('note_entry', '["one",false]'), all);
  assert.deepEqual(structuredClone(await run('archivedDrafts()')), all.map(r => r.data));
  const changed = {...sent.confirmed_put, ancestor_stamps:sent.confirmed_put.ancestor_stamps.slice(1)};
  await db.transaction(['meta'], 'readwrite', tx => tx.put('meta', {...sent, confirmed_put:changed}));
  assert.equal((await source.records('note_entry', actor)).length, all.length);
});

for (const mode of ['删除','改字','改标签','原样重写','换来源','循环']) test('发送前中间环节发生变化，停止向前追认 · ' + mode, async () => {
  const {db, source, copies, finish} = await continuedHandwriting();
  const [first, middle, last] = copies;
  if (mode === '删除') await source.discardSelected(middle);
  else {
    const changed = structuredClone(middle);
    if (mode === '改字') changed.data.draft = '另一页新手稿';
    if (mode === '改标签') changed.data.labels = ['另一页'];
    if (mode === '原样重写') changed.write_id = randomUUID();
    if (mode === '换来源') changed.recovered_from.stamp = 'a'.repeat(64);
    if (mode === '循环') changed.recovered_from = {key:last.key, write_id:last.write_id, stamp:'a'.repeat(64)};
    await db.transaction(['meta'], 'readwrite', tx => tx.put('meta', changed));
  }
  await finish();
  const recoverable = await source.records('note_entry', actor);
  assert.deepEqual(recoverable.map(r => r.key), mode === '删除' ? [first.key] : [middle.key, first.key]);
  assert.ok(recoverable.every(r => !r.confirmed_put));
});

test('确认后删除中间稿，保留原先的核实结果，同一键重写仍恢复新字', async () => {
  const page = await continuedHandwriting(), {source, copies, finish, db, item, visit} = page;
  await finish();
  const middle = copies[1];
  const archive = await visit();
  await archive('deleteArchiveRecords(archiveGroupKey(' + JSON.stringify(middle) + '), notesIdentityNow())');
  assert.equal(archive('archiveMessage'), '已删除 1 份。');
  assert.ok(!(await source.records('note_entry')).some(r => r.key === middle.key));
  await firstReopenShowsSentText(page);
  await journal(db, middle.draft_owner).capture([{...middle.data, draft:'后来写的新字'}]);
  assert.deepEqual((await source.records('note_entry', actor)).map(r => r.data.draft), ['后来写的新字']);
  const next = await visit();
  assert.equal(next(item + '.draft'), '后来写的新字');
  assert.equal(next('syncBusy()'), true);
});

test('只有相同条目和日期但没有来源证明的历史稿，不能按时间猜测已被续写', async () => {
  const page = await recoveredHandwriting(), {db, original, visit, edit, send, value, snapshot, source} = page;
  await journal(db, 'older-build').capture([{...original, draft:'旧版中间稿'}]);
  const run = await visit();
  edit(run, value.text);
  await send(run);
  await run('offline.flushDrafts()');
  assert.deepEqual(await source.records('note_entry', actor), [snapshot]);
});

test('发送中继续写，重开后再发续写，前面各份仍可导出并且不挡住新版', async () => {
  const page = await continuedHandwriting(), {server, item, run, edit, finish, visit, send, source, copies} = page;
  server.duringPut = () => edit(run, '发送中写的新字');
  await finish();
  server.duringPut = null;
  const next = await visit();
  assert.equal(next(item + '.draft'), '发送中写的新字');
  assert.equal(next('syncBusy()'), true);
  await send(next);
  await next('offline.flushDrafts()');
  assert.deepEqual(server.puts.map(p => p.version), [0,1]);
  await firstReopenShowsSentText(page);
  const all = await source.records('note_entry');
  for (const copy of copies) assert.deepEqual(all.find(r => r.key === copy.key), copy);
});

for (const resave of [false, true]) test((resave ? '续写后断网自动重存' : '断网后续写') + '，联网补完发送后两次重开都不再找回半稿', async () => {
  const page = await recoveredHandwriting(), {run, visit, edit, send, server, source, snapshot, item, value} = page;
  const middle = async () => (await source.records('note_entry')).find(r => r.data.draft === '中间稿');
  let previous;
  if (resave) {
    edit(run, '中间稿');
    await run('offline.flushDrafts()');
    previous = await middle();
    assert.equal(previous.recovered_from.write_id, snapshot.write_id);
  }
  run('offline.state.verifiedScope = null');
  if (resave) await run('readMixedNotes(' + JSON.stringify(date) + ')');
  else edit(run, '中间稿');
  await run('offline.flushDrafts()');
  const copy = await middle();
  assert.notEqual(copy.write_id, previous?.write_id);
  assert.equal(copy.recovered_from?.key, snapshot.key);
  assert.equal(copy.recovered_from.write_id, snapshot.write_id);
  assert.equal(copy.confirmed_put, undefined);
  assert.equal(server.puts.length, 0);

  const third = await visit();
  assert.equal(third(item + '.draft'), '中间稿');
  edit(third, value.text);
  await send(third);
  await third('offline.flushDrafts()');
  await firstReopenShowsSentText(page);
  assert.equal(server.puts.length, 1);
  const all = await source.records('note_entry');
  assert.equal(all.length, 3);
  assert.deepEqual(all.find(r => r.key === snapshot.key), snapshot);
  assert.deepEqual(all.find(r => r.key === copy.key), copy);
  assert.deepEqual(structuredClone(await third('archivedDrafts()')), all.map(r => r.data));
  assert.equal((await third('visibleArchive()')).length, 0);
  third('offline.state.verifiedScope = null');
  assert.equal((await third('visibleArchive()')).length, 3);
});

test('断网后本机账号、业务身份不匹配或身份缺失，不给中间稿关联来源', async () => {
  for (const identity of [{id:'two', publicBusiness:true}, {id:'one', publicBusiness:false}, null]) {
    const {run, edit, source, snapshot} = await recoveredHandwriting();
    run('offline.state.verifiedScope = null; offline.state.identity = ' + JSON.stringify(identity));
    edit(run, '未核对的中间稿');
    await run('offline.flushDrafts()');
    const [copy, original] = await source.records('note_entry');
    assert.equal(copy.data.draft, '未核对的中间稿');
    assert.equal(copy.recovered_from, undefined);
    assert.deepEqual(original, snapshot);
  }
});

test('断网时页面已切换账号、业务身份或范围，旧编辑器不能把来源带到新范围', async () => {
  for (const change of ['state.me = {id:"two", publicBusiness:true}', 'state.me = {id:"one"}', 'offline.state.scope = "b".repeat(64)']) {
    const {run, edit, source, snapshot} = await recoveredHandwriting();
    run('offline.state.verifiedScope = null; ' + change);
    edit(run, '旧编辑器里的字');
    await run('offline.flushDrafts()');
    assert.deepEqual(await source.records('note_entry'), [snapshot]);
  }
});

test('直接发送时失去范围核实，即使收到了成功响应也不能给本机副本标已发', async () => {
  const {run, edit, send, server, source, value} = await recoveredHandwriting();
  edit(run, value.text);
  server.duringPut = () => run('offline.state.verifiedScope = null');
  await send(run);
  await run('offline.flushDrafts()');
  assert.equal(server.puts.length, 1);
  const all = await source.records('note_entry');
  assert.equal(all.length, 2);
  assert.ok(all.every(r => !r.confirmed_put));
  assert.deepEqual(await source.records('note_entry', actor), all);
});

test('中间稿的来源标记被挪用、指回自身或身份范围不符时，不沿它追认其他草稿', async () => {
  for (const scenario of ['复制','自环','换账号','范围不符']) {
    const {db, source, run, edit, send, visit, value} = await recoveredHandwriting();
    edit(run, '中间稿');
    if (scenario === '范围不符') run('offline.state.verifiedScope = "b".repeat(64)');
    edit(run, '续写后的中间稿');
    await run('offline.flushDrafts()');
    const [middle, original] = await source.records('note_entry');
    if (scenario === '范围不符') assert.equal(middle.recovered_from, undefined);
    else if (scenario === '换账号') {
      const other = journal(db, middle.draft_owner);
      await other.capture([{...middle.data, recoverySource:{actor:'["two",true]', source:original}}]);
    }
    else {
      if (scenario === '复制') middle.write_id = randomUUID();
      else middle.recovered_from = {...middle.recovered_from, key:middle.key, write_id:middle.write_id};
      await db.transaction(['meta'], 'readwrite', tx => tx.put('meta', middle));
    }
    const next = await visit();
    edit(next, value.text);
    await send(next);
    await next('offline.flushDrafts()');
    assert.deepEqual(await source.records('note_entry', actor), [original]);
  }
});

for (const when of ['发送前','发送中','发送后']) test('同一份半稿在两窗分别续写，保留另一窗' + when + '的未发修改', async () => {
  const {run, visit, source, server, edit, send, item, value, snapshot} = await recoveredHandwriting();
  const other = await visit();
  const keepWriting = async () => {
    edit(other, '别窗未发的文字');
    await other('offline.flushDrafts()');
  };
  edit(run, '本页的中间稿');
  await run('offline.flushDrafts()');
  const last = await visit();
  assert.equal(last(item + '.draft'), '本页的中间稿');
  if (when === '发送前') await keepWriting();
  if (when === '发送中') server.duringPut = keepWriting;
  edit(last, value.text);
  await send(last);
  await last('offline.flushDrafts()');
  if (when === '发送后') await keepWriting();
  const recoverable = await source.records('note_entry', actor);
  assert.equal(recoverable.length, 1);
  assert.equal(recoverable[0].recovered_from.write_id, snapshot.write_id);
  assert.equal(recoverable[0].data.draft, '别窗未发的文字');
  for (let i = 0; i < 2; i++) {
    const next = await visit();
    assert.equal(next(item + '.draft'), '别窗未发的文字');
    assert.equal(next('syncBusy()'), true);
  }
  assert.equal(server.current.text, value.text);
  assert.equal(server.puts.length, 1);
});

test('另一个窗口从同一份半稿接着写、没发的字，本窗口发出后仍能找回', async () => {
  const {run, visit, edit, send, value, source} = await recoveredHandwriting();
  const other = await visit();                   // 另一个窗口也找回了同一份半稿
  edit(other, '另一个窗口接着写的字');
  await other('offline.flushDrafts()');
  edit(run, value.text);
  await send(run);
  await run('offline.flushDrafts()');
  const kept = (await source.records('note_entry', actor)).map(record => record.data.draft);
  assert.ok(kept.includes('另一个窗口接着写的字'));
});

test('中间那份从本机备份里删掉后，更早的半稿也不再冒出来', async () => {
  const page = await recoveredHandwriting(), {run, visit, edit, send, value, source} = page;
  edit(run, '半稿加一句');
  await run('offline.flushDrafts()');
  const third = await visit();
  edit(third, value.text);
  await send(third);
  await third('offline.flushDrafts()');
  const middle = (await source.records('note_entry')).find(record => record.data.draft === '半稿加一句');
  await source.discardSelected(middle);
  await firstReopenShowsSentText(page);
});

async function sentRecoveredNote() {
  const page = await recoveredHandwriting();
  page.edit(page.run, page.value.text);
  await page.send(page.run);
  await page.run('offline.flushDrafts()');
  assert.deepEqual(await page.source.records('note_entry', actor), []);
  return page;
}

test('已核实的找回稿显示另一端新版后，接着写沿用已看到的版本和标签', async () => {
  const page = await sentRecoveredNote(), {server, run, edit, send, item} = page;
  server.current = revision(server.current, '另一端的字', ['新标签']);
  await run('readMixedNotes(' + JSON.stringify(date) + ')');
  assert.equal(run(item + '.draft'), '另一端的字');
  edit(run, '接着写完');
  await send(run);
  await run('offline.flushDrafts()');
  assert.equal(run(item + '.error'), '');
  assert.deepEqual(server.puts.map(p => p.version), [0, 2]);
  assert.equal(server.current.text, '接着写完');
  assert.deepEqual(server.current.labels, ['新标签']);
  await firstReopenShowsSentText(page);
});

test('旧页未看见的新版本不能被续写覆盖，未发稿保留', async () => {
  const {server, run, edit, send, item, source} = await sentRecoveredNote();
  server.current = revision(server.current, '另一端的字');
  edit(run, '本页未发');
  await send(run);
  await run('offline.flushDrafts()');
  assert.match(run(item + '.error'), /线上状态发生变化/);
  assert.equal(server.puts.length, 1);
  assert.equal(server.current.text, '另一端的字');
  assert.deepEqual((await source.records('note_entry', actor)).map(r => r.data.draft), ['本页未发']);
});

test('找回稿发出后同页改字再撤回，保留手动备份，重开两次都没有误改的字', async () => {
  const page = await sentRecoveredNote(), {run, edit, source, server} = page;
  const archive = await source.records('note_entry');
  edit(run, '误改');
  await run('offline.flushDrafts()');
  assert.deepEqual((await source.records('note_entry', actor)).map(r => r.data.draft), ['误改']);
  edit(run, server.current.text);
  await run('offline.flushDrafts()');
  assert.deepEqual(await source.records('note_entry', actor), []);
  assert.deepEqual(await source.records('note_entry'), archive);
  await firstReopenShowsSentText(page);
  assert.equal(server.puts.length, 1);
});

for (const failure of [false, true]) test('找回稿发出后同页删除 · ' + (failure ? '回执丢失仍可核对' : '已确认不再待核对'), async () => {
  const {run, source, server, visit, original} = await sentRecoveredNote();
  const archive = await source.records('note_entry');
  server.loseDelete = failure;
  await run('recoveredStore().deleteEntry(' + JSON.stringify(original.id) + ')');
  await run('offline.flushDrafts()');
  assert.equal(server.current.deleted, true);
  assert.equal(server.deletes.length, 1);
  const pending = await source.records('note_entry', actor);
  if (failure) {
    assert.equal(pending.length, 1);
    assert.equal(pending[0].data.pending.kind, 'delete');
    assert.equal(pending[0].data.pending.saveId, server.deletes[0].save_id);
  } else {
    assert.deepEqual(pending, []);
    assert.deepEqual(await source.records('note_entry'), archive);
    for (let i = 0; i < 2; i++) {
      const next = await visit();
      assert.equal(next('syncBusy()'), false);
      assert.equal(next('recoveredStore().entry(' + JSON.stringify(original.id) + ')?.draft'), undefined);
    }
  }
  assert.equal(server.puts.length, 1);
  assert.equal(server.deletes.length, 1);
});

test('已发后原页紧接着改回，不等异步归档，也不能清掉另一窗口的新字', async () => {
  const {run, server, value, edit, send, source, db, original, snapshot} = await recoveredHandwriting();
  edit(run, value.text);
  await send(run);
  edit(run, '误改');
  edit(run, value.text);
  const other = journal(db, 'other-tab');
  await other.capture([{...original, draft:'另一页还在写'}]);
  await run('offline.flushDrafts()');
  const remaining = await source.records('note_entry', actor);
  assert.deepEqual(remaining.map(r => r.data.draft), ['另一页还在写']);
  assert.deepEqual((await source.records('note_entry')).find(r => r.key === snapshot.key), snapshot);
  assert.equal(server.puts.length, 1);
});

test('同页收到第二端新字后第三端又改了，必须重新核对，不能用刚看到的版本强写', async () => {
  const {server, run, edit, send, item, source} = await sentRecoveredNote();
  server.current = revision(server.current, '第二端');
  await run('readMixedNotes(' + JSON.stringify(date) + ')');
  assert.equal(run(item + '.draft'), '第二端');
  edit(run, '本页还在改');
  server.current = revision(server.current, '第三端');
  await send(run);
  await run('offline.flushDrafts()');
  assert.equal(server.puts.length, 1);
  assert.equal(server.current.text, '第三端');
  assert.match(run(item + '.error'), /线上状态发生变化/);
  assert.deepEqual((await source.records('note_entry', actor)).map(r => r.data.draft), ['本页还在改']);
});

test('找回稿发出后另一次保存拿到错误摘要，不应抹掉待核实的内容', async () => {
  const {server, run, edit, send, source} = await sentRecoveredNote();
  server.response = value => ({...value, content_hash:'0'.repeat(64)});
  edit(run, '还需核对');
  await send(run);
  await run('offline.flushDrafts()');
  const pending = await source.records('note_entry', actor);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].data.pending.saveId, server.puts[1].save_id);
  assert.equal(pending[0].data.draft, '还需核对');
  assert.equal(pending[0].confirmed_put, undefined);
});

test('后续改标签再改回只清掉本次本机草稿，原始找回稿仍能导出', async () => {
  const page = await sentRecoveredNote(), {run, server, source, original} = page;
  const archive = await source.records('note_entry');
  const label = labels => run('recoveredStore().relabelDraft(' + JSON.stringify(original.id) + ',' + JSON.stringify(labels) + ')');
  label(['出行']);
  await run('offline.flushDrafts()');
  assert.equal((await source.records('note_entry', actor)).length, 1);
  label(server.current.labels);
  await run('offline.flushDrafts()');
  assert.deepEqual(await source.records('note_entry', actor), []);
  assert.deepEqual(await source.records('note_entry'), archive);
  await firstReopenShowsSentText(page);
});

for (const after of ['还原','删除','重发','请求中还原','写入失败','失去回执']) {
  test('找回稿首笔发出后回信前继续编辑 · ' + after, async () => {
    const page = await recoveredHandwriting(), {source, server, edit, send, run, value, visit, item, snapshot, original} = page;
    const next = '回信之前写的新字';
    edit(run, value.text);
    server.duringPut = async () => {
      edit(run, next);
      await run('offline.flushDrafts()');
      if (after === '请求中还原') edit(run, value.text);
      if (after === '写入失败' || after === '失去回执') throw Object.assign(Error(), {status:after === '写入失败' ? 400 : 503});
    };
    await send(run);
    server.duringPut = null;
    if (after === '还原') edit(run, value.text);
    if (after === '重发') await send(run);
    if (after === '删除') await run('recoveredStore().deleteEntry(' + JSON.stringify(original.id) + ')');
    await run('offline.flushDrafts()');
    const all = await source.records('note_entry'), pending = await source.records('note_entry', actor);
    assert.deepEqual(all.find(r => r.key === snapshot.key), snapshot);
    assert.equal(server.puts.length, after === '重发' ? 2 : 1);
    if (after === '写入失败' || after === '失去回执') {
      assert.equal(server.current, null);
      assert.ok(all.every(r => !r.confirmed_put));
      assert.equal(pending.filter(r => r.data.draft === next).length, 1);
      assert.equal(pending.some(r => r.data.draft === value.text), false);
      assert.equal((await visit())(item + '.draft'), next);
    } else {
      assert.deepEqual(pending, []);
      assert.equal(server.current.text, after === '重发' ? next : value.text);
      for (let i = 0; i < 2; i++) {
        const reopened = await visit();
        if (after === '删除') assert.equal(!!reopened(item), false);
        else assert.equal(reopened(item + '.draft'), server.current.text);
        assert.equal(reopened('syncBusy()'), false);
      }
    }
  });
}

// 页面断过网：断网事件清空 verifiedScope；离上次同步不到 15 分钟时，恢复联网不会重新核实。
const notRechecked = run => run('offline.state.verifiedScope = null');
const recheckedLater = run => run('offline.state.verifiedScope = offline.state.scope');

test('断网恢复后第一次发出，同页再改再发，重开两次都显示第二次的字', async () => {
  const {run, edit, send, server, visit, item, value} = await recoveredHandwriting();
  notRechecked(run);
  edit(run, value.text);
  await send(run);
  await run('offline.flushDrafts()');
  recheckedLater(run);
  edit(run, '第二次的新字');
  await send(run);
  await run('offline.flushDrafts()');
  assert.equal(server.puts.length, 2);
  assert.equal(server.current.text, '第二次的新字');
  for (let i = 0; i < 2; i++) {
    const page = await visit();
    assert.equal(page(item + '.draft'), '第二次的新字');
    assert.equal(page('syncBusy()'), false);
  }
});

test('断网恢复后连发两次都没重新核实，重开可以待核对，但要显示第二次的字', async () => {
  const {run, edit, send, server, visit, item, value} = await recoveredHandwriting();
  notRechecked(run);
  edit(run, value.text);
  await send(run);
  edit(run, '第二次的新字');
  await send(run);
  await run('offline.flushDrafts()');
  assert.equal(server.current.text, '第二次的新字');
  const page = await visit();
  assert.equal(page(item + '.draft'), '第二次的新字');
});

test('断网恢复后第一次发出，同页改了没发，下一页发出后再重开，不能冒出第一次的旧字', async () => {
  const {run, edit, send, server, visit, item, value} = await recoveredHandwriting();
  notRechecked(run);
  edit(run, value.text);
  await send(run);
  await run('offline.flushDrafts()');
  edit(run, '留到下一页再发');
  await run('offline.flushDrafts()');
  const next = await visit();
  assert.equal(next(item + '.draft'), '留到下一页再发');
  await send(next);
  await next('offline.flushDrafts()');
  assert.equal(server.current.text, '留到下一页再发');
  for (let i = 0; i < 2; i++) {
    const page = await visit();
    assert.equal(page(item + '.draft'), '留到下一页再发');
    assert.equal(page('syncBusy()'), false);
  }
});

for (const check of ['同账号','换范围','换账号','核实失败']) {
  test('找回稿提交前只在断网丢失身份核实时复核 · ' + check, async () => {
    const {server, run, edit, send, value, source, item, snapshot} = await recoveredHandwriting();
    notRechecked(run);
    run(`offline.probes = 0; offline.verifyDraftScope = async () => {
      offline.probes++;
      ${check === '核实失败' ? "throw Error('unavailable')" : ''}
      ${check === '换范围' ? "offline.state.scope = 'b'.repeat(64)" : ''}
      ${check === '换账号' ? "offline.state.identity = {id:'two', publicBusiness:true}" : ''}
      offline.state.verifiedScope = offline.state.scope;
    }`);
    edit(run, value.text);
    await send(run);
    await run('offline.flushDrafts()');
    assert.equal(run('offline.probes'), 1);
    if (check === '同账号') {
      assert.deepEqual(await source.records('note_entry', actor), []);
      assert.equal(server.puts.length, 1);
      edit(run, '同页第二笔'); await send(run);
      assert.equal(run('offline.probes'), 1);
      assert.equal(server.puts.length, 2);
    } else {
      assert.equal(server.puts.length, 0);
      assert.equal(run(item + '.draft'), value.text);
      assert.ok((await source.records('note_entry')).every(r => !r.confirmed_put));
    }
    assert.deepEqual((await source.records('note_entry')).find(r => r.key === snapshot.key), snapshot);
  });
}

test('已核实的第一笔保留证明，第二笔丢失身份不会覆盖第一笔备份', async () => {
  const {run, source, send, edit, server, item, visit} = await sentRecoveredNote();
  const first = (await source.records('note_entry')).find(r => r.confirmed_put);
  notRechecked(run);
  edit(run, '第二笔暂未重新核实'); await send(run);
  await run('offline.flushDrafts()');
  assert.equal(server.current.text, '第二笔暂未重新核实');
  assert.deepEqual((await source.records('note_entry')).find(r => r.key === first.key), first);
  assert.equal((await source.records('note_entry', actor)).length, 1);
  assert.equal((await visit())(item + '.draft'), '第二笔暂未重新核实');
});

test('浮窗编辑框收到新版本要同步可见内容和光标，输入法合成时不重绘', async () => {
  const {run} = await sentRecoveredNote();
  run(`const floatingInput = {value:'旧版', ownerDocument:{}, selectionStart:1, selectionEnd:2, selectionDirection:'backward', scrollTop:40,
    setSelectionRange(a,b,c){ this.selected = [a,b,c]; }};
    floatingInput.ownerDocument.activeElement = floatingInput;
    reflectNoteText(floatingInput, '其他设备的新版', true);`);
  assert.equal(run('floatingInput.value'), '旧版');
  run("reflectNoteText(floatingInput, '其他设备的新版', false)");
  assert.equal(run('floatingInput.value'), '其他设备的新版');
  assert.deepEqual([...run('floatingInput.selected')], [1,2,'backward']);
});

test('输入法刚开始合成，新版到达也不能用旧字覆盖它', async () => {
  const {run, item, source, original, server, send} = await sentRecoveredNote();
  const selection = JSON.stringify(original.id);
  run('recoveredStore().edit(' + selection + ',' + item + '.draft,{composing:true})');
  server.current = revision(server.current, '其他设备的新版');
  await run('readMixedNotes(' + JSON.stringify(date) + ')');
  run('recoveredStore().edit(' + selection + ', "输入法里的字")');
  await send(run); await run('offline.flushDrafts()');
  assert.equal(server.puts.length, 1);
  assert.equal(server.current.text, '其他设备的新版');
  assert.equal(run(item+'.draft'), '输入法里的字');
  assert.ok((await source.records('note_entry', actor)).some(r => r.data.draft === '输入法里的字'));
});

function lostReceiptServer(value, receipt, stored) {
  const server = {current:stored ? value : null, puts:[], duringPut:null};
  server.request = async (path, options = {}) => {
    const {pathname, searchParams} = new URL(path, 'http://localhost/');
    const category = searchParams.get('category') || 'life';
    if (pathname === '/daily-notes') return {date, category, version:0, text:'', can_edit:false, deleted:false};
    if (pathname === '/note-entries') return {date, category, labels_version:3, can_edit:true,
      entries:server.current && category === 'life' ? [server.current] : []};
    if (pathname.includes('/operations/')) return server.current ? receipt : {found:false, labels_version:3};
    if (options.method === 'PUT') {
      server.puts.push(structuredClone(options.body));
      server.current = server.current ? revision(server.current, options.body.text) : value;
      if (server.duringPut) {
        const body = server.duringPut;
        server.duringPut = null;
        await body();
        throw Object.assign(Error(), {status:503});
      }
      return server.current;
    }
    if (!server.current) throw Object.assign(Error(), {status:404});
    return server.current;
  };
  return server;
}

async function reopenedTwice(db, server, id, last) {
  const item = `recoveredStore().entry(${id})`, puts = server.puts.length;
  for (let i = 0; i < 2; i++) {
    const page = await reopen(db, server.request);
    assert.equal(page(item + '.draft'), last);
    assert.equal(page(item + '.phase'), 'saved');
    assert.equal(page('syncBusy()'), false);
    assert.equal(server.puts.length, puts);
  }
}

// The uncertain PUT and the subsequent edit can share a local draft slot.
for (const stored of [true, false]) for (const finish of ['原样发出','写完发出','关页重开后写完发出']) {
  test('没收到回执时又接着写，' + (stored ? '核对到回执' : '用原保存号重试') + '后' + finish + '，重开两次都是最后的字', async () => {
    const db = createMemoryDB(), {row, proof:{value, receipt}} = sample(['甲']), id = JSON.stringify(row.id);
    await journal(db, 'original', scope, () => 10).capture([row]);
    const server = lostReceiptServer(value, receipt, stored), item = `recoveredStore().entry(${id})`;
    let page = await reopen(db, server.request);
    const edit = text => page(`recoveredStore().edit(${id}, ${JSON.stringify(text)})`);
    assert.equal(page(item + '.phase'), 'unknown');
    edit('中间写的乙');
    await page('offline.flushDrafts()');
    await page(`recoveredStore().reconcile(${id})`);
    if (!stored) await page(`recoveredStore().retryPending(${id})`);
    await page('offline.flushDrafts()');
    assert.equal(server.current.text, value.text);
    assert.equal(page(item + '.phase'), 'dirty');
    assert.equal(page(item + '.draft'), '中间写的乙');
    if (finish === '关页重开后写完发出') page = await reopen(db, server.request);
    const last = finish === '原样发出' ? '中间写的乙' : '最后发出的丙';
    if (finish !== '原样发出') edit(last);
    await page('offline.flushDrafts()');
    await page(`recoveredStore().save(${id})`);
    await page('offline.flushDrafts()');
    assert.equal(server.current.text, last);
    assert.equal(server.puts.length, stored ? 1 : 2);
    assert.equal(page('syncBusy()'), false);
    await reopenedTwice(db, server, id, last);
  });
}

// The response can fail after submission while the writer is still typing.
test('找回稿第一笔回了 503 但已存下，途中又写了字，自动核对成功后写完再发，重开两次都是最后的字', async () => {
  const db = createMemoryDB(), {row, proof:{value, receipt}} = sample(['甲']), id = JSON.stringify(row.id);
  await journal(db, 'original', scope, () => 10).capture([{...row, draft:'半稿', pending:null, phase:'dirty'}]);
  const server = lostReceiptServer(value, receipt, false), item = `recoveredStore().entry(${id})`;
  const page = await reopen(db, server.request);
  const edit = text => page(`recoveredStore().edit(${id}, ${JSON.stringify(text)})`);
  assert.equal(page(item + '.draft'), '半稿');
  edit(value.text);
  server.duringPut = async () => { edit('途中写的乙'); await page('offline.flushDrafts()'); };
  await page(`recoveredStore().save(${id})`);
  await page('offline.flushDrafts()');
  assert.equal(server.current.text, value.text);
  assert.equal(page(item + '.phase'), 'dirty');
  assert.equal(page(item + '.draft'), '途中写的乙');
  edit('最后发出的丙');
  await page('offline.flushDrafts()');
  await page(`recoveredStore().save(${id})`);
  await page('offline.flushDrafts()');
  assert.equal(server.puts.length, 2);
  assert.equal(server.current.text, '最后发出的丙');
  assert.equal(page('syncBusy()'), false);
  await reopenedTwice(db, server, id, '最后发出的丙');
});

function reopenDisconnected(db, cache) {
  return reopen(db, async path => {
    if (path.startsWith('/daily-notes')) return {date, category:'life', text:'', version:0, can_edit:false, deleted:false};
    throw Object.assign(Error(), {code:'NETWORK_UNAVAILABLE'});
  }, cache);
}

for (const step of ['直接写完', '核对前再关页', '核对后再关页', '最后一笔丢回执', '最后一笔丢回执重开核对']) test('待核对时续写后先关页，重开核对成功再写完发送，不能再冒中间稿 · ' + step, async () => {
  const db = createMemoryDB(), {row, proof:{value, receipt}} = sample(['甲']), id = JSON.stringify(row.id);
  const source = journal(db, 'original', scope, () => 10);
  await source.capture([row]);
  const server = lostReceiptServer(value, receipt, true), item = `recoveredStore().entry(${id})`;
  let page = await reopen(db, server.request);
  page(`recoveredStore().edit(${id}, '中间稿')`);
  await page('offline.flushDrafts()');
  const [middle] = await source.records('note_entry');
  page = await reopen(db, server.request);
  assert.equal(page(item + '.draft'), '中间稿');
  assert.equal(page(item + '.phase'), 'unknown');
  const closeAgain = async () => {
    page(`recoveredStore().edit(${id}, '中间稿续写')`);
    await page('offline.flushDrafts()');
    page = await reopen(db, server.request);
    assert.equal(page(item + '.draft'), '中间稿续写');
  };
  if (step === '核对前再关页') await closeAgain();
  await page(`recoveredStore().reconcile(${id})`);
  assert.equal(page(item + '.phase'), 'dirty');
  if (step === '核对后再关页') await closeAgain();
  page(`recoveredStore().edit(${id}, '最后发出的字')`);
  if (step.includes('丢回执')) server.duringPut = async () => { receipt.found = null; };
  await page(`recoveredStore().save(${id})`);
  await page('offline.flushDrafts()');
  if (step.includes('丢回执')) {
    assert.equal(page(item + '.phase'), 'unknown');
    if (step.endsWith('重开核对')) page = await reopen(db, server.request);
    const {version, content_hash, change_seq} = server.current;
    Object.assign(receipt, {found:true, version, content_hash, change_seq, save_id:server.puts[0].save_id});
    await page(`recoveredStore().reconcile(${id})`);
    await page('offline.flushDrafts()');
  }
  assert.equal(server.puts.length, 1);
  assert.deepEqual((await source.records('note_entry')).find(r => r.key === middle.key), middle);
  await reopenedTwice(db, server, id, '最后发出的字');
  await journal(db, 'other-window').capture([{...middle.data, draft:'其他窗口还在写'}]);
  assert.deepEqual((await source.records('note_entry', actor)).map(r => r.data.draft), ['其他窗口还在写']);
  assert.equal((await reopen(db, server.request))(item + '.draft'), '其他窗口还在写');
});

for (const restart of [false, true]) test('第二版发出后断网打开只显示新字 · ' + (restart ? '重开再发' : '同页再发'), async () => {
  const {db, run, source, snapshot, server, visit, item, edit, send} = await sentRecoveredNote();
  const cache = createNotesCache({db, getScope:() => scope});
  await cache.write('/note-entries?category=life&date=' + date, null,
    {date, category:'life', can_edit:true, entries:restart ? [server.current] : []});
  const page = restart ? await visit() : run;
  edit(page, '第二版');
  await send(page);
  await page('offline.flushDrafts()');
  const offline = await reopenDisconnected(db, cache);
  assert.deepEqual([...offline(item + '.labels')], server.current.labels);
  assert.equal(offline(item + '.draft'), '第二版');
  assert.equal(offline(item + '.pending'), null);
  assert.equal(offline(item + '.dirty'), false);
  assert.deepEqual(structuredClone(await offline('archivedDrafts()')), (await source.records('note_entry')).map(r => r.data));
  assert.equal((await source.records('note_entry', actor)).length, 0);
  assert.deepEqual((await source.records('note_entry')).find(r => r.key === snapshot.key), snapshot);
  assert.equal((await visit())(item + '.draft'), '第二版');
  assert.equal(server.puts.length, 2);
});

test('找回稿的后续回执不能覆盖其他账号、本机队列、冲突或更新的缓存', async () => {
  const {db, source, value} = await sentRecoveredNote();
  const next = revision(value, '后来发送的字');
  const proof = {cacheOnly:true, value:next, receipt:null,
    operation:{kind:'put', version:value.version, saveId:randomUUID(), text:next.text, labels:next.labels}};
  const cache = createNotesCache({db, getScope:() => scope});
  await cache.write('/note-entries/' + value.id, null, value);
  const read = () => db.transaction(['entities'], 'readonly', tx => tx.getAll('entities'));
  const [first] = await read();
  await source.confirmPut(proof, '["two",true]', active);
  await source.confirmPut({...proof, value:{...next, content_hash:value.content_hash}}, actor, active);
  assert.deepEqual(await read(), [first]);
  for (const change of [{dirty:true, local:{...value, text:'只在本机'}}, {conflict:'待处理'}, {server:revision(next, '另一端的新字')}]) {
    const current = {...first, ...change};
    await db.transaction(['entities'], 'readwrite', tx => tx.put('entities', current));
    await source.confirmPut(proof, actor, active);
    assert.deepEqual(await read(), [current]);
  }
});

function recentNotesBatch(notes) {
  const data = {todos:[], work_notes:[], work_reminders:[], memo_groups:[], memos:[], unscheduled_todos:[], note_labels:[]};
  data.life_notes = notes.map(({id, text, version, change_seq}) => {
    const row = {entity_id:'note-entry:' + id, entity_type:'life_note', source:'note_entry', source_id:id, category:'life',
      date, text, version, change_seq, created_at:stamp, updated_at:stamp, deleted_at:null};
    return {...row, content_hash:createHash('sha256').update(JSON.stringify(row, Object.keys(row).sort())).digest('hex')};
  }).sort((a, b) => a.entity_id.localeCompare(b.entity_id));
  const from = new Date(Date.parse(date) - 59 * 86400000).toISOString().slice(0, 10);
  const index = projectWorkbenchSnapshot(data, {scope_id:scope, generated_at:stamp, version:2}, snapshotBudget());
  return {batch_format:'haoduoyu-workbench-window-v1', coverage:{from, to:date}, index, data};
}

for (const firstInSnapshot of [false, true]) test('另一窗口更新近期快照后，离线仍显示当天全部笔记和第二版 · ' +
    (firstInSnapshot ? '快照里有第一版' : '快照里还没有这条'), async () => {
  const {db, run, item, value, edit, send, server} = await recoveredHandwriting();
  const path = '/note-entries?category=life&date=' + date;
  const other = ['别的笔记一', '别的笔记二'].map(text => revision(sample().proof.value, text));
  const cache = createNotesCache({db, getScope:() => scope, now:() => 10});
  await cache.write(path, null, {date, category:'life', can_edit:true, entries:other});
  let time = 1000000;
  const sync = createWindowSnapshotSync({db, getScope:() => scope, now:() => time,
    request:async () => recentNotesBatch(server.current ? [...other, server.current] : other)});
  if (!firstInSnapshot) assert.equal((await sync.pull()).status, 'synced');
  edit(run, value.text);
  await send(run);
  await run('offline.flushDrafts()');
  if (firstInSnapshot) assert.equal((await sync.pull()).status, 'synced');
  edit(run, '第二版');
  await send(run);
  await run('offline.flushDrafts()');
  const page = await reopenDisconnected(db, cache);
  assert.equal(page(`recoveredStore().page('${date}').error`), '');
  assert.equal(page(item + '.draft'), '第二版');
  assert.equal(page(item + '.pending'), null);
  for (const note of other) assert.equal(page(`recoveredStore().entry('${note.id}').draft`), note.text);
  assert.equal(server.puts.length, 2);

  // A newer API row cannot borrow the old confirmation. A subsequent
  // valid snapshot excluding the note must still return its two neighbors.
  if (!firstInSnapshot) {
    const newer = revision(server.current, '来自另一端');
    await cache.write('/note-entries/' + newer.id, null, newer);
    await assert.rejects(cache.read(path), {code:'OFFLINE_CACHE_MISS'});
  }
  time += 1000000;
  server.current = null;
  assert.equal((await sync.pull()).status, 'synced');
  assert.deepEqual((await cache.read(path)).data.entries.map(r => r.id).sort(), other.map(r => r.id).sort());
});
