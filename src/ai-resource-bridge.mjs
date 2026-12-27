import {reportedCli} from './ai-cli-status.mjs';
// 未核实赠额或订阅费用保障时，仅展示已验签的直聊报到，不把连通状态当作自动使用的凭据。
// list({owner,keys:[{provider,keyId}]}) 只收当前启用的钥匙编号，不收钥匙、提示词或任务内容。
// 每项对应授权给本人的一个来源和模型，checkedAt、expiresAt 为毫秒。hardLimit 必须表示服务商在超额时
// 会拒绝请求，noExtraCharge 必须同时排除充值、付费余额及超额扣款。API 的 remainingUsd 只算赠额。
// run({owner,sourceId,provider,model,feature,requestId,system,user,maxTokens,effort,timeoutMs}) 仅供 CLI，
// 执行前再次核准该身份和订阅，按 requestId 去重，不开工具、不投聊天。回 {owner,sourceId,requestId,model,text}。
export function aiResourceBridge(db,owner,env) {
  return env.aiResourceBridge??reportedCli(db,owner,env);
}
