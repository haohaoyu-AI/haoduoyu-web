// 上次打开时核实过的身份、账号列表和日记开关。下次打开先按它把页面画出来，再去网站核实。
// 只存名字和编号，不存任何凭证；核实之前，写入和别的页面的读取都先等着（core/api.mjs）。
import {storage} from './storage.mjs';

const KEY = 'haoduoyu.session.v1';
// 网站要登录以后（2026-12-17）：登录后核实的和公开时期的不算同一个身份。
export const sameIdentity = (a, b) => Boolean(a && b) && a.id === b.id && (a.publicBusiness === true) === (b.publicBusiness === true) &&
  (a.login === true) === (b.login === true) && a.recordingScope === b.recordingScope;

export function savedSession() {
  try {
    const row = JSON.parse(storage.get(KEY));
    if (typeof row?.me?.id !== 'string' || typeof row.me.username !== 'string' || !Array.isArray(row.accounts)) return null;
    return {...row, diaryPage:row.diaryPage === true};
  } catch { return null; }
}
export function rememberSession(me, change) {
  if (!me?.id) return;
  const old = savedSession(), {id, username} = me;
  const kept = sameIdentity(old?.me, me) ? old : {accounts:[]};
  storage.set(KEY, JSON.stringify({...kept, me:{id, username, ...(me.publicBusiness === true ? {publicBusiness:true} : {}),
    ...(me.login === true ? {login:true} : {}),
    ...(me.login === true && /^[a-f0-9]{64}$/.test(me.recordingScope || '') ? {recordingScope:me.recordingScope} : {})}, ...change}));
}
export function forgetSession() {
  storage.set(KEY, '');
}
