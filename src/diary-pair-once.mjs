// 独立核验端签名证明它刚刚用完整权限清单核对过，不是 Google 签名。
// 网站端只认预先单独批准的一条、一个版本、一份对象清单和一把临时公钥。同步方无权登记或更新它们。
import {digest,equalSecret,fail,originFor} from './security.mjs';
import {pairArchivedDiary} from './diary-archive-pair.mjs';
import {pairingOn} from './recording-links.mjs';
import {transferEnabled} from './mcp-transfer-tools.mjs';
import {audioConfigs} from './drive-archive-audio.mjs';
import {internalRequests} from './lib/internal-requests.mjs';
import {diaryOwner} from './site-login.mjs';

const denied=()=>fail(403,'PAIR_PROOF_DENIED','本次录音核验未获准或已失效');
const requireProof=ok=>{if(!ok)throw denied();};
const hex=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const only=(value,keys)=>value&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const json=data=>Response.json({data},{headers:{'Cache-Control':'no-store'}});
const encode=value=>JSON.stringify(value);
const sqlNow="unixepoch('subsec')*1000";
const endpoint='/api/v1/drive-archive/sync/v2';

export function pairTarget(root,dir,parts,records){
  return digest(encode([root,dir,parts.map(p=>[p.seq,p.name,p.bytes,p.sha256]),records]));
}
export function pairMessage(origin,grant,payload){
  const {key,id,version,from,until,target}=grant;
  return encode(['diary-pair-once-v1','POST',origin+endpoint,[key,id,version,from,until,target],payload]);
}
async function verified(request,env,body){
  const origin=originFor(env);
  requireProof(pairingOn(env)&&transferEnabled(env)&&request.url===origin+endpoint&&origin.startsWith('https://')&&
    !internalRequests.has(request)&&!request.headers.has('Origin')&&!request.headers.has('Cookie')&&
    !request.headers.has('X-Diary-Delivery')&&request.method==='POST'&&
    equalSecret(request.headers.get('authorization'),'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN));
  let grant;
  try{grant=JSON.parse(env.DIARY_PAIR_ONCE);}catch{throw denied();}
  requireProof(only(grant,['key','id','version','from','until','target']));
  const {key,id,version,from,until,target}=grant;
  requireProof(uuid(id)&&Number.isSafeInteger(version)&&version>0&&hex(target)&&
    Number.isSafeInteger(from)&&Number.isSafeInteger(until)&&from<=Date.now()&&Date.now()<until&&until-from<=300000&&
    typeof key==='string'&&/^[A-Za-z0-9_-]{43}$/.test(key));
  const {signature,...payload}=body;
  requireProof(typeof signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(signature));
  try{
    const pub=await crypto.subtle.importKey('raw',Buffer.from(key,'base64url'),{name:'Ed25519'},false,['verify']);
    requireProof(await crypto.subtle.verify('Ed25519',pub,Buffer.from(signature,'base64url'),
      new TextEncoder().encode(pairMessage(origin,grant,payload))));
  }catch{throw denied();}
  return {grant,payload,origin};
}

// 复用签名搬运的短期防重放表。0 等待回签，1 已使用，2 已提交。外部核对失败也不退回 0。
// 同一授权最多发一个挑战。提交事务再验一次到期、消耗状态和撤销，拿不到这行就整批回滚。
export async function pairOnce(db,request,env,body){
  const {grant,payload,origin}=await verified(request,env,body);
  const owner=await diaryOwner(db,env),root=audioConfigs(env).get('haoduoyu')?.haoduoyu;
  requireProof(root);
  const prefix='pair-once:'+digest(pairMessage(origin,grant,null))+':';
  const bucket=(nonce,end)=>prefix+digest(encode([owner,root,nonce,end,digest(env.DRIVE_ARCHIVE_SYNC_TOKEN)]));
  if(payload.action==='diary-pair-challenge'){
    requireProof(only(payload,['action']));
    const nonce=crypto.randomUUID(),end=Math.min(Date.now()+60000,grant.until);
    const issued=await db.prepare(`INSERT INTO matrix_login_attempts(bucket,attempts,window_start)
      SELECT ?,0,? WHERE ?>${sqlNow} AND NOT EXISTS(SELECT 1 FROM matrix_login_attempts WHERE bucket GLOB ?)`)
      .bind(bucket(nonce,end),end,end,prefix+'*').run();
    requireProof(issued.meta?.changes===1);
    return json({nonce,end});
  }
  const {nonce,end,records}=payload;
  requireProof(payload.action==='diary-pair-confirm'&&only(payload,['action','nonce','end','records'])&&
    uuid(nonce)&&Number.isSafeInteger(end)&&end<=grant.until&&Date.now()<end&&
    Array.isArray(records)&&records.length>=5&&records.length<=29&&
    records.every(r=>only(r,['hash','permissions'])&&hex(r.hash)&&Array.isArray(r.permissions)));
  const evidence=new Map(records.map(r=>[r.hash,r.permissions]));
  requireProof(evidence.size===records.length);
  const key=bucket(nonce,end);
  const used=await db.prepare(`UPDATE matrix_login_attempts SET attempts=1 WHERE bucket=? AND attempts=0
    AND window_start=? AND window_start>${sqlNow}`).bind(key,end).run();
  requireProof(used.meta?.changes===1);
  const once={evidence,check(snapshot){
    requireProof(!snapshot.folder&&pairTarget(root,snapshot.dir,snapshot.parts,records)===grant.target);
  },async finish(store){
    requireProof(Date.now()<end&&owner===await diaryOwner(db,env));
    store.queue(`UPDATE matrix_control SET auth_guard=CASE WHEN EXISTS(SELECT 1 FROM matrix_login_attempts
      WHERE bucket=? AND attempts=1 AND window_start=? AND window_start>${sqlNow}) THEN 1 ELSE 0 END WHERE id=1`,key,end);
    store.queue('UPDATE matrix_login_attempts SET attempts=2 WHERE bucket=? AND attempts=1',key);
    store.expectChange();
  }};
  await pairArchivedDiary(db,env,owner,{id:grant.id,version:grant.version,once});
  return json({written:1});
}
