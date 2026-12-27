import {providerSettingsId} from './ai-provider-settings.mjs';
import {statement} from './storage.mjs';
import {fail} from './security.mjs';

// 业务身份可能是 public。只认这一请求通过网站登录时的会话，不能用同账号的其他登录代替。
export function aiRunGuard(db,env,actor,settings) {
  const session=env.aiLoginSession??(actor?.kind==='session'&&actor.tokenHash?
    {hash:actor.tokenHash,userId:actor.id}:null);
  const conditions=[],args=[];
  if(session) {
    conditions.push(`EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND user_id=?
    AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
    args.push(session.hash,session.userId);
  }
  // 同一条语句核对登录、手动/自动设置版本和功能设置。保存时复用，避免检查后又发生切换。
  if(settings?.manual) {
    // 手动回答已付费。只比当前功能，不让上限、字幕及其他功能的改动作废这次结果。
    const {feature,route,model,effort}=settings.manual;
    const path='$.features.'+feature;
    conditions.push(`NOT EXISTS(SELECT 1 FROM audit WHERE id=? AND (
        json_extract(detail_json,?) IS NOT NULL OR json_extract(detail_json,?) IS NOT ?))`,
      `COALESCE((SELECT json_array(COALESCE(json_extract(detail_json,?),''),COALESCE(json_extract(detail_json,?),''))
        FROM audit WHERE entity_id=? AND actor=? ORDER BY created_at DESC LIMIT 1),'["",""]')=?`);
    args.push(providerSettingsId,'$.automatic.'+feature,'$.routes.'+feature,route?JSON.stringify(route):null,
      path+'.model',path+'.effort',settings.entity,settings.actor,JSON.stringify([model,effort]));
  }else if(settings) {
    conditions.push(`COALESCE((SELECT json_extract(detail_json,'$.version') FROM audit WHERE id=?),0)=?`,
      `(SELECT max(created_at) FROM audit WHERE entity_id=? AND actor=?) IS ?`);
    args.push(providerSettingsId,settings.version,settings.entity,settings.actor,settings.at);
  }
  const where=conditions.join(' AND ')||'1';
  const changed=()=>fail(409,'AI_AUTO_CHANGED','登录或 AI 设置已变化，已停止后续调用，未采用旧结果');
  const check=async()=>{
    if(conditions.length&&!await statement(db,'SELECT 1 AS active WHERE '+where,...args).first())changed();
  };
  return {where,args,check,changed};
}
