import {answerError as failure,checkedFetch,lostContact,turnedDown} from './ai-keys.mjs';
import {DEFAULT_CLAUDE_MODEL} from './ai-provider-settings.mjs';

export const isClaudeModel=model=>typeof model==='string'&&/^claude-/i.test(model);
export const CLAUDE_MODELS=Object.freeze([DEFAULT_CLAUDE_MODEL,'claude-sonnet-5-6','claude-haiku-5-5','claude-fable-5-2']);
const BASE='https://api.anthropic.com/v1/';
export const claudeHeaders=key=>({'x-api-key':key,'anthropic-version':'2026-10-21','content-type':'application/json'});
export const claudeModelsUrl=limit=>BASE+'models?limit='+limit;
// 这些模型默认会先想一想，想的字也算在 max_tokens 里：别家够用的上限在这里会把答案截断。
const room=maxTokens=>Math.max(4096,maxTokens*2);

/** 一次 Messages 请求，回答的形状和 askOpenAi 一样。 */
export async function askClaude({env,key,model,effort,system,user,maxTokens,timeoutMs=150000,singleAttempt=false}) {
  const fetcher=typeof env.REVIEW_AI_FETCH==='function'?env.REVIEW_AI_FETCH:fetch,signal=AbortSignal.timeout(timeoutMs);
  const send=withEffort=>checkedFetch(fetcher,BASE+'messages',{method:'POST',headers:claudeHeaders(key),signal,
    body:JSON.stringify({model,max_tokens:room(maxTokens),system,messages:[{role:'user',content:user}],
      ...(withEffort?{output_config:{effort:effort||'low'}}:{})})});
  let response,data,effortIgnored=false;
  try {
    response=await send(true);
    // 不认识的模型可能不收强度：这次请求被拒绝、没有生成，去掉强度再发一次。
    if(!singleAttempt&&response.status===400&&!CLAUDE_MODELS.includes(model)) {
      await response.body?.cancel?.().catch(()=>{});response=await send(false);effortIgnored=response.ok;
    }
  }catch(error) {
    if(error?.status||error?.aiRetry)throw error;
    throw lostContact('等待 Claude 超时或连接中断，没有保存结果');
  }
  if(!response.ok) {
    await response.body?.cancel?.().catch(()=>{});
    throw failure('REVIEW_AI_FAILED',[400,404].includes(response.status)?'Claude 模型不可用或不接受这次请求，请在设置里换一个模型':
      'Claude 没有完成这次请求（HTTP '+response.status+'）',{aiNext:true,...turnedDown(response.status)});
  }
  try{data=await response.json();}
  catch(error) {
    if(['TimeoutError','AbortError'].includes(error?.name))throw lostContact('等待 Claude 超时，没有保存结果');
    throw failure('REVIEW_AI_FAILED','Claude 返回内容无法读取',{aiUsage:{model}});
  }
  const input_tokens=Number(data?.usage?.input_tokens)||null,output_tokens=Number(data?.usage?.output_tokens)||null;
  // 没用上的回答也花了 token，一起记账。
  const unusable=(code,message,extra)=>failure(code,message,{aiUsage:{model,input_tokens,output_tokens},...extra});
  if(signal.aborted)throw unusable('REVIEW_AI_FAILED','等待 Claude 正文超时，未采用迟到结果');
  if(data?.stop_reason==='refusal')throw unusable('REVIEW_AI_REFUSED','Claude 没有回答这次内容',{aiNext:true,reason:'refused'});
  if(data?.stop_reason==='max_tokens')throw unusable('REVIEW_AI_INCOMPLETE',['medium','high'].includes(effort)?'输出被截断：请把强度调低一档后重试':'内容太长，输出被截断，请分段或换一个模型');
  const blocks=Array.isArray(data?.content)?data.content:[];
  const text=blocks.filter(block=>block?.type==='text'&&typeof block.text==='string').map(block=>block.text).join('').trim();
  if(!text||text.includes(key))throw unusable('REVIEW_AI_FAILED','Claude 没有返回可用内容');
  return {text,effortIgnored,input_tokens,output_tokens};
}
