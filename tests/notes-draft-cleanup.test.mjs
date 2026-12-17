import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createDraftJournal} from '../web/offline/drafts.mjs';
import {cleanRetainedDrafts, retryRetainedDraft, coveredBy, copyId} from '../web/offline/draft-cleanup.mjs';
import {dailyNotesToday} from '../web/core/daily-notes-state.mjs';

// 全是合成文字。早就关掉的页面用 old*，这一页用 page。
const scope = 'a'.repeat(64), today = dailyNotesToday();
const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
const journal = (db, draftOwner, locks = null) => createDraftJournal({db, getScope: () => scope, draftOwner, locks});
const draft = fields => ({kind: 'note_entry', id: randomUUID(), category: 'life', date: today, draft: '合成草稿', version: 0, localVersion: 0,
  serverText: '', labels: ['生活'], labelKnown: true, dirty: true, phase: 'dirty', ...fields});
const offline = () => Object.assign(new Error('暂时无法连接网站'), {code: 'NETWORK_UNAVAILABLE'});
function site(entries = [], legacy = new Map()) {
  const rows = new Map(entries.map(row => [row.id, {category: 'life', date: today, labels: ['生活'], deleted: false, ...row}]));
  const calls = [], fail = {};
  const view = row => ({...row, can_edit: true, labels_version: 3, content_hash: 'h'.repeat(64)});
  return {rows, calls, fail,
    async readEntry(id) {
      calls.push(['GET', id]);
      if (fail.read) throw fail.read;
      if (!rows.has(id)) throw Object.assign(new Error('该条记录不存在'), {status: 404});
      return view(rows.get(id));
    },
    async readDay(category, date) {
      calls.push(['DAY', category, date]);
      if (fail.day) throw fail.day;
      return {category, date, can_edit: true, labels_version: 3,
        entries: [...rows.values()].filter(row => row.category === category && row.date === date && !row.deleted).map(view)};
    },
    async readLegacy(category, date) {
      calls.push(['LEGACY', category, date]);
      return {category, date, text: legacy.get(category + ':' + date) || '', version: 1, deleted: false, can_edit: false};
    },
    async put(id, body) {
      calls.push(['PUT', id, structuredClone(body)]);
      if (fail.put) throw fail.put;
      const row = rows.get(id);
      if ((row?.version || 0) !== body.version) throw Object.assign(new Error('该条记录已在其他位置更新'), {status: 409, code: 'VERSION_CONFLICT'});
      if (!row && body.date !== today) throw Object.assign(new Error('只能新增北京时间当天的碎碎念'), {status: 400, code: 'NOTES_TODAY_ONLY'});
      const next = {id, category: row?.category || body.category, date: row?.date || body.date, text: body.text, version: body.version + 1,
        labels: body.labels || row?.labels || ['生活'], deleted: false};
      rows.set(id, next);
      if (fail.lostAfterPut) throw fail.lostAfterPut;
      return view(next);
    }};
}
async function leftovers(db) {
  const page = journal(db, 'page');
  return [...await page.records('note_entry'), ...await page.records('legacy')].filter(record => record.draft_owner !== 'page');
}
async function clean(db, net, extra = {}) {
  const page = journal(db, 'page'), records = await leftovers(db);
  return cleanRetainedDrafts({records, today, ...net, drop: list => page.dropSnapshots(list), ...extra});
}
const puts = net => net.calls.filter(call => call[0] === 'PUT');

test('网站上已有同样的字就删；没有的补传（跨日的传到今天），传成了才删，一条不多', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const there = draft({draft: '已经在网站上的字'}), missing = draft({draft: '没传上的字', labels: ['生活', '想法']});
  const crossDay = draft({draft: '昨晚写的没发', date: yesterday}), elsewhere = draft({draft: '换了一条发过'});
  await old.capture([there, missing, crossDay, elsewhere]);
  const net = site([{id: there.id, text: '已经在网站上的字', version: 1},
    {id: randomUUID(), text: '换了一条发过，后来又补了一句', version: 1}]);
  const result = await clean(db, net);
  assert.deepEqual(await leftovers(db), []);
  assert.equal(result.dropped, 4);
  assert.deepEqual(puts(net).map(([, id, body]) => [id, body.version, body.date, body.text]).sort(),
    [[missing.id, 0, today, '没传上的字'], [crossDay.id, 0, today, '昨晚写的没发']].sort());
  assert.deepEqual(puts(net).find(([, id]) => id === missing.id)[2].labels, ['生活', '想法'], '标签跟着一起传');
  assert.deepEqual(result.uploaded.map(row => row.id).sort(), [missing.id, crossDay.id].sort());
});

test('改过没发：网站还停在那一版、而且只多不少或点过发送才补传；网站后来改过、改过字的、删过的不动', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const added = draft({version: 2, localVersion: 2, draft: '原文，补一句'}), later = draft({version: 2, localVersion: 2, draft: '原文改了'});
  const shorter = draft({version: 2, localVersion: 2, draft: '第一句。'}), rewritten = draft({version: 2, localVersion: 2, draft: '甲丁丙'});
  const deletedSame = draft({version: 2, localVersion: 2, draft: '删掉的字'}), deletedNew = draft({version: 2, localVersion: 2, draft: '新写的'});
  const sendOf = text => ({kind: 'put', saveId: randomUUID(), version: 2, text, labels: ['生活'], uncertain: true});
  const sent = draft({version: 2, localVersion: 2, draft: '删了一句', pending: sendOf('删了一句'), phase: 'unknown'});
  const sentLate = draft({version: 2, localVersion: 2, draft: '点过发送', pending: sendOf('点过发送'), phase: 'unknown'});
  await old.capture([added, later, shorter, rewritten, deletedSame, deletedNew, sent, sentLate]);
  const net = site([{id: added.id, text: '原文', version: 2}, {id: later.id, text: '后来改过的字', version: 3},
    {id: shorter.id, text: '第一句。第二句。', version: 2}, {id: rewritten.id, text: '甲乙丙', version: 2},
    {id: deletedSame.id, text: '删掉的字', version: 3, deleted: true}, {id: deletedNew.id, text: '旧', version: 3, deleted: true},
    {id: sent.id, text: '删了一句。还有一句', version: 2}, {id: sentLate.id, text: '别处又改了', version: 3}]);
  const result = await clean(db, net);
  assert.deepEqual(puts(net).map(([, id, body]) => [id, body.version, body.text]).sort(),
    [[added.id, 2, '原文，补一句'], [sent.id, 2, '删了一句']].sort());
  assert.equal(net.rows.get(later.id).text, '后来改过的字', '网站上的新字不被盖掉');
  assert.equal(net.rows.get(rewritten.id).text, '甲乙丙');
  assert.equal(net.rows.get(sentLate.id).text, '别处又改了', '点过发送但网站后来改过：不盖');
  const left = new Map((await leftovers(db)).map(record => [record.data.id, result.statuses.get(record.key)?.reason]));
  const order = [later, rewritten, deletedNew, sentLate];
  assert.deepEqual(Object.fromEntries([...left].map(([id, reason]) => [order.findIndex(row => row.id === id), reason])),
    {0: 'changed', 1: 'edited', 2: 'deleted', 3: 'changed'});
});

test('连不上网站、读不到当天列表或传的时候断了：一份不删，下次再看', async () => {
  for (const broken of ['read', 'day', 'put']) {
    const db = createMemoryDB(), old = journal(db, 'old'), row = draft({draft: '断网时的字'});
    await old.capture([row]);
    const net = site();
    net.fail[broken] = offline();
    const result = await clean(db, net);
    const left = await leftovers(db);
    assert.equal(left.length, 1, broken);
    assert.equal(result.statuses.get(left[0].key).reason, 'offline', broken);
    assert.equal(net.rows.size, 0, broken);
  }
});

test('传上去了但回信丢了：下次看到网站上有就删，不会再传一遍', async () => {
  const db = createMemoryDB(), old = journal(db, 'old'), row = draft({draft: '回信丢了的字'});
  await old.capture([row]);
  const net = site();
  net.fail.lostAfterPut = offline();
  await clean(db, net);
  assert.equal((await leftovers(db)).length, 1);
  net.fail.lostAfterPut = null;
  await clean(db, net);
  assert.deepEqual(await leftovers(db), []);
  assert.equal(puts(net).length, 1);
  assert.equal(net.rows.get(row.id).text, '回信丢了的字');
});

test('同一条有新旧几份：传最新的，旧的字都在新的里就一起删；空的、已核实存上的不用问网站', async () => {
  const db = createMemoryDB(), first = journal(db, 'old1', null), second = journal(db, 'old2', null);
  const id = randomUUID(), empty = draft({draft: '  \n'}), confirmed = draft({draft: '核实过的'});
  await createDraftJournal({db, getScope: () => scope, draftOwner: 'old0', locks: null, now: () => 1}).capture([{...draft({id}), draft: '先写'}]);
  await createDraftJournal({db, getScope: () => scope, draftOwner: 'old3', locks: null, now: () => 2}).capture([{...draft({id}), draft: '先写，后写'}]);
  await first.capture([empty]); await second.capture([confirmed]);
  const net = site(), records = await leftovers(db);
  const result = await clean(db, net, {confirmed: new Set(records.filter(record => record.data.id === confirmed.id).map(record => record.key))});
  assert.deepEqual(await leftovers(db), []);
  assert.deepEqual(puts(net).map(([, putId, body]) => [putId, body.text]), [[id, '先写，后写']]);
  assert.ok(!net.calls.some(([, other]) => other === empty.id || other === confirmed.id));
  assert.equal(result.dropped, 4);
});

test('这一页正在写的、离线队列还没发完的，都不另外传', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const editing = draft({draft: '正在写'}), queued = draft({version: 1, localVersion: 2, draft: '断网改的字', localBacked: true, localQueued: true});
  await old.capture([editing, queued]);
  const net = site([{id: queued.id, text: '原文', version: 1}]);
  const result = await clean(db, net, {busy: id => id === editing.id, queueBusy: async id => id === queued.id});
  assert.equal(puts(net).length, 0);
  assert.ok(!net.calls.some(([, id]) => id === editing.id));
  const left = await leftovers(db);
  assert.equal(left.length, 2);
  assert.equal(result.statuses.get(left.find(record => record.data.id === queued.id).key).reason, 'queued');
});

test('旧格式的逐日记录：空的直接删，网站那天原文里有的删，没有的留给主人', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  await old.capture([{kind: 'legacy', category: 'life', date: yesterday, draft: '', dirty: false, phase: 'error'},
    {kind: 'legacy', category: 'work', date: yesterday, draft: '那天原文里的一句', dirty: true, phase: 'error'},
    {kind: 'legacy', category: 'life', date: today, draft: '只在手机里', dirty: true, phase: 'error'}]);
  const net = site([], new Map([['work:' + yesterday, '那天原文里的一句，还有别的']]));
  const result = await clean(db, net);
  const left = await leftovers(db);
  assert.deepEqual(left.map(record => record.data.draft), ['只在手机里']);
  assert.equal(result.statuses.get(left[0].key).reason, 'legacy');
  assert.equal(puts(net).length, 0, '旧格式不自动传');
});

test('核对时那份刚好又变了：不删变过的那份', async () => {
  const db = createMemoryDB(), old = journal(db, 'old'), row = draft({draft: '网站上有的字'});
  await old.capture([row]);
  const net = site([{id: row.id, text: '网站上有的字', version: 1}]), page = journal(db, 'page');
  const result = await cleanRetainedDrafts({records: await leftovers(db), today, ...net, drop: async list => {
    await old.capture([{...row, draft: '又多写了几个字'}]);
    return page.dropSnapshots(list);
  }});
  assert.equal(result.dropped, 0);
  assert.deepEqual((await leftovers(db)).map(record => record.data.draft), ['又多写了几个字']);
});

test('点 ↻：改过没发的替换网站上那条；网站后来改过的另存成今天一条，重试几次也只多一条', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const rewritten = draft({version: 2, localVersion: 2, draft: '甲丁丙'}), later = draft({version: 2, localVersion: 2, draft: '手机上的版本'});
  await old.capture([rewritten, later]);
  const net = site([{id: rewritten.id, text: '甲乙丙', version: 2}, {id: later.id, text: '后来改过', version: 3}]), page = journal(db, 'page');
  const io = {today, ...net, active: () => true, drop: list => page.dropSnapshots(list)};
  const pick = async id => (await leftovers(db)).filter(record => record.data.id === id);
  await retryRetainedDraft(io, await pick(rewritten.id));
  assert.equal(net.rows.get(rewritten.id).text, '甲丁丙');
  const records = await pick(later.id), copy = await copyId(records[0]);
  net.fail.lostAfterPut = offline();
  const lost = await retryRetainedDraft(io, records);
  assert.equal(lost.statuses.get(records[0].key).reason, 'offline');
  net.fail.lostAfterPut = null;
  await retryRetainedDraft(io, await pick(later.id));
  assert.deepEqual(await leftovers(db), []);
  assert.equal(net.rows.get(later.id).text, '后来改过', '原来那条不动');
  assert.deepEqual([net.rows.get(copy).text, net.rows.get(copy).date], ['手机上的版本', today]);
  assert.equal(puts(net).filter(([, id]) => id === copy).length, 1);
});

test('页面锁：别的页面开着时认得出来，关掉（锁放开）后就算没人管', async () => {
  const held = new Set(), locks = {request(name) { held.add(name); return new Promise(() => {}); },
    async query() { return {held: [...held].map(name => ({name})), pending: []}; }};
  const db = createMemoryDB(), other = createDraftJournal({db, getScope: () => scope, draftOwner: 'other', locks});
  const page = createDraftJournal({db, getScope: () => scope, draftOwner: 'page', locks});
  await other.capture([draft({draft: '另一页在写'})]);
  let live = await page.liveOwners();
  assert.equal(live.complete, true);
  assert.ok(live.owners.has('other') && live.owners.has('page'));
  held.delete('haoduoyu-notes-draft:other');
  live = await page.liveOwners();
  assert.ok(!live.owners.has('other') && live.owners.has('page'));
  assert.equal((await journal(db, 'x').liveOwners()).complete, false, '不支持锁的浏览器要说清楚');
});

test('空白不算内容；字原样出现才算网站上有', () => {
  assert.equal(coveredBy('今天 去了\n公园', '今天去了'), true);
  assert.equal(coveredBy('今天去了公园', ' \n'), true);
  assert.equal(coveredBy('今天去了公园', '今天去公园'), false);
  assert.equal(coveredBy(undefined, '字'), false);
});
