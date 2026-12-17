// 网站登录（Cloudflare 变量 LOGIN_REQUIRED=1 时生效）。
// 2026-12-17：网站原来谁打开都能看能改（公开模式），有人闯了进来。从此 /api/v1 下的东西都要先认人，网站只有一个主人。
// 做法：这里先认人——主人的登录 cookie、后台程序的专用钥匙、录音搬运和日记小标题的签名、归档同步密钥——认出来以后
// 照旧按原来的「工作台」规矩往下走，后面各个接口一行不用改。浏览器的 cookie 核对完就摘掉（后面当工作台请求，和以前一样），
// 只有老的管理员接口和自带 X-CSRF-Token 的请求（美服备份）留着 cookie。认不出来的一律 401 LOGIN_REQUIRED。
import {randomBytes} from 'node:crypto';
import {hashPassword,verifyPassword,validatePassword} from '../shared/auth.mjs';
import {fail,digest,csrfFor,now,bodyFor,requireOrigin,equalSecret,sessionCookie,throttleLogin,recordLoginFailure} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {internalRequests} from './lib/internal-requests.mjs';
import {loginFailureDelay,rejectLogin} from './lib/login-backoff.mjs';

export const loginRequired=env=>env?.LOGIN_REQUIRED==='1';
// 登录一次管一年，用着就往后顺延（每台设备一天最多改一次库）。
export const LOGIN_MS=365*86400000;
const RENEW_MS=86400000;
const USERNAME=/^[a-zA-Z0-9_.@-]{3,80}$/;
const DUMMY_HASH='scrypt$32768$8$1$00112233445566778899aabbccddeeff$'+'00'.repeat(64);
const reply=(data,status=200,headers={})=>Response.json({data},{status,headers});
const sessionToken=request=>/(?:^|;\s*)matrix_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('cookie')||'')?.[1]||null;
const configuredOwner=env=>[env.DAILY_NOTES_OWNER_ID,env.PUBLIC_BUSINESS_USER_ID].find(id=>typeof id==='string'&&/^[0-9a-f-]{36}$/i.test(id))||null;

// 老的管理员接口照旧认登录 cookie（美服备份、旧版管理员页面）。
const ADMIN_ROUTE=/^\/(?:backup|audit|api-keys(?:\/[^/]+)?|auth\/logout|auth\/password)$/;
// 自己带凭证、由接口自己核对的：初始化密钥、归档同步密钥、录音搬运签名、日记小标题签名。
function selfAuthenticated(route,request) {
  if(route==='/bootstrap'||route==='/drive-archive/sync'||route==='/drive-archive/sync/v2')return true;
  if(route==='/recording-sync'||route.startsWith('/recording-sync/'))return true;
  return route.startsWith('/diary-titles/')&&(request.headers.has('signature-input')||request.headers.has('signature'));
}
// 后台钥匙各自能开的接口。钥匙长这样：hdys_ 加 64 位十六进制（和老的 hdy_ 凭证分开，老凭证的流程一点不碰）；
// 是 matrix_api_keys 里的一行，permissions_json 为 ["service:<种类>"]，库里只存哈希。
const SERVICES={
  // 小小鱼、二哈写作：内容复盘、AI 日报、工作提醒。
  bots:(route,method)=>/^\/(?:review|ai-reports|work-reminders)(?:\/|$)/.test(route)||method==='GET'&&route==='/auth/me',
  // 美国服务器：每天备份，出问题时记一条待办。
  server:(route,method)=>method==='GET'&&(route==='/backup'||route==='/auth/me')||method==='POST'&&route==='/todos',
};
export const SERVICE_KINDS=Object.freeze(Object.keys(SERVICES));

function without(request,...names) {
  const headers=new Headers(request.headers);
  for(const name of names)headers.delete(name);
  return new Request(request,{headers});
}
async function firstRows(db,statements) {
  return (await db.batch(statements)).map(result=>result.results?.[0]??null);
}
async function touchKey(db,key) {
  if(key.last_used_at!==null&&Date.parse(key.last_used_at)>Date.now()-300000)return;
  await db.prepare('UPDATE matrix_api_keys SET last_used_at=? WHERE id=? AND revoked_at IS NULL').bind(now(),key.id).run();
}

const controlRead=db=>db.prepare('SELECT initialized,revision FROM matrix_control WHERE id=1');
const BEARER=/^Bearer (hdy_[a-f0-9]{64})$/,SERVICE_BEARER=/^Bearer (hdys_[a-f0-9]{64})$/;
function keyPermissions(key) {
  let permissions=[];
  try {permissions=JSON.parse(key.permissions_json);} catch {}
  return Array.isArray(permissions)?permissions:[];
}
const serviceKind=permissions=>permissions.find(value=>typeof value==='string'&&value.startsWith('service:'))?.slice(8);
async function lookupKey(db,token) {
  return firstRows(db,[db.prepare('SELECT id,permissions_json,last_used_at FROM matrix_api_keys WHERE token_hash=? AND revoked_at IS NULL')
    .bind(digest(token)),controlRead(db)]);
}
// 后台钥匙：只开自己那几个接口；核对完摘掉凭证，照旧按工作台处理。
async function asService(db,request,route,key,state,kind,workspace) {
  if(!Object.hasOwn(SERVICES,kind)||!SERVICES[kind](route,request.method))throw fail(403,'FORBIDDEN','这把钥匙不能用在这个接口');
  await touchKey(db,key);
  return {request:without(request,'authorization','cookie'),env:workspace,state,service:{id:key.id,kind}};
}
/** 登录总闸还没打开时，后台钥匙也先能用（照旧按公开工作台的规矩），上线前就能把各个后台程序换好、核对好。
 *  不是后台钥匙（老凭证、不认识的、撤销了的）一律返回 null，交给原来的流程，和以前一模一样。 */
export async function admitService(db,request,route,env) {
  const match=SERVICE_BEARER.exec(request.headers.get('authorization')||'');
  if(!match)return null;
  const [key,state]=await lookupKey(db,match[1]);
  const kind=key?serviceKind(keyPermissions(key)):undefined;
  if(kind===undefined)return null;
  return asService(db,request,route,key,state,kind,{...env,PUBLIC_BUSINESS_MODE:'1'});
}

/** 认人。认出来返回改好的请求和环境（照旧按工作台处理），认不出来抛 401。控制表那一行顺手一起读，省一次往返。 */
export async function admit(db,request,route,env,origin) {
  const workspace={...env,PUBLIC_BUSINESS_MODE:'1'};
  const pass=(next,extra={})=>({request:next,env:workspace,...extra});
  if(internalRequests.has(request)||selfAuthenticated(route,request))return pass(request);
  const method=request.method,authorization=request.headers.get('authorization');
  if(authorization!==null) {
    const sync=env.DRIVE_ARCHIVE_SYNC_TOKEN;
    // 东京每天放日记的工具读归档时带同步密钥（只读）。
    if(method==='GET'&&route.startsWith('/drive-archive/')&&typeof sync==='string'&&sync.length>=32&&equalSecret(authorization,'Bearer '+sync))
      return pass(without(request,'authorization','cookie'));
    const service=SERVICE_BEARER.exec(authorization),match=service||BEARER.exec(authorization);
    if(!match)throw fail(401,'UNAUTHORIZED','授权凭证无效');
    const [key,state]=await lookupKey(db,match[1]);
    const permissions=key?keyPermissions(key):[],kind=serviceKind(permissions);
    if(!key||Boolean(service)!==(kind!==undefined))throw fail(401,'UNAUTHORIZED','授权凭证无效或已撤销');
    if(service)return asService(db,request,route,key,state,kind,workspace);
    // 以前在设置页建的、按账号范围的 API 凭证，照旧由后面的接口自己核对；连接器的钥匙只能开 /mcp。
    if(permissions.includes('read')||permissions.includes('write'))return pass(request,{state});
    throw fail(403,'FORBIDDEN','此凭证没有所需的读写权限');
  }
  const token=sessionToken(request);
  if(token) {
    const hash=digest(token);
    const [session,state]=await firstRows(db,[db.prepare(
      'SELECT s.user_id,s.expires_at FROM matrix_sessions s JOIN matrix_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?')
      .bind(hash,now()),controlRead(db)]);
    const owner=configuredOwner(env);
    if(session&&(!owner||session.user_id===owner)) {
      const renew=Date.parse(session.expires_at)<Date.now()+LOGIN_MS-RENEW_MS;
      if(renew)await db.prepare('UPDATE matrix_sessions SET expires_at=? WHERE token_hash=? AND expires_at>?')
        .bind(new Date(Date.now()+LOGIN_MS).toISOString(),hash,now()).run();
      const keep=ADMIN_ROUTE.test(route)||request.headers.has('x-csrf-token');
      return pass(keep?request:without(request,'cookie'),{state,session:{hash,userId:session.user_id},
        ...(renew?{cookie:sessionCookie(token,origin,LOGIN_MS)}:{})});
    }
  }
  throw fail(401,'LOGIN_REQUIRED','请先登录');
}

// 同一个用户名连续输错：前 5 次不拦，之后每次要等 2、4、8……秒，最长 15 分钟；最后一次输错 1 小时后清零。
// 这一行的 window_start 存「到哪一刻清零」，所以别的登录限速顺手清旧行时不会提前把它删掉。
const NAME_WINDOW_MS=3600000;
const nameBucket=name=>'login-name:'+digest(name.toLowerCase());
async function nameWait(db,name) {
  const row=await db.prepare('SELECT attempts,window_start FROM matrix_login_attempts WHERE bucket=?').bind(nameBucket(name)).first();
  const time=Date.now();
  if(!row||!Number.isSafeInteger(row.window_start)||row.window_start<=time)return;
  const seconds=loginFailureDelay(row.attempts),wait=Math.ceil((row.window_start-NAME_WINDOW_MS+seconds*1000-time)/1000);
  if(seconds&&wait>0)rejectLogin(Math.min(900,wait));
}
async function nameFailure(db,name) {
  const time=Date.now();
  await db.prepare('INSERT INTO matrix_login_attempts(bucket,attempts,window_start) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET '+
    'attempts=CASE WHEN window_start<=? THEN 1 ELSE attempts+1 END,window_start=excluded.window_start')
    .bind(nameBucket(name),time+NAME_WINDOW_MS,time).run();
}
// 登录记录里留个大概：国家、网络、设备，方便以后看出陌生的登录。
function whereFrom(request) {
  const cf=request.cf||{};
  return {country:typeof cf.country==='string'?cf.country:null,
    network:typeof cf.asOrganization==='string'?cf.asOrganization.slice(0,80):null,
    device:(request.headers.get('user-agent')||'').slice(0,200)};
}
export async function ownerId(db,env) {
  const configured=configuredOwner(env);
  if(configured&&await db.prepare('SELECT id FROM matrix_users WHERE id=?').bind(configured).first())return configured;
  const rows=(await db.prepare('SELECT id FROM matrix_users LIMIT 2').all()).results;
  if(!configured&&rows.length===1)return rows[0].id;
  throw fail(503,'CONFIGURATION','还没确定网站主人是谁');
}

export async function signIn(db,request,env,origin) {
  requireOrigin(request,origin);
  const input=await bodyFor(request);
  const name=typeof input.username==='string'?input.username.trim():'';
  if(!name||name.length>80||typeof input.password!=='string'||!input.password||input.password.length>256)
    throw fail(401,'INVALID_CREDENTIALS','用户名或密码不对');
  await nameWait(db,name);
  const bucket=await throttleLogin(db,name,request,env);
  const user=await storeFor(db).get('SELECT * FROM users WHERE username=?',name);
  const valid=await verifyPassword(input.password,user?.password_hash||DUMMY_HASH);
  const owner=configuredOwner(env);
  if(!user||!valid||owner&&user.id!==owner) {
    await nameFailure(db,name);
    await recordLoginFailure(db,bucket);
    throw fail(401,'INVALID_CREDENTIALS','用户名或密码不对');
  }
  const token=randomBytes(32).toString('hex');
  return (await mutate(db,async store=>{
    const current=await store.get('SELECT password_hash FROM users WHERE id=?',user.id);
    if(current?.password_hash!==user.password_hash)throw fail(401,'INVALID_CREDENTIALS','用户名或密码不对');
    store.queue('UPDATE matrix_control SET auth_guard=CASE WHEN EXISTS(SELECT 1 FROM users WHERE id=? AND password_hash=?) THEN 1 ELSE 0 END WHERE id=1',
      user.id,user.password_hash);
    store.queue('DELETE FROM sessions WHERE expires_at<=?',now());
    store.queue('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',digest(token),user.id,new Date(Date.now()+LOGIN_MS).toISOString());
    store.queue('DELETE FROM login_attempts WHERE bucket IN (?,?)',bucket,nameBucket(name));
    store.audit('user:'+user.id,'auth.login',null,whereFrom(request));
    return {response:reply({username:user.username,csrfToken:csrfFor(token)},200,{'Set-Cookie':sessionCookie(token,origin,LOGIN_MS)})};
  })).response;
}

// 主人第一次设用户名和密码：东京生成一次性链接（库里只存哈希，几小时过期，用一次就作废），阿雅私下转给主人。
// 用这个链接设好以后，以前所有设备的登录一起作废。
export async function setUp(db,request,env,origin) {
  requireOrigin(request,origin);
  const input=await bodyFor(request);
  const token=typeof input.token==='string'?input.token:'';
  if(!/^[a-f0-9]{64}$/.test(token))throw fail(404,'SETUP_LINK_INVALID','设置链接无效或已经用过');
  const name=typeof input.username==='string'?input.username.trim():'';
  if(!USERNAME.test(name))throw fail(400,'INVALID_USERNAME','用户名用 3 到 80 个英文字母、数字或 . _ @ -');
  validatePassword(input.password);
  const row=await db.prepare('SELECT id,permissions_json FROM matrix_api_keys WHERE token_hash=? AND revoked_at IS NULL').bind(digest(token)).first();
  let marker=null;
  try {marker=JSON.parse(row?.permissions_json||'null');} catch {}
  if(!Array.isArray(marker)||marker[0]!=='owner-setup')throw fail(404,'SETUP_LINK_INVALID','设置链接无效或已经用过');
  if(!(Date.parse(marker[1])>Date.now()))throw fail(410,'SETUP_LINK_EXPIRED','设置链接已经过期');
  const owner=await ownerId(db,env),passwordHash=await hashPassword(input.password),session=randomBytes(32).toString('hex');
  return (await mutate(db,async store=>{
    if(!await store.get('SELECT id FROM api_keys WHERE id=? AND revoked_at IS NULL',row.id))throw fail(404,'SETUP_LINK_INVALID','设置链接无效或已经用过');
    if(await store.get('SELECT id FROM users WHERE username=? AND id<>?',name,owner))throw fail(409,'USERNAME_TAKEN','这个用户名不能用，换一个');
    store.queue('UPDATE api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL',now(),row.id);store.expectChange();
    store.queue('UPDATE users SET username=?,password_hash=? WHERE id=?',name,passwordHash,owner);store.expectChange();
    store.queue('DELETE FROM sessions WHERE user_id=?',owner);
    store.queue('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',digest(session),owner,new Date(Date.now()+LOGIN_MS).toISOString());
    store.queue("DELETE FROM login_attempts WHERE bucket LIKE 'login-name:%' OR bucket LIKE 'login-failure:%'");
    store.audit('user:'+owner,'auth.setup',null,whereFrom(request));
    return {response:reply({username:name},200,{'Set-Cookie':sessionCookie(session,origin,LOGIN_MS)})};
  })).response;
}

// 设置页「账号与登录」用的几个接口，只给登录着的浏览器用。
const ACCOUNT_ROUTES=new Set(['/auth/account','/auth/sign-out','/auth/sign-out-everywhere','/auth/change-password']);
const REVOKE=/^\/auth\/connectors\/([0-9a-f-]{36})\/revoke$/;
const CONNECTOR=`(permissions_json LIKE '["mcp"%' OR permissions_json LIKE '["service:%')`;
export const accountRoute=route=>ACCOUNT_ROUTES.has(route)||REVOKE.test(route);
export async function handleAccount(db,request,route,env,origin,admitted) {
  const session=admitted?.session;
  if(!session)throw fail(403,'FORBIDDEN','请在网站上登录后操作');
  const method=request.method,actor='user:'+session.userId;
  if(route==='/auth/account') {
    if(method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
    // 连接器调用时临时开的两分钟会话不算设备。
    const [user,devices,keys]=await db.batch([
      db.prepare('SELECT username FROM matrix_users WHERE id=?').bind(session.userId),
      db.prepare('SELECT count(*) AS n FROM matrix_sessions WHERE user_id=? AND expires_at>?').bind(session.userId,new Date(Date.now()+86400000).toISOString()),
      db.prepare(`SELECT id,name,permissions_json,created_at,last_used_at FROM matrix_api_keys WHERE revoked_at IS NULL AND ${CONNECTOR} ORDER BY created_at`),
    ]);
    return reply({username:user.results[0]?.username??'',devices:devices.results[0]?.n??0,
      connectors:keys.results.map(row=>({id:row.id,name:row.name,kind:row.permissions_json.startsWith('["mcp"')?'ai':'service',
        created_at:row.created_at,last_used_at:row.last_used_at}))});
  }
  if(method!=='POST')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  requireOrigin(request,origin);
  if(request.headers.get('x-public-business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
  const cleared={'Set-Cookie':sessionCookie('',origin)};
  if(route==='/auth/sign-out')return (await mutate(db,async store=>{
    store.queue('DELETE FROM sessions WHERE token_hash=?',session.hash);store.audit(actor,'auth.logout');
    return {response:reply({signed_out:true},200,cleared)};
  })).response;
  if(route==='/auth/sign-out-everywhere')return (await mutate(db,async store=>{
    store.queue('DELETE FROM sessions WHERE user_id=?',session.userId);store.audit(actor,'auth.logout_everywhere');
    return {response:reply({signed_out:true},200,cleared)};
  })).response;
  if(route==='/auth/change-password') {
    const input=await bodyFor(request);
    validatePassword(input.newPassword);
    const user=await db.prepare('SELECT username,password_hash FROM matrix_users WHERE id=?').bind(session.userId).first();
    if(!user)throw fail(401,'LOGIN_REQUIRED','请先登录');
    await nameWait(db,user.username);
    if(!await verifyPassword(input.currentPassword,user.password_hash)) {
      await nameFailure(db,user.username);
      throw fail(403,'INVALID_CREDENTIALS','当前密码不对');
    }
    const next=await hashPassword(input.newPassword);
    return (await mutate(db,async store=>{
      const current=await store.get('SELECT password_hash FROM users WHERE id=?',session.userId);
      if(current?.password_hash!==user.password_hash)throw fail(409,'CONFLICT','密码刚被改过，请重新登录');
      store.queue('UPDATE users SET password_hash=? WHERE id=? AND password_hash=?',next,session.userId,user.password_hash);store.expectChange();
      // 别的设备一起退出，这台留着。
      store.queue('DELETE FROM sessions WHERE user_id=? AND token_hash<>?',session.userId,session.hash);
      store.queue('DELETE FROM login_attempts WHERE bucket=?',nameBucket(user.username));
      store.audit(actor,'auth.password_changed');
      return {response:reply({changed:true})};
    })).response;
  }
  const id=REVOKE.exec(route)[1];
  return (await mutate(db,async store=>{
    if(!await store.get(`SELECT id FROM api_keys WHERE id=? AND revoked_at IS NULL AND ${CONNECTOR}`,id))
      throw fail(404,'NOT_FOUND','没有这个连接，或者已经撤销');
    store.queue('UPDATE api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL',now(),id);store.expectChange();
    store.audit(actor,'api_key.revoked',id);
    return {response:reply({revoked:true})};
  })).response;
}
