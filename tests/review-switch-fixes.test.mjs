import {frontendSource,reviewBundleFake} from './frontend-client.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// 2026-12-16 独审 #404 的三条必改，用合成数据复现后修好：
// 1. 切回读过的账号、修改号没变，也要重读标题分类（分类改了不涨修改号）；
// 2. 后台同步那份请求被取消后，切号和刷新要用新请求，不能卡在「正在读取完整数据」；
// 3. AI 结果按里面写的账号复用，换号先藏掉另一个账号的，被换页取消后新页重新读。
const source = await frontendSource();
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const V = encodeURIComponent('V字'), Z = encodeURIComponent('Z极客');
function client() {
  const nodes = new Map(), location = {href:'http://localhost/?page=review', search:'?page=review'};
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
  run("state.me={id:'synthetic-ui-user',username:'<用户>'};readRoute();state.page='review'");
  run('globalThis.__root={innerHTML:"",children:[],querySelector(){return null},querySelectorAll(){return []},classList:{contains(){return false}},contains(){return true}}');
  nodes.set('#content-review', run('globalThis.__root'));
  // 合成网站：答案由 globalThis.__answer 决定；没答完的请求跟着自己的那份请求一起取消。
  run(`globalThis.__seen=[]; globalThis.__hold=()=>false; ${reviewBundleFake}
    apiNetwork=(path,o={})=>{ path=String(path); globalThis.__seen.push(path); globalThis.__last=o.context;
      const signal=o.context?.controller?.signal;
      if(signal?.aborted) return Promise.reject(new DOMException('请求已取消','AbortError'));
      if(!globalThis.__hold(path))
        return Promise.resolve(path.startsWith('/review/bundle?')?globalThis.__bundled(path,globalThis.__answer):globalThis.__answer(path));
      return new Promise((resolve,reject)=>signal?.addEventListener('abort',()=>reject(new DOMException('请求已取消','AbortError'))));
    };`);
  return {run, html:() => nodes.get('#content-review').innerHTML, location};
}
const siteAnswers = `globalThis.__tags={V字:'旧套路',Z极客:'Z套路'};
  globalThis.__answer=path=>{
    const account=decodeURIComponent((/account=([^&]+)/.exec(path)||[])[1]||'');
    if(path==='/sync-marker') return {revision:1};
    if(path.startsWith('/review/ai/tags')) return {dimensions:['套路'],tags:{['a-'+account]:{套路:globalThis.__tags[account]}}};
    if(path.startsWith('/review/ai?')) return {account,configured:false,weekly:[{period_start:'2026-12-01',period_end:'2026-12-07',summary_md:account+' 的周报'}]};
    return {items:[],has_more:false,read_revision:1};
  };`;

test('切回读过的账号、修改号没变：标题分类照样重读，点刷新也读', async () => {
  const c = client();
  c.run(siteAnswers);
  await c.run('loadContentReview(beginPageRequests())');
  await tick();
  c.run("globalThis.__seen=[]");
  await c.run('switchReviewAccount("Z极客")');
  await tick();
  // 小小鱼只改了 V字 的标题套路：写在别处，修改号不变。
  c.run("globalThis.__tags['V字']='新套路'; globalThis.__seen=[]");
  await c.run('switchReviewAccount("V字")');
  await tick();
  const back = c.run('globalThis.__seen');
  assert.ok(back.includes('/review/ai/tags?account=' + V), 'tags are read again: ' + back.join(','));
  assert.equal(back.some(path => path.startsWith('/review/bundle')), false, 'unchanged revision still skips the full read');
  assert.equal(c.run("JSON.stringify(vm.tags)").includes('新套路'), true);
  c.run("globalThis.__tags['V字']='再改'; globalThis.__seen=[]");
  await c.run('reloadContentReview()');
  await tick();
  assert.ok(c.run('globalThis.__seen').includes('/review/ai/tags?account=' + V));
  assert.equal(c.run("JSON.stringify(vm.tags)").includes('再改'), true);
});

test('后台同步那份请求被取消后切到没读过的账号：用新请求读，不卡住；切回去也联网', async () => {
  const c = client();
  c.run(siteAnswers);
  await c.run('loadContentReview(beginPageRequests())');
  await tick();
  // 后台同步：新开一份页面请求、静悄悄地读，文章慢；这时一按下就被取消。
  c.run("globalThis.__hold=path=>path.startsWith('/review/bundle'); globalThis.__sync=beginPageRequests(); globalThis.__sync.silent=true;");
  c.run('globalThis.__syncing=loadContentReview(globalThis.__sync)');
  await tick();
  c.run("globalThis.__sync.controller.abort(); globalThis.__hold=()=>false; globalThis.__seen=[]");
  await c.run('switchReviewAccount("Z极客")');
  await tick();
  assert.doesNotMatch(c.html(), /正在读取完整数据/);
  assert.match(c.html(), /data-review-account="Z极客" aria-pressed="true"/);
  assert.ok(c.run('globalThis.__seen').some(path => path.startsWith('/review/bundle?account=' + Z)));
  assert.equal(c.run('globalThis.__last.controller.signal.aborted'), false);
  c.run("globalThis.__seen=[]");
  await c.run('switchReviewAccount("V字")');
  await tick();
  assert.ok(c.run('globalThis.__seen').includes('/sync-marker'), 'switching back asks the site again');
});

test('「正在读取」时这份请求被别处取消、页面还在：自己用新请求再读一次', async () => {
  const c = client();
  c.run(siteAnswers);
  c.run("globalThis.__hold=path=>path.startsWith('/review/bundle')");
  const loading = c.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.match(c.html(), /正在读取完整数据/);
  c.run("globalThis.__hold=()=>false; globalThis.__last.controller.abort()");
  await loading;
  await tick();
  assert.doesNotMatch(c.html(), /正在读取完整数据/);
  assert.match(c.html(), /data-review-account="V字" aria-pressed="true"/);
});

test('AI 结果：换号先藏掉另一个账号的，被换页取消后新页重新读，不会把 V字 的历史周报当成 Z极客 的', async () => {
  const c = client();
  c.run(siteAnswers);
  await c.run("loadReviewAi('V字')");
  assert.equal(c.run('reviewAiView().data.account'), 'V字');
  // 内容复盘切到 Z极客：AI 结果跟着这一页的请求读，慢；还没回来就换页（这份请求被取消）。
  c.run("globalThis.__hold=path=>path.startsWith('/review/ai?'); globalThis.__page=beginPageRequests()");
  const pending = c.run("loadReviewAi('Z极客',{force:true,context:globalThis.__page})");
  assert.notEqual(c.run('reviewAiView().data?.account'), 'V字', 'the other account\'s result is hidden at once');
  assert.doesNotMatch(c.run('renderReportReview({}, {account:"Z极客", ai:reviewAiView()})'), /V字 的周报/);
  c.run('globalThis.__page.controller.abort(); globalThis.__hold=()=>false; globalThis.__seen=[]');
  // AI 日报这一页接着读（不强制）：不能把被取消的那次当成已读。
  await c.run("loadReviewAi('Z极客')");
  await pending;
  assert.ok(c.run('globalThis.__seen').includes('/review/ai?account=' + Z));
  assert.equal(c.run('reviewAiView().status'), 'ready');
  assert.equal(c.run('reviewAiView().data.account'), 'Z极客');
  const panel = c.run('renderReportReview({}, {account:"Z极客", ai:reviewAiView()})');
  assert.match(panel, /Z极客 的周报/);
  assert.doesNotMatch(panel, /V字 的周报/);
  // 切回 V字：先摆 V字 自己上次的，后台再读一次。
  c.run("globalThis.__hold=path=>path.startsWith('/review/ai?'); globalThis.__seen=[]");
  void c.run("loadReviewAi('V字',{force:true})");
  assert.equal(c.run('reviewAiView().data.account'), 'V字');
  assert.equal(c.run('reviewAiView().status'), 'ready');
  assert.ok(c.run('globalThis.__seen').includes('/review/ai?account=' + V));
});
