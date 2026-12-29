import {museGrant} from './muse.mjs';
import {authenticate,fail,requireOrigin} from './security.mjs';
import {registerPublicBusiness} from './business-access.mjs';
import {measure} from './read-meter.mjs';
import {storeFor} from './storage.mjs';
import {deletedAccountIds,publicAccountHistory} from './public-audit-scope.mjs';

const buckets=new Map();
const reads=new Set(['/auth/me','/ideas','/accounts','/account-profiles','/articles','/observations','/daily-metrics','/dashboard','/overview','/due-reviews',
  '/article-reconciliation','/todos','/todo-templates','/todo-preferences','/export','/note-suggest']);
export function publicBusinessRoute(route,method) {
  if(method==='GET') return reads.has(route)||/^\/articles\/[^/]+$/.test(route)||/^\/unscheduled-todos(?:\/[^/]+)?$/.test(route);
  if(method==='POST') return ['/accounts','/articles','/observations','/daily-metrics','/todos','/todo-templates','/todo-carry','/todo-parse','/note-suggest','/todo-command','/search'].includes(route)||
    /^\/todos\/[^/]+\/(restore|template)$/.test(route)||/^\/todo-templates\/[^/]+\/(archive|restore)$/.test(route)||route==='/unscheduled-todos'||/^\/unscheduled-todos\/[^/]+\/(restore|move|complete-today)$/.test(route);
  if(method==='PUT') return /^\/(accounts|articles)\/[^/]+$/.test(route);
  if(method==='PATCH') return route==='/articles'||route==='/todo-preferences'||/^\/todos\/[^/]+\/note$/.test(route)||/^\/unscheduled-todos\/[^/]+\/period$/.test(route)||/^\/(todos|todo-templates|unscheduled-todos)\/[^/]+$/.test(route);
  return method==='DELETE'&&/^\/(todos|todo-templates|unscheduled-todos|accounts|articles|observations|daily-metrics)\/[^/]+$/.test(route);
}

// Bounded, best-effort per-isolate protection before any D1 access. Cloudflare's
// Free hard limits remain authoritative; this is not a global distributed quota.
export const PUBLIC_DAILY_LIMIT=20000,PUBLIC_MINUTE_LIMIT=300,PUBLIC_MINUTE_WRITES=60;
export function limitPublicBusiness(key,write,time=Date.now()) {
  let bucket=buckets.get(key);
  const day=Math.floor(time/86400000),minute=Math.floor(time/60000);
  if(!bucket||bucket.day!==day) bucket={day,minute,dayCount:0,count:0,writes:0};
  if(bucket.minute!==minute) {bucket.minute=minute;bucket.count=0;bucket.writes=0;}
  // One page load with offline sync is a few dozen requests, so these only stop runaway loops, not normal use.
  if(bucket.dayCount>=PUBLIC_DAILY_LIMIT||bucket.count>=PUBLIC_MINUTE_LIMIT||write&&bucket.writes>=PUBLIC_MINUTE_WRITES)
    throw fail(429,'RATE_LIMITED','公开操作较多，请稍后重试');
  bucket.dayCount++;bucket.count++;if(write) bucket.writes++;
  buckets.delete(key);buckets.set(key,bucket);
  while(buckets.size>32) buckets.delete(buckets.keys().next().value);
}

async function boundedRequest(request) {
  const reader=request.body?.getReader();let length=0;const chunks=[];
  if(reader) try {
    for(;;) {
      const {done,value}=await reader.read();if(done) break;
      length+=value.byteLength;
      if(length>16384) {await reader.cancel();throw fail(413,'BODY_TOO_LARGE','公开写入内容超过 16KB');}
      chunks.push(value);
    }
  } finally {reader?.releaseLock();}
  return new Request(request,{body:Buffer.concat(chunks),duplex:'half'});
}

export async function publicBusinessAccess(db,request,route,env,origin,{desktopTodoText=false}={}) {
  // Desktop text writes apply an atomic workspace precondition in their handler.
  // The ordinary public routes keep their existing authorization.
  // 登录已核对过的主人（env 由 site-login 写入，不来自请求）在网页上改字走同一条，下面照旧核对归属、同源和请求头。
  const grant=museGrant(request);
  const guardedText=(desktopTodoText||grant||env.verifiedLoginUserId) && request.method==='PATCH' && /^\/todos\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/text$/.test(route);
  if(env.PUBLIC_BUSINESS_MODE!=='1'||!guardedText&&!publicBusinessRoute(route,request.method)) return null;
  // Preserve valid pre-existing identities and token scopes. Never silently
  // rebind another logged-in user's write to the anonymous workspace owner.
  const authorization=request.headers.get('authorization');
  if(authorization||/(?:^|;\s*)matrix_session=/.test(request.headers.get('cookie')||'')) {
    try {await authenticate(storeFor(db),request);return null;}
    catch(error) {
      if(error.status===403) return null;
      if(error.status!==401) throw error;
      if(authorization) return null;
      // An expired/malformed cookie grants no identity; a fresh public request
      // may continue, but still needs the explicit public-write header.
    }
  }
  const id=env.PUBLIC_BUSINESS_USER_ID;
  if(grant&&grant.userId!==id||env.verifiedLoginUserId&&env.verifiedLoginUserId!==id)
    throw fail(403,'FORBIDDEN','此登录身份无权查看该工作区');
  let scope;
  try {scope=JSON.parse(env.PUBLIC_BUSINESS_ACCOUNT_IDS);} catch {}
  if(typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id)||!Array.isArray(scope)||scope.length>50||
    scope.some(value=>typeof value!=='string'||!value||value.length>100)||new Set(scope).size!==scope.length)
    throw fail(503,'CONFIGURATION','公开业务的数据归属尚未确认');
  const write=request.method!=='GET';
  if(write&&!grant) {
    requireOrigin(request,origin);
    if(request.headers.get('X-Public-Business')!=='1') throw fail(403,'CSRF','公开写入需要同源业务请求');
  }
  // 搜索用 POST 只是为了不把字放进地址，它不写东西，不占保存的次数。
  limitPublicBusiness(origin+':'+id,write&&route!=='/search');
  if(write&&!grant) request=await boundedRequest(request);
  if(!await db.prepare('SELECT id FROM matrix_users WHERE id=?').bind(id).first())
    throw fail(503,'CONFIGURATION','公开业务的数据归属尚未确认');
  const actorName='public:'+id;
  // 本人登录的身份回显和只读待办接口仅按 user_id 读取，不授予文章账号范围。
  // 账号列表、跨模块请求、助理、匿名请求和所有写入仍须完整核对来源和删除记录。
  const ownerRead=!write&&!grant&&env.LOGIN_REQUIRED==='1'&&env.verifiedLoginUserId===id&&
    env.aiLoginSession?.userId===id&&['/auth/me','/todos','/todo-preferences','/todo-templates','/unscheduled-todos'].includes(route);
  if(ownerRead)scope=[];
  else {
    // New public-created accounts remain in this explicit public workspace. Existing
    // accounts are never added merely because they happen to be present in the DB.
    const history=await publicAccountHistory(async (sql,...values)=>measure(db,'accounts',await db.prepare(sql).bind(...values).all()).results,
      actorName,{cacheKey:db});
    const deleted=deletedAccountIds(history);
    scope=[...new Set([...scope,...history.filter(row=>row.action==='POST /accounts').map(row=>row.entity_id)])].filter(id=>!deleted.has(id));
    if(scope.length>50) throw fail(503,'CONFIGURATION','公开业务账号数量需要重新确认');
    if(scope.length) {
      const found=(await db.prepare('SELECT id FROM matrix_accounts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(scope)).all()).results;
      if(found.length!==scope.length) throw fail(503,'CONFIGURATION','公开业务账号范围尚未确认');
    }
  }
  const actor=Object.freeze({id,grant,actor:actorName,kind:'public',scope:Object.freeze(scope),permissions:Object.freeze(['read','write'])});
  registerPublicBusiness(request,actor);
  return {request,actor};
}

export function publicArticle(value) {
  const redact=event=>event?{actor:'public',label:'公开业务编辑',at:event.at}:null;
  return {...value,recorded_by:redact(value.recorded_by),last_modified_by:redact(value.last_modified_by)};
}

export function requirePublicAccount(actor,id) {
  if(id!==undefined) {
    if(!actor.scope.includes(id)) throw fail(404,'NOT_FOUND','账号不存在');
  } else if(actor.scope.length>=50) throw fail(409,'VALIDATION_ERROR','公开业务账号已达到上限');
}

export async function publicBusinessResult(operation) {
  try {return await operation;}
  catch(error) {
    if(error.status===403&&error.code==='FORBIDDEN') throw fail(404,'NOT_FOUND','记录不存在');
    throw error;
  }
}
