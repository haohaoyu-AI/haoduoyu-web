// 网站登录（Cloudflare 变量 LOGIN_REQUIRED=1 时生效）。
// 2026-12-17：网站原来谁打开都能看能改（公开模式），有人闯了进来。从此 /api/v1 下的东西都要先认人，网站只有一个主人。
// 做法：这里先认人——主人的登录 cookie、后台程序的专用钥匙、录音搬运和日记小标题的签名、归档同步接口自己的密钥——认出来以后
// 照旧按原来的「工作台」规矩往下走，后面各个接口一行不用改。浏览器的 cookie 核对完就摘掉（后面当工作台请求，和以前一样），
// 只有老的管理员接口和自带 X-CSRF-Token 的请求（美服备份）留着 cookie。认不出来的一律 401 LOGIN_REQUIRED。
import {AYAH_APPROVER,ayahDeviceRoute,handleAyahDevices} from './ayah-devices.mjs';
import {museRequest,museGrant,assistantInfo,driveBinding} from './muse.mjs';
import {randomBytes} from 'node:crypto';
import {hashPassword,verifyPassword,validatePassword} from '../shared/auth.mjs';
import {fail,digest,csrfFor,now,bodyFor,requireOrigin,sessionCookie,throttleLogin,recordLoginFailure} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {internalRequests} from './lib/internal-requests.mjs';
import {loginFailureDelay,rejectLogin} from './lib/login-backoff.mjs';

export const loginRequired=env=>env?.LOGIN_REQUIRED==='1';
// 登录一次管一年，用着就往后顺延（每台设备一天最多改一次库）。
export const LOGIN_MS=365*86400000;
const RENEW_MS=86400000;
const USERNAME=/^[a-zA-Z0-9_.@-]{3,80}$/;
function checkedUsername(value) {
  const name=typeof value==='string'?value.trim():'';
  if(!USERNAME.test(name))throw fail(400,'INVALID_USERNAME','用户名用 3 到 80 个英文字母、数字或 . _ @ -');
  return name;
}
const DUMMY_HASH='scrypt$32768$8$1$00112233445566778899aabbccddeeff$'+'00'.repeat(64);
const reply=(data,status=200,headers={})=>Response.json({data},{status,headers});
const sessionToken=request=>/(?:^|;\s*)matrix_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('cookie')||'')?.[1]||null;
const configuredOwner=env=>[env.DAILY_NOTES_OWNER_ID,env.PUBLIC_BUSINESS_USER_ID].find(id=>typeof id==='string'&&/^[0-9a-f-]{36}$/i.test(id))||null;

// 老的管理员接口照旧认登录 cookie（美服备份、旧版管理员页面）。
const ADMIN_ROUTE=/^\/(?:backup|audit|api-keys(?:\/[^/]+)?|auth\/logout|auth\/password)$/;
// 自己带凭证、由接口自己核对的：初始化密钥、归档同步密钥、录音搬运签名、日记小标题签名。
function selfAuthenticated(route,request) {
  if(route===AYAH_APPROVER)return true;   // 只认私钥签名，见 ayah-devices.mjs
  if(route==='/buddy/chat/desk')return true;   // 接单台来取话、写回信：只认它自己的私钥签名，见 fish-buddy-chat.mjs
  if(route==='/bootstrap'||route==='/drive-archive/sync'||route==='/drive-archive/sync/v2')return true;
  if(['/history-recordings/import/preview','/history-recordings/import/apply','/history-recordings/import/correct'].includes(route)&&
    request.method==='POST'&&!request.headers.has('cookie')&&!request.headers.has('origin')&&
    request.headers.get('x-history-import-version')==='1')return true;
  if(route==='/recording-sync'||route.startsWith('/recording-sync/'))return true;
  return route.startsWith('/diary-titles/')&&(request.headers.has('signature-input')||request.headers.has('signature'));
}
// 后台钥匙各自能开的接口：按每个调用方实际用到的方法和路径一条条列出来，没列的一律不开（新接口默认也不开）。
// 永久删除、改规则、管钥匙这些只给主人。钥匙长这样：hdys_ 加 64 位十六进制（和老的 hdy_ 凭证分开，老凭证的流程一点不碰）；
// 是 matrix_api_keys 里的一行，permissions_json 为 ["service:<种类>"]，库里只存哈希。
const UUID_PART='[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const userIdPattern=new RegExp('^'+UUID_PART+'$');
const one=(pattern,...methods)=>({pattern:new RegExp('^'+pattern.replaceAll(':id',UUID_PART)+'$'),methods});
const allowed=rules=>(route,method)=>method==='GET'&&route==='/auth/me'||rules.some(rule=>rule.methods.includes(method)&&rule.pattern.test(route));
// 两个机器人都要的 AI 日报：读列表（没有按编号读的接口，改之前要从列表拿 content_hash）、建自己那条、改自己那条；不删、不读修订记录。
const REPORTS=[one('/ai-reports','GET'),one('/ai-reports/:id','PUT','PATCH')];
const SERVICES={
  // 小小鱼（Grok）：内容复盘的 V字 数据（读、录对标样本、存草稿、录发布、认回、阅读快照、文章备注、套路标签、改文章、
  // 每周日的周报），AI 日报，「待拍板」里自己那个方框。
  xiaoxiaoyu:allowed([...REPORTS,
    one('/review(?:/(?!writers$).*)?','GET'),
    one('/review/benchmark-articles/:id','PUT','PATCH'),
    one('/review/reports/:id','PUT','PATCH'),
    one('/review/drafts','POST'),one('/review/publications','POST'),one('/review/publications/reconcile','POST'),
    one('/review/articles/:id','PATCH'),
    one('/review/snapshots:batch','PUT'),
    one('/review/notes/:id','PUT','PATCH'),
    one('/review/ai/tags','PUT'),
    one('/work-reminders','GET'),one('/work-reminders/:id','PUT')]),
  // 二哈写作（Claude）：写手交稿预检和补录、AI 日报，「AI 日报 → 周报」（读同一周那份、新建、改）。
  erha:allowed([...REPORTS,one('/review/writers','POST'),one('/review/reports','GET'),one('/review/reports/:id','GET','PUT','PATCH')]),
  // 美国服务器：每天备份，出问题时记一条待办；备份完报一条回执（只有成败、时间、大小、放哪、核验结果，见 data-center.mjs）。
  server:allowed([one('/backup','GET'),one('/todos','POST'),one('/data-center/receipts/backup','PUT')]),
  // 东京每天放日记的工具：放完核对一篇（只读这一篇，不碰同步数据和录音）。
  diary:allowed([one('/drive-archive/diaries/(?!catalog$|months$|texts$)[a-zA-Z0-9_-]+','GET')]),
  // 东京每天接录音的工具：接完核对一条（只读这一条的文字，和它自己的原声分块；不给目录、搜索、同步数据和站内录音）。
  recording:allowed([one('/drive-archive/recordings/(?!days$)[a-zA-Z0-9_-]+(?:/audio/:id)?','GET')]),
  // 东京每天接回新日记回听：只列待接的清单、接上一条。看不到备份、转写和别的录音。
  replay:(route,method)=>method==='GET'&&route==='/diary-replay'||method==='POST'&&route.startsWith('/diary-replay/')&&userIdPattern.test(route.slice('/diary-replay/'.length)),
  // 美国服务器上每天往 Drive 抄的两个任务（日记归档读当天碎碎念和评分；工作台镜像读碎碎念、AI 日报、备忘、待办、提醒）：只读。
  archive:allowed([one('/note-entries','GET'),one('/note-entries/month','GET'),one('/daily-scores','GET'),one('/ai-reports','GET'),
    one('/memos','GET'),one('/memos/notes/:id','GET'),one('/todos','GET'),one('/work-reminders','GET')]),
};
export const SERVICE_KINDS=Object.freeze(Object.keys(SERVICES));
// 以前在设置页建的老 API 凭证（hdy_，按运营账号给读或写）：只开原本就按账号范围核对的那几个文章、数据接口。
// 碎碎念、备忘录、提醒、日记、归档这些接口不核对账号范围，老凭证一律不开。读要有 read，写要有 write。
const LEGACY_READ=/^\/(?:accounts|account-profiles|article-reconciliation|articles(?:\/[^/]+)?|due-reviews|observations|daily-metrics|dashboard|overview)$/;
const LEGACY_WRITE=(route,method)=>method==='POST'&&/^\/(?:articles|observations|daily-metrics)$/.test(route)||
  method==='PUT'&&/^\/articles\/[^/]+$/.test(route)||method==='PATCH'&&route==='/articles';
function legacyAllowed(route,method,permissions) {
  if(method==='GET')return permissions.includes('read')&&LEGACY_READ.test(route);
  return permissions.includes('write')&&LEGACY_WRITE(route,method);
}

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
function serviceKind(permissions) {
  const scope=permissions.find(value=>typeof value==='string'&&value.startsWith('service:'));
  if(scope===undefined)return undefined;
  if(permissions.length!==1)throw fail(403,'FORBIDDEN','这把钥匙不能用在这个接口');
  return scope.slice(8);
}
async function lookupKey(db,token) {
  return firstRows(db,[db.prepare('SELECT id,name,permissions_json,last_used_at FROM matrix_api_keys WHERE token_hash=? AND revoked_at IS NULL')
    .bind(digest(token)),controlRead(db)]);
}
// 先核实原始建站记录唯一。即使关联的用户已不存在，这条记录也必须计入。
async function serviceOwner(db,env) {
  const {results}=await db.prepare(`SELECT u.id,a.actor
    FROM (SELECT entity_id,actor FROM matrix_audit WHERE action='auth.bootstrap' LIMIT 2) a
    LEFT JOIN matrix_users u ON u.id=a.entity_id`).all();
  return verifiedOwner(results,env);
}

// 日记每次读取都核实主人。0035 强制走部分索引，旧库只查 512 个 rowid。
// 两端越界探测和原始记录取样同一快照，不能把截断的结果当作唯一。
export async function diaryOwner(db,env) {
  const results=await diaryProof(db).catch(()=>null);
  if(!results?.length)throw fail(503,'DIARY_UNVERIFIED','暂时无法核实日记归属，待发内容保留在本机');
  return verifiedOwner(results,env);
}
async function diaryProof(db) {
  const index=await db.prepare(`SELECT 1 AS present FROM pragma_index_list('matrix_audit')
    WHERE name='matrix_audit_bootstrap' AND partial=1 AND EXISTS
    (SELECT 1 FROM pragma_index_info('matrix_audit_bootstrap') WHERE seqno=0 AND name='action')`).first();
  const source=index?'INDEXED BY matrix_audit_bootstrap WHERE':`NOT INDEXED
    WHERE rowid BETWEEN 1 AND 512
    AND NOT EXISTS (SELECT 1 FROM matrix_audit WHERE rowid<1)
    AND NOT EXISTS (SELECT 1 FROM matrix_audit WHERE rowid>512) AND`;
  const {results}=await db.prepare(`SELECT u.id,a.actor
    FROM (SELECT entity_id,actor FROM matrix_audit ${source} action='auth.bootstrap' LIMIT 2) a
    LEFT JOIN matrix_users u ON u.id=a.entity_id`).all();
  return results;
}
function verifiedOwner(results,env) {
  const id=results[0]?.id;
  if(results.length!==1||!userIdPattern.test(id)||results[0].actor!=='user:'+id)
    throw fail(503,'CONFIGURATION','无法核实后台服务的主人');
  if([env.DAILY_NOTES_OWNER_ID,env.PUBLIC_BUSINESS_USER_ID,env.MEMOS_OWNER_ID].some(value=>value!==id))
    throw fail(403,'FORBIDDEN','后台服务的数据归属未确认');
  return id;
}

// 后台钥匙：只开自己那几个接口；核对完摘掉凭证，照旧按工作台处理。
async function asService(db,request,route,key,state,kind,workspace) {
  if(kind.startsWith('assistant:')) {
    const info=assistantInfo(kind);
    if(!info||info.expires&&Date.now()>=info.expires)throw fail(401,'UNAUTHORIZED','助理授权已失效');
    const userId=await diaryOwner(db,workspace);
    if(info.userId!==userId||state?.initialized!==1)throw fail(403,'FORBIDDEN','助理授权归属不符');
    const clean=museRequest(request,route,workspace,key,info);
    await touchKey(db,key);
    return {request:clean,env:workspace,state,service:{id:key.id,kind:'assistant',userId}};
  }
  if(!Object.hasOwn(SERVICES,kind)||!SERVICES[kind](route,request.method))
    throw fail(403,'FORBIDDEN','这把钥匙不能用在这个接口');
  const userId=await (['diary','recording','replay'].includes(kind)?diaryOwner:serviceOwner)(db,workspace);
  await touchKey(db,key);
  const service={id:key.id,kind,userId};
  if(kind==='replay'){
    if(request.headers.has('cookie')||request.headers.has('origin')||!loginRequired(workspace))throw fail(403,'FORBIDDEN','仅限独立后台服务');
    service.actor={kind:'key',id:key.id,tokenHash:digest(request.headers.get('authorization').slice(7)),
      scopeJson:'[]',permissionsJson:key.permissions_json};
  }
  return {request:without(request,'authorization','cookie'),env:workspace,state,service};
}
/** 登录总闸还没打开时，后台钥匙也先能用（照旧按公开工作台的规矩），上线前就能把各个后台程序换好、核对好。
 *  带后台钥匙前缀的请求不能在认证失败后退回公开读取。其他凭证仍走原流程。 */
export async function admitService(db,request,route,env) {
  const authorization=request.headers.get('authorization')||'';
  if(!authorization.startsWith('Bearer hdys_'))return null;
  const match=SERVICE_BEARER.exec(authorization);
  if(!match)throw fail(401,'UNAUTHORIZED','授权凭证无效');
  const [key,state]=await lookupKey(db,match[1]);
  const kind=key?serviceKind(keyPermissions(key)):undefined;
  if(kind===undefined)throw fail(401,'UNAUTHORIZED','授权凭证无效或已撤销');
  return asService(db,request,route,key,state,kind,{...env,PUBLIC_BUSINESS_MODE:'1'});
}

/** 认人。认出来返回改好的请求和环境（照旧按工作台处理），认不出来抛 401。控制表那一行顺手一起读，省一次往返。 */
export async function admit(db,request,route,env,origin) {
  const workspace={...env,PUBLIC_BUSINESS_MODE:'1'};
  const pass=(next,extra={})=>({request:next,env:workspace,...extra});
  // 连接器带「生活助理」范围的调用（mcp.mjs 核过钥匙、范围和主人后在进程里登记，见 muse.mjs 的 lifeRequest）：按助理钥匙对待。
  const life=museGrant(request);
  if(life?.mcp)return pass(request,{service:{id:life.id,kind:'assistant',userId:life.userId}});
  if(internalRequests.has(request)||selfAuthenticated(route,request))return pass(request);
  const method=request.method,authorization=request.headers.get('authorization');
  if(authorization!==null) {
    const service=SERVICE_BEARER.exec(authorization),match=service||BEARER.exec(authorization);
    if(!match)throw fail(401,'UNAUTHORIZED','授权凭证无效');
    const [key,state]=await lookupKey(db,match[1]);
    const permissions=key?keyPermissions(key):[],kind=serviceKind(permissions);
    if(!key||Boolean(service)!==(kind!==undefined))throw fail(401,'UNAUTHORIZED','授权凭证无效或已撤销');
    if(service)return asService(db,request,route,key,state,kind,workspace);
    // 以前在设置页建的、按账号范围的 API 凭证：只开那几个文章、数据接口，后面的接口照旧按账号范围核对；连接器的钥匙只能开 /mcp。
    if(legacyAllowed(route,method,permissions))return pass(request,{state});
    throw fail(403,'FORBIDDEN','此凭证不能用在这个接口');
  }
  const token=sessionToken(request);
  if(token) {
    const hash=digest(token);
    const [session,state]=await firstRows(db,[db.prepare(
      'SELECT s.user_id,s.expires_at FROM matrix_sessions s JOIN matrix_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?')
      .bind(hash,now()),controlRead(db)]);
    // 没配主人且有多个用户时不能放行任意登录。摘掉 cookie 前也要核对备忘录的独立归属。
    if(session&&session.user_id===(configuredOwner(env)||await ownerId(db,env))) {
      if(/^\/memos(?:\/|$)/.test(route)&&env.MEMOS_OWNER_ID?.toLowerCase()!==session.user_id)
        throw fail(403,'FORBIDDEN','此登录身份无权查看');
      const renew=Date.parse(session.expires_at)<Date.now()+LOGIN_MS-RENEW_MS;
      if(renew)await db.prepare('UPDATE matrix_sessions SET expires_at=? WHERE token_hash=? AND expires_at>?')
        .bind(new Date(Date.now()+LOGIN_MS).toISOString(),hash,now()).run();
      const keep=ADMIN_ROUTE.test(route)||request.headers.has('x-csrf-token');
      // 仅在本次请求传递已核实的身份。摘掉 cookie 后，快照和业务读取仍须核对各自的数据归属。
      workspace.verifiedLoginUserId=session.user_id;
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
  if(!user||!valid||user.id!==(configuredOwner(env)||await ownerId(db,env))) {
    await nameFailure(db,name);
    await recordLoginFailure(db,bucket);
    throw fail(401,'INVALID_CREDENTIALS','用户名或密码不对');
  }
  const token=randomBytes(32).toString('hex');
  return (await mutate(db,async store=>{
    // 核对密码时另一台设备可能刚改了名，旧用户名不能再签出新登录。
    const current=await store.get('SELECT password_hash FROM users WHERE id=? AND username=?',user.id,name);
    if(current?.password_hash!==user.password_hash)throw fail(401,'INVALID_CREDENTIALS','用户名或密码不对');
    store.queue('UPDATE matrix_control SET auth_guard=CASE WHEN EXISTS(SELECT 1 FROM users WHERE id=? AND username=? AND password_hash=?) THEN 1 ELSE 0 END WHERE id=1',
      user.id,name,user.password_hash);
    store.queue('DELETE FROM sessions WHERE expires_at<=?',now());
    store.queue('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',digest(token),user.id,new Date(Date.now()+LOGIN_MS).toISOString());
    store.queue('DELETE FROM login_attempts WHERE bucket IN (?,?)',bucket,nameBucket(name));
    store.audit('user:'+user.id,'auth.login',null,whereFrom(request));
    return {response:reply({username:user.username,csrfToken:csrfFor(token)},200,{'Set-Cookie':sessionCookie(token,origin,LOGIN_MS)})};
  })).response;
}

// 改用户名和两套改密码共用：同一个用户名一起计输错次数、一起等。
export async function checkCurrentPassword(db,userId,password,message='当前密码不对') {
  const user=await db.prepare('SELECT username,password_hash FROM matrix_users WHERE id=?').bind(userId).first();
  if(!user)throw fail(401,'LOGIN_REQUIRED','请先登录');
  await nameWait(db,user.username);
  if(!await verifyPassword(typeof password==='string'?password:'',user.password_hash)) {
    await nameFailure(db,user.username);
    throw fail(403,'INVALID_CREDENTIALS',message);
  }
  return {...user,bucket:nameBucket(user.username)};
}

// 设置链接（东京用 .github/workflows/site-login-keys.yml 生成，库里只存哈希，几小时过期，用一次就作废），阿雅私下转给主人。
// 两种：first 是第一次打开登录用的——生成时已经冻结了旧密码、删光旧登录和没兑换的授权码、只留主人核准的连接；
// reset 是以后忘了密码用的，不冻结，用的时候才换掉。两种用完都一样：以前所有设备的登录作废，没兑换的授权码作废，登录限速清零。
const PENDING_CODES=`permissions_json LIKE '["mcp-pending"%'`;
export async function setUp(db,request,env,origin) {
  requireOrigin(request,origin);
  const input=await bodyFor(request);
  const token=typeof input.token==='string'?input.token:'';
  if(!/^[a-f0-9]{64}$/.test(token))throw fail(404,'SETUP_LINK_INVALID','设置链接无效或已经用过');
  const name=checkedUsername(input.username);
  validatePassword(input.password);
  const row=await db.prepare('SELECT id,permissions_json FROM matrix_api_keys WHERE token_hash=? AND revoked_at IS NULL').bind(digest(token)).first();
  let marker=null;
  try {marker=JSON.parse(row?.permissions_json||'null');} catch {}
  if(!Array.isArray(marker)||marker[0]!=='owner-setup')throw fail(404,'SETUP_LINK_INVALID','设置链接无效或已经用过');
  if(!(Date.parse(marker[1])>Date.now()))throw fail(410,'SETUP_LINK_EXPIRED','设置链接已经过期');
  const kind=marker[2]==='first'?'first':'reset';
  const owner=await ownerId(db,env),passwordHash=await hashPassword(input.password),session=randomBytes(32).toString('hex');
  return (await mutate(db,async store=>{
    if(!await store.get('SELECT id FROM api_keys WHERE id=? AND revoked_at IS NULL',row.id))throw fail(404,'SETUP_LINK_INVALID','设置链接无效或已经用过');
    if(await store.get('SELECT id FROM users WHERE username=? AND id<>?',name,owner))throw fail(409,'USERNAME_TAKEN','这个用户名不能用，换一个');
    store.queue('UPDATE api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL',now(),row.id);store.expectChange();
    store.queue('UPDATE users SET username=?,password_hash=? WHERE id=?',name,passwordHash,owner);store.expectChange();
    store.queue('DELETE FROM sessions WHERE user_id=?',owner);
    store.queue('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',digest(session),owner,new Date(Date.now()+LOGIN_MS).toISOString());
    store.queue(`DELETE FROM api_keys WHERE ${PENDING_CODES}`);
    // 所有登录限速都清零（包括大家共用的那一份），设好就能马上登录。
    store.queue('DELETE FROM login_attempts');
    store.audit('user:'+owner,'auth.setup',null,{...whereFrom(request),kind});
    return {response:reply({username:name},200,{'Set-Cookie':sessionCookie(session,origin,LOGIN_MS)})};
  })).response;
}

// 设置页「账号与登录」用的几个接口，只给登录着的浏览器用。
const ACCOUNT_ROUTES=new Set(['/auth/account','/auth/assistants','/auth/sign-out','/auth/sign-out-everywhere','/auth/change-password','/auth/change-username']);
const REVOKE=/^\/auth\/connectors\/([0-9a-f-]{36})\/revoke$/;
// 能读写网站的：AI 连接（MCP）、后台程序钥匙、以前在设置页建的老 API 凭证。
const CONNECTOR=`(permissions_json LIKE '["mcp"%' OR permissions_json LIKE '["service:%' OR permissions_json LIKE '["read"%' OR permissions_json LIKE '["write"%')`;
const connectorKind=permissions=>permissions.startsWith('["service:assistant:')?'assistant':permissions.startsWith('["mcp"')?'ai':permissions.startsWith('["service:')?'service':'key';
export const accountRoute=route=>ACCOUNT_ROUTES.has(route)||REVOKE.test(route)||ayahDeviceRoute(route);
export async function handleAccount(db,request,route,env,origin,admitted) {
  const session=admitted?.session;
  if(!session)throw fail(403,'FORBIDDEN','请在网站上登录后操作');
  if(ayahDeviceRoute(route))return handleAyahDevices(db,request,route,origin,session,env);
  const method=request.method,actor='user:'+session.userId;
  if(route==='/auth/account') {
    if(method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
    // 连接器调用时临时开的两分钟会话不算设备。
    const binding=driveBinding(env,session.userId);
    const [user,devices,keys]=await db.batch([
      db.prepare('SELECT username FROM matrix_users WHERE id=?').bind(session.userId),
      db.prepare('SELECT count(*) AS n FROM matrix_sessions WHERE user_id=? AND expires_at>?').bind(session.userId,new Date(Date.now()+86400000).toISOString()),
      db.prepare(`SELECT id,name,permissions_json,created_at,last_used_at FROM matrix_api_keys WHERE revoked_at IS NULL AND ${CONNECTOR} ORDER BY created_at`),
    ]);
    const active=keys.results.filter(row=>{
      const info=assistantInfo(keyPermissions(row)[0]?.slice?.(8));
      return info?.userId===session.userId&&(!info.expires||info.expires>Date.now());
    });
    const writes=active.length?(await db.prepare(`SELECT entity_id,created_at,detail_json FROM matrix_audit
      WHERE rowid IN (SELECT (SELECT rowid FROM matrix_audit INDEXED BY matrix_audit_entity_time
        WHERE entity_id=ids.value AND action='assistant.write' ORDER BY created_at DESC,rowid DESC LIMIT 1)
        FROM json_each(?) ids)`).bind(JSON.stringify(active.map(row=>row.id))).all()).results:[];
    return reply({driveReady:binding!=='-',username:user.results[0]?.username??'',devices:devices.results[0]?.n??0,
      connectors:keys.results.map(row=>{
        const info=assistantInfo(keyPermissions(row)[0]?.slice?.(8)),last=writes.find(entry=>entry.entity_id===row.id);
        return {id:row.id,name:row.name,kind:connectorKind(row.permissions_json),
          created_at:row.created_at,last_used_at:row.last_used_at,
          ...(info?{expires_at:info.expires?new Date(info.expires).toISOString():null,expired:!!info.expires&&info.expires<=Date.now(),
            drive:binding!=='-'&&binding===info.binding,last_write:last?{at:last.created_at,...JSON.parse(last.detail_json)}:null}:{})};
      })});
  }
  // 网站 211：签外部助理钥匙的接口随网页入口一起拿掉了，只留一句明白话（还开着旧页面的浏览器会看到）。
  // 已签的钥匙照旧在 asService 里核对、在「已连接」里撤销。
  if(route==='/auth/assistants')throw fail(410,'FEATURE_RETIRED','外部助理钥匙不再新签了，请在助理里添加 MCP 连接器');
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
  if(route==='/auth/change-username') {
    const body=await bodyFor(request),name=checkedUsername(body.newUsername);
    const user=await checkCurrentPassword(db,session.userId,body.currentPassword);
    return (await mutate(db,async store=>{
      const current=await store.get('SELECT username,password_hash FROM users WHERE id=?',session.userId);
      if(!current||current.username!==body.currentUsername||current.username!==user.username||current.password_hash!==user.password_hash)
        throw fail(409,'CONFLICT','用户名或密码刚被改过，请刷新后再试');
      if(name===current.username)throw fail(400,'USERNAME_UNCHANGED','新用户名和现在一样');
      if(await store.get('SELECT id FROM users WHERE username=?',name))throw fail(409,'USERNAME_TAKEN','这个用户名不能用，换一个');
      // 只改登录名。设备、草稿、录音和后台连接继续认原来的用户编号。
      store.queue('UPDATE users SET username=? WHERE id=? AND username=? AND password_hash=?',name,session.userId,user.username,user.password_hash);
      store.expectChange();
      store.queue('DELETE FROM login_attempts WHERE bucket=?',user.bucket);
      store.audit(actor,'auth.username_changed');
      return {actor:{kind:'session',id:session.userId,tokenHash:session.hash},response:reply({username:name})};
    })).response;
  }
  if(route==='/auth/change-password') {
    const body=await bodyFor(request);
    validatePassword(body.newPassword);
    const user=await checkCurrentPassword(db,session.userId,body.currentPassword);
    const next=await hashPassword(body.newPassword);
    return (await mutate(db,async store=>{
      const current=await store.get('SELECT password_hash FROM users WHERE id=?',session.userId);
      if(current?.password_hash!==user.password_hash)throw fail(409,'CONFLICT','密码刚被改过，请重新登录');
      store.queue('UPDATE users SET password_hash=? WHERE id=? AND password_hash=?',next,session.userId,user.password_hash);store.expectChange();
      // 别的设备一起退出，这台留着。
      store.queue('DELETE FROM sessions WHERE user_id=? AND token_hash<>?',session.userId,session.hash);
      store.queue('DELETE FROM login_attempts WHERE bucket=?',user.bucket);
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
