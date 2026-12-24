// 仅发布时经独审固定一个不可反推的承诺。没有输入配置、环境变量或同步方登记入口。
import {digest,equalSecret,fail,originFor} from './security.mjs';
import {pairArchivedDiary,pairSnapshot} from './diary-archive-pair.mjs';
import {pairingOn} from './recording-links.mjs';
import {transferEnabled} from './mcp-transfer-tools.mjs';
import {audioConfigs,verifyArchivedDiary} from './drive-archive-audio.mjs';
import {internalRequests} from './lib/internal-requests.mjs';
import {diaryOwner} from './site-login.mjs';
import {storeFor,revision} from './storage.mjs';

const reviewedCommitment='c8a411349a21d6196ca29c2e829f977a83c8e1277bc5f3a2661458bd56bc0a2e';
const actor='diary-pair-once';
const denied=()=>fail(403,'PAIR_PROOF_DENIED','本次录音核验未获准或已失效');
const requireProof=ok=>{if(!ok)throw denied();};
const hex=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const only=(value,keys)=>value&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const json=data=>Response.json({data},{headers:{'Cache-Control':'no-store'}});
const sqlNow="unixepoch('subsec')*1000";
export const endpoint='/api/v1/drive-archive/sync/v2';

// 预核逐项锁定根、整条目录链、文件及其完整权限，不接受签名时重新选择目标。
export function pairScope(records){
  requireProof(Array.isArray(records)&&records.length>=7&&records.length<=10);
  return digest(JSON.stringify(records));
}
export function pairTarget(root,dir,parts,scope){
  requireProof(hex(scope));
  return digest(JSON.stringify([root,dir,parts.map(p=>[p.seq,p.name,p.bytes,p.sha256]),scope]));
}
export function pairMessage(origin,grant,payload){
  const {key,id,version,from,until,target,scope}=grant;
  return JSON.stringify(['diary-pair-once-v3','POST',origin+endpoint,[key,id,version,from,until,target,scope],payload]);
}
export const commitment=(origin,grant)=>digest(pairMessage(origin,grant,null));
export function checkGrant(origin,grant,pin){
  requireProof(hex(pin)&&new URL(origin).origin===origin&&origin.startsWith('https://')&&
    only(grant,['key','id','version','from','until','target','scope']));
  const {key,id,version,from,until,target,scope}=grant;
  requireProof(uuid(id)&&Number.isSafeInteger(version)&&version>0&&hex(target)&&hex(scope)&&
    Number.isSafeInteger(from)&&Number.isSafeInteger(until)&&from<until&&until-from<=300000&&
    typeof key==='string'&&/^[A-Za-z0-9_-]{43}$/.test(key)&&Buffer.from(key,'base64url').toString('base64url')===key&&
    equalSecret(pin,commitment(origin,grant)));
}
export async function checkPairSignature(origin,grant,payload,signature){
  requireProof(typeof signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(signature));
  try{
    const pub=await crypto.subtle.importKey('raw',Buffer.from(grant.key,'base64url'),{name:'Ed25519'},false,['verify']);
    requireProof(await crypto.subtle.verify('Ed25519',pub,Buffer.from(signature,'base64url'),
      new TextEncoder().encode(pairMessage(origin,grant,payload))));
  }catch{throw denied();}
}
function evidenceFor(records,end){
  requireProof(Array.isArray(records)&&records.length>=7&&records.length<=10&&
    records.every(r=>only(r,['hash','permissions'])&&hex(r.hash)&&Array.isArray(r.permissions)&&r.permissions.length<=3));
  const evidence=new Map(records.map(r=>[r.hash,r.permissions]));
  requireProof(evidence.size===records.length&&end>Date.now());
  return {evidence,calls:0,denied:0,signal:AbortSignal.timeout(Math.max(0,end-Date.now()))};
}

// 状态只保存承诺、挑战摘要、时间和状态码。无记录可领，100 已开场，202 已领，102 已消耗，200 已提交，410 已撤销。
// 撤销与首次领取竞争同一主键，撤销时没有前置状态也写入终态。保留终态，不靠清理登录限速表过期。
export function onePairHandler(pin){
  return async function pairOnce(db,request,env,body){
    const origin=originFor(env);
    requireProof(pairingOn(env)&&transferEnabled(env)&&request.url===origin+endpoint&&request.method==='POST'&&
      request.headers.get('X-Archive-Audio-Version')==='2'&&!internalRequests.has(request)&&
      !['Origin','Cookie','X-Diary-Delivery'].some(header=>request.headers.has(header))&&
      equalSecret(request.headers.get('authorization'),'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN));
    const {grant,signature,...payload}=body;
    checkGrant(origin,grant,pin);
    const {action,nonce,end,records}=payload;
    const stamp=new Date().toISOString();
    // 原核准方只能主动关闭这份承诺，不能选一把公钥或自行激活。到期后仍可关闭。
    if(action==='diary-pair-revoke'){
      requireProof(only(body,['grant','action']));
      const result=await db.prepare(`INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at)
        VALUES(?,?,?,'null',410,?) ON CONFLICT(actor,key) DO UPDATE SET status=410,request_hash=excluded.request_hash
        WHERE status IN (100,202,102)`).bind(actor,pin,pin,stamp).run();
      return json({closed:result.meta?.changes===1});
    }
    const active=()=>requireProof(grant.from<=Date.now()&&Date.now()<grant.until);
    active();
    const owner=await diaryOwner(db,env),root=audioConfigs(env).get('haoduoyu')?.haoduoyu;
    requireProof(root);
    const check=snapshot=>requireProof(!snapshot.folder&&snapshot.parts.length===3&&
      pairTarget(root,snapshot.dir,snapshot.parts,grant.scope)===grant.target);
    const current=async()=>{
      const before=await revision(db);
      const snapshot=await pairSnapshot(storeFor(db),env,owner,grant.id,grant.version);
      requireProof(await revision(db)===before);
      if(!snapshot.folder)check(snapshot);
      return snapshot;
    };
    const marker=()=>db.prepare('SELECT status FROM matrix_idempotency WHERE actor=? AND key=?').bind(actor,pin).first();
    if(action==='diary-pair-state'){
      requireProof(only(body,['grant','action']));
      const snapshot=await current(),row=await marker();
      return json({state:snapshot.folder?'linked':row?'closed':'pending'});
    }
    requireProof(pairScope(records)===grant.scope);
    const hash=(value,deadline)=>digest(JSON.stringify([owner,root,value,deadline,digest(env.DRIVE_ARCHIVE_SYNC_TOKEN),records]));
    // 通过原核准通道回查刚才的挑战。已有签名只对完整的开场请求有效，不允许更换对象或名单。
    if(action==='diary-pair-verify'){
      requireProof(only(payload,['action','nonce','end','records'])&&uuid(nonce)&&Number.isSafeInteger(end)&&
        end<=grant.until&&Date.now()<end);
      await checkPairSignature(origin,grant,{action:'diary-pair-challenge',records},signature);
      requireProof(await db.prepare(`SELECT 1 FROM matrix_idempotency WHERE actor=? AND key=? AND status=202
        AND request_hash=? AND ?>${sqlNow}`).bind(actor,pin,hash(nonce,end),end).first());
      return json({verified:digest(JSON.stringify([signature,nonce,end]))});
    }
    await checkPairSignature(origin,grant,payload,signature);
    if(action==='diary-pair-challenge'){
      requireProof(only(payload,['action','records'])&&!await marker());
      const snapshot=await current();
      check(snapshot);
      // 只读预核与 state 已结束。已验证的签名开场只能使用一次，包括全通、未知、失败和回包丢失。
      const scope=evidenceFor(records,Math.min(grant.until,Date.now()+30000));
      const reserved=await db.prepare(`INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at)
        SELECT ?,?,?,'null',100,? WHERE ?>${sqlNow} ON CONFLICT(actor,key) DO NOTHING`)
        .bind(actor,pin,pin,stamp,grant.until).run();
      requireProof(reserved.meta?.changes===1);
      await verifyArchivedDiary(env,snapshot.dir,snapshot.parts,undefined,undefined,scope);
      active();
      if(!scope.denied)return json({state:'direct'});
      const nonce=crypto.randomUUID(),end=Math.min(Date.now()+60000,grant.until);
      const issued=await db.prepare(`UPDATE matrix_idempotency SET status=202,request_hash=?
        WHERE actor=? AND key=? AND status=100 AND ?>${sqlNow}`)
        .bind(hash(nonce,end),actor,pin,end).run();
      requireProof(issued.meta?.changes===1);
      return json({nonce,end,request:digest(signature),denied:scope.denied});
    }
    requireProof(action==='diary-pair-confirm'&&only(payload,['action','nonce','end','records'])&&
      uuid(nonce)&&Number.isSafeInteger(end)&&end<=grant.until&&Date.now()<end);
    const scope=evidenceFor(records,end),claim=hash(nonce,end);
    const match='actor=? AND key=? AND request_hash=?';
    const used=await db.prepare(`UPDATE matrix_idempotency SET status=102 WHERE ${match} AND status=202 AND ?>${sqlNow}`)
      .bind(actor,pin,claim,end).run();
    requireProof(used.meta?.changes===1);
    const once={scope,check,async finish(store){
      requireProof(Date.now()<end&&owner===await diaryOwner(db,env));
      store.queue(`UPDATE matrix_control SET auth_guard=CASE WHEN EXISTS(SELECT 1 FROM matrix_idempotency
        WHERE ${match} AND status=102 AND ?>${sqlNow}) THEN 1 ELSE 0 END WHERE id=1`,actor,pin,claim,end);
      store.queue(`UPDATE matrix_idempotency SET status=200 WHERE ${match} AND status=102`,actor,pin,claim);
      store.expectChange();
    }};
    const result=await pairArchivedDiary(db,env,owner,{id:grant.id,version:grant.version,once});
    requireProof(result.replayed===false);
    return json({written:1});
  };
}
export const pairOnce=onePairHandler(reviewedCommitment);
