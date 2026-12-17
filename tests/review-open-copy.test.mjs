import {frontendSource,reviewBundleFake} from './frontend-client.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {renderPromptPage} from '../web/pages/review-prompt-page.mjs';

// 2026-12-17 内容复盘第二次打开：先画手机里存的上次那份，不等网络；后台问修改号，没变不读整份，变了再读、重画。
// 合成数据；没有 indexedDB 时副本存在这次打开的内存里，换 sessionEpoch 当作「重开」。
const source = await frontendSource();
// 存副本要等手上没事（这里没有 requestIdleCallback，就是 200 毫秒后）。
const kept = () => new Promise(resolve => setTimeout(resolve, 260));
function client() {
  const copied = [];
  const nodes = new Map(), location = {href:'http://localhost/?page=review&account=V%E5%AD%97&review_section=articles', search:'?page=review&account=V%E5%AD%97&review_section=articles'};
  const locate = url => { location.href = String(url); location.search = new URL(url).search; };
  const node = () => ({innerHTML:'', firstChild:null, querySelectorAll(){ return []; }, contains(){ return false; }, style:{}, setAttribute(){}});
  for (const id of ['#app','#overlay','#page-content']) nodes.set(id, node());
  const document = {querySelector:s => nodes.get(s) || null, querySelectorAll:() => [], addEventListener(){}, body:{style:{}}, activeElement:null};
  const ctx = vm.createContext({AbortController, AbortSignal, DOMException, Headers, structuredClone, document,
    window:{addEventListener(){}, scrollTo(){}, setInterval(){ return 0; }, clearInterval(){}}, location,
    history:{replaceState:(_, __, url) => locate(url), pushState:(_, __, url) => locate(url)},
    localStorage:{getItem(){ return null; }, setItem(){}}, URL, URLSearchParams, Intl, console, requestAnimationFrame(){}, setTimeout, clearTimeout,
    navigator:{clipboard:{writeText:async text => { copied.push(text); }}}});
  new vm.Script(source).runInContext(ctx);
  const run = s => vm.runInContext(s, ctx);
  run("state.me={id:'synthetic-open-user',username:'<用户>'};readRoute();state.page='review'");
  run('globalThis.__root={innerHTML:"",children:[],querySelector(){return null},querySelectorAll(){return []},classList:{contains(){return false}},contains(){return true}}');
  nodes.set('#content-review', run('globalThis.__root'));
  run(`globalThis.__seen=[]; globalThis.__hold=()=>false; globalThis.__revision=1; globalThis.__title='合成标题甲'; globalThis.__prompt='旧提示词';
    globalThis.__fail=()=>false;
    globalThis.__answer=path=>{
      if(path==='/sync-marker') return {revision:globalThis.__revision};
      if(path.startsWith('/review/ai/tags')) return {dimensions:[],tags:{}};
      if(path.startsWith('/review/ai?')) return {account:'V字',configured:false,weekly:[]};
      if(globalThis.__fail(path)) throw Object.assign(new Error('暂时无法连接网站'),{code:'NETWORK_UNAVAILABLE'});
      if(path.startsWith('/review/prompts/current?')) return {items:[{id:'p1',account:'V字',status:'active',scope:'global',prompt_key:'longform_write',
        version:1,content_md:globalThis.__prompt}],has_more:false,read_revision:globalThis.__revision};
      if(path.startsWith('/review/articles?')) return {items:[{id:'a1',account:'V字',title:globalThis.__title,published_at:'2026-12-10T08:00:00Z'}],
        has_more:false,read_revision:globalThis.__revision};
      return {items:[],has_more:false,read_revision:globalThis.__revision};
    };
    ${reviewBundleFake}
    globalThis.__site=path=>path.startsWith('/review/bundle?')?globalThis.__bundled(path,globalThis.__answer):globalThis.__answer(path);
    apiNetwork=(path,o={})=>{ path=String(path); globalThis.__seen.push(path);
      const signal=o.context?.controller?.signal;
      if(signal?.aborted) return Promise.reject(new DOMException('请求已取消','AbortError'));
      if(!globalThis.__hold(path)) return Promise.resolve().then(()=>globalThis.__site(path));
      return new Promise((resolve,reject)=>{ (globalThis.__waiting ||= []).push(()=>{ try { resolve(globalThis.__site(path)); } catch (error) { reject(error); } });
        signal?.addEventListener('abort',()=>reject(new DOMException('请求已取消','AbortError'))); });
    };`);
  // 重开：换一次登录周期，内存里读过的都作废，只剩手机里存的。
  const reopen = () => run("runtime.sessionEpoch++; globalThis.__seen=[]; globalThis.__waiting=[]");
  const release = () => run("for (const go of globalThis.__waiting.splice(0)) go()");
  return {run, reopen, release, copied, html:() => nodes.get('#content-review').innerHTML};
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
  assert.equal(c.run('globalThis.__seen').some(path => path.startsWith('/review/bundle')), false);
  assert.equal(c.run('pageReadState().open'), true, 'sync status does not claim synced before the copy is checked');
  c.run('globalThis.__hold=()=>false'); c.release();
  await opening; await kept();
  assert.equal(c.run('pageReadState().open'), false);
  const seen = c.run('globalThis.__seen');
  assert.ok(seen.includes('/sync-marker'), 'still asks the site: ' + seen.join(','));
  assert.equal(seen.some(path => path.startsWith('/review/bundle')), false, 'unchanged revision skips the full read');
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
  assert.ok(c.run('globalThis.__seen').some(path => path.startsWith('/review/bundle')));
  assert.match(c.html(), /合成标题乙/);
  assert.doesNotMatch(c.html(), /合成标题甲/);
  c.reopen();
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.equal(c.run('globalThis.__seen').some(path => path.startsWith('/review/bundle')), false, 'the new copy was kept');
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

test('改号后读失败一次：记成没核对上，同步状态不说已同步；补读失败还记着，补读成功换成新的才去掉', async () => {
  const c = client();
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  c.reopen();
  c.run("globalThis.__revision=2; globalThis.__title='合成标题乙'; globalThis.__fail=path=>path.startsWith('/review/snapshots')");
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.match(c.html(), /合成标题甲/);
  assert.equal(c.run('vm.stale'), true);
  assert.equal(c.run('pageReadState().behind'), true, 'auto sync must re-read later instead of saying synced');
  // 自动同步补读（静悄悄地）：先把标记放下再读，又失败了要记回去。
  c.run('markPageBehind(false); globalThis.__quiet=beginPageRequests(); globalThis.__quiet.silent=true');
  await c.run('loadContentReview(globalThis.__quiet)');
  assert.equal(c.run('pageReadState().behind'), true, 'a failed quiet retry keeps the mark');
  c.run("globalThis.__fail=()=>false; markPageBehind(false); globalThis.__quiet=beginPageRequests(); globalThis.__quiet.silent=true");
  await c.run('loadContentReview(globalThis.__quiet)');
  assert.match(c.html(), /合成标题乙/);
  assert.equal(c.run('pageReadState().behind'), false);
  // 点刷新读成功也去掉标记。
  c.run("globalThis.__fail=path=>path.startsWith('/review/snapshots'); globalThis.__revision=3");
  await c.run('reloadContentReview()');
  assert.equal(c.run('pageReadState().behind'), true);
  c.run('globalThis.__fail=()=>false');
  await c.run('reloadContentReview()');
  assert.equal(c.run('pageReadState().behind'), false);
});

test('摆着手机里那份时点复制：等核对完再复制，复制到的是网站上现在的', async () => {
  const c = client();
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  c.reopen();
  c.run("globalThis.__revision=2; globalThis.__prompt='新提示词'; globalThis.__hold=()=>true");
  const opening = c.run('loadContentReview(beginPageRequests())');
  await kept();
  c.run(`globalThis.__status={textContent:'',isConnected:true,classList:{add(){ globalThis.__waitShown=true; },remove(){}}};
    globalThis.__button={dataset:{promptId:'p1'},disabled:false,isConnected:true,
      closest:()=>({querySelector:()=>globalThis.__status})}`);
  const copying = c.run('copyPromptButton(globalThis.__button)');
  await kept();
  assert.equal(c.copied.length, 0, 'nothing is copied while the old copy is still on screen');
  assert.equal(c.run('globalThis.__waitShown'), true);
  c.run('globalThis.__hold=()=>false'); c.release();
  await opening; await copying;
  assert.deepEqual(c.copied, ['新提示词']);
});

test('退出登录后，等着存的副本不再写回去', async () => {
  const c = client();
  const loading = c.run('loadContentReview(beginPageRequests())');
  await loading;
  // 刚读完、还没到存副本的时候就退出：登录轮次换了、身份清空、手机里的副本清掉。
  c.run("runtime.sessionEpoch++; state.me=null; localCopies.clear('review/')");
  await kept();
  c.reopen();
  c.run("state.me={id:'synthetic-open-user',username:'<用户>'}; globalThis.__hold=()=>true");
  void c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.equal(c.run('vm.loading'), true, 'nothing was written back after sign-out');
});

test('手册里两段同名的提示词：按「手册 + 第几段」区分，重开后点第二段复制到的是第二段；认不准就不复制', async () => {
  const page = renderPromptPage({prompts:[], playbooks:[{id:'b1', content_md:'## 写文提示词\n第一段正文\n## 写文提示词\n第二段正文'}]}, {});
  assert.deepEqual([...page.matchAll(/data-prompt-block="([^"]+)"/g)].map(m => m[1]), ['b1:0', 'b1:1']);
  const c = client();
  await c.run('loadContentReview(beginPageRequests())');
  await kept();
  c.reopen();
  c.run("globalThis.__revision=2; globalThis.__hold=()=>true");
  const opening = c.run('loadContentReview(beginPageRequests())');
  await kept();
  // 核对完页面整块重画：旧按钮不在了，新页面上两段同名。
  c.run(`globalThis.__mkCard=(block,text)=>{ const status={textContent:'',isConnected:true,classList:{add(){},remove(){}}};
      const node={querySelector:s=>s==='pre'?{textContent:text}:s==='h2'?{textContent:'写文提示词'}:status, status};
      return {dataset:{promptBlock:block},disabled:false,isConnected:true,closest:()=>node,card:node}; };
    globalThis.__old={dataset:{promptBlock:'b1:1'},disabled:false,isConnected:true,
      closest:()=>({querySelector:s=>s==='pre'?{textContent:'第二段旧正文'}:{textContent:'',classList:{add(){},remove(){}}}})};
    globalThis.__fresh=[__mkCard('b1:0','第一段正文'),__mkCard('b1:1','第二段正文')];
    globalThis.__root.querySelectorAll=s=>s.includes('copy-prompt-block')?globalThis.__fresh:[];`);
  const copying = c.run('copyPromptBlock(globalThis.__old)');
  await kept();
  c.run('globalThis.__old.isConnected=false; globalThis.__hold=()=>false'); c.release();
  await opening; await copying;
  assert.deepEqual(c.copied, ['第二段正文']);
  // 认不准（同一个位置出现两次）：不复制，提示重新点。
  c.reopen();
  c.run("globalThis.__revision=3; globalThis.__hold=()=>true; globalThis.__old.isConnected=true");
  const again = c.run('loadContentReview(beginPageRequests())');
  await kept();
  c.run("globalThis.__fresh=[globalThis.__fresh[1], globalThis.__fresh[1]]; globalThis.__fresh[0].card.status.textContent=''");
  const second = c.run('copyPromptBlock(globalThis.__old)');
  await kept();
  c.run('globalThis.__old.isConnected=false; globalThis.__hold=()=>false'); c.release();
  await again; await second;
  assert.equal(c.copied.length, 1, 'an ambiguous match copies nothing');
  // 认不准时提示走页面底部的小条（这里没有页面）；新按钮旁不会写「已复制」。
  assert.equal(c.run('globalThis.__fresh[0].card.status.textContent'), '');
});
