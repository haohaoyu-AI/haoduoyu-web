import test from 'node:test';
import assert from 'node:assert/strict';
import {state} from '../web/core/state.mjs';
import {metaOf, onMetaChange, readMeta, readMonthScores, saveScore, saveTitle, titleProblem, watchShown, knownScore} from '../web/diary-meta.mjs';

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
    if (fail.has(key)) { const status = fail.get(key); fail.delete(key); return Response.json({error:{code:'X', message:'暂时不行'}}, {status}); }
    const ok = data => Response.json({data});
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

test('别处改过（409）：拿新版本、提示再点一次；再点同一个分用同一个保存编号重存', async () => {
  fresh();
  const site = fakeSite({'2026-04-01': {score:2, version:1}});
  await readMeta('2026-04-01');
  watchShown(() => ['2026-04-01']);
  site.scores.set('2026-04-01', {score:6, version:2});
  await saveScore('2026-04-01', 8);
  const meta = metaOf('2026-04-01');
  assert.equal(meta.score, 8, '分还留着');
  assert.match(meta.scoreStatus, /别处改过这天的分.*再点一次/);
  const first = site.puts()[0].body.save_id;
  await saveScore('2026-04-01', 8);
  const again = site.puts()[1].body;
  assert.equal(again.save_id, first);
  assert.equal(again.version, 2, '按新读到的版本存');
  assert.equal(site.scores.get('2026-04-01').score, 8);
  assert.equal(metaOf('2026-04-01').scoreStatus, '');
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
  assert.equal(metaOf('2026-05-02').score, 7, '没存上的分留着');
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
