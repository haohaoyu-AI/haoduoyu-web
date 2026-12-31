import test from 'node:test';
import assert from 'node:assert/strict';
import {state} from '../web/core/state.mjs';
import {localCopies} from '../web/core/local-first.mjs';
import {metaOf, onMetaChange, readMeta, readMonthScores, saveScore, saveTitle, titleProblem, watchShown, knownScore, knownTitle, knownTitles,
  retryWaiting, waiting, readScoreTable} from '../web/diary-meta.mjs';

// 2026-12-16：打分和小标题从碎碎念今日页挪到日记页，还是同一张表、同一个接口。
// #391 的保护跟着搬过来：点哪天存哪天、按这天的版本存、一次只发一个、换了日子照样存完、没存上的再点一次用同一个保存编号重存。
// 网络是假的（换掉 fetch），请求可以挂着晚点回来。

const toasts = [];
globalThis.document ??= {
  querySelector: () => ({children: [], append: node => toasts.push(node.textContent), firstElementChild: null}),
  createElement: () => ({setAttribute() {}, remove() {}}),
};

function fakeSite(start = {}) {
  const scores = new Map(Object.entries(start)), titles = new Map(), calls = [], held = new Map(), fail = new Map();
  const hold = key => { let release; held.set(key, new Promise(go => { release = go; })); return () => release(); };
  globalThis.fetch = async (url, options = {}) => {
    const path = decodeURIComponent(String(url)).replace('/api/v1', ''), method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null, key = method + ' ' + path;
    calls.push({method, path, body});
    const gate = held.get(key);
    const snapshot = path.startsWith('/daily-scores?date=') ? {...scores.get(path.split('=')[1]) || {score:null, version:0}} : null;
    if (gate) { held.delete(key); await gate; }
    if (fail.has(key)) {
      const status = fail.get(key);
      fail.delete(key);
      if (!status) throw new TypeError('Failed to fetch'); // 断网
      return Response.json({error:{code:'X', message:'暂时不行'}}, {status});
    }
    const ok = data => Response.json({data});
    if (path === '/daily-scores?all=1') return ok({items:[...scores].map(([date,row])=>({date,...row}))});
    if (path.startsWith('/daily-scores?month=')) {
      const month = path.split('=')[1];
      return ok({month, items:[...scores].filter(([date]) => date.startsWith(month)).map(([date, row]) => ({date, ...row}))});
    }
    if (snapshot) return ok({date:path.split('=')[1], ...snapshot, can_edit:true});
    if (path.startsWith('/daily-scores/')) {
      const date = path.slice(14), row = scores.get(date) || {score:null, version:0};
      if (row.version !== body.version) return Response.json({error:{code:'VERSION_CONFLICT', message:'别处改过'}}, {status:409});
      const saved = {score:body.score, version:row.version + 1};
      scores.set(date, saved);
      return ok({date, ...saved, can_edit:true});
    }
    if (path.startsWith('/diary-titles/')) {
      const date = path.slice(14), row = titles.get(date) || {title:'', version:0};
      if (method === 'GET') return ok({date, ...row});
      if (row.version !== body.version) return Response.json({error:{code:'VERSION_CONFLICT', message:'别处改过'}}, {status:409});
      const saved = {title:body.title, version:row.version + 1};
      titles.set(date, saved);
      return ok({date, ...saved});
    }
    return Response.json({error:{code:'NOT_FOUND', message:'没有'}}, {status:404});
  };
  return {scores, titles, calls, hold, fail, puts: () => calls.filter(call => call.method === 'PUT')};
}
let n = 0;
// 每个测试换一个身份，各自从零开始。
const fresh = () => { state.me = {id:'owner-' + (++n), csrfToken:'t'}; };
const settle = () => new Promise(resolve => setImmediate(resolve));
const until = async check => { for (let i = 0; i < 200 && !check(); i++) await settle(); assert.ok(check()); };

test('点了马上显示；存的途中换了日子照样按那天的版本存完', async () => {
  fresh();
  const site = fakeSite({'2026-01-10': {score:4, version:3}});
  await readMeta('2026-01-10');
  assert.equal(metaOf('2026-01-10').score, 4);
  let shown = ['2026-01-10'];
  watchShown(() => shown);
  const release = site.hold('PUT /daily-scores/2026-01-10');
  const job = saveScore('2026-01-10', 8);
  assert.equal(metaOf('2026-01-10').score, 8, '没存好也先显示刚点的分');
  shown = ['2026-01-11'];
  await readMeta('2026-01-11');
  release();
  await job;
  assert.deepEqual(site.puts().map(call => [call.path, call.body.score, call.body.version]), [['/daily-scores/2026-01-10', 8, 3]]);
  assert.equal(site.scores.get('2026-01-10').score, 8);
  assert.equal(metaOf('2026-01-11').score, null, '另一天不受影响');
  assert.equal(metaOf('2026-01-10').saving, false);
});

test('连点几个分：一次只发一个，后点的排在后面，中间那个不发', async () => {
  fresh();
  const site = fakeSite({'2026-02-01': {score:5, version:1}});
  await readMeta('2026-02-01');
  const release = site.hold('PUT /daily-scores/2026-02-01');
  saveScore('2026-02-01', 6);
  await settle(); await settle();
  saveScore('2026-02-01', 7);
  const last = saveScore('2026-02-01', 9);
  await settle();
  assert.equal(site.puts().length, 1, '第一个还没回来，后面的不发');
  release();
  await last;
  assert.deepEqual(site.puts().map(call => [call.body.score, call.body.version]), [[6,1],[9,2]]);
  assert.equal(metaOf('2026-02-01').score, 9);
  assert.equal(saveScore('2026-02-01', 9), undefined, '同一个分已经存好就不再发');
});

test('早发出、晚回来的读取不把刚存好的分退回去', async () => {
  fresh();
  const site = fakeSite({'2026-03-01': {score:3, version:1}});
  await readMeta('2026-03-01');
  const release = site.hold('GET /daily-scores?date=2026-03-01');
  const reading = readMeta('2026-03-01');
  await settle();
  await saveScore('2026-03-01', 10);
  release();
  await reading;
  assert.equal(metaOf('2026-03-01').score, 10);
});

test('别处改过（409）：丢掉这一笔，显示网站上最新的，说一句另一台设备刚改过；再点就按新版本存', async () => {
  fresh();
  const site = fakeSite({'2026-04-01': {score:2, version:1}});
  await readMeta('2026-04-01');
  watchShown(() => ['2026-04-01']);
  site.scores.set('2026-04-01', {score:6, version:2});
  await saveScore('2026-04-01', 8);
  const meta = metaOf('2026-04-01');
  assert.equal(meta.score, 6, '显示网站上最新的');
  assert.equal(meta.scoreStatus, '另一台设备刚改过，已显示最新');
  assert.equal(site.scores.get('2026-04-01').score, 6, '另一台的没被盖掉');
  await saveScore('2026-04-01', 8);
  assert.equal(site.puts()[1].body.version, 2, '再点一次按新读到的版本存');
  assert.equal(site.scores.get('2026-04-01').score, 8);
  assert.equal(metaOf('2026-04-01').scoreStatus, '');
});

test('两台设备同时改：手机连点 5、8，电脑先存了 9，排着的 8 不能拿新版本把 9 盖掉', async () => {
  fresh();
  const site = fakeSite({'2026-04-02': {score:3, version:1}});
  await readMeta('2026-04-02');
  watchShown(() => ['2026-04-02']);
  const release = site.hold('PUT /daily-scores/2026-04-02');
  saveScore('2026-04-02', 5);
  await settle(); await settle();
  const last = saveScore('2026-04-02', 8);
  site.scores.set('2026-04-02', {score:9, version:2}); // 电脑先存好
  release();
  await last;
  assert.equal(site.puts().length, 1, '冲突以后排着的 8 丢掉，不再发');
  assert.equal(site.scores.get('2026-04-02').score, 9);
  assert.equal(metaOf('2026-04-02').score, 9);
  assert.equal(metaOf('2026-04-02').scoreStatus, '另一台设备刚改过，已显示最新');
});

test('点下去之后后台读到了别处的新版本：这一笔仍按点的时候看到的版本存，冲突就显示最新', async () => {
  fresh();
  const site = fakeSite({'2026-04-03': {score:3, version:1}, '2026-04-04': {score:1, version:1}});
  await readMeta('2026-04-03');
  await readMeta('2026-04-04');
  watchShown(() => ['2026-04-03']);
  const release = site.hold('PUT /daily-scores/2026-04-04');
  saveScore('2026-04-04', 2); // 前面排着别的日子
  const job = saveScore('2026-04-03', 7);
  site.scores.set('2026-04-03', {score:4, version:2});
  await readMeta('2026-04-03'); // 后台刷新读到了 4
  release();
  await job;
  assert.equal(site.scores.get('2026-04-03').score, 4, '没有拿后读到的版本盖掉');
  assert.equal(metaOf('2026-04-03').score, 4);
});

test('断网没存上：显示已存好的分、标「待存」；连上网自动用同一个保存编号再存', async () => {
  fresh();
  const site = fakeSite({'2026-05-03': {score:4, version:2}});
  await readMeta('2026-05-03');
  watchShown(() => ['2026-05-03']);
  site.fail.set('PUT /daily-scores/2026-05-03', 0);
  await saveScore('2026-05-03', 9);
  const meta = metaOf('2026-05-03');
  assert.equal(meta.score, 4, '列表和这天都只显示已经存好的');
  assert.equal(meta.waitScore, 9);
  assert.equal(knownScore('2026-05-03'), 4);
  assert.ok(waiting('2026-05-03'));
  assert.match(meta.scoreStatus, /连上网会自动再存/);
  const first = site.puts()[0].body;
  retryWaiting();
  await until(() => site.scores.get('2026-05-03').score === 9);
  assert.equal(site.puts()[1].body.save_id, first.save_id);
  assert.equal(site.puts()[1].body.version, 2);
  assert.equal(metaOf('2026-05-03').waitScore, null);
  assert.ok(!waiting('2026-05-03'));
});

test('离开那天以后才没存上：弹提示说是哪天；没读过的日子先读再存', async () => {
  fresh();
  const site = fakeSite({'2026-05-02': {score:4, version:5}});
  watchShown(() => ['2026-05-09']);
  site.fail.set('PUT /daily-scores/2026-05-02', 503);
  toasts.length = 0;
  await saveScore('2026-05-02', 7);
  assert.equal(site.calls[0].method, 'GET', '版本不知道就先读一次，不拿 0 去碰');
  assert.equal(site.puts()[0].body.version, 5);
  await until(() => toasts.some(text => /05-02 的打分没存上/.test(text)));
  assert.equal(metaOf('2026-05-02').score, 4, '显示已存好的');
  assert.equal(metaOf('2026-05-02').waitScore, 7, '没存上的分记着，标「待存」');
});

test('小标题：从没起过的不算有，起过又清空的记成清空，搜索拿得到网站上的小标题', async () => {
  fresh();
  const site = fakeSite();
  await readMeta('2026-06-10');
  assert.equal(knownTitle('2026-06-10'), undefined, '从没起过：用归档篇名');
  assert.equal(metaOf('2026-06-10').title, undefined);
  await saveTitle('2026-06-10', '看海');
  assert.equal(knownTitle('2026-06-10'), '看海');
  assert.deepEqual(knownTitles().map(row => [row.date, row.title]), [['2026-06-10','看海']]);
  await saveTitle('2026-06-10', '');
  assert.equal(site.titles.get('2026-06-10').version, 2);
  assert.equal(knownTitle('2026-06-10'), '', '清空了就是空，不再冒出归档篇名');
  assert.equal(metaOf('2026-06-10').title, '');
  assert.deepEqual(knownTitles(), []);
});

test('小标题：按版本存、一次一个；不合规的先说清楚；读到的月分数盖住归档里的旧值', async () => {
  fresh();
  const site = fakeSite({'2026-06-03': {score:9, version:1}});
  await readMeta('2026-06-03');
  assert.equal(metaOf('2026-06-03').canTitle, true);
  await saveTitle('2026-06-03', '  海边  ');
  assert.equal(site.titles.get('2026-06-03').title, '海边');
  assert.equal(metaOf('2026-06-03').title, '海边');
  assert.equal(saveTitle('2026-06-03', '海边'), undefined);
  assert.match(titleProblem('a/b'), /不能有/);
  assert.match(titleProblem('字'.repeat(41)), /40/);
  assert.equal(titleProblem('好天气'), '');
  const changes = [];
  const stop = onMetaChange(date => changes.push(date));
  await readMonthScores('2026-06', '2026-12-16');
  stop();
  assert.equal(knownScore('2026-06-03'), 9);
  assert.ok(changes.includes('2026-06'));
  const asked = site.calls.length;
  await readMonthScores('2026-06', '2026-12-16');
  assert.equal(site.calls.length, asked, '旧月份一天内不重读');
});

test('别人（不能改的）读小标题被拒：不能改，也不弹登录', async () => {
  fresh();
  const site = fakeSite();
  const before = globalThis.fetch;
  globalThis.fetch = async (url, options) => String(url).includes('/diary-titles/') ?
    Response.json({error:{code:'UNAUTHORIZED', message:'请先登录'}}, {status:401}) : before(url, options);
  await readMeta('2026-07-01');
  assert.equal(metaOf('2026-07-01').canTitle, false);
  assert.equal(saveTitle('2026-07-01', '试试'), undefined);
  assert.equal(site.puts().length, 0);
});

test('列表换月份：今天那一行一分钟内读过就不再问，强制刷新照样问', async () => {
  fresh();
  const site = fakeSite({'2026-02-01': {score:6, version:1}});
  const gets = () => site.calls.filter(call => call.method === 'GET' && call.path.includes('2026-02-01')).length;
  await readMeta('2026-02-01', undefined, {within:60000});
  assert.equal(gets(), 2);
  await readMeta('2026-02-01', undefined, {within:60000});
  assert.equal(gets(), 2);
  await readMeta('2026-02-01');
  assert.equal(gets(), 4);
  assert.equal(metaOf('2026-02-01').score, 6);
});

// 2026-12-17 复核 #406。
test('第一笔断网、排着的第二笔：仍按点的时候看到的版本存，不拿后台读到的新版本把另一台的分盖掉', async () => {
  fresh();
  const site = fakeSite({'2026-08-01': {score:3, version:1}});
  await readMeta('2026-08-01');
  watchShown(() => ['2026-08-01']);
  const release = site.hold('PUT /daily-scores/2026-08-01');
  site.fail.set('PUT /daily-scores/2026-08-01', 0);
  saveScore('2026-08-01', 5);
  await settle(); await settle();
  const last = saveScore('2026-08-01', 8);
  site.scores.set('2026-08-01', {score:9, version:2}); // 电脑先存好
  await readMeta('2026-08-01'); // 手机后台读到第 2 版
  release();
  await last;
  assert.deepEqual(site.puts().map(call => [call.body.score, call.body.version]), [[5,1],[8,1]], '8 分仍按点的时候的第 1 版发');
  assert.equal(site.scores.get('2026-08-01').score, 9, '另一台的 9 分没被盖掉');
  assert.equal(metaOf('2026-08-01').scoreStatus, '另一台设备刚改过，已显示最新');
});

test('上一笔明确存好了，排着的下一笔才接着用它回执里的版本（标题也一样）', async () => {
  fresh();
  const site = fakeSite();
  await readMeta('2026-08-02');
  const release = site.hold('PUT /diary-titles/2026-08-02');
  saveTitle('2026-08-02', '早上');
  await settle(); await settle();
  const last = saveTitle('2026-08-02', '晚上');
  release();
  await last;
  assert.deepEqual(site.puts().map(call => [call.body.title, call.body.version]), [['早上',0],['晚上',1]]);
  assert.equal(site.titles.get('2026-08-02').title, '晚上');
});

test('连网补存还没回来：手机里的「待存」照样留着，再触发一次也不重复发；存好才清掉', async () => {
  fresh();
  const site = fakeSite({'2026-08-03': {score:2, version:1}});
  await readMeta('2026-08-03');
  watchShown(() => ['2026-08-03']);
  site.fail.set('PUT /daily-scores/2026-08-03', 0);
  await saveScore('2026-08-03', 8);
  const kept = async () => (await localCopies.get('diary/meta'))?.waits || [];
  assert.equal((await kept()).length, 1, '断网没存上：记在手机里');
  const release = site.hold('PUT /daily-scores/2026-08-03');
  retryWaiting();
  await settle(); await settle();
  retryWaiting();
  await readMeta('2026-08-04'); // 别的日子读一次，会重写手机里那份
  assert.equal((await kept()).length, 1, '补存还在路上：待存还留着');
  assert.equal(metaOf('2026-08-03').waitScore, 8, '还标着「待存」');
  release();
  await until(() => site.scores.get('2026-08-03').score === 8);
  await until(() => metaOf('2026-08-03').waitScore === null);
  await readMeta('2026-08-04');
  assert.equal((await kept()).length, 0, '存好了才清掉');
  assert.equal(site.puts().length, 2, '断网那次加补存一次，没有重复发');
});

test('画面刷新出错也不挡住后面的保存', async () => {
  fresh();
  const site = fakeSite({'2026-08-05': {score:2, version:1}});
  await readMeta('2026-08-05');
  const stop = onMetaChange(() => { throw new Error('画面出错'); });
  await saveScore('2026-08-05', 7);
  await saveTitle('2026-08-05', '今晚');
  await saveScore('2026-08-05', 9);
  stop();
  assert.deepEqual(site.puts().map(call => call.body.score ?? call.body.title), [7, '今晚', 9]);
  assert.equal(site.scores.get('2026-08-05').score, 9);
});

test('关页、目录 404、主人暂时无法核实和撤销后，只有原主人能恢复待存分数、标题与草稿', async () => {
  const {runtime} = await import('../web/core/state.mjs');
  const {restoreMeta} = await import('../web/diary-meta.mjs');
  const {forgetBook,checkBook} = await import('../web/diary-book.mjs');
  const {diaryDraftOwner,diaryDraft} = await import('../web/diary-drafts.mjs');
  const date='2026-08-06', site=fakeSite(), scope='a'.repeat(64), pending='diary-pending/'+scope;
  function enter(id,enabled) {
    runtime.sessionEpoch++;
    state.me = id ? {id:'public-business',login:true,publicBusiness:true,recordingScope:id} : null;
    state.diaryPage = enabled;
  }
  enter(scope,true);
  await restoreMeta();
  const draft=diaryDraft(diaryDraftOwner(state.me),date);
  draft.write({id:'synthetic',version:0,value:'draft'});
  await readMeta(date);
  site.fail.set('PUT /daily-scores/'+date,503);
  site.fail.set('PUT /diary-titles/'+date,403);
  await saveScore(date,7);
  await saveTitle(date,'pending');
  const first=site.puts().map(r=>r.body.save_id);
  await assert.rejects(checkBook({force:true}),e=>e.status===404);
  await forgetBook();
  assert.equal((await localCopies.get(pending)).length,1);
  enter(null,false);
  retryWaiting();
  assert.equal(metaOf(date).waitTitle,null);
  enter('b'.repeat(64),true);
  await restoreMeta();
  retryWaiting();
  assert.equal(metaOf(date).waitScore,null);
  assert.equal(diaryDraft(diaryDraftOwner(state.me),date).load(),undefined);
  enter(scope,false);
  await restoreMeta();
  retryWaiting();
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(site.puts().length,2);
  assert.equal((await localCopies.get(pending)).length,1);
  enter(scope,true);
  await restoreMeta();
  assert.equal(metaOf(date).waitTitle,'pending');
  assert.equal(metaOf(date).waitScore,7);
  assert.equal(diaryDraft(diaryDraftOwner(state.me),date).load().value,'draft');
  retryWaiting();
  await until(()=>!waiting(date));
  assert.deepEqual(site.puts().slice(2).map(r=>r.body.save_id),first);
  assert.equal((await localCopies.get(pending)).length,0);
  enter(null,false);
});

test('日历与统计共用已读分数，总表旧版本不覆盖新分数。失败只读缓存，不按月重试',async()=>{
  fresh();
  const date='2025-01-31', signal=new AbortController().signal;
  const site=fakeSite({[date]:{score:8,version:5}});
  await readMeta(date,signal);
  site.scores.set(date,{score:3,version:4});
  site.scores.set('2025-02-01',{score:7,version:1});
  const items=[{date,score:8},{date:'2025-02-01',score:7}];
  assert.deepEqual(await readScoreTable(signal),{items,partial:false});
  assert.equal(knownScore('2025-02-01'),7);
  site.fail.set('GET /daily-scores?all=1',503);
  assert.deepEqual(await readScoreTable(signal),{items,partial:true});
  assert.equal(site.calls.filter(c=>c.path.includes('?month=')).length,0);
  assert.equal(site.puts().length,0);
});

test('统计迟到的回执在关闭页面或切换用户后丢弃',async()=>{
  for (const change of ['abort','account']) {
    fresh();
    const date='2025-01-31', controller=new AbortController();
    const site=fakeSite({[date]:{score:7,version:1}});
    const release=site.hold('GET /daily-scores?all=1');
    const load=readScoreTable(controller.signal);
    await until(()=>site.calls.length);
    if (change==='abort') controller.abort();
    else fresh();
    release();
    assert.equal(await load,undefined);
    assert.equal(knownScore(date),undefined);
  }
});
