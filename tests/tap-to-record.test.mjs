// 2026-12-16 点一下就录、录完再选：碎碎念页右下「录音」点一下马上开麦，不先选种类；
// 录着的原声每 10 秒存进手机、每 10 分钟切一段，网站这时什么都不知道；点「结束」后问一次种类，
// 现在不选就保留在待归类，直到本人选择日记或长录音。
import test from 'node:test';
import assert from 'node:assert/strict';
import {memoryDb} from './memory-outbox.mjs';
import {finishes, never, page, plain, segPuts} from './recording-page.mjs';

const MIN = 60 * 1000;
/** 点一下「录音」。选种类那块面板在假页面上不画，只看它记下的选择。 */
async function tap(app) {
  app.run('paintChoice = () => {}; openSheet()');
  await app.settle();
}
async function stop(app) {
  const stopping = app.run('stopRecording()');
  await app.settle(); await stopping; await app.settle();
}
const kept = app => [...app.rows.values()].filter(row => !row.finish && !row.drop); // 「待删」标记不算录音
const registered = app => app.created().map(one => plain(one.body));
// 这一页用上浏览器的锁（navigator.locks）：同一个手机上的几页共用一个（替身在最下面）。
function withLocks(app, store) {
  app.shared.locks = store.locks ||= lockManager();
  app.run('navigator.locks = shared.locks');
  return app;
}
// 重开：同一个手机上再开一页。上一页已经没了，它拿的锁也跟着没了。找回、按默认交、补删都要先拿到锁（2026-12-17）。
async function reopen(store, options = {}) {
  const app = withLocks(await page({store, ...options}), store);
  app.run('paintChoice = () => {}; document.body = {}');
  return app;
}

test('点一下就录：马上开麦、走表，不先选种类；录着时网站什么都不知道，原声每 10 秒存进手机', async () => {
  const app = await page({site: never});
  await tap(app);
  assert.equal(app.shared.recorder?.state, 'recording', '没有先弹选种类');
  assert.equal(app.run('rec.mode'), 'pick');
  await app.pass(30000);
  assert.ok(app.clock() > 29000, '表在走');
  assert.deepEqual([app.created().length, app.shared.puts.length], [0, 0], '不登记、不上传');
  const rows = kept(app);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pick, 'rec', '在手机里标着「录着、还没选」');
  assert.ok(rows[0].blob.size > 0 && rows[0].durationMs > 20000, '说过的话已经在手机里');
  assert.equal(app.run('choice'), null);
});

test('结束后问一次种类；选日记：手机里那几段改成日记，登记一次、全传上去、收尾一次', async () => {
  const app = await page();
  await tap(app);
  await app.pass(25 * MIN);
  await stop(app);
  assert.equal(app.run('choice.mode'), '');

  assert.ok(kept(app).length === 3 && kept(app).every(row => row.pick === 'ask'), '每段 10 分钟，三段都在手机里等选');
  assert.deepEqual([app.created().length, app.shared.puts.length], [0, 0], '没选之前不交');
  app.run(`chooseKind('note')`);
  assert.equal(app.run('choice.mode'), '', '灰掉的随手记点了不算');
  app.run(`chooseKind('long'); chooseKind('diary')`);
  await app.run('settleKind(choice)');
  await app.run('flushOutbox()');
  const [body] = registered(app);
  assert.equal(app.created().length, 1);
  assert.equal(body.mode, 'diary');
  const id = body.id;
  assert.deepEqual(segPuts(app).map(one => one.url.split('/segments/')[1]), ['1', '2', '3']);
  assert.deepEqual(segPuts(app).map(one => Number(one.duration)), [10 * MIN, 10 * MIN, 5 * MIN], '每段 10 分钟');
  assert.equal(finishes(app, id), 1);
  assert.equal(app.rows.size, 0, '传完手机里那份清掉');
  assert.ok(app.shared.toasts.includes('录音存好了，稍后整理进当天的日记。'));
});

test('短录音和长录音都不默认归类，稍后可选长录音，原声只交一次', async () => {
  for (const duration of [30000,11*MIN]) {
    const app = await page();
    await tap(app); await app.pass(duration); await stop(app);
    const id = app.run('choice.id');
    await app.pass(60000,false);
    assert.equal(app.run('choice.mode'),'');
    await app.run('parkChoice(choice)');
    await app.run('flushOutbox()');
    assert.equal(app.created().length,0);
    assert.ok(kept(app).every(row => row.pick === 'hold'));
    assert.equal((await app.run('localCards()'))[0].pendingKind,true);
    await app.run(`classifyPending('${id}', 'long')`);
    await app.run('flushOutbox()');
    assert.deepEqual(registered(app).map(body => body.mode),['long']);
    assert.equal(finishes(app,id),1);
  }
});

test('录到一半 App 被划掉、手机没电：重开后这条还在，问一次种类，不选就待归类', async () => {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(70000);
  const id = first.run('rec.id');
  // 不点结束，这一页就没了。
  const again = await reopen(store);
  await again.run('flushOutbox()');
  assert.equal(again.run('choice?.id'), id, '重开后问一次');
  assert.equal(again.run('choice.recovered'), true);
  assert.ok(again.run('choice.durationMs') >= 60000, '说过的都还在');
  assert.equal(again.run('choice.mode'), '');
  assert.deepEqual([again.created().length, segPuts(again).length], [0, 0], '问着的时候不交');
  await again.pass(15000, false);
  assert.equal(again.created().length,0);
  await again.run("chooseKind('long'); settleKind(choice)");
  await again.run('flushOutbox()');
  assert.deepEqual(registered(again).map(body => [body.id, body.mode]), [[id, 'long']]);
  assert.equal(segPuts(again).length, 1);
  assert.equal(store.rows.size, 0);

  // 问过但没选，重开以后只在录音库显示待归类。
  const asked = memoryDb();
  const before = await page({store: asked});
  await tap(before);
  await before.pass(11 * MIN);
  await stop(before);
  const askedId = before.run('choice.id');
  const later = await reopen(asked);
  await later.run('flushOutbox()');
  assert.equal(later.run('choice'), null, '不再问');
  assert.equal(later.created().length,0);
  await later.run(`classifyPending('${askedId}','diary')`);
  await later.run('flushOutbox()');
  assert.deepEqual(registered(later).map(body => [body.id, body.mode]), [[askedId, 'diary']]);
  assert.equal(segPuts(later).length, 2);
  assert.equal(finishes(later, askedId), 1);
  assert.equal(asked.rows.size, 0);
  assert.ok(later.shared.toasts.some(text => /日记/.test(text)));
});

test('「不要这条」：录音停掉，手机里存的几段一起删，网站什么都不知道；录了一分钟以上先问一句', async () => {
  const app = await page();
  app.run('window.confirm = () => false');
  await tap(app);
  await app.pass(70000);
  await app.run('discardRecording()');
  assert.equal(app.shared.recorder.state, 'recording', '一分钟以上，点了取消就接着录');
  app.run('window.confirm = () => true');
  await app.run('discardRecording()');
  await app.settle();
  assert.equal(app.run('rec'), null);
  assert.equal(app.shared.recorder.state, 'inactive');
  assert.equal(app.run('choice'), null, '不问种类');
  assert.equal(app.rows.size, 0);
  await app.run('flushOutbox()');
  assert.deepEqual([app.created().length, app.shared.puts.length], [0, 0]);
});

test('选完以后上传的进度画在录音页的卡片上：没选的写「还没选种类」，传着的写第几段', async () => {
  const app = await page({put: async url => /segments\/2$/.test(url) ? never() : Response.json({data: {status: 'done'}})});
  await tap(app);
  await app.pass(25 * MIN);
  await stop(app);
  const id = app.run('choice.id');
  const card = async () => plain(await app.run('localCards()')).find(one => one.id === id);
  assert.equal((await card()).status_label, '录好了，正在选种类');
  app.run("chooseKind('diary')");
  await app.run('settleKind(choice)');
  void app.run('flushOutbox()');
  await app.settle();
  const sending = await card();
  assert.equal(sending.status_label, '正在上传 1/3 段', '第 2 段卡着：已传 1 段，共 3 段');
  assert.equal(sending.status, 'transcribing');
});

test('一次能录满一节课：两个多小时不在半路停，13 段都交上去', async () => {
  const app = await page();
  await tap(app);
  await app.pass(125 * MIN);
  assert.equal(app.shared.recorder.state, 'recording', '过了 30 分钟、60 分钟都没截断');
  assert.equal(kept(app).length, 13, '12 段满 10 分钟，加正在录的一段');
  await stop(app);
  app.run(`chooseKind('long')`);
  await app.run('settleKind(choice)');
  await app.run('flushOutbox()');
  const [body] = registered(app);
  assert.equal(body.mode, 'long');
  assert.equal(segPuts(app).length, 13);
  assert.equal(finishes(app, body.id), 1);
  assert.equal(app.rows.size, 0);
  assert.equal(app.run('LIMITS.pick'), 180 * MIN, '最长 3 小时');
});

test('退回旧版又升回来：旧页面把还没选的当成网站没收，升回来后选过日记再交', async () => {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(11 * MIN);
  await stop(first);
  const id = first.run('choice.id');
  // 旧版（129）不认识 pick：拿 mode 'pick' 去登记，网站不收，记下 refused。
  for (const row of store.rows.values()) if (!row.finish) row.refused = {code: 'VALIDATION_ERROR', message: '录音模式无效', at: 1};
  const back = await reopen(store);
  await back.run('flushOutbox()');
  assert.equal(back.created().length,0);
  await back.run(`classifyPending('${id}','diary')`);
  await back.run('flushOutbox()');
  assert.deepEqual(registered(back).map(body => [body.id, body.mode]), [[id, 'diary']]);
  assert.equal(segPuts(back).length, 2);
  assert.equal(finishes(back, id), 1);
  assert.equal(store.rows.size, 0);
});

// —— 独立审查必改 1（12-16）：手机存不进去时，内存里的整段和最后一句不能丢，也不能说「已存」 ——
const status = app => app.run('takeStatus(rec)[0]');
const tailOf = app => segPuts(app).map(one => one.bytes).join('');

test('录了 12 分钟手机存满：最后一句留在内存里，不说已存；腾出空间就存回去，没腾出就选好种类后直接传', async () => {
  for (const freed of [true, false]) {
    const store = memoryDb();
    const app = await page({store});
    await tap(app);
    await app.pass(12 * MIN);
    assert.equal(status(app), '已存到手机');
    store.full = true;
    app.shared.word = '尾';
    await app.pass(53000);
    assert.equal(status(app), '手机空间不够，先别关', '录着的时候就说清楚');
    await stop(app);
    assert.equal(app.run('choice.unsaved.size'), 1, '第 2 段（10:00–12:53）整段留在内存里');
    const panel = app.run('choiceHtml(choice)');
    assert.match(panel, /手机空间不够，有一段还没存进手机，先别关这个页面/);
    assert.doesNotMatch(panel, /已经存在手机里了/);
    if (freed) store.full = false;
  await app.run("chooseKind('diary'); settleKind(choice)");
    assert.ok(app.shared.toasts.includes(freed ? '录音存好了，稍后整理进当天的日记。' : '手机空间不够：这条正在直接上传，传完之前先别关这个页面。'),
      JSON.stringify(app.shared.toasts));
    assert.equal(app.created().length, 0, '还没传');
    await app.run('flushOutbox()');
    const [body] = registered(app);
    assert.equal(body.mode, 'diary');
    const durations = segPuts(app).map(one => Number(one.duration));
    assert.deepEqual(durations.length, 2);
    assert.ok(Math.abs(durations[0] + durations[1] - (12 * MIN + 53000)) < 1000, '一共 12 分 53 秒，没少：' + durations);
    assert.ok(tailOf(app).includes('尾'.repeat(200)), '最后那句传上去了');
    assert.equal(finishes(app, body.id), 1, '整段传完才收尾，只收一次');
    assert.equal(app.run('heldRows.size'), 0);
  }
});

test('手机从一开始就存不进：不说「已存到手机」；最后一句留在内存里，默认交的时候直接传上去', async () => {
  const store = memoryDb();
  store.full = true;
  const app = await page({store});
  await tap(app);
  await app.pass(3000);
  assert.notEqual(status(app), '已存到手机', '第一块还没写进手机，不说已存');
  await app.pass(9000);
  assert.equal(status(app), '手机空间不够，先别关');
  app.shared.word = '尾';
  await app.pass(3000);
  await stop(app);
  assert.equal(store.rows.size, 0, '手机里什么都没有');
  assert.match(app.run('choiceHtml(choice)'), /手机空间不够/);
  await app.run("chooseKind('diary'); settleKind(choice)");
  assert.ok(app.shared.toasts.includes('手机空间不够：这条正在直接上传，传完之前先别关这个页面。'));
  assert.ok(!app.shared.toasts.some(text => /录音存好了/.test(text)), '没保住之前不说存好了');
  await app.run('flushOutbox()');
  const [body] = registered(app);
  assert.equal(body.mode, 'diary');
  assert.equal(segPuts(app).length, 1);
  assert.ok(tailOf(app).includes('尾'.repeat(10)), '最后一句在');
  assert.ok(Number(segPuts(app)[0].duration) >= 14000);
  assert.equal(app.run('heldRows.size'), 0);
});

test('只在内存里的段没传上去之前，不拿手机里那半截收尾', async () => {
  const store = memoryDb();
  let down = false;
  const app = await page({store, put: async url => down && /segments\/2$/.test(url) ? Response.json({error: {code: 'TEMP', message: '暂时不行'}}, {status: 503})
    : Response.json({data: {status: 'done'}})});
  await tap(app);
  await app.pass(11 * MIN);
  store.full = true;
  await app.pass(30000);
  await stop(app);
  app.run(`chooseKind('long')`);
  down = true;
  await app.run('settleKind(choice)');
  await app.run('flushOutbox()');
  const [body] = registered(app);
  assert.equal(finishes(app, body.id), 0, '第 2 段还在内存里没传上去：先不收尾');
  down = false;
  await app.run('flushOutbox()');
  assert.equal(finishes(app, body.id), 1);
  assert.equal(app.run('heldRows.size'), 0);
});

test('正好 10 分钟：到点切出的最后一小块也交上去，按真实时长进日记', async () => {
  const app = await page();
  await tap(app);
  await app.pass(10 * MIN);
  await app.pass(500);
  await stop(app);
  assert.doesNotMatch(app.run('choiceHtml(choice)'), /随手记/);

  await app.run("chooseKind('diary'); settleKind(choice)");
  await app.run('flushOutbox()');
  const [body] = registered(app);
  assert.equal(body.mode, 'diary');
  const durations = segPuts(app).map(one => Number(one.duration));
  assert.equal(durations.length, 2, '最后那一小块没丢');
  assert.ok(durations[0] + durations[1] > 10 * MIN);
});

// —— 复核必改 1（12-16）：先存后转。选完（或默认交）先把完整原声存回手机或放进待传队列，再去等转字 ——
/** 关页面时浏览器会不会先问一句。 */
const blocksClose = app => {
  const event = new app.shared.Event('beforeunload', {cancelable: true});
  app.run('window').dispatchEvent(event);
  return event.defaultPrevented;
};
async function spaceFullAt24s(store) {
  const app = await page({store});
  app.shared.Event = app.run('Event');
  app.run(`install();
    document.body = {append(el) { shared.notice = el; }};
    document.createElement = () => ({setAttribute() {}, remove() { shared.notice = null; }});
    document.getElementById = id => id === 'rl-held-notice' ? shared.notice || null : null;
    recordingLevel = async () => 0.01; // 有声音（刚过静音线）
    transcribeBlob = () => new Promise(() => {}); // 转字请求一直没回音`);
  await tap(app);
  await app.pass(24000);
  store.full = true;
  app.shared.word = '尾';
  await app.pass(12000);
  await stop(app);
  assert.equal(app.run('choice.unsaved.size'), 1, '手机里只有前面一截，整段 36 秒在内存里');
  assert.equal(blocksClose(app), true, '面板开着：关页面先问');
  return app;
}
const fullCopy = row => row && !row.pick && row.mode === 'note' && row.durationMs >= 35500 && row.blob;

test('先存后转：存满后腾出了空间，按旧选择交以后转字卡着，手机里也已经是完整 36 秒；关掉重开能补全', async () => {
  const store = memoryDb();
  const app = await spaceFullAt24s(store);
  store.full = false;
  // 升级前已选择随手记的队列仍走旧的保存和转字流程。
  app.run("void settleKind(choice, 'note')");
  await app.settle();
  assert.equal(app.run('choice'), null, '15 秒按按旧选择交了');
  const [row] = kept(app);
  assert.ok(fullCopy(row), '转字还没回来，完整原声已经按随手记存进手机：' + JSON.stringify({pick: row?.pick, mode: row?.mode, ms: row?.durationMs}));
  assert.equal(app.run('heldRows.size'), 0);
  assert.equal(blocksClose(app), false, '都存好了，关页面不用拦');
  assert.equal(app.shared.notice ?? null, null, '不挂「先别关」');
  // 这时关掉页面再打开：手机里那份整段交上去。
  const again = await reopen(store);
  await again.run('flushOutbox()');
  const [body] = registered(again);
  assert.equal(body.mode, 'note');
  assert.equal(segPuts(again).length, 1);
  assert.ok(Number(segPuts(again)[0].duration) >= 35500, '补全 36 秒：' + segPuts(again)[0].duration);
  assert.ok(segPuts(again)[0].bytes.includes('尾'.repeat(40)), '后 12 秒在');
  assert.equal(segPuts(again)[0].direct, '1');
  assert.equal(store.rows.size, 0);
});

test('先存后转：存满后一直没腾出空间，按旧选择交以后「先别关」一直挂着、关页面一直拦，页面开着最后整段传上去', async () => {
  const store = memoryDb();
  const app = await spaceFullAt24s(store);
  // 升级前已选择随手记的队列仍走旧的保存和转字流程。
  app.run("void settleKind(choice, 'note')");
  await app.settle();
  assert.equal(app.run('choice'), null);
  assert.ok(fullCopy(app.run('[...heldRows.values()][0]')), '完整 36 秒在待传队列里');
  for (const wait of [0, 10500, 20000]) {
    await app.pass(wait, false);
    assert.equal(blocksClose(app), true, '等转字的时候关页面也拦（' + wait + ' 毫秒）');
    assert.ok(app.shared.notice, '「先别关」一直看得到');
  }
  await app.pass(20000, false); // 转字超时，交给网站转
  await app.run('flushOutbox()');
  const [body] = registered(app);
  assert.equal(body.mode, 'note');
  assert.equal(segPuts(app).length, 1);
  assert.ok(Number(segPuts(app)[0].duration) >= 35500, '整段 36 秒：' + segPuts(app)[0].duration);
  assert.ok(segPuts(app)[0].bytes.includes('尾'.repeat(40)));
  assert.equal(app.run('heldRows.size'), 0);
  assert.equal(app.shared.notice, null, '传完「先别关」收起');
  assert.equal(blocksClose(app), false, '传完不再拦');
});

test('先存后转：转字照常回来的，存好以后改写那一行，登记时带上手机转好的字', async () => {
  const store = memoryDb();
  const app = await page({store});
  let answer;
  app.shared.heard = new Promise(resolve => { answer = resolve; });
  app.run(`recordingLevel = async () => 0.2; transcribeBlob = () => shared.heard;`);
  await tap(app);
  await app.pass(20000);
  await stop(app);
  // 升级前已选择随手记的队列仍走旧的保存和转字流程。
  app.run("void settleKind(choice, 'note')");
  await app.settle();
  assert.ok(kept(app)[0] && !kept(app)[0].pick && kept(app)[0].text === '', '先存进手机，字还没回来');
  answer('明天开会');
  await app.settle();
  assert.equal(kept(app)[0].text, '明天开会');
  await app.run('flushOutbox()');
  const [body] = registered(app);
  assert.deepEqual([body.mode, body.transcript], ['note', '明天开会']);
  assert.equal(segPuts(app)[0].direct, '1');
});

test('手机一直存满、选日记：整段传完、收尾成功后，「先别关」撤掉，关页面不再拦', async () => {
  const store = memoryDb();
  const app = await spaceFullAt24s(store);
  app.run(`chooseKind('diary')`);
  await app.run('settleKind(choice)');
  assert.ok(app.shared.notice, '存不进：挂着「先别关」');
  await app.run('flushOutbox()');
  const [body] = registered(app);
  assert.equal(body.mode, 'diary');
  assert.equal(finishes(app, body.id), 1);
  assert.equal(app.run('heldRows.size'), 0);
  assert.equal(app.shared.notice, null, '收尾成功后提示撤掉');
  assert.equal(blocksClose(app), false);
});

// —— 2026-12-17 录完能丢掉：选种类那块面板上一个垃圾桶，点了先问「不要这段？」，确认才删 ——
const act = (app, action) => app.run(`choiceAction(${JSON.stringify(action)}, { dataset: {} })`);

test('录完不要这段：先问一句；问着时 15 秒不数，取消回到选种类、重新数；确认后手机里一点不留，网站什么都不知道', async () => {
  const app = await page();
  await tap(app);
  await app.pass(70000);
  await stop(app);
  const id = app.run('choice.id');
  assert.ok(kept(app).length === 1 && [...app.rows.values()].some(row => row.finish), '手机里有一段和收尾标记，等着选');
  assert.equal(act(app, 'kind-drop'), true);
  assert.equal(app.run('choice.dropping'), true, '先问「不要这段？」');
  act(app, 'kind'); // 问着的时候下面那块面板点不到
  await app.pass(20000, false);
  assert.equal(app.run('choice?.id'), id, '问着的时候不数 15 秒，不会自己交出去');
  act(app, 'drop-no');
  assert.equal(app.run('choice.dropping'), false, '取消：回到选种类');
  await app.pass(14000, false);
  assert.equal(app.run('choice?.id'), id, '取消后重新数 15 秒');
  act(app, 'kind-drop');
  act(app, 'drop-yes');
  await app.settle();
  assert.equal(app.run('choice'), null);
  assert.equal(app.rows.size, 0, '手机里的录音、收尾标记都删了，没有待上传的');
  assert.ok(app.shared.toasts.includes('录音已删掉。'), JSON.stringify(app.shared.toasts));
  await app.run('flushOutbox()');
  await app.pass(20000, false);
  const asked = app.shared.asked.filter(one => one.path !== '/note-entries/labels'); // 面板读标签那一下不算
  assert.deepEqual([app.created().length, app.shared.puts.length, asked.length], [0, 0, 0], '不登记、不上传、不转字，碎碎念里没有：' + JSON.stringify(asked));
  await tap(app);
  assert.equal(app.run('rec.mode'), 'pick', '丢掉以后能马上再录一条');
});

test('「保存」那条路不变：点过垃圾桶又取消，照样按选的种类交，不多一步', async () => {
  const app = await page();
  await tap(app);
  await app.pass(20000);
  await stop(app);
  act(app, 'kind-drop');
  act(app, 'drop-no');
  app.run(`chooseKind('diary')`);
  act(app, 'kind-done');
  await app.settle();
  await app.run('flushOutbox()');
  assert.deepEqual(registered(app).map(body => body.mode), ['diary']);
  assert.equal(segPuts(app).length, 1);
  assert.equal(app.rows.size, 0);
});

test('重开后找回的那条也能不要：删了以后不再问、不交', async () => {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(70000);
  const again = await reopen(store);
  await again.run('flushOutbox()');
  assert.equal(again.run('choice.recovered'), true);
  act(again, 'kind-drop');
  act(again, 'drop-yes');
  await again.settle();
  assert.equal(store.rows.size, 0);
  await again.run('flushOutbox()');
  await again.pass(20000, false);
  assert.equal(again.run('choice'), null, '不再问');
  assert.deepEqual([again.created().length, segPuts(again).length], [0, 0]);
});

test('手机存满时不要这段：内存里那一截也丢掉，不挂「先别关」、关页面不拦，什么都不传', async () => {
  const store = memoryDb();
  const app = await spaceFullAt24s(store);
  act(app, 'kind-drop');
  assert.equal(blocksClose(app), true, '问着的时候还没删：关页面照样先问');
  act(app, 'drop-yes');
  await app.settle();
  assert.equal(app.run('choice'), null);
  assert.equal(app.run('heldRows.size'), 0);
  assert.equal(store.rows.size, 0);
  assert.equal(blocksClose(app), false, '删干净了，关页面不用拦');
  assert.equal(app.shared.notice ?? null, null, '不挂「先别关」');
  store.full = false;
  await app.run('flushOutbox()');
  await app.pass(20000, false);
  assert.deepEqual([app.created().length, segPuts(app).length], [0, 0]);
});

test('手机里删不掉（事务中止）：先记的「待删」留着，一行没少；面板放回来、不自己交；改点「完成」先撤掉「待删」，整条照常交', async () => {
  const app = await page();
  await tap(app);
  await app.pass(30000);
  await stop(app);
  const id = app.run('choice.id');
  app.store.failDelete = true;
  assert.equal(await app.run(`outboxDelete('${id}:1').then(() => '删了', () => '没删')`), '没删', '单删一行碰上中止：说没删，不会一直等');
  act(app, 'kind-drop');
  act(app, 'drop-yes');
  await app.settle();
  assert.equal(app.run('choice?.id'), id, '面板放回来');
  assert.equal(app.run('choice.dropping'), false);
  assert.equal(app.run('choice.marked'), true, '「待删」记上了');
  assert.ok(app.rows.has(id + ':drop') && kept(app).length === 1 && app.rows.has(id + ':finish'), '一个事务整条删：中止了就一行不少');
  assert.ok(app.shared.toasts.some(text => /没删掉，录音还在这台设备上/.test(text) && /下次打开会再删/.test(text)), JSON.stringify(app.shared.toasts));
  assert.doesNotMatch(app.run('choiceHtml(choice)'), /秒后自己收起/, '放回来的面板不自己收起，那一行倒数也不显示');
  await app.pass(30000, false);
  await app.run('flushOutbox()');
  assert.equal(app.run('choice?.id'), id, '不会 15 秒后自己交出去');
  assert.deepEqual([app.created().length, segPuts(app).length], [0, 0]);
  app.store.failDelete = false;
  act(app, 'kind-drop');
  act(app, 'drop-no');
  assert.match(app.run('choiceHtml(choice)'), /需要处理的录音/);
  app.run("chooseKind('diary')");
  act(app, 'kind-done');
  await app.settle();
  await app.run('flushOutbox()');
  assert.equal(app.rows.has(id + ':drop'), false, '改点「完成」：先撤掉「待删」');
  assert.deepEqual(registered(app).map(body => [body.id, body.mode]), [[id, 'diary']], '整条照常交');
  assert.equal(segPuts(app).length, 1);
  assert.equal(app.rows.size, 0);
});

test('存满时删不掉：内存里那整段不丢，明说关掉会按默认存上去；腾出空间后改选日记，交上去的是完整 36 秒', async () => {
  const store = memoryDb();
  const app = await spaceFullAt24s(store);
  store.failDelete = true;
  act(app, 'kind-drop');
  act(app, 'drop-yes');
  await app.settle();
  assert.equal(app.run('choice?.unsaved.size'), 1, '内存里那整段 36 秒还在');
  assert.equal(app.run('choice.marked'), false, '手机存满，「待删」也记不上');
  assert.ok(app.shared.toasts.some(text => /没删掉/.test(text) && /按默认存上去/.test(text)), JSON.stringify(app.shared.toasts));
  assert.equal(blocksClose(app), true, '关页面照样先问');
  store.full = false;
  store.failDelete = false;
  app.run(`chooseKind('diary')`);
  act(app, 'kind-done');
  await app.settle();
  await app.run('flushOutbox()');
  assert.deepEqual(registered(app).map(body => body.mode), ['diary']);
  const total = segPuts(app).reduce((sum, one) => sum + Number(one.duration), 0);
  assert.ok(total >= 35500, '交上去的是完整 36 秒，不是存满前那 20 来秒：' + total);
});

test('删到一半页面没了：重开先把记了「待删」的整条删掉，不问、不登记、不上传；还删不掉也不交', async () => {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(25 * MIN);
  await stop(first);
  const id = first.run('choice.id');
  store.failDelete = true;
  act(first, 'kind-drop');
  act(first, 'drop-yes');
  await first.settle();
  assert.ok(store.rows.has(id + ':drop') && kept(first).length === 3, '三段都在，记着「待删」');
  // 这一页没了。再打开时还是删不掉：不问、不交。
  const stuck = await reopen(store);
  await stuck.run('flushOutbox()');
  assert.equal(stuck.run('choice'), null, '不再问');
  assert.deepEqual([stuck.created().length, segPuts(stuck).length], [0, 0], '也不按默认交');
  // 又能删了：下次补传整条删掉。
  store.failDelete = false;
  const later = await reopen(store);
  await later.run('flushOutbox()');
  assert.equal(store.rows.size, 0, '几段、收尾标记、「待删」都没了');
  assert.deepEqual([later.created().length, segPuts(later).length, finishes(later, id)], [0, 0, 0]);
  assert.equal(later.run('choice'), null);
});

// 浏览器的锁（navigator.locks）的替身：同一个手机上的几页共用。
function lockManager() {
  const held = new Set(), queue = new Map();
  const free = name => { held.delete(name); queue.get(name)?.shift()?.(); };
  const grant = (name, fn, resolve, reject) => {
    held.add(name);
    Promise.resolve().then(() => fn({name})).then(value => { free(name); resolve(value); }, error => { free(name); reject(error); });
  };
  return {
    request(name, options, fn) {
      if (typeof options === 'function') [fn, options] = [options, {}];
      return new Promise((resolve, reject) => {
        if (!held.has(name)) grant(name, fn, resolve, reject);
        else if (options.ifAvailable) Promise.resolve().then(() => fn(null)).then(resolve, reject);
        else (queue.get(name) || queue.set(name, []).get(name)).push(() => grant(name, fn, resolve, reject));
      });
    },
    async query() { return {held: [...held].map(name => ({name})), pending: []}; },
  };
}
async function recoveredTwice({locks} = {}) {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(70000);
  const id = first.run('rec.id');
  // 录到一半这一页没了；同一个手机上又开了两页。
  const [a, b] = [await page({store}), await page({store})];
  for (const one of [a, b]) {
    if (locks) { one.shared.locks = locks; one.run('navigator.locks = shared.locks'); }
    one.run('paintChoice = () => {}; document.body = {}');
  }
  return {store, id, a, b};
}

test('重开找回的那条：问的那一页拿着锁，别的页面不按默认交；确认后整条删掉', async () => {
  const {store, id, a, b} = await recoveredTwice({locks: lockManager()});
  await a.run('flushOutbox()');
  assert.equal(a.run('choice?.id'), id, 'A 页找回来问');
  act(a, 'kind-drop');
  await b.run('flushOutbox()');
  await b.pass(20000, false);
  await b.run('flushOutbox()');
  assert.equal(b.run('choice'), null, 'B 页不再问同一条');
  assert.deepEqual([b.created().length, segPuts(b).length], [0, 0], 'A 页拿着锁：B 页不交');
  act(a, 'drop-yes');
  await a.settle();
  assert.ok(a.shared.toasts.includes('录音已删掉。'));
  assert.equal(store.rows.size, 0);
  await b.run('flushOutbox()');
  assert.deepEqual([b.created().length, segPuts(b).length], [0, 0]);
});

test('没有锁的浏览器：找回、按默认交都不做，录音留在手机里；等有锁的页面打开再问', async () => {
  const {store, id, a, b} = await recoveredTwice();
  await a.run('flushOutbox()');
  await b.run('flushOutbox()');
  await b.pass(20000, false);
  await b.run('flushOutbox()');
  assert.deepEqual([a.run('choice'), b.run('choice')], [null, null], '两页都不问');
  assert.deepEqual([a.created().length, segPuts(a).length, b.created().length, segPuts(b).length], [0, 0, 0, 0], '也不按默认交');
  assert.equal(kept(a).length, 1, '录音还在手机里');
  const later = await reopen(store);
  await later.run('flushOutbox()');
  assert.equal(later.run('choice?.id'), id, '有锁的页面打开时再问');
});

test('点「完成」后改种类改到一半页面没了：日记、长录音重开都按原来选的补齐，整条传上去', async () => {
  for (const mode of ['diary', 'long']) {
    const store = memoryDb();
    const first = await page({store});
    await tap(first);
    await first.pass(11 * MIN);
    await stop(first);
    const id = first.run('choice.id');
    first.run(`chooseKind('${mode}')`);
    // 第 1 段改好、存进手机以后页面没了：后面的写入都停在半路。
    first.run('var __putsLeft = 1, __realPut = outboxPut; outboxPut = row => __putsLeft-- > 0 ? __realPut(row) : new Promise(() => {})');
    act(first, 'kind-done');
    await first.settle();
    assert.deepEqual(kept(first).map(row => [row.seq, row.pick || row.mode]), [[1, mode], [2, 'ask']], mode + '：定到一半');
    const later = await reopen(store);
    await later.run('flushOutbox()');
    assert.deepEqual(registered(later).map(body => [body.id, body.mode]), [[id, mode]], mode + '：沿用原来选的种类，只登记一次');
    assert.equal(segPuts(later).length, 2, mode + '：两段都传了');
    assert.equal(finishes(later, id), 1);
    assert.equal(store.rows.size, 0);
    assert.equal(later.run('choice'), null, '不再问');
    assert.ok(later.shared.toasts.includes(later.run(`KIND_SAVED.${mode}`)), JSON.stringify(later.shared.toasts));
  }
});

test('定到一半、这一页拿不到锁：整条都先不传，不会只传已经定好的那几段', async () => {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(11 * MIN);
  await stop(first);
  const id = first.run('choice.id');
  first.run('var __putsLeft = 1, __realPut = outboxPut; outboxPut = row => __putsLeft-- > 0 ? __realPut(row) : new Promise(() => {})');
  act(first, 'kind-done');
  await first.settle();
  const nolock = await page({store});
  nolock.run('paintChoice = () => {}; document.body = {}');
  await nolock.run('flushOutbox()');
  assert.deepEqual([nolock.created().length, segPuts(nolock).length, finishes(nolock, id)], [0, 0, 0], '没锁：不补齐，也不先传定好的那段');
  assert.equal(kept(nolock).length, 2, '两段都还在手机里');
});

test('找回时手机存满、写不进去：放开锁，不耽误别的录音；腾出空间后照常问', async () => {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(70000);
  const stuckId = first.run('rec.id'); // 录到一半页面没了
  const second = await page({store});
  await tap(second);
  await second.pass(11 * MIN);
  await stop(second);
  const askedId = second.run('choice.id'); // 问过没选，页面没了
  store.full = true;
  const app = await reopen(store);
  await app.run('flushOutbox()');
  assert.equal(app.run('choice'), null, '「在问」写不进去：先不问');
  assert.deepEqual((await store.locks.query()).held, [], '锁都放开了');
  assert.equal(registered(app).length,0);
  assert.equal(segPuts(app).length,0);
  assert.ok([...store.rows.values()].some(row => row.recordingId === askedId));

  store.full = false;
  await app.run('flushOutbox()');
  assert.equal(app.run('choice?.id'), stuckId, '腾出空间：再补传时照常问');
});

test('删不掉、面板放回来时，别的页面补传不去删它（有锁时拿不到这一条的锁，没锁时不补删）；回来点「完成」整条存上', async () => {
  for (const locked of [true, false]) {
    const store = memoryDb();
    const a = await page({store});
    if (locked) withLocks(a, store);
    await tap(a);
    await a.pass(70000);
    await stop(a);
    const id = a.run('choice.id');
    store.failDelete = true;
    act(a, 'kind-drop');
    act(a, 'drop-yes');
    await a.settle();
    assert.equal(a.run('choice?.id'), id, '面板放回来');
    store.failDelete = false;
    const b = await page({store});
    if (locked) withLocks(b, store);
    b.run('paintChoice = () => {}; document.body = {}');
    await b.run('flushOutbox()');
    assert.ok(store.rows.has(id + ':drop') && kept(a).length === 1, (locked ? '有锁' : '没锁') + '：B 页没去删');
    a.run("chooseKind('diary')");
    act(a, 'kind-done');
    await a.settle();
    await a.run('flushOutbox()');
    assert.deepEqual(registered(a).map(body => [body.id, body.mode]), [[id, 'diary']]);
    assert.equal(segPuts(a).length, 1);
    assert.ok(a.shared.toasts.includes('录音存好了，稍后整理进当天的日记。'), JSON.stringify(a.shared.toasts));
    assert.equal(store.rows.size, 0);
  }
});

test('点「完成」时这条在手机里、内存里都没有了：不说存好了，不写收尾，不登记', async () => {
  const store = memoryDb();
  const app = await page({store});
  await tap(app);
  await app.pass(70000);
  await stop(app);
  const id = app.run('choice.id');
  store.rows.clear(); // 别处把这一条整条删了
  app.run("chooseKind('diary')");
  act(app, 'kind-done');
  await app.settle();
  await app.run('flushOutbox()');
  assert.ok(app.shared.toasts.some(text => /没存上/.test(text) && /找不到/.test(text)), JSON.stringify(app.shared.toasts));
  assert.equal(app.shared.toasts.some(text => /存好了/.test(text)), false);
  assert.deepEqual([app.created().length, segPuts(app).length, finishes(app, id)], [0, 0, 0]);
  assert.equal(store.rows.size, 0, '没写收尾标记');
});

test('中央键不接管原生，网页拒绝滑动和连点，短录音也先确认丢弃', async () => {
  const app = await page();
  app.run(`window.HaoduoyuApp = { version: '5.3.3', nativeLecture:true };
    toggleNavRecording(); openSheet();`);
  await app.settle();
  assert.equal(app.shared.mics, 0);
  app.run(`window.HaoduoyuApp.nativeLecture = false;
    const navTarget = {classList:{contains:()=>false},dataset:{rlAction:'nav-record'},closest:s => ['.nav-record','[data-rl-action]'].includes(s) ? navTarget : null};
    const gesture = (type,x) => {
      const ev = Object.assign(new Event(type,{cancelable:true}), {detail:1,pointerId:1,isPrimary:true,clientX:x,clientY:1});
      Object.defineProperty(ev,'target',{value:navTarget}); document.dispatchEvent(ev);
    };

    gesture('pointerdown',20); gesture('pointermove',36); gesture('pointerup',20); gesture('click',20);`);
  assert.equal(app.shared.mics, 0);
  app.run(`gesture('pointerdown',20); gesture('pointerup',20); gesture('click',20); gesture('click',20);`);
  await app.settle();
  assert.equal(app.shared.mics, 1);
  assert.match(app.run('rec.captionStatus'), /实时字幕不可用/);
  await app.run('window.confirm = () => false; discardRecording()');
  assert.equal(app.shared.recorder.state, 'recording');
});

test('字幕只用本机现有模型和克隆音轨，暂停和识别失败不影响原声', async () => {
  const app = await page();
  app.run(`const mic = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = await mic();
      stream.one.clone = () => ({stop(){ this.ended = true; }});
      return stream;
    };
    window.SpeechRecognition = class {
      static async available(options) { return options.processLocally ? 'available' : 'unavailable'; }
      set processLocally(value) { this.local = value; }
      start(track) { if (this.local) shared.speech = this; this.track = track; }
      abort() { this.onend(); }
    };`);
  await tap(app);
  await app.pass(2000);
  const first = app.shared.speech;
  first.onresult({results:[[{transcript:'示例文字'}]]});
  assert.equal(app.run('rec.captionText'), '示例文字');
  await app.run('togglePause()');
  assert.ok(first.track.ended);
  assert.equal(app.shared.recorder.state, 'paused');
  await app.run('togglePause()');
  await app.settle();
  assert.notEqual(app.shared.speech, first);
  app.shared.speech.onerror();
  assert.equal(app.shared.mics, 1);
  assert.equal(app.shared.recorder.stream.one.readyState, 'live');
  assert.equal(app.shared.recorder.state, 'recording');
  assert.match(app.run('rec.captionStatus'), /正在恢复/);
  assert.equal(app.shared.puts.length, 0);
});

test('切段后改名立刻停止，十秒快照不能截掉尾声或回滚待归类',async()=>{
  const app=await page();
  await tap(app);
  await app.pass(10*MIN+12500);
  const tail=kept(app).find(row=>row.seq===2);
  assert.ok(tail?.blob);
  app.shared.recorder.give('最后一句');
  await app.run("window.prompt=()=> '新标题'; Promise.all([nameTake(),stopRecording()])");
  await app.settle();
  await app.run("parkChoice(choice)");
  const parts=kept(app).sort((a,b)=>a.seq-b.seq);
  assert.equal(parts.length,2);
  assert.equal(parts[1].id,tail.id);
  assert.ok(parts[1].blob.size>tail.blob.size);
  assert.match(await parts[1].blob.text(),/最后一句。$/);
  assert.ok(parts.every(row=>row.title==='新标题'&&row.pick==='hold'));
  await app.run("renameParts({seq:2,id:'"+tail.recordingId+"',owner:voiceOwner(),title:'过时的标题',unsaved:new Map()})");
  assert.ok(kept(app).every(row=>row.title==='新标题'&&row.pick==='hold'));
  assert.equal(app.shared.puts.length,0);
});

test('字幕无回调、空串或重复同句不能续命，静音不重连，手动重试保留旧字和原声',async()=>{
  const app=await page();
  app.run(`const realMic=navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia=async()=>{const s=await realMic();s.one.clone=()=>({stop(){}});return s;};
    shared.speeches=[];
    window.SpeechRecognition=class{
      static async available(){return 'available'} set processLocally(v){}
      start(){shared.speeches.push(this)} abort(){this.onend()}
    };`);
  await tap(app);
  app.run('shared.voiced=0;rec.watch.voicedMs=()=>shared.voiced');
  const say=text=>app.shared.speeches.at(-1).onresult({results:[[{transcript:text}]]});
  say('保留这句话');
  await app.pass(24000);
  assert.equal(app.shared.speeches.length,1,'静音不消耗重试次数');
  for(let i=0;i<4;i++){
    app.shared.voiced+=3000;
    if(i!==1){say('');say('保留这句话');}
    await app.pass(12000);
    if(i<3)await app.pass((i+1)*1000);
  }
  assert.equal(app.shared.speeches.length,4,'一次初始识别和三次恢复');
  assert.equal(app.run('rec.captionDown'),true);
  assert.equal(app.run('rec.captionText'),'保留这句话');
  await app.pass(16000);
  assert.equal(app.shared.speeches.length,4);
  app.run('retryCaptions()');await app.settle();say('又有声音');
  assert.equal(app.run('rec.captionText'),'保留这句话又有声音');
  assert.equal(app.shared.recorder.state,'recording');
  assert.equal(app.shared.mics,1);
  assert.ok(kept(app)[0].blob.size>0);
});

async function seededOld(pick='ask') {
  const store=memoryDb(), app=await reopen(store), owner=app.run('voiceOwner()');
  for(const seq of [1,2]) store.legacyRows.set('old:'+seq,{id:'old:'+seq,recordingId:'old',owner,seq,mode:'pick',
    localOnly:true,pick,level:.2,startMs:(seq-1)*500,durationMs:500,blob:new Blob(['分段'+seq])});
  store.legacyRows.set('old:finish',{id:'old:finish',recordingId:'old',owner,finish:true,localOnly:false});
  return {store,app,owner};
}
test('211 找回时满盘，保持锁且不承诺成功，腾空间后能守住旧段，改类别写失败也不提交',async()=>{
  const {store,app,owner}=await seededOld();
  const original=[...store.legacyRows.values()];
  store.full=true;
  await app.run('flushOutbox()');
  assert.deepEqual([...store.legacyRows.values()],original);
  assert.equal(app.run('mustStay()'),true);
  assert.ok(app.shared.toasts.some(message=>message.includes('尚未安全隔离')));
  assert.equal((await store.locks.query()).held.length,1);
  assert.equal((await app.run('localCards()'))[0].pendingKind,undefined);
  const peer=await reopen(store);
  await peer.run('flushOutbox()');
  assert.equal(peer.created().length,0);
  store.full=false;
  await app.run('flushOutbox()');
  assert.equal(app.run('mustStay()'),false);
  const marker=store.legacyRows.get('old:finish');
  assert.equal(marker.owner,undefined);
  assert.equal(marker.guard212.owner,owner);
  assert.equal(marker.guard212.stage,'hold');
  assert.deepEqual([...store.legacyRows.values()].slice(0,2),original.slice(0,2));
  store.full=true;
  await peer.run("classifyPending('old','long')");
  assert.equal(store.legacyRows.get('old:finish').guard212.stage,'hold');
  assert.ok(peer.shared.toasts.some(message=>message.includes('没存上')));
  assert.equal(peer.created().length,0);
  store.full=false;
  await Promise.all([peer.run("classifyPending('old','long')"),app.run("classifyPending('old','diary')")]);
  await Promise.all([peer.run('flushOutbox()'),app.run('flushOutbox()')]);
  assert.equal(app.created().length+peer.created().length,1);
  assert.deepEqual([...app.shared.puts,...peer.shared.puts].map(row=>row.bytes),['分段1','分段2']);
  assert.equal(finishes(app,'old')+finishes(peer,'old'),1);
  assert.equal(store.legacyRows.size,0);
  assert.equal(store.rows.size,0);
});
test('211 多段找回后跨页、超时和重启均留待归类，缺尾段时阻止归类并保留原件',async()=>{
  const {store,app}=await seededOld('rec');
  await app.run('flushOutbox()');
  assert.equal(app.run('choice?.id'),'old');
  await app.run('parkChoice(choice)');
  await app.pass(180000,false);
  const next=await reopen(store);
  await next.run('flushOutbox()');
  assert.equal((await next.run('localCards()'))[0].pendingKind,true);
  assert.equal(app.created().length+next.created().length,0);
  store.legacyRows.delete('old:2');
  await next.run("classifyPending('old','diary');");
  await next.run('flushOutbox()');
  assert.equal(next.created().length,0);
  assert.equal(store.legacyRows.get('old:finish').guard212.stage,'incomplete');
  assert.equal(await store.legacyRows.get('old:1').blob.text(),'分段1');
  assert.equal(store.rows.size,0);
});

test('已选旧长录音第一段上传后中断，重启只补尾段，旧页始终无法接管',async()=>{
  const {store,app}=await seededOld('hold');
  await app.run('flushOutbox()');
  await app.run("classifyPending('old','long')");
  app.shared.put=async url=>{
    if(url.endsWith('/2')) throw new TypeError('offline');
    return Response.json({data:{status:'done'}});
  };
  await app.run('flushOutbox()');
  assert.equal(app.created().length,1);
  assert.equal(finishes(app,'old'),0);
  assert.equal(store.legacyRows.has('old:1'),false);
  assert.equal(await store.legacyRows.get('old:2').blob.text(),'分段2');
  assert.equal(store.legacyRows.get('old:finish').owner,undefined);
  const again=await reopen(store);
  await again.run("flushOutbox('old')");
  assert.equal(again.created().length,0);
  assert.deepEqual(again.shared.puts.map(row=>row.bytes),['分段2']);
  assert.equal(finishes(again,'old'),1);
  assert.equal(store.legacyRows.size,0);
});

test('完整保护写入失败时只替换收尾行的最小标记，强关丢锁重开后旧版仍无法核对归属',async()=>{
  const {store,app,owner}=await seededOld();
  store.failGuard=true;
  await app.run('flushOutbox()');
  assert.equal((await store.locks.query()).held.length,0);
  const minimal=store.legacyRows.get('old:finish');
  assert.equal(minimal.owner,'!'+owner);
  assert.equal(minimal.guard212,undefined);
  assert.ok(app.shared.toasts.some(msg=>msg.includes('未能保存归类状态')));
  assert.equal(app.run('mustStay()'),false);
  assert.equal((await app.run('localCards()'))[0].pendingKind,undefined);
  const reopened=await reopen(store);
  store.failGuard=false;
  await reopened.run('flushOutbox()');
  assert.equal(store.legacyRows.get('old:finish').guard212.stage,'hold');
  assert.equal((await reopened.run('localCards()'))[0].pendingKind,true);
  assert.equal(app.created().length+reopened.created().length,0);
});

test('长录音后台转写可以先离开，只有文字稿时打开即看原文',async()=>{
  const app=await page();
  assert.match(app.run("tabsHtml({mode:'long',status:'transcribing'})"),/后台正在转文字/);
  app.run("paintPane=()=>{};ui.tab='ai';displayDetail({id:'new',mode:'long',transcript:'[00:01] 上课了。',status:'done'})");
  assert.equal(app.run("ui.tab"),'text');
});
