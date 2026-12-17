// 网站登录（LOGIN_REQUIRED=1）：没登录的一律挡在门外；主人登录一次长期用；后台程序各用自己的钥匙；签名和同步密钥照旧。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture,USERNAME,PASSWORD} from './harness.mjs';
import {digest} from '../src/security.mjs';

const YEAR_SECONDS=365*86400;
async function setup(t) {
  const app=await fixture(t);
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PUBLIC_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
  async function call(path,{method='GET',body,headers={},cookie,token,settings=env}={}) {
    const h=new Headers(headers);
    if(body!==undefined)h.set('Content-Type','application/json');
    if(cookie)h.set('Cookie',cookie);
    if(token)h.set('Authorization','Bearer '+token);
    if(method!=='GET'&&!h.has('Origin'))h.set('Origin',app.origin);
    const response=await worker.fetch(new Request(app.origin+path,{method,headers:h,redirect:'manual',
      body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)}),settings);
    const text=await response.text();let json;
    try {json=JSON.parse(text);} catch {}
    return {status:response.status,headers:response.headers,json,data:json?.data,text};
  }
  async function signIn(password=PASSWORD,username=USERNAME) {
    const result=await call('/api/v1/auth/login',{method:'POST',body:{username,password}});
    assert.equal(result.status,200,result.text);
    return result.headers.get('set-cookie').split(';')[0];
  }
  async function key(permissions,name='合成钥匙') {
    const service=permissions.some(value=>String(value).startsWith('service:'));
    const token=(service?'hdys_':'hdy_')+randomBytes(32).toString('hex'),id=randomUUID();
    await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(id,name,digest(token),'[]',JSON.stringify(permissions),new Date().toISOString()).run();
    return {id,token};
  }
  return {...app,owner,env,call,signIn,key};
}
const page={'X-Public-Business':'1'};
const todo=text=>({id:randomUUID(),date:'2026-12-17',text});

test('without a login nothing under /api/v1 opens, reads included; the page shell still loads',async t=>{
  const app=await setup(t);
  for(const path of ['/auth/me','/todos?date=2026-12-17','/daily-notes','/note-entries?date=2026-12-17&category=life','/memos',
    '/daily-scores/2026-12-16','/work-reminders','/ai-reports','/review/overview?account=V%E5%AD%97','/drive-archive/diaries','/recordings/enabled',
    '/recordings','/sync-marker','/snapshot','/workbench-snapshot','/ai-keys','/backup','/audit','/export','/accounts','/unscheduled-todos',
    '/diary-titles/2026-12-16','/desktop-sync/v1/todos',
    // 以后新加的接口不用一个个登记：总闸先认人，没登录的连路径都不看（例：#419 的 /drive-archive/recordings/days）。
    '/drive-archive/recordings/days?from=2026-12-01&to=2026-12-17','/some-future-route']) {
    const result=await app.call('/api/v1'+path);
    assert.equal(result.status,401,path);
    assert.deepEqual(result.json.error,{code:'LOGIN_REQUIRED',message:'请先登录'},path);
  }
  const write=await app.call('/api/v1/todos',{method:'POST',headers:page,body:todo('外人写的')});
  assert.equal(write.status,401);
  // 公开模式的变量还留在 Cloudflare 上也一样拦。
  assert.equal((await app.call('/api/v1/daily-notes',{settings:{...app.env,PUBLIC_BUSINESS_MODE:'1'}})).status,401);
  // 编出来的 cookie、不认识的钥匙都不行。
  assert.equal((await app.call('/api/v1/auth/me',{cookie:'matrix_session='+'a'.repeat(64)})).json.error.code,'LOGIN_REQUIRED');
  assert.equal((await app.call('/api/v1/auth/me',{token:'hdy_'+'a'.repeat(64)})).status,401);
  assert.equal((await app.call('/api/v1/auth/me',{token:'hdys_'+'a'.repeat(64)})).status,401);
  assert.equal((await app.call('/api/v1/auth/me',{headers:{Authorization:'Bearer nonsense'}})).status,401);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM matrix_todos').first()).n,0);
  const shell=await app.call('/');
  assert.equal(shell.status,200);assert.match(shell.text,/<!doctype html>/i);
  assert.equal((await app.call('/health')).status,200);
});

test('the owner signs in once and the workspace works as before; repeated wrong passwords slow down',async t=>{
  const app=await setup(t);
  const wrong=()=>app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:'Wrong-synthetic-password'}});
  const first=await wrong();
  assert.equal(first.status,401);assert.deepEqual(first.json.error,{code:'INVALID_CREDENTIALS',message:'用户名或密码不对'});
  for(let i=0;i<4;i++)assert.equal((await wrong()).status,401);
  // 连错 5 次以后，连对的也要等一会儿。
  const waiting=await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:PASSWORD}});
  assert.equal(waiting.status,429);assert.ok(Number(waiting.headers.get('retry-after'))>=1);
  await app.db.prepare("UPDATE matrix_login_attempts SET window_start=window_start-60000 WHERE bucket LIKE 'login-name:%'").run();
  const done=await app.call('/api/v1/auth/login',{method:'POST',body:{username:` ${USERNAME} `,password:PASSWORD}});
  assert.equal(done.status,200);
  const cookie=done.headers.get('set-cookie');
  assert.match(cookie,/^matrix_session=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=31536000$/);
  assert.equal(YEAR_SECONDS,31536000);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_login_attempts WHERE bucket LIKE 'login-name:%'").first()).n,0);
  const session=cookie.split(';')[0];
  const me=await app.call('/api/v1/auth/me',{cookie:session});
  assert.equal(me.status,200);assert.deepEqual(me.data,{id:'public-business',username:'公开编辑',publicBusiness:true,login:true});
  const created=await app.call('/api/v1/todos',{method:'POST',cookie:session,headers:page,body:todo('主人写的')});
  assert.equal(created.status,201,created.text);
  const listed=await app.call('/api/v1/todos?date=2026-12-17',{cookie:session});
  assert.equal(listed.status,200);assert.deepEqual(listed.data.items.map(row=>row.text),['主人写的']);
  assert.equal((await app.call('/api/v1/daily-notes',{cookie:session})).data.can_edit,true);
  const flag=await app.call('/api/v1/recordings/enabled',{cookie:session});
  assert.equal(flag.status,200);assert.equal(flag.data.diaryPage,true);
  assert.equal((await app.call('/api/v1/drive-archive/diaries',{cookie:session})).status,200);
  // 登录记录留个大概（国家、网络、设备），没有密码。
  const audit=await app.db.prepare("SELECT detail_json FROM matrix_audit WHERE action='auth.login' ORDER BY rowid DESC LIMIT 1").first();
  assert.deepEqual(Object.keys(JSON.parse(audit.detail_json)).sort(),['country','device','network']);
  assert.doesNotMatch(audit.detail_json,new RegExp(PASSWORD));
});

test('a login keeps itself alive: near expiry it is extended and the cookie renewed, an expired one asks to sign in',async t=>{
  const app=await setup(t),cookie=await app.signIn(),hash=digest(cookie.split('=')[1]);
  assert.equal((await app.call('/api/v1/auth/me',{cookie})).headers.get('set-cookie'),null);
  await app.db.prepare('UPDATE matrix_sessions SET expires_at=? WHERE token_hash=?').bind(new Date(Date.now()+100*86400000).toISOString(),hash).run();
  const renewed=await app.call('/api/v1/todos?date=2026-12-17',{cookie});
  assert.equal(renewed.status,200);
  assert.equal(renewed.headers.get('set-cookie'),cookie+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000');
  const row=await app.db.prepare('SELECT expires_at FROM matrix_sessions WHERE token_hash=?').bind(hash).first();
  assert.ok(Date.parse(row.expires_at)>Date.now()+364*86400000);
  await app.db.prepare('UPDATE matrix_sessions SET expires_at=? WHERE token_hash=?').bind('2000-01-01T00:00:00.000Z',hash).run();
  assert.equal((await app.call('/api/v1/auth/me',{cookie})).json.error.code,'LOGIN_REQUIRED');
});

test('settings can sign out this device, change the password and sign out everywhere',async t=>{
  const app=await setup(t),a=await app.signIn(),b=await app.signIn();
  const account=await app.call('/api/v1/auth/account',{cookie:a});
  assert.equal(account.status,200);assert.equal(account.data.username,USERNAME);assert.equal(account.data.devices,2);
  // 只认网站页面发来的。
  assert.equal((await app.call('/api/v1/auth/sign-out',{method:'POST',cookie:a})).status,403);
  assert.equal((await app.call('/api/v1/auth/sign-out',{method:'POST',cookie:a,headers:{...page,Origin:'https://evil.test'}})).status,403);
  const out=await app.call('/api/v1/auth/sign-out',{method:'POST',cookie:a,headers:page});
  assert.equal(out.status,200);assert.match(out.headers.get('set-cookie'),/^matrix_session=; .*Max-Age=0/);
  assert.equal((await app.call('/api/v1/auth/me',{cookie:a})).status,401);
  assert.equal((await app.call('/api/v1/auth/me',{cookie:b})).status,200);
  const c=await app.signIn(),next='New-synthetic-password-2026';
  const change=body=>app.call('/api/v1/auth/change-password',{method:'POST',cookie:b,headers:page,body});
  assert.equal((await change({currentPassword:'Not-the-password-2026',newPassword:next})).status,403);
  assert.equal((await change({currentPassword:PASSWORD,newPassword:'short'})).json.error.code,'INVALID_PASSWORD');
  assert.equal((await change({currentPassword:PASSWORD,newPassword:next})).status,200);
  // 这台留着，别的设备退出；旧密码不能用了。
  assert.equal((await app.call('/api/v1/auth/me',{cookie:b})).status,200);
  assert.equal((await app.call('/api/v1/auth/me',{cookie:c})).status,401);
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:PASSWORD}})).status,401);
  const d=await app.signIn(next);
  const everywhere=await app.call('/api/v1/auth/sign-out-everywhere',{method:'POST',cookie:b,headers:page});
  assert.equal(everywhere.status,200);assert.match(everywhere.headers.get('set-cookie'),/Max-Age=0/);
  for(const cookie of [b,d])assert.equal((await app.call('/api/v1/auth/me',{cookie})).status,401);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM matrix_sessions').first()).n,0);
});

test('the owner sets the username and password from a one-time link that expires and works once',async t=>{
  const app=await setup(t),old=await app.signIn();
  const link=async(hours)=>{
    const token=randomBytes(32).toString('hex');
    await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(randomUUID(),'主人设置链接',digest(token),'[]',JSON.stringify(['owner-setup',new Date(Date.now()+hours*3600000).toISOString()]),
        new Date().toISOString()).run();
    return token;
  };
  const token=await link(6),password='Synthetic-setup-pass-2026';
  const redeem=body=>app.call('/api/v1/auth/setup',{method:'POST',body});
  assert.equal((await redeem({token:'0'.repeat(64),username:'haoduoyu',password})).json.error.code,'SETUP_LINK_INVALID');
  assert.equal((await redeem({token,username:'x',password})).json.error.code,'INVALID_USERNAME');
  assert.equal((await redeem({token,username:'haoduoyu',password:'short'})).json.error.code,'INVALID_PASSWORD');
  assert.equal((await app.call('/api/v1/auth/setup',{method:'POST',headers:{Origin:'https://evil.test'},body:{token,username:'haoduoyu',password}})).status,403);
  const done=await redeem({token,username:'haoduoyu',password});
  assert.equal(done.status,200,done.text);assert.equal(done.data.username,'haoduoyu');
  const cookie=done.headers.get('set-cookie').split(';')[0];
  assert.equal((await app.call('/api/v1/auth/me',{cookie})).status,200);
  // 以前的登录全部作废；链接只能用一次；旧的用户名密码不能用了。
  assert.equal((await app.call('/api/v1/auth/me',{cookie:old})).status,401);
  assert.equal((await redeem({token,username:'other-name',password})).json.error.code,'SETUP_LINK_INVALID');
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:PASSWORD}})).status,401);
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:'haoduoyu',password}})).status,200);
  const users=(await app.db.prepare('SELECT id,username FROM matrix_users').all()).results;
  assert.deepEqual(users,[{id:app.owner,username:'haoduoyu'}]);
  assert.equal((await redeem({token:await link(-1),username:'haoduoyu',password})).json.error.code,'SETUP_LINK_EXPIRED');
  // 设置链接不是钥匙：拿它当钥匙用不行，也不出现在「连接」列表里。
  assert.equal((await app.call('/api/v1/auth/me',{token:'hdy_'+token})).status,401);
  assert.equal((await app.call('/api/v1/auth/me',{token:'hdys_'+token})).status,401);
  assert.deepEqual((await app.call('/api/v1/auth/account',{cookie})).data.connectors,[]);
});

test('background keys open only their own doors and can be revoked',async t=>{
  const app=await setup(t);
  const bots=await app.key(['service:bots'],'小小鱼'),server=await app.key(['service:server'],'美国服务器');
  assert.equal((await app.call('/api/v1/ai-reports',{token:bots.token})).status,200);
  assert.equal((await app.call('/api/v1/work-reminders?date=2026-12-17',{token:bots.token})).status,200);
  assert.equal((await app.call('/api/v1/review/overview?account=V%E5%AD%97',{token:bots.token})).status,200);
  assert.equal((await app.call('/api/v1/auth/me',{token:bots.token})).data.publicBusiness,true);
  for(const path of ['/daily-notes','/todos?date=2026-12-17','/backup','/drive-archive/diaries','/memos','/auth/account'])
    assert.equal((await app.call('/api/v1'+path,{token:bots.token})).status,403,path);
  const backup=await app.call('/api/v1/backup',{token:server.token});
  assert.equal(backup.status,200);
  const session=await app.signIn(),admin=await app.call('/api/v1/backup',{cookie:session,headers:{'X-CSRF-Token':'unused-on-get'}});
  assert.equal(admin.status,200);
  assert.deepEqual(Object.keys(backup.data.data.tables).sort(),Object.keys(admin.data.data.tables).sort());
  assert.equal(backup.data.data.format,admin.data.data.format);
  const alert=await app.call('/api/v1/todos',{method:'POST',token:server.token,headers:page,body:todo('美服提醒')});
  assert.equal(alert.status,201,alert.text);
  assert.equal((await app.call('/api/v1/todos',{method:'POST',token:server.token,body:todo('没带同源标记')})).status,403);
  assert.equal((await app.call('/api/v1/todos?date=2026-12-17',{token:server.token})).status,403);
  assert.equal((await app.call('/api/v1/ai-reports',{token:server.token})).status,403);
  const used=await app.db.prepare('SELECT last_used_at FROM matrix_api_keys WHERE id=?').bind(server.id).first();
  assert.ok(used.last_used_at);
  await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),bots.id).run();
  assert.equal((await app.call('/api/v1/ai-reports',{token:bots.token})).status,401);
  // 设置页建的老 API 凭证照旧按自己的范围；连接器的钥匙不能直接开 /api/v1。
  const mcp=await app.key(['mcp','owner:'+app.owner],'Claude 连接器');
  assert.equal((await app.call('/api/v1/todos?date=2026-12-17',{token:mcp.token})).status,403);
});

test('the US backup can keep its old password login until it switches to its key',async t=>{
  const app=await setup(t);
  const login=await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:PASSWORD}});
  const cookie=login.headers.get('set-cookie').split(';')[0],csrf=login.data.csrfToken;
  assert.match(csrf,/^[a-f0-9]{64}$/);
  assert.equal((await app.call('/api/v1/backup',{cookie})).status,200);
  const alert=await app.call('/api/v1/todos',{method:'POST',cookie,headers:{'X-CSRF-Token':csrf},body:todo('美服旧办法')});
  assert.equal(alert.status,201,alert.text);
  assert.equal((await app.call('/api/v1/auth/logout',{method:'POST',cookie,headers:{'X-CSRF-Token':csrf}})).status,200);
  assert.equal((await app.call('/api/v1/auth/me',{cookie})).status,401);
});

test('archive sync, signed services and the diary tool keep working without a login',async t=>{
  const app=await setup(t),sync=app.env.DRIVE_ARCHIVE_SYNC_TOKEN;
  assert.equal((await app.call('/api/v1/drive-archive/sync?kind=diary',{headers:{Authorization:'Bearer '+sync}})).status,200);
  const refused=await app.call('/api/v1/drive-archive/sync?kind=diary');
  assert.equal(refused.status,401);assert.equal(refused.json.error.code,'UNAUTHORIZED');
  // 每天放日记的工具读归档时带同步密钥。
  assert.equal((await app.call('/api/v1/drive-archive/diaries',{headers:{Authorization:'Bearer '+sync}})).status,200);
  assert.equal((await app.call('/api/v1/drive-archive/diaries',{headers:{Authorization:'Bearer '+'b'.repeat(64)}})).status,401);
  assert.equal((await app.call('/api/v1/drive-archive/sync?kind=diary',{method:'DELETE',headers:{Authorization:'Bearer '+sync}})).status,404);
  // 录音搬运、日记小标题的签名由接口自己核对：没签名就是接口自己的 401，而不是要登录。
  const signed=await app.call('/api/v1/recording-sync/pending');
  assert.equal(signed.status,401);assert.equal(signed.json.error.message,'签名头格式无效');
  const titles=await app.call('/api/v1/diary-titles/2026-12-16',{headers:{'Signature-Input':'bogus',Signature:'bogus'}});
  assert.equal(titles.status,401);assert.equal(titles.json.error.message,'签名头格式无效');
});

test('AI connectors still work behind the login, are listed in settings and can be revoked there',async t=>{
  const app=await setup(t),session=await app.signIn();
  const created=await app.call('/api/v1/todos',{method:'POST',cookie:session,headers:page,body:todo('连接器能看到')});
  assert.equal(created.status,201);
  const connector=await app.key(['mcp','owner:'+app.owner],'Claude 连接器'),service=await app.key(['service:bots'],'二哈写作');
  await app.key(['mcp-pending','x','y',new Date().toISOString(),app.owner],'Claude 连接器（等待确认）');
  const tool=(name,args={})=>app.call('/mcp',{method:'POST',token:connector.token,body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}});
  const listed=await tool('list_todos',{date:'2026-12-17'});
  assert.equal(listed.status,200);assert.match(listed.json.result.content[0].text,/连接器能看到/);
  const notes=await tool('api_request',{method:'GET',path:'/daily-notes?date=2026-12-17'});
  assert.equal(notes.json.result.isError,undefined,notes.text);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_sessions WHERE expires_at<?").bind(new Date(Date.now()+86400000).toISOString()).first()).n,0);
  const account=await app.call('/api/v1/auth/account',{cookie:session});
  assert.deepEqual(account.data.connectors.map(row=>[row.name,row.kind]).sort(),[['Claude 连接器','ai'],['二哈写作','service']]);
  assert.equal(account.data.devices,1);
  const revoke=id=>app.call(`/api/v1/auth/connectors/${id}/revoke`,{method:'POST',cookie:session,headers:page});
  assert.equal((await revoke(connector.id)).status,200);
  assert.equal((await revoke(connector.id)).status,404);
  assert.equal((await revoke(randomUUID())).status,404);
  assert.equal((await tool('list_todos')).status,401);
  assert.deepEqual((await app.call('/api/v1/auth/account',{cookie:session})).data.connectors.map(row=>row.name),['二哈写作']);
  assert.equal((await revoke(service.id)).status,200);
  assert.equal((await app.call('/api/v1/ai-reports',{token:service.token})).status,401);
});

test('approving a new AI connection needs the owner signed in on this site',async t=>{
  const app=await setup(t);
  const form=new URLSearchParams({response_type:'code',client_id:'claude-1',redirect_uri:'https://claude.ai/api/mcp/auth_callback',
    code_challenge:'a'.repeat(43),code_challenge_method:'S256',state:'s'}).toString();
  const consent=await app.call('/oauth/authorize?'+form);
  assert.equal(consent.status,200);assert.match(consent.text,/设置 → 账号/);assert.doesNotMatch(consent.text,/管理员/);
  const post=cookie=>app.call('/oauth/authorize',{method:'POST',cookie,headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form});
  const anonymous=await post();
  assert.equal(anonymous.status,200);assert.match(anonymous.text,/需要先登录/);assert.doesNotMatch(anonymous.text,/公开模式/);
  const approved=await post(await app.signIn());
  assert.equal(approved.status,302);assert.match(approved.headers.get('location'),/^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=[a-f0-9]{64}&state=s$/);
});

test('the manual key workflow writes rows the login gate accepts, and checks its inputs first',async t=>{
  const {plan}=await import('../.github/scripts/site-login-keys.mjs');
  const app=await setup(t);
  const run=async input=>{for(const {sql,params} of plan(input).statements)await app.db.prepare(sql).bind(...params).run();};
  // 主人设置链接：发新的，旧的作废；新的能用。
  const first=randomBytes(32).toString('hex'),second=randomBytes(32).toString('hex'),password='Synthetic-setup-pass-2026';
  await run({action:'setup',sha256:digest(first),hours:'6'});
  await run({action:'setup',sha256:digest(second),hours:'6'});
  const redeem=token=>app.call('/api/v1/auth/setup',{method:'POST',body:{token,username:'haoduoyu',password}});
  assert.equal((await redeem(first)).json.error.code,'SETUP_LINK_INVALID');
  assert.equal((await redeem(second)).status,200);
  // 后台钥匙：只开自己的门；撤销以后不能用。
  const key='hdys_'+randomBytes(32).toString('hex');
  await run({action:'service',sha256:digest(key),scope:'bots',name:'小小鱼'});
  assert.equal((await app.call('/api/v1/ai-reports',{token:key})).status,200);
  assert.equal((await app.call('/api/v1/daily-notes',{token:key})).status,403);
  const {id}=await app.db.prepare("SELECT id FROM matrix_api_keys WHERE permissions_json='[\"service:bots\"]'").first();
  await run({action:'revoke',id});
  assert.equal((await app.call('/api/v1/ai-reports',{token:key})).status,401);
  const audit=(await app.db.prepare("SELECT action FROM matrix_audit WHERE actor='ops:site-login-keys' ORDER BY created_at,rowid").all()).results;
  assert.deepEqual(audit.map(row=>row.action),['auth.setup_link_created','auth.setup_link_created','api_key.created','api_key.revoked']);
  // 输入不对就不发请求。
  for(const [input,code] of [[{action:'setup',sha256:'hdy_x'},'TOKEN_SHA256'],[{action:'setup',sha256:'a'.repeat(64),hours:'48'},'HOURS'],
    [{action:'service',sha256:'a'.repeat(64),scope:'admin',name:'x'},'SCOPE'],[{action:'service',sha256:'a'.repeat(64),scope:'bots',name:' '},'NAME'],
    [{action:'revoke',id:'1 OR 1=1'},'KEY_ID'],[{action:'drop'},'ACTION']])
    assert.throws(()=>plan(input),new RegExp('^Error: '+code+'$'));
});

test('before the login switch is on, background keys already work, so each program can move to its key first',async t=>{
  const app=await setup(t),open={...app.env,PUBLIC_BUSINESS_MODE:'1'};
  delete open.LOGIN_REQUIRED;
  const call=(path,options={})=>app.call(path,{...options,settings:open});
  const bots=await app.key(['service:bots'],'小小鱼'),server=await app.key(['service:server'],'美国服务器');
  assert.equal((await call('/api/v1/ai-reports',{token:bots.token})).status,200);
  assert.equal((await call('/api/v1/review/overview?account=V%E5%AD%97',{token:bots.token})).status,200);
  assert.equal((await call('/api/v1/daily-notes',{token:bots.token})).status,403);
  const backup=await call('/api/v1/backup',{token:server.token});
  assert.equal(backup.status,200);assert.ok(backup.data.data.tables);
  const alert=await call('/api/v1/todos',{method:'POST',token:server.token,headers:page,body:todo('美服提醒')});
  assert.equal(alert.status,201,alert.text);
  // 不带钥匙的照旧是公开模式，也不显示登录那一页；撤销了的钥匙交给原来的流程，打不开。
  const me=await call('/api/v1/auth/me');
  assert.equal(me.status,200);assert.equal(me.data.login,undefined);
  assert.equal((await call('/api/v1/ai-reports')).status,200);
  await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),bots.id).run();
  assert.notEqual((await call('/api/v1/ai-reports',{token:bots.token})).status,200);
  // 设置链接要等总闸打开才能用；提前点了说清楚，链接不作废。
  const early=await call('/api/v1/auth/setup',{method:'POST',body:{token:'a'.repeat(64),username:'haoduoyu',password:'Synthetic-setup-pass-2026'}});
  assert.equal(early.status,409);assert.equal(early.json.error.code,'LOGIN_NOT_ON');
});
