import {createCipheriv,createDecipheriv,randomBytes,randomUUID,createHash} from 'node:crypto';
import {fail,bodyFor} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {limitNoteWrites,noteEditor} from './public-note-access.mjs';

const recordId='ai-credential-list-v1';
const providers=['openai','gemini','compatible'];
export const providerNames={openai:'OpenAI',gemini:'Gemini',compatible:'OpenAI 兼容'};
const officialHosts='api.deepseek.com api.x.ai dashscope.aliyuncs.com openrouter.ai api.siliconflow.cn ark.cn-beijing.volces.com open.bigmodel.cn api.moonshot.cn api.groq.com api.together.xyz api.mistral.ai api.perplexity.ai api.openai.com';
function endpoint(value,env) {
  const hosts=new Set((officialHosts+' '+(env.OPENAI_COMPATIBLE_ALLOWED_HOSTS||'')).toLowerCase().split(/[\s,]+/).filter(Boolean));
  let url;try{url=new URL(value);}catch{}
  if(!url||url.protocol!=='https:'||url.username||url.password||url.port||url.search||url.hash||!hosts.has(url.hostname)||!/^\/[A-Za-z0-9/_-]*$/.test(url.pathname))
    throw fail(400,'INVALID_ENDPOINT','请使用官方 HTTPS 地址：'+[...hosts].join('、')+'。其他域名请在服务器 OPENAI_COMPATIBLE_ALLOWED_HOSTS 中添加。');
  return url.href.replace(/\/+$/,'');
}
function encryptionKey(env) {
  const secret=env.AI_KEYS_ENCRYPTION_SECRET;
  if(typeof secret!=='string'||secret.length<32)throw fail(503,'KEY_STORAGE_UNAVAILABLE','请先在服务器设置至少 32 字符的 AI_KEYS_ENCRYPTION_SECRET');
  return createHash('sha256').update(secret).digest();
}
function seal(list,env) {
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',encryptionKey(env),iv);
  const data=Buffer.concat([cipher.update(JSON.stringify(list),'utf8'),cipher.final()]);
  return JSON.stringify([iv,cipher.getAuthTag(),data].map(b=>b.toString('base64')));
}
async function read(store,env) {
  const row=await store.get('SELECT detail_json FROM audit WHERE id=?',recordId);
  if(!row)return [];
  const key=encryptionKey(env);
  try {
    const [iv,tag,data]=JSON.parse(row.detail_json).map(s=>Buffer.from(s,'base64'));
    const cipher=createDecipheriv('aes-256-gcm',key,iv);cipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([cipher.update(data),cipher.final()]).toString());
  }catch{throw fail(503,'KEY_STORAGE_UNAVAILABLE','钥匙列表无法解密，请检查服务器加密密钥');}
}
function defaultEntries(env) {
  return ['openai','gemini'].map(type=>({type,key:env[type==='openai'?'OPENAI_API_KEY':'GEMINI_API_KEY']?.trim()}))
    .filter(r=>r.key&&/^[\x21-\x7e]{20,512}$/.test(r.key)).map(r=>({...r,id:'env-'+createHash('sha256').update(r.key).digest('hex')}));
}
// 只返回实际启用的内置服务名，密钥、散列和地址均不进入响应。
const snapshot=(keys,env,troubles)=>({keys:keys.map(({id,type,note,key})=>({id,type,note,last4:key.slice(-4),...keyState(troubles.get(id))})),
  defaultProviders:keys.length?[]:defaultEntries(env).map(row=>row.type),serverDefaultOpenAi:Boolean(env.OPENAI_API_KEY?.trim())});
function parseKey(item,env) {
  const {type,note='',key}=item||{};
  if(!providers.includes(type)||typeof note!=='string'||note.length>80||typeof key!=='string'||!/^[\x21-\x7e]{12,512}$/.test(key)||note.includes(key))
    throw fail(400,'INVALID_KEY','请检查类型、备注和钥匙');
  const row={id:randomUUID(),type,note:note.trim(),key};
  if(type==='compatible'){
    row.baseUrl=endpoint(item.baseUrl,env);
    if(typeof item.model!=='string'||!/^[A-Za-z0-9][\w./:-]{0,127}$/.test(item.model)||item.model.includes(key)||row.baseUrl.includes(key))throw fail(400,'INVALID_MODEL','请检查模型名和地址');
    row.model=item.model;
  }
  return row;
}
export async function handleAiKeys(db,request,route,env,origin) {
  const write=request.method!=='GET';
  const actor=await noteEditor(storeFor(db),request,dailyNotesOwner(env),env,'ai-keys',origin,{write});
  if(!actor)throw fail(401,'UNAUTHORIZED','请先登录');
  let keys,test;
  if(!write&&route==='/ai-keys')keys=await read(storeFor(db),env);
  else if(request.method==='POST'&&route==='/ai-keys/test'){
    limitNoteWrites(dailyNotesOwner(env),'ai-keys-test');
    const input=await bodyFor(request);
    keys=await read(storeFor(db),env);
    const entry=typeof input.id==='string'?keys.find(k=>k.id===input.id):keys.length?null:defaultEntries(env).find(k=>k.type===input.type);
    if(!entry)throw fail(409,'KEY_CHANGED','钥匙列表已更新，请刷新');
    test=await testKey(db,env,entry);
  }
  else if(request.method==='POST'){
    const input=await bodyFor(request);
    keys=(await mutate(db,async store=>{
      const list=await read(store,env);
      if(route==='/ai-keys/import'){
        if(!Array.isArray(input.keys)||!input.keys.length||input.keys.length>100)throw fail(400,'INVALID_KEYS','每次可添加 1 到 100 把钥匙');
        for(const item of input.keys){
          const entry=parseKey(item,env);
          if(list.some(r=>r.type===entry.type&&r.key===entry.key&&r.baseUrl===entry.baseUrl))continue;
          const at=list.findIndex(r=>providers.indexOf(r.type)>providers.indexOf(entry.type));
          list.splice(at<0?list.length:at,0,entry);
        }
      }else{
        const i=list.findIndex(r=>r.id===input.id);
        if(i<0)throw fail(409,'KEY_CHANGED','钥匙列表已更新，请刷新');
        if(route==='/ai-keys/delete')list.splice(i,1);
        else if(route==='/ai-keys/replace')list[i]=parseKey({...list[i],key:input.key},env);
        else if(route==='/ai-keys/move'&&[-1,1].includes(input.direction)){
          const j=i+input.direction;if(list[j])[list[i],list[j]]=[list[j],list[i]];
        }else throw fail(404,'NOT_FOUND','接口不存在');
      }
      if(list.length>100||list.some(r=>list.some(k=>r.note.includes(k.key)||r.model?.includes(k.key))))throw fail(400,'INVALID_KEYS','请检查钥匙数量和备注');
      store.queue('INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at',recordId,'ai-settings','ai-keys.config',recordId,seal(list,env),new Date().toISOString());
      return {list,actor};
    })).list;
  }else throw fail(404,'NOT_FOUND','接口不存在');
  const troubles=keys.length?await keyTroubles(storeFor(db)):new Map();
  return Response.json({data:{...snapshot(keys,env,troubles),...(test?{test}:{})}},{headers:{'Cache-Control':'no-store'}});
}
export async function availableKeys(db,env,preferred='openai') {
  const list=await read(storeFor(db),env);
  if(list.length)return list;
  const entries=defaultEntries(env);
  if(preferred==='gemini')entries.reverse();
  return entries;
}

// 失败的钥匙先歇一会儿，下次直接用别的。额度用完、钥匙无效歇 30 分钟；限流、服务出错、没权限只歇一小会儿。
// 记录里存的是「往回拨过的开始时间」，满 30 分钟即到期：旧版本的记录和回退后的旧代码都照常认得。
const REST_MS=1800000,SHORT_REST_MS=90000,SHORT_REST_MAX_MS=600000;
// 没连上、超时：这么久以内才换下一把再试，免得让人等两轮。
const FAILOVER_MS=40000;
const TROUBLE='ai-cooldown:';
const restMs=({reason,cool})=>['quota','invalid'].includes(reason)?REST_MS:Math.min(Math.max(cool||SHORT_REST_MS,5000),SHORT_REST_MAX_MS);
/** 每把钥匙最近一次出的问题：{reason, until}。实时字幕单独记（realtime: 开头），不连累其他功能。 */
async function keyTroubles(store) {
  const rows=await store.all("SELECT id,detail_json,created_at FROM audit WHERE id>='ai-cooldown:' AND id<'ai-cooldown;'");
  return new Map(rows.map(row=>{
    let reason;try{reason=JSON.parse(row.detail_json).reason;}catch{}
    return [row.id.slice(TROUBLE.length),{reason,until:Date.parse(row.created_at)+REST_MS}];
  }));
}
// 设置里显示：还在歇着的说明原因；没通过验证的一直显示到它再次能用。
function keyState(trouble) {
  if(!trouble)return {};
  const left=trouble.until-Date.now();
  if(trouble.reason==='invalid')return {state:'invalid'};
  return left>0?{state:trouble.reason||'busy',retry_minutes:Math.ceil(left/60000)}:{};
}
async function rest(db,id,failure) {
  const at=new Date(Date.now()-REST_MS+restMs(failure)).toISOString();
  await db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id)
    DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at WHERE excluded.created_at>=matrix_audit.created_at`)
    .bind(TROUBLE+id,'ai-settings','ai-keys.cooldown',TROUBLE+id,JSON.stringify({reason:failure.reason}),at).run();
}
const recovered=(db,...ids)=>db.prepare('DELETE FROM matrix_audit WHERE id IN ('+ids.map(()=>'?').join(',')+')').bind(...ids.map(id=>TROUBLE+id)).run();
function retryAfterMs(response,details) {
  const header=response.headers?.get?.('retry-after'),seconds=Number(header);
  if(header&&Number.isFinite(seconds))return seconds*1000;
  if(header&&Number.isFinite(Date.parse(header)))return Date.parse(header)-Date.now();
  const delay=/"retryDelay":"(\d+(?:\.\d+)?)s"/.exec(details)?.[1];
  return delay?Number(delay)*1000:undefined;
}
/** 是不是钥匙或服务商那边的问题（换一把可能就好）：{reason:'quota'|'busy'|'invalid'|'denied', cool?}；请求本身有错返回 null。 */
export async function keyFailure(response) {
  const {status}=response;
  if(response.ok)return null;
  if(status>=500)return {reason:'busy',cool:retryAfterMs(response,'')};
  if(status===402)return {reason:'quota'};
  let data=await response.clone().json().catch(()=>null);
  if(Array.isArray(data))data=data[0];
  const error=data?.error,codes=[error?.code,error?.type,error?.status].join(' '),details=JSON.stringify(error?.details??'');
  const message=String(error?.message??data?.message??'').slice(0,2000);
  // 有的服务商用 429 或 403 表示余额不足；Gemini 的 RESOURCE_EXHAUSTED 多半是每分钟限流，说明了按天或预付用完才算额度。
  if(/credit_balance_exhausted|insufficient_quota|quota_exceeded|exceeded_current_quota|billing_hard_limit_reached|billing_not_active/i.test(codes)||
    /insufficient (?:account )?balance|balance is insufficient|余额不足|欠费|credits? (?:is|are) (?:depleted|exhausted)/i.test(message)||
    status!==429&&/resource_exhausted/i.test(codes)||status===429&&/PerDay/i.test(details))return {reason:'quota'};
  if(status===429)return {reason:'busy',cool:retryAfterMs(response,details)};
  // 只缺某一项权限的钥匙是认得的，别当成无效。
  const scoped=/missing_scope/i.test(codes)||/missing scopes/i.test(message);
  if(status===403||status===401&&scoped)return {reason:/API_KEY_INVALID/.test(details)?'invalid':'denied',scoped};
  if(status===401||/API_KEY_INVALID/.test(details)||/\binvalid_api_key\b/i.test(codes))return {reason:'invalid'};
  return null;
}
/** 没连上或超时：标记后 withKeys 可以换下一把再试一次。 */
export const unreachable=error=>Object.assign(error instanceof Object?error:new Error('连接中断'),{aiNext:true});
export const lostContact=message=>unreachable(Object.assign(new Error(message),{status:504,code:'REVIEW_AI_TIMEOUT'}));
export async function checkedFetch(fetcher,url,init) {
  let response;
  try{response=await fetcher(url,{...init,redirect:'manual'});}catch(error){throw unreachable(error);}
  const failure=await keyFailure(response);
  if(failure){
    await response.body?.cancel().catch(()=>{});
    throw Object.assign(new Error('服务额度不足或暂时不可用'),{aiRetry:true,httpStatus:response.status,...failure});
  }
  return response;
}
// 一把能用的都没有时，说清楚是哪种问题、大概多久后再试。
function noKeyLeft(failures,total,httpStatus) {
  const only=(...reasons)=>failures.every(item=>reasons.includes(item.reason));
  const types=[...new Set(failures.map(item=>providerNames[item.type]))].join('、');
  let message;
  if(failures.length<total)message='AI 服务暂时不可用，请再试一次';
  else if(only('invalid'))message=types+' 钥匙没通过验证，请在设置里换一把';
  else if(only('invalid','denied'))message=types+' 钥匙没有权限或没通过验证，请在设置里检查';
  else {
    const wait=Math.min(...failures.filter(item=>item.reason!=='invalid').map(item=>item.until))-Date.now();
    const why=only('quota','invalid')?'AI 钥匙额度不足':only('busy','denied','invalid')?'AI 服务暂时不可用':'AI 钥匙额度不足或服务暂时不可用';
    message=`${why}，约 ${Math.max(1,Math.ceil(wait/60000))} 分钟后再试，或在设置里换一把钥匙`;
  }
  return Object.assign(new Error(message),{status:503,code:'AI_KEYS_UNAVAILABLE',httpStatus:httpStatus??(failures.length&&only('invalid')?401:undefined)});
}
/** 按顺序用钥匙。prefer 把合适的排到前面；failover 为 false 时，没连上就不换下一把（同一件事只发一次）。 */
export async function withKeys(db,env,capability,call,preferred='openai',maxAttempts=2,{prefer,failover=true}={}) {
  let keys=(await availableKeys(db,env,preferred)).filter(k=>capability==='text'||(capability==='audio'?k.type!=='compatible':k.type==='openai'));
  if(!keys.length)throw fail(503,'SPEECH_NOT_CONFIGURED',capability==='audio'?'长录音转文字尚未开通，请在设置中添加 AI 钥匙':'请先在设置中添加支持此功能的 AI 钥匙');
  if(prefer)keys=[...keys.filter(prefer),...keys.filter(k=>!prefer(k))];
  const started=Date.now(),failures=new Map();
  // 一次查出全部记录，避免配置较多钥匙时挨个读库。
  const troubles=await keyTroubles(storeFor(db)),scope=capability==='realtime'?'realtime:':'';
  for(const k of keys)for(const id of new Set([k.id,scope+k.id])){
    const trouble=troubles.get(id);
    if(trouble?.until>started)failures.set(k.id,{...trouble,type:k.type});
  }
  let attempts=0,lost,httpStatus;
  for(const [index,k] of keys.entries()){
    if(failures.has(k.id))continue;
    if(k.type==='compatible')endpoint(k.baseUrl,env);
    try {
      const value=await call(k);
      if(['invalid','denied'].includes(troubles.get(scope+k.id)?.reason))await recovered(db,scope+k.id).catch(()=>{});
      if(index)env.onAiFallback?.(k.type);
      return index?{...value,notice:'已改用 '+providerNames[k.type]}:value;
    }catch(error){
      if(error.aiRetry){
        const failure={reason:error.reason||'busy',cool:error.cool};
        lost=null;httpStatus=error.httpStatus;
        failures.set(k.id,{reason:failure.reason,until:Date.now()+restMs(failure),type:k.type});
        await rest(db,scope+k.id,failure);
      }else if(error.aiNext&&failover&&Date.now()-started<FAILOVER_MS)lost=error;
      else throw error;
      if(++attempts>=maxAttempts)break;
    }
  }
  if(lost)throw lost;
  throw noKeyLeft([...failures.values()],keys.length,httpStatus);
}
const TEST_WORDS={ok:'正常',invalid:'钥匙无效',quota:'额度不足',denied:'钥匙没有权限',busy:'服务商正忙，稍后再测',timeout:'超时',
  unreachable:'地址不通',unknown:'地址能连上，但这家不支持单独检查钥匙'};
/** 只读一下模型列表（不生成内容、不花钱），看钥匙能不能用。结果里没有钥匙，也不带服务商的原话。 */
async function testKey(db,env,entry) {
  const fetcher=env.REVIEW_AI_FETCH||fetch;
  const get=(url,headers)=>fetcher(url,{method:'GET',headers,redirect:'manual',signal:AbortSignal.timeout(10000)});
  const auth={Authorization:'Bearer '+entry.key};
  const base=entry.type==='compatible'?endpoint(entry.baseUrl,env):'https://api.openai.com/v1';
  const router=entry.type==='compatible'&&new URL(base).hostname==='openrouter.ai';
  let state;
  try {
    const response=entry.type==='gemini'?await get('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',{'x-goog-api-key':entry.key})
      :await get(base+(router?'/key':'/models'),auth);
    const failure=await keyFailure(response);
    if(failure)state=failure.scoped?'ok':failure.reason;
    else if(!response.ok)state=entry.type==='compatible'&&response.status>=400?'unknown':'unreachable';
    // OpenRouter 的钥匙信息里直接有剩余额度。
    else if(router){const left=(await response.json().catch(()=>null))?.data?.limit_remaining;state=typeof left==='number'&&left<=0?'quota':'ok';}
    // 有的兼容服务不带钥匙也给看模型列表，那就说明不了钥匙好坏。
    else if(entry.type==='compatible'){const open=await get(base+'/models',{}).catch(()=>null);await open?.body?.cancel?.().catch(()=>{});state=open?.ok?'unknown':'ok';}
    else state='ok';
    if(!response.bodyUsed)await response.body?.cancel?.().catch(()=>{});
  }catch(error){state=error?.name==='TimeoutError'||error?.name==='AbortError'?'timeout':'unreachable';}
  if(['invalid','quota'].includes(state))await rest(db,entry.id,{reason:state});
  else if(state==='ok'){
    // 读模型列表看不出余额：刚因额度不足歇着的，如实说，并让它马上能再用（可能刚充过值）。
    const before=keyState((await keyTroubles(storeFor(db))).get(entry.id));
    await recovered(db,entry.id,'realtime:'+entry.id);
    if(before.state==='quota')return {id:entry.id.startsWith('env-')?null:entry.id,type:entry.type,state:'quota',message:'钥匙有效，但刚才额度不足；充值后可以再用'};
  }
  return {id:entry.id.startsWith('env-')?null:entry.id,type:entry.type,state,message:TEST_WORDS[state]};
}
