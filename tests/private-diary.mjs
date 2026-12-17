// 合成会话仅供本地日记夹具。归档维护请求仍只带自己的凭证。
import {randomBytes} from 'node:crypto';
import {digest} from '../src/security.mjs';

export async function privateDiary(db,owner) {
  owner ??= (await db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const token=randomBytes(32).toString('hex'),cookie='matrix_session='+token;
  await db.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
    .bind(digest(token),owner,new Date(Date.now()+365*86400000).toISOString()).run();
  const bindings={LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_USER_ID:owner,MEMOS_OWNER_ID:owner,DAILY_NOTES_OWNER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  function request(url,init) {
    const req=new Request(url,init);
    if(!req.headers.has('authorization')&&!new URL(req.url).pathname.startsWith('/api/v1/drive-archive/sync'))
      req.headers.set('Cookie',cookie);
    return req;
  }
  return {bindings,request,cookie};
}
