import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {createMemoryDB} from '../web/offline/db.mjs';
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
async function reopen(db, request) {
  const drafts = journal(db, randomUUID());
  const offline = {state:{scope, verifiedScope:scope, identity:{id:'one', publicBusiness:true}},
    retainDrafts:drafts.capture, retainedDraftRecords:drafts.records, retainedDrafts:drafts.list,
    confirmRecoveredPut:drafts.confirmPut, flushDrafts:drafts.flush};
  const document = {addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }};
  const context = vm.createContext({offline, syntheticRequest:request, document, window:new EventTarget(), location:{href:'http://localhost/'},
    setTimeout() {}, clearTimeout() {}, EventTarget, Event, AbortController, DOMException, URLSearchParams, URL, crypto, Blob, structuredClone, TextEncoder});
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  await run(`
    state.me = offline.state.identity; state.page = 'notes'; getOfflineRuntime = () => offline;
    api = apiNetwork = syntheticRequest; paintDailyNotesPage = () => {};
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
