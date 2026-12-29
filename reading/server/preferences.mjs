import {notePageChange} from '../../src/page-revision.mjs';
import {mutate,storeFor} from '../../src/storage.mjs';
import {bodyFor,fail,now} from '../../src/security.mjs';
import {json} from './http.mjs';
import {validChange} from '../preferences.mjs';

// 与阅读记录的东京队列隔离。每项只留现值和版本，清空时只剩空值和版本，防止旧设备把它再写回来。
const actor=owner=>'reading-prefs:'+owner;
const rows=(store,who)=>store.all('SELECT key,request_hash AS stamp,response_json FROM idempotency WHERE actor=? ORDER BY key',who);
const unpack=list=>list.map(({key,stamp,response_json})=>({key,stamp,value:JSON.parse(response_json)}));
export async function preferences(request,env,owner){
  const who=actor(owner);
  try{
    if(request.method==='GET')return json({items:unpack(await rows(storeFor(env.DB),who))});
    if(request.method!=='PUT')return json({error:'METHOD'},405);
    const body=await bodyFor(request),changes=body?.changes;
    if(Object.keys(body||{}).length!==1||!Array.isArray(changes)||!changes.length||changes.length>300||
      !changes.every(validChange)||new Set(changes.map(row=>row.key)).size!==changes.length)return json({error:'INVALID_PREFS'},400);
    const outcome=await mutate(env.DB,async store=>{
      notePageChange(store,'reading');
      const list=await rows(store,who),byKey=new Map(list.map(row=>[row.key,row]));
      let writes=0;
      for(const {key,stamp,value,base} of changes){
        const old=byKey.get(key),data=JSON.stringify(value);
        if(old?.stamp===stamp&&old.response_json===data)continue;
        if((old?.stamp||'')!==base)return {replayed:true,conflict:true,items:unpack(list)};
        byKey.set(key,{key,stamp,response_json:data});
        writes++;
        store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)
          ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json,created_at=excluded.created_at`,
          who,key,stamp,data,now());
      }
      if(byKey.size>8000||[...byKey.values()].reduce((n,row)=>n+row.response_json.length,0)>500000)
        throw fail(507,'PREFS_FULL','书房偏好暂时存不下了');
      return {replayed:!writes,items:unpack([...byKey.values()])};
    });
    return json({items:outcome.items},outcome.conflict?409:200);
  }catch(error){return json({error:'PREFS_UNAVAILABLE'},error.status||503);}
}

// 只跟随原有的登录确认核对本次用到的版本，不重读历史。另一台停用、改写、忘记后，旧页面不得发送旧片段。
export async function memoryCurrent(env,owner,header){
  if(!header||header.length>800)return false;
  let refs;
  try{refs=JSON.parse(header);}catch{return false;}
  if(!Array.isArray(refs)||!refs.length||refs.length>4||refs[0]?.[0]!=='tutor')return false;
  for(const item of refs){
    if(!Array.isArray(item)||item.length!==2||typeof item[0]!=='string'||typeof item[1]!=='string')return false;
    if(item[0]!=='tutor'&&!/^memory:[\w-]{8,64}$/u.test(item[0]))return false;
    if(!/^[\w-]{8,64}$/u.test(item[1])&&!(item[0]==='tutor'&&item[1]===''))return false;
  }
  const keys=refs.map(r=>r[0]),placeholders=keys.map(()=>'?').join(',');
  const rows=await storeFor(env.DB).all(`SELECT key,request_hash FROM idempotency WHERE actor=? AND key IN (${placeholders})`,actor(owner),...keys);
  const saved=new Map(rows.map(row=>[row.key,row.request_hash]));
  return refs.every(([key,stamp])=>(saved.get(key)||'')===stamp);
}
