// 2026-12-16 点一下就录、录完再选：碎碎念页右下「录音」点一下马上开麦，不先选种类；
// 录着的原声每 10 秒存进手机、每 10 分钟切一段，网站这时什么都不知道；点「结束」后问一次种类，
// 不选的 15 秒后按默认交（10 分钟以内一段的进今天碎碎念，其余进当天日记）；被划掉、没电的，重开后还在。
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
const kept = app => [...app.rows.values()].filter(row => !row.finish);
const registered = app => app.created().map(one => plain(one.body));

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
  assert.equal(app.run('choice.mode'), 'diary', '超过 10 分钟默认日记');
  assert.equal(app.run('choice.eligible'), false, '随手记那格灰掉');
  assert.ok(kept(app).length === 3 && kept(app).every(row => row.pick === 'ask'), '每段 10 分钟，三段都在手机里等选');
  assert.deepEqual([app.created().length, app.shared.puts.length], [0, 0], '没选之前不交');
  app.run(`chooseKind('note')`);
  assert.equal(app.run('choice.mode'), 'diary', '灰掉的随手记点了不算');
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

test('不选也行：15 秒后自己按默认交——10 分钟以内一段的进今天碎碎念（带直接进的标记、不收尾），超过的进当天日记', async () => {
  const note = await page();
  await tap(note);
  await note.pass(70000);
  await stop(note);
  assert.equal(note.run('choice.mode'), 'note');
  await note.pass(15000, false);
  assert.equal(note.run('choice'), null, '15 秒自己收起');
  await note.run('flushOutbox()');
  const [noteBody] = registered(note);
  assert.equal(noteBody.mode, 'note');
  assert.equal(segPuts(note).length, 1);
  assert.equal(segPuts(note)[0].direct, '1', '转写正常的直接进碎碎念');
  assert.equal(finishes(note, noteBody.id), 0, '随手记不收尾');
  assert.equal(note.rows.size, 0);

  const diary = await page();
  await tap(diary);
  await diary.pass(11 * MIN);
  await stop(diary);
  assert.equal(diary.run('choice.mode'), 'diary');
  await diary.pass(15000, false);
  await diary.run('flushOutbox()');
  const [diaryBody] = registered(diary);
  assert.equal(diaryBody.mode, 'diary');
  assert.equal(segPuts(diary).length, 2);
  assert.ok(segPuts(diary).every(one => one.direct === undefined));
  assert.equal(finishes(diary, diaryBody.id), 1);
  assert.equal(diary.rows.size, 0);
});

test('录到一半 App 被划掉、手机没电：重开后这条还在，问一次种类，还是不选就按默认交', async () => {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(70000);
  const id = first.run('rec.id');
  // 不点结束，这一页就没了。
  const again = await page({store});
  again.run('paintChoice = () => {}; document.body = {}');
  await again.run('flushOutbox()');
  assert.equal(again.run('choice?.id'), id, '重开后问一次');
  assert.equal(again.run('choice.recovered'), true);
  assert.ok(again.run('choice.durationMs') >= 60000, '说过的都还在');
  assert.equal(again.run('choice.mode'), 'note');
  assert.deepEqual([again.created().length, segPuts(again).length], [0, 0], '问着的时候不交');
  await again.pass(15000, false);
  await again.run('flushOutbox()');
  assert.deepEqual(registered(again).map(body => [body.id, body.mode]), [[id, 'note']]);
  assert.equal(segPuts(again).length, 1);
  assert.equal(store.rows.size, 0);

  // 点了结束、面板开着时被划掉：问过了，下次打开直接按默认交，不再问、不一直挂着。
  const asked = memoryDb();
  const before = await page({store: asked});
  await tap(before);
  await before.pass(11 * MIN);
  await stop(before);
  const askedId = before.run('choice.id');
  const later = await page({store: asked});
  later.run('paintChoice = () => {}; document.body = {}');
  await later.run('flushOutbox()');
  assert.equal(later.run('choice'), null, '不再问');
  assert.deepEqual(registered(later).map(body => [body.id, body.mode]), [[askedId, 'diary']]);
  assert.equal(segPuts(later).length, 2);
  assert.equal(finishes(later, askedId), 1);
  assert.equal(asked.rows.size, 0);
  assert.ok(later.shared.toasts.includes('录音存好了，稍后整理进当天的日记。'));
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
  assert.equal((await card()).status_label, '录好了，还没选种类');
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

test('退回旧版又升回来：旧页面把还没选的当成网站没收，升回来后照样按默认交上去', async () => {
  const store = memoryDb();
  const first = await page({store});
  await tap(first);
  await first.pass(11 * MIN);
  await stop(first);
  const id = first.run('choice.id');
  // 旧版（129）不认识 pick：拿 mode 'pick' 去登记，网站不收，记下 refused。
  for (const row of store.rows.values()) if (!row.finish) row.refused = {code: 'VALIDATION_ERROR', message: '录音模式无效', at: 1};
  const back = await page({store});
  back.run('paintChoice = () => {}; document.body = {}');
  await back.run('flushOutbox()');
  assert.deepEqual(registered(back).map(body => [body.id, body.mode]), [[id, 'diary']]);
  assert.equal(segPuts(back).length, 2);
  assert.equal(finishes(back, id), 1);
  assert.equal(store.rows.size, 0);
});
