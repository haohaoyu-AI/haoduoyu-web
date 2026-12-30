import {createHash} from 'node:crypto';
import {fixture} from './harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp} from '../src/mcp.mjs';
import {digest} from '../src/security.mjs';

const origin='https://site.test',call=(path,init)=>handleMcp(new Request(origin+path,init),{},{origin,db:null,dispatch:null});
test('the Claude connector publishes its OAuth metadata and only registers Claude callbacks',async()=>{
  const meta=await (await call('/.well-known/oauth-authorization-server')).json();
  assert.equal(meta.authorization_endpoint,origin+'/oauth/authorize');assert.deepEqual(meta.code_challenge_methods_supported,['S256']);
  assert.equal((await (await call('/.well-known/oauth-protected-resource')).json()).resource,origin+'/mcp');
  const register=uris=>call('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:uris})});
  assert.equal((await register(['https://evil.test/callback'])).status,400);
  const ok=await register(['https://claude.ai/api/mcp/auth_callback']);assert.equal(ok.status,201);assert.match((await ok.json()).client_id,/^claude-/);
});
test('the approval page needs PKCE and a Claude callback, and allows its form to return to Claude',async()=>{
  const query=extra=>new URLSearchParams({response_type:'code',client_id:'claude-1',redirect_uri:'https://claude.ai/api/mcp/auth_callback',
    code_challenge:'a'.repeat(43),code_challenge_method:'S256',state:'s',...extra});
  const page=await call('/oauth/authorize?'+query());
  assert.equal(page.status,200);assert.match(await page.text(),/同意并连接/);assert.match(page.headers.get('content-security-policy'),/form-action 'self' https:\/\/claude\.ai/);
  await assert.rejects(call('/oauth/authorize?'+query({redirect_uri:'https://evil.test/cb'})),error=>error.status===400);
  await assert.rejects(call('/oauth/authorize?'+query({code_challenge_method:'plain'})),error=>error.status===400);
});

test('approving checks that the form came from this site, also when the browser sends Origin: null',async()=>{
  const body=new URLSearchParams({response_type:'code',client_id:'claude-1',redirect_uri:'https://claude.ai/api/mcp/auth_callback',
    code_challenge:'a'.repeat(43),code_challenge_method:'S256'}).toString();
  const post=headers=>call('/oauth/authorize',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...headers},body});
  await assert.rejects(post({Origin:'https://evil.test'}),error=>error.code==='CSRF');
  await assert.rejects(post({Origin:'null','Sec-Fetch-Site':'cross-site'}),error=>error.code==='CSRF');
  // Past the origin check, without a logged-in owner (no database here) the page asks to log in first.
  assert.match(await (await post({Origin:'null','Sec-Fetch-Site':'same-origin'})).text(),/需要管理员登录/);
});
test('ChatGPT and Codex on this computer may connect too; other callbacks may not',async()=>{
  const register=uri=>call('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[uri]})});
  for(const uri of ['http://localhost:1455/callback','http://127.0.0.1:5555/callback','https://chatgpt.com/connector_platform_oauth_redirect'])
    assert.equal((await register(uri)).status,201,uri);
  for(const uri of ['http://evil.test/callback','https://chatgpt.com.evil.test/connector','http://localhost.evil.test/cb'])
    assert.equal((await register(uri)).status,400,uri);
  const page=await call('/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:'c',redirect_uri:'http://localhost:1455/callback',
    code_challenge:'a'.repeat(43),code_challenge_method:'S256'}));
  assert.match(await page.text(),/让 Codex（本机） 连接/);assert.match(page.headers.get('content-security-policy'),/http:\/\/localhost:1455/);
});

test('Muse may connect through its one exact callback; anything merely close to it may not',async()=>{
  const muse='https://agent.meta.ai/api/hatch/oauth/callback';
  const register=uris=>call('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:uris})});
  const query=uri=>'/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:'c',redirect_uri:uri,code_challenge:'a'.repeat(43),code_challenge_method:'S256',state:'s'});
  const ok=await register([muse]);
  assert.equal(ok.status,201);assert.deepEqual((await ok.json()).redirect_uris,[muse]);
  const page=await call(query(muse)),html=await page.text();
  assert.equal(page.status,200);assert.match(html,/让 Muse 连接好多鱼工作台/);assert.match(html,/撤销「Muse 连接器」/);
  assert.match(page.headers.get('content-security-policy'),/form-action 'self'[^;]* https:\/\/agent\.meta\.ai[ ;]/);
  const near=[
    muse+'/',muse+'/extra',muse+'/../callback',muse+'2',muse.slice(0,-1),                       // 结尾多斜杠、多一段路径、多或少一个字符
    'https://agent.meta.ai/api/hatch/oauth','https://agent.meta.ai/api/hatch/oauth/','https://agent.meta.ai/','https://agent.meta.ai', // 只到前缀或域名
    'https://agent.meta.ai/api/hatch/oauth/callback/','https://agent.meta.ai//api/hatch/oauth/callback','https://agent.meta.ai/api/hatch/oauth/./callback',
    muse+'?',muse+'?x=1',muse+'?code=1',muse+'#',muse+'#frag',muse+'?x=1#frag',                     // 查询串、片段
    'http://agent.meta.ai/api/hatch/oauth/callback',                                              // http
    'https://www.agent.meta.ai/api/hatch/oauth/callback','https://meta.ai/api/hatch/oauth/callback','https://agent2.meta.ai/api/hatch/oauth/callback',
    'https://evil.agent.meta.ai/api/hatch/oauth/callback','https://agent.meta.ai.evil.test/api/hatch/oauth/callback','https://agent-meta.ai/api/hatch/oauth/callback',
    'https://agent.meta.ai.:443/api/hatch/oauth/callback','https://agent.meta.ai./api/hatch/oauth/callback','https://agent.meta.ai:443/api/hatch/oauth/callback',
    'https://agent.meta.ai:8443/api/hatch/oauth/callback','https://user@agent.meta.ai/api/hatch/oauth/callback','https://agent.meta.ai@evil.test/api/hatch/oauth/callback',
    'HTTPS://agent.meta.ai/api/hatch/oauth/callback','https://Agent.Meta.ai/api/hatch/oauth/callback','https://AGENT.META.AI/api/hatch/oauth/callback', // 大小写
    'https://agent.meta.ai/API/hatch/oauth/callback','https://agent.meta.ai/api/hatch/oauth/Callback','https://agent.meta.ai/api/Hatch/OAuth/callback',
    'https://agent.meta.ai/api/hatch/oauth/callbac%6b','https://agent.meta.ai/api/hatch/oauth%2Fcallback',' '+muse,muse+' ',muse+'\n',muse+'\t','\u200b'+muse,
    'https://аgent.meta.ai/api/hatch/oauth/callback',                                             // 第一个字母是西里尔字母
  ];
  for(const uri of near) {
    assert.equal((await register([uri])).status,400,JSON.stringify(uri));
    await assert.rejects(call(query(uri)),error=>error.status===400,JSON.stringify(uri));
    // 和合规的地址一起报上来也整批拒绝。
    assert.equal((await register([muse,uri])).status,400,JSON.stringify(uri));
  }
  // 不是字符串的也不收。
  for(const uri of [[muse],{href:muse},null,0])assert.equal((await register([uri])).status,400,JSON.stringify(uri));
  // 原有的三家照旧。
  for(const [uri,who] of [['https://claude.ai/api/mcp/auth_callback','Claude'],['https://claude.com/api/mcp/auth_callback','Claude'],
    ['https://chatgpt.com/connector_platform_oauth_redirect','ChatGPT'],['http://localhost:1455/callback','Codex（本机）'],['http://127.0.0.1:5555/callback','Codex（本机）'],
    ['http://[::1]:9/cb','Codex（本机）']]) {
    assert.equal((await register([uri])).status,201,uri);
    assert.match(await (await call(query(uri))).text(),new RegExp('让 '+who.replace(/[（）]/g,'.')+' 连接好多鱼工作台'),uri);
  }
  for(const uri of ['https://claude.ai/api/mcp/auth_callback/','https://claude.ai/api/mcp/auth_callback?x=1','https://claude.ai.evil.test/api/mcp/auth_callback',
    'https://evil.test/callback','https://chatgpt.com.evil.test/connector','http://localhost.evil.test/cb'])assert.equal((await register([uri])).status,400,uri);
  // 被拒时的说明里带上 Muse。
  assert.match((await (await register(['https://evil.test/cb'])).json()).error_description,/Claude、ChatGPT、Muse、Grok Bot 或本机助理/);
});

test('an owner MCP token cannot dispatch archive calls but can still dispatch legacy review', async () => {
  const token = 'hdy_' + 'a'.repeat(64);
  const owner = 'synthetic-owner';
  const statements = [];
  const dispatched = [];
  const db = {
    prepare(sql) {
      statements.push(sql);
      return {bind(...args) {
        return {
          async first() {
            assert.deepEqual(args, [digest(token)]);
            return {id: 'synthetic-key', account_ids_json: '[]', permissions_json: JSON.stringify(['mcp', 'owner:' + owner])};
          },
          async run() {},
        };
      }};
    },
  };
  const dispatch = {handle: async request => {
    dispatched.push(new URL(request.url).pathname);
    return Response.json({data: {items: []}});
  }};
  async function request(method, path) {
    const response = await handleMcp(new Request(origin + '/mcp', {
      method: 'POST', headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name: 'api_request', arguments: {method, path},
      }}),
    }), {}, {origin, db, dispatch});
    assert.equal(response.status, 200);
    return (await response.json()).result;
  }
  for (const [method, path] of [
    ['GET', '/review/archive'], ['GET', '/review/archive/items?kind=article'],
    ['POST', '/review/archive/imports/apply'], ['GET', '/%2e/review/archive/items'],
  ]) {
    const result = await request(method, path);
    assert.equal(result.isError, true, path);
    assert.match(result.content[0].text, /这个接口不对连接器开放/);
  }
  assert.deepEqual(dispatched, []);
  assert.equal(statements.length, 4);
  assert.ok(statements.every(sql => /^SELECT .*matrix_api_keys/.test(sql)));
  const allowed = await request('GET', '/review/articles?account=V%E5%AD%97');
  assert.equal(allowed.isError, undefined);
  assert.deepEqual(JSON.parse(allowed.content[0].text), {items: []});
  assert.deepEqual(dispatched, ['/api/v1/review/articles']);
});

test('one-page is retired for connectors: every call is refused before it reaches the site',async()=>{
  const owner='synthetic-owner',token='hdy_'+'b'.repeat(64),requests=[];
  const db={prepare(){return {bind(){return {async first(){return {id:'key',account_ids_json:'[]',
    permissions_json:JSON.stringify(['mcp','owner:'+owner])};},async run(){}};}};}};
  async function call(method,path) {
    const request=new Request(origin+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+token},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'api_request',arguments:{method,path}}})});
    const res=await handleMcp(request,{DAILY_NOTES_OWNER_ID:owner},{origin,db,dispatch:{handle:async request=>{
      requests.push([request.method,new URL(request.url).pathname]);
      return Response.json({data:{current:null}});
    }}});
    return (await res.json()).result;
  }
  for(const [method,path] of [['GET','/ai-reports/one-page'],['PATCH','/ai-reports/one-page'],['GET','/ai-reports/one-page/status'],['PUT','/ai-reports/one-page']]) {
    const result=await call(method,path);
    assert.equal(result.isError,true,method+' '+path);
    assert.match(result.content[0].text,/一页纸已停用/);
  }
  assert.deepEqual(requests,[]);
});

test('focus_summary reads the focus summary as the owner', async () => {
  const token = 'hdy_' + 'b'.repeat(64), seen = [];
  const db = {prepare() { return {bind() { return {
    async first() { return {id: 'k', account_ids_json: '[]', permissions_json: JSON.stringify(['mcp', 'owner:o'])}; },
    async run() {},
  }; }}; }};
  const dispatch = {handle: async request => { seen.push(new URL(request.url).pathname + new URL(request.url).search); return Response.json({data: {total_seconds: 60}}); }};
  const response = await handleMcp(new Request(origin + '/mcp', {method: 'POST', headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'focus_summary', arguments: {period: 'week', date: '2026-12-05', label: '工作'}}})}),
  {}, {origin, db, dispatch});
  const result = (await response.json()).result;
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /"total_seconds": 60/);
  assert.deepEqual(seen, ['/api/v1/focus/summary?period=week&date=2026-12-05&label=%E5%B7%A5%E4%BD%9C']);
});

test('temporary registration feedback identifies the first rejected callback without returning secrets',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-29T08:00:00Z')});
  const local='http://localhost:8787/callback';
  const register=redirect_uris=>call('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris})});
  async function rejected(uris){
    const res=await register(uris);
    assert.equal(res.status,400);
    const {error,error_description:message}=await res.json();
    assert.equal(error,'invalid_redirect_uri');
    assert.doesNotMatch(message,/PRIVATE|[<>\r\n]|state=|token=/);
    assert.ok(message.length<350);
    return message;
  }
  const ok=await register([local]);
  assert.equal(ok.status,201);
  assert.deepEqual((await ok.json()).redirect_uris,[local]);
  const mixed=[local,'https://PRIVATE:PRIVATE@agent.example.org/api/oauth/callback?state=PRIVATE#PRIVATE'];
  const feedback=await rejected(mixed);
  assert.match(feedback,/第 2 项.*共 2 项.*https:\/\/agent\.example\.org\/api\/oauth\/callback/);
  assert.doesNotMatch(feedback,/8787/);
  assert.match(await rejected([local+'?token=PRIVATE']),/第 1 项.*localhost:8787\/callback.*查询参数/);
  assert.match(await rejected(['https://agent.example.org/PRIVATE/callback']),/example\.org\/…\/callback/);
  assert.match(await rejected([' '+local]),/空白/);
  assert.match(await rejected(['grok://oauth/callback']),/grok:\/\/oauth\/callback/);
  assert.match(await rejected(['<PRIVATE>']),/格式/);
  assert.match(await rejected([null]),/字符串/);
  assert.match(await rejected([]),/空数组/);
  assert.match(await rejected(local),/数组/);
  assert.match(await rejected(undefined),/缺少/);
  assert.match(await rejected(['PRIVATE'.repeat(1000)]),/过长/);
  assert.match(await rejected(['https://agent.example.org/'+ 'api/'.repeat(9)+'PRIVATE']),/已截断/);
  assert.match(await rejected(['https://agent.example.org/callback?token=PRIVATE',local,'https://PRIVATE.example.org']),/第 1 项.*共 3 项/);
  t.mock.timers.setTime(Date.parse('2027-01-05T08:00:00Z'));
  assert.equal(await rejected(mixed),'只接受 Claude、ChatGPT、Muse、Grok Bot 或本机助理 的回调地址');
});

test('Grok Bot can register its two fixed callbacks and must still present the consent form',async()=>{
  const web='https://www.cursor.com/agents/mcp/oauth/callback',local='http://localhost:8787/callback';
  const register=redirect_uris=>call('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris})});
  const consent=(uri,method='S256')=>handleMcp(new Request(origin+'/oauth/authorize?'+new URLSearchParams({
    response_type:'code',client_id:'synthetic',redirect_uri:uri,code_challenge:'a'.repeat(43),code_challenge_method:method,state:'test'
  })),{LOGIN_REQUIRED:'1'},{origin,db:null,dispatch:null});
  for(const uris of [[web,local],[local,web],[web],[local]]){
    const response=await register(uris);
    assert.equal(response.status,201);
    assert.deepEqual((await response.json()).redirect_uris,uris);
  }
  const formSources=response=>{
    const csp=response.headers.get('content-security-policy');
    return csp.split(';').map(part=>part.trim()).find(part=>part.startsWith('form-action ')).split(/\s+/).slice(1);
  };
  const page=await consent(web),html=await page.text();
  assert.equal(page.status,200);
  assert.equal(page.headers.has('location'),false);
  assert.match(html,/让 Grok Bot（Cursor） 连接好多鱼工作台/);
  assert.match(html,/同意并连接/);
  const previous=["'self'",'https://claude.ai','https://claude.com','https://agent.meta.ai'];
  assert.deepEqual(formSources(page),["'self'"]);
  const device=await consent(local);
  assert.match(await device.text(),/让 本机助理 连接好多鱼工作台/);
  assert.deepEqual(formSources(device),[...previous,'http://localhost:8787']);
  for(const uri of ['https://claude.ai/api/mcp/auth_callback','https://agent.meta.ai/api/hatch/oauth/callback',
    'https://chatgpt.com/connector/oauth']){
    assert.deepEqual(formSources(await consent(uri)),[...new Set([...previous,new URL(uri).origin])]);
  }
  await assert.rejects(consent(web,'plain'),error=>error.status===400);
  for(const uri of [web+'/',web+'?test=1',web+'#part',web.replace('/agents/','/bot/'),web.replace('www.',''),
    web.replace('https:','http:'),web.replace('cursor.com','cursor.com.example.org')]){
    assert.equal((await register([local,uri])).status,400);
    await assert.rejects(consent(uri),error=>error.status===400);
  }
});

test('only Grok web finishes approval with a private HTML navigation and a single-use code',async t=>{
  const app=await fixture(t),{cookie}=await app.login();
  const web='https://www.cursor.com/agents/mcp/oauth/callback',state=`"'><script>& +#鱼`;
  const verifier='v'.repeat(64),challenge=createHash('sha256').update(verifier).digest('base64url');
  const post=(path,params,headers={})=>app.mf.dispatchFetch(app.origin+path,{method:'POST',redirect:'manual',
    headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:app.origin,Cookie:cookie,...headers},
    body:new URLSearchParams(params).toString()});
  const approve=(redirect_uri,headers)=>post('/oauth/authorize',{response_type:'code',client_id:'synthetic',
    redirect_uri,state,code_challenge:challenge,code_challenge_method:'S256'},headers);

  assert.equal((await approve(web,{Origin:'https://other.test'})).status,403);
  assert.equal((await approve(web+'?extra=1')).status,400);
  const login=await approve(web,{Cookie:''});
  assert.equal(login.status,200);
  assert.match(await login.text(),/需要管理员登录/);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM matrix_api_keys').first()).n,0);

  const response=await approve(web);
  assert.equal(response.status,200);
  assert.equal(response.headers.has('location'),false);
  assert.equal(response.headers.get('content-type'),'text/html; charset=utf-8');
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  assert.equal(response.headers.get('content-security-policy'),"default-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
  const html=await response.text();
  const refresh=html.match(/<meta http-equiv="refresh" content="0;url=([^"]+)">/)?.[1];
  assert.ok(refresh?.endsWith("&amp;"+new URLSearchParams({state}).toString()));
  assert.ok(!/<script/i.test(html));
  assert.ok(html.includes(`如果未自动跳转，<a href="${refresh}">请点击继续</a>`));
  const target=new URL(refresh.replaceAll('&amp;','&'));
  assert.equal(target.origin+target.pathname,web);
  assert.equal(target.searchParams.get('state'),state);
  const code=target.searchParams.get('code');
  assert.ok(/^[a-f0-9]{64}$/.test(code));
  const exchange=code_verifier=>post('/oauth/token',{grant_type:'authorization_code',redirect_uri:web,code,code_verifier});
  assert.equal((await exchange('x'.repeat(64))).status,400);
  assert.equal((await exchange(verifier)).status,200);
  assert.equal((await exchange(verifier)).status,400);

  for(const uri of ['https://claude.ai/api/mcp/auth_callback','https://claude.com/api/mcp/auth_callback',
    'https://chatgpt.com/connector/oauth','https://agent.meta.ai/api/hatch/oauth/callback',
    'http://localhost:8787/callback','http://127.0.0.1:1455/callback']){
    const redirect=await approve(uri);
    assert.equal(redirect.status,302,uri);
    const location=new URL(redirect.headers.get('location'));
    assert.equal(location.origin+location.pathname,uri);
    assert.equal(location.searchParams.get('state'),state);
    assert.ok(location.searchParams.has('code'));
  }
});
