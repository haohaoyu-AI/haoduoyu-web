// 「API 管理」里主人自己定的东西：每个功能按什么顺序用哪几家、每家账号的额度和上限。
// 单独存成一行，不放进旧的 AI 设置：旧页面保存、旧代码读取都碰不到它；没保存过时，一切照原来的钥匙顺序；
// 其中网页上能选的文字功能，原来的钥匙都用不了时最后接着用 Claude（review-ai.mjs 的 backup）。
import {storeFor} from './storage.mjs';
import {fail} from './security.mjs';
import {beijingDay} from './lib/time.mjs';

export const PROVIDER_NAMES={openai:'OpenAI',claude:'Claude',gemini:'Gemini',compatible:'OpenAI 兼容'};
export const DEFAULT_CLAUDE_MODEL='claude-opus-5-6';
// 仅普通文字有自动选用入口。语音、录音整理和专用功能仍走原调用链。
export const AUTO_FEATURES=['todo','body','diary'];
export const EFFORTS=['','low','medium','high'];
const text={capability:'text',providers:['openai','claude','gemini','compatible'],effort:true,live:true};
/** 真正会调用接口的功能。realtime 只能用 OpenAI，不能改；diary 现在还没有自动整理，先留着名字。 */
export const AI_FEATURES={
  realtime:{name:'实时字幕与按住说话',capability:'realtime',providers:['openai'],effort:false,live:true,fixed:true},
  transcribe:{name:'录音转文字',capability:'audio',providers:['openai','gemini'],effort:false,live:true},
  todo:{...text,name:'待办和碎碎念识别',claudeEffort:'low'},
  recording:{...text,name:'录音整理',claudeEffort:'medium'},
  diary:{...text,name:'一句话总结今天',claudeEffort:'low'},
  body:{...text,name:'身体小结',claudeEffort:'medium'},
  // 这个请求只等 45 秒，用低强度。
  // 网页上已经没有入口（2026-11-21 下线），设置里不列；接口和以前存的选择还在。
  diagnosis:{...text,name:'单篇文章分析',claudeEffort:'low',live:false},
};
/** 这一家为什么不能用在这个功能上；能用返回空。 */
export function unavailableReason(feature,provider) {
  if(AI_FEATURES[feature].providers.includes(provider))return '';
  if(provider==='claude')return 'Claude 不支持语音输入';
  return AI_FEATURES[feature].capability==='realtime'?'实时字幕只能用 OpenAI':'这类服务只用来处理文字';
}
export const canServe=(capability,type)=>capability==='text'||(capability==='audio'?['openai','gemini'].includes(type):type==='openai');

export const providerSettingsId='ai-providers:settings';
const invalid=message=>{throw fail(400,'VALIDATION_ERROR',message);};
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const MODELS={
  claude:model=>/^claude-[a-z0-9][a-z0-9.-]{0,80}$/.test(model),
  gemini:model=>/^gemini-[A-Za-z0-9._-]{1,80}$/.test(model),
  openai:model=>/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(model)&&!/^(?:claude|gemini)-/i.test(model),
};
function modelFits(feature,provider,model) {
  if(provider==='compatible')return false;
  if(!MODELS[provider](model))return false;
  return provider!=='openai'||AI_FEATURES[feature].capability==='text'?!/transcribe|realtime/i.test(model):/transcribe/.test(model)&&
    !/live|realtime/.test(model);
}
export function cleanRoute(feature,input) {
  const spec=Object.hasOwn(AI_FEATURES,feature)?AI_FEATURES[feature]:null;
  if(!spec)invalid('没有这个功能');
  if(spec.fixed)invalid(spec.name+'只能用 OpenAI');
  if(!plain(input)||Object.keys(input).some(key=>!['providers','effort'].includes(key))||!Array.isArray(input.providers)||
    !input.providers.length||input.providers.length>4)invalid('请至少选一家服务');
  const providers=input.providers.map(item=>{
    if(!plain(item)||Object.keys(item).some(key=>!['provider','model'].includes(key))||!Object.hasOwn(PROVIDER_NAMES,item.provider))invalid('服务名无效');
    const reason=unavailableReason(feature,item.provider),model=item.model??'';
    if(reason)invalid(reason);
    if(typeof model!=='string'||model&&!modelFits(feature,item.provider,model))invalid(PROVIDER_NAMES[item.provider]+' 不能用这个模型');
    return {provider:item.provider,model};
  });
  if(new Set(providers.map(item=>item.provider)).size!==providers.length)invalid('同一家只能选一次');
  const effort=input.effort??'';
  if(!EFFORTS.includes(effort)||effort&&!spec.effort)invalid('强度无效');
  return {providers,effort};
}
const accountPattern=/^(?:openai|claude|gemini|compatible:[a-z0-9.-]{1,120})$/;
const money=(value,name,least)=>{
  if(value===undefined||value===null)return null;
  if(typeof value!=='number'||!Number.isFinite(value)||value<least||value>100000)invalid(name+'请填 '+least+' 到 100000 美元');
  if(value>0&&value<0.01)invalid(name+'最少填 0.01 美元');
  return Math.round(value*100)/100;
};
export const checkAccount=id=>typeof id==='string'&&accountPattern.test(id)?id:invalid('账号无效');
/** 主人能填的参考赠额、估算额度、重置日和上限：没带的照旧（saved），带了 null 才是清掉。校准过的余额由服务器自己记，不从这里收。 */
export function cleanAccount(input,saved) {
  if(!plain(input)||Object.keys(input).some(key=>!['gift_usd','quota_usd','reset_day','cap_usd'].includes(key)))invalid('额度设置无效');
  const {quota_usd:quota,reset_day:day=null,cap_usd:cap}={quota_usd:saved?.quota_usd,reset_day:saved?.reset_day,cap_usd:saved?.cap_usd,...input};
  if(day!==null&&(!Number.isInteger(day)||day<1||day>31))invalid('重置日请填 1 到 31');
  const gift=Object.hasOwn(input,'gift_usd')?input.gift_usd:saved?.gift_usd;
  return {gift_usd:money(gift,'参考赠额',0),quota_usd:money(quota,'每月额度',0.01),reset_day:day,cap_usd:money(cap,'每月上限',0)};
}
const calibrationOf=value=>plain(value)&&Number.isFinite(value.balance_usd)&&/^\d{4}-\d{2}-\d{2}$/.test(value.day)&&Number.isFinite(value.day_micros)&&
  typeof value.at==='string'?{balance_usd:value.balance_usd,at:value.at,day:value.day,day_micros:value.day_micros,
    day_unpriced:Number.isInteger(value.day_unpriced)?value.day_unpriced:0}:null;
/** 长录音用云端字幕每月最多几小时。没设过是 30。 */
export const CAPTION_HOURS=30;
export const captionHours=value=>typeof value==='number'&&Number.isFinite(value)&&value>=1&&value<=300?Math.round(value*2)/2:null;
const quietly=work=>{try{return work();}catch{return null;}};
const unreadable=Symbol('unreadable routes');

/** 读保存过的设置。一项看不懂只丢这一项（当作没设过），不影响别的。 */
export async function readProviderSettings(db,store=storeFor(db)) {
  const row=await store.get('SELECT detail_json FROM audit WHERE id=?',providerSettingsId),saved=row?quietly(()=>JSON.parse(row.detail_json)):null;
  const result={version:Number.isInteger(saved?.version)?saved.version:0,routes:{},accounts:{},before:{},automatic:{},
    // 长录音录完自动整理：没打开是 null；打开时记下时刻，在那以前录完的不管。
    auto_organize:Number.isFinite(saved?.auto_organize?.since)?{since:saved.auto_organize.since}:null,
    // 长录音用云端字幕：没打开过、看不懂都当关着。旧版网站存设置时不认识这一项，会丢掉它，也就是关掉。
    cloud_captions:{on:saved?.cloud_captions?.on===true,hours:captionHours(saved?.cloud_captions?.hours)??CAPTION_HOURS}};
  // 只保存谁为哪个功能打开了自动选用。跨账号恢复时保持暂停，不能转回可能收费的普通模式。
  for(const id of AUTO_FEATURES)if(saved?.automatic?.[id])result.automatic[id]=String(saved.automatic[id]);
  // 手动流程仍按原来的兼容规则读。自动选用必须区分从未指定和已经指定但读不懂。
  const routes=plain(saved?.routes)?saved.routes:saved&&Object.hasOwn(saved,'routes')?Object.fromEntries(AUTO_FEATURES.map(id=>[id,null])):{};
  for(const [name,value] of Object.entries(routes)) {
    const route=quietly(()=>cleanRoute(name,value));
    if(route)result.routes[name]=route;
    else if(AUTO_FEATURES.includes(name)){
      result.routes[name]=null;
      (result[unreadable]??={})[name]=value;
    }
  }
  for(const [id,value] of Object.entries(plain(saved?.accounts)?saved.accounts:{})) {
    if(!accountPattern.test(id)||!plain(value))continue;
    const {calibration,...limits}=value,clean=quietly(()=>cleanAccount(limits));
    const gift=quietly(()=>money(saved.gifts?.[id],'参考赠额',0));
    if(clean)result.accounts[id]={...clean,gift_usd:gift,calibration:calibrationOf(calibration)};
  }
  if(plain(saved?.before))for(const [name,value] of Object.entries(saved.before))
    if(typeof value?.model==='string'&&EFFORTS.includes(value.effort))result.before[name]={model:value.model,effort:value.effort};
  return result;
}
export function queueProviderSettings(store,settings) {
  // 旧版会丢弃带陌生字段的整条账号设置。参考数单独放，回退后原来的上限和校准仍然可读。
  const accounts={},gifts={},routes={...settings.routes};
  // 改上限等无关项时原样留下旧选择。重新选服务或明确恢复默认后才解除暂停。
  for(const [id,value] of Object.entries(settings[unreadable]||{}))if(routes[id]===null)routes[id]=value;
  for(const [id,{gift_usd,...account}] of Object.entries(settings.accounts)) {
    accounts[id]=account;
    if(gift_usd!=null)gifts[id]=gift_usd;
  }
  store.queue(`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at`,
    providerSettingsId,'ai-settings','ai-providers.settings',providerSettingsId,JSON.stringify({...settings,routes,accounts,gifts}),new Date().toISOString());
}

/** 重置日所在的这一期（北京时间）：{start, end, resets_on}。没填重置日按每月 1 号；31 号遇到短月取月底。 */
export function currentPeriod(resetDay,now=Date.now()) {
  const today=beijingDay(now),year=Number(today.slice(0,4)),month=Number(today.slice(5,7))-1;
  const startOf=index=>{
    const last=new Date(Date.UTC(year,index+1,0)).getUTCDate();
    return new Date(Date.UTC(year,index,Math.min(resetDay||1,last))).toISOString().slice(0,10);
  };
  const begun=startOf(month)<=today,start=startOf(begun?month:month-1),next=startOf(begun?month+1:month);
  return {start,end:new Date(Date.parse(next)-86400000).toISOString().slice(0,10),resets_on:next};
}
