import {bodyFor,now} from '../../src/security.mjs';
import {mutate} from '../../src/storage.mjs';
import {json} from './http.mjs';

const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const valid=row=>row===null||Array.isArray(row)&&row.length<=6&&row.every(item=>
  item&&Object.keys(item).length===2&&typeof item.kind==='string'&&/^[译音解拓引理思]$/u.test(item.kind)&&
  typeof item.text==='string'&&item.text.length>0&&item.text.length<=1600);

// 一句一个位置。短租约避免两台设备同时生成，清章后迟到的答案也不能重新写入。
export async function guide(request,env,owner){
  if(request.method!=='PUT')return json({error:'METHOD'},405);
  const {chapter,action,keys,token,rows}=await bodyFor(request);
  if(!hash(chapter)||!['read','claim','replace','finish','clear'].includes(action)||
    action!=='clear'&&(!Array.isArray(keys)||!keys.length||keys.length>16||!keys.every(hash)||new Set(keys).size!==keys.length)||
    action==='finish'&&(!Array.isArray(rows)||rows.length!==keys.length||!rows.every(valid)||typeof token!=='string'||!/^[\da-f-]{36}$/.test(token)))
    return json({error:'INVALID_GUIDE'},400);
  const actor='reading-guide:'+owner+':'+chapter;
  const result=await mutate(env.DB,async store=>{
    if(action==='clear'){
      store.queue('DELETE FROM idempotency WHERE actor=?',actor);
      return {ok:true};
    }
    const control=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?','reading-prefs:'+owner,'deskControls');
    if(control&&JSON.parse(control.response_json)?.guide===false)return {disabled:true,replayed:true};
    if(action==='finish'){
      const owned=await store.get('SELECT count(*) AS n FROM idempotency WHERE actor=? AND status=202 AND request_hash=? AND key IN ('+keys.map(()=>'?').join(',')+')',actor,token,...keys);
      if(owned.n!==keys.length)return {stale:true,replayed:true};
      keys.forEach((key,i)=>{
        if(rows[i]===null){
          store.queue("DELETE FROM idempotency WHERE actor=? AND key=? AND request_hash=? AND status=202 AND response_json='null'",actor,key,token);
          store.queue('UPDATE idempotency SET status=200 WHERE actor=? AND key=? AND request_hash=? AND status=202',actor,key,token);
        }
        else store.queue('UPDATE idempotency SET response_json=?,status=200 WHERE actor=? AND key=? AND request_hash=? AND status=202',
          JSON.stringify(rows[i]),actor,key,token);
      });
      return {ok:true};
    }
    const saved=await store.all('SELECT key,response_json,status,created_at FROM idempotency WHERE actor=? AND key IN ('+keys.map(()=>'?').join(',')+')',actor,...keys);
    const hits=keys.map(key=>JSON.parse(saved.find(r=>r.key===key)?.response_json||'null'));
    const busy=saved.some(r=>r.status===202&&Date.parse(r.created_at)>Date.now()-55000);
    if(action==='read'||action!=='replace'&&hits.some(Boolean)||busy)return {hits:action==='replace'?[]:hits,busy,replayed:true};
    const lease=crypto.randomUUID();
    for(const key of keys)store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,'null',202,?)
      ON CONFLICT(actor,key) DO UPDATE SET status=202,request_hash=excluded.request_hash,created_at=excluded.created_at`,actor,key,lease,now());
    return {token:lease};
  });
  return json(result);
}
