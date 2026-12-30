// 全局搜索的网页部分：对字、标亮、手机和网站的合并，还有「点开结果，返回还在结果里」。
import {frontendSource} from './frontend-client.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {searchExcerpt, markWords, matchesAll, mergeResults, searched} from '../web/core/search-match.mjs';
import {searchBody, searchDay, searchStatus} from '../web/pages/search-results.mjs';
import {searchRows} from '../web/offline/search-rows.mjs';
import {searchSize, searchTerms} from '../shared/search-terms.mjs';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const todo = (n, text, date, extra = {}) => ({source: 'todo', id: id(n), text, date, created_at: date + 'T01:00:00.000Z', ...extra});

test('拆词：空格（全角也算）隔开，重复的只算一个，太多的并成一段', () => {
  assert.deepEqual(searchTerms('  小王　Bill bill  账单 '), ['小王', 'bill', '账单']);
  assert.equal(searchSize(searchTerms('青')), 1);
  assert.equal(searchSize(searchTerms('𠮷')), 1);
  assert.deepEqual(searchTerms('1 2 3 4 5 6 7 8 9 10').at(-1), '8 9 10');
  assert.deepEqual(searchTerms('   '), []);
  assert.deepEqual(searchTerms(undefined), []);
});

test('标亮：先转义，重叠的并在一起，大小写不同也标，% 只是字', () => {
  assert.equal(markWords('<img onerror=x> Cloud & cloud', ['CLOUD']), '&lt;img onerror=x&gt; <mark>Cloud</mark> &amp; <mark>cloud</mark>');
  assert.equal(markWords('青青团团', ['青团', '青青']), '<mark>青青</mark><mark>团</mark>团');
  assert.equal(markWords('50% 和 <mark>', ['0%', '<m']), '5<mark>0%</mark> 和 <mark>&lt;m</mark>ark&gt;');
  assert.equal(markWords('İstanbul 青团', ['青团']), 'İstanbul <mark>青团</mark>', '变小写会变长的字不错位');
  assert.equal(matchesAll('小王\nCloudflare 账单', ['cloudFLARE', '账单']), true);
  assert.equal(matchesAll('小王', ['小王', '账单']), false);
  assert.equal(matchesAll('随便', []), false);
});

test('长的截命中前后那一段，换行变空格', () => {
  const text = '头'.repeat(300) + '\n找我\n' + '尾'.repeat(300), cut = searchExcerpt(text, ['找我']);
  assert.ok(cut.startsWith('…') && cut.endsWith('…') && cut.includes(' 找我 '));
  assert.ok([...cut].length <= 112);
  assert.equal(searchExcerpt('短的\n两行', ['短']), '短的 两行');
  assert.equal(searchExcerpt('短的', ['短'], {cut: true}), '…短的');
});

test('合并：没传上去的以手机为准，网站翻过又没有的旧副本不算，更早的手机副本留着', () => {
  const local = {rows: [todo(1, '青团 手机改过', '2026-03-03'), todo(2, '青团 别处已删', '2026-03-02'), todo(3, '青团 很早', '2024-01-01'),
    todo(6, '没关系', '2026-03-05')], held: new Set(['todo:' + id(1), 'todo:' + id(4)])};
  const remote = [todo(1, '青团 网站旧的', '2026-03-03'), todo(4, '青团 手机上刚删', '2026-03-01'), todo(5, '青团 网站', '2026-03-04')];
  const edges = {todo: ['2025-01-01', '2025-01-01T01:00:00.000Z', id(9)]};
  assert.deepEqual(mergeResults({local, remote, edges, terms: ['青团']}).map(row => row.text), ['青团 网站', '青团 手机改过', '青团 很早']);
  assert.deepEqual(mergeResults({local, remote, edges: {todo: null}, terms: ['青团']}).map(row => row.text), ['青团 网站', '青团 手机改过']);
  assert.equal(searched(todo(9, '', '2025-01-01'), edges), true, '正好停在这一条');
  assert.equal(searched({source: 'life'}, edges), false, '没问过的那一类不算翻过');
  const twice = [1, 2].map(n => ({source: 'future', id: id(n), text: '看电影', created_at: '2026-01-0' + n, completed: false}));
  assert.equal(mergeResults({remote: twice, terms: ['电影']}).length, 1, '每周两次只列一条');
});

test('手机里的：删掉的、网站没了的、归档的不搜，没传上去的记成 held', () => {
  const row = (entity_id, server, extra = {}) => ({entity_id, server, ...extra});
  const dated = {date: '2026-03-02', created_at: '2026-03-02T01:00:00.000Z'};
  const {rows, held} = searchRows([
    row('todo:' + id(1), {...dated, text: '待办', completed: 1, note: '备注'}),
    row('todo:' + id(2), {...dated, text: '删了', deleted_at: 'x'}),
    row('todo:' + id(3), {...dated, text: '不见了'}, {remote_missing: true}),
    row('todo:' + id(4), {...dated, text: '窗口里没有'}, {window_exclusion: {version: 1}}),
    {entity_id: 'todo:' + id(5), dirty: true, server: {...dated, text: '旧'}, local: {...dated, text: '新', completed: false}},
    {entity_id: 'todo:' + id(6), dirty: true, server: {...dated, text: '旧'}, local: {...dated, text: '旧', deleted_at: 'x'}},
    row('unscheduled_todo:' + id(7), {text: '未来', completed: false, created_at: 'c'}),
    row('template:' + id(8), {text: '常用', created_at: 'c'}), row('template:' + id(9), {text: '归档', archived_at: 'x'}),
    row('note-entry:' + id(10), {...dated, category: 'work', text: '工作'}),
    row('note-entry:' + id(11), {...dated, category: 'life', text: '想法'}, {label_evidence: {label: '想法池'}}),
    row('legacy-life:2023-01-01', {date: '2023-01-01', text: '老的', category: 'life'}),
    row('work-reminder:x', {text: '提醒', date: '2026-03-02'}), {entity_id: 'todo:' + id(12)},
  ]);
  assert.deepEqual(rows.map(item => [item.source, item.text]), [['todo', '待办'], ['todo', '新'], ['future', '未来'], ['template', '常用'],
    ['work', '工作'], ['life', '想法'], ['legacyLife', '老的']]);
  assert.deepEqual(rows[0], {source: 'todo', id: id(1), text: '待办', date: '2026-03-02', created_at: dated.created_at, note: '备注', completed: true});
  assert.equal(rows[5].idea, true);
  assert.deepEqual([...held], ['todo:' + id(5), 'todo:' + id(6)]);
  // 手机上刚从生活改成工作、还没传上去：网站那边的旧分类不能再多列一条。
  const moved = searchRows([{entity_id: 'note-entry:' + id(13), dirty: true, server: {...dated, category: 'life', text: '青团'},
    local: {...dated, category: 'work', text: '青团'}}]);
  assert.deepEqual(mergeResults({local: moved, remote: [{source: 'life', id: id(13), ...dated, text: '青团'}], terms: ['青团']})
    .map(row => row.source), ['work']);
});

test('各种状态都有话说，内容都转义，日记和录音只给入口', () => {
  const base = {q: '<i>', terms: ['<i>'], phase: 'done', open: new Set(), more: false};
  const items = [todo(1, '<i>x</i>', '2020-01-02', {note: '也有 <i>'}), {source: 'life', id: id(2), idea: true, text: '<i>', date: '2020-01-01', category: 'life'}];
  const empty = searchBody({...base,phase:'empty'},[]);
  assert.equal((empty.match(/data-search-example/g)||[]).length,1);
  assert.doesNotMatch(empty,/搜待办/);
  const filled = searchBody({...base,phase:'empty',example:true},[]);
  assert.equal((filled.match(/data-search-submit/g)||[]).length,1);
  assert.doesNotMatch(filled,/data-search-example/);
  const html = searchBody({...base, diary: true, recordings: true}, items);
  assert.doesNotMatch(html, /<i>/);
  assert.match(html, /备注：/); assert.match(html, /想法池/); assert.match(html, /2020年1月2日/);
  assert.match(html, /data-to="diary"/); assert.match(html, /data-to="recordings"/);
  assert.doesNotMatch(searchBody(base, items), /data-to=/, '日记没开放就没有入口');
  assert.match(searchBody(base, []), /没有找到「&lt;i&gt;」/);
  assert.match(searchBody({...base, more: true}, []), /更早的还没搜[\s\S]*再找更早的/);
  assert.match(searchBody({...base, phase: 'offline'}, []), /再试一次/);
  assert.equal(searchStatus({...base, phase: 'offline'}, 0), '只搜了这台设备上的');
  assert.equal(searchStatus({...base, phase: 'short'}, 0), '再多写一个字');
  assert.equal(searchStatus({...base, phase: 'wait'}, 0), '正在找…');
  assert.equal(searchDay('2026-03-02', '2026-03-02'), '今天');
  assert.equal(searchDay('2026-03-01', '2026-03-02'), '3月1日 周日');
  const many = Array.from({length: 9}, (_, n) => todo(n, '<i>', '2020-01-0' + (n + 1)));
  assert.match(searchBody(base, many), /还有 3 条待办/);
});

// ---- 历史 ----
const source = await frontendSource();
const tick = () => new Promise(resolve => setTimeout(resolve, 8));
function browser(search) {
  const windowEvents = {}, location = {href: 'http://localhost/' + search, search};
  const entries = [{url: location.href, state: null}]; let index = 0;
  const locate = () => { location.href = entries[index].url; location.search = new URL(location.href).search; };
  const put = (state, url) => { entries[index] = {state: structuredClone(state), url: String(url ?? location.href)}; locate(); };
  const history = {
    get state() { return structuredClone(entries[index].state); },
    replaceState: (state, _title, url) => put(state, url),
    pushState(state, _title, url) { const from = url ?? location.href; entries.splice(++index); put(state, from); },
    go(step) { setTimeout(() => { if (!entries[index + step]) return; index += step; locate(); for (const run of windowEvents.popstate || []) run({}); }); },
    back() { this.go(-1); },
  };
  const node = () => ({innerHTML: '', firstChild: null, hidden: false, dataset: {}, style: {}, isConnected: true, querySelector: () => null,
    querySelectorAll: () => [], contains: () => false, setAttribute() {}});
  const nodes = new Map(['#app', '#overlay', '#page-content'].map(name => [name, node()]));
  const document = {body: node(), activeElement: null, documentElement: node(), visibilityState: 'visible', querySelector: name => nodes.get(name) || null,
    querySelectorAll: () => [], addEventListener() {}};
  const window = {scrollY: 0, scrollTo() {}, setInterval: () => 0, clearInterval() {}, matchMedia: query => ({matches: query === '(max-width: 767px)'}),
    addEventListener: (name, handler) => (windowEvents[name] ||= []).push(handler)};
  const context = vm.createContext({AbortController, AbortSignal, DOMException, Headers, structuredClone, document, window, location, history,
    localStorage: {getItem: () => null, setItem() {}}, URL, URLSearchParams, Intl, console, setTimeout, clearTimeout,
    requestAnimationFrame: callback => setTimeout(callback), CSS: {escape: value => value}});
  new vm.Script(source).runInContext(context);
  const run = script => vm.runInContext(script, context);
  run(`state.me={id:'synthetic',username:'合成'};state.diaryPage=true;renderShell=()=>{};readRoute();updateRoute();`);
  return {run, entries, location, get index() { return index; }, trail: () => [...entries[index].state.trail],
    async go(script) { run(script); await tick(); },
    async back() { const done = run('workbenchBack()'); await tick(); return done; }};
}
const today = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai'}).format(new Date());
const open = date => `markSearchStep();state.page='todos';state.todoPanel='';state.todoDate='${date}';updateRoute(true,{mode:'search'})`;

test('从结果点开的总是另起一层，在里面换日期也不多记，返回一次就回到结果那一条', async () => {
  const app = browser('?page=todos');
  for (const [label, date] of [['别的日子', '2020-01-02'], ['首页自己（今天）', '']]) {
    await app.go(open(date));
    assert.equal(app.index, 1, label);
    assert.equal(app.run('atHome()'), false, '返回箭头要在');
    await app.go(`state.todoDate='2020-01-05';updateRoute(true)`); await app.go(`state.todoDate='';updateRoute(true)`); await app.go('updateRoute()');
    assert.equal(app.index, 1, label);
    assert.ok(app.entries[0].state.searchFrom > 0);
    assert.equal(await app.back(), true);
    assert.equal(app.index, 0, label);
    assert.equal(app.entries[0].state.searchFrom, undefined, '记号用过就擦掉');
    assert.deepEqual(app.trail(), ['todos']);
  }
  assert.equal(await app.back(), false, '回到首页再按就是离开');
  assert.ok(app.entries.every(entry => !/q=|search/.test(entry.url)), '地址里没有搜的字');
});

test('从结果点开以后走底栏，照旧从头算', async () => {
  const app = browser('?page=todos');
  await app.go("navigateLink('notes')"); await app.go(open('2020-01-02'));
  assert.deepEqual(app.trail(), ['todos', 'notes', 'todos*']);
  await app.go("navigateLink('diary')");
  assert.deepEqual(app.trail(), ['todos', 'diary']);
  assert.equal(app.entries[app.index].state.searched, undefined);
  app.run('globalThis.cameBack=null;const take=takeSearchStep;takeSearchStep=()=>globalThis.cameBack=take()');
  await app.back();
  assert.equal(new URL(app.location.href).searchParams.get('page'), 'todos');
  assert.equal(app.run('cameBack'), 0, '中间走了底栏，搜索面板不再自己跳出来');
  assert.equal(app.entries[0].state.searchFrom, undefined);
  assert.equal(new URL(app.location.href).searchParams.get('date') || today, today);
});
