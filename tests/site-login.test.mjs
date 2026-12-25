// 网站登录（LOGIN_REQUIRED=1）：没登录的一律挡在门外；主人登录一次长期用；后台程序各用自己的钥匙；签名和同步密钥照旧。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture,applyFixtureMigrations,USERNAME,PASSWORD} from './harness.mjs';
import {digest} from '../src/security.mjs';
import {driveBinding} from '../src/muse.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';
import {diaryDraft,diaryDraftOwner} from '../web/diary-drafts.mjs';
import {voiceOwner,voiceCanSend} from '../web/recording-hooks.mjs';

const YEAR_SECONDS=365*86400;
async function setup(t,options) {
  const app=await fixture(t,options);
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
  async function call(path,{method='GET',body,headers={},cookie,token,settings=env,external=false}={}) {
    const h=new Headers(headers);
    if(body!==undefined)h.set('Content-Type','application/json');
    if(cookie)h.set('Cookie',cookie);
    if(token)h.set('Authorization','Bearer '+token);
    if(!external&&method!=='GET'&&!h.has('Origin'))h.set('Origin',app.origin);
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

test('bootstrap rejects 10 characters, accepts 11 and keeps 12-character passwords usable',async t=>{
  for(const length of [11,12]) {
    const app=await fixture(t,{bootstrap:false});
    const create=password=>app.request('/api/v1/bootstrap',{method:'POST',token:app.bootstrapSecret,body:{username:USERNAME,password}});
    assert.equal((await create('x'.repeat(10))).json.error.code,'INVALID_PASSWORD');
    const password='x'.repeat(length);
    assert.equal((await create(password)).status,201);
    await app.login(password);
  }
});

test('without a login nothing under /api/v1 opens, reads included; the page shell still loads',async t=>{
  const app=await setup(t);
  for(const path of ['/auth/me','/todos?date=2026-12-17','/daily-notes','/note-entries?date=2026-12-17&category=life','/memos',
    '/daily-scores/2026-12-16','/work-reminders','/ai-reports','/review/overview?account=V%E5%AD%97','/drive-archive/diaries','/recordings/enabled',
    '/recordings','/sync-marker','/snapshot','/workbench-snapshot','/ai-keys','/ai-providers','/ai-providers/notices','/backup','/audit','/export',
      '/accounts','/unscheduled-todos',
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
  assert.equal(me.status,200);assert.deepEqual(me.data,{id:'public-business',username:'公开编辑',publicBusiness:true,login:true,
    recordingScope:digest('recording-owner:'+app.owner)});
  const ownerHeader={'X-Recording-Owner':me.data.recordingScope};
  assert.equal((await app.call('/api/v1/recordings/enabled',{cookie:session,headers:ownerHeader})).status,200);
  for(const path of ['/recordings','/recordings/x/segments/1/parts/0','/recordings/x/segments/1','/recordings/x/finish',
    '/recordings/x/retry','/speech/transcribe']) {
    const method=path.includes('/segments/')?'PUT':'POST';
    for(const [settings,headers] of [[app.env,{'X-Recording-Owner':'0'.repeat(64)}],
      [{...app.env,LOGIN_REQUIRED:'0',PUBLIC_BUSINESS_MODE:'1'},ownerHeader]]) {
      const response=await app.call('/api/v1'+path,{cookie:session,method,body:{},settings,headers:{...page,...headers}});
      assert.equal(response.status,403,path);assert.equal(response.json.error.code,'RECORDING_OWNER_CHANGED');
    }
  }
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

test('改文字 works for the signed-in owner only, with the same-origin workspace header and version check',async t=>{
  const app=await setup(t),cookie=await app.signIn(),row=todo('原来的字');
  const created=(await app.call('/api/v1/todos',{method:'POST',cookie,headers:page,body:row})).data;
  const path=`/api/v1/todos/${row.id}/text`,change={text:'改过的字',version:created.version};
  assert.equal((await app.call(path,{method:'PATCH',headers:page,body:change})).json.error.code,'LOGIN_REQUIRED');
  assert.equal((await app.call(path,{method:'PATCH',cookie,body:change})).status,403);
  assert.equal((await app.call(path,{method:'PATCH',cookie,headers:{...page,Origin:'https://example.invalid'},body:change})).status,403);
  const saved=await app.call(path,{method:'PATCH',cookie,headers:page,body:change});
  assert.equal(saved.status,200,saved.text);assert.equal(saved.data.text,'改过的字');
  assert.equal((await app.call(path,{method:'PATCH',cookie,headers:page,body:{text:'别的字',version:created.version}})).status,409);
  // 不登录的公开模式照旧不能改字。
  assert.equal((await app.call(path,{method:'PATCH',headers:page,body:change,settings:{...app.env,LOGIN_REQUIRED:'0',PUBLIC_BUSINESS_MODE:'1'}})).status,401);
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
  const c=await app.signIn(),next='x'.repeat(11);
  const change=body=>app.call('/api/v1/auth/change-password',{method:'POST',cookie:b,headers:page,body});
  assert.equal((await change({currentPassword:'Not-the-password-2026',newPassword:next})).status,403);
  assert.equal((await change({currentPassword:PASSWORD,newPassword:'x'.repeat(10)})).json.error.code,'INVALID_PASSWORD');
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

test('改用户名只改登录名：旧设备、新登录、草稿、录音和后台连接仍归原主人',async t=>{
  const password='s'.repeat(11),app=await setup(t,{password}),a=await app.signIn(password),b=await app.signIn(password);
  const read=async(path,cookie=b)=>{
    const result=await app.call('/api/v1'+path,{cookie});
    assert.equal(result.status,200,result.text);return result.data;
  };
  const me=await read('/auth/me'),scope=await read('/workbench-snapshot/scope'),owner=voiceOwner(me);
  const draft={id:randomUUID(),value:'设备上的合成草稿',version:null},local=who=>diaryDraft(diaryDraftOwner(who),draft.id);
  local(me).write(draft);
  const recording={id:randomUUID(),mode:'note',started_at:Date.now(),transcript:'合成随手记'};
  const send=(who,body)=>app.call('/api/v1/recordings',{method:'POST',cookie:b,headers:{...page,'X-Recording-Owner':who.recordingScope},body});
  assert.equal((await send(me,recording)).status,200);
  const service=await app.key(['service:archive']),account=await read('/auth/account');
  const user=()=>app.db.prepare('SELECT * FROM matrix_users WHERE id=?').bind(app.owner).first();
  const before=await user(),name='New.person_1@demo-test';
  const changed=await app.call('/api/v1/auth/change-username',{method:'POST',cookie:a,headers:page,
    body:{currentUsername:USERNAME,newUsername:' '+name+' ',currentPassword:password}});
  assert.equal(changed.status,200,changed.text);assert.deepEqual(changed.data,{username:name});
  assert.deepEqual(await user(),{...before,username:name});
  assert.deepEqual(await read('/auth/account'),{...account,username:name});
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password}})).status,401);
  const fresh=await app.signIn(password,name);
  for(const cookie of [a,b,fresh]) {
    const after=await read('/auth/me',cookie);
    assert.deepEqual(after,me);
    assert.equal((await read('/workbench-snapshot/scope',cookie)).scope_id,scope.scope_id);
    assert.deepEqual(local(after).load(),draft);assert.ok(voiceCanSend(owner,after));
    assert.equal((await read('/recordings/'+recording.id,cookie)).transcript,recording.transcript);
  }
  const other={...me,recordingScope:'0'.repeat(64)};
  assert.equal(local(other).load(),undefined);assert.equal(voiceCanSend(owner,other),false);
  assert.equal((await send(other,recording)).status,403);
  assert.equal((await send(me,recording)).status,200);
  assert.deepEqual((await app.db.prepare('SELECT id,user_id FROM matrix_recordings').all()).results,[{id:recording.id,user_id:app.owner}]);
  assert.equal((await app.call('/api/v1/todos?date=2026-12-17',{token:service.token})).status,200);
  assert.deepEqual((await app.db.prepare("SELECT actor,detail_json FROM matrix_audit WHERE action='auth.username_changed'").all()).results,
    [{actor:'user:'+app.owner,detail_json:'{}'}]);
});

test('自助改名核对本人、当前密码和页面显示的旧名字，重名或过期页面不覆盖',async t=>{
  const {app,cookie,foreign,other}=await pairedWorkspace(t),service=await app.key(['service:server']);
  const rename=(changes={},options={})=>app.call('/api/v1/auth/change-username',{method:'POST',cookie,headers:page,
    body:{currentUsername:USERNAME,newUsername:'new-owner',currentPassword:PASSWORD,...changes},...options});
  assert.equal((await rename({},{cookie:null})).status,401);
  assert.equal((await rename({},{cookie:foreign})).status,401);
  assert.equal((await rename({},{token:service.token})).status,403);
  assert.equal((await rename({},{headers:{}})).status,403);
  assert.equal((await rename({},{headers:{...page,Origin:'https://example.invalid'}})).status,403);
  for(const newUsername of [null,'ab','a b','x'.repeat(81)])assert.equal((await rename({newUsername})).json.error.code,'INVALID_USERNAME');
  assert.equal((await rename({currentPassword:'wrong'})).json.error.code,'INVALID_CREDENTIALS');
  assert.equal((await rename({newUsername:'other-'+other})).json.error.code,'USERNAME_TAKEN');
  assert.equal((await rename({newUsername:USERNAME})).json.error.code,'USERNAME_UNCHANGED');
  assert.equal((await rename()).status,200);
  assert.equal((await rename({newUsername:'from-stale-tab'})).json.error.code,'CONFLICT');
  assert.equal((await app.call('/api/v1/auth/account',{cookie})).data.username,'new-owner');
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
  const token=await link(6),password='s'.repeat(11);
  const redeem=body=>app.call('/api/v1/auth/setup',{method:'POST',body});
  assert.equal((await redeem({token:'0'.repeat(64),username:'haoduoyu',password})).json.error.code,'SETUP_LINK_INVALID');
  assert.equal((await redeem({token,username:'x',password})).json.error.code,'INVALID_USERNAME');
  assert.equal((await redeem({token,username:'haoduoyu',password:'x'.repeat(10)})).json.error.code,'INVALID_PASSWORD');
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

test('background keys open only the routes each caller actually uses; deleting, rules and keys stay with the owner',async t=>{
  const app=await setup(t);
  const xiao=await app.key(['service:xiaoxiaoyu'],'小小鱼'),erha=await app.key(['service:erha'],'二哈写作');
  const server=await app.key(['service:server'],'美国服务器'),diary=await app.key(['service:diary'],'东京放日记');
  const id=()=>randomUUID(),DENIED='这把钥匙不能用在这个接口';
  // 总闸放过去以后，后面的接口可能因为请求体不全回 400、404，那不算总闸拦的；只看是不是总闸那句「不能用在这个接口」。
  const gate=async(key,method,path)=>{
    const result=await app.call('/api/v1'+path,{method,token:key.token,headers:page,...(['PUT','PATCH','POST','DELETE'].includes(method)?{body:{}}:{})});
    return result.status===403&&result.json?.error?.message===DENIED?'denied':result.status===401?'unauthorized':'open';
  };
  const expect=async(key,rows)=>{
    for(const [method,path,want] of rows)assert.equal(await gate(key,method,path),want,(key===xiao?'小小鱼 ':key===erha?'二哈 ':'')+method+' '+path);
  };
  await expect(xiao,[
    ['GET','/auth/me','open'],['GET','/ai-reports','open'],['PUT','/ai-reports/'+id(),'open'],['PATCH','/ai-reports/'+id(),'open'],
    ['GET','/review/overview?account=V%E5%AD%97','open'],['GET','/review/notes?account=V%E5%AD%97','open'],['GET','/review/ai/tags?account=V%E5%AD%97','open'],
    ['PUT','/review/benchmark-articles/'+id(),'open'],['POST','/review/drafts','open'],['POST','/review/publications','open'],
    ['POST','/review/publications/reconcile','open'],['PATCH','/review/articles/'+id(),'open'],['PUT','/review/snapshots:batch','open'],
    ['PUT','/review/notes/'+id(),'open'],['PUT','/review/ai/tags','open'],['PUT','/review/reports/'+id(),'open'],
    ['GET','/work-reminders?date=2026-12-17','open'],['PUT','/work-reminders/'+id(),'open'],
    // 永久删除、修订记录、改规则、恢复、AI 设置、别人的东西，一律不开。
    ['DELETE','/ai-reports/'+id(),'denied'],['GET','/ai-reports/'+id()+'/revisions','denied'],['DELETE','/review/notes/'+id(),'denied'],
    ['DELETE','/review/benchmark-articles/'+id(),'denied'],['DELETE','/review/reports/'+id(),'denied'],['PATCH','/review/rules/r1','denied'],
    ['PUT','/review/playbooks/2','denied'],['PUT','/review/ai/settings','denied'],['POST','/review/ai/weekly','denied'],
    ['DELETE','/work-reminders/'+id(),'denied'],['POST','/work-reminders/'+id()+'/restore','denied'],
    ['GET','/daily-notes','denied'],['GET','/note-entries?date=2026-12-17&category=life','denied'],['GET','/memos','denied'],
    ['GET','/todos?date=2026-12-17','denied'],['GET','/backup','denied'],['GET','/drive-archive/diaries','denied'],
    ...['catalog','months','texts'].map(name=>['GET','/drive-archive/diaries/'+name,'denied']),['GET','/ai-keys','denied'],
    ['GET','/auth/account','denied'],['POST','/auth/sign-out-everywhere','denied'],['GET','/api-keys','denied'],['GET','/audit','denied'],
    ['GET','/some-future-route','denied']]);
  await expect(erha,[
    ['POST','/review/writers','open'],['GET','/review/writers','denied'],['DELETE','/review/writers','denied'],
    ['GET','/ai-reports','open'],['PUT','/ai-reports/'+id(),'open'],['PATCH','/ai-reports/'+id(),'open'],
    ['GET','/review/reports?account=V%E5%AD%97','open'],['GET','/review/reports/'+id(),'open'],['PUT','/review/reports/'+id(),'open'],
    ['PATCH','/review/reports/'+id(),'open'],
    ['DELETE','/ai-reports/'+id(),'denied'],['DELETE','/review/reports/'+id(),'denied'],['GET','/review/overview?account=V%E5%AD%97','denied'],
    ['POST','/review/drafts','denied'],['GET','/work-reminders?date=2026-12-17','denied'],['GET','/daily-notes','denied'],['GET','/backup','denied']]);
  await expect(server,[['GET','/backup','open'],['GET','/todos?date=2026-12-17','denied'],['GET','/ai-reports','denied'],
    ['DELETE','/todos/'+id(),'denied'],['GET','/daily-notes','denied']]);
  await expect(diary,[['GET','/drive-archive/diaries/'+id(),'open'],['GET','/drive-archive/diaries','denied'],
    ...['catalog','months','texts'].map(name=>['GET','/drive-archive/diaries/'+name,'denied']),
    ['GET','/drive-archive/recordings/days?from=2026-12-01&to=2026-12-17','denied'],['GET','/daily-notes','denied'],['GET','/backup','denied']]);
  // 美国服务器的日记归档和工作台镜像：只读那几样，什么都不能写。
  const archive=await app.key(['service:archive'],'美国服务器归档');
  await expect(archive,[['GET','/note-entries?date=2026-12-17&category=life','open'],['GET','/note-entries/month?month=2026-12','open'],
    ['GET','/daily-scores?date=2026-12-16','open'],['GET','/ai-reports?offset=0','open'],['GET','/memos','open'],['GET','/memos/notes/'+id(),'open'],
    ['GET','/todos?date=2026-12-17','open'],['GET','/work-reminders?date=2026-12-17','open'],
    ['POST','/todos','denied'],['PUT','/memos/'+id(),'denied'],['POST','/note-entries','denied'],['PUT','/daily-scores/2026-12-16','denied'],
    ['PUT','/ai-reports/'+id(),'denied'],['GET','/backup','denied'],['GET','/daily-notes','denied'],['GET','/drive-archive/diaries','denied'],
    ...['catalog','months','texts'].map(name=>['GET','/drive-archive/diaries/'+name,'denied']),
    ['GET','/recordings','denied'],['GET','/review/overview?account=V%E5%AD%97','denied']]);
  const archived=await app.call('/api/v1/ai-reports?offset=0',{token:archive.token});
  assert.equal(archived.status,200);assert.equal(archived.data.items.length,0);
  // 真写一条：二哈的 AI 日报照旧能建、能改，小小鱼读得到；删不了。
  const report=id(),put=await app.call('/api/v1/ai-reports/'+report,{method:'PUT',token:erha.token,headers:page,
    body:{author:'二哈',content:'2026-12-16\n合成汇报'}});
  assert.equal(put.status,201,put.text);
  const listed=await app.call('/api/v1/ai-reports',{token:xiao.token});
  assert.equal(listed.status,200);assert.deepEqual(listed.data.items.map(row=>row.id),[report]);
  const removal=await app.call('/api/v1/ai-reports/'+report,{method:'DELETE',token:xiao.token,headers:page,
    body:{expected_hash:listed.data.items[0].content_hash,save_id:id()}});
  assert.equal(removal.status,403);assert.equal(removal.json.error.message,DENIED);
  assert.equal((await app.call('/api/v1/ai-reports',{token:erha.token})).data.items.length,1);
  assert.equal((await app.call('/api/v1/auth/me',{token:xiao.token})).data.publicBusiness,true);
  const backup=await app.call('/api/v1/backup',{token:server.token});
  assert.equal(backup.status,200);
  const session=await app.signIn(),admin=await app.call('/api/v1/backup',{cookie:session,headers:{'X-CSRF-Token':'unused-on-get'}});
  assert.equal(admin.status,200);
  assert.deepEqual(Object.keys(backup.data.data.tables).sort(),Object.keys(admin.data.data.tables).sort());
  assert.equal(backup.data.data.format,admin.data.data.format);
  const alert=await app.call('/api/v1/todos',{method:'POST',token:server.token,headers:page,body:todo('美服提醒')});
  assert.equal(alert.status,201,alert.text);
  assert.equal((await app.call('/api/v1/todos',{method:'POST',token:server.token,body:todo('没带同源标记')})).status,403);
  const used=await app.db.prepare('SELECT last_used_at FROM matrix_api_keys WHERE id=?').bind(server.id).first();
  assert.ok(used.last_used_at);
  await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),xiao.id).run();
  assert.equal((await app.call('/api/v1/ai-reports',{token:xiao.token})).status,401);
  assert.equal((await app.call('/api/v1/ai-reports',{token:erha.token})).status,200);
  // 连接器的钥匙不能直接开 /api/v1；不认识种类的后台钥匙也不行。
  const mcp=await app.key(['mcp','owner:'+app.owner],'Claude 连接器');
  assert.equal((await app.call('/api/v1/todos?date=2026-12-17',{token:mcp.token})).status,403);
  const odd=await app.key(['service:bots'],'旧种类');
  assert.equal((await app.call('/api/v1/ai-reports',{token:odd.token})).status,403);
});

test('old API keys made in settings only open the article and data routes they were scoped to, and can be listed and revoked',async t=>{
  const app=await setup(t),session=await app.signIn();
  const make=async permissions=>{
    const token='hdy_'+randomBytes(32).toString('hex'),id=randomUUID();
    await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(id,'老凭证 '+permissions.join('+'),digest(token),JSON.stringify(['toutiao-haoduoyu']),JSON.stringify(permissions),new Date().toISOString()).run();
    return {id,token};
  };
  const reader=await make(['read']),writer=await make(['write']),both=await make(['read','write']);
  // 先放几条私人内容进去。
  assert.equal((await app.call('/api/v1/todos',{method:'POST',cookie:session,headers:page,body:todo('私人待办')})).status,201);
  const article={account_id:'toutiao-haoduoyu',title:'合成文章',url:'https://example.invalid/'+randomUUID(),published_at:'2026-12-01T00:00:00.000Z'};
  const created=await app.call('/api/v1/articles',{method:'POST',token:writer.token,body:article});
  assert.equal(created.status,201,created.text);
  const read=await app.call('/api/v1/articles',{token:reader.token});
  assert.equal(read.status,200,read.text);
  assert.equal((await app.call('/api/v1/articles',{token:writer.token})).status,403);
  assert.equal((await app.call('/api/v1/articles',{method:'POST',token:reader.token,body:{...article,url:'https://example.invalid/'+randomUUID()}})).status,403);
  for(const key of [reader,writer,both]) {
    for(const path of ['/daily-notes','/note-entries?date=2026-12-17&category=life','/memos','/work-reminders?date=2026-12-17',
      '/drive-archive/diaries','/drive-archive/recordings/days?from=2026-12-01&to=2026-12-17','/todos?date=2026-12-17','/daily-scores/2026-12-16',
      '/ai-reports','/review/overview?account=V%E5%AD%97','/backup','/audit','/ai-keys','/auth/account','/recordings','/workbench-snapshot']) {
      const result=await app.call('/api/v1'+path,{token:key.token});
      assert.equal(result.status,403,path);assert.doesNotMatch(result.text,/私人待办/);
    }
    for(const [method,path] of [['POST','/todos'],['PUT','/memos/'+randomUUID()],['POST','/note-entries'],['PUT','/daily-scores/2026-12-16'],
      ['PUT','/ai-reports/'+randomUUID()]])
      assert.equal((await app.call('/api/v1'+path,{method,token:key.token,headers:page,body:{}})).status,403,method+' '+path);
  }
  // 设置 → 账号里能看到、能撤销。
  const account=await app.call('/api/v1/auth/account',{cookie:session});
  assert.deepEqual(account.data.connectors.map(row=>row.kind),['key','key','key']);
  assert.equal((await app.call(`/api/v1/auth/connectors/${reader.id}/revoke`,{method:'POST',cookie:session,headers:page})).status,200);
  assert.equal((await app.call('/api/v1/articles',{token:reader.token})).status,401);
});

test('login gate preserves owner and server score receipts and restricts archive to approved reads',async t=>{
  const app=await setup(t),cookie=await app.signIn(),save_id=randomUUID();
  const server=await app.key(['service:server']),archive=await app.key(['service:archive']);
  const score=await app.call('/api/v1/daily-scores/2026-12-16',{method:'PUT',cookie,headers:page,body:{score:4,version:0,save_id}});
  assert.equal(score.status,200,score.text);
  const read='/api/v1/daily-scores?date=2026-12-16';
  assert.equal((await app.call(read,{token:archive.token})).data.score,4);
  assert.equal((await app.call(read,{token:server.token})).status,403);
  assert.equal((await app.call('/api/v1/backup',{token:archive.token})).status,403);
  for(const auth of [{cookie},{token:server.token}]) {
    const backup=await app.call('/api/v1/backup',auth);
    assert.equal(backup.status,200);
    const tables=backup.data.data.tables;
    assert.equal(tables.daily_scores[0].score,4);
    assert.ok(tables.idempotency.some(row=>row.key==='daily-scores:'+save_id));
  }
  const other=randomUUID(),token=randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) SELECT ?,?,password_hash,created_at FROM matrix_users LIMIT 1')
    .bind(other,'other-'+other).run();
  await app.db.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
    .bind(digest(token),other,new Date(Date.now()+86400000).toISOString()).run();
  const foreign={cookie:'matrix_session='+token};
  for(const path of [read,'/api/v1/note-entries/dates','/api/v1/memos','/api/v1/work-reminders','/api/v1/backup'])
    assert.equal((await app.call(path,foreign)).status,401,path);
  assert.equal((await app.call('/api/v1/memos',{cookie,settings:{...app.env,MEMOS_OWNER_ID:other}})).status,403);
  const unconfigured={...app.env,DAILY_NOTES_OWNER_ID:undefined,PUBLIC_BUSINESS_USER_ID:undefined};
  assert.equal((await app.call('/api/v1/memos',{...foreign,settings:unconfigured})).status,503);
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
  // 同步密钥只开同步接口：拿它读日记、读录音都不行（东京放日记的工具核对那一篇改用自己的 diary 钥匙）。
  for(const path of ['/drive-archive/diaries','/drive-archive/diaries/2026-12-16','/drive-archive/recordings/days?from=2026-12-01&to=2026-12-17'])
    assert.equal((await app.call('/api/v1'+path,{headers:{Authorization:'Bearer '+sync}})).status,401,path);
  assert.equal((await app.call('/api/v1/drive-archive/diaries',{headers:{Authorization:'Bearer '+'b'.repeat(64)}})).status,401);
  const diary=await app.key(['service:diary'],'东京放日记');
  assert.notEqual((await app.call('/api/v1/drive-archive/diaries/2026-12-16',{token:diary.token})).status,401);
  // 东京接录音的工具：只能按编号读一条归档录音和它的原声分块。目录、按天、搜索、日记、站内录音、同步数据和写入都不开。
  const recording=await app.key(['service:recording'],'东京接录音'),play='/audio/'+randomUUID();
  for(const path of ['/drive-archive/recordings/r0123456789abcdef','/drive-archive/recordings/r0123456789abcdef'+play])
    assert.ok(![401,403].includes((await app.call('/api/v1'+path,{token:recording.token,headers:{Range:'bytes=0-1023'}})).status),path);
  for(const path of ['/drive-archive/recordings','/drive-archive/recordings?date=2026-12-16&text=1','/drive-archive/recordings/days',
    '/drive-archive/recordings/r0123456789abcdef/audio/1','/drive-archive/diaries/2026-12-16','/drive-archive/sync?media=1',
    '/recordings','/recordings/'+randomUUID()+'/audio','/note-entries','/backup'])
    assert.equal((await app.call('/api/v1'+path,{token:recording.token})).status,path.startsWith('/drive-archive/sync')?401:403,path);
  for(const method of ['POST','PUT','DELETE'])
    assert.equal((await app.call('/api/v1/drive-archive/recordings/r0123456789abcdef',{method,token:recording.token,body:{}})).status,403,method);
  assert.equal((await app.call('/api/v1/drive-archive/recordings/r0123456789abcdef',{token:diary.token})).status,403);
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
  const connector=await app.key(['mcp','owner:'+app.owner],'Claude 连接器'),service=await app.key(['service:erha'],'二哈写作');
  await app.key(['mcp-pending','x','y',new Date().toISOString(),app.owner],'Claude 连接器（等待确认）');
  const tool=(name,args={})=>app.call('/mcp',{method:'POST',token:connector.token,body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}});
  const listed=await tool('list_todos',{date:'2026-12-17'});
  assert.equal(listed.status,200);assert.match(listed.json.result.content[0].text,/连接器能看到/);
  const notes=await tool('api_request',{method:'GET',path:'/daily-notes?date=2026-12-17'});
  assert.equal(notes.json.result.isError,undefined,notes.text);
  // 网站存的 AI 服务商钥匙、审计记录、登录和钥匙管理，连接器一律碰不到；主人自己在网站上照旧能管。
  for(const [method,path] of [['GET','/ai-keys'],['GET','/ai-providers'],['PUT','/ai-providers/settings'],['POST','/ai-keys'],['DELETE',
    '/ai-keys/'+randomUUID()],['GET','/audit'],['GET','/api-keys'],
    ['POST','/auth/sign-out-everywhere'],['GET','/auth/account'],['GET','/backup']]) {
    const blocked=await tool('api_request',{method,path,...(method==='POST'?{body:{}}:{})});
    assert.equal(blocked.json.result.isError,true,method+' '+path);
  }
  assert.equal((await app.call('/api/v1/ai-keys',{cookie:session})).status,200);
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
  assert.equal(consent.status,200);assert.match(consent.text,/设置 → API 管理/);assert.doesNotMatch(consent.text,/管理员/);
  const post=cookie=>app.call('/oauth/authorize',{method:'POST',cookie,headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form});
  const anonymous=await post();
  assert.equal(anonymous.status,200);assert.match(anonymous.text,/需要先登录/);assert.doesNotMatch(anonymous.text,/公开模式/);
  const approved=await post(await app.signIn());
  assert.equal(approved.status,302);assert.match(approved.headers.get('location'),/^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=[a-f0-9]{64}&state=s$/);
});

test('the manual key workflow writes rows the login gate accepts, and checks its inputs first',async t=>{
  const {plan,SCOPES}=await import('../.github/scripts/site-login-keys.mjs');
  const {SERVICE_KINDS}=await import('../src/site-login.mjs');
  assert.deepEqual([...SCOPES],[...SERVICE_KINDS]);
  const app=await setup(t);
  const run=async input=>{for(const {sql,params} of plan(input).statements)await app.db.prepare(sql).bind(...params).run();};
  // 以后忘了密码（reset）：发新的，旧的作废；新的能用；不冻结，用之前旧密码照旧能登录。
  const first=randomBytes(32).toString('hex'),second=randomBytes(32).toString('hex'),password='s'.repeat(11);
  await run({action:'reset',sha256:digest(first),hours:'6'});
  await run({action:'reset',sha256:digest(second),hours:'6'});
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:PASSWORD}})).status,200);
  const redeem=(token,value=password)=>app.call('/api/v1/auth/setup',{method:'POST',body:{token,username:'haoduoyu',password:value}});
  assert.equal((await redeem(second,'s'.repeat(10))).json.error.code,'INVALID_PASSWORD');
  assert.equal((await redeem(first)).json.error.code,'SETUP_LINK_INVALID');
  assert.equal((await redeem(second)).status,200);
  // 后台钥匙：每种只开自己的门；撤销以后不能用。
  for(const scope of SCOPES) {
    const key='hdys_'+randomBytes(32).toString('hex');
    await run({action:'service',sha256:digest(key),scope,name:'合成 '+scope});
    // replay 只开专用清单和登记，连通用的身份查询也关闭。
    assert.equal((await app.call('/api/v1/auth/me',{token:key})).status,scope==='replay'?403:200,scope);
    assert.equal((await app.call('/api/v1/daily-notes',{token:key})).status,403,scope);
  }
  const key='hdys_'+randomBytes(32).toString('hex');
  await run({action:'service',sha256:digest(key),scope:'erha',name:'二哈写作'});
  assert.equal((await app.call('/api/v1/ai-reports',{token:key})).status,200);
  const {id}=await app.db.prepare("SELECT id FROM matrix_api_keys WHERE token_hash=?").bind(digest(key)).first();
  await run({action:'revoke',id});
  assert.equal((await app.call('/api/v1/ai-reports',{token:key})).status,401);
  const audit=(await app.db.prepare("SELECT action,detail_json FROM matrix_audit WHERE actor='ops:site-login-keys' ORDER BY created_at,rowid").all()).results;
  assert.deepEqual(audit.map(row=>row.action),['auth.setup_link_created','auth.setup_link_created',...SCOPES.map(()=>'api_key.created'),
    'api_key.created','api_key.revoked']);
  assert.equal(JSON.parse(audit[0].detail_json).kind,'reset');
  // 输入不对就不发请求。
  for(const [input,code] of [[{action:'reset',sha256:'hdy_x'},'TOKEN_SHA256'],[{action:'reset',sha256:'a'.repeat(64),hours:'48'},'HOURS'],
    [{action:'first-setup',sha256:'a'.repeat(64),hours:'6'},'KEEP'],[{action:'first-setup',sha256:'a'.repeat(64),keep:'1 OR 1=1'},'KEEP'],
    [{action:'service',sha256:'a'.repeat(64),scope:'admin',name:'x'},'SCOPE'],[{action:'service',sha256:'a'.repeat(64),scope:'bots',name:'x'},'SCOPE'],
    [{action:'service',sha256:'a'.repeat(64),scope:'erha',name:' '},'NAME'],[{action:'revoke',id:'1 OR 1=1'},'KEY_ID'],[{action:'setup'},'ACTION'],
    [{action:'drop'},'ACTION']])
    assert.throws(()=>plan(input),new RegExp('^Error: '+code+'$'));
});

test('first switch: freezing stops the old password, every old login and pending approvals; only the setup link and approved callers get in',async t=>{
  const {plan}=await import('../.github/scripts/site-login-keys.mjs');
  const app=await setup(t),open={...app.env,PUBLIC_BUSINESS_MODE:'1'};
  delete open.LOGIN_REQUIRED;
  // 切换前：两条来路不明的旧登录（像 11-27、12-01 那两条），能批准新的 AI 连接。
  const login=async settings=>{
    const result=await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:PASSWORD},settings});
    return {status:result.status,cookie:result.headers.get('set-cookie')?.split(';')[0]};
  };
  const [old1,old2]=[(await login(open)).cookie,(await login(open)).cookie];
  const form=new URLSearchParams({response_type:'code',client_id:'claude-1',redirect_uri:'https://claude.ai/api/mcp/auth_callback',
    code_challenge:'a'.repeat(43),code_challenge_method:'S256',state:'s'}).toString();
  const approve=(cookie,settings=app.env)=>app.call('/oauth/authorize',{method:'POST',cookie,settings,
    headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form});
  assert.equal((await approve(old1,open)).status,302);
  const pending=await app.db.prepare("SELECT count(*) AS n FROM matrix_api_keys WHERE permissions_json LIKE '[\"mcp-pending\"%'").first();
  assert.equal(pending.n,1);
  const mine=await app.key(['mcp','owner:'+app.owner],'Claude 连接器'),stranger=await app.key(['mcp','owner:'+app.owner],'不认识的连接器');
  const xiao=await app.key(['service:xiaoxiaoyu'],'小小鱼');
  const legacy='hdy_'+randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'老凭证',digest(legacy),JSON.stringify(['toutiao-haoduoyu']),'["read","write"]',new Date().toISOString()).run();
  // 冻结（总闸还没开，公开模式照旧）：
  const token=randomBytes(32).toString('hex'),password='s'.repeat(11);
  const frozen=plan({action:'first-setup',sha256:digest(token),hours:'6',keep:mine.id});
  for(const {sql,params,expect} of frozen.statements) {
    const result=await app.db.prepare(sql).bind(...params).run();
    if(expect!==undefined)assert.equal(result.meta.changes,expect,sql);
  }
  for(const settings of [open,app.env]) {
    assert.equal((await login(settings)).status,401);
    for(const cookie of [old1,old2])assert.notEqual((await app.call('/api/v1/backup',{cookie,settings})).status,200);
    assert.match((await approve(old2,settings)).text,/需要/);
  }
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM matrix_sessions').first()).n,0);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_api_keys WHERE permissions_json LIKE '[\"mcp-pending\"%'").first()).n,0);
  // 设置链接要等总闸打开。
  const early=await app.call('/api/v1/auth/setup',{method:'POST',settings:open,body:{token,username:'haoduoyu',password}});
  assert.equal(early.json.error.code,'LOGIN_NOT_ON');
  // 总闸打开、主人还没设好：没人能登录；主人核准的连接和后台钥匙照旧能用，其余作废。
  const tool=key=>app.call('/mcp',{method:'POST',token:key.token,body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'list_todos',arguments:{}}}});
  assert.equal((await tool(mine)).status,200);
  assert.equal((await tool(stranger)).status,401);
  assert.equal((await app.call('/api/v1/articles',{token:legacy})).status,401);
  assert.equal((await app.call('/api/v1/ai-reports',{token:xiao.token})).status,200);
  assert.equal((await app.call('/api/v1/auth/me')).status,401);
  // 主人用链接设好：马上进得去，旧密码仍然不行，链接作废。
  const short=await app.call('/api/v1/auth/setup',{method:'POST',body:{token,username:'haoduoyu',password:'s'.repeat(10)}});
  assert.equal(short.json.error.code,'INVALID_PASSWORD');
  const done=await app.call('/api/v1/auth/setup',{method:'POST',body:{token,username:'haoduoyu',password}});
  assert.equal(done.status,200,done.text);
  assert.equal((await app.call('/api/v1/auth/me',{cookie:done.headers.get('set-cookie').split(';')[0]})).data.login,true);
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:PASSWORD}})).status,401);
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:'haoduoyu',password}})).status,200);
  assert.equal((await app.call('/api/v1/auth/setup',{method:'POST',body:{token,username:'haoduoyu',password}})).json.error.code,'SETUP_LINK_INVALID');
  const audit=(await app.db.prepare("SELECT action,detail_json FROM matrix_audit WHERE action IN ('auth.first_setup_frozen','auth.setup') ORDER BY created_at,rowid").all()).results;
  assert.deepEqual(audit.map(row=>row.action),['auth.first_setup_frozen','auth.setup']);
  assert.equal(JSON.parse(audit[0].detail_json).kept_connectors,1);assert.equal(JSON.parse(audit[1].detail_json).kind,'first');
});

test('wrong current passwords count together on the old and new change-password routes; setup still works after the shared login quota runs out',async t=>{
  const app=await setup(t),open={...app.env,PUBLIC_BUSINESS_MODE:'1'};
  delete open.LOGIN_REQUIRED;
  const old=await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:PASSWORD},settings:open});
  const oldCookie=old.headers.get('set-cookie').split(';')[0],csrf=old.data.csrfToken;
  const session=await app.signIn(),next='x'.repeat(11);
  const viaOld=(currentPassword,newPassword=next)=>app.call('/api/v1/auth/password',{method:'PUT',cookie:oldCookie,settings:open,headers:{'X-CSRF-Token':csrf},
    body:{currentPassword,newPassword}});
  assert.equal((await viaOld(PASSWORD,'x'.repeat(10))).json.error.code,'INVALID_PASSWORD');
  const viaNew=currentPassword=>app.call('/api/v1/auth/change-password',{method:'POST',cookie:session,headers:page,body:{currentPassword,newPassword:next}});
  // 新旧两个入口交替输错：第 6 次起要等，不管走哪个入口。
  for(let i=0;i<5;i++)assert.equal((await (i%2?viaNew:viaOld)('Wrong-current-password-'+i)).status,403,String(i));
  const viaRename=currentPassword=>app.call('/api/v1/auth/change-username',{method:'POST',cookie:session,headers:page,
    body:{currentPassword,currentUsername:USERNAME,newUsername:'another-name'}});
  for(const attempt of [viaOld,viaNew,viaRename]) {
    const waiting=await attempt('Wrong-again-password');
    assert.equal(waiting.status,429);assert.ok(Number(waiting.headers.get('retry-after'))>=1);
  }
  // 连对的也要等，等过了再改；老接口请求和回答的格式不变。
  assert.equal((await viaOld(PASSWORD)).status,429);
  await app.db.prepare("UPDATE matrix_login_attempts SET window_start=window_start-60000 WHERE bucket LIKE 'login-name:%'").run();
  const changed=await viaOld(PASSWORD);
  assert.equal(changed.status,200,changed.text);assert.deepEqual(changed.data,{changed:true,login_required:true});
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_login_attempts WHERE bucket LIKE 'login-name:%'").first()).n,0);
  // 大家共用的登录额度被人耗光：登录要等，用设置链接照样能设、设好马上能登录。
  await app.db.prepare('INSERT OR REPLACE INTO matrix_login_attempts(bucket,attempts,window_start) VALUES(?,?,?)')
    .bind('ip:'+digest('shared-unverified-edge'),500,Date.now()).run();
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:USERNAME,password:next}})).status,429);
  const token=randomBytes(32).toString('hex'),password='Synthetic-setup-pass-2026';
  await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'主人设置链接',digest(token),'[]',JSON.stringify(['owner-setup',new Date(Date.now()+3600000).toISOString(),'reset']),
      new Date().toISOString()).run();
  const done=await app.call('/api/v1/auth/setup',{method:'POST',body:{token,username:'haoduoyu',password}});
  assert.equal(done.status,200,done.text);
  assert.equal((await app.call('/api/v1/auth/login',{method:'POST',body:{username:'haoduoyu',password}})).status,200);
});

test('before the login switch is on, background keys already work, so each program can move to its key first',async t=>{
  const app=await setup(t),open={...app.env,PUBLIC_BUSINESS_MODE:'1'};
  delete open.LOGIN_REQUIRED;
  const call=(path,options={})=>app.call(path,{...options,settings:open});
  const bots=await app.key(['service:xiaoxiaoyu'],'小小鱼'),server=await app.key(['service:server'],'美国服务器');
  assert.equal((await call('/api/v1/ai-reports',{token:bots.token})).status,200);
  assert.equal((await call('/api/v1/review/overview?account=V%E5%AD%97',{token:bots.token})).status,200);
  assert.equal((await call('/api/v1/daily-notes',{token:bots.token})).status,403);
  assert.equal((await call('/api/v1/ai-reports/'+randomUUID(),{method:'DELETE',token:bots.token,headers:page,body:{}})).status,403);
  const backup=await call('/api/v1/backup',{token:server.token});
  assert.equal(backup.status,200);assert.ok(backup.data.data.tables);
  const alert=await call('/api/v1/todos',{method:'POST',token:server.token,headers:page,body:todo('美服提醒')});
  assert.equal(alert.status,201,alert.text);
  // 不带钥匙的照旧是公开模式，也不显示登录那一页；撤销了的后台钥匙不能退回公开入口。
  const me=await call('/api/v1/auth/me');
  assert.equal(me.status,200);assert.equal(me.data.login,undefined);
  assert.equal((await call('/api/v1/ai-reports')).status,200);
  await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),bots.id).run();
  assert.equal((await call('/api/v1/ai-reports',{token:bots.token})).status,401);
  assert.equal((await call('/api/v1/memos',{token:'hdys_invalid'})).status,401);
  // 设置链接要等总闸打开才能用；提前点了说清楚，链接不作废。
  const early=await call('/api/v1/auth/setup',{method:'POST',body:{token:'a'.repeat(64),username:'haoduoyu',password:'Synthetic-setup-pass-2026'}});
  assert.equal(early.status,409);assert.equal(early.json.error.code,'LOGIN_NOT_ON');
});

async function pairedWorkspace(t,options) {
  const app=await setup(t,options),cookie=await app.signIn(),other=randomUUID(),stamp=new Date().toISOString(),date=stamp.slice(0,10);
  const token=randomBytes(32).toString('hex'),foreign='matrix_session='+token;
  const insert=(name,row)=>app.db.prepare('INSERT INTO matrix_'+name+' ('+Object.keys(row).join(',')+') VALUES ('+
    Object.keys(row).map(()=>'?').join(',')+')').bind(...Object.values(row));
  await app.db.batch([
    insert('users',{id:other,username:'other-'+other,password_hash:'unused',created_at:stamp}),
    insert('sessions',{token_hash:digest(token),user_id:other,expires_at:'2099-01-01T00:00:00.000Z'}),
  ]);
  for(const [user_id,tag] of [[app.owner,'self-'],[other,'foreign-']]) {
    const base={user_id,created_at:stamp,updated_at:stamp,version:1},note={...base,change_seq:1};
    const group_id=randomUUID(),entry_id=randomUUID();
    await app.db.batch([
      insert('todos',{...base,id:randomUUID(),date,text:tag+'todo',completed:0}),
      insert('unscheduled_todos',{...base,id:randomUUID(),text:tag+'later',completed:0}),
      insert('daily_notes',{...note,date,text:tag+'life'}),
      insert('daily_work_notes',{...note,date,text:tag+'work'}),
      insert('note_entries',{...note,id:entry_id,date,category:'life',text:tag+'entry'}),
      insert('note_entries',{...note,id:randomUUID(),date,category:'work',text:tag+'project'}),
      insert('note_labels',{user_id,name:'想法池',created_at:stamp}),
      insert('note_labels',{user_id,name:tag+'label',created_at:stamp}),
      insert('note_entry_labels',{user_id,entry_id,label:'想法池'}),
      insert('work_reminders',{...note,id:randomUUID(),date,source_key:'synthetic',summary:tag+'reminder'}),
      insert('memo_groups',{...note,id:group_id,title:tag+'group',position:0}),
      insert('memo_notes',{...note,id:randomUUID(),group_id,title:tag+'memo',body:tag+'body',position:0}),
    ]);
  }
  return {app,cookie,foreign,other,date};
}

test('private snapshots check every source owner before serving a window, scope, day or index with either login setting',async t=>{
  const {app,cookie,foreign,other,date}=await pairedWorkspace(t);
  const day='/snapshot?date='+date,daily=[day,day+'&notes=all','/snapshot/index','/snapshot/index?notes=all'];
  const window='/workbench-snapshot?version=2&window=',workbench=[window+'date&date='+date,window+'recent','/workbench-snapshot/scope'];
  const archive=await app.key(['service:archive']),server=await app.key(['service:server']);
  for(const LOGIN_REQUIRED of ['0','1']) {
    const settings={...app.env,LOGIN_REQUIRED,PUBLIC_BUSINESS_MODE:'0'};
    const read=(path,options={})=>app.call('/api/v1'+path,{settings,cookie,...options});
    async function denied(path,options,statuses) {
      const result=await read(path,options);
      assert.ok(statuses.includes(result.status),LOGIN_REQUIRED+' '+path+' returned '+result.status);
      assert.equal(result.data,undefined);assert.doesNotMatch(result.text,/foreign-|self-|scope_id|content_hash/);
    }
    for(const path of [...daily,...workbench]) {
      const own=await read(path);
      assert.equal(own.status,200,path+' '+own.status);assert.doesNotMatch(own.text,/foreign-/);
      if(path.startsWith(window))for(const tag of ['todo','later','life','work','entry','project','label','reminder','group','memo','body'])
        assert.ok(own.text.includes('self-'+tag),tag);
      if(path.startsWith(day)) {
        assert.equal(own.data.data.notes[0].text,'self-life');
        if(path.endsWith('notes=all'))assert.equal(own.data.data.work_notes[0].text,'self-work');
      }
      await denied(path,{cookie:undefined},[401]);
      await denied(path,{cookie:foreign},[401,403]);
      for(const key of ['DAILY_NOTES_OWNER_ID','PUBLIC_BUSINESS_USER_ID',...(workbench.includes(path)?['MEMOS_OWNER_ID']:[])]) {
        await denied(path,{settings:{...settings,[key]:other}},[401,403]);
        await denied(path,{settings:{...settings,[key]:undefined}},[503]);
      }
    }
    const mixed={...settings,MEMOS_OWNER_ID:other};
    // 先用明确公开的独立归属填入窗口缓存，再走登录总闸。相同的缓存键也不能代替本次归属核验。
    if(LOGIN_REQUIRED==='1') {
      const open=await read(workbench[0],{cookie:undefined,settings:{...mixed,LOGIN_REQUIRED:'0',PUBLIC_BUSINESS_MODE:'1'}});
      assert.equal(open.status,200);assert.match(open.text,/foreign-body/);
      await denied(workbench[0],{settings:mixed},[403]);
      await denied(day,{cookie:foreign,settings:{...settings,DAILY_NOTES_OWNER_ID:other,MEMOS_OWNER_ID:other}},[403]);
    }
    for(const value of ['invalid',randomUUID()])
      await denied(workbench[0],{settings:{...settings,MEMOS_OWNER_ID:value}},[403,503]);
    await denied('/memos',{settings:mixed},[403]);
    await denied(workbench[0],{settings:mixed,headers:{'X-CSRF-Token':'present'}},[403]);
    await denied('/ideas',{settings:{...settings,DAILY_NOTES_OWNER_ID:other}},[401,403]);
    assert.match((await read('/ideas')).text,/self-entry/);
    if(LOGIN_REQUIRED==='1')await denied('/todos?date='+date,{settings:{...settings,PUBLIC_BUSINESS_USER_ID:other}},[403]);
    const backup=await read('/backup',{settings:mixed});
    assert.equal(backup.status,200);assert.doesNotMatch(backup.text,/foreign-/);
    for(const service of [archive,server])for(const path of [day,workbench[0],workbench[2]])
      await denied(path,{cookie:undefined,token:service.token},[403]);
    assert.equal((await read('/memos',{cookie:undefined,token:archive.token})).status,200);
    assert.equal((await read('/backup',{cookie:undefined,token:server.token})).status,200);
  }
});

test('service keys require the original site owner and all three bindings, even before login is required',async t=>{
  const {app,cookie,foreign,other,date}=await pairedWorkspace(t);
  const services={};
  for(const kind of ['archive','server','erha','xiaoxiaoyu','diary'])services[kind]=await app.key(['service:'+kind]);
  const memo=await app.db.prepare('SELECT id FROM matrix_memo_notes WHERE user_id=?').bind(app.owner).first();
  const reads=['/memos','/memos/notes/'+memo.id,'/todos?date='+date,'/note-entries?category=life&date='+date,
    '/note-entries/month?month='+date.slice(0,7),'/daily-scores?date='+date,'/work-reminders?date='+date,'/ai-reports'];
  const fields=['DAILY_NOTES_OWNER_ID','PUBLIC_BUSINESS_USER_ID','MEMOS_OWNER_ID'];
  const wrong=Object.fromEntries(fields.map(field=>[field,other]));
  const mixed=await app.key(['service:archive','service:server']);
  for(const LOGIN_REQUIRED of ['0','1']) {
    const call=(key,path,overrides={},options={})=>app.call('/api/v1'+path,{
      settings:{...app.env,LOGIN_REQUIRED,...overrides},token:key.token,...options});
    async function denied(key,path,overrides={},options={},status=403) {
      const r=await call(key,path,overrides,options);
      assert.equal(r.status,status,LOGIN_REQUIRED+' '+path);assert.equal(r.data,undefined);
      assert.doesNotMatch(r.text,/foreign-|self-/);
    }
    for(const overrides of [...fields.flatMap(field=>[{[field]:undefined},{[field]:other}]),wrong]) {
      for(const path of reads.slice(0,4))await denied(services.archive,path,overrides,{cookie:foreign});
      await denied(services.server,'/backup',overrides,{cookie});
    }
    for(const key of Object.values(services)) {
      assert.equal((await call(key,'/auth/me')).status,200);
      await denied(key,'/auth/me',wrong);
    }
    for(const key of [services.erha,services.xiaoxiaoyu]) {
      assert.equal((await call(key,'/ai-reports')).status,200);
      await denied(key,'/ai-reports',wrong);
      await denied(key,'/backup');
    }
    await denied(services.diary,'/drive-archive/diaries/2026-12-16',wrong,{},LOGIN_REQUIRED==='1'?403:404);
    await denied(services.server,'/todos',wrong,{method:'POST',headers:page,body:todo('合成提醒')});
    for(const path of reads) {
      const r=await call(services.archive,path,{}, {cookie:foreign});
      assert.equal(r.status,200,path);assert.doesNotMatch(r.text,/foreign-/);
      if(reads.indexOf(path)<4)assert.match(r.text,/self-/);
    }
    for(const path of ['/daily-notes','/memos/notes/trash','/memos/operations/'+randomUUID(),'/backup','/workbench-snapshot/scope'])
      await denied(services.archive,path);
    await denied(services.archive,'/todos',{}, {method:'POST',headers:page,body:todo('禁止写入')});
    await denied(mixed,'/memos');
    assert.equal((await call(services.server,'/backup')).status,200);
    assert.equal((await app.call('/api/v1/memos',{cookie,settings:{...app.env,LOGIN_REQUIRED}})).status,200);
  }
  // 所有配置都相同时仍须有独立证据；不能只查到一个存在的用户就放行。
  const proof=await app.db.prepare("SELECT * FROM matrix_audit WHERE action='auth.bootstrap'").first();
  await app.db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'user:'+other,proof.action,other,'{}',proof.created_at).run();
  async function rejectUnprovenOwner() {
    for(const LOGIN_REQUIRED of ['0','1'])for(const [key,path] of [[services.server,'/backup'],[services.archive,'/memos']]) {
      const result=await app.call('/api/v1'+path,{settings:{...app.env,LOGIN_REQUIRED},token:key.token});
      assert.equal(result.status,503);assert.equal(result.data,undefined);
    }
  }
  await rejectUnprovenOwner(); // 两条初始化记录
  await app.db.prepare("DELETE FROM matrix_audit WHERE action='auth.bootstrap' AND entity_id=?").bind(other).run();
  await app.db.prepare('UPDATE matrix_audit SET actor=? WHERE id=?').bind('user:'+other,proof.id).run();
  await rejectUnprovenOwner(); // 操作者和记录指向不同用户
  await app.db.prepare('DELETE FROM matrix_audit WHERE id=?').bind(proof.id).run();
  await rejectUnprovenOwner(); // 无初始化记录
});

test('server backup restores the owner workspace and receipts while operations restore retains both users',async t=>{
  const {app,cookie,date}=await pairedWorkspace(t),server=await app.key(['service:server']),save_id=randomUUID();
  assert.equal((await app.call('/api/v1/daily-scores/'+date,{method:'PUT',headers:page,cookie,body:{score:4,version:0,save_id}})).status,200);
  const backup=await app.call('/api/v1/backup',{token:server.token});
  assert.equal(backup.status,200);assert.doesNotMatch(backup.text,/foreign-/);
  const owner=await app.call('/api/v1/backup',{cookie});
  assert.equal(owner.status,200);assert.deepEqual(backup.data.data.tables,owner.data.data.tables);
  for(const [source,expected] of [[backup.data,['self-body']],[await exportBackup(app.db),['self-body','foreign-body']]]) {
    const {db}=await fixture(t,{bootstrap:false});
    await restoreIntoEmptyDatabase(db,source,{allowEmptyRestore:true});
    assert.deepEqual((await db.prepare('SELECT body FROM matrix_memo_notes ORDER BY rowid').all()).results.map(row=>row.body),expected);
    assert.equal((await db.prepare('SELECT score FROM matrix_daily_scores WHERE user_id=?').bind(app.owner).first()).score,4);
    assert.ok(await db.prepare('SELECT key FROM matrix_idempotency WHERE key=?').bind('daily-scores:'+save_id).first());
    assert.deepEqual((await exportBackup(db)).data.tables,source.data.tables);
    const again=await app.call('/api/v1/backup',{settings:{...app.env,DB:db},token:server.token});
    assert.equal(again.status,200);assert.doesNotMatch(again.text,/foreign-/);
  }
});

test('an orphan bootstrap still counts in either order before and after restore',async t=>{
  const {app,other,date}=await pairedWorkspace(t),orphan=randomUUID();
  const archive=await app.key(['service:archive']),server=await app.key(['service:server']);
  const routes=[[archive,'/memos'],[archive,'/todos?date='+date],[archive,'/note-entries?category=life&date='+date],[server,'/backup']];
  async function check(DB,ids) {
    const rows=await DB.prepare("SELECT entity_id FROM matrix_audit WHERE action='auth.bootstrap' ORDER BY rowid").all();
    assert.deepEqual(rows.results.map(row=>row.entity_id),ids);
    for(const LOGIN_REQUIRED of ['0','1'])for(const [key,path] of routes) {
      const settings={...app.env,DB,LOGIN_REQUIRED,DAILY_NOTES_OWNER_ID:other,PUBLIC_BUSINESS_USER_ID:other,MEMOS_OWNER_ID:other};
      const result=await app.call('/api/v1'+path,{settings,token:key.token});
      assert.equal(result.status,503,path);assert.equal(result.data,undefined);
      assert.doesNotMatch(result.text,/foreign-|self-/);
    }
  }
  for(const ids of [[orphan],[orphan,other],[other,orphan]]) {
    await app.db.batch([app.db.prepare("DELETE FROM matrix_audit WHERE action='auth.bootstrap'"),
      ...ids.map(id=>app.db.prepare("INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,'auth.bootstrap',?,'{}',?)")
        .bind(randomUUID(),'user:'+id,id,new Date().toISOString()))]);
    await check(app.db,ids);
    if(ids.length===2) {
      const {db}=await fixture(t,{bootstrap:false});
      await restoreIntoEmptyDatabase(db,await exportBackup(app.db),{allowEmptyRestore:true});
      await check(db,ids);
    }
  }
});

test('日记与旧归档分别授权，双用户、撤销、退闸、0034 越界、0035 重复记录都不能借直链读取',async t=>{
  const {app,cookie,foreign,other}=await pairedWorkspace(t,{migrationCount:35}),db=app.db; // through 0034
  const day=new Date(Date.now()+28800000).toISOString().slice(0,10);
  const call=(path,options={})=>app.call('/api/v1'+path,{cookie,...options});
  const input='/diary-inputs/'+day,flag='/recordings/enabled',old='/drive-archive/diaries/old';
  const archive='/drive-archive/recordings/voice/audio/'+randomUUID();
  await db.prepare("INSERT INTO matrix_drive_archive(id,kind,source,date,title,body,drive_path,audio_json,visibility,fingerprint) VALUES('old','diary','obsidian',?,'synthetic','private-fixture','demo','[]','public',?)")
    .bind(day,'1'.repeat(64)).run();
  const closed={...app.env,DRIVE_ARCHIVE_PRIVATE_READ:undefined,DRIVE_ARCHIVE_PUBLIC_READ:'1'};
  const me=(await call('/auth/me')).data;
  const enabled=await call(flag,{settings:closed});
  assert.equal(enabled.data.diaryScope,me.recordingScope);
  assert.equal(enabled.data.diaryArchive,false);
  assert.equal((await call(old,{settings:closed})).status,404);
  const headers={...page,'X-Diary-Owner':me.recordingScope};
  for(const [path,key,value] of [[input,'text','private-fixture'],['/diary-titles/'+day,'title','synthetic'],['/daily-scores/'+day,'score',6]]) {
    const body={[key]:value,save_id:randomUUID(),version:0};
    const save=(scope=headers)=>call(path,{settings:closed,headers:scope,method:'PUT',body});
    assert.equal((await save({...headers,'X-Diary-Owner':'0'.repeat(64)})).status,403);
    assert.equal((await save()).data[key],value);
    assert.equal((await save()).data[key],value);
  }
  assert.equal((await call(input)).data.text,'private-fixture');
  assert.equal((await call(old)).data.body,'private-fixture');
  assert.equal((await call('/drive-archive/diaries?q=private-fixture')).data.items.length,1);
  assert.equal((await call('/drive-archive/diaries/months?year='+day.slice(0,4))).data.total,1);
  const service=await app.key(['service:diary']);
  assert.equal((await call(old,{token:service.token})).data.body,'private-fixture');
  const fields=['DAILY_NOTES_OWNER_ID','PUBLIC_BUSINESS_USER_ID','MEMOS_OWNER_ID'];
  const wrong=Object.fromEntries(fields.map(field=>[field,other]));
  async function deny(options,paths) {
    for(const path of paths) {
      const result=await call(path,options);
      assert.ok([401,403,404,503].includes(result.status),path+' '+result.status);
      assert.equal(result.data,undefined);
      assert.doesNotMatch(result.text,/private-fixture/);
      assert.match(result.headers.get('cache-control'),/no-store/);
    }
  }
  const paths=[flag,input,old,archive,'/recordings/'+randomUUID()+'/audio','/drive-archive/diaries/texts?ids=old'];
  for(const who of [undefined,foreign])await deny({cookie:who},paths);
  for(const patch of [...fields.flatMap(field=>[{[field]:undefined},{[field]:other}]),wrong]) {
    const settings={...app.env,...patch};
    await deny({cookie:patch===wrong?foreign:cookie,settings},paths);
    await deny({token:service.token,settings},[old]);
  }
  for(const PUBLIC_BUSINESS_MODE of [undefined,'1']) {
    const settings={...app.env,LOGIN_REQUIRED:'0',DRIVE_ARCHIVE_PUBLIC_READ:'1',PUBLIC_BUSINESS_MODE};
    for(const who of [undefined,cookie])await deny({settings,cookie:who},paths.slice(1));
    await deny({settings,token:service.token},[old]);
  }
  const add=row=>db.prepare("INSERT INTO matrix_audit(rowid,id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,'test',?,'{}',?)")
    .bind(row,randomUUID(),'user:'+app.owner,app.owner,new Date().toISOString()).run();
  const unavailable={...app.env,DB:new Proxy(db,{get(target,key) {
    if(key==='prepare')return sql=>{if(sql.includes('pragma_index_list'))throw new Error('synthetic unavailable');return db.prepare(sql);};
    const value=target[key];return typeof value==='function'?value.bind(target):value;
  }})};
  assert.equal((await call(flag,{settings:unavailable})).json.error.code,'DIARY_UNVERIFIED');
  await deny({settings:unavailable},paths);
  await add(512);
  assert.equal((await call(input)).status,200);
  await add(513);
  assert.equal((await call(flag)).json.error.code,'DIARY_UNVERIFIED');
  await deny({},paths);
  await deny({token:service.token},[old]);
  await add(2897);
  const draft={text:'private-fixture',version:1,save_id:randomUUID()};
  const retry=()=>call(input,{method:'PUT',headers,body:draft});
  for(const result of [await call(flag),await call(input),await retry()]) {
    assert.equal(result.status,503);
    assert.equal(result.json.error.code,'DIARY_UNVERIFIED');
    assert.doesNotMatch(result.text,/private-fixture/);
  }
  await applyFixtureMigrations(db,{through:36}); // 原样执行 0035，仍保留 513 和 2897 两条越界记录。
  assert.equal((await call(flag)).data.diaryScope,me.recordingScope);
  assert.equal((await call(flag)).data.diaryPage,true);
  assert.equal((await call(input)).data.version,1);
  assert.equal((await retry()).data.version,2);
  assert.equal((await retry()).data.version,2);
  assert.equal((await call(input)).data.text,'private-fixture');
  assert.equal((await call(old)).data.body,'private-fixture');
  await db.prepare("UPDATE matrix_audit SET action='auth.bootstrap',entity_id=? WHERE rowid=513").bind(randomUUID()).run();
  await deny({},paths);
  await db.prepare("DELETE FROM matrix_audit WHERE rowid=513").run();
  assert.equal((await call(old)).status,200);
  await db.prepare('DELETE FROM matrix_sessions WHERE user_id=?').bind(app.owner).run();
  await deny({},paths);
});

test('登录总闸下 MCP 只按主人身份读写打分、读取小标题和录音，关闭登录时私有接口仍受限',async t=>{
  const {app,cookie,other,date}=await pairedWorkspace(t);
  const owner=await app.key(['mcp','owner:'+app.owner]),foreign=await app.key(['mcp','owner:'+other]);
  const title='/diary-titles/'+date,score='/daily-scores/'+date,read='/daily-scores?date='+date;
  const seed={title:'synthetic-title',version:0,save_id:randomUUID()};
  assert.equal((await app.call('/api/v1'+title,{method:'PUT',cookie,headers:page,body:seed})).data.title,seed.title);
  async function tool(path,{body,key=owner,settings=app.env}={}) {
    const args={method:body?'PUT':'GET',path,body};
    const result=await app.call('/mcp',{method:'POST',token:key.token,settings,
      body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'api_request',arguments:args}}});
    assert.equal(result.status,200);
    return result.json.result;
  }
  async function allowed(path,options) {
    const result=await tool(path,options);
    assert.equal(result.isError,undefined,result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const body={score:7,version:0,save_id:randomUUID()};
  assert.equal((await allowed(read)).version,0);
  assert.equal((await allowed(score,{body})).score,7);
  assert.equal((await allowed(score,{body})).version,1);
  assert.equal((await allowed(read)).score,7);
  assert.equal((await allowed('/daily-scores?month='+date.slice(0,7))).items[0].score,7);
  assert.equal((await allowed(title)).title,seed.title);
  assert.equal((await tool(title,{body:seed})).isError,true);
  for(const opts of [{key:foreign},{settings:{...app.env,MEMOS_OWNER_ID:other}}]) {
    for(const path of [read,title,score]) {
      const result=await tool(path,{...opts,body:path===score?{score:9,version:1,save_id:randomUUID()}:undefined});
      assert.equal(result.isError,true);
      assert.doesNotMatch(result.content[0].text,/synthetic-title/);
    }
  }
  assert.equal((await allowed(read)).score,7);
  for(const path of ['/drive-archive/diaries','/%2e/drive-archive/diaries','/drive-archive/recordings/voice/audio/file',
    '/diary-inputs/'+date,'/recordings','/recordings/enabled','/recordings/voice/transcript','/recording-sync/jobs']) {
    if(['/drive-archive/diaries','/%2e/drive-archive/diaries','/diary-inputs/'+date,'/recordings'].includes(path)) {
      assert.equal((await tool(path,{key:foreign})).isError,true,path);
      assert.equal((await tool(path,{settings:{...app.env,MEMOS_OWNER_ID:other}})).isError,true,path);
    } else assert.equal((await tool(path)).isError,true,path);
    const result=await tool(path,{settings:{...app.env,LOGIN_REQUIRED:'0'}});
    assert.equal(result.isError,true,path);
    assert.match(result.content[0].text,/这个接口不对连接器开放/);
  }
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_sessions WHERE expires_at<?").bind(new Date(Date.now()+86400000).toISOString()).first()).n,0);
});

async function reportRoundTrip(app,auth) {
  const list='/api/v1/ai-reports',id=randomUUID(),url=list+'/'+id;
  const send=(method,body)=>app.call(url,{...auth,method,body});
  const read=async()=> (await app.call(list,auth)).data.items.find(row=>row.id===id);
  assert.equal((await send('PUT',{author:'Muse',content:'合成日报'})).status,201);
  assert.equal((await send('PUT',{author:'Muse',content:'合成日报'})).status,200);
  assert.equal((await app.call(list,auth)).data.items.length,1);
  const row=await read();
  assert.equal(row.content,'合成日报');
  const edit={content:'合成修订',save_id:randomUUID(),expected_hash:row.content_hash};
  assert.equal((await send('PATCH',edit)).status,200);
  assert.equal((await read()).content,edit.content);
  assert.equal((await send('PATCH',{...edit,save_id:randomUUID()})).status,409);
  if(auth.token)assert.equal((await send('DELETE',{})).status,403);
}
test('owner browser can submit and revise reports with the same-origin workspace header',async t=>{
  const app=await setup(t),cookie=await app.signIn();
  const path='/api/v1/ai-reports/'+randomUUID(),write={method:'PUT',body:{author:'Muse',content:'样例'}};
  assert.equal((await app.call(path,{...write,headers:page})).status,401);
  assert.equal((await app.call(path,{...write,cookie})).status,403);
  assert.equal((await app.call(path,{...write,cookie,headers:{...page,Origin:'https://other.invalid'}})).status,403);
  await reportRoundTrip(app,{cookie,headers:page});
});

// 网站 211：签钥匙的接口和网页入口一起拿掉了；已经签出去的钥匙（这里直接往库里放一把）照旧能用、能单独撤销。
test('Muse external connector key can no longer be issued; an existing one works without cookies or Origin and revokes separately',async t=>{
  const app=await setup(t),cookie=await app.signIn(),issue='/api/v1/auth/assistants';
  const consent={method:'POST',cookie,headers:page,body:{currentPassword:PASSWORD,confirm:'assistant',name:'Muse 1',term:'long',drive:false}};
  assert.equal((await app.call(issue,{...consent,cookie:null})).status,401);
  const gone=await app.call(issue,consent);
  assert.equal(gone.status,410,gone.text);assert.equal(gone.json.error.code,'FEATURE_RETIRED');
  assert.ok(!/hdys_/.test(gone.text));
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_api_keys WHERE permissions_json LIKE '[\"service:assistant:%'").first()).n,0);
  const made=await app.key(['service:assistant:'+app.owner+':0:-'],'Muse 1');
  const token=made.token,auth={token,external:true};
  const account=await app.call('/api/v1/auth/account',{cookie}),id=account.data.connectors[0].id;
  assert.equal(id,made.id);
  assert.ok(!account.text.includes(token));
  const call=(path,method='GET',body,opts={})=>app.call('/api/v1'+path,{...auth,method,body,...opts});
  assert.equal((await call('/ai-reports','PUT',{}, {cookie})).status,403);
  await reportRoundTrip(app,auth);
  const date=new Date(Date.now()+28800000).toISOString().slice(0,10);
  const future=randomUUID(),scheduled=randomUUID(),note=randomUUID(),review=randomUUID();
  for(const [path,method,body] of [
    ['/todos','POST',{id:scheduled,date,text:'合成待办'}],['/todos/'+scheduled+'/text','PATCH',{text:'修改',version:1}],
    ['/unscheduled-todos','POST',{id:future,text:'未来'}],['/todos/'+future+'/note','PATCH',{note:'备注',version:1}],
    ['/note-entries/'+note,'PUT',{date,category:'life',text:'碎碎念',save_id:randomUUID(),version:0}],
    ['/note-entries/'+note+'/move','POST',{date:'2020-01-03',category:'work',version:1}],
    ['/diary-titles/'+date,'PUT',{title:'合成标题',version:0,save_id:randomUUID()}],
    ['/diary-inputs/'+date,'PUT',{text:'合成日记',version:0,save_id:randomUUID()}],
    ['/review/notes/'+review,'PUT',{account:'合成',note_date:date,kind:'insight',title:'复盘'}],
    ['/todos'],['/unscheduled-todos'],['/note-entries/'+note],['/review/notes/'+review],
    ['/diary-inputs/'+date],['/recordings'],['/drive-archive/diaries'],['/drive-archive/recordings']
  ]) {
    const result=await call(path,method,body);
    assert.ok([200,201].includes(result.status),path+' '+result.status+' '+result.json?.error?.code);
  }
  const moved=(await call('/note-entries/'+note)).data;
  assert.equal(moved.date,'2020-01-03');assert.equal(moved.category,'work');assert.equal(moved.text,'碎碎念');
  assert.equal((await call('/note-entries?date=2020-01-03&category=work')).data.entries[0].id,note);
  assert.equal((await call('/diary-titles/'+date)).data.title,'合成标题');
  for(const path of ['/auth/account','/auth/assistants','/auth/change-password','/api-keys','/ai-keys','/audit','/backup','/restore',
    '/drive-archive/sync-other','/review/ai/settings','/review/rules/'+review,'/memos','/recordings?deleted=1','/accounts',
    '/recordings/'+note+'/transcript','/recordings/'+note+'/finish','/auth/connectors/'+id+'/revoke','/unknown']) {
    for(const method of ['GET','POST','PUT'])assert.equal((await call(path,method)).status,403,path);
  }
  for(const url of ['/todos/'+scheduled,'/note-entries/'+note,'/recordings/'+note,'/review/notes/'+review])
    assert.equal((await call(url,'DELETE')).status,403);
  for(const settings of [{LOGIN_REQUIRED:'0'},{DAILY_NOTES_OWNER_ID:randomUUID()}])
    assert.equal((await call('/ai-reports','GET',undefined,{settings:{...app.env,...settings}})).status,403);
  assert.equal((await app.call('/api/v1/auth/change-password',{...consent,body:{currentPassword:PASSWORD,newPassword:randomUUID()}})).status,200);
  assert.equal((await call('/ai-reports')).status,200);
  assert.equal((await app.call('/api/v1/auth/connectors/'+id+'/revoke',{cookie,method:'POST',headers:page})).status,200);
  assert.equal((await call('/ai-reports')).status,401);
  assert.equal((await call('/ai-reports/'+randomUUID(),'PUT',{author:'Muse',content:'禁止写入'})).status,401);
  assert.equal((await app.call('/api/v1/ai-reports',{cookie})).data.items.length,1);
});

// 核对通过后模拟另一人改名。比较冲突发生时的全套本地状态，包含待确认任务、目录和更正回执。
async function correctionSnapshot(db) {
  return (await db.batch(['drive_archive','control','idempotency','audit'].map(table=>
    db.prepare('SELECT * FROM matrix_'+table+' ORDER BY rowid')))).map(result=>result.results);
}

test('Muse week, private Drive create-only retries and original-linked corrections survive reimport',async t=>{
  const {inventory,materialize}=await import('../scripts/drive-archive-files.mjs');
  const {createHash}=await import('node:crypto');
  const {diaryDay}=await import('../web/pages/diary.mjs');
  const app=await setup(t),cookie=await app.signIn(),day='2020-01-02';
  let key=await app.key(['service:assistant:'+app.owner+':0:-']);
  const api=(path,body,settings=app.env)=>app.call('/api/v1'+path,{token:key.token,external:true,settings,
    method:body?'POST':'GET',body});
  const save=body=>api('/assistant/diary-additions',body);
  const input={date:day,text:'一篇合成补记',save_id:randomUUID()};
  assert.equal((await save(input)).status,503);
  const folder='demo_folder',config={owner:app.owner,folder,reader_email:'approved@example.invalid',client_id:'synthetic',client_secret:'synthetic',refresh_token:'synthetic'};
  const files=new Map(),flags={ownedByMe:true,shared:false,trashed:false},scope='https://www.googleapis.com/auth/drive.file';
  const reader={type:'user',role:'reader',emailAddress:config.reader_email};
  let seq=0,lose=true,shared=true,extra=[],nextPageToken;
  app.env.MUSE_DIARY_DRIVE=JSON.stringify(config);
  assert.equal((await save(input)).json.error.code,'DRIVE_RECONSENT');
  key=await app.key(['service:assistant:'+app.owner+':0:'+driveBinding(app.env,app.owner)],'Muse 1');
  app.env.MUSE_DIARY_FETCH=async(url,opts)=>{
    const {pathname}=new URL(url);
    if(opts.redirect!=='manual')throw Error();
    if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:randomUUID(),scope});
    if(opts.method==='POST'&&pathname==='/upload/drive/v3/files') {
      const parts=opts.body.split('\r\n'),meta=JSON.parse(parts[3]),content=parts[7];
      if(meta.parents.length!==1||meta.parents[0]!==folder||!meta.id.startsWith('new-'))throw Error();
      if(files.has(meta.id))return new Response(null,{status:409});
      const item={...meta,...flags,sha256Checksum:digest(content)};
      files.set(meta.id,{item,content});
      if(lose){lose=false;throw Error();}
      return Response.json(item);
    }
    if(opts.method)throw Error();
    if(pathname.endsWith('/permissions'))return Response.json({nextPageToken,permissions:[
      {type:'user',role:'owner',emailAddress:'owner@example.invalid'},...extra]});
    if(pathname.endsWith('/generateIds'))return Response.json({ids:['new-'+(++seq)]});
    if(pathname.endsWith('/'+folder))return Response.json({...flags,id:folder,shared,name:'日记',mimeType:'application/vnd.google-apps.folder'});
    return Response.json(files.get(pathname.split('/').at(-1)).item);
  };
  assert.equal((await save(input)).status,503);
  for(const wrong of [[{...reader,emailAddress:'other@example.invalid'}],[{...reader,role:'writer'}],
    [reader,reader],[{...reader,type:'group'}],[{type:'anyone',role:'reader'}]]) {
    extra=wrong;
    assert.equal((await save(input)).status,503);
  }
  extra=[reader];nextPageToken='more';
  assert.equal((await save(input)).status,503);
  assert.equal(seq,0);
  nextPageToken=undefined;
  flags.shared=true;
  for(const change of [{text:'密码：12345678'},{folder:'other'},{text:'<!-- diary-block -->'}])
    assert.equal((await save({...input,...change})).status,400);
  assert.equal((await save(input)).status,503);
  assert.equal((await save(input)).status,200);
  assert.equal((await save({...input,save_id:randomUUID()})).status,200);
  assert.equal((await save({...input,text:'其他'})).status,409);
  assert.equal(files.size,1);
  const file=(ID,Name,content)=>{
    const bytes=Buffer.from(content);
    return {ID,Path:Name,Name,bytes,Size:bytes.length,Hashes:{md5:createHash('md5').update(bytes).digest('hex')}};
  };
  const sync=async(content,previous=null)=>{
    const rows=[file('source',day+' 原稿.md',content),...[...files.values()].map(({item,content})=>file(item.id,item.name,content))];
    const items=await Promise.all(inventory('obsidian',rows).map(entry=>materialize(entry,entry.id==='source'?previous:null,f=>f.bytes)));
    assert.equal(items.length,2);
    const result=await app.call('/api/v1/drive-archive/sync',{token:app.env.DRIVE_ARCHIVE_SYNC_TOKEN,method:'POST',
      headers:{'X-Archive-Audio-Version':'2'},body:{items}});
    assert.equal(result.status,200);
    return items[0].fingerprint;
  };
  const first=await sync('原文甲');
  const week=async()=>{
    const result=await api('/assistant/week?from=2020-01-01&to=2020-01-07');
    assert.equal(result.status,200);
    assert.equal(result.data.days.length,7);
    return result.data.days;
  };
  const days=await week();
  assert.equal(days[0].no_visible_diary,true);
  assert.equal(days[1].diaries.length,2);
  assert.equal(days[1].diaries[0].id,'source');
  await app.db.prepare("UPDATE matrix_drive_archive SET title='.note.pdf',score=8 WHERE id='source'").run();
  const summary=(await week())[1];
  assert.equal(summary.no_visible_title,true);
  assert.equal(summary.score,8);
  await app.db.prepare("UPDATE matrix_drive_archive SET title=?,score=NULL WHERE id='source'").bind(days[1].diaries[0].title).run();
  const entries=await Promise.all(days[1].diaries.map(async row=>(await api('/drive-archive/diaries/'+row.id)).data));
  const html=diaryDay({date:day,today:'2020-01-08'},{entries,recordings:[],warnings:[]});
  assert.match(html,/原文甲/);assert.match(html,/一篇合成补记/);
  flags.shared=shared=false;extra=[];
  const correction={source_id:'source',date:'2020-01-03',title:'合成标题',save_id:randomUUID(),
    expected_hash:days[1].diaries.find(item=>item.id==='source').expected_hash};
  assert.equal((await save(correction)).status,201);
  assert.equal((await save(correction)).status,200);
  assert.equal((await save({...correction,save_id:randomUUID()})).status,409);
  assert.equal(files.size,2);
  await sync('原文乙',first);
  const after=await week();
  assert.equal(after[1].diaries.length,1);assert.equal(after[2].diaries[0].title,correction.title);
  const detail=(await api('/drive-archive/diaries/source')).data;
  assert.equal(detail.date,correction.date);assert.equal(detail.body,'原文乙');assert.equal(detail.title,correction.title);
  assert.equal((await api('/assistant/week?from=2020-01-01&to=2020-01-08')).status,400);

  // Drive 已创建单独的更正文件，提交站内索引之前原篇发生变化。
  const drive=app.env.MUSE_DIARY_FETCH;
  let before;
  app.env.MUSE_DIARY_FETCH=async(url,opts)=>{
    const response=await drive(url,opts);
    if(new URL(url).pathname==='/upload/drive/v3/files') {
      await app.db.prepare("UPDATE matrix_drive_archive SET title='并发改名' WHERE id='source'").run();
      before=await correctionSnapshot(app.db);
    }
    return response;
  };
  const stale=await save({...correction,date:'2020-01-04',title:'过时更正',save_id:randomUUID(),
    expected_hash:after[2].diaries[0].expected_hash});
  assert.ok(before);
  assert.deepEqual([stale.status,stale.json.error.code],[409,'DIARY_CHANGED']);
  assert.deepEqual(await correctionSnapshot(app.db),before);
  assert.equal((await api('/drive-archive/diaries/source')).data.body,'原文乙');
});

test('assistant grants share business access, bind attribution and guard concurrent writes, expiry and revocation',async t=>{
  const app=await setup(t),cookie=await app.signIn(),names=['Muse 1','Muse 2','Cue','Claude Duet'],keys=[];
  const call=(i,path,method='GET',body)=>app.call('/api/v1'+path,{external:true,token:keys[i],method,body});
  const account=async()=> (await app.call('/api/v1/auth/account',{cookie})).data.connectors;
  for(const [i,name] of names.entries()){
    const term=i===0||i===3?'long':'day';
    keys.push((await app.key(['service:assistant:'+app.owner+':'+(term==='day'?Date.now()+86400000:0)+':-'],name)).token);
    const me=(await call(i,'/assistant/me')).data;
    assert.equal(me.name,name);assert.equal(!!me.expires_at,term==='day');
    const path='/ai-reports/'+randomUUID(),body={author:names[(i+1)%4],content:'合成日报'};
    const first=await call(i,path,'PUT',body);
    assert.equal(first.status,201);
    assert.equal(first.data.author,name);
    assert.equal((await call(i,path,'PUT',body)).status,200);
    assert.equal((await call(i,'/todos','POST',{id:randomUUID(),date:'2020-01-01',text:'示例'})).status,201);
    assert.equal((await call(i,'/auth/account')).status,403);
    assert.equal((await call(i,'/assistant/diary-additions','POST',{})).json.error.code,'DIARY_DRIVE_DISABLED');
  }
  assert.equal(new Set(keys).size,4);
  const list=await account();
  assert.ok(list.every(row=>row.kind==='assistant'&&row.last_used_at&&row.last_write?.route==='/todos'&&!row.drive));
  const rows=(await call(0,'/ai-reports')).data.items;
  assert.equal(rows.length,4);
  const row=rows[0],path='/ai-reports/'+row.id;
  const edits=await Promise.all([0,1].map(i=>call(i,path,'PATCH',{content:names[i],save_id:randomUUID(),expected_hash:row.content_hash})));
  assert.deepEqual(edits.map(s=>s.status).sort(),[200,409]);
  const writer=list.find(r=>r.name===names[edits.findIndex(s=>s.status===200)]);
  assert.equal((await app.db.prepare("SELECT actor FROM matrix_audit WHERE action='ai-reports.revise' AND entity_id=?").bind(row.id).first()).actor,'key:'+writer.id);
  assert.equal((await call(0,'/ai-reports')).data.items[0].author,row.author);
  const second=list.find(r=>r.name===names[1]),third=list.find(r=>r.name===names[2]);
  assert.equal((await app.call('/api/v1/auth/connectors/'+second.id+'/revoke',{cookie,method:'POST',headers:page})).status,200);
  assert.equal((await call(1,'/todos')).status,401);
  assert.equal((await call(2,'/todos')).status,200);
  await app.db.prepare('UPDATE matrix_api_keys SET permissions_json=? WHERE id=?')
    .bind(JSON.stringify(['service:assistant:'+app.owner+':1000000000000:-']),third.id).run();
  assert.equal((await call(2,'/todos')).status,401);
  assert.ok((await account()).find(row=>row.id===third.id).expired);
  for(const i of [0,3])assert.equal((await call(i,'/todos')).status,200);
});

test('assistant review hides deleted details and commits owned tags with version and grant checks',async t=>{
  const app=await setup(t),permissions=['service:assistant:'+app.owner+':0:-'],key=await app.key(permissions);
  const call=(path,method='GET',body,settings=app.env)=>app.call('/api/v1/review/'+path,{external:true,token:key.token,method,body,settings});
  const account='V字',day='2020-01-02',benchmark=randomUUID();
  const resources=[
    ['benchmark-accounts',benchmark,{account,platform:'sample',name:'样例'}],
    ['benchmark-articles',randomUUID(),{benchmark_account_id:benchmark,title:'示例',url:'https://example.invalid/item'}],
    ['notes',randomUUID(),{account,note_date:day,kind:'insight',title:'示例'}],
    ['account-health',randomUUID(),{account,platform:'sample',observed_on:day}]
  ];
  for(const [name,id,value] of resources)assert.equal((await call(name+'/'+id,'PUT',value)).status,201,name);
  for(const [name,id] of resources.reverse()){
    await app.db.prepare('UPDATE matrix_review_'+name.replace('-','_')+' SET deleted_at=? WHERE id=?').bind(new Date().toISOString(),id).run();
    assert.equal((await call(name+'/'+id)).status,404);
    assert.equal((await call(name+'?include_deleted=1')).status,403);
  }
  const article=randomUUID(),time=new Date().toISOString();
  await app.db.prepare('INSERT INTO matrix_review_articles(user_id,id,account,platform,title,published_at,applied_rule_ids_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(app.owner,article,account,'toutiao','示例',time,'[]',time,time).run();
  const tag='ai/tags',read=async()=> (await call(tag)).data;
  const before=await read(),body={account,tags:{[article]:{类型:'示例'}},expected_hash:before.content_hash};
  assert.equal((await call(tag,'PUT',{...body,expected_hash:undefined})).status,409);
  const results=await Promise.all([body,{...body,tags:{[article]:{类型:'合成'}}}].map(input=>call(tag,'PUT',input)));
  assert.deepEqual(results.map(row=>row.status).sort(),[200,409]);
  const saved=await read();
  assert.deepEqual(saved.tags,results.find(row=>row.status===200).data.tags);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='review-ai.tags'").first()).n,0);
  let revoked=false;
  const DB={prepare:sql=>app.db.prepare(sql),async batch(statements){
    if(!revoked&&statements.length>2){
      revoked=true;
      await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(time,key.id).run();
    }
    return app.db.batch(statements);
  }};
  assert.equal((await call(tag,'PUT',{...body,expected_hash:saved.content_hash,tags:{[article]:{类型:'失败'}}},{...app.env,DB})).status,401);
  assert.ok(revoked);
  const stored=await app.db.prepare('SELECT response_json FROM matrix_idempotency WHERE actor=? AND key=?')
    .bind('review-publication:'+app.owner,'review-tags:'+account).first();
  assert.deepEqual(JSON.parse(stored.response_json).tags,saved.tags);
});

test('assistant browser week, title, note move, Drive configuration and same-origin gate use login only',async t=>{
  const app=await setup(t),cookie=await app.signIn(),today=new Date(Date.now()+28800000).toISOString().slice(0,10);
  const call=(path,method='GET',body,headers=page)=>app.call('/api/v1'+path,{cookie,method,body,headers});
  const addition='/assistant/diary-additions',week='/assistant/week?from='+today+'&to='+today;
  assert.equal((await app.call('/api/v1'+week)).status,401);
  assert.equal((await call(addition,'POST',{},{})).status,403);
  assert.equal((await call(addition,'POST',{},{...page,Origin:'https://example.invalid'})).status,403);
  assert.equal((await call(addition,'POST',{})).json.error.code,'DIARY_DRIVE_DISABLED');
  const title='/diary-titles/'+today,note='/note-entries/'+randomUUID();
  assert.equal((await call(title,'PUT',{title:'合成标题',version:0,save_id:randomUUID()})).status,200);
  assert.equal((await call(title)).data.title,'合成标题');
  assert.ok((await call(note,'PUT',{category:'life',date:today,text:'核对分类',version:0,save_id:randomUUID()})).status<300);
  assert.equal((await call(note+'/move','POST',{date:today,category:'work',version:1})).status,200);
  const result=(await call(week)).data;
  assert.equal(result.drive,false);assert.equal(result.days[0].work,1);assert.equal(result.days[0].life,0);
  assert.equal(result.days[0].no_visible_title,false);
  assert.equal((await call('/auth/account')).data.connectors.length,0);
});

test('diary delivery needs the owner session, live server and both service identities, handles lost responses',async t=>{
  const app=await setup(t),cookie=await app.signIn(),date='2023-04-01',reader=await app.key(['service:diary']);
  const token=app.env.DRIVE_ARCHIVE_SYNC_TOKEN,path='/api/v1/assistant/diary-delivery';
  const body={date,text:'合成文字',save_id:randomUUID()};
  const save=(input=body,headers=page)=>app.call(path,{method:'POST',cookie,headers,body:input});
  const poll=(extra={},options={})=>app.call('/api/v1/drive-archive/sync/v2',{method:'POST',headers:{'X-Diary-Delivery':'1'},
    token,external:true,body:{reader:reader.token,action:'delivery-pull',...extra},...options});
  const week=()=>app.call('/api/v1/assistant/week?from='+date+'&to='+date,{cookie});
  assert.equal((await save()).status,503);
  assert.equal((await poll({reader:token})).status,403);
  assert.equal((await poll({},{token:reader.token})).status,403);
  assert.equal((await poll({},{external:false})).status,403);
  const first=await poll();
  assert.equal(first.status,200,first.text);
  assert.equal(first.data,null);
  assert.equal((await week()).data.delivery,true);
  assert.equal((await app.call(path,{method:'POST',body,headers:page})).status,401);
  assert.equal((await save(body,{})).status,403);
  assert.equal((await save({...body,text:'password=xyz1234567'})).status,400);
  assert.equal((await save()).status,202);
  assert.equal((await save({...body,text:'不同内容'})).status,409);
  assert.equal((await save({...body,save_id:randomUUID()})).status,202);
  const {data:job}=await poll();
  assert.ok(job.content.includes(body.text));
  assert.deepEqual((await poll()).data,job);
  const status=await week();
  assert.equal(status.data.days[0].receipts.length,1);
  assert.ok(!status.text.includes(body.text));
  const ack={action:'delivery-ack',id:job.id,date,file:'synthetic_doc123',sha256:job.sha256};
  assert.equal((await poll({...ack,sha256:'0'.repeat(64)})).status,409);
  assert.equal((await poll(ack)).data.status,'stored');
  assert.equal((await poll(ack)).data.status,'stored');
  assert.equal((await save()).data.status,'stored');
  assert.equal((await poll()).data,null);
  assert.equal((await week()).data.days[0].receipts[0].status,'stored');
  assert.equal((await save({...body,save_id:randomUUID(),text:'第二段'})).status,202);
  const second=(await poll()).data;
  assert.notEqual(second.id,job.id);
  assert.equal((await poll({action:'delivery-hold',date,id:second.id,sha256:second.sha256})).data.status,'held');
  assert.equal((await poll()).data,null);
  const release={action:'delivery-release-correction',date};
  assert.equal((await poll(release)).status,409); // only a held addition
  const {inventory,materialize}=await import('../scripts/drive-archive-files.mjs');
  const {createHash}=await import('node:crypto');
  const rows=['2023.04.01 原稿 8.md','2023.04.01 补记 ace.md'].map((Name,i)=>{
    const bytes=Buffer.from(i?'另存一篇':'保留原文');
    return {ID:i?'zzz':'aaa',Name,Path:Name,Size:bytes.length,bytes,Hashes:{md5:createHash('md5').update(bytes).digest('hex')}};
  });
  const items=await Promise.all(inventory('obsidian',rows).map(entry=>materialize(entry,null,f=>f.bytes)));
  assert.equal(items.length,2);
  const sync=await app.call('/api/v1/drive-archive/sync',{token,method:'POST',headers:{'X-Archive-Audio-Version':'2'},body:{items}});
  assert.equal(sync.status,200,sync.text);
  const original=(await week()).data.days[0];
  assert.equal(original.score,8);
  assert.equal(original.diaries[0].id,'aaa');
  const change={source_id:'aaa',date,title:'更正后',save_id:randomUUID(),expected_hash:original.diaries[0].expected_hash};
  assert.equal((await save(change)).status,202);
  const correction=(await poll()).data;
  assert.equal(correction.correction,true);
  assert.equal((await week()).data.days[0].day_title,'原稿');
  assert.equal((await poll(release)).status,409);
  const hold={action:'delivery-hold',date,id:correction.id,sha256:correction.sha256};
  assert.equal((await poll(hold)).data.status,'held');
  assert.equal((await save(change)).data.status,'held');
  assert.equal((await save({...change,save_id:randomUUID()})).data.status,'held');
  assert.equal((await poll({...release,reader:undefined})).status,403);
  assert.equal((await poll(release,{token:undefined})).status,403);
  assert.equal((await poll(release,{cookie})).status,403);
  assert.equal((await poll(release,{external:false})).status,403);
  assert.equal((await poll({...release,id:second.id})).status,403);
  assert.equal((await poll({...release,date:'2000-01-01'})).status,409);
  const heldKey='delivery-held:'+correction.id;
  const held=await app.db.prepare('SELECT response_json FROM matrix_idempotency WHERE key=?').bind(heldKey).first();
  const replace=value=>app.db.prepare('UPDATE matrix_idempotency SET response_json=? WHERE key=?').bind(value,heldKey).run();
  await replace(JSON.stringify({...change,title:'不同标题'}));
  assert.equal((await poll(release)).status,409);
  await replace(held.response_json);
  assert.equal((await poll()).data,null);
  const attempts=await Promise.all([poll(release),poll(release)]);
  assert.deepEqual(attempts.map(r=>r.data?.status).sort(),['already-pending','pending']);
  assert.equal((await save(change)).data.status,'pending');
  assert.deepEqual((await poll()).data,correction);
  assert.equal(await app.db.prepare('SELECT key FROM matrix_idempotency WHERE key=?').bind(heldKey).first(),null);
  const confirm={...ack,id:correction.id,sha256:correction.sha256,file:'synthetic_correction'};
  assert.equal((await poll(confirm)).data.status,'stored');
  assert.equal((await poll(confirm)).data.status,'stored');
  assert.equal((await poll(release)).status,409);
  assert.equal((await poll()).data,null);
  const detail=(await app.call('/api/v1/drive-archive/diaries/aaa',{cookie})).data;
  assert.equal(detail.title,change.title);
  assert.equal(detail.body,'保留原文');
  assert.equal((await save({...change,title:'旧版本',save_id:randomUUID()})).status,409);

  // 美服已领取任务，回执到达前原篇被改名。不能确认、出队或写入更正记录。
  const latest=(await week()).data.days[0].diaries.find(row=>row.id==='aaa');
  assert.equal((await save({...change,title:'过时更正',save_id:randomUUID(),expected_hash:latest.expected_hash})).status,202);
  const pending=(await poll()).data;
  assert.equal(pending.correction,true);
  await app.db.prepare("UPDATE matrix_drive_archive SET title='并发改名' WHERE id='aaa'").run();
  const before=await correctionSnapshot(app.db);
  const stale=await poll({...confirm,id:pending.id,sha256:pending.sha256,file:'synthetic_stale'});
  assert.deepEqual([stale.status,stale.json.error.code],[409,'DIARY_CHANGED']);
  assert.deepEqual(await correctionSnapshot(app.db),before);
  assert.deepEqual((await poll()).data,pending);
  assert.equal((await app.call('/api/v1/drive-archive/diaries/aaa',{cookie})).data.body,'保留原文');
  await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),reader.id).run();
  assert.equal((await poll()).status,403);
});

test('owner weekly summaries and recording dates preserve revisions and recording content',async t=>{
  const app=await setup(t),cookie=await app.signIn(),week='2024-12-30';
  const path='/api/v1/assistant/weekly',move='/api/v1/assistant/recording-date';
  const post=(url,body)=>app.call(url,{method:'POST',headers:page,cookie,body});
  const first={week,version:0,markdown:'## 跨年\n[绿:完成]'};
  for(const url of [path,path+'?week='+week,move]) {
    assert.equal((await app.call(url)).status,401);
    assert.equal((await app.call(url,{method:'POST',body:first,headers:page})).status,401);
  }
  assert.equal((await app.call(path,{method:'POST',cookie,body:first})).status,403);
  assert.equal((await post(path,{...first,week:'2025-01-01'})).status,400);
  assert.equal((await post(path,first)).data?.version,1);
  assert.equal((await post(path,first)).data.version,1);
  assert.equal((await post(path,{...first,markdown:'冲突'})).status,409);
  const second={...first,version:1,markdown:'新稿'};
  assert.equal((await post(path,second)).data.version,2);
  assert.deepEqual((await app.call(path+'?week='+week,{cookie})).data,{...second,version:2});
  await post(path,{...first,week:'2025-01-06'});
  assert.deepEqual((await app.call(path,{cookie})).data.items,[{week:'2025-01-06',version:1},{week,version:2}]);
  // 日记列表一次取齐：每周只给最新一版，范围外的不带，没登录、范围不对都不给。
  const span=(from,to)=>app.call(path+'?from='+from+'&to='+to,{cookie});
  assert.deepEqual((await span('2024-12-01','2025-01-31')).data.items,[{...first,week:'2025-01-06',version:1},{...second,version:2}]);
  assert.deepEqual((await span('2025-01-01','2025-01-06')).data.items.map(row=>row.week),['2025-01-06']);
  assert.deepEqual((await span('2025-01-07','2025-01-31')).data.items,[]);
  assert.equal((await app.call(path+'?from=2024-12-01&to=2025-01-31')).status,401);
  for(const query of ['from=2025-01-01','from=2025-02-01&to=2025-01-01','from=2024-01-01&to=2025-01-03','from=2025-01-01&to=2025-01-31&week='+week])
    assert.equal((await app.call(path+'?'+query,{cookie})).status,400,query);
  const id=randomUUID(),started=Date.parse('2025-01-02T00:12:00+08:00'),eve='2025-01-01';
  await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,started_at,business_day,day_basis,status,transcript,organized,drive_path,version)
    VALUES(?,?,'diary','app',?,'2025-01-02','recording','done','原文','{}','demo',1)`).bind(id,app.owner,started).run();
  const get=()=>app.db.prepare('SELECT started_at,transcript,organized,drive_path FROM matrix_recordings WHERE id=?').bind(id).first();
  const day=()=>app.db.prepare('SELECT business_day,day_basis,version FROM matrix_recordings WHERE id=?').bind(id).first();
  const before=await get();
  // 只能是开录那天或前一天；别的日期（更早、后一天、不存在的日子）一律不收，录音原样不动。
  for(const date of ['2025-02-30','2024-12-31',week,'2025-01-03'])assert.equal((await post(move,{id,version:1,date})).status,400,date);
  assert.deepEqual(await day(),{business_day:'2025-01-02',day_basis:'recording',version:1});
  assert.deepEqual((await post(move,{id,version:1,date:eve})).data,{id,date:eve,recorded:'2025-01-02',version:2});
  assert.deepEqual(await day(),{business_day:eve,day_basis:'manual',version:2});
  assert.equal((await post(move,{id,version:1,date:eve})).data.version,2);
  const {data:backup}=await exportBackup(app.db);
  assert.equal(backup.format,'haoduoyu-matrix-d1-v22');
  assert.equal(backup.tables.recordings.find(row=>row.id===id).business_day,eve);
  assert.deepEqual(backup.tables.audit.filter(row=>row.action==='diary.weekly'&&row.entity_id===week)
    .map(row=>JSON.parse(row.detail_json).markdown),[first.markdown,second.markdown]);
  assert.equal((await post(move,{id,version:1,date:'2025-01-02'})).status,409);
  assert.equal((await post(move,{id,version:2,date:'2025-01-02'})).data.version,3);
  assert.deepEqual(await day(),{business_day:'2025-01-02',day_basis:'recording',version:3});
  assert.deepEqual(await get(),before);
  // 恢复到空库后，周总结各版、改期记录和改后的日期都还在。
  const target=await fixture(t,{bootstrap:false}),kept="SELECT id,detail_json FROM matrix_audit WHERE action LIKE 'diary.%' ORDER BY id";
  await restoreIntoEmptyDatabase(target.db,await exportBackup(app.db),{allowEmptyRestore:true});
  const rows=(await app.db.prepare(kept).all()).results;
  assert.equal(rows.length,5);
  assert.deepEqual((await target.db.prepare(kept).all()).results,rows);
  assert.equal((await target.db.prepare('SELECT business_day FROM matrix_recordings WHERE id=?').bind(id).first()).business_day,'2025-01-02');
  // 同时并发写同一周：只留一版，另一份得到 409，不会互相盖掉。
  const race=await Promise.all(['甲','乙'].map(markdown=>post(path,{week:'2025-01-13',version:0,markdown})));
  assert.deepEqual(race.map(row=>row.status).sort(),[200,409]);
  // 助理的外部连接密钥不能写周总结，也不能改录音日期；只有登录后的网页可以。
  const issued=await app.key(['service:assistant:'+app.owner+':0:-'],'Muse 1');
  const outside=(url,method,body)=>app.call(url,{token:issued.token,external:true,method,body});
  assert.equal((await outside(path)).status,403);
  assert.equal((await outside(path,'POST',{...first,week:'2025-01-20'})).status,403);
  assert.equal((await outside(move,'POST',{id,version:3,date:eve})).status,403);
  assert.equal((await app.call(path+'?week=2025-01-20',{cookie})).data.version,0);
  assert.equal((await get()).started_at,started);
});

test('写手排行榜限登录查看，二哈可预检和补录，小小鱼不能跨账号读写榜单',async t=>{
  const app=await setup(t),path='/api/v1/review/writers';
  const erha=await app.key(['service:erha']),xiao=await app.key(['service:xiaoxiaoyu']);
  const record={account:'Z极客',pgc_id:'0098',writer:'Gemini网页版',kind:'仿写',delivered_at:'2026-12-20T12:00+08:00'};
  const post=(key,apply)=>app.call(path,{method:'POST',token:key.token,headers:page,body:{record,apply}});
  assert.equal((await app.call(path)).status,401);
  assert.equal((await app.call(path,{token:xiao.token})).status,403);
  assert.equal((await post(xiao,true)).status,403);
  assert.equal((await app.call(path,{token:erha.token})).status,403);
  const preview=await post(erha,false);
  assert.equal(preview.status,200,preview.text);
  assert.equal(preview.data.applied,false);
  assert.equal((await post(erha,true)).data.applied,true);
  const cookie=await app.signIn();
  const response=await app.call(path,{cookie});
  assert.equal(response.status,200,response.text);
  assert.equal(response.data.rows[0].writer,'Gemini网页版');
  for(const account of ['V字','Z极客']) {
    const scoped=path+'?account='+encodeURIComponent(account);
    assert.equal((await app.call(scoped)).status,401);
    for(const key of [xiao,erha])assert.equal((await app.call(scoped,{token:key.token})).status,403);
    const result=await app.call(scoped,{cookie});
    assert.equal(result.status,200,result.text);
    assert.deepEqual(result.data,{account,rows:response.data.rows.filter(row=>row.account===account)});
  }
});
