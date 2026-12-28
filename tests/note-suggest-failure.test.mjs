import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const stub=source=>({url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true});
const stubs={
  '../core/api.mjs':'export const api = (...args) => globalThis.__suggestApi(...args);',
  '../core/format.mjs':'export const bjtDate = () => globalThis.__suggestDay;',
  './unscheduled-todos.mjs':'export const addFutureTodo = () => { throw new Error("unexpected"); };',
  './todo-command.mjs':'export const commandCandidates = async items => ({rows:[], items}); export const runTodoCommand = () => {};',
};
const hook=registerHooks({resolve(specifier,context,next) {
  return /web\/pages\/(note-suggest|todo-smart)\.mjs$/.test(context.parentURL||'')&&Object.hasOwn(stubs,specifier)?stub(stubs[specifier]):next(specifier,context);
}});
const suggest=await import('../web/pages/note-suggest.mjs');
const smart=await import('../web/pages/todo-smart.mjs');
hook.deregister();

// 只够这两块界面用的小号 DOM。
class Node {
  constructor(tag) {Object.assign(this,{tag,className:'',children:[],dataset:{},attributes:{},listeners:{},own:'',nextElementSibling:null});}
  set textContent(value) {this.own=value;this.children=[];}
  get textContent() {return this.own+this.children.map(node=>node.textContent).join('');}
  append(...nodes) {for(const node of nodes){node.parent=this;this.children.push(node);}}
  replaceChildren(...nodes) {this.children=[];this.append(...nodes);}
  after(node) {this.nextElementSibling=node;this.parent?.append(node);}
  setAttribute(name,value) {this.attributes[name]=value;}
  addEventListener(name,run) {this.listeners[name]=run;}
  remove() {if(this.parent)this.parent.children=this.parent.children.filter(node=>node!==this);}
  all() {return [this,...this.children.flatMap(node=>node.all())];}
  querySelector(selector) {
    const last=selector.split(' ').at(-1);
    return this.all().slice(1).find(node=>last[0]==='#'?node.id===last.slice(1):node.className.split(' ').includes(last.slice(1)))||null;
  }
}
globalThis.document={createElement:tag=>new Node(tag)};
const saved=new Map();
globalThis.localStorage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value)};
globalThis.__suggestDay='2026-12-22';
const failure=(status,code,message='没连上')=>Object.assign(new Error(message),{status,code});
let sequence=0;
const note=()=>({id:'n'+ ++sequence,version:1,serverText:'明天下午买绿植',labels:[]});
const shown=item=>{const node=new Node('div');suggest.paintNoteSuggestion(node,item);return node;};
const act=(node,action)=>suggest.actOnNoteSuggestion(node.all().find(one=>one.dataset.noteSuggest===action),{current:()=>[],relabel:async()=>true});
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('没识别成：留一行「重试」，点了才再问一次；第二次还不行就说原因',async()=>{
  let calls=0,answer=()=>{throw failure(503,'AI_KEYS_UNAVAILABLE','AI 服务暂时不可用，约 2 分钟后再试');};
  globalThis.__suggestApi=async()=>{calls++;return answer();};
  const item=note();
  await suggest.suggestForNote(item,[]);
  assert.match(shown(item).textContent,/^没识别成 · 重试/);
  await suggest.suggestForNote(item,[]);assert.equal(calls,1,'同一版不会自己再问');
  await act(shown(item),'retry');await settle();
  assert.equal(calls,2);assert.match(shown(item).textContent,/没识别成：AI 服务暂时不可用，约 2 分钟后再试 · 重试/);
  answer=()=>({needs_model:true,todo:{text:'买绿植',when:'none'},labels:[]});
  await act(shown(item),'retry');await settle();
  assert.match(shown(item).textContent,/AI 看了这条.*买绿植/);
  await act(shown(item),'dismiss');assert.equal(shown(item).children.length,0);
});

test('今天的次数用完只说一次；关闭、没配钥匙、内容不收都不出声',async()=>{
  const ask=async error=>{globalThis.__suggestApi=async()=>{throw error;};const item=note();await suggest.suggestForNote(item,[]);return shown(item).textContent;};
  const limit=()=>failure(429,'REVIEW_AI_LIMIT','今天的 AI 调用次数已到上限（30 次），可在设置里调整');
  assert.match(await ask(limit()),/今天的 AI 次数用完了/);
  assert.equal(await ask(limit()),'');
  globalThis.__suggestDay='2026-12-23';assert.match(await ask(limit()),/今天的 AI 次数用完了/);
  globalThis.__suggestDay='2026-12-24';
  assert.equal(await ask(failure(429,'REVIEW_AI_LIMIT','今天的 AI 调用次数已到上限（0 次），可在设置里调整')),'');
  for(const error of [failure(503,'OPENAI_REVIEW_NOT_CONFIGURED'),failure(503,'GEMINI_NOT_CONFIGURED'),failure(503,'KEY_STORAGE_UNAVAILABLE'),
    failure(400,'VALIDATION_ERROR'),failure(401,'UNAUTHORIZED'),Object.assign(new Error('x'),{name:'AbortError'})])assert.equal(await ask(error),'');
  assert.match(await ask(failure(undefined,'NETWORK_UNAVAILABLE')),/没识别成/);
});

test('录音里找出待办：点一下问一次，选中的优先，太长只看前 4000 字并说清楚',async()=>{
  assert.deepEqual(suggest.todoReadingText('[00:05] 你好 [1:02:03] 明天买菜'),{text:'你好 明天买菜',cut:false,scope:'看了全文'});
  const long=suggest.todoReadingText('字'.repeat(5000));
  assert.equal(long.text.length,4000);assert.equal(long.cut,true);assert.match(long.scope,/只看了前 4000 字，要看别处就先选中那段再点/);
  assert.deepEqual(suggest.todoReadingText('字'.repeat(5000),'[00:05] 买菜'),{text:'买菜',cut:false,scope:'只看了选中的文字'});
  assert.equal(suggest.todoReadingText('字'.repeat(3999)+'😀尾').text.length,3999);
  const calls=[];let finish;
  globalThis.__suggestApi=(path,options)=>{calls.push([path,options]);return new Promise(resolve=>{finish=resolve;});};
  const item={id:'recording:a'},reading=suggest.todoReadingText('明天买菜，后天寄快递');
  const first=suggest.findTodosIn(item.id,reading);void suggest.findTodosIn(item.id,reading);
  assert.deepEqual(calls,[['/note-suggest',{method:'POST',body:{text:'明天买菜，后天寄快递',labels:[]}}]],'还在看的时候再点不会多问');
  finish({needs_model:true,todos:[{text:'买菜',when:'day',date:'2026-12-25'},{text:'寄快递',when:'none'}],labels:['x'],idea:'点子'});await first;
  const node=shown(item);
  assert.match(node.textContent,/看了全文.*这段话里有 2 件事.*加 2 件到待办/);assert.doesNotMatch(node.textContent,/点子|贴上/);
  assert.equal(calls.length,1,'没点「加到待办」之前什么都不写');
  const none=suggest.findTodosIn('recording:b',reading);finish({needs_model:true,todos:[],labels:[]});await none;
  assert.match(shown({id:'recording:b'}).textContent,/没找到要做的事/);
});

test('有没有开由网站说了算；开着才出现按钮',async()=>{
  let calls=0;globalThis.__suggestApi=async path=>{calls++;assert.equal(path,'/note-suggest');return {enabled:true};};
  let painted=0;suggest.onNoteSuggestRepaint(()=>{painted++;});
  assert.equal(suggest.noteReadingEnabled(),false);await settle();
  assert.equal(suggest.noteReadingEnabled(),true);assert.equal(calls,1);assert.equal(painted,1);
});

test('还在看这句话时就能按原文添加：不再等，只加一次，迟到的回答不算',async()=>{
  const day={date:'2026-12-22'},form=Object.assign(new Node('form'),{id:'todo-form'}),root=new Node('div');root.append(form);
  const added=[];let finish,signal;
  globalThis.__suggestApi=(path,options)=>{signal=options.signal;return new Promise((resolve,reject)=>{finish=resolve;signal.addEventListener('abort',()=>reject(signal.reason));});};
  const paint=()=>smart.paintSmartTodo(root,day);
  const started=smart.startSmartTodo(day,'明天下午买绿植',{repaint:paint,plain:async(given,text)=>{added.push(text);}});
  const button=()=>root.querySelector('#todo-smart')?.all().find(node=>node.textContent==='按原文添加');
  assert.match(root.querySelector('#todo-smart').textContent,/正在看这句话/);
  const tap=button().listeners.click;tap();tap();
  finish({needs_model:true,kind:'once',when:'day',date:'2026-12-23',text:'买绿植'});await started;await settle();
  assert.deepEqual(added,['明天下午买绿植']);assert.equal(signal.aborted,true);assert.equal(root.querySelector('#todo-smart'),null);
});

// 画在页面上的那张卡片：at 是它在屏幕上的位置，hover、focus 是鼠标和键盘在不在上面。
function onScreen(t) {
  const cards=new Map(),mocked={hidden:false,mouse:false};
  document.querySelectorAll=selector=>selector==='.note-suggest'?[...cards.values()]:[];
  // 屏幕高 800，最下面 80 是底栏。
  document.elementFromPoint=(x,y)=>y<0||y>=800?null:y>=720?{}:[...cards.values()].find(card=>y>=card.at.top&&y<card.at.top+card.at.height)||null;
  Object.defineProperty(document,'hidden',{get:()=>mocked.hidden,configurable:true});
  globalThis.matchMedia=()=>({matches:mocked.mouse});
  t.after(()=>{delete document.querySelectorAll;delete document.elementFromPoint;delete document.hidden;delete globalThis.matchMedia;});
  mocked.put=item=>{
    cards.clear(); // 一次只摆一张，免得几张叠在一处
    const card=Object.assign(shown(item).children[0],{at:{left:0,width:300,top:100,height:200},hover:false,focus:false,
      getBoundingClientRect(){return this.at;},contains(node){return node===this;},matches(){return this.hover;},querySelector(){return this.focus?{}:null;}});
    cards.set(item.id,card);return card;
  };
  mocked.take=item=>cards.delete(item.id);
  return mocked;
}
test('没选标签、没点待办：连着 15 秒看得见又没人碰才收起，也不会再问一遍',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const page=onScreen(t),wait=seconds=>{for(let i=0;i<seconds;i++)t.mock.timers.tick(1000);};
  let calls=0;
  globalThis.__suggestApi=async(path,options)=>{calls+=path==='/note-suggest';
    return path==='/todos'?{id:options.body.id}:{needs_model:true,todos:[{text:'买绿植',when:'none'},{text:'寄快递',when:'none'}],labels:['生活']};};
  const ask=async()=>{const item=note();await suggest.suggestForNote(item,['生活']);return [item,page.put(item)];};
  const there=item=>shown(item).children.length>0,stay=suggest.SUGGEST_STAY_MS/1000;
  // back 以后要重新看满 15 秒：少一秒都还在。
  const full=(item,label)=>{wait(stay-1);assert.ok(there(item),label+'：没看满还在');wait(1);assert.equal(there(item),false,label+'：看满就收');};
  const [plain]=await ask();full(plain,'一直看得见');
  const asked=calls;await suggest.suggestForNote(plain,['生活']);assert.equal(calls,asked,'收起后同一版不再请求 AI');
  for(const [label,away,back] of [
    ['页面在后台',()=>{page.hidden=true;},()=>{page.hidden=false;}],
    ['滚到屏幕外',(item,card)=>{card.at.top=900;},(item,card)=>{card.at.top=100;}],
    ['大半在底栏后面',(item,card)=>{card.at.top=650;},(item,card)=>{card.at.top=500;}],
    ['切到别的页，没画出来',item=>page.take(item),item=>page.put(item)],
    ['鼠标停在上面',(item,card)=>{page.mouse=true;card.hover=true;},(item,card)=>{card.hover=false;}],
    ['键盘焦点在里面',(item,card)=>{card.focus=true;},(item,card)=>{card.focus=false;}],
  ]) {
    const [item,card]=await ask();
    wait(stay-2);away(item,card);wait(stay*3);assert.ok(there(item),label+'：先不收');
    back(item,card);full(item,label+'，回来以后');
  }
  // 手机点过以后 :hover 一直留着，不能当成鼠标停在上面。
  page.mouse=false;const [touched,stuck]=await ask();stuck.hover=true;full(touched,'手机点过');
  // 碰一下、勾掉一件：从头计时。
  const [poked,surface]=await ask();wait(stay-1);surface.listeners.pointerdown();full(poked,'碰过一下');
  const [picking]=await ask();wait(stay-1);await act(shown(picking),'pick');assert.match(shown(picking).textContent,/加 1 件到待办/);full(picking,'勾掉一件');
  // 手机切走时计时器是停着的：一分钟后回来，不能一回来就收。
  const [slept]=await ask();wait(stay-1);t.mock.timers.tick(60000);full(slept,'手机切走再回来');
});
test('录音里自己点的「找出待办」不自动收起',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  globalThis.__suggestApi=async()=>({needs_model:true,todos:[{text:'买绿植',when:'none'}],labels:[]});
  await suggest.findTodosIn('recording:a',{text:'明天下午买绿植',scope:'看了全文'});
  t.mock.timers.tick(suggest.SUGGEST_STAY_MS*4);assert.match(shown({id:'recording:a',labels:[]}).textContent,/买绿植/);
});

test('自动选用暂停时立即说明原因，不重发；本地识别照样要确认，原文入口还在',async()=>{
  let calls=0;
  globalThis.__suggestApi=async()=>{calls++;throw failure(409,'AI_AUTO_PAUSED','没有核实扣费限制');};
  const item=note();await suggest.suggestForNote(item,[]);
  assert.match(shown(item).textContent,/没有核实扣费限制/);
  assert.doesNotMatch(shown(item).textContent,/重试/);
  await suggest.suggestForNote(item,[]);assert.equal(calls,1);
  const day={date:'2026-12-22'},form=Object.assign(new Node('form'),{id:'todo-form'}),root=new Node('div');root.append(form);
  globalThis.__suggestApi=async()=>({needs_model:true,kind:'once',when:'day',date:'2026-12-23',text:'买绿植',local:true,notice:'余额待核实'});
  await smart.startSmartTodo(day,'明天买绿植',{repaint:()=>smart.paintSmartTodo(root,day)});
  assert.match(root.textContent,/余额待核实.*本地规则识别.*买绿植.*确认.*按原文添加/);
  smart.clearSmartTodo();
});
