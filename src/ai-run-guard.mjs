import {statement} from './storage.mjs';
import {fail} from './security.mjs';

// 业务身份可能是 public。只认这一请求通过网站登录时的会话，不能用同账号的其他登录代替。
export function aiRunGuard(db,env,actor) {
  const session=env.aiLoginSession??(actor?.kind==='session'&&actor.tokenHash?
    {hash:actor.tokenHash,userId:actor.id}:null);
  const where=session?`EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND user_id=?
    AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))`:'1';
  const args=session?[session.hash,session.userId]:[];
  const changed=()=>fail(409,'AI_AUTO_CHANGED','登录或 AI 设置已变化，已停止后续调用，未采用旧结果');
  const check=async()=>{
    if(session&&!await statement(db,'SELECT 1 AS active WHERE '+where,...args).first())changed();
  };
  return {where,args,check,changed};
}
