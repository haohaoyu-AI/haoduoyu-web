import {digest,fail} from './security.mjs';
import {statement} from './storage.mjs';
import {providerKeys,restAfterAutoFailure} from './ai-keys.mjs';
import {readProviderSettings} from './ai-provider-settings.mjs';
import {cappedAccounts,recordUsage} from './ai-usage.mjs';
import {chooseResource,readResources,resourceOwner,resourceStopReason} from './ai-resources.mjs';
import {aiResourceBridge} from './ai-resource-bridge.mjs';

const pause=why=>fail(409,'AI_AUTO_PAUSED','AI 已暂停，'+why+'。原文和已有进度保留，未发送');
const uncertain=()=>fail(409,'AI_AUTO_UNCERTAIN','AI 未返回可用结果，原文和已有进度保留。为避免重复，未重发');
const changed=()=>fail(409,'AI_AUTO_CHANGED','AI 设置或来源已变化，本次结果未采用。原文和已有进度保留');

// 每次在服务端重读凭据，不能拿面板的预览执行。读不到就停，绝不落回原来的付费路径。
export async function automaticRoute(db,owner,env,feature,choice,{actor,apiOnly}) {
  const settings=choice.providerSettings;
  if(settings.automatic[feature]!==owner||!resourceOwner(owner,env,actor))pause('未确认本人的授权');
  const held=await providerKeys(db,env),capped=await cappedAccounts(db,settings);
  const rows=await readResources(db,owner,env,held,capped,actor);
  const {row,reason}=chooseResource(rows,feature,choice,held,{apiOnly});
  if(!row)pause(reason);
  return row;
}

// 防止双击、短时间内重复提交或超时后马上重投。只留摘要和请求号，不记录原文，不排队重发。
async function claim(db,owner,feature,{system,user},requestId) {
  const id='ai-auto:'+digest(JSON.stringify([owner,feature,system,user])),now=Date.now();
  const result=await statement(db,`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at WHERE matrix_audit.created_at<?`,
    id,'ai-settings','ai-auto.claim',id,JSON.stringify({requestId}),new Date(now).toISOString(),new Date(now-5*60000).toISOString()).run();
  if(result.meta?.changes!==1)fail(409,'AI_AUTO_DUPLICATE','这条内容刚刚处理过或还在等待结果，五分钟内不重复发送');
}

async function runCli(db,owner,env,feature,row,requestId,input) {
  const {provider,sourceId,model}=row,bridge=aiResourceBridge(db,owner,env);
  let timer;
  try {
    const timeout=new Promise((_,reject)=>{timer=setTimeout(reject,input.timeoutMs);});
    const reply=await Promise.race([bridge.run({owner,sourceId,provider,feature,model,requestId,...input}),timeout]);
    if(reply?.owner!==owner||reply.sourceId!==sourceId||reply.model!==model||reply.requestId!==requestId||
      typeof reply.text!=='string'||!reply.text.trim())uncertain();
    return {text:reply.text.trim()};
  }finally{clearTimeout(timer);}
}

// 只投一次。包括服务商拒绝强度、超时、结果不明，都不重新投递或改发别家。
export function automaticSender({db,owner,env,feature,choice,options,row,requestId,ask,checkSettings,start}) {
  let sent=false;
  return async ({system,user,maxTokens,effort,timeoutMs})=>{
    if(sent)uncertain();
    sent=true;
    const input={system,user,maxTokens,effort,timeoutMs};
    const current=await automaticRoute(db,owner,env,feature,choice,options);
    const same=async()=>{
      const settings=await readProviderSettings(db);
      if(settings.version!==choice.providerSettings.version||settings.automatic[feature]!==owner||
        !resourceOwner(owner,env,options.actor)||!await checkSettings())changed();
      if(row.entry) {
        const held=await providerKeys(db,env);
        const keys=held.builtinActive?[...held.builtin,...held.entries]:held.entries;
        if(!keys.some(k=>k.id===row.entry.id&&k.type===row.provider))changed();
      }
    };
    if(current.kind!==row.kind||current.sourceId!==row.sourceId||current.provider!==row.provider||
      current.model!==row.model||current.entry?.id!==row.entry?.id)changed();
    await same();
    await claim(db,owner,feature,input,requestId);
    await start();
    if(!resourceOwner(owner,env,options.actor))changed();
    const reason=resourceStopReason(current);
    if(reason)pause(reason);
    let result;
    try {
      result=row.entry?await ask({env,type:row.provider,key:row.entry.key,model:row.model,...input,singleAttempt:true}):
        await runCli(db,owner,env,feature,row,requestId,input);
    }catch(error) {
      if(row.entry)await restAfterAutoFailure(db,feature,row.entry,error).catch(()=>{});
      if(row.entry&&error?.aiUsage)await recordUsage(db,row.entry,error.aiUsage);
      uncertain();
    }
    if(row.entry)await recordUsage(db,row.entry,{model:row.model,input_tokens:result.input_tokens,output_tokens:result.output_tokens});
    await same();
    return result;
  };
}
