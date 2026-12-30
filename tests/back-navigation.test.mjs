import {frontendSource} from './frontend-client.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const source = await frontendSource();
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai'}).format(new Date());

// 照真浏览器：每条历史带自己的 state，go() 过一会儿才到，到了发 popstate。
function browser({search = '?page=todos', phone = true, coarse = phone} = {}) {
  const events = {}, windowEvents = {}, nodes = new Map(), focused = [];
  const location = {href:'http://localhost/' + search, search};
  const entries = [{url:location.href, state:null}]; let index = 0;
  const locate = () => { location.href = entries[index].url; location.search = new URL(location.href).search; };
  const history = {
    get state() { return structuredClone(entries[index].state); },
    replaceState(state, _title, url) { entries[index] = {state:structuredClone(state), url:String(url ?? location.href)}; locate(); },
    pushState(state, _title, url) { entries.splice(++index); entries[index] = {state:structuredClone(state), url:String(url ?? location.href)}; locate(); },
    go(step) {
      setTimeout(() => {
        if (!step || !entries[index + step]) return;
        index += step; locate(); for (const handler of windowEvents.popstate || []) handler({});
      });
    },
    back() { this.go(-1); }, forward() { this.go(1); },
  };
  const node = (extra = {}) => ({innerHTML:'', firstChild:null, hidden:false, dataset:{}, style:{}, isConnected:true,
    querySelector() { return null; }, querySelectorAll() { return []; }, contains() { return false; }, setAttribute() {}, ...extra});
  for (const id of ['#app','#overlay','#page-content']) nodes.set(id, node());
  const arrow = node({hidden:null});
  const document = {body:node(), activeElement:null, documentElement:node(), visibilityState:'visible',
    querySelector:selector => nodes.get(selector) || null, querySelectorAll:selector => selector === '.site-back' ? [arrow] : [],
    addEventListener:(name, handler) => (events[name] ||= []).push(handler)};
  const window = {scrollY:0, scrollTo() {}, setInterval() { return 0; }, clearInterval() {},
    matchMedia:query => ({matches:query === '(max-width: 767px)' ? phone : query === '(pointer: coarse)' ? coarse : false}),
    addEventListener:(name, handler) => (windowEvents[name] ||= []).push(handler)};
  const context = vm.createContext({AbortController, AbortSignal, DOMException, Headers, structuredClone, document, window, location, history,
    localStorage:{getItem() { return null; }, setItem() {}}, URL, URLSearchParams, Intl, console, setTimeout, clearTimeout,
    requestAnimationFrame:callback => setTimeout(callback), CSS:{escape:value => value}});
  new vm.Script(source).runInContext(context);
  const run = script => vm.runInContext(script, context);
  run(`state.me={id:'synthetic',username:'合成'};state.diaryPage=true;globalThis.renders=0;renderShell=()=>{globalThis.renders++};
    readRoute();updateRoute();`);
  return {run, nodes, node, location, history, entries, arrow, events, focused, document, context,
    get index() { return index; },
    page:() => new URL(location.href).searchParams.get('page'),
    trail:() => entries[index].state?.trail,
    async go(script) { run(script); await tick(); },
    async back() { const done = run('workbenchBack()'); await tick(); return done; }};
}
const bar = page => `navigateLink('${page}')`, link = page => `navigateLink('${page}',true)`;

test('来回点底栏不越积越长：返回一次回首页，再按就离开', async () => {
  const app = browser();
  assert.equal(app.arrow.hidden, true);
  for (const page of ['notes','diary','todos','notes','diary','review','notes']) await app.go(bar(page));
  assert.deepEqual([...app.trail()], ['todos','notes']);
  assert.equal(app.arrow.hidden, false);
  assert.equal(await app.back(), true);
  assert.equal(app.page(), 'todos');
  assert.equal(app.index, 0, '首页就是最底下那一条，外壳再退也没有旧页面');
  assert.equal(app.arrow.hidden, true);
  assert.equal(await app.back(), false);
});

test('飞快连点底栏，最后停在哪页就是哪页，历史也还是两层', async () => {
  const app = browser();
  app.run(['notes','todos','diary','review','todos','notes','todos','diary'].map(bar).join(';'));
  await tick(); await tick(); await tick();
  assert.equal(app.page(), 'diary');
  assert.equal(app.run('state.page'), 'diary');
  assert.deepEqual([...app.trail()], ['todos','diary']);
  assert.equal(app.index, 1);
});

test('电脑上首页是内容复盘', async () => {
  const app = browser({search:'', phone:false});
  assert.equal(app.page(), 'review');
  assert.equal(await app.back(), false);
  await app.go(bar('todos')); await app.go(bar('notes'));
  assert.equal(await app.back(), true);
  assert.equal(app.page(), 'review');

  // 直接打开每日待办的（收藏、桌面快捷方式），每日待办就是首页，不凭空多出返回箭头。
  const todos = browser({phone:false});
  assert.equal(todos.arrow.hidden, true);
  await todos.go(bar('notes')); await todos.back();
  assert.equal(todos.page(), 'todos');
  assert.equal(await todos.back(), false);
});

test('设置从哪打开回哪里，换分类不多记；直接打开的链接先回这一页主界面再回首页', async () => {
  const app = browser();
  await app.go(bar('notes')); await app.go(bar('settings'));
  for (const tab of ['appearance','ai','security']) await app.go(`navigate('settings','${tab}')`);
  assert.deepEqual([...app.trail()], ['todos','notes','settings']);
  await app.back();
  assert.equal(app.page(), 'notes');

  const deep = browser({search:'?page=notes&date=2020-01-02'});
  assert.equal(deep.arrow.hidden, false);
  assert.equal(await deep.back(), true);
  assert.equal(deep.page(), 'notes');
  assert.equal(new URL(deep.location.href).searchParams.get('date'), today);
  assert.equal(await deep.back(), true);
  assert.equal(deep.page(), 'todos');
  assert.equal(await deep.back(), false);
  assert.equal(deep.entries.length, 1);
});

test('从页面里点过去的，返回时回到点它的那一页；在底栏换走就从头算', async () => {
  const app = browser();
  await app.go(bar('notes')); await app.go(link('ideas'));
  await app.go("setDailyNotesRouteDate('2020-01-02');navigate('notes',undefined,true)");
  assert.deepEqual([...app.trail()], ['todos','notes','ideas','notes*']);
  await app.back(); assert.equal(app.page(), 'ideas');
  await app.go('setDailyNotesRouteDate("");' + link('notes'));
  assert.deepEqual([...app.trail()], ['todos','notes'], '回到已经在下面的那一页，不再叠一层');
  await app.go(link('ideas')); await app.go(bar('diary'));
  assert.deepEqual([...app.trail()], ['todos','diary']);
  assert.equal(app.index, 1);
});

test('待办的日历、常用和前后几天都只算一层，返回回到今天', async () => {
  const app = browser();
  app.run("paintTodos=()=>{};loadTodos=async()=>{};loadUnscheduledTodos=async()=>{};loadDueTodos=async()=>{};loadTodoMonth=async()=>{};" +
    "todosVisible=()=>true");
  for (const panel of ['history','templates','future']) await app.go(`setTodoPanel('${panel}')`);
  assert.deepEqual([...app.trail()], ['todos','todos*']);
  await app.back();
  assert.equal(app.run('state.todoPanel'), '');
  for (const date of ['2020-01-01','2020-01-02','2020-01-03']) await app.go(`selectTodoDate('${date}')`);
  assert.equal(app.index, 1);
  await app.go(`selectTodoDate('${today}')`);
  assert.equal(app.index, 0, '自己回到今天，也把那一层收掉');
  assert.equal(app.arrow.hidden, true);
});

test('常用待办的提示开着时，浏览器返回和鼠标侧键只收提示，网址和层级不动', async () => {
  const app = browser();
  app.run("paintTodos=()=>{};loadTodos=async()=>{};loadUnscheduledTodos=async()=>{};loadDueTodos=async()=>{};loadTodoMonth=async()=>{};" +
    "todosVisible=()=>true");
  await app.go("setTodoPanel('history')");
  const url = app.location.href, renders = app.run('globalThis.renders');
  const open = () => { app.nodes.set('#todo-suggest', app.node({remove() { app.nodes.delete('#todo-suggest'); }})); app.run('suggestView.open=true'); };
  for (const press of [() => app.history.back(), () => app.history.back(), () => app.back()]) {
    open(); await press(); await tick(); await tick();
    assert.equal(app.nodes.has('#todo-suggest'), false);
    assert.equal(app.run('suggestView.open'), false);
    assert.equal(app.location.href, url);
    assert.equal(app.index, 1);
    assert.deepEqual([...app.trail()], ['todos','todos*']);
    assert.equal(app.run('state.todoPanel'), 'history');
    assert.equal(app.run('globalThis.renders'), renders, '页面不重画');
  }
  app.history.back(); await tick(); await tick();
  assert.equal(app.run('state.todoPanel'), '', '提示没开时照常返回');
  assert.equal(app.index, 0);
});

test('复盘：栏目、文章详情各算一层，返回依次是列表、驾驶舱、首页，状态不再被清掉', async () => {
  const app = browser();
  await app.go(bar('review'));
  let paints = 0;
  const root = app.node({classList:{contains:() => false}, contains:() => true, children:[]});
  Object.defineProperty(root, 'innerHTML', {set() { paints++; }, get() { return ''; }});
  app.nodes.set('#content-review', root);
  app.run("vm.loading=false;vm.error=''");
  await app.go("vm.secondary='articles';writeRoute({section:'articles'})");
  await app.go("vm.secondary='library';writeRoute({section:'library'});vm.secondary='articles';writeRoute({section:'articles'})");
  await app.go("returnFocusId='a-1';returnScroll=640;vm.article='a-1';writeRoute({article:'a-1'})");
  assert.deepEqual([...app.trail()], ['todos','review','review*','review**']);
  const scrolled = []; app.context.window.scrollTo = value => scrolled.push(value.top);
  const renders = app.run('globalThis.renders');
  assert.equal(await app.back(), true);
  assert.equal(app.run('vm.article'), '');
  assert.equal(app.run('vm.secondary'), 'articles');
  assert.deepEqual(scrolled, [640], '回到列表刚才的位置');
  assert.equal(app.run('globalThis.renders'), renders, '还在复盘里就不整页重画');
  assert.ok(paints);
  await app.back(); assert.equal(app.run('vm.secondary'), 'cockpit'); assert.equal(app.page(), 'review');
  await app.back(); assert.equal(app.page(), 'todos');

  // 点关闭和按返回一样收掉那一层。
  await app.go(bar('review')); await app.go("vm.article='a-1';writeRoute({article:'a-1'})"); await app.go('closeArticle()');
  assert.deepEqual([...app.trail()], ['todos','review']);
  assert.equal(app.index, 1);
});

test('日记自己记的一步照旧，从里面去碎碎念再回来还记得是哪一天', async () => {
  const app = browser();
  await app.go(bar('diary'));
  app.run("history.replaceState({...history.state,diaryStep:7,detail:false},'');history.pushState({...history.state,diaryStep:7,detail:true},'')");
  await app.go("setDailyNotesRouteDate('2020-01-02');navigate('notes',undefined,true)");
  assert.deepEqual([...app.trail()], ['todos','diary','diary*','notes*']);
  await app.back();
  assert.equal(app.page(), 'diary');
  assert.equal(app.history.state.detail, true);
  assert.equal(app.history.state.diaryStep, 7);
  await app.go(bar('review'));
  assert.deepEqual([...app.trail()], ['todos','review']);
  assert.equal(app.index, 1);
});

test('重新打开后还站在日记某一天那一条上，再点开一天不再叠一条', async () => {
  const app = browser();
  await app.go(bar('diary'));
  app.run("showDay=()=>{};globalThis.view={mode:'list',limit:20,query:''};openDiaryDay(view,'2020-01-02')");
  assert.equal(app.entries.length, 3);
  const {diaryStep} = app.history.state;
  app.run("view={mode:'list',limit:20,query:''};openDiaryDay(view,'2020-01-03')"); // 整页重开，页面里的记录没了
  assert.equal(app.entries.length, 3);
  assert.equal(app.index, 2);
  assert.equal(app.run('view.trail.step'), diaryStep, '下面那条列表的编号对得上，返回还是那个列表');
  assert.equal(app.run('view.trail.date'), '2020-01-03');
});

test('录音库盖着某一天的碎碎念时，返回一次就离开，不白按', async () => {
  const app = browser();
  await app.go(bar('notes')); await app.go("setDailyNotesRouteDate('2020-01-02');updateRoute(true)");
  assert.deepEqual([...app.trail()], ['todos','notes','notes*']);
  app.run("notesView='recordings'");
  await app.back();
  assert.equal(app.page(), 'todos');

  const deep = browser({search:'?page=notes&date=2020-01-02'});
  deep.run("notesView='recordings'");
  await deep.back();
  assert.equal(deep.page(), 'todos');
});

test('登录页按返回不会画出没登录的工作台', async () => {
  const app = browser({search:''});
  app.run('state.me=null');
  const renders = app.run('globalThis.renders');
  assert.equal(await app.back(), false);
  assert.equal(app.run('globalThis.renders'), renders);
});

test('页面很忙、自己退的那一步来得很晚时，也不当成人按的返回', async () => {
  const app = browser();
  await app.go(bar('notes')); await app.go(link('settings'));
  const {go} = app.history, renders = app.run('globalThis.renders');
  app.history.go = step => setTimeout(() => go.call(app.history, step), 650);
  app.run(bar('diary'));
  await new Promise(resolve => setTimeout(resolve, 720));
  assert.equal(app.page(), 'diary');
  assert.equal(app.run('state.page'), 'diary');
  assert.deepEqual([...app.trail()], ['todos','diary']);
  assert.equal(app.index, 1);
  assert.equal(app.run('globalThis.renders'), renders + 1, '只画了点底栏那一次');
});

test('弹窗开着时浏览器返回只关弹窗，页面和历史都不动', async () => {
  const app = browser(), overlay = app.nodes.get('#overlay');
  await app.go(bar('notes'));
  overlay.firstChild = {};
  Object.defineProperty(overlay, 'innerHTML', {set() { overlay.firstChild = null; }, get() { return ''; }});
  const renders = app.run('globalThis.renders');
  app.history.back(); await tick(); await tick();
  assert.equal(overlay.firstChild, null);
  assert.equal(app.page(), 'notes');
  assert.equal(app.index, 1);
  assert.equal(app.run('globalThis.renders'), renders);
  app.history.back(); await tick();
  assert.equal(app.page(), 'todos');
});

function dialog(app, fields, {active = null} = {}) {
  const overlay = app.nodes.get('#overlay'), close = {name:'关闭', focus() { app.document.activeElement = this; }}, handlers = {};
  let asked = false;
  for (const field of fields) Object.assign(field, {disabled:false, readOnly:false, ...field, isConnected:true, getClientRects:() => [1],
    closest:() => null, focus() { app.document.activeElement = this; handlers.focusin?.({target:this}); }});
  const panel = {insertAdjacentHTML(_where, html) { asked = html; }};
  const leave = {remove() { asked = false; }, focus() {}};
  Object.assign(overlay, {contains:value => fields.includes(value) || value === close,
    querySelector:selector => selector === '.modal-leave' ? asked && leave : selector === '.modal' ? panel :
      selector === '.modal-head button' ? close : selector === '.modal-leave button' ? leave : null,
    querySelectorAll:selector => selector.startsWith('.modal-body') ? fields.filter(field => !/not\(/.test(selector) ||
      !['checkbox','radio','hidden'].includes(field.type)) : []});
  Object.defineProperty(overlay, 'innerHTML', {configurable:true, get() { return ''; }, set(value) {
    overlay.firstChild = overlay.firstElementChild = value ? {addEventListener:(name, handler) => { handlers[name] = handler; }} : null;
  }});
  app.document.activeElement = active;
  app.run("openModal('写点什么','')");
  return {overlay, close, type(field, value) { field.focus(); field.value = value; handlers.input({target:field}); }, get asked() { return asked; }};
}

test('弹窗打开先放在要填的格子里；只有内容的不弹键盘；焦点已经在里面就不动', async () => {
  const app = browser();
  const box = {type:'text', value:'', defaultValue:''}, readonly = {type:'textarea', value:'旧稿', readOnly:true};
  dialog(app, [{type:'radio', value:'1'}, box]); await tick();
  assert.equal(app.document.activeElement, box);
  const shown = dialog(app, [readonly]); await tick();
  assert.equal(app.document.activeElement, shown.close);
  const second = {type:'text', value:'', defaultValue:''};
  dialog(app, [{type:'text', value:'', defaultValue:''}, second], {active:second}); await tick();
  assert.equal(app.document.activeElement, second);
});

test('写了一半点空白、按返回会先问；没动过、改回原样、存好以后都直接关', async () => {
  const app = browser(), field = {type:'text', value:'原来的', defaultValue:'原来的'};
  let modal = dialog(app, [field]);
  app.run('requestCloseModal()');
  assert.equal(modal.overlay.firstChild, null, '没动过直接关');

  modal = dialog(app, [field]);
  const escape = extra => app.run('handleKeydown')({key:'Escape', preventDefault() {}, ...extra});
  escape({isComposing:true}); escape({keyCode:229});
  assert.ok(modal.overlay.firstChild, '输入法选字时的 Esc 不关弹窗');
  escape({isComposing:false});
  assert.equal(modal.overlay.firstChild, null);

  modal = dialog(app, [field]); modal.type(field, '写了一半');
  assert.equal(await app.back(), true);
  assert.ok(modal.overlay.firstChild);
  assert.match(modal.asked, /还没保存[\s\S]*data-action="keep-modal">接着写[\s\S]*data-action="close-modal">不要了/);
  assert.equal(await app.back(), true);
  assert.equal(modal.asked, false, '再按一次返回是接着写，不是丢掉');
  assert.equal(app.document.activeElement, field);
  assert.equal(field.value, '写了一半');
  app.run("actions['close-modal']({target:{closest:selector=>selector==='.modal-head'}})");
  assert.ok(modal.asked, '右上角的叉也先问');
  app.run("actions['close-modal']({target:{closest:()=>null}})");
  assert.equal(modal.overlay.firstChild, null, '选了「不要了」就关');

  field.value = '原来的'; modal = dialog(app, [field]); modal.type(field, '改了'); modal.type(field, '原来的');
  app.run('requestCloseModal()');
  assert.equal(modal.overlay.firstChild, null, '改回原样不问');

  modal = dialog(app, [field]); modal.type(field, '存好的字');
  app.run('closeModal()');
  assert.equal(modal.overlay.firstChild, null, '存好以后、退出登录的关闭不问');
});

test('换待办标签：手机只把焦点放在标签上，电脑照旧进输入框', async () => {
  for (const coarse of [true, false]) {
    const app = browser({coarse}), focused = [];
    app.nodes.set('[data-action="todo-panel"][aria-current="page"]', {focus() { focused.push('tab'); }});
    app.nodes.set('#todo-calendar-month-input', {focus() { focused.push('input'); }});
    app.run("paintTodos=()=>{};loadTodos=async()=>{};loadDueTodos=async()=>{};loadTodoMonth=async()=>{};todosVisible=()=>true");
    await app.go("setTodoPanel('history')");
    assert.deepEqual(focused, [coarse ? 'tab' : 'input']);
  }
});
