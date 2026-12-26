import {frontendSource,reviewBundleFake} from './frontend-client.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const source = await frontendSource();
function client(search=''){
 const events={},windowEvents={},nodes=new Map(),entries=['http://localhost/'+search];let index=0;
 const location={href:entries[0],search};
 const locate=url=>{location.href=String(url);location.search=new URL(url).search};
 const node=()=>({innerHTML:'',firstChild:null,querySelectorAll(){return []},contains(){return false},style:{},setAttribute(){}});
 for(const id of ['#app','#overlay','#page-content'])nodes.set(id,node());
 const document={querySelector:s=>nodes.get(s)||null,querySelectorAll:()=>[],addEventListener:(k,f)=>events[k]=f,body:{style:{}},activeElement:null};
 const history={replaceState:(_,__,url)=>{entries[index]=String(url);locate(url)},pushState:(_,__,url)=>{entries.splice(++index);entries[index]=String(url);locate(url)}};
 const ctx=vm.createContext({AbortController, AbortSignal, DOMException, Headers,structuredClone,document,window:{addEventListener:(k,f)=>windowEvents[k]=f,scrollTo(){},setInterval(){return 0},clearInterval(){}},location,history,localStorage:{getItem(){return null},setItem(){}},URL,URLSearchParams,Intl,console,requestAnimationFrame(){},setTimeout,clearTimeout});
 new vm.Script(source).runInContext(ctx);const run=s=>vm.runInContext(s,ctx);
 run("state.accounts=[{id:'a',platform:'zhihu',name:'<账号>',active:true}];state.me={id:'synthetic-ui-user',username:'<用户>'}");
 return {run,nodes,location,events,windowEvents,back(){locate(entries[--index]);windowEvents.popstate()},forward(){locate(entries[++index]);windowEvents.popstate()}};
}
test('legacy settings routes canonicalize while supported filters and account survive login restoration',()=>{
 for(const [route,tab] of [['management','todo'],['accounts','todo'],['keys','ai'],['settings','todo'],['settings&tab=accounts','todo'],['settings&tab=keys','ai'],['settings&tab=log','log'],['settings&tab=bad','todo']]){
  const c=client('?page='+route+'&account=a&q=%3C词%3E&platform=zhihu&sort=reads&order=asc&list_page=2&page_size=10&columns=reads,as_of');
  c.run('readRoute();updateRoute()');
  assert.equal(c.run('state.page'),'settings');assert.equal(c.run('state.settingsTab'),tab);assert.equal(c.run('state.account'),'a');
  const params=new URL(c.location.href).searchParams;
  assert.equal(params.has('q'),false);
  assert.equal(params.get('tab'),tab);
  assert.equal(c.run('state.filters.platform'),'zhihu');
  assert.equal(c.run('state.filters.sort'),'reads');
 }
});
test('page and tab history restores settings and the page that opened it on popstate',()=>{
 const c=client('?page=articles&q=hello&account=a');c.run('readRoute();updateRoute();renderShell=()=>{}');
 assert.equal(c.run('state.page'),'review');
 c.run("navigate('settings','keys')");assert.equal(c.run('state.settingsTab'),'ai');
 c.run("navigate('settings','appearance')");c.run("navigate('settings','keys')");
 // 换设置分类不多记一步：退一次就回到打开设置的那一页。
 c.back();assert.equal(c.run('state.page'),'review');assert.equal(c.run('state.account'),'a');
 c.forward();assert.equal(c.run('state.page'),'settings');assert.equal(c.run('state.settingsTab'),'ai');
 c.run("navigate('reviews')");assert.equal(c.run('state.page'),'review');assert.match(c.location.search,/page=review/);
});
test('a late old settings response cannot overwrite a newer page or its loading state',async()=>{
 const c=client();c.run("let finish;api=path=>path==='/api-keys'?Promise.resolve([]):new Promise(resolve=>finish=resolve);state.page='settings';state.settingsTab='log';let pending=renderPage()");
 assert.match(c.nodes.get('#page-content').innerHTML,/class="skeleton"/);
 c.run("state.settingsTab='security'");await c.run('renderPage()');assert.match(c.nodes.get('#page-content').innerHTML,/password-form/);
 c.run("finish([{action:'late-response',actor:'old'}])");await c.run('pending');assert.doesNotMatch(c.nodes.get('#page-content').innerHTML,/late-response/);assert.match(c.nodes.get('#page-content').innerHTML,/password-form/);
});
test('migrated account/security/log templates and unified header retain controls and escape business values',()=>{
 const c=client();assert.match(c.run('renderAccounts()'),/&lt;账号&gt;/);assert.match(c.run('renderAccounts()'),/data-action="edit-account"/);
 const security=c.run('renderSecurity()');for(const name of ['currentPassword','newPassword','confirmPassword'])assert.match(security,new RegExp('name="'+name+'"'));
 assert.match(security,/&lt;用户&gt;/);assert.match(security,/data-action="logout"/);
 assert.match(c.run("renderAudit([{action:'<action>',actor:'<actor>',entity_id:'<id>'}])"),/&lt;action&gt;/);assert.doesNotMatch(c.run("renderAudit([{action:'x',actor:'<actor>',entity_id:'<id>'}])"),/<actor>|&lt;id&gt;/);
 assert.match(c.run('renderKeys([])'),/供自动化工具/);
 assert.match(c.run('renderKeys([])'),/data-action="new-key"/);
 c.run("state.page='review';state.account='V字';renderShell()");
 assert.match(c.nodes.get('#app').innerHTML,/id="page-header"[^>]*>[\s\S]*<h1>内容复盘<\/h1>/);
});
test('内容复盘的 V字 / Z极客 是页里的顶部标签：只换这一块、读过的马上显示；AI 日报不再切账号',async()=>{
 const review=client('?page=review&review_article=article-1');
 review.run('readRoute()');
 assert.equal(review.run('state.account'),'V字');
 assert.doesNotMatch(review.run('renderPageHeader()'),/review-account|<select|page-account-pill/);
 const first=review.run('renderContentReview(state.account)');
 assert.match(first,/class="page-tabs segmented review-account-tabs" role="group" aria-label="切换账号"/);
 assert.match(first,/data-review-account="V字" aria-pressed="true">V字<\/button>/);
 assert.match(first,/data-review-account="Z极客" aria-pressed="false">Z极客<\/button>/);
 review.run('globalThis.__root={innerHTML:"",children:[],querySelector(){return null},querySelectorAll(){return []},classList:{contains(){return false}},contains(){return true}}');
 review.nodes.set('#content-review',review.run('globalThis.__root'));
 // 合成网站：一次读完的答案照一页页的拼（见 frontend-client.mjs）。
 review.run(reviewBundleFake+';globalThis.__site=revision=>path=>{ globalThis.__seen.push(String(path)); const page=()=>({items:[],has_more:false,read_revision:revision});'+
  'return path==="/sync-marker"?{revision}:String(path).startsWith("/review/bundle?")?globalThis.__bundled(String(path),page):page(); };');
 review.run('globalThis.__seen=[]; apiNetwork=async path=>globalThis.__site(1)(path);');
 await review.run('loadContentReview({})');
 assert.match(review.run('globalThis.__seen.join("\\n")'),/\/review\/bundle\?account=V%E5%AD%97&resources=articles,/);
 assert.match(review.nodes.get('#content-review').innerHTML,/data-review-account="V字" aria-pressed="true"/);
 assert.doesNotMatch(review.nodes.get('#content-review').innerHTML,/正在读取完整数据/);
 review.run('globalThis.__seen=[]');
 await review.run('switchReviewAccount("Z极客")');
 const z=new URL(review.location.href).searchParams;
 assert.equal(review.run('state.account'),'Z极客');
 assert.equal(z.get('page'),'review');
 assert.equal(z.get('account'),'Z极客');
 assert.equal(z.has('review_article'),false);
 const seen=review.run('globalThis.__seen.join("\\n")');
 assert.match(seen,/\/review\/bundle\?account=Z%E6%9E%81%E5%AE%A2&resources=articles,snapshots,reports,/);
 assert.doesNotMatch(seen,/account=V%E5%AD%97/);
 // 手册不分账号：全站修改号没变，就接着用 V字 那时读到的，不再下载。
 assert.doesNotMatch(seen,/resources=playbooks/);
 assert.match(seen,/\/sync-marker/);
 // 切回读过的 V字、修改号没变：只问一下修改号，整份资料不再读；标题分类改了不涨修改号，所以照样读。
 review.run('globalThis.__seen=[]');
 await review.run('switchReviewAccount("V字")');
 assert.equal(review.run('globalThis.__seen.filter(p=>!p.startsWith("/review/ai?")).sort().join(",")'),'/review/ai/tags?account=V%E5%AD%97,/sync-marker');
 // 修改号变了：后台整份重读，手册也重读。
 review.run('globalThis.__seen=[]; apiNetwork=async path=>globalThis.__site(2)(path);');
 await review.run('switchReviewAccount("Z极客")');
 const changed=review.run('globalThis.__seen.join("\\n")');
 assert.match(changed,/\/review\/bundle\?account=Z%E6%9E%81%E5%AE%A2&resources=articles,/);
 assert.match(changed,/\/review\/bundle\?account=Z%E6%9E%81%E5%AE%A2&resources=playbooks$/m);
 assert.match(review.nodes.get('#content-review').innerHTML,/data-review-account="Z极客" aria-pressed="true"/);
 // 切回读过的 V字：网站还没答也马上画出来，不摆「正在读取」。
 review.run('globalThis.__seen=[]; apiNetwork=path=>{ globalThis.__seen.push(String(path)); return new Promise(()=>{}); };');
 review.run('switchReviewAccount("V字")');
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(new URL(review.location.href).searchParams.get('account'),'V字');
 assert.match(review.nodes.get('#content-review').innerHTML,/data-review-account="V字" aria-pressed="true"/);
 assert.doesNotMatch(review.nodes.get('#content-review').innerHTML,/正在读取/);
 assert.match(review.run('globalThis.__seen.join("\\n")'),/\/sync-marker/,'background check still asks the site');
 // 没读过的账号才等。
 review.run('switchReviewAccount("鱼见")');
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.match(review.nodes.get('#content-review').innerHTML,/正在读取完整数据/);
 assert.match(review.nodes.get('#content-review').innerHTML,/当前查看：鱼见/);
 assert.equal(review.run('state.account'),'鱼见');
 const reports=client('?page=ai-reports');
 reports.run('readRoute();renderShell()');
 assert.doesNotMatch(reports.nodes.get('#app').innerHTML,/review-account|<select|page-account-pill/);
 const todos=client('?page=todos');
 todos.run('readRoute()');
 assert.doesNotMatch(todos.run('renderPageHeader()'),/review-account/);
 const extra=client('?page=review&account='+encodeURIComponent('鱼见'));
 extra.run('readRoute()');
 const tabs=extra.run('renderContentReview(state.account)');
 assert.match(tabs,/data-review-account="V字" aria-pressed="false"[\s\S]*data-review-account="Z极客" aria-pressed="false"[\s\S]*当前查看：鱼见/);
 assert.equal((tabs.match(/data-review-account=/g)||[]).length,2);
});


test('登录后手机和电脑顶栏都直接显示鱼搭子头像和名称，更多菜单只留复盘和日报',()=>{
 for (const login of [false,true]) {
  const c=client();
  c.run(`state.me.login=${login};state.page='review';renderShell()`);
  const html=c.nodes.get('#app').innerHTML;
  const mobile=html.split('<header class="mobile-bar">')[1].split('</header>')[0];
  const desktop=c.run('renderPageHeader()');
  for (const header of [mobile.split('</details>')[1],desktop]) {
   assert.equal(/<a class="buddy-entry" href="\?page=buddy" data-nav="buddy"[^>]*><img [^>]*src="\/buddy-thumb-2\.webp"[^>]*><span>鱼搭子<\/span><\/a>/.test(header),login);
  }
  const menu=mobile.split('</details>')[0];
  assert.doesNotMatch(menu,/data-nav="buddy"|鱼搭子/);
  assert.match(menu,/data-nav="review"/);
  assert.match(menu,/data-nav="ai-reports"/);
  assert.equal((mobile.match(/data-nav="buddy"/g)||[]).length,Number(login));
  if (!login) assert.doesNotMatch(html,/data-nav="buddy"|buddy-thumb/);
 }
});

test('账号安全只列聊天设备，未开通本机也可撤销，点取消或读取失败不会误撤',async()=>{
 const c=client();
 c.run(`state.me.login=true;api=async()=>({});
  const calls=[],devices=[{id:'demo',label:'<合成手机>',current:false,allowed_at:'2026-12-25T08:00:00Z'}];
  apiNetwork=async(path,opts)=>{calls.push([path,opts]);return {state:'none',devices}};
  globalThis.confirm=()=>false;toast=()=>{};
  const demoCard={hasAttribute:()=>false,setAttribute(){},removeAttribute(){},isConnected:true};
  const target={closest:()=>demoCard,dataset:{current:'false',name:'合成手机',opened:'16:00'}};
  const revoke=()=>actions['buddy-device-revoke']({target,id:'demo'});`);
 const html=await c.run('siteLoginAccountTab()');
 assert.match(html,/鱼搭子聊天设备/);assert.match(html,/&lt;合成手机&gt;/);assert.match(html,/data-action="buddy-device-revoke"/);
 await c.run('revoke()');assert.equal(c.run('calls.length'),1);
 await c.run(`globalThis.confirm=()=>true;
   apiNetwork=async(path,opts)=>{calls.push([path,opts]);return opts.method==='POST'?{revoked:true}:{devices:[]}};
   revoke()`);
 assert.equal(c.run('calls[1][0]'),'/auth/buddy-chat-devices/revoke');
 assert.equal(c.run('calls[1][1].body.id'),'demo');
 assert.match(c.run('demoCard.outerHTML'),/还没有设备/);
 assert.match(await c.run('apiNetwork=async()=>{throw new Error()};siteLoginAccountTab()'),/没读到设备清单/);
});
