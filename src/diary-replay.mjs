// 东京每天接回新录的日记回听。独立钥匙 service:replay，只有这两个入口，看不到备份、转写和别的录音。
// GET  /diary-replay      只列生效时刻以后新录、已归档、还没接上的普通口述日记，给核对云盘用的清单，不给正文。
// POST /diary-replay/:id  东京核完云盘后交回编号。版本、未删、未撤、未绑、分段摘要和写入在同一笔事务里。
import {bodyFor,digest,fail,stable} from './security.mjs';
import {mutate,consistentRead} from './storage.mjs';
import {pairSnapshot,transferCheck as check,writeArchivedPair} from './diary-archive-pair.mjs';
import {pairingOn} from './recording-links.mjs';
import {audioConfigs,verifyArchivedDiary} from './drive-archive-audio.mjs';
import {audioFiles} from './ai-transcribe.mjs';
import {syncItem} from './recordings.mjs';
import {beijingDay,shift} from './lib/time.mjs';
import {driveId,roots} from '../shared/drive-archive.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const receipts='diary-replay-v1';
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const seal=v=>digest(JSON.stringify(stable(v)));
const same=(v,names)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===names;
const page=4;
// 起点由站端私有配置确定。两端必须独立认定同一个主人、录音根目录和起点。
function policy(request,env,owner){
  const after=Date.parse(env.DIARY_REPLAY_AFTER??''),root=audioConfigs(env).get('haoduoyu')?.haoduoyu;
  if(!pairingOn(env)||!root||!Number.isSafeInteger(after)||after<=0||after>Date.now()||
     new Date(after).toISOString()!==env.DIARY_REPLAY_AFTER)throw fail(404,'NOT_FOUND','接口不存在');
  const scope=seal([owner,root,after]);
  if(request.headers.get('X-Replay-Scope')!==scope)throw fail(403,'FORBIDDEN','回听范围不符');
  return {owner,after,scope};
}
// 云盘上文字文件和说明应有的大小和摘要。只给摘要，不给内容。
function texts(row,parts) {
  const {bundle}=syncItem(row,[]),home=row.drive_path.slice(roots.haoduoyu.length+1)+'/';
  const files=parts.map(p=>({path:home+p.name,sha256:p.sha256,size:p.bytes,role:'audio'})),out=[];
  const add=(name,body,role)=>{
    const one={name,bytes:Buffer.byteLength(body),sha256:digest(body)};
    out.push(one);if(role)files.push({path:home+name,sha256:one.sha256,size:one.bytes,role});
  };
  if(bundle.transcript_md)add('语音转文字.md',bundle.transcript_md,'transcript');
  if(bundle.organize_md)add('AI整理.md',bundle.organize_md,'ai');
  add('本条说明.md','# 本条说明\n\n```json\n'+JSON.stringify({...bundle.description,files},null,2)+'\n```\n');
  return out;
}

async function active(store,actor){
  if(!await store.get("SELECT 1 FROM api_keys WHERE id=? AND token_hash=? AND account_ids_json='[]' AND permissions_json=? AND revoked_at IS NULL",
    actor.id,actor.tokenHash,actor.permissionsJson))throw fail(401,'UNAUTHORIZED','授权失效');
}
async function candidate(store,env,{owner,after},id,version){
  const now=await pairSnapshot(store,env,owner,id,version),r=now.row;
  check(!now.folder&&uuid.test(id)&&r.user_id===owner&&['app','web'].includes(r.source)&&
    [r.started_at,r.created_at,r.updated_at].every(t=>Number.isSafeInteger(t)&&t>after&&t<=Date.now())&&
    r.business_day>=beijingDay(after)&&['manual','recording'].includes(r.day_basis)&&
    r.business_day===shift(beijingDay(r.started_at),r.day_basis==='manual'?-1:0)&&
    r.updated_at>=r.created_at&&Object.hasOwn(audioFiles,r.audio_type)&&
    r.error===null&&r.note_entry_id===null&&Number.isSafeInteger(r.duration_ms)&&r.duration_ms>0&&
    Number.isSafeInteger(r.version)&&r.version>=1&&syncItem(r,[]).bundle.dir===now.dir&&
    new Set(now.parts.map(p=>p.sha256)).size===now.parts.length);
  // 连找回后的空回执也不接。已有目录、同路径多条、重复文件另由归档事务拦住。
  check(!await store.get(`SELECT 1 FROM idempotency WHERE actor='recording-archive-site' AND key=?
    UNION ALL SELECT 1 FROM idempotency WHERE actor='recording-archive-folder' AND request_hash=?
    UNION ALL SELECT 1 FROM matrix_recordings WHERE drive_path=? AND id<>?
    UNION ALL SELECT 1 FROM matrix_recording_lectures WHERE recording_id=?
    UNION ALL SELECT 1 FROM matrix_recording_segments WHERE recording_id=? AND (error IS NOT NULL OR transcript IS NULL)
    LIMIT 1`,digest('recording:'+id),digest('recording:'+id),now.dir,id,id,id));
  return {now,item:{id,version:r.version,dir:now.dir,parts:now.parts,texts:texts(r,now.parts)}};
}

async function list(store,env,p,afterId){
  check(!afterId||uuid.test(afterId));
  const rows=await store.all(`SELECT id,version FROM matrix_recordings WHERE user_id=? AND id>? AND business_day>=?
    AND mode='diary' AND source IN ('app','web') AND status='done' AND deleted_at IS NULL
    AND drive_state='done' AND audio_store='drive' AND started_at>? AND created_at>?
    ORDER BY id LIMIT ?`,p.owner,afterId,beijingDay(p.after),p.after,p.after,page+1);
  const items=[],restricted=[],blocked=[];
  for(const {id,version} of rows.slice(0,page)){
    if(await store.get("SELECT 1 FROM idempotency WHERE actor='recording-archive-site' AND key=?",digest('recording:'+id)))continue;
    try{items.push((await candidate(store,env,p,id,version)).item);}
    catch(e){
      if(e.code!=='DIARY_AUDIO_RESTRICTED'&&e.code!=='DIARY_TRANSFER_CONFLICT')throw e;
      (e.status===403?restricted:blocked).push(seal([p.scope,id,version,e.code]));
    }
  }
  return {items,restricted,blocked,next:rows.length>page?rows[page-1].id:null};
}

function evidence(records,count){
  check(Array.isArray(records)&&records.length===count&&count<=29&&records.every(r=>
    same(r,'hash,permissions')&&hash(r.hash)&&Array.isArray(r.permissions)&&r.permissions.length>=1&&r.permissions.length<=3));
  const map=new Map(records.map(r=>[r.hash,r.permissions]));
  check(map.size===count);
  return map;
}

export async function handleDiaryReplay(db,request,route,env,{userId,actor}){
  const p=policy(request,env,userId),query=new URL(request.url).searchParams;
  // 回执只表明同一请求曾经提交过。之后撤下或删除，回查也绝不重新授权。
  async function committed(store,key){
    check(hash(key));
    return !!await store.get("SELECT 1 FROM idempotency WHERE actor=? AND key=? AND request_hash=? AND status=200",receipts,key,p.scope);
  }
  if(route==='/diary-replay'){
    check(query.size===0||query.size===1&&(query.has('after')||query.has('receipt')));
    return json(await consistentRead(db,async store=>{
      await active(store,actor);
      if(query.has('receipt'))return {committed:await committed(store,query.get('receipt'))};
      return list(store,env,p,query.get('after')??'');
    }));
  }
  const id=route.slice('/diary-replay/'.length),body=await bodyFor(request);
  const {version,folder,manifest,records}=body;
  check(!query.size&&uuid.test(id)&&same(body,'folder,manifest,records,version')&&hash(manifest)&&
    Number.isSafeInteger(version)&&version>0&&typeof folder==='string'&&driveId.test(folder));
  const key=seal([p.scope,id,body]);
  const snapshot=async store=>{
    await active(store,actor);
    if(await committed(store,key))return null;
    const pair=await candidate(store,env,p,id,version);
    check(seal(pair.item)===manifest);
    return pair;
  };
  const before=await consistentRead(db,snapshot);
  if(!before)return json({linked:true,replayed:true});
  // 目录由网站自己的根和回执路径查出。逐项交叉检查东京提供的元数据版本和权限。
  const {parts,texts,dir}=before.item;
  const deadline=AbortSignal.timeout(30000);
  const scope={evidence:evidence(records,4+parts.length+texts.length),texts,calls:0,denied:0,signal:deadline};
  const found=await verifyArchivedDiary(env,dir,parts,undefined,undefined,scope);
  check(found.folder===folder);
  const result=await mutate(db,async store=>{
    const current=await snapshot(store);
    if(!current)return {replayed:true};
    deadline.throwIfAborted();
    const row=current.now.row;
    // 除全局 revision 和凭据守卫，批内再次要求原录音仍是本人这个版本、分段仍全在。
    store.queue(`UPDATE matrix_control SET auth_guard=CASE WHEN EXISTS(
      SELECT 1 FROM matrix_recordings WHERE id=? AND user_id=? AND version=? AND mode='diary'
      AND source=? AND business_day=? AND started_at=? AND created_at=? AND updated_at=?
      AND drive_path=? AND status='done' AND deleted_at IS NULL AND audio_store='drive' AND drive_state='done'
      AND title IS ? AND day_basis=? AND audio_bytes=? AND audio_type=? AND duration_ms=?
      AND error IS NULL AND note_entry_id IS NULL
      AND EXISTS(SELECT 1 FROM users WHERE id=?)
      AND (SELECT count(*) FROM audit WHERE action='auth.bootstrap')=1
      AND EXISTS(SELECT 1 FROM audit WHERE action='auth.bootstrap' AND entity_id=? AND actor='user:'||?)
      AND NOT EXISTS(SELECT 1 FROM matrix_recording_lectures WHERE recording_id=?)
      AND NOT EXISTS(SELECT 1 FROM idempotency WHERE actor='recording-archive-site' AND key=?)
      AND NOT EXISTS(SELECT 1 FROM idempotency WHERE actor IN ('drive-archive-withdrawal','recording-archive-folder') AND key=?)
      AND (SELECT count(*) FROM matrix_recording_segments WHERE recording_id=?)=?
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN matrix_recording_segments s
        ON s.recording_id=? AND s.seq=json_extract(j.value,'$.seq') AND s.status='done' AND s.error IS NULL AND s.transcript IS NOT NULL
        AND s.audio_key=?||':'||s.seq||':'||json_extract(j.value,'$.sha256')
        AND s.bytes=json_extract(j.value,'$.bytes') WHERE s.seq IS NULL)
      ) THEN 1 ELSE 0 END WHERE id=1`,id,userId,version,row.source,row.business_day,row.started_at,row.created_at,row.updated_at,
      dir,row.title,row.day_basis,row.audio_bytes,row.audio_type,row.duration_ms,userId,userId,userId,
      id,digest('recording:'+id),folder,
      id,parts.length,JSON.stringify(parts),id,id);
    await writeArchivedPair(store,current.now,found);
    store.queue("INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,'null',200,?)",
      receipts,key,p.scope,new Date().toISOString());
    return {actor};
  });
  return json({linked:true,replayed:!!result.replayed});
}
