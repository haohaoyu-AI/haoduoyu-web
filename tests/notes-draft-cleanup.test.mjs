import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createDraftJournal} from '../web/offline/drafts.mjs';
import {cleanRetainedDrafts, retryRetainedDraft, displayRetainedDrafts, copyId} from '../web/offline/draft-cleanup.mjs';
import {dailyNotesToday} from '../web/core/daily-notes-state.mjs';

// 全是合成文字。早就关掉的页面用 old*，这一页用 page。
const scope = 'a'.repeat(64), today = dailyNotesToday();
const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
const journal = (db, draftOwner, locks = null) => createDraftJournal({db, getScope: () => scope, draftOwner, locks});
const draft = fields => ({kind: 'note_entry', id: randomUUID(), category: 'life', date: today, draft: '合成草稿', version: 0, localVersion: 0,
  serverText: '', labels: ['生活'], labelKnown: true, dirty: true, phase: 'dirty', ...fields});
// 网站上已有的一条（第 2 版的字是 from），手机里改成 to 没发出去。
const edit = (from, to, fields = {}) => draft({version: 2, localVersion: 2, serverText: from, draft: to, ...fields});
const sendOf = (text, version = 0) => ({kind: 'put', saveId: randomUUID(), version, text, uncertain: true});
const offline = () => Object.assign(new Error('暂时无法连接网站'), {code: 'NETWORK_UNAVAILABLE'});
const pause = () => { let open; const gate = new Promise(resolve => { open = resolve; }); return {gate, open}; };
async function until(check) {
  for (let turn = 0; !check(); turn++) {
    if (turn > 2000) throw new Error('等太久了');
    await new Promise(resolve => setTimeout(resolve, 1));
  }
}
function site(entries = [], legacy = new Map()) {
  const rows = new Map(entries.map(row => [row.id, {category: 'life', date: today, labels: ['生活'], version: 2, deleted: false, ...row}]));
  const calls = [], fail = {}, hold = {}, before = {}, after = {}, clock = {today};
  const view = row => ({...structuredClone(row), can_edit: true, labels_version: 3, content_hash: 'h'.repeat(64)});
  const conflict = (message, code) => Object.assign(new Error(message), {status: 409, code});
  return {rows, legacy, calls, fail, hold, before, after, clock,
    async readEntry(id) {
      calls.push(['GET', id]);
      if (fail.read) throw fail.read;
      if (!rows.has(id)) throw Object.assign(new Error('该条记录不存在'), {status: 404});
      return view(rows.get(id));
    },
    async readDay(category, date) {
      calls.push(['DAY', category, date]);
      await hold.day;
      if (fail.day) throw fail.day;
      return {category, date, can_edit: true, labels_version: 3,
        entries: [...rows.values()].filter(row => row.category === category && row.date === date && !row.deleted).map(view)};
    },
    async readLegacy(category, date) {
      calls.push(['LEGACY', category, date]);
      if (fail.legacy) throw fail.legacy;
      return {category, date, text: legacy.get(category + ':' + date) ?? '', version: 1, deleted: false, can_edit: false};
    },
    async put(id, body) {
      calls.push(['PUT', id, structuredClone(body)]);
      before.put?.(id, body);
      await hold.put;
      if (fail.put) throw fail.put;
      const row = rows.get(id);
      if (row?.deleted) throw conflict('这条已删除', 'NOTE_ENTRY_DELETED');
      if ((row?.version || 0) !== body.version) throw conflict('该条记录已在其他位置更新', 'VERSION_CONFLICT');
      if (!row && body.date !== clock.today) throw Object.assign(new Error('只能新增北京时间当天的碎碎念'), {status: 400, code: 'NOTES_TODAY_ONLY'});
      const next = {id, category: row?.category || body.category, date: row?.date || body.date, text: body.text, version: body.version + 1,
        labels: body.labels ?? row?.labels ?? [body.category === 'work' ? '工作' : '生活'], deleted: false};
      rows.set(id, next);
      after.put?.(id, body);
      if (fail.lostAfterPut) throw fail.lostAfterPut;
      return view(next);
    }};
}
async function leftovers(db) {
  const page = journal(db, 'page');
  return [...await page.records('note_entry'), ...await page.records('legacy')].filter(record => record.draft_owner !== 'page');
}
// 和页面一样：同一条一次只做一件事（后台补传、主人删、主人重传）。
function lockChain() {
  const chains = new Map();
  return (key, work) => {
    const turn = (chains.get(key) || Promise.resolve()).then(() => work());
    chains.set(key, turn.then(() => {}, () => {}));
    return turn;
  };
}
function pageIo(db, net, extra = {}) {
  const page = journal(db, 'page');
  return {today, ...net, drop: list => page.dropSnapshots(list), current: list => page.unchanged(list), ...extra};
}
async function clean(db, net, extra = {}) {
  return cleanRetainedDrafts({records: await leftovers(db), ...pageIo(db, net, extra)});
}
const puts = net => net.calls.filter(call => call[0] === 'PUT');
const nameOf = row => row.id || row.category + ':' + row.date;
async function statusesLeft(db, result) {
  return Object.fromEntries((await leftovers(db)).map(record => [nameOf(record.data), result.statuses.get(record.key)]));
}
const reasonsLeft = async (db, result) => Object.fromEntries(Object.entries(await statusesLeft(db, result)).map(([id, status]) => [id, status?.reason]));

test('已有的条：只有全文一模一样（只统一换行符）才删；删过字、空白不同、清空、网站上已删的都留给主人，也不自动传', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const cut = edit('不同意', '同意'), squeezed = edit('123', '1 23'), spaced = edit('4 56', '456');
  const crlf = edit('第一行', '第一行\r\n第二行'), cleared = edit('原来的字', ''), added = edit('原文', '原文，补一句');
  const gone = edit('删掉的字', '删掉的字', {version: 3, localVersion: 3});
  await old.capture([cut, squeezed, spaced, crlf, cleared, added, gone]);
  const net = site([{id: cut.id, text: '不同意'}, {id: squeezed.id, text: '123'}, {id: spaced.id, text: '4 56'},
    {id: crlf.id, text: '第一行\n第二行', version: 3}, {id: cleared.id, text: '原来的字'}, {id: added.id, text: '原文'},
    {id: gone.id, text: '删掉的字', version: 4, deleted: true}]);
  const result = await clean(db, net);
  assert.equal(puts(net).length, 0, '已有的条一律不自动传');
  assert.deepEqual(await reasonsLeft(db, result), {[cut.id]: 'edited', [squeezed.id]: 'edited', [spaced.id]: 'edited',
    [cleared.id]: 'empty', [added.id]: 'edited', [gone.id]: 'deleted'});
  assert.equal(result.dropped, 1, '只有换行符不同的那份删了');
});

test('新条：网站上字一模一样才算有；昨天写的不会被今天更长的那条顶掉，补传到今天', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const night = draft({draft: '昨晚写的', date: yesterday}), same = draft({draft: '同一天\r\n的字'}), spaced = draft({draft: '1 23'});
  await old.capture([night, same, spaced]);
  const net = site([{id: randomUUID(), text: '昨晚写的，今天又补了一句', version: 1}, {id: randomUUID(), text: '同一天\n的字', version: 1},
    {id: randomUUID(), text: '123', version: 1}]);
  const result = await clean(db, net);
  assert.deepEqual(await leftovers(db), []);
  assert.deepEqual(puts(net).map(([, id, body]) => [id, body.version, body.date, body.text, body.labels]).sort(),
    [[night.id, 0, today, '昨晚写的', ['生活']], [spaced.id, 0, today, '1 23', ['生活']]].sort());
  assert.deepEqual(result.uploaded.map(row => row.id).sort(), [night.id, spaced.id].sort());
  assert.equal(result.dropped, 3);
});

test('点发送后又改了字：两版都对上才删；只对上一版、字删光了但发送那版没存上，都留着，也不自动传；↻ 两版都另存', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const both = draft({draft: '乙一', pending: sendOf('甲一'), phase: 'unknown'});
  const landed = draft({draft: '乙二', pending: sendOf('甲二'), phase: 'unknown'});
  const blank = draft({draft: '', pending: sendOf('甲三'), phase: 'unknown'});
  const existing = edit('原文', '乙四', {pending: sendOf('甲四', 2), phase: 'unknown'});
  const done = edit('原文', '乙五', {pending: sendOf('甲五', 2), phase: 'unknown'});
  await old.capture([both, landed, blank, existing, done,
    {kind: 'legacy', category: 'work', date: yesterday, draft: '乙六', pending: sendOf('甲六'), dirty: true, phase: 'unknown'}]);
  const net = site([{id: landed.id, text: '甲二', version: 1}, {id: existing.id, text: '原文'}, {id: done.id, text: '甲五', version: 3},
    {id: randomUUID(), text: '乙五', version: 1}], new Map([['work:' + yesterday, '甲六']]));
  const result = await clean(db, net);
  assert.equal(puts(net).length, 0);
  assert.deepEqual(await statusesLeft(db, result), {[both.id]: {reason: 'twoVersions', open: ['draft', 'sent']},
    [landed.id]: {reason: 'edited', open: ['draft']}, [blank.id]: {reason: 'sent', open: ['draft', 'sent']},
    [existing.id]: {reason: 'twoVersions', open: ['draft', 'sent']}, ['work:' + yesterday]: {reason: 'legacy', open: ['draft']}});
  const records = (await leftovers(db)).filter(record => record.data.id === both.id);
  const retry = await retryRetainedDraft(pageIo(db, net), records, 'twoVersions');
  assert.equal(retry.dropped, 1);
  const copies = await Promise.all(['draft', 'sent'].map(tag => copyId(records[0], tag)));
  assert.deepEqual(copies.map(id => [net.rows.get(id)?.text, net.rows.get(id)?.date]), [['乙一', today], ['甲一', today]]);
  assert.ok(!net.rows.has(both.id), '原编号不动');
});

test('标签：只改了标签的 ↻ 才带标签；网站后来改过的不删也不盖；改字时不拿没把握的标签盖网站，对不上就留着', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const relabel = edit('原文', '原文', {labels: ['生活', '想法']}), siteNewer = edit('原文', '原文', {labels: ['生活', '想法']});
  const textOnly = edit('原文', '原文改了'), tidy = edit('原文', '原文', {dirty: false, phase: 'error'});
  const many = draft({draft: '标签很多', labels: ['生活', ...Array.from({length: 201}, (_, i) => '标签' + i)]});
  const unknown = draft({draft: '标签没读到', labelKnown: false});
  await old.capture([relabel, siteNewer, textOnly, tidy, many, unknown]);
  const net = site([{id: relabel.id, text: '原文'}, {id: siteNewer.id, text: '原文', version: 3, labels: ['生活', '别处']},
    {id: textOnly.id, text: '原文', labels: ['生活', '旧标签']}, {id: tidy.id, text: '原文', labels: ['生活', '别处加的']}]);
  const result = await clean(db, net);
  assert.deepEqual(puts(net).map(([, id, body]) => [id, body.labels.length]), [[many.id, 202]], '202 个标签原样补传');
  assert.deepEqual(await reasonsLeft(db, result), {[relabel.id]: 'edited', [siteNewer.id]: 'labels', [textOnly.id]: 'edited', [unknown.id]: 'new'});
  assert.deepEqual(net.rows.get(siteNewer.id).labels, ['生活', '别处']);
  const pick = async id => (await leftovers(db)).filter(record => record.data.id === id);
  assert.equal((await retryRetainedDraft(pageIo(db, net), await pick(relabel.id), 'edited')).dropped, 1);
  assert.deepEqual(puts(net).at(-1)[2].labels, ['生活', '想法']);
  const records = await pick(textOnly.id), kept = await retryRetainedDraft(pageIo(db, net), records, 'edited');
  assert.equal('labels' in puts(net).at(-1)[2], false, '改字时不带标签');
  assert.deepEqual([net.rows.get(textOnly.id).text, net.rows.get(textOnly.id).labels], ['原文改了', ['生活', '旧标签']]);
  assert.deepEqual([kept.dropped, kept.statuses.get(records[0].key)], [0, {reason: 'labels', open: ['draft']}]);
});

test('「待上传」一行一份：同一条、同样的字、同样的标签才并成一行', () => {
  const id = randomUUID(), copy = (key, labels) => ({key, saved_at: labels.length, data: draft({id, draft: '同样的字', labels})});
  const groups = displayRetainedDrafts([copy('a', ['生活']), copy('b', ['生活', '想法']), copy('c', ['生活'])]);
  assert.deepEqual(groups.map(group => group.records.map(record => record.key).sort()).sort(), [['a', 'c'], ['b']]);
  assert.ok(groups.every(group => group.lock === 'note:' + id));
});

test('同样的字只传一份：同一天两个编号、昨天和今天各一份都只传一份；标签不同的各传各的', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  await old.capture([draft({draft: '同样的字'}), draft({draft: '同样的字'}), draft({draft: '跨日的字', date: yesterday}),
    draft({draft: '跨日的字'}), draft({draft: '标签不同'}), draft({draft: '标签不同', labels: ['生活', '想法']})]);
  const net = site(), result = await clean(db, net);
  assert.deepEqual(await leftovers(db), []);
  assert.deepEqual(puts(net).map(([, , body]) => body.date + body.text + body.labels.join()).sort(),
    [today + '同样的字生活', today + '标签不同生活', today + '标签不同生活,想法', today + '跨日的字生活'].sort());
  assert.equal(result.dropped, 6);
});

// 同一组（同分类、同字、同标签）的两份新条，编号固定好排先后；日期都是编的。
const twinIds = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b'];
const [d15, d16, d17, d18] = ['2030-01-15', '2030-01-16', '2030-01-17', '2030-01-18'];
async function twins(db, ids = twinIds) {
  await journal(db, 'old').capture(ids.map(id => draft({id, date: d15, draft: '跨日同样的字'})));
  const net = site();
  net.clock.today = d16;
  return net;
}
const onDay = (net, day) => { net.clock.today = day; return {today: day}; };

test('同一组新条：前一份传上了但回信丢了，另一份按它的编号核实到，整组一起清掉，不再传', async () => {
  const db = createMemoryDB(), net = await twins(db);
  net.fail.lostAfterPut = offline();
  await clean(db, net, onDay(net, d16));
  assert.deepEqual([puts(net).length, net.rows.size, (await leftovers(db)).length], [1, 1, 0]);
});

test('回信丢了、另一份这轮又读不到网站：隔天再开，按前一份的编号核实到，第二份不再传', async () => {
  const db = createMemoryDB(), net = await twins(db);
  net.fail.lostAfterPut = offline();
  net.after.put = () => { net.fail.read = offline(); };
  const first = await clean(db, net, onDay(net, d16));
  assert.deepEqual(Object.values(await reasonsLeft(db, first)), ['offline', 'offline']);
  Object.assign(net.fail, {lostAfterPut: null, read: null}); net.after.put = null;
  await clean(db, net, onDay(net, d17));
  assert.deepEqual([puts(net).length, net.rows.size, (await leftovers(db)).length], [1, 1, 0], '16 日那条就是它，17 日不再多一条');
});

test('同一组新条一起清时中途退出：先删靠别的编号核实的，能按编号查到的那份最后删，下次照样认得出', async () => {
  for (const ids of [twinIds, [...twinIds].reverse()]) {
    const db = createMemoryDB(), net = await twins(db, ids);
    net.fail.lostAfterPut = offline();
    net.after.put = () => { net.fail.read = offline(); };
    await clean(db, net, onDay(net, d16));
    const landed = [...net.rows.keys()][0];
    Object.assign(net.fail, {lostAfterPut: null, read: null}); net.after.put = null;
    let dropped = 0;
    const page = journal(db, 'page');
    await clean(db, net, {...onDay(net, d17), active: () => dropped < 1, drop: async list => { const n = await page.dropSnapshots(list); dropped += n; return n; }});
    assert.deepEqual((await leftovers(db)).map(record => record.data.id), [landed], '剩下的是能按编号查到的那份');
    await clean(db, net, onDay(net, d18));
    assert.deepEqual([puts(net).length, net.rows.size, (await leftovers(db)).length], [1, 1, 0]);
  }
});

test('同一组新条：前一份没传上（没到网站），另一份这轮先不传；下次传一份，整组一起清掉', async () => {
  const db = createMemoryDB(), net = await twins(db);
  net.fail.put = offline();
  const first = await clean(db, net, onDay(net, d16));
  assert.deepEqual([puts(net).length, Object.values(await reasonsLeft(db, first)).sort()], [1, ['later', 'offline']]);
  net.fail.put = null;
  await clean(db, net, onDay(net, d17));
  assert.deepEqual([puts(net).length, net.rows.size, (await leftovers(db)).length], [2, 1, 0]);
});

test('先读了当天列表、后来那条在网站上改了或删了：以按编号读到的为准，不删手机里的原文；别的条也要按编号核实', async () => {
  for (const change of ['edit', 'delete']) {
    const db = createMemoryDB(), first = draft({id: '00000000-0000-4000-8000-000000000001', draft: '先处理的新条'});
    const kept = draft({id: 'ffffffff-ffff-4fff-bfff-ffffffffffff', version: 1, localVersion: 1, serverText: '甲', draft: '甲', dirty: false,
      phase: 'error'});
    const other = edit('旧字', '别的条有的字'), otherId = randomUUID();
    await journal(db, 'old').capture([first, kept, other]);
    const net = site([{id: kept.id, text: '甲', version: 1}, {id: other.id, text: '旧字'}, {id: otherId, text: '别的条有的字', version: 1}]);
    // 第一条传的时候（当天列表已经读过了），网站上那两条在别处被改或删
    net.before.put = id => {
      if (id !== first.id) return;
      for (const target of [kept.id, otherId]) {
        const row = net.rows.get(target);
        net.rows.set(target, change === 'edit' ? {...row, text: '乙', version: row.version + 1} : {...row, deleted: true, version: row.version + 1});
      }
    };
    const result = await clean(db, net);
    assert.deepEqual(await reasonsLeft(db, result), {[kept.id]: change === 'edit' ? 'changed' : 'deleted', [other.id]: 'edited'}, change);
    assert.deepEqual(puts(net).map(([, id]) => id), [first.id], change);
  }
});

test('只选了标签、没写字就关页：不当成空占位删掉，留给主人；旧格式清空了还没确认、又连不上：也留着', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const tagged = draft({draft: '', labels: ['生活', '想法']}), placeholder = draft({draft: '', dirty: false, labels: [], phase: 'error'});
  await old.capture([tagged, placeholder,
    {kind: 'legacy', category: 'life', date: yesterday, draft: '', pending: sendOf(''), dirty: true, phase: 'unknown'},
    {kind: 'legacy', category: 'work', date: yesterday, draft: '', dirty: false, phase: 'error'}]);
  const net = site([], new Map([['life:' + yesterday, '那天原来的字']]));
  net.fail.read = offline(); net.fail.legacy = offline();
  const away = await clean(db, net);
  assert.deepEqual(await reasonsLeft(db, away), {[tagged.id]: 'offline', ['life:' + yesterday]: 'offline'}, '只有确知没内容的占位删了');
  assert.ok(!net.calls.some(([, id, date]) => id === placeholder.id || date === yesterday && id === 'work'), '占位不用问网站');
  Object.assign(net.fail, {read: null, legacy: null});
  const back = await clean(db, net);
  assert.deepEqual(await reasonsLeft(db, back), {[tagged.id]: 'empty', ['life:' + yesterday]: 'empty'}, '网站那天还有字：清空没生效，留给主人');
  assert.equal(puts(net).length, 0);
  net.legacy.set('life:' + yesterday, '');
  await clean(db, net);
  assert.deepEqual(Object.keys(await reasonsLeft(db, back)), [tagged.id], '网站那天已经清空了：确认了才删');
});

test('点 ↻ 时撞上别处刚写的：重读原编号，一模一样就算存上；不一样就留着，绝不另存到今天', async () => {
  for (const [other, kept] of [['手机上的版本', false], ['别处写的别的字', true]]) {
    const db = createMemoryDB(), old = journal(db, 'old'), row = edit('原文', '手机上的版本');
    await old.capture([row]);
    const net = site([{id: row.id, text: '原文'}]);
    net.before.put = id => { net.rows.set(id, {...net.rows.get(id), text: other, version: 3}); net.before.put = null; };
    const result = await retryRetainedDraft(pageIo(db, net), await leftovers(db), 'edited');
    assert.equal(puts(net).length, 1, other);
    assert.equal(net.rows.size, 1, '没有另存出新的一条');
    assert.deepEqual(Object.values(await reasonsLeft(db, result)), kept ? ['changed'] : [], other);
  }
  const db = createMemoryDB(), row = edit('原文', '手机上的版本');
  await journal(db, 'old').capture([row]);
  const net = site([{id: row.id, text: '别处后来改的', version: 3}]);
  const result = await retryRetainedDraft(pageIo(db, net), await leftovers(db), 'edited');
  assert.deepEqual([result.changed, puts(net).length, Object.values(await reasonsLeft(db, result))], [true, 0, ['changed']],
    '主人看到的是「替换」、网站上刚变过：先不动，换上新的原因');
  net.fail.read = offline();
  const cut = await retryRetainedDraft(pageIo(db, net), await leftovers(db), 'changed');
  assert.deepEqual([cut.changed, puts(net).length, Object.values(await reasonsLeft(db, cut))], [false, 0, ['offline']], '连不上不算网站上变了');
});

test('一轮从头走到尾、每组只看一次：前面 40 条要主人看的不挡住后面能补传的', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const stuck = Array.from({length: 40}, (_, i) => edit('原文' + i, '手机上改的' + i));
  const fresh = draft({id: 'ffffffff-ffff-4fff-bfff-ffffffffffff', draft: '排在最后的新条'});
  await old.capture([...stuck, fresh]);
  const net = site(stuck.map((row, i) => ({id: row.id, text: '别处改过' + i, version: 3})));
  const result = await clean(db, net);
  assert.deepEqual(puts(net).map(([, id]) => id), [fresh.id]);
  assert.equal(result.statuses.size, 40);
  assert.ok([...result.statuses.values()].every(status => status.reason === 'changed'));
  const gets = net.calls.filter(call => call[0] === 'GET').map(call => call[1]);
  assert.deepEqual([gets.length, new Set(gets).size], [41, 41], '每条只问一次');
  assert.equal(net.calls.filter(call => call[0] === 'DAY').length, 1, '同一天的列表只读一遍');
});

test('主人先删了：后台读完网站回来一笔不传；后台正在传时删除等它传完，传上了就不删', async () => {
  const db = createMemoryDB(), old = journal(db, 'old'), page = journal(db, 'page'), lock = lockChain();
  const first = draft({draft: '删除和补传撞上'});
  await old.capture([first]);
  const net = site(), day = pause();
  net.hold.day = day.gate;
  const seen = await leftovers(db), running = clean(db, net, {lock});
  await until(() => net.calls.some(call => call[0] === 'DAY'));
  assert.equal(await lock('note:' + first.id, () => page.dropSnapshots(seen)), 1, '主人删掉了');
  day.open();
  const result = await running;
  assert.deepEqual([puts(net).length, net.rows.size, result.uploaded.length], [0, 0, 0], '删了就一笔都不传');
  const second = draft({draft: '正在传的时候点删除'});
  await old.capture([second]);
  const put = pause(), shown = await leftovers(db);
  net.hold.put = put.gate;
  const next = clean(db, net, {lock});
  await until(() => puts(net).length === 1);
  let deleted = null;
  const deleting = lock('note:' + second.id, () => page.dropSnapshots(shown)).then(count => { deleted = count; });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(deleted, null, '删除在等补传');
  put.open();
  await next; await deleting;
  assert.equal(deleted, 0, '已经传上去了，没得删');
  assert.equal(net.rows.get(second.id).text, '正在传的时候点删除');
  assert.deepEqual(await leftovers(db), []);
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

test('同一条有新旧几份：传最新的；旧的那份字不一样就留给主人；确知没内容的占位不用问网站就删', async () => {
  const db = createMemoryDB(), id = randomUUID(), empty = draft({draft: '  \n', dirty: false, labels: [], phase: 'error'});
  await createDraftJournal({db, getScope: () => scope, draftOwner: 'old0', locks: null, now: () => 1}).capture([draft({id, draft: '先写'})]);
  await createDraftJournal({db, getScope: () => scope, draftOwner: 'old3', locks: null, now: () => 2}).capture([draft({id, draft: '先写，后写'})]);
  await journal(db, 'old1').capture([empty]);
  const net = site(), result = await clean(db, net);
  assert.deepEqual(puts(net).map(([, putId, body]) => [putId, body.text]), [[id, '先写，后写']]);
  assert.ok(!net.calls.some(([, other]) => other === empty.id), '空白占位不问网站');
  const left = await leftovers(db);
  assert.deepEqual(left.map(record => record.data.draft), ['先写']);
  assert.equal(result.statuses.get(left[0].key).reason, 'changed');
  assert.equal(result.dropped, 2);
});

test('这一页正在写的、离线队列还没发完的，都不另外传', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const editing = draft({draft: '正在写'}), queued = edit('原文', '断网改的字', {localBacked: true, localQueued: true});
  await old.capture([editing, queued]);
  const net = site([{id: queued.id, text: '原文'}]);
  const result = await clean(db, net, {busy: id => id === editing.id, queueBusy: async id => id === queued.id});
  assert.equal(puts(net).length, 0);
  assert.ok(!net.calls.some(([, id]) => id === editing.id));
  assert.deepEqual(await reasonsLeft(db, result), {[editing.id]: 'inUse', [queued.id]: 'queued'});
});

test('旧格式的逐日记录：只读不传；网站那天原文一模一样才删，只是其中一句的也留给主人', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  await old.capture([{kind: 'legacy', category: 'life', date: yesterday, draft: '', dirty: false, phase: 'error'},
    {kind: 'legacy', category: 'work', date: yesterday, draft: '那天的原文\r\n', dirty: true, phase: 'error'},
    {kind: 'legacy', category: 'life', date: today, draft: '那天原文里的一句', dirty: true, phase: 'error'}]);
  const net = site([], new Map([['work:' + yesterday, '那天的原文\n'], ['life:' + today, '那天原文里的一句，还有别的']]));
  const result = await clean(db, net);
  assert.deepEqual(await reasonsLeft(db, result), {['life:' + today]: 'legacy'});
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

test('点 ↻：改过没发的替换网站上那条；网站后来改过的另存成今天一条，回信丢了重试也只多一条', async () => {
  const db = createMemoryDB(), old = journal(db, 'old');
  const rewritten = edit('甲乙丙', '甲丁丙'), moved = edit('原文', '手机上的版本', {date: yesterday});
  await old.capture([rewritten, moved]);
  const net = site([{id: rewritten.id, text: '甲乙丙'}, {id: moved.id, text: '后来改过', version: 3, date: yesterday}]);
  const pick = async id => (await leftovers(db)).filter(record => record.data.id === id);
  assert.equal((await retryRetainedDraft(pageIo(db, net), await pick(rewritten.id), 'edited')).dropped, 1);
  assert.equal(net.rows.get(rewritten.id).text, '甲丁丙');
  assert.equal('labels' in puts(net)[0][2], false, '没改标签就不带标签');
  const records = await pick(moved.id), copy = await copyId(records[0]);
  net.fail.lostAfterPut = offline();
  const lost = await retryRetainedDraft(pageIo(db, net), records, 'changed');
  assert.equal(lost.statuses.get(records[0].key).reason, 'offline');
  net.fail.lostAfterPut = null;
  assert.equal((await retryRetainedDraft(pageIo(db, net), await pick(moved.id), 'changed')).dropped, 1);
  assert.deepEqual(await leftovers(db), []);
  assert.equal(net.rows.get(moved.id).text, '后来改过', '原来那条不动');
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
