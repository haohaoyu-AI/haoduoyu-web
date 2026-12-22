import {createCipheriv,createDecipheriv,randomBytes,randomUUID,createHash} from 'node:crypto';
import {fail,bodyFor} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {noteEditor} from './public-note-access.mjs';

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
const snapshot=(keys,env)=>({keys:keys.map(({id,type,note,key})=>({id,type,note,last4:key.slice(-4)})),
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
  let keys;
  if(!write&&route==='/ai-keys')keys=await read(storeFor(db),env);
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
  return Response.json({data:snapshot(keys,env)},{headers:{'Cache-Control':'no-store'}});
}
export async function availableKeys(db,env,preferred='openai') {
  const list=await read(storeFor(db),env);
  if(list.length)return list;
  const entries=defaultEntries(env);
  if(preferred==='gemini')entries.reverse();
  return entries;
}
export async function retryable(response) {
  if(response.status===429||response.status===402||response.status>=500)return true;
  if(response.ok)return false;
  const data=await response.clone().json().catch(()=>null);
  return /credit_balance_exhausted|insufficient_quota|resource_exhausted|quota_exceeded/i.test([data?.error?.code,data?.error?.type,data?.error?.status].join(' '));
}
export async function checkedFetch(fetcher,url,init) {
  const response=await fetcher(url,{...init,redirect:'manual'});
  if(await retryable(response)){await response.body?.cancel().catch(()=>{});throw Object.assign(new Error('服务额度不足或暂时不可用'),{aiRetry:true});}
  return response;
}
export async function withKeys(db,env,capability,call,preferred='openai',maxAttempts=2) {
  const keys=(await availableKeys(db,env,preferred)).filter(k=>capability==='text'||(capability==='audio'?k.type!=='compatible':k.type==='openai'));
  if(!keys.length)throw fail(503,'SPEECH_NOT_CONFIGURED',capability==='audio'?'长录音转文字尚未开通，请在设置中添加 AI 钥匙':'请先在设置中添加支持此功能的 AI 钥匙');
  let attempts=0;
  const store=storeFor(db);
  // 录音只试一把可用钥匙。一次查出冷却记录，避免配置较多钥匙时挨个读库。
  const cutoff=new Date(Date.now()-1800000).toISOString();
  const cooling=maxAttempts===1?new Set((await store.all(
    "SELECT id FROM audit WHERE id>='ai-cooldown:' AND id<'ai-cooldown;' AND created_at>?",cutoff)).map(row=>row.id)):null;
  for(const [index,k] of keys.entries()){
    const cooldown='ai-cooldown:'+k.id;
    if(cooling?cooling.has(cooldown):Date.now()-Date.parse((await store.get('SELECT created_at FROM audit WHERE id=?',cooldown))?.created_at)<1800000)continue;
    if(k.type==='compatible')endpoint(k.baseUrl,env);
    try {
      const value=await call(k);
      if(index)env.onAiFallback?.(k.type);
      return index?{...value,notice:'已改用 '+providerNames[k.type]}:value;
    }catch(error){
      if(!error.aiRetry)throw error;
      await db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET created_at=excluded.created_at').bind(cooldown,'ai-settings','ai-keys.cooldown',cooldown,'{}',new Date().toISOString()).run();
      if(++attempts>=maxAttempts)break;
    }
  }
  throw fail(503,'AI_KEYS_UNAVAILABLE','可用的 AI 钥匙额度不足或服务暂时不可用，请稍后重试或在设置中更换钥匙');
}
