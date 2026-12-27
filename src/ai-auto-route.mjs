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

// 业务入口可给同一动作的不同提示词传同一个 actionKey。摘要不含来源，换钥匙、换 CLI 也不能重投。
// 短锁只限于尚未开始投递的预占和有明确结果的调用。开始投递后就算进程中断，也必须保留未决状态。
async function claim(db,owner,feature,{system,user},requestId,actionKey) {
  const task=typeof actionKey==='string'&&actionKey?[owner,feature,actionKey]:[owner,feature,system,user];
  const id='ai-auto:'+digest(JSON.stringify(task)),now=Date.now();
  const result=await statement(db,`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at
    WHERE json_extract(matrix_audit.detail_json,'$.state')='unsent' OR (matrix_audit.created_at<? AND (
      json_extract(matrix_audit.detail_json,'$.state') IN ('reserved','completed')
      OR (json_extract(matrix_audit.detail_json,'$.state') IS NULL AND EXISTS (
        SELECT 1 FROM audit AS run WHERE run.actor=? AND run.action='review-ai.run' AND json_valid(run.detail_json)
          AND json_extract(run.detail_json,'$.id')=json_extract(matrix_audit.detail_json,'$.requestId')
          AND json_extract(run.detail_json,'$.phase')='finished' AND json_extract(run.detail_json,'$.status')='succeeded'))))`,
    id,'ai-settings','ai-auto.claim',id,JSON.stringify({requestId,state:'reserved'}),new Date(now).toISOString(),
    new Date(now-5*60000).toISOString(),'review-ai:'+owner).run();
  if(result.meta?.changes!==1)fail(409,'AI_AUTO_DUPLICATE','这条内容刚处理过或上次结果还未确认，为避免重复没有再发送');
  return async state=>{
    const saved=await statement(db,`UPDATE audit SET detail_json=?,created_at=? WHERE id=? AND action='ai-auto.claim'
      AND json_extract(detail_json,'$.requestId')=?`,JSON.stringify({requestId,state}),new Date().toISOString(),id,requestId).run();
    if(saved.meta?.changes!==1)changed();
  };
}

const matches=(row,current)=>current.kind===row.kind&&current.sourceId===row.sourceId&&current.provider===row.provider&&
  current.model===row.model&&current.entry?.id===row.entry?.id&&current.generation===row.generation;

// 发出前按现在的额度和顺序再选一次，只许原来源。收到后只核对该来源，不能因为这次合法用完了余额而作废。
async function recheck({db,owner,env,feature,choice,options,checkSettings},row,input,received=false) {
  const {actor}=options;
  let current;
  if(received) {
    const held=await providerKeys(db,env);
    const rows=await readResources(db,owner,env,held,new Map(),actor);
    current=rows.find(item=>matches(row,item));
    if(!current||!current.features.includes(feature)||current.checkedAt<row.checkedAt)changed();
  }else {
    current=await automaticRoute(db,owner,env,feature,choice,options);
    if(!matches(row,current)||current.checkedAt<row.checkedAt)changed();
  }
  // 查询凭据期间也可能有变更，不能沿用请求开始时的设置、登录或钥匙。
  if(row.entry) {
    const held=await providerKeys(db,env);
    const keys=held.builtinActive?[...held.builtin,...held.entries]:held.entries;
    if(!keys.some(k=>k.id===row.entry.id&&k.type===row.provider))changed();
  }
  if(actor?.kind==='session'&&actor.tokenHash&&!await statement(db,
    'SELECT 1 AS active FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?',actor.tokenHash,owner,new Date().toISOString()).first())changed();
  if(!await checkSettings())changed();
  const settings=await readProviderSettings(db);
  if(settings.version!==choice.providerSettings.version||settings.automatic[feature]!==owner||
    JSON.stringify(settings.routes[feature])!==JSON.stringify(choice.providerSettings.routes[feature])||!resourceOwner(owner,env,actor))changed();
  const reason=resourceStopReason(current,Date.now(),{received,input});
  if(reason)received?changed():pause(reason);
  return current;
}

async function runCli(db,owner,env,feature,row,requestId,input,onSend) {
  const {provider,sourceId,model}=row,bridge=aiResourceBridge(db,owner,env);
  if(typeof bridge?.run!=='function')changed();
  let timer;
  try {
    const timeout=new Promise((_,reject)=>{timer=setTimeout(reject,input.timeoutMs);});
    onSend();
    const reply=await Promise.race([bridge.run({owner,sourceId,provider,feature,model,requestId,...input}),timeout]);
    if(reply?.owner!==owner||reply.sourceId!==sourceId||reply.model!==model||reply.requestId!==requestId||
      typeof reply.text!=='string'||!reply.text.trim())uncertain();
    return {text:reply.text.trim()};
  }finally{clearTimeout(timer);}
}

// 只投一次。包括服务商拒绝强度、超时、结果不明，都不重新投递或改发别家。
export function automaticSender(context) {
  const {db,owner,env,feature,options,row,requestId,ask,start}=context;
  let used=false;
  return async ({system,user,maxTokens,effort,timeoutMs})=>{
    if(used)uncertain();
    used=true;
    const input={system,user,maxTokens,effort,timeoutMs};
    let current=await recheck(context,row,input);
    const mark=await claim(db,owner,feature,input,requestId,options.actionKey);
    let result,sent=false;
    const onSend=()=>{sent=true;};
    try {
      await start();
      await mark('pending');
      current=await recheck(context,current,input);
      result=row.entry?await ask({env,type:row.provider,key:row.entry.key,model:row.model,...input,singleAttempt:true,beforeSend:onSend}):
        await runCli(db,owner,env,feature,row,requestId,input,onSend);
    }catch(error) {
      if(!sent) {
        await mark('unsent').catch(()=>{});
        throw Object.assign(error instanceof Error?error:new Error('未发出请求'),{aiNotSent:true});
      }
      await restAfterAutoFailure(db,feature,row,error).catch(()=>{});
      if(row.entry&&error?.aiUsage)await recordUsage(db,row.entry,error.aiUsage);
      uncertain();
    }
    if(row.entry)await recordUsage(db,row.entry,{model:row.model,input_tokens:result.input_tokens,output_tokens:result.output_tokens});
    await recheck(context,current,input,true);
    await mark('completed');
    return result;
  };
}
