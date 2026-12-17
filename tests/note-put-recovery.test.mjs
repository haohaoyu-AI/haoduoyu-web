import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createDraftJournal} from '../web/offline/drafts.mjs';
import {dailyNotesToday} from '../web/core/daily-notes-state.mjs';
import {frontendSource} from './frontend-client.mjs';

// 以前重开会把早已关掉的页面留下的草稿摆回编辑框、等主人核对，那些用例随这个做法一起去掉了；
// 现在由后台清理处理（逐条规则见 notes-draft-cleanup.test.mjs），这里留下备份本身的核实规则和页面里的走法。

const scope = 'a'.repeat(64), actor = '["one",true]', date = dailyNotesToday(), stamp = date + 'T00:00:00.000Z';
// 测试不用真的页面锁（同一个进程里的「页面」会全算开着）：早已关掉的页面靠很早的保存时间认出来。
const journal = (db, draftOwner, owner = scope, now = Date.now) => createDraftJournal({db, getScope: () => owner, draftOwner, now, locks: null});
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
// 「待上传」一行用到的那点页面元素：能建、能挂属性、能往上找。
function element(tag) {
  const names = new Set();
  return {tagName: tag.toUpperCase(), dataset: {}, children: [], parentNode: null, disabled: false, textContent: '', innerHTML: '',
    className: '', setAttribute(name) { names.add(name); }, hasAttribute: name => names.has(name),
    append(...nodes) { for (const node of nodes) { node.parentNode = this; this.children.push(node); } },
    closest(selector) {
      for (let node = this; node; node = node.parentNode) if (selector === 'button' ? node.tagName === 'BUTTON' : 'pendingKey' in node.dataset) return node;
      return null;
    }};
}
const findNode = (node, match) => match(node) ? node : node.children.map(child => findNode(child, match)).find(Boolean);
const pause = () => { let open; const gate = new Promise(resolve => { open = resolve; }); return {gate, open}; };
async function until(check) {
  for (let turn = 0; !check(); turn++) {
    if (turn > 2000) throw new Error('等太久了');
    await new Promise(resolve => setTimeout(resolve, 1));
  }
}
// Use the actual controller and sync guard. Each new VM gets its own page and draft owner.
// closedLater：这一页后面会被当成早已关掉（它记下的草稿算很早以前的）。
async function reopen(db, request, cache = null, {closedLater = false} = {}) {
  const drafts = journal(db, randomUUID(), scope, closedLater ? () => 10 : Date.now);
  const offline = {state:{scope, online:!cache, verifiedScope:cache ? null : scope, identity:{id:'one', publicBusiness:true}},
    retainDrafts:drafts.capture, retainedDraftRecords:drafts.records, retainedDrafts:drafts.list,
    confirmRecoveredPut:drafts.confirmPut, purgeUserDeletedNoteDrafts:drafts.purgeUserDeleted,
    discardSelectedDraft:drafts.discardSelected, flushDrafts:drafts.flush, dropDraftSnapshots:drafts.dropSnapshots, trimDraftSnapshots:drafts.trimSnapshots,
    liveDraftOwners:drafts.liveOwners, draftSnapshotsUnchanged:drafts.unchanged, noteQueueBusy:async () => false};
  const document = {addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, createElement: element};
  const context = vm.createContext({offline, syntheticRequest:request, syntheticCache:cache, document, window:new EventTarget(), location:{href:'http://localhost/'},
    setTimeout() {}, clearTimeout() {}, EventTarget, Event, AbortController, DOMException, URLSearchParams, URL, crypto, Blob, structuredClone, TextEncoder});
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  await run(`
    state.me = offline.state.identity; state.page = 'notes'; getOfflineRuntime = () => offline;
    apiNetwork = syntheticRequest;
    api = syntheticCache ? async path => path.startsWith('/note-entries') ? (await syntheticCache.read(path)).data : syntheticRequest(path) : apiNetwork;
    paintDailyNotesPage = () => {};
    readNoteLabels = async () => {};
    const recoveredStore = () => entryStores.get('life');
    loadFloatingNotes()
  `);
  await drafts.flush();
  return run;
}
// 网站上新建的一条（版本 1）。
function created(id, text, labels = []) {
  return revision({...sample(labels).proof.value, id, version:0, change_seq:0}, text, labels);
}
// 一个按编号存取的假网站：版本对不上回 409，找不到回 404。
function fakeSite(rows = []) {
  const entries = new Map(rows.map(row => [row.id, row])), puts = [];
  async function request(path, options = {}) {
    const {pathname, searchParams} = new URL(path, 'http://localhost/');
    const category = searchParams.get('category') || 'life';
    if (pathname === '/daily-notes') return {date, category, version:0, text:'', can_edit:false, deleted:false};
    if (pathname === '/note-entries') return {date, category, labels_version:3, can_edit:true,
      entries:[...entries.values()].filter(row => row.category === category && row.date === searchParams.get('date') && !row.deleted)};
    if (pathname.includes('/operations/')) return {found:false, labels_version:3};
    const id = pathname.split('/').at(-1), current = entries.get(id);
    if (options.method === 'PUT') {
      const body = options.body;
      puts.push([id, structuredClone(body)]);
      if ((current?.version || 0) !== body.version) throw Object.assign(Error('该条记录已在其他位置更新'), {status:409, code:'VERSION_CONFLICT'});
      entries.set(id, current ? revision(current, body.text, body.labels) : created(id, body.text, body.labels));
      return entries.get(id);
    }
    if (!current) throw Object.assign(Error('该条记录不存在'), {status:404});
    return current;
  }
  return {entries, puts, request};
}

test('重开不把早已关掉的页面留下的草稿摆回编辑框；后台核对：网站上有的清掉，没有的补传，后来改过的留着', async () => {
  const landed = sample(['甲']), other = sample(['乙']);
  const fresh = {...sample().row, draft:'关页前没发的字', pending:null, phase:'dirty'};
  const changed = {...other.row, version:1, localVersion:1, serverText:other.proof.value.text, contentHash:other.proof.value.content_hash,
    draft:'本机没发的字', pending:null, phase:'dirty'};
  const typing = {...sample().row, draft:'另一页正在写', pending:null, phase:'dirty'};
  const site = fakeSite([landed.proof.value, revision(other.proof.value, '另一端改过的字')]), db = createMemoryDB();
  await journal(db, 'closed', scope, () => 10).capture([landed.row, fresh, changed]);
  await journal(db, 'open-tab').capture([typing]);
  const run = await reopen(db, site.request), entry = (page, row) => `recoveredStore().entry(${JSON.stringify(row.id)})`;
  assert.equal(run(entry(run, fresh)), undefined, '没发过的新条不摆回编辑框');
  assert.equal(run(entry(run, landed.row) + '.draft'), landed.proof.value.text);
  assert.equal(run(entry(run, changed) + '.draft'), '另一端改过的字', '编辑框里是网站上的字');
  assert.equal(run(entry(run, changed) + '.phase'), 'saved');
  assert.equal(run('syncBusy()'), false);
  assert.deepEqual(site.puts, []);
  await run('runDraftCleanup(true)');
  assert.deepEqual(site.puts.map(([id, body]) => [id, body.version, body.date, body.text]), [[fresh.id, 0, date, '关页前没发的字']]);
  const left = async () => (await journal(db, 'view').records('note_entry')).map(record => record.data.draft).sort();
  assert.deepEqual(await left(), ['另一页正在写', '本机没发的字'].sort(), '还开着的页面和拿不准的都留着');
  await run('runDraftCleanup(true)');
  assert.equal(site.puts.length, 1, '再核对一遍也不会重复传');
  assert.deepEqual(await left(), ['另一页正在写', '本机没发的字'].sort());
  const next = await reopen(db, site.request);
  assert.equal(next(entry(next, fresh) + '.draft'), '关页前没发的字');
  assert.equal(next(entry(next, fresh) + '.phase'), 'saved');
});

test('旧格式那天读不到，也不再记一份空草稿', async () => {
  const db = createMemoryDB(), site = fakeSite();
  const run = await reopen(db, (path, options) => path.startsWith('/daily-notes') ?
    Promise.reject(Object.assign(Error(), {status:503})) : site.request(path, options));
  await run('offline.flushDrafts()');
  assert.deepEqual(await journal(db, 'view').records('legacy'), []);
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

for (const relabel of [false, true]) test('已有条目点发送遇 503 就关了页，重开后留给主人，点 ↻ 才补传' + (relabel ? '改的标签' : '改的字'), async () => {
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
      puts.push(structuredClone(options.body));
      if (puts.length === 1) throw Object.assign(Error(), {status:503});
      assert.equal(options.body.version, current.version);
      current = revision(current, options.body.text, options.body.labels);
    }
    return current;
  }
  const edit = await reopen(db, request, null, {closedLater:true});
  edit(relabel ? `recoveredStore().relabelDraft(${id}, ['新标签'])` : `recoveredStore().edit(${id}, '合成修改')`);
  await edit("offline.flushDrafts()");
  await edit(`recoveredStore().save(${id})`);
  await edit('offline.flushDrafts()');
  assert.equal(puts.length, 1);
  const next = await reopen(db, request);
  assert.equal(next(`recoveredStore().entry(${id}).draft`), base.text, '没传上的那版不摆回编辑框');
  assert.equal(next('syncBusy()'), false);
  await next('runDraftCleanup(true)');
  assert.equal(puts.length, 1, '已有的条不自动传，留给主人');
  assert.deepEqual([...next('[...pendingStatuses.values()].map(status => status.reason)')], ['edited']);
  const message = await next(`(async () => {
    await retryPendingGroup(displayRetainedDrafts(await getOfflineRuntime().retainedDraftRecords('note_entry'))[0]);
    return pendingMessage;
  })()`);
  assert.equal(message, '已传到网站。');
  assert.equal(puts.length, 2);
  assert.deepEqual([puts[1].version, puts[1].text, puts[1].labels], [1, draft, relabel ? labels : undefined], '只改了标签才带标签');
  assert.deepEqual(await journal(db, 'read').records('note_entry'), []);
  const later = await reopen(db, request);
  assert.equal(later(`recoveredStore().entry(${id}).phase`), 'saved');
  assert.equal(later(`recoveredStore().entry(${id}).draft`), draft);
  assert.deepEqual([...later(`recoveredStore().entry(${id}).labels`)], labels);
  assert.equal(later('syncBusy()'), false);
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

// 普通打开的一页，在这页新写一条。
async function livePage() {
  const db = createMemoryDB(), {row, proof:{value}} = sample(['生活','甲']);
  const server = {current:null, puts:[]};
  async function request(path, options = {}) {
    const {pathname, searchParams} = new URL(path, 'http://localhost/');
    const category = searchParams.get('category') || 'life';
    if (pathname === '/daily-notes') return {date, category, version:0, text:'', can_edit:false, deleted:false};
    if (pathname === '/note-entries') return {date, category, labels_version:3, can_edit:true,
      entries:server.current && !server.current.deleted && category === 'life' ? [server.current] : []};
    assert.equal(pathname, '/note-entries/' + row.id);
    if (options.method === 'PUT') {
      const body = options.body;
      assert.equal(body.version, server.current?.version || 0);
      server.puts.push(structuredClone(body));
      server.current = server.current ? revision(server.current, body.text, body.labels) : value;
      assert.equal(server.current.text, body.text);
    }
    if (!server.current) throw Object.assign(Error(), {status:404});
    return server.current;
  }
  const visit = () => reopen(db, request), run = await visit(), id = JSON.stringify(row.id);
  const item = 'recoveredStore().entry(' + id + ')';
  const edit = (page, text) => page('recoveredStore().edit(' + id + ',' + JSON.stringify(text) + ')');
  const send = page => page('recoveredStore().save(' + id + ')');
  run(`recoveredStore().start(${JSON.stringify(date)}, {id:${id}, labels:${JSON.stringify(value.labels)}})`);
  return {db, row, server, run, visit, item, edit, send, value, source:journal(db, 'view')};
}
// 新写一条并发出去。
async function sentNote() {
  const page = await livePage();
  page.edit(page.run, page.value.text);
  await page.send(page.run);
  await page.run('offline.flushDrafts()');
  assert.equal(page.server.puts.length, 1);
  assert.deepEqual(await page.source.records('note_entry', actor), []);
  return page;
}

test('浮窗编辑框收到新版本要同步可见内容和光标，输入法合成时不重绘', async () => {
  const {run} = await sentNote();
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
  const {run, item, source, row, server, send} = await sentNote();
  const selection = JSON.stringify(row.id);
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

test('后台核对中「待上传」的 ↻ 和删除是灰的、点了也不做；硬点（比如另一个标签页）也排在核对后面：每条只传一次，也不会互相等着卡住', async () => {
  const db = createMemoryDB(), [a, b] = [1, 2].map(() => ({...sample().row, draft:'同样的字', pending:null, phase:'dirty'}));
  const other = sample(), c = {...other.row, version:1, localVersion:1, serverText:other.proof.value.text,
    contentHash:other.proof.value.content_hash, draft:'本机改的字', pending:null, phase:'dirty'};
  await journal(db, 'closed', scope, () => 10).capture([a, b, c]);
  const site = fakeSite([revision(other.proof.value, '另一端改过的字')]), gate = pause();
  let writes = 0;
  const run = await reopen(db, async (path, options = {}) => {
    if (options.method === 'PUT' && ++writes === 1) await gate.gate;
    return site.request(path, options);
  });
  const checking = run('runDraftCleanup(true)');
  await until(() => writes === 1);
  const groups = await run(`(async () => displayRetainedDrafts(await getOfflineRuntime().retainedDraftRecords('note_entry')))()`);
  const groupOf = row => groups.find(group => group.row.id === row.id);
  run('groups => { pendingShown = groups; }')(groups);
  const shown = row => run('pendingItemNode')(groupOf(row)), click = run('target => onPendingClick({target})');
  const parts = node => ['data-pending-retry', 'data-pending-delete'].map(name => findNode(node, each => each.hasAttribute(name)));
  const why = node => findNode(node, each => each.className === 'notes-pending-why').textContent;
  // 点了也不等它（真去做了的话会排在核对后面，这里就卡住了）
  const briefly = work => Promise.race([work, new Promise(resolve => setTimeout(resolve, 50))]);
  for (const row of [a, b, c]) {
    const node = shown(row);
    assert.deepEqual([...parts(node).map(button => button.disabled), why(node)], [true, true, '核对中…'], '核对中先灰掉');
    for (const button of parts(node)) await briefly(click(button));
  }
  assert.deepEqual([run('pendingBusyKey'), run('pendingConfirmKey'), writes], ['', '', 1], '核对中点了也不做');
  // 硬点：等核对做完才轮到，不另外写
  const forced = [run('retryPendingGroup')(groupOf(b)), run('deletePendingGroup')(groupOf(a))];
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(writes, 1, '硬点的在等');
  gate.open();
  const finished = await Promise.race([Promise.all([checking, ...forced]).then(() => true), new Promise(resolve => setTimeout(resolve, 3000, false))]);
  assert.equal(finished, true, '都做完了，没有卡住');
  assert.deepEqual(site.puts.map(([id, body]) => [id, body.text]).sort(), [[a.id, '同样的字'], [b.id, '同样的字']].sort(), '两份各传一次');
  assert.deepEqual((await journal(db, 'view').records('note_entry')).map(record => record.data.id), [c.id]);
  assert.match(run('pendingMessage'), /刚变过/);
  // 核对完：按钮能点了，点 ↻ 照常另存成今天的一条
  const after = shown(c);
  assert.deepEqual([...parts(after).map(button => button.disabled), why(after)], [false, false, '网站上这条后来改过；↻ 另存成今天的一条']);
  await click(parts(after)[0]);
  assert.equal(run('pendingMessage'), '已传到网站。');
  assert.deepEqual([site.puts.length, (await journal(db, 'view').records('note_entry')).length], [3, 0]);
});

test('点了发送（清空）又接着写字就关了页：↻ 只确认存上的有字那版，清空那版单独留在「待上传」，话说清楚', async () => {
  const db = createMemoryDB(), {row:base, proof:{value}} = sample();
  const row = {...base, version:1, localVersion:1, serverText:value.text, contentHash:value.content_hash, draft:'后来写的字', phase:'unknown',
    pending:{kind:'put', saveId:randomUUID(), version:1, text:'', labels:[], uncertain:true}};
  await journal(db, 'closed', scope, () => 10).capture([row]);
  const site = fakeSite([value]), run = await reopen(db, site.request);
  await run('runDraftCleanup(true)');
  assert.deepEqual([...run('[...pendingStatuses.values()].map(status => status.reason)')], ['edited']);
  const message = await run(`(async () => {
    await retryPendingGroup(displayRetainedDrafts(await getOfflineRuntime().retainedDraftRecords('note_entry'))[0]);
    return pendingMessage;
  })()`);
  assert.equal(message, '有字的那版已传到网站；清空的那版没确认，单独留着，不需要就删掉。');
  assert.deepEqual(site.puts.map(([id, body]) => [id, body.text]), [[row.id, '后来写的字']]);
  const left = await journal(db, 'view').records('note_entry');
  assert.deepEqual(left.map(record => [record.data.draft, record.data.pending?.text]), [['', '']], '手机里只留下清空那版');
  assert.deepEqual(JSON.parse(run(`JSON.stringify(pendingStatuses.get(${JSON.stringify(left[0].key)}))`)), {reason:'empty', open:['draft']});
});
