import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {carriedTodoId} from '../src/todo-carry.mjs';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {frontendSource} from './frontend-client.mjs';

const source = await frontendSource();
const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8');
const item = (id, date, extra = {}) => ({
  id, date, text: `Synthetic ${id}`, completed: false, version: 1,
  created_at: '2026-10-23T08:00:00Z', updated_at: '2026-10-23T08:00:00Z', ...extra,
});

test('calendar presents selected-day plans and completed rows without changing today hide preference',()=>{
  const c=client();
  c.put('done',item('history-completed','2026-10-22',{completed:true}));
  c.run("todoPreferences().mode='hide';state.todoDate='2026-10-22';state.todoPanel='history';todoDay().items=[done];todoDay().loaded=true");
  assert.match(c.run('renderTodos()'),/history-completed/);
  assert.doesNotMatch(c.run('renderTodos()'),/id="todo-main" hidden/);
  assert.match(c.run('renderTodos()'),/>日历<|>待办日历</);
  assert.match(c.run('renderTodos()'),/<form id="todo-form"[^>]*data-date="2026-10-22"/);
  assert.equal(c.run('todoPreferences().mode'),'hide');
  c.run("state.todoPanel=''");
  assert.doesNotMatch(c.run('renderTodos()'),/data-todo-id="history-completed"/);
});

test('daily todo shortcut shows previous, next and today with the selected date',()=>{
  const c=client({search:'?page=todos&date=2026-10-31'});
  c.run("readRoute();paintTodos=()=>{};loadTodos=()=>{}");
  const html=c.run('renderTodos()');
  assert.match(html, /id="todo-date-bar" class="ui-day-head" >/);
  assert.match(html, /class="ui-day-title"[^>]*>10月31日 周六</);
  assert.match(html, /id="todo-date" type="date" value="2026-10-31"/);
  assert.match(html, /data-action="todo-prev".*aria-label="前一天"/);
  assert.match(html, /data-action="todo-next".*aria-label="后一天"/);
  assert.match(html, /data-action="todo-today" >回到今天/);
  c.run('moveTodoDate(1)');
  assert.equal(c.run('todoDate()'),'2026-11-01');
  assert.match(c.run('renderTodos()'),/<form id="todo-form"[^>]*data-date="2026-11-01"/);
  c.run('moveTodoDate(-1)');
  assert.equal(c.run('todoDate()'),'2026-10-31');
  c.run('selectTodoDate(bjtDate())');
  assert.equal(c.run('todoDate()'),'2026-10-23');
  for (const panel of ['history','future','templates']) {
    c.run(`state.todoPanel='${panel}'`);
    assert.match(c.run('renderTodos()'), /id="todo-date-bar" class="ui-day-head" hidden/);
  }
});

test('a direct future view starts without showing the dated todo editor',()=>{
  const c=client({search:'?page=todos&todo_panel=future'});c.run('readRoute()');
  assert.equal(c.run('state.todoPanel'),'future');const html=c.run('renderTodos()');
  assert.match(html, /id="todo-main" hidden/);assert.match(html, /id="todo-future"[^>]*>/);
  assert.doesNotMatch(html, /id="todo-future"[^>]*hidden/);
});

test('opening history from a direct future link reads the selected date',async()=>{
  const c=client({search:'?page=todos&date=2027-01-01&todo_panel=future'});
  c.run("readRoute();paintTodos=()=>{};let todoLoads=0;loadTodos=async()=>{todoLoads++}");
  await c.run("setTodoPanel('history')");
  assert.equal(c.run('todoLoads'),1);assert.equal(c.run('state.todoDate'),'2027-01-01');
});

test('today-added is based on acknowledged linked items and clears after actual soft deletion',()=>{
  const c=client();
  c.run("templateState().items=[{id:'common',text:'常用'}];todoDay().adding=true;todoDay().submitting={template_id:'common'}");
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added hidden/);
  c.put('linked',item('today-linked','2026-10-23',{template_id:'common'}));
  c.run('todoDay().items=[linked]');
  assert.doesNotMatch(c.run('todoTemplateRows(templateState())'),/data-template-added hidden/);
  c.run("todoDay().items[0].deleted_at='2026-10-23T08:01:00Z'");
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added hidden/);
});

test('common templates use the selected calendar day and only show acknowledged membership on that day',async()=>{
  for (const date of ['2026-10-20','2026-10-24']) {
    const c=client({search:`?page=todos&date=${date}&todo_panel=templates`});
    c.run("readRoute();paintTodos=()=>{};api=async(path,options)=>({...options.body,completed:false,version:1});let template={id:'common',text:'所选日事项'};templateState().items=[template]");
    assert.equal(c.run('todoDate()'),date);
    await c.run('submitTodoTemplate(template)');
    assert.equal(c.run('todoDay().items[0].date'),date);
    assert.equal(c.run("todoDay('2026-10-23').items.length"),0);
    assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added >当日已添加/);
    c.run("state.todoDate=''");
    assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added hidden>今日已添加/);
    c.run(`todoDay().items=todoDay('${date}').items`);
    assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added hidden>今日已添加/,
      'a linked row from another date cannot produce a today badge');
  }
});

test('common templates stay in the common panel and use the actual selected-day membership',()=>{
  const c=client();
  c.run("templateState().loaded=true;templateState().items=[{id:'common',text:'<常用事项>'}];todoDay().loaded=true");
  const html=c.run('renderTodos()');
  assert.doesNotMatch(html,/todo-inline-templates/);
  assert.match(html,/id="todo-templates"[^>]*hidden[\s\S]*todo-template-manage[\s\S]*todo-template-items/);
  assert.match(html,/管理常用/);
  let chips=c.run('todoTemplateRows(templateState())');
  assert.match(chips,/class="todo-template-use"[^>]*data-action="todo-template-use"[^>]*data-id="common"/);
  assert.match(chips,/&lt;常用事项&gt;/);
  assert.doesNotMatch(chips,/<button[^>]*disabled|data-template-added >/);
  c.put('linked',item('hidden-completed-template','2026-10-23',{template_id:'common',completed:true}));
  c.run("todoDay().items=[linked];todoPreferences().mode='hide'");
  chips=c.run('todoTemplateRows(templateState())');
  assert.match(chips,/class="todo-template-row already-added"[\s\S]*?disabled/);
  assert.match(chips,/data-template-added >今日已添加</);
  c.run("state.todoDate='2026-10-24';todoDay().loaded=true;todoDay().items=[linked]");
  assert.doesNotMatch(c.run('todoTemplateRows(templateState())'),/already-added|data-template-added >/,
    'another date cannot mark the selected future day as added');
  c.run("todoDay().items=[{...linked,date:'2026-10-24'}]");
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added >当日已添加</);
  c.run("todoDay().items[0].deleted_at='2026-10-23T09:00:00Z'");
  assert.doesNotMatch(c.run('todoTemplateRows(templateState())'),/already-added|data-template-added >/);
});

test('the daily page loads common templates immediately and waits for the day before permitting a single click add',async()=>{
  const c=client();
  c.run(`paintTodos=()=>{};let testApiReads=[],writes=[],finishTemplates,finishDay,finishAdd;
    api=(path,options={})=>{
      if(options.method){writes.push(options.body);return new Promise(resolve=>finishAdd=resolve)}
      testApiReads.push(path);return new Promise(resolve=>{if(path==='/todo-templates')finishTemplates=resolve;else finishDay=resolve})};
    let reading=loadTodos()`);
  // 今日 also reads the future list once, quietly, to show to-dos due within three days.
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(testApiReads)')),['/todo-templates','/unscheduled-todos','/todos?date=2026-10-23']);
  c.run("finishTemplates({items:[{id:'common',text:'常用事项'}]})");
  await Promise.resolve();
  await c.run("useTodoTemplate('common')");
  assert.equal(c.run('writes.length'),0,'membership must be read before a template can be added');
  assert.match(c.run('todoTemplateRows(templateState())'),/<button[^>]*disabled/);
  c.run('finishDay({items:[]})');
  await c.run('reading');
  c.run("todoDay().draft='正在输入的中文草稿';let adding=useTodoTemplate('common')");
  await c.run("useTodoTemplate('common')");
  assert.equal(c.run('writes.length'),1);
  assert.equal(c.run('writes[0].date'),'2026-10-23');
  assert.match(c.run('todoTemplateRows(templateState())'),/<button[^>]*disabled/);
  assert.doesNotMatch(c.run('todoTemplateRows(templateState())'),/data-template-added >/,'pending optimistic rows are not acknowledged membership');
  c.run('finishAdd({...writes[0],completed:false,version:1})');
  await c.run('adding');
  await c.run("useTodoTemplate('common')");
  assert.equal(c.run('writes.length'),1,'an acknowledged template cannot be added again to the same day');
  assert.match(c.run('todoTemplateRows(templateState())'),/already-added[\s\S]*?disabled/);
  assert.equal(c.run('todoDay().draft'),'正在输入的中文草稿');
});

test('failed common template adds keep one request identity and retries on the selected future date',async()=>{
  const c=client();
  c.run(`paintTodos=()=>{};state.todoDate='2026-10-24';todoDay().loaded=true;templateState().loaded=true;
    templateState().items=[{id:'common',text:'未来日常用事项'}];let requests=[],rejectAdd;
    api=(_path,options)=>{requests.push(options.body);return new Promise((_,reject)=>rejectAdd=reject)};
    let adding=useTodoTemplate('common')`);
  c.run("rejectAdd(new Error('离线暂未添加'))");
  await c.run('adding');
  assert.doesNotMatch(c.run('todoTemplateRows(templateState())'),/already-added|data-template-added >|<button[^>]*disabled/);
  const first=c.run('JSON.stringify(requests[0])');
  c.run("api=async(_path,options)=>{requests.push(options.body);return {...options.body,completed:false,version:1}}");
  await c.run("useTodoTemplate('common')");
  assert.equal(c.run('JSON.stringify(requests[1])'),first);
  assert.equal(c.run('requests[1].date'),'2026-10-24');
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added >当日已添加</);
  c.run("state.todoDate='';todoDay().loaded=true");
  assert.doesNotMatch(c.run('todoTemplateRows(templateState())'),/already-added|data-template-added >/);
});

test('template reads from an earlier selected date cannot replace the current common list',async()=>{
  const c=client();
  c.run(`paintTodos=()=>{};let templateReads=[];
    api=path=>path==='/todo-templates'?new Promise(resolve=>templateReads.push(resolve)):Promise.resolve({items:[]});
    let firstRead=loadTodos();state.todoDate='2026-10-24';let secondRead=loadTodos()`);
  assert.equal(c.run('templateReads.length'),2);
  c.run("templateReads[1]({items:[{id:'current',text:'当前选定日期可用'}]})");
  await c.run('secondRead');
  await Promise.resolve();
  c.run("templateReads[0]({items:[{id:'obsolete',text:'旧请求不得覆盖'}]})");
  await c.run('firstRead');
  await Promise.resolve();
  assert.match(c.run('todoTemplateRows(templateState())'),/当前选定日期可用/);
  assert.doesNotMatch(c.run('todoTemplateRows(templateState())'),/旧请求不得覆盖/);
  assert.equal(c.run('templateState().loading'),false);
});

function client({search = '', now = '2026-10-23T08:00:00Z', mobile = false, draftStorage = new Map(), localStore = new Map(), online = true} = {}) {
  let currentTime = Date.parse(now), uuid = 0, timerId = 0, index = 0;
  const timers = new Map(), intervals = new Map(), events = new Map(), windowEvents = new Map(), nodes = new Map();
  const entries = [`http://localhost/${search}`], location = {href: entries[0], search};
  const node = () => ({
    innerHTML: '', firstChild: null, isConnected: true, dataset: {}, style: {},
    querySelectorAll() {return [];}, querySelector() {return null;}, contains() {return false;},
    setAttribute() {}, removeAttribute() {}, focus() {},
  });
  for (const selector of ['#app', '#overlay', '#page-content']) nodes.set(selector, node());
  const body = node(), document = {
    body, activeElement: body, visibilityState: 'visible',
    querySelector: selector => nodes.get(selector) || null,
    querySelectorAll: () => [], addEventListener: (name, handler) => {
      if (!events.has(name)) events.set(name, []);
      events.get(name).push(handler);
    },
  };
  const locate = value => {
    location.href = String(value);
    location.search = new URL(value).search;
  };
  const history = {
    replaceState(_data, _title, value) {entries[index] = String(value);locate(value);},
    pushState(_data, _title, value) {entries.splice(++index);entries[index] = String(value);locate(value);},
  };
  class Clock extends Date {
    constructor(...args) {super(...(args.length ? args : [currentTime]));}
    static now() {return currentTime;}
  }
  const delays = new Map();
  const setTimer = (callback, delay) => {const id = ++timerId;timers.set(id, callback);delays.set(id, delay);return id;};
  const setIntervalTimer = (callback, delay) => {const id = ++timerId;intervals.set(id, {callback, delay});return id;};
  const context = vm.createContext({
    AbortController, AbortSignal, DOMException, Headers, Response, URL, URLSearchParams, Intl, console, queueMicrotask,
    Date: Clock, crypto: {randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`},
    document, location, history,
    localStorage: {getItem: key => localStore.get(key) ?? null, setItem: (key, value) => localStore.set(key, value), removeItem: key => localStore.delete(key)},
    sessionStorage: {getItem: key => draftStorage.get(key), setItem: (key, value) => draftStorage.set(key, value),
      removeItem: key => draftStorage.delete(key)},
    CSS: {escape: value => value},
    window: {
      navigator: {onLine: online},
      setInterval: setIntervalTimer, clearInterval: id => intervals.delete(id),
      // Several modules listen to the same window event (e.g. focus: today's date check and auto sync); keep them all.
      addEventListener: (name, handler) => {
        const previous = windowEvents.get(name);
        windowEvents.set(name, previous ? (...args) => { previous(...args); return handler(...args); } : handler);
      }, scrollTo() {},
      matchMedia: query => ({matches: mobile && query === '(max-width:760px)'}),
    },
    setTimeout: setTimer, clearTimeout: id => timers.delete(id),
    setInterval: setTimer, clearInterval: id => timers.delete(id), requestAnimationFrame() {},
  });
  new vm.Script(source).runInContext(context);
  // loadTodoTemplates always follows /todo-templates with /todo-templates?archived=1.
  // Auto-resolve that second read so catch-all hanging mocks cannot stall the suite.
  let currentApi = context.api;
  Object.defineProperty(context, 'api', {
    configurable: true, enumerable: true,
    get() {
      return function api(path, options = {}) {
        if (!options?.method && String(path || '').startsWith('/todo-templates?archived')) {
          return Promise.resolve({items: []});
        }
        return currentApi(path, options);
      };
    },
    set(value) {currentApi = value;},
  });
  const run = script => vm.runInContext(script, context);
  run("state.me={id:'synthetic-todo-user',username:'Synthetic user',csrfToken:'synthetic-csrf'};state.page='todos'");
  return {
    run, nodes, events, windowEvents, location, timers,
    // 只跑正好等这么久的那几个定时器。
    elapse(delay) {for (const [id, callback] of [...timers]) if (delays.get(id) === delay) {timers.delete(id);callback();}},
    // Auto sync calls this once another device saved (the old 20 s poll is gone).
    refreshTimer() {return run('refreshVisibleDay()');},
    setNow(value) {currentTime = Date.parse(value);},
    put(name, value) {context[name] = value;},
    async dispatch(name, event) {for (const handler of events.get(name) || []) await handler(event);},
    back() {locate(entries[--index]);windowEvents.get('popstate')?.();},
    get historyLength() {return entries.length;},
  };
}

function prepareForm(c, {date = '2026-10-23', text = '写下今天的计划'} = {}) {
  const form = {dataset: {date}, isConnected: true, querySelector() {return null;}};
  c.put('syntheticTodoForm', form);
  c.put('todoData', {text});
  c.run(`paintTodos=()=>{};todoDay(${JSON.stringify(date)}).draft=${JSON.stringify(text)}`);
  return form;
}

test('future calendar plans save and reload on the chosen date and returning today preserves that day',async()=>{
  const c=client({search:'?page=todos&date=2027-01-01&todo_panel=history'});
  c.run("readRoute();let saved=[],calls=[];paintTodos=()=>{};api=async(path,options)=>{calls.push({path,options});if(options?.method){const row={...options.body,completed:false,version:1};saved.push(row);return row}return {items:saved.filter(row=>row.date===new URL('http://localhost'+path).searchParams.get('date'))}};");
  const html=c.run('renderTodos()');
  assert.match(html,/<form id="todo-form"[^>]*data-date="2027-01-01"/);
  assert.doesNotMatch(html,/<form[^>]*hidden[^>]*id="todo-form"/);
  assert.match(html,/data-action="todo-panel" data-panel="history"[^>]*aria-current="page"/);
  prepareForm(c,{date:'2027-01-01',text:'提前安排新年计划'});
  await c.run('submitTodo({form:syntheticTodoForm,data:todoData})');
  assert.equal(c.run('calls[0].options.body.date'),'2027-01-01');
  assert.equal(c.run("todoDay('2026-10-23').items.length"),0);
  c.run('todoDay().items=[]');
  await c.run('loadTodos()');
  assert.equal(c.run('todoDay().items[0].text'),'提前安排新年计划');
  await c.run("setTodoPanel('')");
  assert.equal(c.run('todoDate()'),'2026-10-23');
  assert.equal(c.run('state.todoPanel'),'');
  assert.equal(new URL(c.location.href).searchParams.has('date'),false);
  assert.equal(new URL(c.location.href).searchParams.has('todo_panel'),false);
  assert.equal(c.run("todoDay('2027-01-01').items[0].text"),'提前安排新年计划');
});

test('a selected calendar date stays pinned across Beijing midnight and template badges follow the actual day',async()=>{
  const c=client({now:'2026-10-23T15:59:59Z'});
  c.run("paintTodos=()=>{};api=async()=>({items:[]});templateState().loaded=true;templateState().items=[{id:'common',text:'常用'}];state.todoPanel='history';selectTodoDate('2026-10-23')");
  c.put('linked',item('selected-today-linked','2026-10-23',{template_id:'common'}));
  c.run('todoDay().items=[linked]');
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added >今日已添加/);
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added >今日已添加</);
  c.setNow('2026-10-23T16:00:00Z');
  c.run('syncTodoDay()');
  assert.equal(c.run('todoDate()'),'2026-10-23');
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added >当日已添加/);
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added >当日已添加</);
  await c.run("setTodoPanel('')");
  assert.equal(c.run('todoDate()'),'2026-10-24');
  assert.match(c.run('todoTemplateRows(templateState())'),/data-template-added hidden>今日已添加/);
  assert.doesNotMatch(c.run('todoTemplateRows(templateState())'),/already-added|data-template-added >/);
  assert.equal(c.run("todoDay('2026-10-23').items[0].date"),'2026-10-23');
});

test('today follows Beijing midnight while explicit history and unfinished items stay on their original date', () => {
  const c = client({now: '2026-10-23T15:59:59Z'});
  c.run('syncTodoDay()');
  assert.equal(c.run('todoDate()'), '2026-10-23');
  c.put('oldItem', item('unfinished', '2026-10-23'));
  c.run("todoDay().items=[oldItem];todoDay().draft='昨天没提交的输入'");
  c.setNow('2026-10-23T16:00:00Z');
  assert.equal(c.run('syncTodoDay()'), true);
  assert.equal(c.run('todoDate()'), '2026-10-24');
  assert.equal(c.run('todoDay().items.length'), 0);
  assert.equal(c.run("todoDay('2026-10-23').items[0].completed"), false);
  assert.equal(c.run("todoDay('2026-10-23').draft"), '昨天没提交的输入');
  c.run("state.page='todos';state.todoDate='2026-10-23'");
  assert.equal(c.run('todoDate()'), '2026-10-23');
  assert.equal(c.run('todoDay().items[0].id'), 'unfinished');
  assert.equal(c.run('syncTodoDay()'), false);
});

test('date route validation retains real history dates and rejects impossible calendar days', () => {
  const c = client({search: '?page=todos&date=2026-10-20'});
  c.run('readRoute();updateRoute()');
  assert.equal(c.run('state.page'), 'todos');
  assert.equal(c.run('todoDate()'), '2026-10-20');
  assert.equal(new URL(c.location.href).searchParams.get('date'), '2026-10-20');
  for (const date of ['2024-02-29', '2026-01-01', '2026-12-31']) {
    assert.equal(c.run(`validTodoDate(${JSON.stringify(date)})`), true, date);
  }
  for (const date of ['0000-01-01', '2026-02-29', '2026-04-31', '2026-13-01', '2026-1-01', '<script>']) {
    assert.equal(c.run(`validTodoDate(${JSON.stringify(date)})`), false, date);
  }
});

test('phones and desktop open review by default while explicit page links keep their destinations', () => {
  for (const [mobile, search, expected] of [
    [true, '', 'review'], [false, '', 'review'],
    [true, '?page=dashboard', 'review'], [true, '?page=articles', 'review'],
    [false, '?page=dashboard', 'review'], [false, '?page=articles', 'review'],
    [true, '?page=settings&tab=keys', 'settings'], [true, '?page=todos&date=2026-10-20', 'todos'],
  ]) {
    const c = client({mobile, search});
    c.run('readRoute();updateRoute()');
    assert.equal(c.run('state.page'), expected, `${mobile}: ${search}`);
    assert.equal(new URL(c.location.href).searchParams.get('page'), expected);
    if (search.includes('date=')) assert.equal(c.run('todoDate()'), '2026-10-20');
  }
});

test('calendar browsing handles leap months and year boundaries without changing the selected date or draft', () => {
  const c = client({search: '?page=todos&date=2024-02-29'});
  c.run("readRoute();todoDay().draft='保留所选日的草稿';let calendarReads=0;api=()=>{calendarReads++}");
  const february = c.run('todoCalendar(todoDate())');
  assert.equal((february.match(/data-action="todo-calendar-date"/g) || []).length, 29);
  assert.match(february, /data-date="2024-02-29"[^>]*aria-pressed="true"/);
  c.run('moveTodoMonth(-1)');
  assert.match(c.run('todoCalendar(todoDate())'), /2024年1月/);
  assert.equal(c.run('todoDate()'), '2024-02-29');
  assert.equal(c.run('todoDay().draft'), '保留所选日的草稿');
  c.run("state.todoDate='2026-12-31';todoCalendar(todoDate());moveTodoMonth(1)");
  assert.match(c.run('todoCalendar(todoDate())'), /2027年1月/);
  assert.equal(c.run('todoDate()'), '2026-12-31');
  for (const [date, offset] of [['0001-01-01', -1], ['9999-12-31', 1]]) {
    c.run(`state.todoDate='${date}';todoCalendar(todoDate());moveTodoMonth(${offset})`);
    assert.equal(c.run('todosState.calendarMonth'), date.slice(0, 7));
  }
  assert.equal(c.run('calendarReads'), 0, 'browsing another month does not read or write daily data');
  c.run("resetSessionIndexes();state.me={id:'another-user'};todoDay()");
  assert.equal(c.run('todosState.calendarMonth'), '');
  assert.equal(c.run('todosState.calendarDate'), '');
});

test('calendar starts with one completion summary and keeps full statistics inside details',()=>{
  const c=client();
  c.put('doneTask',item('done','2026-10-23',{completed:true}));
  c.run("monthSnapshot={month:'2026-10',owner:monthOwner(),days:new Map([['2026-10-23',[doneTask]]])}");
  const html=c.run("todoCalendar('2026-10-23')");
  assert.match(html,/<details class="todo-stat-details"><summary>.*本月完成 1\/1 件.*<\/summary>/);
  assert.match(html,/todo-calendar-stats[\s\S]*活跃天数[\s\S]*完成率[\s\S]*100%[\s\S]*<\/details>/);
});

test('daily list escapes text and renders checked items without inline styles', () => {
  const c = client();
  c.put('completedItem', item('completed', '2026-10-23', {text: '<img onerror="bad">', completed: true}));
  c.run('todoDay().items=[completedItem];todoDay().loaded=true');
  const html = c.run('renderTodos()');
  assert.match(html, /type="checkbox"/);
  assert.match(html, /checked/);
  assert.match(html, /daily-todo-row is-complete/);
  assert.match(css, /\.daily-todo-row\.is-complete\s+\.daily-todo-text\s*\{[^}]*text-decoration:\s*line-through/);
  assert.match(html, /&lt;img onerror=&quot;bad&quot;&gt;/);
  assert.doesNotMatch(html, /<img|\sstyle\s*=/i);
  assert.match(html, /maxlength="500"/);
});

test('an in-flight create is single-submit; a failed create preserves the draft and UUID for retry', async () => {
  const c = client();
  prepareForm(c);
  c.run(`let calls=[], rejectCreate;
    api=(path, options)=>{calls.push({path,options});return new Promise((_,reject)=>rejectCreate=reject)};
    let pendingCreate=submitTodo({form:syntheticTodoForm,data:todoData})`);
  await c.run('submitTodo({form:syntheticTodoForm,data:todoData})');
  assert.equal(c.run('calls.length'), 1);
  assert.equal(c.run('todoDay().adding'), true);
  c.run("rejectCreate(new Error('Synthetic offline'))");
  await c.run('pendingCreate').catch(() => {});
  assert.equal(c.run('todoDay().draft'), '写下今天的计划');
  assert.equal(c.run('todoDay().adding'), false);
  const first = c.run('JSON.stringify(calls[0].options.body)');
  c.run(`api=async(path,options)=>{calls.push({path,options});return {...options.body,completed:false,version:1}}`);
  await c.run('submitTodo({form:syntheticTodoForm,data:todoData})');
  assert.equal(c.run('calls.length'), 2);
  assert.equal(c.run('JSON.stringify(calls[1].options.body)'), first);
  assert.equal(c.run('todoDay().items.length'), 1);
  assert.equal(c.run('todoDay().draft'), '');
  assert.equal(c.run('todoDay().adding'), false);
  assert.match(c.run('renderTodos()'), /已添加/, 'successful create has visible confirmation');
});

test('invalid input remains editable and does not send a create request', async () => {
  for (const text of ['   ', '😀'.repeat(251)]) {
    const c = client();
    prepareForm(c, {text});
    c.run('let writes=0;api=async()=>{writes++;return {}}');
    await c.run('submitTodo({form:syntheticTodoForm,data:todoData})');
    assert.equal(c.run('writes'), 0);
    assert.equal(c.run('todoDay().draft'), text);
    assert.equal(c.run('todoDay().adding'), false);
    assert.ok(c.run('todoDay().error'));
  }
});

test('late history reads cannot overwrite a new date or disclose the old user after a session reset', async () => {
  for (const switchSession of [false, true]) {
    const c = client();
    c.run(`paintTodos=()=>{};state.page='todos';state.todoDate='2026-10-22';
      let finishOld;api=()=>new Promise(resolve=>finishOld=resolve);let oldRead=loadTodos()`);
    if (switchSession) c.run("resetSessionIndexes();state.me={id:'second-user'}");
    c.run("state.todoDate='2026-10-23';runtime.renderVersion++");
    c.put('fresh', item('fresh', '2026-10-23'));
    c.run("api=async()=>({date:'2026-10-23',today:'2026-10-23',items:[fresh]})");
    await c.run('loadTodos()');
    c.put('obsolete', item('obsolete-private', '2026-10-22'));
    c.run("finishOld({date:'2026-10-22',today:'2026-10-23',items:[obsolete]})");
    await c.run('oldRead');
    assert.equal(c.run('todoDay().items[0].id'), 'fresh');
    assert.equal(c.run("todoDay('2026-10-22').items.length"), 0);
  }
});

test('late creates and errors from a signed-out session leave the next user draft and list untouched', async () => {
  for (const fail of [false, true]) {
    const c = client();
    prepareForm(c);
    c.run(`let finishOld,rejectOld;
      api=()=>new Promise((resolve,reject)=>{finishOld=resolve;rejectOld=reject});
      let oldCreate=submitTodo({form:syntheticTodoForm,data:todoData})`);
    c.run("resetSessionIndexes();state.me={id:'second-user'};todoDay().draft='下一位用户的输入'");
    c.put('oldResult', item('old-private', '2026-10-23'));
    c.run(fail ? "rejectOld(new Error('old private failure'))" : 'finishOld(oldResult)');
    await c.run('oldCreate').catch(() => {});
    assert.equal(c.run('todoDay().draft'), '下一位用户的输入');
    assert.equal(c.run('todoDay().items.length'), 0);
    assert.equal(c.run('todoDay().error'), '');
    assert.equal(c.run('todoDay().adding'), false);
  }
});

test('a completion conflict reloads the saved state and keeps the item available to retry', async () => {
  const c = client();
  c.put('original', item('complete-me', '2026-10-23'));
  c.put('latest', item('complete-me', '2026-10-23', {completed: true, version: 2}));
  c.put('checkbox', {dataset: {todoId: 'complete-me', date: '2026-10-23'}, checked: true, isConnected: true});
  c.run(`paintTodos=()=>{};todoDay().items=[original];todoDay().loaded=true;let calls=[];
    api=async(path,options={})=>{calls.push({path,options});
      if(options.method==='PATCH')throw Object.assign(new Error('Synthetic conflict'),{status:409,code:'VERSION_CONFLICT'});
      return {date:'2026-10-23',today:'2026-10-23',items:[latest]}}`);
  await c.run('toggleTodo(checkbox)').catch(() => {});
  assert.equal(c.run("calls.filter(call=>call.options.method==='PATCH').length"), 1);
  assert.equal(c.run('calls[0].options.body.version'), 1);
  assert.equal(c.run('todoDay().items[0].completed'), true);
  assert.equal(c.run('todoDay().items[0].version'), 2);
  assert.equal(c.run('todoDay().updates.size'), 0);
});

function setupNoteCompletion(c, extra = {}) {
  c.put('original', item('note-completion', '2026-10-23', {note:'已保存备注', ...extra}));
  c.put('editor', {dataset:{id:'note-completion', date:'2026-10-23'}, isContentEditable:true, textContent:'合成新备注'});
  c.put('checkbox', {dataset:{todoId:'note-completion', date:'2026-10-23'}, checked:true});
  c.run(`paintTodos=()=>{};loadTodoTemplates=async()=>{};loadDueTodos=async()=>{};
    state.todoDate=original.date;todoDay().items=[original];todoDay().loaded=true;
    openTodoNote({id:original.id,date:original.date});rememberNote(editor);
    let writes=[], noteReads=[], finishNote, rejectNote, savedRow=original;
    api=(path,options={})=>{
      if (!options.method) {noteReads.push({path, requireNetwork:options.requireNetwork});return Promise.resolve({items:[savedRow]});}
      writes.push({path,body:options.body});
      if(path.endsWith('/note')) return new Promise((resolve,reject)=>{
        finishNote=()=>{savedRow={...savedRow,note:options.body.note,version:savedRow.version+1};resolve(savedRow)};
        rejectNote=reject;
      });
      savedRow={...savedRow,completed:options.body.completed,version:savedRow.version+1};
      return Promise.resolve(savedRow);
    }`);
}

test('immediate completion waits for the blurred note, uses its acknowledged version and deduplicates clicks', async () => {
  const c = client();
  setupNoteCompletion(c);
  c.run(`todoPreferences().mode='hide';let noteWrite=commitTodoNote(editor);let completion=toggleTodo(checkbox)`);
  await c.run('toggleTodo(checkbox)');
  await Promise.resolve();
  assert.equal(c.run("writes.filter(write=>!write.path.endsWith('/note')).length"),0);
  assert.match(c.run('renderTodos()'),/合成新备注/);
  assert.equal(c.run('noteReads[0].requireNetwork'),true);
  c.run('finishNote()');
  await c.run('Promise.all([noteWrite,completion])');
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(writes.map(write=>write.body))')),[
    {note:'合成新备注', version:1}, {completed:true, version:2},
  ]);
  assert.equal(c.run('todoDay().items[0].note'),'合成新备注');
  assert.doesNotMatch(c.run('renderTodos()'),/恢复备注草稿/);
  // 刚勾完先留几秒，到点才收起来。
  assert.match(c.run('renderTodos()'),/data-todo-id="note-completion"/);
  c.elapse(5000);
  assert.doesNotMatch(c.run('renderTodos()'),/恢复备注草稿|data-todo-id="note-completion"/);
});

test('another device’s note survives completion and rereading keeps the local draft available', async () => {
  const c = client();
  setupNoteCompletion(c);
  c.run("savedRow={...original,note:'另一设备已保存',version:2};let completion=toggleTodo(checkbox)");
  await c.run('completion');
  assert.equal(c.run('writes.length'),0);
  assert.match(c.run('renderTodos()'),/合成新备注/);
  assert.match(c.run('renderTodos()'),/另一设备已保存/);
  await c.run('loadTodos()');
  await c.run('commitTodoNote(editor)');
  assert.equal(c.run('writes.length'),0);
  assert.equal(c.run('savedRow.note'),'另一设备已保存');
  assert.match(c.run('renderTodos()'),/合成新备注/);
});

test('a failed note save keeps the draft through a page reload and separates accounts', async () => {
  const draftStorage = new Map(), c = client({draftStorage});
  setupNoteCompletion(c);
  c.run('let noteWrite=commitTodoNote(editor)');
  while (!c.run('Boolean(rejectNote)')) await Promise.resolve();
  c.run("rejectNote(new Error('合成网络故障'))");
  await c.run('noteWrite');
  assert.match(c.run('renderTodos()'),/合成新备注/);
  const reopened = client({draftStorage});
  reopened.put('serverRow',item('note-completion','2026-10-23',{note:'已保存备注',completed:true}));
  reopened.run("paintTodos=()=>{};todoPreferences().mode='hide';todoDay().items=[serverRow];todoDay().loaded=true");
  assert.match(reopened.run('renderTodos()'),/恢复备注草稿/);
  reopened.run("openTodoNote({id:serverRow.id,date:serverRow.date})");
  assert.match(reopened.run('renderTodos()'),/合成新备注/);
  reopened.run("state.me={id:'different-synthetic-user'};todoDay().items=[serverRow]");
  assert.doesNotMatch(reopened.run('renderTodos()'),/合成新备注|恢复备注草稿/);
});

test('a busy same-item queue and manual or timed rereads leave the note draft recoverable', async () => {
  const c = client();
  setupNoteCompletion(c);
  c.run(`let pendingQueue=true, polls=0;
    getOfflineRuntime=()=>({state:{},todoSettled:async()=>{polls++;return !pendingQueue},sync:async()=>{}});
    const liveWrite=setTimeout;setTimeout=(callback,delay)=>delay===250?queueMicrotask(callback):liveWrite(callback,delay);
    let completion=toggleTodo(checkbox)`);
  await c.run('completion');
  assert.equal(c.run('polls'),24);
  assert.equal(c.run('writes.length'),0);
  assert.match(c.run('renderTodos()'),/这项待办上一步还在同步，请等几秒再点一次。/);
  assert.match(c.run('renderTodos()'),/重新读取/);
  c.run('refreshTodos()');
  while (c.run('todoDay().loading')) await Promise.resolve();
  assert.match(c.run('renderTodos()'),/合成新备注/);
  const manualReads = c.run('noteReads.length');
  await c.refreshTimer();
  assert.equal(c.run('noteReads.length'),manualReads);
  assert.equal(c.run('writes.length'),0);
  c.run("todoDay().noteEdit=null;savedRow={...savedRow,completed:true,version:2};todoPreferences().mode='hide'");
  await c.refreshTimer();
  assert.equal(c.run('noteReads.length'),manualReads+1);
  assert.equal(c.run('todoDay().items[0].completed'),true);
  assert.match(c.run('renderTodos()'),/恢复备注草稿/);
  c.run("openTodoNote({id:original.id,date:original.date});pendingQueue=false;let retry=commitTodoNote(editor,{retry:true})");
  while (!c.run('Boolean(finishNote)')) await Promise.resolve();
  c.run('finishNote()');
  await c.run('retry');
  assert.equal(c.run('savedRow.note'),'合成新备注');
  assert.doesNotMatch(c.run('renderTodos()'),/恢复备注草稿/);
});

test('a newer edit made during a note save is retained and leaves completion untouched', async () => {
  const c = client();
  setupNoteCompletion(c);
  c.run('let firstSave=commitTodoNote(editor);let completion=toggleTodo(checkbox)');
  while (!c.run('Boolean(finishNote)')) await Promise.resolve();
  c.run("editor.textContent='保存过程中继续输入';rememberNote(editor);finishNote()");
  await c.run('Promise.all([firstSave,completion])');
  assert.equal(c.run('writes.length'),1);
  assert.equal(c.run('savedRow.note'),'合成新备注');
  assert.equal(c.run('savedRow.completed'),false);
  assert.match(c.run('renderTodos()'),/保存过程中继续输入/);
});

test('a stale pre-write read is refreshed before replacing the successfully added item', async () => {
  const c = client();
  prepareForm(c);
  // Avoid `let staleRead` — the frontend bundle already binds function staleRead.
  c.run(`let getCount=0,finishRead,created;
    api=(path,options={})=>{
      if(path==='/todo-templates'||String(path).startsWith('/todo-templates?')||path==='/unscheduled-todos')return Promise.resolve({items:[]});
      if(options.method==='POST'){created={...options.body,completed:false,version:1};return Promise.resolve(created)}
      if(++getCount===1)return new Promise(resolve=>finishRead=resolve);
      return Promise.resolve({date:'2026-10-23',today:'2026-10-23',items:[created]})};
    var staleTodosRead=loadTodos()`);
  await c.run('submitTodo({form:syntheticTodoForm,data:todoData})');
  c.run("finishRead({date:'2026-10-23',today:'2026-10-23',items:[]})");
  await c.run('staleTodosRead');
  assert.equal(c.run('getCount'), 2);
  assert.equal(c.run('todoDay().items.length'), 1);
  assert.equal(c.run('todoDay().items[0].text'), '写下今天的计划');
  assert.equal(c.run('todoDay().loading'), false);
});

test('pending completion requests cannot be duplicated and can be undone after saving', async () => {
  const c = client();
  c.put('original', item('check-once', '2026-10-23'));
  c.put('checkbox', {dataset: {todoId: 'check-once', date: '2026-10-23'}, checked: true});
  c.run(`paintTodos=()=>{};todoDay().items=[original];let calls=[],finishPatch;
    api=(path,options)=>{calls.push({path,options});return new Promise(resolve=>finishPatch=resolve)};
    let firstPatch=toggleTodo(checkbox)`);
  await c.run('toggleTodo(checkbox)');
  assert.equal(c.run('calls.length'), 1);
  c.run('finishPatch({...original,completed:true,version:2})');
  await c.run('firstPatch');
  assert.equal(c.run('todoDay().items[0].completed'), true);
  c.run(`checkbox.checked=false;
    api=async(path,options)=>{calls.push({path,options});return {...original,completed:false,version:3}}`);
  await c.run('toggleTodo(checkbox)');
  assert.equal(c.run('calls[1].options.body.version'), 2);
  assert.equal(c.run('calls[1].options.body.completed'), false);
  assert.equal(c.run('todoDay().items[0].completed'), false);
  assert.doesNotMatch(c.run('todoStatus(todoDay())'), /已保存/, 'routine completion does not add a save banner');
});

test('completion and undo respond before the network and roll back to saved state after a failure', async () => {
  for (const saved of [false, true]) {
    const c = client();
    c.put('original', item('instant-feedback', '2026-10-23', {completed: saved, version: 4}));
    c.put('checkbox', {dataset: {todoId: 'instant-feedback', date: '2026-10-23'}, checked: !saved});
    c.run(`paintTodos=()=>{};todoDay().items=[original];todoDay().loaded=true;let calls=[],rejectPatch;
      api=(path,options)=>{calls.push({path,options});return new Promise((_,reject)=>rejectPatch=reject)};
      let pendingPatch=toggleTodo(checkbox)`);
    const pending = c.run('renderTodos()');
    assert.equal(/class="daily-todo-row[^\"]*\bis-complete\b/.test(pending), !saved, 'strike state changes before response');
    assert.equal(/\bchecked(?:\s|>)/.test(pending), !saved, 'checkbox changes before response');
    assert.doesNotMatch(pending, /保存中/, "fast pending updates do not flash duplicate saving text");
    assert.equal(c.run('todoDay().items[0].completed'), saved, 'persisted state remains the rollback source');
    c.run(`checkbox.checked=${saved}`);
    await c.run('toggleTodo(checkbox)');
    assert.equal(c.run('calls.length'), 1, 'repeated pending click does not send a second write');
    assert.equal(c.run('checkbox.checked'), !saved, 'repeated pending click keeps the requested visual state');
    assert.equal(c.run('calls[0].options.body.version'), 4);
    assert.equal(c.run('calls[0].options.body.completed'), !saved);
    c.run("rejectPatch(new Error('Synthetic save failure'))");
    await c.run('pendingPatch');
    const failed = c.run('renderTodos()');
    assert.equal(/class="daily-todo-row[^\"]*\bis-complete\b/.test(failed), saved);
    assert.equal(/\bchecked(?:\s|>)/.test(failed), saved);
    assert.match(failed, /Synthetic save failure/);
    assert.equal(c.run('todoDay().items[0].version'), 4);
    assert.equal(c.run('todoDay().updates.size'), 0);
    assert.equal(c.run('calls.length'), 1, 'failure does not replay the write');
  }
});

test('one failed row remains visibly failed when another concurrent completion succeeds', async () => {
  const c = client();
  c.put('first', item('failed-row', '2026-10-23'));
  c.put('second', item('saved-row', '2026-10-23'));
  c.run(`paintTodos=()=>{};todoDay().items=[first,second];todoDay().loaded=true;
    let rejectFirst,finishSecond;
    api=(path)=>path.endsWith('failed-row')?new Promise((_,reject)=>rejectFirst=reject):new Promise(resolve=>finishSecond=resolve);
    let firstWrite=toggleTodo({dataset:{todoId:first.id,date:first.date},checked:true});
    let secondWrite=toggleTodo({dataset:{todoId:second.id,date:second.date},checked:true});
    rejectFirst(new Error('First row failed'))`);
  await c.run('firstWrite');
  assert.equal(c.run('todoDay().updates.size'), 1);
  c.run('finishSecond({...second,completed:true,version:2})');
  await c.run('secondWrite');
  assert.equal(c.run('todoDay().items[0].completed'), false);
  assert.equal(c.run('todoDay().items[1].completed'), true);
  assert.match(c.run('renderTodos()'), /First row failed/);
  assert.doesNotMatch(c.run('todoStatus(todoDay())'), /已保存/);
});

test('late template reads and writes cannot replace the next session private list or draft', async () => {
  for (const kind of ['read', 'create', 'failure']) {
    const c = client();
    c.run(`paintTodoTemplates=()=>{};templateState().draft='old private draft';let finish,reject;
      api=()=>new Promise((resolve,fail)=>{finish=resolve;reject=fail})`);
    c.run(kind === 'read' ? 'let oldOperation=loadTodoTemplates()' :
      "let oldOperation=submitTodoTemplateForm({data:{text:'old private draft'}})");
    c.run("resetSessionIndexes();state.me={id:'new-template-owner'};templateState().draft='new private draft'");
    c.run(kind === 'failure' ? "reject(new Error('old private error'))" :
      kind === 'read' ? "finish({items:[{id:'old-private-template',text:'private'}]})" :
      "finish({id:'old-private-template',text:'private',version:1})");
    await c.run('oldOperation');
    assert.equal(c.run('templateState().draft'), 'new private draft', kind);
    assert.equal(c.run('templateState().items.length'), 0, kind);
    assert.equal(c.run('templateState().error'), '', kind);
    assert.equal(c.run('templateState().adding'), false, kind);
  }
});

test('a template conflict cannot update another edit target or a new session after its follow-up read', async () => {
  for (const switchSession of [false, true]) {
    const c = client();
    c.run(`paintTodoTemplates=()=>{};
      templateState().items=[{id:'template-a',text:'A',version:1},{id:'template-b',text:'B',version:1}];
      editTodoTemplate('template-a');let rejectWrite,finishRead;
      api=(_path,options={})=>options.method==='PATCH'?new Promise((_,reject)=>rejectWrite=reject):new Promise(resolve=>finishRead=resolve);
      let failedWrite=writeTodoTemplate('template-a','Updated A');
      editTodoTemplate('template-b');templateState().editDraft='My unchanged B draft';
      rejectWrite(Object.assign(new Error('Synthetic version conflict'),{status:409,code:'VERSION_CONFLICT'}))`);
    await Promise.resolve();
    assert.equal(c.run('typeof finishRead'), 'function');
    if (switchSession) c.run(`resetSessionIndexes();state.me={id:'new-owner-after-conflict'};
      templateState().items=[{id:'template-b',text:'Private B',version:1}];
      editTodoTemplate('template-b');templateState().editDraft='New owner draft'`);
    c.run("finishRead({items:[{id:'template-a',text:'Remote A',version:2},{id:'template-b',text:'Remote B',version:2}]})");
    await c.run('failedWrite');
    assert.equal(c.run('templateState().editing.id'), 'template-b');
    assert.equal(c.run('templateState().editing.version'), 1, 'a different editor keeps its original CAS version');
    assert.equal(c.run('templateState().editDraft'), switchSession ? 'New owner draft' : 'My unchanged B draft');
    if (switchSession) {
      assert.equal(c.run('templateState().items[0].text'), 'Private B');
      assert.equal(c.run('templateState().error'), '');
    }
  }
});

test('daily plans and content review render independently', async () => {
  const c = client();
  c.run(`state.page='todos';paintTodos=()=>{};let testApiReads=[];
    api=async path=>{testApiReads.push(path);return {date:'2026-10-23',today:'2026-10-23',items:[]}}`);
  await c.run('renderPage()');
  assert.match(c.nodes.get('#page-content').innerHTML, /id="todo-form"/);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(testApiReads)')), ['/todo-templates','/unscheduled-todos','/todos?date=2026-10-23']);
  c.run(`state.page='review';testApiReads=[];
    api=async path=>{testApiReads.push(path);return {items:[]}}`);
  await c.run('renderPage()');
  assert.match(c.nodes.get('#page-content').innerHTML, /id="content-review"|内容复盘/);
  assert.doesNotMatch(c.nodes.get('#page-content').innerHTML, /todo-form|daily-todos/);
  assert.equal(c.run("testApiReads.some(path=>path.startsWith('/todos'))"), false);
});

test('midnight timer and returning-tab events switch today automatically without moving yesterday items', async () => {
  for (const trigger of ['timer', 'focus', 'visibilitychange']) {
    const c = client({now: '2026-10-23T15:59:59Z'});
    c.put('yesterday', item('yesterday', '2026-10-23'));
    c.run(`paintTodos=()=>{};todoDay().items=[yesterday];let testApiReads=[];
      api=async path=>{testApiReads.push(path);return {date:'2026-10-24',today:'2026-10-24',items:[]}}`);
    c.setNow('2026-10-23T16:00:01Z');
    if (trigger === 'timer') c.timers.values().next().value();
    else if (trigger === 'focus') c.windowEvents.get('focus')();
    else await c.dispatch('visibilitychange', {});
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(c.run('todoDate()'), '2026-10-24', trigger);
    assert.equal(c.run("testApiReads.find(path=>path.startsWith('/todos?'))"), '/todos?date=2026-10-24', trigger);
    assert.equal(c.run('todoDay().items.length'), 0, trigger);
    assert.equal(c.run("todoDay('2026-10-23').items[0].id"), 'yesterday', trigger);
  }
});

test('list updates preserve input and caret while pinned-day labels follow Beijing midnight', () => {
  const c = client(), slots = new Map();
  const input = {value: '正在输入计划', selectionStart: 3, selectionEnd: 3, readOnly: false, placeholder: '今天想完成什么？'};
  const label = {textContent: '今天想完成什么？'};
  const button = {disabled: false, textContent: '添加', setAttribute() {}};
  for (const id of ['todo-caption', 'todo-status', 'todo-items', 'todo-feedback']) slots.set('#' + id, {innerHTML: ''});
  slots.set('#todo-text', input);
  slots.set('label[for="todo-text"]', label);
  slots.set('button[type=submit]', button);
  const root = {setAttribute() {}, querySelectorAll:()=>[], dataset: {date: '2026-10-23'}, querySelector: selector => slots.get(selector) || null};
  Object.defineProperty(root, 'outerHTML', {set() {assert.fail('same-day refresh must retain the existing form');}});
  c.nodes.set('#daily-todos', root);
  c.put('syntheticInput', input);
  c.run("document.activeElement=syntheticInput;todoDay().draft='正在输入计划';todoDay().loaded=true;paintTodos()");
  assert.equal(c.run('document.activeElement===syntheticInput'), true);
  assert.equal(input.value, '正在输入计划');
  assert.equal(input.selectionStart, 3);
  assert.equal(input.selectionEnd, 3);
  c.run("state.todoDate='2026-10-23'");
  c.setNow('2026-10-23T16:00:00Z');
  c.run('syncTodoDay();paintTodos()');
  assert.equal(c.run('todoDate()'), '2026-10-23');
  assert.equal(input.placeholder, '这一天的计划');
  assert.equal(label.textContent, '这一天的计划');
  assert.equal(c.run('document.activeElement===syntheticInput'), true);
  assert.equal(input.value, '正在输入计划');
  assert.equal(input.selectionStart, 3);
  assert.equal(input.selectionEnd, 3);
});

test('saving a task does not recreate an active history date control', () => {
  const c = client(), slots = new Map(), dateInput = {value: '2026-10-22', dataset: {}};
  const heading = {};
  Object.defineProperty(heading, 'innerHTML', {set() {assert.fail('caption updates must retain the date input');}});
  slots.set('#todo-heading', heading);
  slots.set('#todo-date', dateInput);
  for (const id of ['todo-caption', 'todo-status', 'todo-items', 'todo-feedback']) slots.set('#' + id, {innerHTML: ''});
  const root = {setAttribute() {}, querySelectorAll:()=>[], dataset: {date: '2026-10-22'}, querySelector: selector => slots.get(selector) || null};
  Object.defineProperty(root, 'outerHTML', {set() {assert.fail('same-date save must retain the date controls');}});
  c.nodes.set('#daily-todos', root);
  c.put('syntheticDateInput', dateInput);
  c.put('completedTask', item('completed-history', '2026-10-22', {completed: true}));
  c.run("state.page='todos';state.todoDate='2026-10-22';document.activeElement=syntheticDateInput;todoDay().items=[completedTask];paintTodos()");
  assert.equal(c.run('document.activeElement===syntheticDateInput'), true);
  assert.equal(dateInput.value, '2026-10-22');
  assert.match(slots.get('#todo-items').innerHTML, /is-complete/, 'row still updates without replacing the date control');
});

test('repeated canonical navigation retains history, legacy reviews resolves to review, and explicit actions refresh', () => {
  for (const page of ['review', 'todos', 'notes', 'settings']) {
    const c = client({search: `?page=${page}&tab=todo`, mobile: true});
    c.run('readRoute();updateRoute();let rendered=0;renderShell=()=>{rendered++}');
    const length = c.historyLength;
    c.run(`navigateLink(${JSON.stringify(page)})`);
    assert.equal(c.historyLength, length, page);
    assert.equal(c.run('rendered'), 0, page);
    assert.equal(c.run('state.page'), page);
  }
  const legacy=client({search:'?page=reviews',mobile:true});
  legacy.run('readRoute();updateRoute();let rendered=0;renderShell=()=>{rendered++}');
  assert.equal(legacy.run('state.page'),'review');
  assert.equal(new URL(legacy.location.href).searchParams.get('page'),'review');
  const length=legacy.historyLength;
  legacy.run("navigateLink('review')");
  assert.equal(legacy.historyLength,length);
  assert.equal(legacy.run('rendered'),0);
  legacy.run("navigate('reviews')");
  assert.equal(legacy.run('state.page'),'review');
  assert.equal(new URL(legacy.location.href).searchParams.get('page'),'review');
  // 同一页再打开一次照样重画，但不多记一步历史。
  assert.equal(legacy.historyLength,length);
  assert.equal(legacy.run('rendered'),1);
});

test('daily-plan navigation returns historical dates to today and settings navigation returns to todo', () => {
  for (const [search, page, check] of [
    ['?page=todos&date=2026-10-22', 'todos', "state.todoDate===''&&todoDate()==='2026-10-23'"],
    ['?page=settings&tab=keys', 'settings', "state.settingsTab==='todo'"],
  ]) {
    const c = client({search, mobile: true});
    c.run('readRoute();updateRoute();let rendered=0;renderShell=()=>{rendered++}');
    c.run(`navigateLink(${JSON.stringify(page)})`);
    assert.equal(c.run(check), true, search);
    assert.equal(c.run('rendered'), 1, search);
    assert.equal(c.historyLength, 1, 'going to the main view of the same page does not add a step: ' + search);
  }
});

test('navigation reuses the shell within one session and rebuilds it after the user or session changes', () => {
  for (const change of ['session', 'user']) {
    const c = client(), links = ['review', 'todos'].map(page => ({
      dataset: {nav: page}, active: false,
      classList: {toggle(_name, current) {this.current = current;}},
      setAttribute(name, value) {this[name] = value;}, removeAttribute(name) {delete this[name];},
    }));
    const shellClasses = new Set(['menu-open']);
    const back = {hidden:null};
    const shell = {
      querySelector: selector => selector === '.mobile-bar .site-back' ? back : null,
      dataset: {session: '0', user: 'synthetic-todo-user'},
      classList: {
        contains(name) {return shellClasses.has(name);},
        toggle(name, force = !shellClasses.has(name)) {
          if (force) shellClasses.add(name);else shellClasses.delete(name);
          return force;
        },
      }, querySelectorAll: () => links,
    };
    const main = {innerHTML: ''};
    c.nodes.set('.shell', shell);
    c.nodes.set('#main', main);
    let appWrites = 0, appHTML = '';
    Object.defineProperty(c.nodes.get('#app'), 'innerHTML', {
      get() {return appHTML;}, set(value) {appWrites++;appHTML = value;},
    });
    c.location.href = 'http://localhost/?page=todos';
    c.run("firstPage='todos';state.page='todos';let renders=0;renderPage=()=>{renders++};renderShell()");
    assert.equal(appWrites, 0, change);
    assert.equal(back.hidden, true, 'hide the back button on the home page, where back leaves');
    c.location.href = 'http://localhost/?page=todos&todo_panel=history';
    c.run("renderShell()");
    assert.equal(back.hidden, false, 'show the back button whenever back has somewhere to go');
    assert.equal(appWrites, 0, 'the existing header was updated without replacing the shell');
    assert.equal(shell.classList.contains('menu-open'), false, 'shell reuse also closes the real navigation menu state');
    assert.match(main.innerHTML, /id="page-content"/);
    assert.equal(links[0].classList.current, false);
    assert.equal(links[1].classList.current, true);
    assert.equal(links[1]['aria-current'], 'page');
    c.run(change === 'session' ? 'runtime.sessionEpoch++' : "state.me={id:'other-user',username:'Other user'}");
    c.run('renderShell()');
    assert.equal(appWrites, 1, change);
    assert.equal(c.run('renders'), 3);
    assert.match(appHTML, change === 'session' ? /data-session="1"/ : /data-user="other-user"/);
  }
});

test('hidden completion reacts immediately and a failed save restores the row without replay', async () => {
  const c = client();
  c.put('original', item('hide-failure', '2026-10-23'));
  c.run(`paintTodos=()=>{};todoDay().items=[original];todoDay().loaded=true;receiveTodoPreferences('hide',2);
    let calls=0,rejectSave;api=()=>{calls++;return new Promise((_,reject)=>rejectSave=reject)};
    let save=toggleTodo({dataset:{todoId:original.id,date:original.date},checked:true})`);
  // 先划线留着、带「撤销」，不是一点就没了。
  assert.match(c.run('renderTodos()'), /is-complete is-leaving" data-id="hide-failure"/);
  assert.match(c.run('renderTodos()'), /todo-linger-undo" for="todo-check-hide-failure"[^>]*>撤销</);
  assert.doesNotMatch(c.run('renderTodos()'), /保存中/);
  c.run("rejectSave(new Error('Synthetic completion failed'))");
  await c.run('save');
  assert.match(c.run('renderTodos()'), /data-todo-id="hide-failure"/);
  assert.doesNotMatch(c.run('renderTodos()'), /is-leaving|撤销/, '没存上就回到没做完的样子');
  assert.match(c.run('renderTodos()'), /Synthetic completion failed/);
  assert.equal(c.run('todoDay().items[0].completed'), false);
  assert.equal(c.run('calls'), 1);
});

test('display preference writes are single-submit, optimistic, reversible and independent of todo writes', async () => {
  const c = client();
  c.put('done', item('completed-mode', '2026-10-23', {completed:true}));
  c.run(`paintTodos=()=>{};todoDay().items=[done];receiveTodoPreferences('strike',0);
    let calls=[],rejectSave;api=(path,options)=>{calls.push({path,options});return new Promise((_,reject)=>rejectSave=reject)};
    let save=changeTodoCompletedMode('hide')`);
  await c.run("changeTodoCompletedMode('hide')");
  assert.doesNotMatch(c.run('renderTodos()'), /data-todo-id="completed-mode"/);
  assert.equal(c.run('calls.length'), 1);
  assert.equal(c.run('calls[0].path'), '/todo-preferences');
  assert.equal(c.run('calls[0].options.body.version'), 0);
  c.run("rejectSave(new Error('Synthetic mode save failed'))");
  await c.run('save');
  assert.equal(c.run('todoCompletedMode()'), 'strike');
  assert.match(c.run('renderTodos()'), /data-todo-id="completed-mode"/);
  assert.match(c.run('renderTodos()'), /Synthetic mode save failed/);
  assert.equal(c.run('todoDay().items[0].version'), 1);
  c.run("api=async(path,options)=>{calls.push({path,options});return {completed_mode:'hide',version:1}}");
  await c.run("changeTodoCompletedMode('hide')");
  c.run("receiveTodoPreferences('strike',0)");
  assert.equal(c.run('todoCompletedMode()'), 'hide', 'old list reads cannot undo a saved preference');
  assert.equal(c.run('calls.every(call=>call.path===\"/todo-preferences\")'), true);
});

test('late preference success or conflict reload cannot change the next signed-in user', async () => {
  for (const conflict of [false,true]) {
    const c = client();
    c.run(`paintTodos=()=>{};receiveTodoPreferences('strike',1);let finish,reject;
      api=(_path,options)=>options?new Promise((resolve,fail)=>{finish=resolve;reject=fail}):new Promise(resolve=>finish=resolve);
      let save=changeTodoCompletedMode('hide')`);
    if (conflict) {
      c.run("reject(Object.assign(new Error('conflict'),{status:409}))");
      await Promise.resolve();
    }
    c.run("resetSessionIndexes();state.me={id:'new-mode-owner'};receiveTodoPreferences('strike',7);finish({completed_mode:'hide',version:2})");
    await c.run('save');
    assert.equal(c.run('todoCompletedMode()'), 'strike');
    assert.equal(c.run('todoPreferences().version'), 7);
    assert.equal(c.run('todoPreferences().error'), '');
  }
});

test('soft deletion is optimistic and single-submit, failure restores the row, and undo respects the completion filter', async () => {
  const c = client();
  c.put('original', item('recover-me', '2026-10-23', {completed:true}));
  c.run(`paintTodos=()=>{};todoDay().items=[original];todoDay().loaded=true;receiveTodoPreferences('strike',0);
    let calls=[],rejectDelete;api=(path,options)=>{calls.push({path,options});return new Promise((_,reject)=>rejectDelete=reject)};
    let __todoFixtureDeletion=deleteTodo({id:original.id,date:original.date})`);
  await c.run('deleteTodo({id:original.id,date:original.date})');
  assert.doesNotMatch(c.run('renderTodos()'), /data-todo-id="recover-me"/);
  assert.match(c.run('renderTodos()'), /删除中/);
  assert.equal(c.run('calls.length'), 1);
  c.run("rejectDelete(new Error('Synthetic delete failed'))");
  await c.run('__todoFixtureDeletion');
  assert.match(c.run('renderTodos()'), /data-todo-id="recover-me"/);
  assert.match(c.run('renderTodos()'), /Synthetic delete failed/);
  c.run(`api=async(path,options)=>{calls.push({path,options});return {...original,deleted_at:'2026-10-23T09:00:00Z',version:2}}`);
  await c.run('deleteTodo({id:original.id,date:original.date})');
  assert.match(c.run('renderTodoUndo(todoDay())'), /撤销/);
  c.run(`receiveTodoPreferences('hide',1);let finishRestore;
    api=(path,options)=>{calls.push({path,options});return new Promise(resolve=>finishRestore=resolve)};
    let restoration=restoreTodo({id:original.id,date:original.date})`);
  await c.run('restoreTodo({id:original.id,date:original.date})');
  assert.equal(c.run('calls.length'), 3);
  assert.equal(c.run('calls[2].options.body.version'), 2);
  assert.doesNotMatch(c.run('renderTodos()'), /data-todo-id="recover-me"/);
  c.run('finishRestore({...original,deleted_at:null,version:3})');
  await c.run('restoration');
  assert.equal(c.run('todoDay().removals.size'), 0);
  assert.equal(c.run('todoDay().items[0].completed'), true);
  c.run("receiveTodoPreferences('strike',2)");
  assert.match(c.run('renderTodos()'), /data-todo-id="recover-me"/);
  assert.match(c.run('renderTodos()'), /is-complete/);
});

test('late delete results and failures cannot leak into another owner or a different date', async () => {
  for (const fail of [false,true]) {
    const c = client();
    c.put('original', item('private-removal', '2026-10-23'));
    c.run(`paintTodos=()=>{};todoDay().items=[original];let finish,reject;
      api=()=>new Promise((resolve,failed)=>{finish=resolve;reject=failed});
      let __todoFixtureDeletion=deleteTodo({id:original.id,date:original.date});
      resetSessionIndexes();state.me={id:'new-delete-owner'};state.todoDate='2026-10-24';todoDay().draft='Keep new draft'`);
    c.run(fail?"reject(new Error('old private deletion error'))":"finish({...original,deleted_at:'2026-10-23T09:00:00Z',version:2})");
    await c.run('__todoFixtureDeletion');
    assert.equal(c.run('todoDay().items.length'),0);
    assert.equal(c.run('todoDay().removals.size'),0);
    assert.equal(c.run('todoDay().error'),'');
    assert.equal(c.run('todoDay().draft'),'Keep new draft');
  }
});

test('adding a common template from a row retains its request identity after failure and blocks repeated clicks', async () => {
  const c = client();
  c.put('original', item('promote-me', '2026-10-23'));
  c.run(`paintTodos=()=>{};todoDay().items=[original];let calls=[],rejectLink;
    api=(path,options)=>{calls.push({path,options});return new Promise((_,reject)=>rejectLink=reject)};
    let promotion=changeTodoTemplate({id:original.id,date:original.date})`);
  await c.run('changeTodoTemplate({id:original.id,date:original.date})');
  assert.equal(c.run('calls.length'),1);
  const request=c.run('JSON.stringify(calls[0].options.body)');
  c.run("rejectLink(new Error('Synthetic template link failed'))");
  await c.run('promotion');
  c.run(`api=async(path,options)=>{if(path==='/todo-templates')return {items:templateState().items};calls.push({path,options});return {
    todo:{...original,version:2,template_id:options.body.template_id,template_active:true,template_version:1},
    template:{id:options.body.template_id,text:original.text,version:1}}}`);
  await c.run('changeTodoTemplate({id:original.id,date:original.date})');
  assert.equal(c.run('JSON.stringify(calls[1].options.body)'),request);
  assert.equal(c.run('todoDay().items[0].template_id===templateState().items[0].id'),true);
  assert.equal(c.run('todoDay().templateWrites.size'),0);
  assert.match(c.run('renderTodos()'),/已添加为常用/);
});

test('delete and restore conflicts refresh open common counters after reading the saved row', async () => {
  for (const operation of ['delete','restore']) {
    const c=client();
    c.put('original',item('counter-conflict','2026-10-23',{completed:true,template_id:'stable-common'}));
    c.run(`paintTodos=()=>{};todoDay().items=[original];let calls=[];
      api=async(path,options={})=>{calls.push(path);if(options.method)throw Object.assign(new Error('conflict'),{status:409});
        return {date:original.date,today:original.date,items:[{...original,completed:false,version:3}]}};
      refreshOpenTodoTemplates=()=>{calls.push('refresh-common')}`);
    if(operation==='restore')c.run(`todoDay().items=[];todoDay().removals.set(original.id,
      {item:{...original,deleted_at:'2026-10-23T09:00:00Z',version:2},phase:'ready',timer:null})`);
    await c.run(`${operation==='delete'?'deleteTodo':'restoreTodo'}({id:original.id,date:original.date})`);
    assert.equal(c.run('calls.at(-1)'),'refresh-common',operation);
    assert.equal(c.run('todoDay().items[0].completed'),false,operation);
    assert.equal(c.run('calls.filter(path=>path===\"refresh-common\").length'),1,operation);
  }
});

test('compact phone calendar keeps repeated month/week date navigation and day drafts intact', () => {
  const c=client({search:'?page=todos&date=2026-12-31&todo_panel=history',mobile:true});
  c.run("readRoute();todoDay().draft='未提交的日计划';loadTodos=()=>{};paintTodos=()=>{}");
  for(let i=0;i<4;i++) {
    c.run("todosState.calendarView='week';moveTodoMonth(1)");
    assert.equal(c.run('todoDate()'),'2027-01-07');
    assert.match(c.run('todoCalendar(todoDate())'),/data-date="2027-01-07"[^>]*aria-pressed="true"/);
    c.run('moveTodoMonth(-1)');
    assert.equal(c.run('todoDate()'),'2026-12-31');
    assert.equal(c.run('todoDay().draft'),'未提交的日计划');
    c.run("todosState.calendarView='month';moveTodoMonth(1)");
    assert.equal(c.run('todosState.calendarMonth'),'2027-01');
    assert.equal(c.run('todoDate()'),'2026-12-31');
    c.run('moveTodoMonth(-1)');
    assert.equal((c.run('todoCalendar(todoDate())').match(/data-action="todo-calendar-date"/g)||[]).length,31);
  }
  c.run('selectTodoDate(bjtDate())');
  assert.match(c.run('todoCalendar(todoDate())'),/aria-current="date"/);
  assert.equal(c.run('todoDate()'),'2026-10-23');
  assert.equal(c.run("todoDay('2026-12-31').draft"),'未提交的日计划');
});

test('隐藏已完成：刚勾的那条几秒内点撤销就回来，到点了才收起；划线显示时不多出撤销', async () => {
  const c = client();
  c.put('original', item('linger', '2026-10-23'));
  c.run(`paintTodos=()=>{};todoDay().items=[original];todoDay().loaded=true;receiveTodoPreferences('hide',2);let writes=[];
    api=async(path,options)=>{writes.push(options.body);return {...todoDay().items[0],completed:options.body.completed,version:options.body.version+1}};
    const tickRow=checked=>toggleTodo({dataset:{todoId:original.id,date:original.date},checked})`);
  await c.run('tickRow(true)');
  assert.match(c.run('renderTodos()'), /is-leaving/);
  await c.run('tickRow(false)');
  assert.match(c.run('renderTodos()'), /data-id="linger"/); assert.doesNotMatch(c.run('renderTodos()'), /is-leaving|is-complete/);
  c.elapse(5000);
  assert.match(c.run('renderTodos()'), /data-id="linger"/, '撤销以后，原来的定时不会再把它收起来');
  await c.run('tickRow(true)'); c.elapse(5000);
  assert.doesNotMatch(c.run('renderTodos()'), /data-id="linger"/);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(writes)')), [{completed:true,version:1},{completed:false,version:2},{completed:true,version:3}]);
  c.run("receiveTodoPreferences('strike',3)");
  assert.match(c.run('renderTodos()'), /is-complete" data-id="linger"/); assert.doesNotMatch(c.run('renderTodos()'), /todo-linger-undo/);
});

test('勾掉的那条收起来时，焦点挪到挨着的一条，页面不滚动，也不去碰输入框', () => {
  const c = client(), focused = [];
  const box = id => ({dataset:{todoId:id}, focus: options => focused.push([id, options])});
  c.put('fakeRoot', {querySelector: selector => { const id = /data-todo-id="([^"]+)"/.exec(selector)?.[1];
    return id && id !== 'b' ? box(id) : selector === '[data-todo-id]' ? box('a') : null; }});
  c.run("refocusTodoRow(fakeRoot,'b',null,['a','b','c'])");
  assert.equal(focused[0][0], 'c'); assert.equal(focused[0][1].preventScroll, true);
  c.run("refocusTodoRow(fakeRoot,'b',null,['a','b'])"); assert.equal(focused[1][0], 'a');
  c.run("refocusTodoRow(fakeRoot,null,null,[])"); assert.equal(focused.length, 2, '原来没有焦点就不动');
  assert.doesNotMatch(c.run('refocusTodoRow.toString()'), /todo-text/);
});

// 一个假网站：按日期的和未来的待办，都带版本核对。fail 里写上哪一步要出错。
function todoSite(c, rows) {
  c.put('siteRows', new Map(rows.map(row => [row.id, {...row}])));
  c.put('siteFuture', new Map()); c.put('siteCalls', []); c.put('siteFail', {});
  c.run(`paintTodos=()=>{};loadTodoTemplates=async()=>{};loadDueTodos=async()=>{};refreshFutureTodos=()=>{};
    const siteError=(status,message)=>Object.assign(new Error(message),{status});
    api=async(path,options={})=>{
      const method=options.method||'GET',body=options.body||{};siteCalls.push(method+' '+path);
      const table=path.startsWith('/unscheduled-todos')?siteFuture:siteRows;
      for(const [key,error] of Object.entries(siteFail))if((method+' '+path).startsWith(key)){if(error.after)error.after();throw error.error||error;}
      if(method==='GET'&&path.startsWith('/todos?date=')){const date=path.split('=')[1];return {items:[...siteRows.values()].filter(row=>row.date===date&&!row.deleted_at)};}
      if(method==='GET')return {items:[...table.values()].filter(row=>!row.deleted_at)};
      if(method==='POST'&&(path==='/todos'||path==='/unscheduled-todos')){const row={...body,completed:false,version:1,deleted_at:null};table.set(row.id,row);return {...row};}
      const id=path.split('/')[2],row=siteRows.get(id)||siteFuture.get(id);
      if(!row)throw siteError(404,'没有');if(row.version!==body.version)throw siteError(409,'版本不对');
      row.version++;
      if(path.endsWith('/note'))row.note=body.note;else if(path.endsWith('/text'))row.text=body.text;
      else if(path.endsWith('/restore'))row.deleted_at=null;
      else if(method==='DELETE')row.deleted_at='2026-10-23T09:00:00Z';else row.completed=body.completed;
      return {...row};
    };
    todoDay().items=[...siteRows.values()].map(row=>({...row}));todoDay().loaded=true;
    let undoMove=null;actionToast=(message,label,run)=>{undoMove={message,label,run}};
    const liveRows=()=>JSON.stringify([...siteRows.values(),...siteFuture.values()].filter(row=>!row.deleted_at).map(row=>[row.date||'future',row.text,row.note||'']))`);
}

test('移到明天：新的一天多一条、备注和计次都带着，原来的拿掉；撤销后完全回到原样', async () => {
  const c = client();
  todoSite(c, [item('move-me', '2026-10-23', {note:'2/5 次 · 带水杯', version:4}), item('stay', '2026-10-23')]);
  c.run("todoDay('2026-10-24').loaded=true");
  assert.equal(await c.run("moveTodo({id:'move-me',date:'2026-10-23',to:'2026-10-24'})"), true);
  assert.deepEqual(JSON.parse(c.run('liveRows()')), [['2026-10-23','Synthetic stay',''],['2026-10-24','Synthetic move-me','2/5 次 · 带水杯']]);
  assert.equal(c.run('undoMove.message'), '已移到明天（10月24日 周六）');
  assert.doesNotMatch(c.run('renderTodos()'), /data-id="move-me"|已删除：|移动中/);
  assert.equal(c.run("todoDay('2026-10-24').items[0].note"), '2/5 次 · 带水杯');
  assert.equal(await c.run('undoMove.run()'), undefined);
  assert.deepEqual(JSON.parse(c.run('liveRows()')), [['2026-10-23','Synthetic move-me','2/5 次 · 带水杯'],['2026-10-23','Synthetic stay','']]);
  assert.match(c.run('renderTodos()'), /data-id="move-me"/);
});

test('放到未来待办也带着备注，也能撤销', async () => {
  const c = client();
  todoSite(c, [item('later', '2026-10-23', {note:'不急'})]);
  await c.run("moveTodo({id:'later',date:'2026-10-23',to:'future'})");
  assert.deepEqual(JSON.parse(c.run('liveRows()')), [['future','Synthetic later','不急']]);
  assert.equal(c.run('undoMove.message'), '已放到未来待办');
  await c.run('undoMove.run()');
  assert.deepEqual(JSON.parse(c.run('liveRows()')), [['2026-10-23','Synthetic later','不急']]);
});

test('移动哪一步没成，原来那条都在，新加的那条收回去', async () => {
  for (const [step, error] of [['PATCH /todos/', '备注没写上'], ['DELETE /todos/broken', '拿不掉']]) {
    const c = client();
    todoSite(c, [item('broken', '2026-10-23', {note:'留着'})]);
    c.run(`siteFail[${JSON.stringify(step)}]=siteError(400,${JSON.stringify(error)});countNote=async(row,note)=>api('/todos/'+row.id+'/note',{method:'PATCH',body:{note,version:row.version}})`);
    assert.equal(await c.run("moveTodo({id:'broken',date:'2026-10-23',to:'2026-10-24'})"), false);
    assert.deepEqual(JSON.parse(c.run('liveRows()')), [['2026-10-23','Synthetic broken','留着']], step);
    assert.match(c.run('renderTodos()'), /data-id="broken"/); assert.match(c.run('renderTodos()'), new RegExp('没移成，原来那条还在。' + error));
    assert.equal(c.run('undoMove'), null); assert.equal(c.run('todoDay().removals.size'), 0);
  }
});

test('拿掉原来那条时断在半路：新的那条先留着，不会两边都没了', async () => {
  const c = client();
  todoSite(c, [item('half', '2026-10-23')]);
  c.run("siteFail['DELETE /todos/half']={after(){siteRows.get('half').deleted_at='2026-10-23T09:00:00Z'},error:Object.assign(new Error('断了'),{code:'NETWORK_UNAVAILABLE'})}");
  assert.equal(await c.run("moveTodo({id:'half',date:'2026-10-23',to:'2026-10-24'})"), false);
  assert.deepEqual(JSON.parse(c.run('liveRows()')), [['2026-10-24','Synthetic half','']]);
  assert.match(c.run('renderTodos()'), /没弄清移成了没有。两边都看一下/);
});

test('以前没做完的已经自动带到今天了，就不再从以前那天移一条过来', async () => {
  const c = client({search: '?page=todos&date=2026-10-21'}), old = '00000000-0000-4000-8000-0000000000aa';
  c.put('crypto', {...webcrypto, subtle: webcrypto.subtle, randomUUID: () => '00000000-0000-4000-8000-0000000000bb'}); c.put('TextEncoder', TextEncoder);
  const today = await carriedTodoId(await carriedTodoId(old)); // 21 日带到 22 日，再带到 23 日
  todoSite(c, [item(old, '2026-10-21'), item(today, '2026-10-23')]);
  c.run("state.todoDate='2026-10-21';todoDay().items=[{...siteRows.get('" + old + "')}];todoDay().loaded=true");
  for (const to of ['2026-10-23', '2026-10-24', 'future'])
    assert.equal(await c.run(`moveTodo({id:'${old}',date:'2026-10-21',to:'${to}'})`), false);
  assert.equal(c.run("siteCalls.filter(call=>!call.startsWith('GET')).length"), 0);
  assert.match(c.run('renderTodos()'), /已经自动带到今天了/); assert.match(c.run('renderTodos()'), new RegExp(`data-id="${old}"`));
  c.run(`siteRows.get('${today}').deleted_at='2026-10-23T09:00:00Z'`);
  assert.equal(await c.run(`moveTodo({id:'${old}',date:'2026-10-21',to:'2026-10-23'})`), true);
  assert.deepEqual(JSON.parse(c.run('liveRows()')), [['2026-10-23', 'Synthetic ' + old, '']]);
});

test('计次还在保存时先不移，免得把旧次数带过去', async () => {
  const c = client();
  todoSite(c, [item('counting', '2026-10-23', {note:'1/3 次'})]);
  c.run("todoDay().countWrites=new Set(['counting'])");
  assert.equal(await c.run("moveTodo({id:'counting',date:'2026-10-23',to:'2026-10-24'})"), false);
  assert.equal(c.run('siteCalls.length'), 0); assert.match(c.run('renderTodos()'), /次数还在保存/);
});

test('没存上的文字修改跟着待办一起移走，撤销后也还在', async () => {
  const localStore = new Map(), c = client({localStore});
  todoSite(c, [item('typed', '2026-10-23')]);
  c.run("keepTodoWords('text','typed',{text:'断网时改的',base:'Synthetic typed'})");
  await c.run("moveTodo({id:'typed',date:'2026-10-23',to:'2026-10-24'})");
  c.run("var movedId=[...siteRows.values()].find(row=>row.date==='2026-10-24').id");
  assert.equal(c.run("keptTodoWords('text',movedId).text"), '断网时改的');
  await c.run('undoMove.run()');
  assert.match(c.run('renderTodos()'), /有没存上的修改/);
});

test('断网时备注没存上也能打勾，备注还留着；联网后能存', async () => {
  const localStore = new Map(), c = client({online: false, localStore});
  todoSite(c, [item('ticked', '2026-10-23', {note:'旧'})]);
  c.run("keepTodoWords('note','ticked',{text:'断网写的',base:'旧'})");
  await c.run("toggleTodo({dataset:{todoId:'ticked',date:'2026-10-23'},checked:true})");
  assert.equal(c.run("siteRows.get('ticked').completed"), true); assert.equal(c.run("siteRows.get('ticked').note"), '旧');
  assert.equal(c.run("keptTodoWords('note','ticked').text"), '断网写的');
  assert.match(c.run('renderTodos()'), /恢复备注草稿/);
  c.run('window.navigator.onLine=true');
  assert.equal(await c.run("saveDailyTodoNote(todoDay(),todoDay().items[0],todoOwner())"), true);
  assert.equal(c.run("siteRows.get('ticked').note"), '断网写的');
  assert.equal([...localStore.keys()].filter(key => key.includes('todo-words')).length, 0);
});

test('备注其实写上了、答复丢了：先问清新的那条是第几版再收回，不会留下对不上的删除', async () => {
  const c = client();
  todoSite(c, [item('lost-reply', '2026-10-23', {note:'重要'})]);
  c.run(`countNote=async(row,note)=>{const saved=siteRows.get(row.id);saved.note=note;saved.version=2;throw Object.assign(new Error('断了'),{code:'NETWORK_UNAVAILABLE'})}`);
  await c.run("moveTodo({id:'lost-reply',date:'2026-10-23',to:'2026-10-24'})");
  assert.deepEqual(JSON.parse(c.run('liveRows()')), [['2026-10-23','Synthetic lost-reply','重要']]);
  assert.match(c.run('renderTodos()'), /没有网络，没移成，原来那条还在。/);
});

test('已完成的、常用待办带出来的不给移；断网时带备注的先不移', async () => {
  const c = client({online: false});
  todoSite(c, [item('noted', '2026-10-23', {note:'有备注'})]);
  c.run("document.addEventListener=()=>{}");
  const menu = extra => { c.put('menuItem', item('m', extra.date || '2026-10-23', extra)); return c.run("todoMoveMenuItems(menuItem,'')"); };
  assert.match(menu({}), /data-todo-move="2026-10-24"[^>]*>移到明天[\s\S]*选日期…[\s\S]*放到未来待办/); assert.doesNotMatch(menu({}), /移到今天/);
  assert.match(menu({date:'2026-10-20'}), /移到今天[\s\S]*移到明天/);
  assert.doesNotMatch(menu({date:'2026-10-24'}), /移到明天|移到今天/);
  assert.equal(menu({completed:true}), ''); assert.equal(menu({template_id:'habit'}), '');
  assert.equal(await c.run("moveTodo({id:'noted',date:'2026-10-23',to:'2026-10-24'})"), false);
  assert.equal(c.run('siteCalls.length'), 0); assert.match(c.run('renderTodos()'), /带备注的这条要联网后才能移/);
});

test('断网时改的待办文字留在这台设备上，重开还在；联网后按原文核对再存', async () => {
  const localStore = new Map(), c = client({online: false, localStore});
  todoSite(c, [item('words', '2026-10-23')]);
  const form = (client, text, base) => { const message = {textContent:''}, button = {disabled:false};
    client.put('wordsForm', {dataset:{id:'words',date:'2026-10-23',owner:client.run('todoOwner()'),future:'',base}, querySelector: q => q === '.form-message' ? message : button});
    client.put('wordsData', {text}); return message; };
  let message = form(c, '改好的字', 'Synthetic words');
  await c.run('submitTodoText({form:wordsForm,data:wordsData})');
  assert.match(message.textContent, /没有网络，还没存上。写好的字已留在这台设备上/);
  assert.equal(c.run('siteCalls.length'), 0);
  const again = client({localStore});
  todoSite(again, [item('words', '2026-10-23')]);
  assert.match(again.run('renderTodos()'), /有没存上的修改/);
  let opened = ''; again.put('seen', html => { opened = html; });
  again.run("openModal=(title,html)=>seen(html);document.getElementById=()=>null;openTodoText({id:'words',date:'2026-10-23'})");
  assert.match(opened, /value="改好的字"/); assert.match(opened, /data-base="Synthetic words"/);
  assert.match(opened, /data-todo-words-drop>不要这次修改</);
  form(again, '改好的字', 'Synthetic words');
  await again.run('submitTodoText({form:wordsForm,data:wordsData})');
  assert.equal(again.run("siteRows.get('words').text"), '改好的字');
  assert.equal([...localStore.keys()].filter(key => key.includes('todo-words')).length, 0, '存上了就不再留');
  assert.doesNotMatch(again.run('renderTodos()'), /有没存上的修改/);
  // 别处先改过：不盖掉，告诉主人。
  again.run("keepTodoWords('text','words',{text:'我又改的',base:'改好的字'});siteRows.get('words').text='别处改的';siteRows.get('words').version++");
  message = form(again, '我又改的', '改好的字');
  await again.run('submitTodoText({form:wordsForm,data:wordsData})');
  assert.equal(again.run("siteRows.get('words').text"), '别处改的'); assert.match(message.textContent, /刚在别处改成了「别处改的」/);
  assert.equal(again.run("keptTodoWords('text','words').text"), '我又改的');
  again.run("state.me={id:'someone-else'}"); assert.equal(again.run("keptTodoWords('text','words')"), null, '换了人看不到');
});

test('断网时写的备注关掉页面也还在，联网打开就能存', async () => {
  const localStore = new Map(), c = client({online: false, localStore});
  setupNoteCompletion(c);
  await c.run('commitTodoNote(editor)');
  assert.equal(c.run('writes.length'), 0); assert.match(c.run('renderTodos()'), /没有网络，备注还没存上，已留在这台设备上/);
  // 没关页面、等网回来：点一下备注再点别处，就重新存上。
  const same = client({online: false});
  setupNoteCompletion(same);
  await same.run('commitTodoNote(editor)'); await same.run('commitTodoNote(editor)'); assert.equal(same.run('writes.length'), 0);
  same.run('window.navigator.onLine=true;let saving=commitTodoNote(editor)');
  for (let i = 0; i < 20 && !same.run('writes.length'); i++) await Promise.resolve();
  same.run('finishNote()'); await same.run('saving');
  assert.equal(same.run('writes.length'), 1); assert.doesNotMatch(same.run('renderTodos()'), /没有网络/);
  const again = client({localStore}); // sessionStorage 是空的，等于重开了一次 App
  todoSite(again, [item('note-completion', '2026-10-23', {note:'已保存备注'})]);
  assert.match(again.run('renderTodos()'), /恢复备注草稿/);
  again.put('editor', {dataset:{id:'note-completion', date:'2026-10-23'}, isContentEditable:true, textContent:'合成新备注'});
  again.run("openTodoNote({id:'note-completion',date:'2026-10-23'})");
  assert.match(again.run('renderTodos()'), /合成新备注/);
  await again.run('commitTodoNote(editor)');
  assert.equal(again.run("siteRows.get('note-completion').note"), '合成新备注');
  assert.equal([...localStore.keys()].filter(key => key.includes('todo-words')).length, 0);
});

test('a carried task has one row and a stable note origin through starring, folding, and removing the star', () => {
  const c=client();
  c.put("copy",item("copy","2026-10-23",{text:"取书"}));
  c.run(`Object.assign(state.me,{login:true,recordingScope:"owner"});
    todoDay().items=[copy];const model=planView();model.ready=true;
    model.byId.set(copy.id,{root_id:"original",original_date:"2026-10-19"})`);
  const rows=()=>c.run("dayRows(todoDay())");
  assert.match(rows(),/之前没做完的[\s\S]*1 件未完成[\s\S]*顺延自 10月19日/);
  assert.doesNotMatch(rows(),/今日重点 1|tp-list-priority|tp-star|todo-focus-start/);
  assert.equal(c.run("plannerBar()"),"");
  assert.match(c.run("plannerBar(true)"),/＋ 习惯/);
  assert.doesNotMatch(c.run("todoFocusMenuItems('')"),/开始专注/);
  assert.match(c.run("todoFocusMenuItems('')"),/设置标签/);
  c.run("model.collapsed.add('carry')");
  assert.match(rows(),/id="tp-list-carry" hidden/);
  c.run("model.stars=[{id:copy.id,on:true,source:'manual',version:1}]");
  const pinned=rows();
  assert.equal((pinned.match(/data-todo-id="copy"/g)||[]).length,1);
  assert.match(pinned,/今日重点[\s\S]*顺延自 10月19日[\s\S]*取消重点：取书/);
  assert.doesNotMatch(pinned,/todo-focus-start|帮我选重点|tp-timer/);
  assert.match(pinned,/data-note-origin-for="copy" data-note-origin-root="original" hidden/);
  assert.doesNotMatch(pinned,/之前没做完的/);
  c.run("model.stars[0].on=false");
  assert.match(rows(),/之前没做完的[\s\S]*取书/);
});

test('late owner plan, star and focus responses cannot replace the next login', async () => {
  const c=client();
  c.run(`Object.assign(state.me,{login:true,recordingScope:"first"});
    let finishRead,finishStar,finishFocusRead;
    apiNetwork=(path,opts)=>new Promise(resolve=>{if(opts.method)finishStar=resolve;else finishRead=resolve});
    api=()=>new Promise(resolve=>finishFocusRead=resolve);
    const previousPlan=planView(),readingPlan=readPlan(),savingPlan=changeStars(previousPlan,["first-row"],true,"manual").catch(error=>error.name);
    const readingClock=refreshFocus(true);
    runtime.sessionEpoch++;state.me={id:'synthetic-todo-user',login:true,recordingScope:"second"};
    planView().stars=[{id:'second-row',on:true}];
    finishStar([{id:'first-row',on:true}]);finishRead({today:bjtDate(),items:[{id:'private'}],origins:[],stars:[],habits:[]});
    finishFocusRead({session:{id:"first-focus",status:"running",focused_seconds:7}})`);
  assert.equal(await c.run("readingPlan"),false);
  assert.equal(await c.run("savingPlan"),"AbortError");
  await c.run("readingClock");
  assert.equal(c.run("planView().stars[0].id"),"second-row");
  assert.equal(c.run("planView().items.length"),0);
  assert.equal(c.run("focusSnapshot().session"),null);
});

test('scheduled reminders keep the original deadline and disappear on the execution day when the real row is present', () => {
  const c=client();
  c.run(`Object.assign(state.me,{login:true,recordingScope:"owner"});
    const planned={id:"story",text:"交稿",date:"2026-10-24",due_date:"2026-10-26",scheduled:true};
    planView().ready=true;planView().items=[planned]`);
  assert.match(c.run("dayRows(todoDay())"),/10月24日执行[\s\S]*10\/26 截止/);
  c.run("futureTodoView().items=[{...planned,date:null}]");
  assert.equal((c.run("dayRows(todoDay())").match(/data-note-origin-for="story"/g)||[]).length,1);
  c.run("planned.date='2026-10-23';todoDay().items=[planned]");
  assert.equal((c.run("dayRows(todoDay())").match(/data-note-origin-for="story"/g)||[]).length,1);
});

test('offline scope initialization keeps the authenticated read, changing an existing scope drops it', async () => {
  const c=client();
  c.run(`Object.assign(state.me,{login:true,recordingScope:"owner"});
    let offlineScope=null,finishRead;
    getOfflineRuntime=()=>({state:{scope:offlineScope}});
    apiNetwork=()=>new Promise(resolve=>finishRead=resolve);
    const firstPlan=planView(),pendingPlanRead=readPlan();offlineScope="verified";
    finishRead({today:bjtDate(),items:[],origins:[],stars:[{id:'one',on:true}],habits:[]})`);
  assert.equal(await c.run("pendingPlanRead"),true);
  assert.equal(c.run("firstPlan===planView()&&planView().stars[0].on"),true);
  assert.equal(c.run("offlineScope='changed';firstPlan===planView()"),false);
  assert.equal(c.run("planView().stars.length"),0);
});

test('离线改期只允许查明无关联的普通待办，未知、已关联和顺延项都在原地保留',async()=>{
  const make = (proof,extra={})=>{
    const c=client({online:false});
    todoSite(c,[item('note-task','2026-10-23',extra)]);
    c.run("Object.assign(state.me,{login:true,recordingScope:'owner'});planView().ready=true;planView().byId.set('note-task',todoDay().items[0])");
    if(proof)c.nodes.set('#todo-items [data-note-origin-for="note-task"]',{dataset:{noteOriginRoot:'note-task',...proof}});
    return c;
  };
  const move="moveTodo({id:'note-task',date:'2026-10-23',to:'2026-10-24'})";
  for(const c of [make(),make({}),make({noteOriginRoot:'other',noteUnlinked:'1'}),
    make({noteUnlinked:'1'},{original_date:'2026-10-21'}),make({noteUnlinked:'1'},{scheduled:true})]) {
    assert.equal(await c.run(move),false);
    assert.equal(c.run('siteCalls.length'),0);
    assert.match(c.run('todoDay().error'),/联网后再改期/);
    assert.equal(c.run("todoDay().items[0].id"),'note-task');
  }
  for(const stale of ["planView().ready=false","planView().error='503'","planView().byId.clear()","runtime.sessionEpoch++"]){
    const c=make({noteUnlinked:'1'});
    c.run(stale);
    assert.equal(await c.run(move),false);
    assert.equal(c.run('siteCalls.length'),0);
  }
  const plain=make({noteUnlinked:'1'});
  assert.equal(await plain.run(move),true);
  assert.deepEqual(JSON.parse(plain.run('liveRows()')),[['2026-10-24','Synthetic note-task','']]);
});

test('登录后联网改期使用保留编号的安排接口，原稿、选中日期与原文挂点不变',async()=>{
  const c=client();
  todoSite(c,[item('note-task','2026-10-23')]);
  c.run(`Object.assign(state.me,{login:true,recordingScope:'owner'});
    todoDay().draft='未提交的字';todoDay("2026-10-24").loaded=true;
    const scheduleCalls=[];apiNetwork=async(path,options)=>{
      if(!options.method)return {today:bjtDate(),items:[],origins:[],stars:[],habits:[]};
      scheduleCalls.push([path,options.body.id]);return {todo:{...todoDay().items[0],date:options.body.to,version:2,updated_at:"2026-10-23T07:30:00.000Z"}};
    }`);
  assert.equal(await c.run("moveTodo({id:'note-task',date:'2026-10-23',to:'2026-10-24'})"),true);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(scheduleCalls)')),[['/todos/plan/schedule','note-task']]);
  assert.equal(c.run('siteCalls.length'),0);
  assert.equal(c.run('todoDay().draft'),'未提交的字');
  assert.equal(c.run('todoDate()'),'2026-10-23');
  assert.match(c.run("dayRows(todoDay('2026-10-24'))"),/data-note-origin-for="note-task" data-note-origin-root="note-task"/);
});

test('旧版误勾选的活跃习惯仍留在习惯栏，提供明确的恢复入口',()=>{
  const c=client();
  c.run(`Object.assign(state.me,{login:true,recordingScope:"owner"});
    const legacyHabit={id:"reading",active:true,completed:true,text:"阅读",unit:"days",period:"week",target:3,records:[],item_version:2};
    planView().habits=[legacyHabit];planView().expanded.add(legacyHabit.id)`);
  assert.match(c.run('dayRows(todoDay())'),/已被勾选[\s\S]*恢复习惯[\s\S]*修改目标/);
  assert.doesNotMatch(c.run('dayRows(todoDay())'),/data-tp="log"/);
});

test('计划未读到或 503 时未来事项只读，重试确认后才显示对应操作',async()=>{
  const c=client(),list={innerHTML:''},bar={innerHTML:''};
  c.nodes.set('#todo-future',{querySelector:sel=>sel==='#todo-future-items'?list:sel==='#tp-future-bar'?bar:null});
  c.run(`Object.assign(state.me,{login:true,recordingScope:'owner'});state.todoPanel='future';
    futureTodoView().items=[{id:"weekly",text:"读书",version:1,completed:false}];
    paintSmartTodo=()=>{};paintFutureList();`);
  assert.match(list.innerHTML,/正在核对安排和习惯[\s\S]*读书/);
  assert.doesNotMatch(list.innerHTML,/data-future-todo-id|todo-future-menu/);
  await c.run('apiNetwork=async()=>{throw Object.assign(new Error("暂时不可用"),{status:503})};readPlan()');
  c.run('paintFutureList()');
  assert.match(bar.innerHTML,/联网后重试[\s\S]*data-tp="retry"/);
  assert.doesNotMatch(list.innerHTML,/data-future-todo-id|todo-future-menu/);
  await c.run(`apiNetwork=async()=>({items:[],stars:[],origins:[],today:bjtDate(),
    habits:[{id:"weekly",text:"读书",unit:"days",period:"week",target:3,active:true,records:[]}]});readPlan()`);
  c.run('paintFutureList()');
  assert.match(list.innerHTML,/习惯[\s\S]*data-tp="log"/);
  assert.doesNotMatch(list.innerHTML,/data-future-todo-id|todo-future-menu/);
});

const suggestClient = (setup = '') => {
  const c = client();
  c.run(`paintTodoCalendar=()=>{};templateState().loaded=true;todoDay().loaded=true;let calls=[],answers=[];
    templateState().items=['晨跑 5 公里','买咖啡豆','AI 日报'].map((text,i)=>({id:'t'+i,text}));
    api=(path,options={})=>{calls.push([options.method||'GET',path,options.body]);
      return new Promise((resolve,reject)=>answers.push({ok:()=>resolve({...options.body,completed:false,version:1}),fail:error=>reject(error)}))};
    let settle=()=>new Promise(resolve=>setImmediate(resolve));${setup}`);
  return c;
};
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('the 常用 suggestions filter by the typed words and put today-added items last without moving rows while open',()=>{
  const c=suggestClient();
  const found=query=>c.run(`suggestMatches(templateState().items,${JSON.stringify(query)}).map(item=>item.id).join()`);
  assert.equal(found(''),'t0,t1,t2');assert.equal(found(' 咖啡 '),'t1');assert.equal(found('ai 日'),'t2');
  assert.equal(found('晨 公里'),'t0');assert.equal(found('没有这种事'),'');
  c.put('linked',item('added','2026-10-23',{template_id:'t0'}));
  c.run('todoDay().items=[linked];Object.assign(suggestView,{open:true,query:"",ids:[],ready:false})');
  const order=()=>c.run('suggestRows(templateState(),todoDay()).map(row=>row.id).join()');
  assert.equal(order(),'t1,t2,t0','an item already on the day starts at the end');
  c.put('second',item('added-2','2026-10-23',{template_id:'t1'}));c.run('todoDay().items.push(second)');
  assert.equal(order(),'t1,t2,t0','ticking a row while the list is open never moves another row under the finger');
  assert.match(c.run('suggestContent(templateState(),todoDay())'),/is-added"[^>]*role="option"[\s\S]*?aria-disabled="true"[\s\S]*?✓[\s\S]*?已加/);
  c.run('suggestView.ids=[]');assert.equal(order(),'t2,t0,t1');
  c.run("suggestView.query='没有这种事'");assert.equal(c.run('suggestContent(templateState(),todoDay())'),'','no match shows no empty box');
  c.run("suggestView.query='';templateState().items=[]");assert.equal(c.run('suggestContent(templateState(),todoDay())'),'','no 常用 shows no empty box');
  assert.equal(c.run('calls.length'),0,'opening and filtering read nothing');
});

test('quick picks are saved one at a time on the day they were tapped, once each',async()=>{
  const c=suggestClient();
  c.run("const first=pickTodoSuggest('t0'),again=pickTodoSuggest('t0'),second=pickTodoSuggest('t1')");
  assert.equal(c.run('calls.length'),1);
  assert.match(c.run('todoTemplateRows(templateState())'),/data-id="t1"[^>]*\n?[^>]*disabled/,'常用 cannot add the same item while it is on its way');
  c.run("state.todoDate='2026-10-24';answers[0].ok()");await c.run('first');await nextTurn();
  assert.equal(c.run('calls.length'),2);c.run('answers[1].ok()');await c.run('second');
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(calls.map(call=>[call[0],call[1],call[2].date,call[2].template_id]))')),
    [['POST','/todos','2026-10-23','t0'],['POST','/todos','2026-10-23','t1']]);
  assert.equal(c.run("todoDay('2026-10-23').items.length"),2);assert.equal(c.run("todoDay('2026-10-24').items.length"),0);
  assert.equal(c.run("todoDay('2026-10-23').templateAdds.size"),0);
});

test('a pick that fails stays visible, keeps the typed words and retries under the same id',async()=>{
  const c=suggestClient("let toasts=[];toast=message=>toasts.push(message);");
  c.run("todoDay().draft='咖啡';const failing=addDayTemplate(todoDay(),templateState().items[1]);answers[0].fail(new Error('<断网>'))");
  assert.equal(await c.run('failing'),false);
  assert.equal(c.run('todoDay().draft'),'咖啡');
  assert.match(c.run('todoFeedback(todoDay())'),/「买咖啡豆」没加上：&lt;断网&gt;[\s\S]*data-action="todo-suggest-pick" data-id="t1">重试/);
  assert.match(c.run('suggestRow(templateState().items[1],todoDay())'),/is-failed[\s\S]*aria-disabled="false"[\s\S]*没加上，点这里重试/);
  assert.equal(c.run('toasts.length'),0);
  c.run("const retry=pickTodoSuggest('t1');answers[1].ok()");await c.run('retry');
  assert.equal(c.run('calls[0][2].id===calls[1][2].id'),true);
  assert.doesNotMatch(c.run('todoFeedback(todoDay())'),/没加上/);assert.equal(c.run('todoDay().items.length'),1);
  c.run("const away=addDayTemplate(todoDay(),templateState().items[2]);state.todoDate='2026-10-24';answers[2].fail(new Error('断网'))");
  await c.run('away');assert.match(c.run('toasts[0]'),/AI 日报」没加到 2026-10-23：断网/,'a failure on a day no longer shown still says so');
});

test('words typed to find an item are cleared only while unchanged',()=>{
  const c=suggestClient();
  c.run("todoDay().draft='咖啡';dropTodoDraft(todoDay(),'咖')");assert.equal(c.run('todoDay().draft'),'咖啡');
  c.run("dropTodoDraft(todoDay(),'咖啡')");assert.equal(c.run('todoDay().draft'),'');
  assert.match(c.run('todoForm(todoDay())'),/id="todo-text"[\s\S]*role="combobox"[^>]*aria-expanded="false" aria-controls="todo-suggest-list"/);
});

test('the suggestions open upwards when the space below the box is behind the bottom bar',()=>{
  const c=suggestClient();
  const side=at=>JSON.parse(c.run(`JSON.stringify(suggestSide(${JSON.stringify({want:198,ceiling:8,spare:0,...at})}))`));
  // 日历页滑到底、键盘没弹出：320×568 和 390×844，底栏占 76。
  assert.deepEqual(side({top:386,foot:444,floor:484}),{up:true,lift:0});
  assert.deepEqual(side({top:662,foot:720,floor:760}),{up:true,lift:0});
  assert.deepEqual(side({top:256,foot:444,floor:484}),{up:true,lift:0},'with the date reading under the box');
  assert.deepEqual(side({top:205,foot:249,floor:760}),{up:false,lift:0},'the day page still opens downwards');
  assert.deepEqual(side({top:205,foot:249,floor:292,spare:400}),{up:false,lift:161},'the page is pushed up first when it can be');
  assert.deepEqual(side({top:500,foot:640,floor:484,spare:20}),{up:true,lift:20},'the box and the date reading come out from behind the bar');
  assert.deepEqual(side({top:60,foot:104,floor:180}),{up:false,lift:0},'neither side is enough: the wider one');
});

test('the suggestions are measured without themselves and sit right above the box when opened upwards',()=>{
  const c=suggestClient(),scrolls=[],box={style:{},scrollHeight:396,scrollTop:44,
    get offsetHeight(){return Math.min(398,parseFloat(this.style.maxHeight)||398);}};
  const form={getBoundingClientRect:()=>({top:386,bottom:444,left:16,width:288})},input={form};
  box.offsetParent={clientLeft:1,clientTop:1,getBoundingClientRect:()=>({top:-600,left:16})};
  c.nodes.set('#todo-suggest',box);c.nodes.set('#todo-text',input);
  c.nodes.set('.mobile-nav',{getBoundingClientRect:()=>({top:492,height:76})});
  c.put('page',{clientHeight:568,get scrollHeight(){return 1184+(box.style.display==='none'?0:260);}});
  c.put('scrolls',scrolls);
  c.run("touchMode=()=>true;document.scrollingElement=page;Object.assign(window,{innerHeight:568,scrollY:616,scrollBy:to=>scrolls.push(to)});placeTodoSuggest()");
  assert.equal(c.run('suggestView.up'),true);assert.equal(scrolls.length,0,'its own height never counts as room to scroll');
  assert.equal(box.style.maxHeight,'198px');assert.equal(box.style.display,'');assert.equal(box.scrollTop,44);
  assert.equal(parseFloat(box.style.top)-600+1+198,380,'six pixels above the box, clear of the bar');
});

test('a list opened above the day keeps its rows still while added items push the box down',()=>{
  const c=suggestClient(),scrolls=[];let top=386;
  c.put('scrolls',scrolls);c.put('input',{form:{getBoundingClientRect:()=>({top})}});
  c.run('Object.assign(window,{scrollY:616,scrollBy:to=>scrolls.push(to.top)});Object.assign(suggestView,{room:true,at:1002});steadySuggest(input)');
  assert.deepEqual(scrolls,[]);top=455;c.run('steadySuggest(input)');assert.deepEqual(scrolls,[69]);
  c.run('steadySuggest(input)');assert.deepEqual(scrolls,[69]);
});

test('picking an item found by typing brings the whole list back once the words are cleared',async()=>{
  const c=suggestClient('placeTodoSuggest=()=>{};steadySuggest=()=>{};let painted="";patchSuggest=(box,html)=>{painted=html};');
  const box={firstChild:{}},input={value:'咖啡',offsetParent:{},setAttribute(){},removeAttribute(){},form:{nextElementSibling:box}};
  c.nodes.set('#todo-suggest',box);c.nodes.set('#todo-text',input);c.nodes.set('#todo-suggest-list',{});
  c.put('input',input);c.run("document.activeElement=input;todoDay().draft='咖啡';openTodoSuggest('咖啡')");
  const listed=()=>c.run('painted').match(/data-id="[^"]+"/g).join();
  assert.equal(listed(),'data-id="t1"');
  c.run("paintTodos=()=>{input.value=todoDay().draft;paintTodoSuggest();runTemplateAdds()};const found=pickTodoSuggest('t1');answers[0].ok()");
  await c.run('found');
  assert.equal(c.run('todoDay().draft'),'');assert.equal(listed(),'data-id="t1",data-id="t0",data-id="t2"','the tapped row stays where the finger is');
  assert.match(c.run('painted'),/id="todo-suggest-t1"[^>]*is-added/);assert.equal(c.run('calls.length'),1,'nothing is read again');
});

test('turning the phone sideways is not mistaken for a keyboard, and a real keyboard still is',()=>{
  const c=suggestClient();
  const at=(width,height,fresh=false)=>c.run(`Object.assign(window,{innerWidth:${width},innerHeight:${height}});suggestScreen(${fresh})`);
  assert.equal(at(390,740,true),false);assert.equal(at(740,390),false,'sideways');assert.equal(at(740,180),true,'sideways with a keyboard');
  assert.equal(at(390,470),true,'turned back with the keyboard still up');assert.equal(at(390,740),false,'keyboard closed');
  assert.equal(at(390,470,true),false);assert.equal(at(390,740),false);assert.equal(at(390,470),true);
  assert.equal(at(740,170),true,'turned sideways with the keyboard up');assert.equal(at(740,330),false,'closed there: the bar comes back');
});
