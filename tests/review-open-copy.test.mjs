import {frontendSource} from './frontend-client.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// 2026-12-17 内容复盘第二次打开：先画手机里存的上次那份，不等网络；后台问修改号，没变不读整份，变了再读、重画。
// 合成数据；没有 indexedDB 时副本存在这次打开的内存里，换 sessionEpoch 当作「重开」。
const source = await frontendSource();
// 存副本要等手上没事（这里没有 requestIdleCallback，就是 200 毫秒后）。
const kept = () => new Promise(resolve => setTimeout(resolve, 260));
function client() {
  const nodes = new Map(), location = {href:'http://localhost/?page=review&account=V%E5%AD%97&review_section=articles', search:'?page=review&account=V%E5%AD%97&review_section=articles'};
  const locate = url => { location.href = String(url); location.search = new URL(url).search; };
  const node = () => ({innerHTML:'', firstChild:null, querySelectorAll(){ return []; }, contains(){ return false; }, style:{}, setAttribute(){}});
  for (const id of ['#app','#overlay','#page-content']) nodes.set(id, node());
  const document = {querySelector:s => nodes.get(s) || null, querySelectorAll:() => [], addEventListener(){}, body:{style:{}}, activeElement:null};
  const ctx = vm.createContext({AbortController, AbortSignal, DOMException, Headers, structuredClone, document,
    window:{addEventListener(){}, scrollTo(){}, setInterval(){ return 0; }, clearInterval(){}}, location,
    history:{replaceState:(_, __, url) => locate(url), pushState:(_, __, url) => locate(url)},
    localStorage:{getItem(){ return null; }, setItem(){}}, URL, URLSearchParams, Intl, console, requestAnimationFrame(){}, setTimeout, clearTimeout});
  new vm.Script(source).runInContext(ctx);
  const run = s => vm.runInContext(s, ctx);
  run("state.me={id:'synthetic-open-user',username:'<用户>'};readRoute();state.page='review'");
  run('globalThis.__root={innerHTML:"",children:[],querySelector(){return null},querySelectorAll(){return []},classList:{contains(){return false}},contains(){return true}}');
  nodes.set('#content-review', run('globalThis.__root'));
  run(`globalThis.__seen=[]; globalThis.__hold=()=>false; globalThis.__revision=1; globalThis.__title='合成标题甲';
    globalThis.__answer=path=>{
      if(path==='/sync-marker') return {revision:globalThis.__revision};
      if(path.startsWith('/review/ai/tags')) return {dimensions:[],tags:{}};
      if(path.startsWith('/review/ai?')) return {account:'V字',configured:false,weekly:[]};
      if(path.startsWith('/review/articles?')) return {items:[{id:'a1',account:'V字',title:globalThis.__title,published_at:'2026-12-10T08:00:00Z'}],
        has_more:false,read_revision:globalThis.__revision};
      return {items:[],has_more:false,read_revision:globalThis.__revision};
    };
    apiNetwork=(path,o={})=>{ path=String(path); globalThis.__seen.push(path);
      const signal=o.context?.controller?.signal;
      if(signal?.aborted) return Promise.reject(new DOMException('请求已取消','AbortError'));
      if(!globalThis.__hold(path)) return Promise.resolve().then(()=>globalThis.__answer(path));
      return new Promise((resolve,reject)=>{ (globalThis.__waiting ||= []).push(()=>resolve(globalThis.__answer(path)));
        signal?.addEventListener('abort',()=>reject(new DOMException('请求已取消','AbortError'))); });
    };`);
  // 重开：换一次登录周期，内存里读过的都作废，只剩手机里存的。
  const reopen = () => run("runtime.sessionEpoch++; globalThis.__seen=[]; globalThis.__waiting=[]");
  const release = () => run("for (const go of globalThis.__waiting.splice(0)) go()");
  return {run, reopen, release, html:() => nodes.get('#content-review').innerHTML};
}

test('重开时先画手机里存的那份，网络一个都没回来也不摆「正在读取」；修改号没变就不读整份', async () => {
  const c = client();
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.match(c.html(), /合成标题甲/);
  c.reopen();
  c.run('globalThis.__hold=()=>true');
  const opening = c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.equal(c.run('vm.loading'), false, 'the saved copy is painted without waiting for the site');
  assert.match(c.html(), /合成标题甲/);
  assert.equal(c.run('globalThis.__seen').some(path => path.startsWith('/review/articles')), false);
  assert.equal(c.run('pageReadState().open'), true, 'sync status does not claim synced before the copy is checked');
  c.run('globalThis.__hold=()=>false'); c.release();
  await opening; await kept();
  assert.equal(c.run('pageReadState().open'), false);
  const seen = c.run('globalThis.__seen');
  assert.ok(seen.includes('/sync-marker'), 'still asks the site: ' + seen.join(','));
  assert.equal(seen.some(path => path.startsWith('/review/articles')), false, 'unchanged revision skips the full read');
  assert.ok(seen.some(path => path.startsWith('/review/ai/tags')), 'tags are read every time');
});

test('重开时修改号变了：先摆旧的，读完整份换成新的，并存下新的那份', async () => {
  const c = client();
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  c.reopen();
  c.run("globalThis.__revision=2; globalThis.__title='合成标题乙'");
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.ok(c.run('globalThis.__seen').some(path => path.startsWith('/review/articles')));
  assert.match(c.html(), /合成标题乙/);
  assert.doesNotMatch(c.html(), /合成标题甲/);
  c.reopen();
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.equal(c.run('globalThis.__seen').some(path => path.startsWith('/review/articles')), false, 'the new copy was kept');
  assert.match(c.html(), /合成标题乙/);
});

test('别人的副本不拿来画；网站读不到时留着手机里那份，只提示没刷新成功', async () => {
  const c = client();
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  c.reopen();
  c.run("state.me={id:'synthetic-other-user',username:'<别人>'}; globalThis.__hold=()=>true");
  void c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.equal(c.run('vm.loading'), true, 'another identity starts from nothing');
  c.reopen();
  c.run("state.me={id:'synthetic-open-user',username:'<用户>'}; globalThis.__hold=()=>false;" +
    "globalThis.__answer=()=>{ throw Object.assign(new Error('暂时无法连接网站'),{code:'NETWORK_UNAVAILABLE'}); }");
  await c.run('loadContentReview(beginPageRequests())').catch(() => {});
  await kept();
  assert.equal(c.run('vm.loading'), false);
  assert.equal(c.run('vm.stale'), true);
  assert.match(c.html(), /合成标题甲/);
});
