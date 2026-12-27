// 网站填的额度、校准值、估算、测试结果都不是凭据。这里只读服务端核对结果，不向核对方提供任务内容。
import {aiResourceBridge} from './ai-resource-bridge.mjs';
import {AI_FEATURES,AUTO_FEATURES} from './ai-provider-settings.mjs';
import {autoModelId,lostId} from './ai-keys.mjs';

const FRESH_MS=5*60000;
const providers=['openai','claude','gemini'];
const name=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(value);
const stamp=value=>Number.isSafeInteger(value)&&value>0&&value<8640000000000000;
const fresh=(row,now)=>stamp(row.checkedAt)&&row.checkedAt<=now&&now-row.checkedAt<FRESH_MS;
export const resourceOwner=(owner,env,actor)=>Boolean(owner&&owner===env.DAILY_NOTES_OWNER_ID?.toLowerCase()&&
  (!actor||actor.id===owner)&&(env.verifiedLoginUserId!==undefined?env.verifiedLoginUserId===owner:actor?.kind==='session'));

function modelFits({provider,model,kind,supportedGenerationMethods}) {
  if(!name(model)||/transcribe|realtime|audio|tts|embedding|image|moderation|live|robotics|computer-use|search/i.test(model))return false;
  if(provider==='claude')return /^claude-[a-z0-9][a-z0-9.-]{0,80}$/.test(model);
  if(provider==='gemini')return /^gemini-[A-Za-z0-9._-]{1,80}$/.test(model)&&
    (supportedGenerationMethods===undefined||Array.isArray(supportedGenerationMethods)&&supportedGenerationMethods.includes('generateContent'));
  if(kind==='cli'&&/^codex-[a-z0-9]/.test(model))return true;
  return /^(gpt-[a-z0-9]|chatgpt-[a-z0-9]|o\d)/.test(model)&&!/instruct|codex/i.test(model);
}
function supportsEffort(row,effort) {
  return !effort||row.efforts===undefined||Array.isArray(row.efforts)&&row.efforts.includes(effort);
}
export function resourceStopReason(row,now=Date.now(),{received=false,input}={}) {
  if(row.verified!==true||!fresh(row,now)||!stamp(row.expiresAt)||!Number.isFinite(row.remaining))return '额度或有效期待核实';
  if(row.expiresAt<=now)return '额度已过期';
  // 不因刚发出的这一次恰好用完最后额度而丢弃合法结果。
  if(!received&&row.remaining<=0)return '额度已用完';
  if(row.authorized!==true)return '未确认授权';
  if(row.hardLimit!==true)return '未核实服务商的扣费硬限制';
  if(row.noExtraCharge!==true)return '无法确认不会额外扣费';
  if(!row.features.length)return '没有匹配的文字功能';
  if(row.kind==='cli'&&!row.connected)return 'CLI 未接通';
  if(!received&&row.capped)return '已到网站上限';
  if(row.modelUntil>now)return '这个来源的模型暂时不可用';
  if(row.resting)return '钥匙暂时不可用';
  // 有更窄的能力限制时按实际请求再核对，不截短内容，也不靠试发来探测。
  if(input) {
    if(!supportsEffort(row,input.effort))return '不支持已选强度';
    const exceeds=(limit,n)=>limit!==undefined&&(!Number.isSafeInteger(limit)||limit<n);
    const tokens=row.kind==='api'&&row.provider==='claude'?Math.max(4096,input.maxTokens*2):input.maxTokens;
    if(exceeds(row.maxInputChars,input.system.length+input.user.length)||exceeds(row.maxOutputTokens,tokens))return '超出模型可处理的长度';
  }
  return '';
}

async function listResources(bridge,owner,keys) {
  let timer;
  try {
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve([]),3000);});
    return await Promise.race([bridge.list({owner,keys:keys.map(({type,id})=>({provider:type,keyId:id}))}),timeout]);
  }finally{clearTimeout(timer);}
}

/** 只保留当前本人、确切的在用钥匙和模型。不按服务商名称推测同账号，CLI 独立核对。 */
export async function readResources(db,owner,env,held,capped,actor) {
  if(!resourceOwner(owner,env,actor))return [];
  const keys=[...(held.builtinActive?held.builtin:[]),...held.entries].filter(item=>providers.includes(item.type));
  try {
    const bridge=aiResourceBridge(db,owner,env);
    if(typeof bridge?.list!=='function')return [];
    const list=await listResources(bridge,owner,keys);
    if(!Array.isArray(list))return [];
    const now=Date.now(),rows=[];
    for(const item of list) {
      if(item?.owner!==owner||!['api','cli'].includes(item.kind)||!providers.includes(item.provider))continue;
      // 直聊报到只证明连接还在。即使误带了额度或授权字段，也不能成为自动调用的凭据。
      if(item.reported===true) {
        if(item.kind==='cli'&&fresh(item,now)&&now-item.checkedAt<95000&&name(item.model))
          rows.push({kind:'cli',provider:item.provider,model:item.model,reported:true,verified:false,features:[],reason:'直聊已连接 · 自动使用待核实'});
        continue;
      }
      if(item.reported!==undefined&&item.reported!==false)continue;
      if(!name(item.sourceId)||!modelFits(item))continue;
      const {kind,provider,model,sourceId,checkedAt,expiresAt,authorized,hardLimit,noExtraCharge}=item;
      const entry=kind==='api'?keys.find(key=>key.id===item.keyId&&key.type===provider):null;
      if(kind==='api'&&!entry)continue;
      const remaining=entry?item.remainingUsd:item.remainingUnits;
      const verified=item.verified===true&&fresh(item,now)&&stamp(expiresAt)&&Number.isFinite(remaining)&&remaining>=0;
      const features=AUTO_FEATURES.filter(id=>Array.isArray(item.features)&&item.features.includes(id)&&!(kind==='cli'&&id==='diary'));
      const trouble=entry&&held.troubles.get(entry.id);
      const row={kind,provider,model,sourceId,entry,checkedAt,expiresAt,remaining,features,verified,authorized,hardLimit,noExtraCharge,
        generation:item.generation,efforts:item.efforts,maxInputChars:item.maxInputChars,maxOutputTokens:item.maxOutputTokens,
        connected:typeof bridge.run==='function',capped:entry&&capped.has(provider),resting:trouble&&(trouble.until>now||trouble.reason==='invalid')};
      row.modelUntil=held.troubles.get(autoModelId(row))?.until;
      rows.push({...row,reason:resourceStopReason(row,now)});
    }
    return rows;
  }catch {return [];}
}

/** 面板的白名单，绝不返回原始凭据、身份、钥匙编号或命令行配置。 */
export function resourceView(rows,provider) {
  return rows.filter(row=>row.provider===provider).map(({kind,model,features,verified,remaining,checkedAt,expiresAt,reason,reported})=>
    ({kind,model,...(reported?{reported:true}:{}),features:features.map(id=>AI_FEATURES[id].name),verified,reason,
      ...(verified?{remaining,checked_at:checkedAt,expires_at:expiresAt}:{})}));
}

// 只在调用前选一次。先耗用快到期的赠额，日期相同尊重原顺序；订阅没有 API 余额和网站估价。
export function chooseResource(rows,feature,choice,held,{apiOnly=false,now=Date.now()}={}) {
  if(!AUTO_FEATURES.includes(feature)||choice.model==='off')return {reason:'这个功能没有开启自动选用'};
  if(choice.providerSettings.routes[feature]===null)return {reason:'原先选择的服务或模型无法识别，请重新选择'};
  const allowed=choice.route?.providers,prior=choice.settings.features[feature]?.model;
  const reasons=new Set(),ready=[];
  for(const row of rows) {
    const {provider,entry,model,kind}=row;
    if(row.reported){reasons.add('CLI 直聊没有自动使用的费用凭据');continue;}
    const selected=allowed?.find(item=>item.provider===provider);
    if(kind==='cli'&&(apiOnly||feature==='diary')){reasons.add('涉及录音的文字不转给 CLI');continue;}
    const requiredModel=allowed?selected?.model:prior;
    if(allowed&&!selected||requiredModel&&model!==requiredModel){
      reasons.add('不在已选服务或模型内');continue;
    }
    const reason=resourceStopReason(row,now);
    if(reason){reasons.add(reason);continue;}
    if(!row.features.includes(feature)){reasons.add('未核实支持此功能');continue;}
    const effort=choice.effort||(provider==='claude'?AI_FEATURES[feature].claudeEffort||'low':'');
    if(!supportsEffort(row,effort)){reasons.add('不支持已选强度');continue;}
    if(entry&&held.troubles.get(lostId(feature,entry))?.until>now){reasons.add('这个功能刚才连接失败');continue;}
    const order=entry?choice.order.findIndex(key=>key.id===entry.id&&key.type===provider):allowed?.indexOf(selected)??0;
    if(order<0){reasons.add('钥匙已停用');continue;}
    ready.push({row,order});
  }
  ready.sort((a,b)=>Number(a.row.kind==='cli')-Number(b.row.kind==='cli')||a.row.expiresAt-b.row.expiresAt||a.order-b.order);
  return ready.length?{row:ready[0].row}:{reason:[...reasons].join('、')||'没有核实过额度和扣费限制的来源'};
}
