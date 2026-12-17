import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createMemoryDB} from '../web/offline/db.mjs';
import {createDraftJournal} from '../web/offline/drafts.mjs';
import {cleanRetainedDrafts, retryRetainedDraft, displayRetainedDrafts, copyId, retainedDraftVersions} from '../web/offline/draft-cleanup.mjs';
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
      await hold.read;
      if (fail.read) throw fail.read;
      const found = rows.has(id) ? view(rows.get(id)) : null;
      after.read?.(id);
      if (!found) throw Object.assign(new Error('该条记录不存在'), {status: 404});
      return found;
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
function pageIo(db, net, extra = {}) {
  const page = journal(db, 'page');
  return {today, ...net, drop: list => page.dropSnapshots(list), trim: (list, change) => page.trimSnapshots(list, change),
    current: list => page.unchanged(list), ...extra};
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

test('点发送后又改了字：两版都要在网站上这一条里对上才删（别的条有一样的字不算）；只对上一版、字删光了但发送那版没存上，都留着，也不自动传；↻ 两版都另存', async () => {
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
    [existing.id]: {reason: 'twoVersions', open: ['draft', 'sent']}, [done.id]: {reason: 'edited', open: ['draft']},
    ['work:' + yesterday]: {reason: 'legacy', open: ['draft']}});
  const records = (await leftovers(db)).filter(record => record.data.id === both.id);
  const retry = await retryRetainedDraft(pageIo(db, net), records, 'twoVersions');
  assert.equal(retry.dropped, 1);
  const copies = await Promise.all(['draft', 'sent'].map(tag => copyId(records[0], tag)));
  assert.deepEqual(copies.map(id => [net.rows.get(id)?.text, net.rows.get(id)?.date]), [['乙一', today], ['甲一', today]]);
  assert.ok(!net.rows.has(both.id), '原编号不动');
});

test('一份备份两版、其中一版是清空（发送时清空后又写字，或发送后又清空）：↻ 只确认存上的有字那版，清空那版单独留着，不整份删', async () => {
  const db = createMemoryDB(), old = journal(db, 'old'), legacyName = 'work:' + yesterday;
  const clearedFirst = edit('原文一', '乙一', {pending: sendOf('', 2), phase: 'unknown'});
  const clearedLater = edit('原文二', '', {pending: sendOf('乙二', 2), phase: 'unknown'});
  await old.capture([clearedFirst, clearedLater,
    {kind: 'legacy', category: 'work', date: yesterday, draft: '乙三', pending: sendOf(''), dirty: true, phase: 'unknown'}]);
  const net = site([{id: clearedFirst.id, text: '原文一'}, {id: clearedLater.id, text: '原文二'}], new Map([[legacyName, '原文三']]));
  assert.deepEqual(await statusesLeft(db, await clean(db, net)), {[clearedFirst.id]: {reason: 'edited', open: ['draft', 'sent']},
    [clearedLater.id]: {reason: 'sent', open: ['draft', 'sent']}, [legacyName]: {reason: 'legacy', open: ['draft', 'sent']}});
  const copies = [];
  for (const [name, expected, tag] of [[clearedFirst.id, 'edited'], [clearedLater.id, 'sent', 'sent'], [legacyName, 'legacy', 'draft']]) {
    const records = (await leftovers(db)).filter(record => nameOf(record.data) === name);
    if (tag) copies.push(await copyId(records[0], tag));
    const retry = await retryRetainedDraft(pageIo(db, net), records, expected);
    assert.deepEqual([retry.uploaded.length, retry.dropped, retry.kept, retry.statuses.get(records[0].key)],
      [1, 0, 1, {reason: 'empty', open: ['draft']}], name);
  }
  assert.deepEqual([net.rows.get(clearedFirst.id).text, ...copies.map(id => net.rows.get(id)?.text)], ['乙一', '乙二', '乙三'], '有字的那版都存上了');
  // 手机里只留下清空那版，各自单独一行；再核对也不再传
  const left = await leftovers(db);
  assert.deepEqual(left.map(record => [nameOf(record.data), record.data.draft, ...retainedDraftVersions(record.data).map(version => version.text)]).sort(),
    [[clearedFirst.id, '', ''], [clearedLater.id, '', ''], [legacyName, '', '']].sort());
  assert.equal(displayRetainedDrafts(left).length, 3);
  const again = await clean(db, net);
  assert.deepEqual(await reasonsLeft(db, again), {[clearedFirst.id]: 'empty', [clearedLater.id]: 'empty', [legacyName]: 'empty'});
  assert.equal(puts(net).length, 3);
  // 网站上那条后来真的清空了：清空那版也确认了，才删
  net.rows.set(clearedFirst.id, {...net.rows.get(clearedFirst.id), text: '', version: 4});
  await clean(db, net);
  assert.deepEqual(Object.keys(await reasonsLeft(db, again)).sort(), [clearedLater.id, legacyName].sort());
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
});

test('同一条有两份备份、核对途中网站上这条被改了或删了：每份都按编号现读一次，两份都留着', async () => {
  for (const change of ['edit', 'delete']) {
    const db = createMemoryDB(), id = randomUUID(), at = (owner, time) => createDraftJournal({db, getScope: () => scope, draftOwner: owner,
      locks: null, now: () => time});
    // 旧的一份是网站上原来的「甲」，新的一份在它上面改成了「丙」没发出去；先看新的那份。
    await at('old1', 1).capture([edit('甲', '甲', {id, version: 1, localVersion: 1, dirty: false, phase: 'error'})]);
    await at('old2', 2).capture([edit('甲', '丙', {id, version: 1, localVersion: 1})]);
    const net = site([{id, text: '甲', version: 1}]);
    // 读完第一份，网站上这条在别处被改成「乙」或删了
    net.after.read = () => {
      const row = net.rows.get(id);
      net.rows.set(id, change === 'edit' ? {...row, text: '乙', version: 2} : {...row, deleted: true, version: 2});
      net.after.read = null;
    };
    const result = await clean(db, net);
    const left = Object.fromEntries((await leftovers(db)).map(record => [record.data.draft, result.statuses.get(record.key)?.reason]));
    assert.deepEqual(left, {丙: 'edited', 甲: change === 'edit' ? 'changed' : 'deleted'}, change);
    assert.deepEqual(net.calls, [['GET', id], ['GET', id]], '每份各读一次，不借前一份读到的');
  }
});

test('编号不同、字一样的几份各传各的：别的编号、别的日子有一样的字都不算；已有的条也不因此删掉', async () => {
  const ids = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b'];
  for (const [first, second] of [ids, [...ids].reverse()]) {
    const db = createMemoryDB(), other = randomUUID();
    // 昨天、今天各一份「吃药」，网站上只有昨天另一个编号的「吃药」；今天还有两份同样的字、一份只差空格
    const night = draft({id: first, date: yesterday, draft: '吃药'}), noon = draft({id: second, draft: '吃药'});
    const pair = [draft({draft: '同一天\r\n的字'}), draft({draft: '同一天\n的字'})], spaced = draft({draft: '1 23'});
    const rewrite = edit('旧字', '别的条有的字');
    await journal(db, 'old').capture([night, noon, ...pair, spaced, rewrite]);
    const net = site([{id: other, date: yesterday, text: '吃药', version: 1}, {id: randomUUID(), text: '同一天\n的字', version: 1},
      {id: randomUUID(), text: '123', version: 1}, {id: rewrite.id, text: '旧字'}, {id: randomUUID(), text: '别的条有的字', version: 1}]);
    const result = await clean(db, net);
    assert.deepEqual(puts(net).map(([, id, body]) => [id, body.version, body.date, body.text]).sort(), [[night.id, 0, today, '吃药'],
      [noon.id, 0, today, '吃药'], [pair[0].id, 0, today, '同一天\n的字'], [pair[1].id, 0, today, '同一天\n的字'],
      [spaced.id, 0, today, '1 23']].sort(), '每份按自己的编号传一次，昨天的也传到今天');
    assert.deepEqual(await reasonsLeft(db, result), {[rewrite.id]: 'edited'}, '已有的条：别的条有一样的字也不删');
    assert.deepEqual([net.rows.get(other).text, net.rows.get(other).version], ['吃药', 1], '别的编号不动');
    assert.equal(result.dropped, 5);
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
  assert.ok(net.calls.every(call => ['GET', 'PUT'].includes(call[0])), '只按编号读、按编号传');
});

test('传之前再看一眼手机里这份：读网站的时候它被删了或又变了，就一笔不传', async () => {
  for (const change of ['delete', 'edit']) {
    const db = createMemoryDB(), old = journal(db, 'old'), row = draft({draft: '删除和补传撞上'});
    await old.capture([row]);
    const net = site(), read = pause(), seen = await leftovers(db);
    net.hold.read = read.gate;
    const running = clean(db, net);
    await until(() => net.calls.length === 1);
    if (change === 'delete') assert.equal(await journal(db, 'page').dropSnapshots(seen), 1);
    else await old.capture([{...row, draft: '又多写了几个字'}]);
    read.open();
    const result = await running;
    assert.deepEqual([puts(net).length, net.rows.size, result.uploaded.length], [0, 0, 0], change);
    assert.deepEqual((await leftovers(db)).map(record => record.data.draft), change === 'delete' ? [] : ['又多写了几个字'], change);
  }
});

test('连不上网站、传的时候断了：一份不删，下次再看', async () => {
  for (const broken of ['read', 'put']) {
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
