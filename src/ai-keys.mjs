import {createCipheriv,createDecipheriv,randomBytes,randomUUID,createHash} from 'node:crypto';
import {fail,bodyFor} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {limitNoteWrites,noteEditor} from './public-note-access.mjs';
import {PROVIDER_NAMES,canServe,readProviderSettings} from './ai-provider-settings.mjs';
import {accountOf,cappedAccounts,recordUsage} from './ai-usage.mjs';
import {REASON_WORDS,closeNotices,noteSwitch,switchText} from './ai-notices.mjs';
import {claudeHeaders,claudeModelsUrl} from './claude-ai.mjs';

const recordId='ai-credential-list-v1';
// Claude 的钥匙另存一行：旧代码把原来那行里的每把钥匙都当成 OpenAI 的写法来用，退回旧版时不能把 Claude 的钥匙发给别家。
const claudeRecordId='ai-credential-claude-v1';
const providers=['openai','gemini','compatible'];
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
async function read(store,env,record=recordId) {
  const row=await store.get('SELECT detail_json FROM audit WHERE id=?',record);
  return decodeKeys(row,env);
}
function decodeKeys(row,env) {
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
// 首家等待期间可能删除或替换备用钥匙。与登录和设置取同一份数据库快照，再按当前列表判断内置钥匙是否启用。
export async function checkSendingKey(db,env,entry,guard) {
  const claude=entry.type==='claude';
  const row=await storeFor(db).get(`SELECT (SELECT detail_json FROM audit WHERE id=?) AS detail_json
    WHERE ${guard.where}`,claude?claudeRecordId:recordId,...guard.args);
  if(!row)guard.changed();
  const list=decodeKeys(row.detail_json===null?null:row,env);
  const active=claude||list.length?list:defaultEntries(env);
  if(!active.some(k=>k.id===entry.id&&k.type===entry.type&&k.key===entry.key&&k.baseUrl===entry.baseUrl))guard.changed();
}
// 只返回实际启用的内置服务名，密钥、散列和地址均不进入响应。
const snapshot=(keys,env,troubles)=>({keys:keys.map(({id,type,note,key})=>({id,type,note,last4:key.slice(-4),...keyState(troubles.get(id))})),
  defaultProviders:keys.length?[]:defaultEntries(env).map(row=>row.type),serverDefaultOpenAi:Boolean(env.OPENAI_API_KEY?.trim())});
// 开头就看得出是哪家的钥匙。Claude 的钥匙绝不能存进原来那份列表：存进去就会发给别家。
const KEY_MARKS=[[/^sk-ant-/,'claude'],[/^AIza/,'gemini'],[/^sk-(?:proj|svcacct)-/,'openai']];
const keyOwner=key=>KEY_MARKS.find(([mark])=>mark.test(key))?.[1];
function refuseMisfiled(key,type) {
  const owner=keyOwner(key);
  if(owner&&owner!==type)throw fail(400,'INVALID_KEY',`这把是 ${PROVIDER_NAMES[owner]} 的钥匙，请加到 ${PROVIDER_NAMES[owner]} 那一栏`);
}
function parseKey(item,env,types=providers) {
  const {type,note='',key}=item||{};
  if(!types.includes(type)||typeof note!=='string'||note.length>80||typeof key!=='string'||!/^[\x21-\x7e]{12,512}$/.test(key)||note.includes(key))
    throw fail(400,'INVALID_KEY','请检查类型、备注和钥匙');
  const row={id:randomUUID(),type,note:note.trim(),key};
  if(type==='compatible'){
    row.baseUrl=endpoint(item.baseUrl,env);
    if(typeof item.model!=='string'||!/^[A-Za-z0-9][\w./:-]{0,127}$/.test(item.model)||item.model.includes(key)||row.baseUrl.includes(key))throw fail(400,'INVALID_MODEL','请检查模型名和地址');
    row.model=item.model;
  }
  const home=type==='compatible'&&new URL(row.baseUrl).hostname==='api.anthropic.com';
  if(type==='claude'||keyOwner(key)==='claude'&&!home)refuseMisfiled(key,type);
  return row;
}
function insertKey(list,entry) {
  if(list.some(r=>r.type===entry.type&&r.key===entry.key&&r.baseUrl===entry.baseUrl))return false;
  const at=list.findIndex(r=>providers.indexOf(r.type)>providers.indexOf(entry.type));
  list.splice(at<0?list.length:at,0,entry);
  return true;
}
function changeKey(list,action,input,env,types=providers) {
  const i=list.findIndex(r=>r.id===input.id);
  if(i<0)throw fail(409,'KEY_CHANGED','钥匙列表已更新，请刷新');
  if(action==='delete')list.splice(i,1);
  else if(action==='replace')list[i]=parseKey({...list[i],key:input.key},env,types);
  else if(action==='move'&&[-1,1].includes(input.direction)) {
    const j=i+input.direction;if(list[j])[list[i],list[j]]=[list[j],list[i]];
  }else throw fail(404,'NOT_FOUND','接口不存在');
}
function queueKeys(store,list,env,record=recordId) {
  if(list.length>100||list.some(r=>list.some(k=>r.note.includes(k.key)||r.model?.includes(k.key))))throw fail(400,'INVALID_KEYS','请检查钥匙数量和备注');
  store.queue(`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at`,
    record,'ai-settings',record===recordId?'ai-keys.config':'ai-keys.claude',record,seal(list,env),new Date().toISOString());
}
/** 新的「API 管理」页用：两份钥匙一起看、一起改。返回改动涉及的那一家。 */
export async function editProviderKeys(db,env,action,input,actor) {
  return (await mutate(db,async store=>{
    const main=await read(store,env),claude=await read(store,env,claudeRecordId);
    let type=input.provider;
    if(action==='add') {
      if(type!=='compatible')refuseMisfiled(input.key,type);
      const entry=parseKey({type,key:input.key,note:input.note??'',baseUrl:input.baseUrl,model:input.model},env,[...providers,'claude']);
      const added=type==='claude'?!claude.some(row=>row.key===entry.key)&&Boolean(claude.push(entry)):insertKey(main,entry);
      if(!added)throw fail(409,'KEY_EXISTS','这把钥匙已经加过了');
    }else {
      const own=claude.some(row=>row.id===input.id),list=own?claude:main;
      type=list.find(row=>row.id===input.id)?.type;
      if(action==='replace'&&type&&type!=='compatible')refuseMisfiled(input.key,type);
      if(action==='move'&&type) {
        // 只在同一家里换先后，各家之间的顺序不动。
        const same=list.filter(row=>row.type===type),at=same.findIndex(row=>row.id===input.id),other=same[at+input.direction];
        if(![-1,1].includes(input.direction))throw fail(400,'VALIDATION_ERROR','方向无效');
        if(other){const i=list.indexOf(same[at]),j=list.indexOf(other);[list[i],list[j]]=[list[j],list[i]];}
      }else changeKey(list,action,input,env,own?['claude']:providers);
    }
    if(type==='claude')queueKeys(store,claude,env,claudeRecordId);else queueKeys(store,main,env);
    return {type,actor};
  })).type;
}
/** 页面要的全部钥匙：只有末 4 位和状态。内置的钥匙只说有没有、用没用上。 */
export async function providerKeys(db,env) {
  const store=storeFor(db),[main,claude,troubles]=await Promise.all([read(store,env),read(store,env,claudeRecordId),keyTroubles(store)]);
  const builtin=defaultEntries(env);
  return {main,claude,entries:[...main,...claude],builtin,builtinActive:!main.length,troubles,
    view:entry=>({id:entry.id.startsWith('env-')?null:entry.id,note:entry.note||'',last4:entry.key.slice(-4),builtin:entry.id.startsWith('env-'),
      ...(entry.type==='compatible'?{host:new URL(entry.baseUrl).hostname,model:entry.model}:{}),...lastingState(troubles.get(entry.id))})};
}
// 额度用完、钥匙无效的一直这样显示到它真的又能用；限流这类歇完就算好了。
function lastingState(trouble) {
  const minutes=trouble?Math.max(0,Math.ceil((trouble.until-Date.now())/60000)):0,
    retry={retry_minutes:minutes,retry_at:trouble?new Date(trouble.until).toISOString():null};
  if(['quota','invalid'].includes(trouble?.reason))return {state:trouble.reason,...retry};
  return minutes?{state:trouble.reason||'busy',...retry}:{state:'ok',retry_minutes:null,retry_at:null};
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
      if(route==='/ai-keys/import') {
        if(!Array.isArray(input.keys)||!input.keys.length||input.keys.length>100)throw fail(400,'INVALID_KEYS','每次可添加 1 到 100 把钥匙');
        for(const item of input.keys)insertKey(list,parseKey(item,env));
      }else changeKey(list,route.slice('/ai-keys/'.length),input,env);
      queueKeys(store,list,env);
      return {list,actor};
    })).list;
  }else throw fail(404,'NOT_FOUND','接口不存在');
  const troubles=keys.length?await keyTroubles(storeFor(db)):new Map();
  return Response.json({data:{...snapshot(keys,env,troubles),...(test?{test}:{})}},{headers:{'Cache-Control':'no-store'}});
}
/** 主人排好了顺序的功能：按那个顺序列出钥匙，没选的那几家不用。 */
export async function routedKeys(db,env,route,held) {
  const types=route.providers.map(item=>item.provider);
  const list=types.some(type=>type!=='claude')?await availableKeys(db,env,'openai',held):[],
    claude=types.includes('claude')?held?.claude??await read(storeFor(db),env,claudeRecordId):[];
  return types.flatMap(type=>(type==='claude'?claude:list).filter(row=>row.type===type));
}
/** 有没有任何一把能用的钥匙，Claude 的也算。 */
export const anyKeys=async(db,env)=>Boolean((await availableKeys(db,env)).length||(await read(storeFor(db),env,claudeRecordId)).length);
export const claudeKeys=(db,env,held)=>held?held.claude:read(storeFor(db),env,claudeRecordId);
/** held 是已经读好的两份钥匙（providerKeys 的结果），有就不再读库。 */
export async function availableKeys(db,env,preferred='openai',held) {
  const list=held?.main??await read(storeFor(db),env);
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
// 失效的模型只在这个来源上暂缓，不能连累同一把钥匙的其他模型或原来的手动选择。
export const autoModelId=({kind,provider,sourceId,entry,model})=>'model:'+createHash('sha256')
  .update(JSON.stringify([kind,provider,sourceId,entry?.id,model])).digest('hex');
export async function restAfterAutoFailure(db,feature,row,error) {
  if(error?.reason==='model'||error?.status===404)return rest(db,autoModelId(row),{reason:'model',cool:SHORT_REST_MAX_MS});
  const {entry}=row;
  if(!entry||ONE_OFF.includes(error?.reason))return;
  if(error?.aiRetry)await rest(db,entry.id,{reason:error.reason||'busy',cool:error.cool});
  else if(error?.aiNext)await rest(db,lostId(feature,entry),{reason:'lost'});
}
// 等待时间到此为止，下次就再试；为什么歇着还留着，等真的用成了才算好。
const wakeUp=(db,id)=>db.prepare('UPDATE matrix_audit SET created_at=? WHERE id=?').bind(new Date(Date.now()-REST_MS).toISOString(),TROUBLE+id).run();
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
  // Claude 的错误只看状态码和类型：到了每月花费上限也用 429，靠 error_code 和限流区分。
  const claude=data?.type==='error';
  if(claude&&error?.details?.error_code==='enforced_spend_limit_reached')return {reason:'quota'};
  const message=claude?'':String(error?.message??data?.message??'').slice(0,2000);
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
  try{response=await fetcher(url,{...init,redirect:'manual'});}catch(error){
    if(Number.isInteger(error?.status)&&error.status<500)throw error;
    throw unreachable(error);
  }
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
  const types=[...new Set(failures.map(item=>PROVIDER_NAMES[item.type]))].join('、');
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
const ROUTED_TRIES=4,QUICK_MS=10000;
export const lostId=(feature,entry)=>'lost:'+feature+':'+accountOf(entry);
const PROVIDER_FAILED=new Set(['REVIEW_AI_FAILED','SPEECH_UPSTREAM_ERROR']);
const ONE_OFF=['refused','rejected','failed'];
/** 服务商那边没答成的错误；extra 带上原因或花掉的用量。 */
export const answerError=(code,message,extra={})=>Object.assign(new Error(message),{status:502,code,...extra});
/** 请求被当场拒绝，没有生成、没花钱：404 多半是模型没了，别的是不接受这次内容。 */
export const turnedDown=status=>({reason:status===404?'model':'rejected'});
// 有顺序时，这一家这次为什么没办成：不肯回答、模型用不了、没接受、没连上、回答没法用；不是服务商的事返回 null。
const missed=error=>['refused','model','rejected'].includes(error.reason)?error.reason:
  error.aiNext?'lost':PROVIDER_FAILED.has(error.code)?'failed':null;
const later=(env,work)=>env.aiDefer?env.aiDefer(work):work;
const meter=(db,env,entry,usage)=>later(env,recordUsage(db,entry,usage));
// 主人排好顺序或设了上限时，一把都用不了要说清楚每一家怎么了。
function noProviderLeft(keys,known,passed,httpStatus,saved) {
  const reasons=new Map(),failures=[...known.values()],total=keys.length;
  for(const k of keys) {
    const reason=known.get(k.id)?.reason||passed.get(accountOf(k));
    if(reason&&(!reasons.has(k.type)||reason==='quota'))reasons.set(k.type,reason);
  }
  const words=[...reasons].map(([type,reason])=>PROVIDER_NAMES[type]+' '+(REASON_WORDS[reason]||REASON_WORDS.busy)).join('，');
  const waits=failures.filter(item=>!['invalid','cap'].includes(item.reason)).map(item=>item.until-Date.now());
  const again=failures.length<total?'请再试一次':waits.length?`约 ${Math.max(1,Math.ceil(Math.min(...waits)/60000))} 分钟后再试`:'请到设置的「API 管理」里处理';
  return Object.assign(new Error(words+'。'+(saved?'录音和文字都还在，':'')+again),{status:503,code:'AI_KEYS_UNAVAILABLE',httpStatus,
    exhausted:failures.length===total&&failures.every(item=>['quota','cap'].includes(item.reason))});
}
// 办成了：记用量；歇过的钥匙恢复正常；换了一家的话告诉主人一次。
async function settle(db,env,value,{entry,first,reason,until,trouble,id,route,feature,index}) {
  const {aiUsage,...result}=value??{};
  const usage=aiUsage??('input_tokens' in result?{model:result.model,input_tokens:result.input_tokens,output_tokens:result.output_tokens}:null);
  if(usage)await meter(db,env,entry,usage);
  if(trouble){await recovered(db,id).catch(()=>{});await later(env,closeNotices(db,entry.type));}
  if(!index)return aiUsage?result:value;
  const moved=first.type!==entry.type,plainWords=!route&&reason!=='cap';
  if(!moved&&!plainWords)return result;
  // 那家好好的，只是这一次没答成：写在这次的结果里，不当成它出了故障。
  if(ONE_OFF.includes(reason))return {...result,notice:switchText(first.type,entry.type,reason)};
  const noted=moved&&noteSwitch(db,{from:first.type,to:entry.type,reason,feature,until});
  if(plainWords){if(noted)await later(env,noted);env.onAiFallback?.(entry.type);return {...result,notice:'已改用 '+PROVIDER_NAMES[entry.type]};}
  if(await noted)env.onAiFallback?.(entry.type);
  return {...result,notice:switchText(first.type,entry.type,reason)};
}
/** 按顺序用钥匙。没给主人排的顺序（route）时照钥匙列表：prefer 把合适的排到前面，最多试 maxAttempts 把；
 * backup 是接在最后的备用钥匙，只有会按 Claude 的格式发请求的调用方才能给。
 * failover 为 false 时，没连上就不换下一把（同一件事只发一次）。有顺序时按顺序换下一家，被拒绝的不算等待。 */
export async function withKeys(db,env,capability,call,preferred='openai',maxAttempts=2,{prefer,failover=true,feature,settings,route,backup=[],singleAttempt=false}={}) {
  settings??=await readProviderSettings(db);
  if(route===undefined&&feature)route=settings.routes[feature];
  let keys=(route?await routedKeys(db,env,route):[...await availableKeys(db,env,preferred),...backup]).filter(k=>canServe(capability,k.type));
  if(!keys.length)throw fail(503,'SPEECH_NOT_CONFIGURED',route?'选中的服务还没有钥匙，请到设置的「API 管理」里添加':
    capability==='audio'?'长录音转文字尚未开通，请在设置中添加 AI 钥匙':'请先在设置中添加支持此功能的 AI 钥匙');
  if(prefer&&!route)keys=[...keys.filter(prefer),...keys.filter(k=>!prefer(k))];
  const started=Date.now(),failures=new Map();
  // 一次查出全部记录，避免配置较多钥匙时挨个读库。
  const troubles=await keyTroubles(storeFor(db)),scope=capability==='realtime'?'realtime:':'',capped=await cappedAccounts(db,settings,started);
  for(const k of keys)for(const id of new Set([k.id,scope+k.id])){
    const trouble=troubles.get(id);
    if(trouble?.until>started)failures.set(k.id,{...trouble,type:k.type});
  }
  for(const k of keys)if(capped.has(accountOf(k)))failures.set(k.id,{reason:'cap',until:capped.get(accountOf(k)),type:k.type});
  // 有顺序时：没办成的那个账号，别的钥匙也不用再试，直接换下一家。
  const passed=new Map(),tried=new Set(),open=from=>keys.slice(from).filter(k=>!failures.has(k.id)&&!passed.has(accountOf(k)));
  const others=(from,account)=>new Set(open(from).map(accountOf).filter(id=>id!==account&&!tried.has(id))).size;
  // 刚没连上的那家，这个功能先绕开一小会儿；只剩它时照样用。
  const slow=k=>{const trouble=route&&troubles.get(lostId(feature,k));return trouble?.until>started?trouble:null;},ready=open(0);
  if(ready.some(k=>!slow(k)))for(const k of ready)if(slow(k))failures.set(k.id,{...slow(k),type:k.type});
  // 只许试一把的（录音分段）：别家当场拒绝、还没花多少时间时，才接着试下一家。
  const tries=route?ROUTED_TRIES:maxAttempts,patience=route&&maxAttempts===1?QUICK_MS:FAILOVER_MS;
  let attempts=0,lost,httpStatus;
  for(const [index,k] of keys.entries()){
    const account=accountOf(k);
    if(failures.has(k.id)||passed.has(account))continue;
    // 一家有好几把坏钥匙时，也给后面每一家留一次机会。
    if(route&&tried.has(account)&&attempts+others(index+1,account)>=tries)continue;
    if(route&&attempts&&Date.now()-started>=patience)break;
    // 没排过顺序时：原来的钥匙照旧最多试 maxAttempts 把，自动接上的备用另留一次，不然连着两把用不了时正好轮不到它。
    const spare=!route&&backup.length&&!backup.includes(k)?1:0;
    if(spare&&attempts>=tries)continue;
    if(k.type==='compatible')endpoint(k.baseUrl,env);
    tried.add(account);
    try {
      const value=await call(k,route?.providers.find(item=>item.provider===k.type)?.model||'');
      const failed=failures.get(keys[0].id);
      return await settle(db,env,value,{entry:k,first:keys[0],reason:failed?.reason||passed.get(accountOf(keys[0]))||'lost',
        until:failed?.until,trouble:troubles.get(scope+k.id),id:scope+k.id,route,feature,index});
    }catch(error){
      if(error.aiUsage)await meter(db,env,k,error.aiUsage);
      if(error.aiRetry){
        const failure={reason:error.reason||'busy',cool:error.cool};
        lost=null;httpStatus=error.httpStatus;
        failures.set(k.id,{reason:failure.reason,until:Date.now()+restMs(failure),type:k.type});
        await rest(db,scope+k.id,failure);
      }else {
        const why=route?missed(error):null;
        if(why==='lost')await rest(db,lostId(feature,k),{reason:'lost'}).catch(()=>{});
        // 只许试一把的，发出去以后结果不明或已经花了钱，就不再发第二份。
        const again=route?why&&(maxAttempts>1||['model','rejected'].includes(why)):error.aiNext;
        if(!again||!failover||Date.now()-started>=FAILOVER_MS)throw error;
        // 自动接上的备用也一样：同一家没答成就到此为止，不拿它的另一把钥匙再付一遍钱。
        if(route?why!=='lost'||others(index+1,account):backup.includes(k))passed.set(account,why);
        lost=error;
      }
      // 聊天原声只传一次。即使排了供应商顺序，当场拒绝也不发给另一家。
      if(singleAttempt||++attempts>=tries+spare)break;
    }
  }
  if(lost)throw lost;
  const failed=[...failures.values()];
  if(route||failed.some(item=>item.reason==='cap'))
    throw noProviderLeft(keys,failures,passed,httpStatus,['transcribe','recording'].includes(feature));
  throw noKeyLeft(failed,keys.length,httpStatus);
}
/** 这件事能用的钥匙是不是每一把都额度用完（或到了主人设的上限）、而且都还在歇：是就返回最早能再试的时刻，否则 0。
 * 只读库，不发请求。和 withKeys 开头的判断是同一套：这时候去做，一把钥匙都不会试。只要还有一把能用就不算。 */
export async function keysExhausted(db,env,capability,preferred='openai',{feature,settings,route,backup=[]}={}) {
  settings??=await readProviderSettings(db);
  if(route===undefined&&feature)route=settings.routes[feature];
  const keys=(route?await routedKeys(db,env,route):[...await availableKeys(db,env,preferred),...backup]).filter(k=>canServe(capability,k.type));
  if(!keys.length)return 0;
  const now=Date.now(),troubles=await keyTroubles(storeFor(db)),capped=await cappedAccounts(db,settings,now);
  const waits=keys.map(k=>{
    const trouble=troubles.get(k.id);
    return capped.get(accountOf(k))||(trouble?.reason==='quota'&&trouble.until>now?trouble.until:0);
  });
  return waits.every(Boolean)?Math.min(...waits):0;
}
const TEST_WORDS={ok:'正常',invalid:'钥匙无效',quota:'额度不足',denied:'钥匙没有权限',busy:'服务商正忙，稍后再测',timeout:'超时',
  unreachable:'地址不通',unknown:'地址能连上，但这家不支持单独检查钥匙'};
/** 只读一下模型列表（不生成内容、不花钱），看钥匙能不能用。结果里没有钥匙，也不带服务商的原话。 */
export async function testKey(db,env,entry) {
  const fetcher=env.REVIEW_AI_FETCH||fetch;
  const get=(url,headers)=>fetcher(url,{method:'GET',headers,redirect:'manual',signal:AbortSignal.timeout(10000)});
  const auth={Authorization:'Bearer '+entry.key};
  const base=entry.type==='compatible'?endpoint(entry.baseUrl,env):'https://api.openai.com/v1';
  const router=entry.type==='compatible'&&new URL(base).hostname==='openrouter.ai';
  let state,funded=false;
  try {
    const response=entry.type==='claude'?await get(claudeModelsUrl(1),claudeHeaders(entry.key))
      :entry.type==='gemini'?await get('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
        {'x-goog-api-key':entry.key})
      :await get(base+(router?'/key':'/models'),auth);
    const failure=await keyFailure(response);
    if(failure)state=failure.scoped?'ok':failure.reason;
    else if(!response.ok)state=entry.type==='compatible'&&response.status>=400?'unknown':'unreachable';
    // OpenRouter 的钥匙信息里直接有剩余额度。
    else if(router){const left=(await response.json().catch(()=>null))?.data?.limit_remaining;funded=left>0;state=typeof left==='number'&&left<=0?'quota':'ok';}
    // 有的兼容服务不带钥匙也给看模型列表，那就说明不了钥匙好坏。
    else if(entry.type==='compatible'){const open=await get(base+'/models',{}).catch(()=>null);await open?.body?.cancel?.().catch(()=>{});state=open?.ok?'unknown':'ok';}
    else state='ok';
    if(!response.bodyUsed)await response.body?.cancel?.().catch(()=>{});
  }catch(error){state=error?.name==='TimeoutError'||error?.name==='AbortError'?'timeout':'unreachable';}
  if(['invalid','quota'].includes(state))await rest(db,entry.id,{reason:state});
  else if(state==='ok'){
    // 读模型列表看不出余额：上次是额度不足的，如实说，并让它马上能再试（可能刚充过值）；真的用成了才算恢复。
    const spent=!funded&&(await keyTroubles(storeFor(db))).get(entry.id)?.reason==='quota';
    if(spent){await wakeUp(db,entry.id);await recovered(db,'realtime:'+entry.id);}
    else {await recovered(db,entry.id,'realtime:'+entry.id);await closeNotices(db,entry.type);}
    if(spent)return {id:entry.id.startsWith('env-')?null:entry.id,type:entry.type,state:'quota',
      message:'钥匙有效，但刚才额度不足；充值后可以再用'};
  }
  return {id:entry.id.startsWith('env-')?null:entry.id,type:entry.type,state,message:TEST_WORDS[state]};
}
