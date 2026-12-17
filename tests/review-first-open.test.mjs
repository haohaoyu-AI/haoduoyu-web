import {frontendSource,reviewBundleFake} from './frontend-client.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// 2026-12-17 内容复盘第一次打开、有新内容时提速：一次读完（两组同时取），手册以外那组先到就先画；不等身份核实；
// 网站没有一次读完（旧版）就退回一页页读。合成数据，假网站。
const source = await frontendSource();
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const kept = () => new Promise(resolve => setTimeout(resolve, 260));
function client() {
  const nodes = new Map(), location = {href:'http://localhost/?page=review&account=V%E5%AD%97&review_section=articles',
    search:'?page=review&account=V%E5%AD%97&review_section=articles'};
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
  run("state.me={id:'synthetic-first-open',username:'<用户>'};readRoute();state.page='review'");
  run('globalThis.__root={innerHTML:"",children:[],querySelector(){return null},querySelectorAll(){return []},classList:{contains(){return false}},contains(){return true}}');
  nodes.set('#content-review', run('globalThis.__root'));
  // 假网站：一页页的答案；一次读完照它拼（frontend-client.mjs）。__hold 住的请求等 release()，__fail 的那一类读不到。
  run(`globalThis.__seen=[]; globalThis.__opts=[]; globalThis.__hold=()=>false; globalThis.__fail=()=>false; globalThis.__noBundle=false;
    globalThis.__down=()=>false; globalThis.__unauth=()=>false; globalThis.__waiting=[];
    ${reviewBundleFake}
    globalThis.__answer=path=>{
      if(path==='/sync-marker') return {revision:1};
      if(path.startsWith('/review/ai/tags')) return {dimensions:[],tags:{}};
      if(path.startsWith('/review/ai?')) return {account:'V字',configured:false,weekly:[]};
      if(globalThis.__fail(path)) throw Object.assign(new Error('暂时无法连接网站'),{code:'NETWORK_UNAVAILABLE'});
      if(path.startsWith('/review/articles?')) return {items:[{id:'a1',account:'V字',title:'合成标题甲',published_at:'2026-12-10T08:00:00Z'}],
        has_more:false,read_revision:1};
      if(path.startsWith('/review/playbooks?')) return {items:[{id:'b1',account:'V字',status:'active',version:1,published_on:'2026-12-01',
        rules:[{rule_id:'R1',section:'title',text:'合成规则一'}]}],has_more:false,read_revision:1};
      return {items:[],has_more:false,read_revision:1};
    };
    globalThis.__site=path=>{
      if(!path.startsWith('/review/bundle?')) return globalThis.__answer(path);
      if(globalThis.__noBundle) throw Object.assign(new Error('内容复盘接口不存在'),{status:404,code:'NOT_FOUND'});
      if(globalThis.__down(path)) throw Object.assign(new Error('网站一时出错'),{status:503});
      if(globalThis.__unauth(path)) throw Object.assign(new Error('请先登录'),{status:401,code:'UNAUTHORIZED'});
      return globalThis.__bundled(path,globalThis.__answer);
    };
    apiNetwork=(path,o={})=>{ path=String(path); globalThis.__seen.push(path); globalThis.__opts.push(o);
      const signal=o.context?.controller?.signal;
      if(signal?.aborted) return Promise.reject(new DOMException('请求已取消','AbortError'));
      if(!globalThis.__hold(path)) return Promise.resolve().then(()=>globalThis.__site(path));
      return new Promise((resolve,reject)=>{ globalThis.__waiting.push(()=>{ try { resolve(globalThis.__site(path)); } catch (error) { reject(error); } });
        signal?.addEventListener('abort',()=>reject(new DOMException('请求已取消','AbortError'))); });
    };`);
  const release = () => run('for (const go of globalThis.__waiting.splice(0)) go()');
  const reopen = () => run("runtime.sessionEpoch++; globalThis.__seen=[]; globalThis.__waiting=[]");
  return {run, release, reopen, html:() => nodes.get('#content-review').innerHTML};
}
// 看一眼「规则」栏画出来什么样（画完换回原来那栏）。
const bundleReads = "globalThis.__seen.filter(path=>path.startsWith('/review/bundle?'))";
const pageReads = kind => `globalThis.__seen.filter(path=>path.startsWith('/review/${kind}?'))`;
const rulesTab = `(()=>{ const was=vm.secondary; vm.secondary='rules'; paintContentReviewPage(); const html=globalThis.__root.innerHTML;
  vm.secondary=was; paintContentReviewPage(); return html; })()`;

test('第一次打开：手册以外那组先到就先画，规则栏说正在读取；手册到了补齐，这时才存进手机', async () => {
  const c = client();
  c.run("globalThis.__hold=path=>path.endsWith('resources=playbooks')");
  const opening = c.run('loadContentReview(beginPageRequests())');
  await tick();
  const bundles = c.run("globalThis.__seen.filter(path=>path.startsWith('/review/bundle?'))");
  assert.equal(bundles.length, 2, 'two requests at once: ' + bundles.join(','));
  assert.equal(c.run('vm.loading'), false, 'the first group is painted before the playbooks arrive');
  assert.match(c.html(), /合成标题甲/);
  assert.equal(c.run('vm.waiting'), true, 'half a copy is never treated as read');
  assert.match(c.run(rulesTab), /正在读取…/);
  assert.doesNotMatch(c.run(rulesTab), /合成规则一/);
  c.run('globalThis.__hold=()=>false'); c.release();
  await opening; await kept();
  assert.equal(c.run('vm.waiting'), false);
  assert.match(c.run(rulesTab), /合成规则一/);
  // 重开：手机里存的是补齐后的整份，规则栏马上有。
  c.reopen(); c.run('globalThis.__hold=()=>true');
  void c.run('loadContentReview(beginPageRequests())');
  await kept();
  assert.equal(c.run('vm.loading'), false);
  assert.match(c.run(rulesTab), /合成规则一/);
});

test('手册那组读不到：先画的留着，只说没刷新成功，规则栏说没读到；点刷新读到了就补齐', async () => {
  const c = client();
  c.run("globalThis.__fail=path=>path.startsWith('/review/playbooks')");
  c.run("globalThis.__hold=path=>path.endsWith('resources=playbooks')");
  const opening = c.run('loadContentReview(beginPageRequests())');
  await tick();
  c.release();
  await opening;
  assert.match(c.html(), /合成标题甲/, 'what arrived first stays on screen');
  assert.doesNotMatch(c.html(), /内容复盘读取失败/);
  assert.equal(c.run('vm.stale'), true);
  assert.match(c.run(rulesTab), /没读到/);
  c.run('globalThis.__fail=()=>false; globalThis.__hold=()=>false');
  await c.run('reloadContentReview()');
  assert.equal(c.run('vm.stale'), false);
  assert.match(c.run(rulesTab), /合成规则一/);
});

test('网站没有一次读完（旧版回 404）：退回一页页读，这次打开以后都不再先碰它', async () => {
  const c = client();
  c.run('globalThis.__noBundle=true');
  await c.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.match(c.html(), /合成标题甲/);
  assert.match(c.run(rulesTab), /合成规则一/);
  const seen = c.run('globalThis.__seen');
  assert.ok(seen.some(path => path.startsWith('/review/articles?account=')), 'page-by-page reads: ' + seen.join(','));
  c.run("globalThis.__seen=[]");
  await c.run('switchReviewAccount("Z极客")');
  await tick();
  assert.equal(c.run('globalThis.__seen').some(path => path.startsWith('/review/bundle')), false);
  assert.ok(c.run('globalThis.__seen').some(path => path.startsWith('/review/articles?account=Z')));
});

test('一次读完出错（5xx，比如超了计算时间）：退回一页页读，照样读全；这次打开以后不再先碰它', async () => {
  const c = client();
  c.run("globalThis.__down=path=>path.startsWith('/review/bundle?')");
  await c.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.match(c.html(), /合成标题甲/);
  assert.doesNotMatch(c.html(), /内容复盘读取失败/);
  assert.match(c.run(rulesTab), /合成规则一/);
  assert.ok(c.run('globalThis.__seen').some(path => path.startsWith('/review/playbooks?')));
  assert.equal(c.run(bundleReads).length, 2, 'each group touched the bundle once');
  c.run("globalThis.__seen=[]");
  await c.run('switchReviewAccount("Z极客")');
  await tick();
  assert.equal(c.run('globalThis.__seen').some(path => path.startsWith('/review/bundle')), false);
});

test('手机里什么都没存的第一次打开：核实身份那会儿先要的两组，页面开出来接着用，不再重读', async () => {
  const c = client();
  c.run("state.me=null; globalThis.__hold=path=>path.startsWith('/review/bundle?')");
  await c.run('prefetchContentReview()');
  assert.deepEqual([...c.run(bundleReads)], ['/review/bundle?account=V%E5%AD%97&resources=articles,snapshots,reports,benchmark-accounts,' +
    'benchmark-articles,notes,account-health,prompts/current', '/review/bundle?account=V%E5%AD%97&resources=playbooks']);
  assert.ok(c.run('globalThis.__opts').every(o => o.beforeSession && o.suppressAuthRedirect), 'a 401 here never signs anyone out');
  c.run("state.me={id:'synthetic-first-open',username:'<用户>'}; globalThis.__hold=()=>false");
  c.release();
  await c.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.equal(c.run(bundleReads).length, 2, 'the page used what was already asked for');
  assert.match(c.html(), /合成标题甲/);
  assert.match(c.run(rulesTab), /合成规则一/);
});

test('先要的在身份核实前被拒（401）就照常再读一次；换了一次登录（重开）先要的就作废', async () => {
  const c = client();
  c.run("globalThis.__unauth=path=>path.startsWith('/review/bundle?')");
  await c.run('prefetchContentReview()');
  await tick();
  c.run('globalThis.__unauth=()=>false');
  await c.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.equal(c.run(bundleReads).length, 4, 'both asked again: ' + c.run(bundleReads).join(' '));
  assert.equal(c.run(pageReads('articles')).length, 0);
  assert.match(c.run(rulesTab), /合成规则一/);
  const d = client();
  d.run("globalThis.__hold=path=>path.startsWith('/review/bundle?')");
  await d.run('prefetchContentReview()');
  d.run('runtime.sessionEpoch++; globalThis.__hold=()=>false');
  await d.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.equal(d.run(bundleReads).length, 4, 'a new login reads for itself');
  assert.match(d.html(), /合成标题甲/);
});

test('先要的就碰上网站一直不能一次读完（404、503）：每组只碰一次，不再重发，直接一页页读全', async () => {
  for (const broken of ['globalThis.__noBundle=true', "globalThis.__down=path=>path.startsWith('/review/bundle?')"]) {
    const c = client();
    c.run(broken);
    await c.run('prefetchContentReview()');
    await tick();
    await c.run('loadContentReview(beginPageRequests())');
    await tick();
    assert.equal(c.run(bundleReads).length, 2, broken + ': ' + c.run(bundleReads).join(' '));
    assert.equal(c.run(pageReads('articles')).length, 1);
    assert.equal(c.run(pageReads('playbooks')).length, 1);
    assert.match(c.html(), /合成标题甲/);
    assert.match(c.run(rulesTab), /合成规则一/);
  }
});

test('只有一组一次读完出错：只把那一组一页页读，另一组读到的照用，合起来照样核对修改号', async () => {
  const books = client();
  books.run("globalThis.__down=path=>path.endsWith('resources=playbooks')");
  await books.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.equal(books.run(bundleReads).length, 2);
  assert.equal(books.run(pageReads('playbooks')).length, 1);
  for (const kind of ['articles','snapshots','reports','benchmark-accounts','notes','prompts/current'])
    assert.equal(books.run(pageReads(kind)).length, 0, 'the main group is not read again: ' + kind);
  assert.match(books.html(), /合成标题甲/);
  assert.match(books.run(rulesTab), /合成规则一/);
  assert.equal(books.run('vm.stale'), false);
  const main = client();
  main.run("globalThis.__down=path=>path.startsWith('/review/bundle?') && !path.endsWith('resources=playbooks')");
  await main.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.equal(main.run(bundleReads).length, 2);
  assert.equal(main.run(pageReads('articles')).length, 1);
  assert.equal(main.run(pageReads('playbooks')).length, 0, 'the playbooks are not read again');
  assert.match(main.html(), /合成标题甲/);
  assert.match(main.run(rulesTab), /合成规则一/);
  // 一页页读的那组和一次读完的那组修改号对不上：整份重读（这时都一页页读），不拿对不上的拼。
  const mixed = client();
  mixed.run("globalThis.__down=path=>path.endsWith('resources=playbooks'); globalThis.__answerWas=globalThis.__answer;" +
    "globalThis.__answer=path=>{ const answer=globalThis.__answerWas(path); return path.startsWith('/review/playbooks?') && !globalThis.__bumped ?" +
    " (globalThis.__bumped=true, {...answer, read_revision:2}) : answer; }");
  await mixed.run('loadContentReview(beginPageRequests())');
  await tick();
  assert.ok(mixed.run(pageReads('articles')).length >= 1, 'read again in full after the numbers disagreed');
  assert.match(mixed.run(rulesTab), /合成规则一/);
});

test('身份还没核实完：内容复盘的读取（beforeSession）马上发出，其余的照旧等；这时读到 401 不当成登录失效', async () => {
  const calls = [];
  const ctx = vm.createContext({AbortController, AbortSignal, DOMException, Headers, Response, structuredClone, URL, URLSearchParams, Intl, console,
    setTimeout, clearTimeout, requestAnimationFrame(){}, location:{href:'http://localhost/', search:''}, history:{replaceState(){}, pushState(){}},
    document:{querySelector:() => null, querySelectorAll:() => [], addEventListener(){}, body:{style:{}}, activeElement:null},
    window:{addEventListener(){}, scrollTo(){}, setInterval(){ return 0; }, clearInterval(){}}, localStorage:{getItem(){ return null; }, setItem(){}},
    fetch:async path => { calls.push(String(path)); return path.includes('/review/') ?
      Response.json({error:{code:'UNAUTHORIZED',message:'无权访问内容复盘'}}, {status:401}) : Response.json({data:{revision:1}}); }});
  new vm.Script(source).runInContext(ctx);
  const run = s => vm.runInContext(s, ctx);
  run("state.me={id:'synthetic-early',username:'<用户>'}; globalThis.__open=null; runtime.booting=new Promise(resolve=>{ globalThis.__open=resolve; })");
  const early = run("apiNetwork('/review/bundle?account=V%E5%AD%97&resources=playbooks',{beforeSession:true}).then(()=>null,error=>error)");
  const queued = run("apiNetwork('/sync-marker')");
  await tick();
  assert.deepEqual(calls, ['/api/v1/review/bundle?account=V%E5%AD%97&resources=playbooks'], 'only the early read went out');
  const error = await early;
  assert.equal(error.status, 401);
  assert.equal(run('state.me?.id'), 'synthetic-early', 'a 401 before identity is checked does not sign out');
  run('runtime.booting=null; globalThis.__open()');
  assert.equal((await queued).revision, 1);
  assert.deepEqual(calls.slice(1), ['/api/v1/sync-marker']);
});
