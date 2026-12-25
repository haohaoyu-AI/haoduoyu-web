import {digest,fail} from './security.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';

// 站内 410 已删，202 找回但未验收，200 已验收。目录回执只从核实过的站内原行取反查号。
const siteActor='recording-archive-site',folderActor='recording-archive-folder';
const siteKey=id=>digest('recording:'+id);
const legacy=(owner,row)=>digest(JSON.stringify([owner,row.id,row.mode,row.source]));
// 以不可逆的站内键参与摘要。原行清理后，仍可按当前导出者和有限种来源核验归属，保留防止重建的依据。
const proof=(owner,key,mode,source)=>digest(JSON.stringify([owner,key,mode,source]));
const identity=(owner,row)=>proof(owner,siteKey(row.id),row.mode,row.source);
const verified=(hash,owner,row)=>hash===identity(owner,row)||hash===legacy(owner,row);
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const trustedOwner=env=>typeof env.DAILY_NOTES_OWNER_ID==='string'&&uuid.test(env.DAILY_NOTES_OWNER_ID)
  ?dailyNotesOwner(env):null;

// 与搬运端 pending 清单一致。文件可能已经写完，网站尚未收到确认。
export const mayBeArchived=row=>row.drive_state==='done'||row.status==='done'&&
  ['diary','long'].includes(row.mode)&&['pending','failed'].includes(row.drive_state);

export async function preventRecordingReplay(store,id){
  if(await store.get('SELECT 1 FROM idempotency WHERE actor=? AND key=?',siteActor,siteKey(id)))
    throw fail(409,'RECORDING_ARCHIVED','这个录音编号已有归档记录，不能重新创建');
}

// 与软删、找回或清理同一事务。保留已有目录绑定，不能由访客指定或改写。
export function markRecording(store,row,deleted){
  if(!mayBeArchived(row))return;
  const status=deleted?410:row.status==='done'&&row.drive_state==='done'?200:202;
  store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at)
    VALUES(?,?,?,'null',?,?) ON CONFLICT(actor,key) DO UPDATE SET status=excluded.status,
    request_hash=excluded.request_hash,created_at=excluded.created_at WHERE request_hash IN (excluded.request_hash,?)`,
    siteActor,siteKey(row.id),identity(row.user_id,row),status,new Date().toISOString(),legacy(row.user_id,row));
  store.expectChange();
}

// 只有原签名搬运端完成验收时才解除 202。
export function confirmRecording(store,row){
  const hash=identity(row.user_id,row);
  store.queue(`UPDATE idempotency SET status=200,created_at=?,request_hash=?
    WHERE actor=? AND key=? AND request_hash IN (?,?) AND status=202`,
    new Date().toISOString(),hash,siteActor,siteKey(row.id),hash,legacy(row.user_id,row));
}

// 只对带归属的导出筛两类回执，复用本次已读的原行和回执。全量备份不经过这里。
export function scopedRecordingReceipts(rows,recordings,owner){
  const originals=new Map(recordings.filter(r=>r.user_id===owner).map(r=>[siteKey(r.id),r]));
  const sites=new Map(),allowed=new Set();
  for(const row of rows){
    if(row.actor!==siteActor||![200,202,410].includes(row.status))continue;
    const original=originals.get(row.key);
    const match=original?verified(row.request_hash,owner,original):
      ['long','diary','note'].some(mode=>['app','web','desktop'].some(source=>
        proof(owner,row.key,mode,source)===row.request_hash));
    if(!match)continue;
    if(row.response_json==='null')allowed.add(row);
    else sites.set(row.key,row);
  }
  for(const row of rows){
    if(row.actor!==folderActor||row.status!==200)continue;
    const site=sites.get(row.request_hash);
    if(!site||site.response_json!==JSON.stringify(row.key))continue;
    if(row.response_json!=='{}'){
      let id;
      try{id=JSON.parse(row.response_json)?.id;}catch{continue;}
      if(typeof id!=='string'||!uuid.test(id)||siteKey(id)!==site.key||row.response_json!==JSON.stringify({id}))continue;
    }
    allowed.add(site);allowed.add(row);
  }
  return rows.filter(row=>row.actor!==siteActor&&row.actor!==folderActor||allowed.has(row));
}

// 仅供已鉴权的普通同步批次。全部核完才排入写入，冲突返回原条目供定位。
export async function linkRecordings(store,items,current,env){
  const folders=items.filter(item=>item.kind==='recording');
  const claims=folders.filter(item=>item.site_recording!==undefined);
  const added=new Set();
  if(!folders.length)return {added};
  const ids=claims.map(item=>item.site_recording.id);
  if(new Set(ids.map(id=>id.toLowerCase())).size!==ids.length)throw fail(409,'ARCHIVE_LINK_CONFLICT','多条归档使用同一录音编号，请先核对');
  const rows=await store.all(`SELECT actor,key,request_hash,response_json,status FROM idempotency
    WHERE (actor=? AND key IN (SELECT value FROM json_each(?)))
       OR (actor=? AND key IN (SELECT value FROM json_each(?)))`,
    folderActor,JSON.stringify(folders.map(item=>item.id)),siteActor,JSON.stringify(ids.map(siteKey)));
  const links=new Map(rows.filter(row=>row.actor===folderActor).map(row=>[row.key,row]));
  const states=new Map(rows.filter(row=>row.actor===siteActor).map(row=>[row.key,row]));
  const owner=ids.length?dailyNotesOwner(env):null;
  const originals=ids.length?await store.all(`SELECT id,user_id,source,mode,deleted_at,status,drive_state FROM matrix_recordings
    WHERE id IN (SELECT value FROM json_each(?))`,JSON.stringify(ids)):[];
  const live=new Map(originals.map(row=>[row.id,row])),pending=[];
  for(const item of folders){
    const site=item.site_recording,folder=links.get(item.id),prior=current.get(item.id);
    if(prior&&prior.source!==item.source)return {conflict:item};
    if(!site){if(folder||item.source==='haoduoyu')return {conflict:item};continue;}
    const key=siteKey(site.id),hash=identity(owner,site),state=states.get(key),row=live.get(site.id);
    const target=JSON.stringify(item.id);
    if(state&&!verified(state.request_hash,owner,site))return {conflict:item};
    if(folder){
      if(folder.status!==200||folder.request_hash!==key||state?.response_json!==target||
        !['{}',JSON.stringify({id:site.id})].includes(folder.response_json))return {conflict:item};
    }else if(state&&state.response_json!=='null')return {conflict:item};
    if(row&&(row.user_id!==owner||row.mode!==site.mode||row.source!==site.source))return {conflict:item};
    // 缺原行且没有 410 时绝不新建。新到的目录可等下一轮，残缺的旧配对按冲突处理。
    if(!row&&state?.status!==410)return {conflict:item,wait:!state&&!prior};
    const status=row?.deleted_at===null?200:410;
    if(status===410){
      if(state&&state.status!==410||row&&(row.status!=='done'||!mayBeArchived(row)))return {conflict:item};
    }else{
      if(state&&![200,202].includes(state.status))return {conflict:item};
      if(row.status!=='done'||row.drive_state!=='done'||state?.status===202)return {conflict:item,wait:true};
    }
    const reverse=row?JSON.stringify({id:row.id}):folder?.response_json??'{}';
    if(folder&&folder.response_json===reverse&&state.request_hash===hash)continue;
    if((prior?.fingerprint??null)!==item.previous)throw fail(409,'ARCHIVE_CHANGED','归档已有更新，请重新同步');
    pending.push([folderActor,item.id,key,reverse,200],[siteActor,key,hash,target,status]);
    added.add(item.id);
  }
  if(pending.length)store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at)
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
      json_extract(value,'$[3]'),json_extract(value,'$[4]'),?
    FROM json_each(?) WHERE true ON CONFLICT(actor,key) DO UPDATE SET response_json=excluded.response_json,
      request_hash=excluded.request_hash`,new Date().toISOString(),JSON.stringify(pending));
  return {added};
}

// 先过滤再排序分页。取流前后和发放核准使用同一条件。旧空值、原行缺失、非本站归属都不放行。
const reverseId="CASE WHEN json_valid(f.response_json) THEN json_extract(f.response_json,'$.id') END";
export function recordingVisible(alias,env){
  const owner=trustedOwner(env);
  if(!owner)return {where:alias+".source='dedao'",args:[]};
  return {where:`(${alias}.source='dedao' OR (${alias}.source='haoduoyu' AND EXISTS (
    SELECT 1 FROM matrix_idempotency f JOIN matrix_idempotency s ON s.actor='${siteActor}' AND s.key=f.request_hash
    JOIN matrix_recordings r ON r.id=${reverseId}
    WHERE f.actor='${folderActor}' AND f.key=${alias}.id AND f.status=200
      AND s.response_json=json_quote(${alias}.id) AND s.status=200
      AND r.user_id=? AND r.deleted_at IS NULL AND r.status='done' AND r.drive_state='done')))`,args:[owner]};
}

// 查一页站内录音各自对应哪个归档目录，只给站内接口用。公开的归档接口不带站内编号和回执。
// 条件比上面的公开展示更严，另核来源、类型和归属摘要。任一开关关着，或没有已归档的录音，就不查。
export const pairingOn=env=>['LOGIN_REQUIRED','DRIVE_ARCHIVE_PRIVATE_READ','DIARY_PAGE','RECORDING_LIBRARY','PUBLIC_BUSINESS_MODE'].every(key=>env[key]==='1')
  &&typeof env.DRIVE_ARCHIVE_SYNC_TOKEN==='string'&&env.DRIVE_ARCHIVE_SYNC_TOKEN.length>=32;
const archived=(row,owner)=>row.user_id===owner&&row.deleted_at===null&&row.status==='done'&&row.drive_state==='done'
  &&row.audio_store==='drive'&&uuid.test(row.id)&&['web','app','desktop'].includes(row.source)
  &&(['long','diary'].includes(row.mode)||row.mode==='note'&&row.source==='desktop');
export async function visibleRecordingFolders(store,owner,rows,env){
  const ids=new Map();
  if(!pairingOn(env)||!owner||owner!==trustedOwner(env)||rows.length>1000)return ids;
  const known=new Map(rows.filter(row=>archived(row,owner)).map(row=>[siteKey(row.id),row]));
  if(!known.size)return ids;
  // 一页最多 1000 条，编号合成一个参数，依次按主键走站内回执、目录回执、归档目录和原录音。目录名、标题都不参与。
  const links=await store.all(`SELECT s.key,s.request_hash,f.response_json,a.id,a.category,r.mode,r.source,r.version
    FROM json_each(?) k
    CROSS JOIN matrix_idempotency s ON s.actor=? AND s.key=k.value AND s.status=200
    CROSS JOIN matrix_idempotency f ON f.actor=? AND f.key=CASE WHEN json_valid(s.response_json) THEN json_extract(s.response_json,'$') END
      AND f.request_hash=s.key AND f.status=200 AND s.response_json=json_quote(f.key)
    CROSS JOIN matrix_drive_archive a ON a.id=f.key AND a.kind='recording' AND a.source='haoduoyu' AND a.visibility='public'
    CROSS JOIN matrix_recordings r ON r.id=${reverseId} AND r.user_id=? AND r.deleted_at IS NULL
      AND r.status='done' AND r.drive_state='done' AND r.audio_store='drive'`,
    JSON.stringify([...known.keys()]),siteActor,folderActor,owner);
  for(const link of links){
    const row=known.get(link.key);
    // 两次读取之间改过或删过的，这次先不给，下次再配。
    if(row&&row.version===link.version&&row.mode===link.mode&&row.source===link.source&&
      link.response_json===JSON.stringify({id:row.id})&&link.request_hash===proof(owner,link.key,row.mode,row.source)&&
      link.category===(row.mode==='long'?'02-长录音':'01-语音速记'))ids.set(row.id,link.id);
  }
  return ids;
}

/** 这个归档目录是哪条站内录音的：按目录回执反查，再走一遍上面的核实。没有核实过的配对返回 null。 */
export async function recordingOfFolder(store,owner,folder,env){
  const receipt=await store.get('SELECT response_json FROM matrix_idempotency WHERE actor=? AND key=? AND status=200',folderActor,folder);
  let id;try{id=JSON.parse(receipt.response_json).id;}catch{return null;}
  if(typeof id!=='string'||!uuid.test(id))return null;
  const [row]=await liveRecordings(store,owner,[id]);
  return row&&(await visibleRecordingFolders(store,owner,[row],env)).get(id)===folder?row:null;
}
/** 这些编号里还在的（没进最近删除的）站内录音，只读认归档要用的几列。 */
export const liveRecordings=(store,owner,ids)=>store.all(`SELECT id,user_id,mode,source,status,drive_state,audio_store,version,deleted_at
  FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))`,owner,JSON.stringify(ids));

// 私有分页仍只返回原三列。另附已核实的关联摘要，绝不把数据库反查号发给同步端。
// 03-历史录音由独立清单导入与核对，不进入日常同步清单，防止日常全源同步将其误判为缺失而隐藏。
export async function recordingIndex(store,after,env,kind=null){
  const owner=trustedOwner(env);
  const only=alias=>` AND coalesce(${alias}category,'')<>'03-历史录音'`+(kind?` AND ${alias}kind=?`:''),args=kind?[after,kind]:[after];
  const rows=owner?await store.all(`SELECT a.id,a.fingerprint,a.visibility,
      r.id AS original,r.mode,r.source,r.deleted_at,r.status,r.drive_state,s.status AS receipt,s.key,s.request_hash
    FROM matrix_drive_archive a
    LEFT JOIN matrix_idempotency f ON a.source='haoduoyu' AND f.actor=? AND f.key=a.id AND f.status=200
    LEFT JOIN matrix_idempotency s ON s.actor=? AND s.key=f.request_hash AND s.response_json=json_quote(a.id)
    LEFT JOIN matrix_recordings r ON r.id=${reverseId} AND r.user_id=?
    WHERE a.id>?${only('a.')} ORDER BY a.id LIMIT 500`,folderActor,siteActor,owner,...args):
    await store.all(`SELECT id,fingerprint,visibility FROM matrix_drive_archive WHERE id>?${only('')} ORDER BY id LIMIT 500`,...args);
  const links=[],items=[];
  for(const {id,fingerprint,visibility,original,mode,source,key,request_hash,receipt,status,drive_state,deleted_at} of rows){
    items.push({id,fingerprint,visibility});
    if(!original||siteKey(original)!==key||request_hash!==proof(owner,key,mode,source))continue;
    const actual=deleted_at!==null?410:status==='done'&&drive_state==='done'?200:202;
    if(receipt===actual)links.push([id,digest(JSON.stringify([original,mode,source])),receipt]);
  }
  return {items,links};
}

// 仅接纳首次绑定，或同一站主找回后待验收的空回执。
// settled：归档服务早已验收过的录音（drive_state 已是 done）事后补配对，这时空回执只能是「已验收」的 200，仍在等验收的 202 不接。
export async function insertDiaryPair(store,row,folder,settled=false){
  const key=siteKey(row.id),stamp=new Date().toISOString(),waiting=settled?200:202;
  const insert='INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)';
  const prior=await store.get('SELECT request_hash,response_json,status FROM idempotency WHERE actor=? AND key=?',siteActor,key);
  if(prior){
    if(prior.status!==waiting||prior.response_json!=='null'||!verified(prior.request_hash,row.user_id,row))
      throw fail(409,'ARCHIVE_LINK_CONFLICT','存在其他归档回执，请人工核对');
    store.queue(`UPDATE idempotency SET status=200,request_hash=?,response_json=?,created_at=?
      WHERE actor=? AND key=? AND request_hash=? AND status=? AND response_json='null'`,
      identity(row.user_id,row),JSON.stringify(folder),stamp,siteActor,key,prior.request_hash,waiting);
    store.expectChange();
  }else store.queue(insert,siteActor,key,identity(row.user_id,row),JSON.stringify(folder),stamp);
  store.queue(insert,folderActor,folder,key,JSON.stringify({id:row.id}),stamp);
}

/** 这条录音的站内回执还没指向任何归档目录：没有回执，或者只有同一主人、已验收的空回执。删过的、等验收的、配过的都不算。 */
export async function unboundRecording(store,row){
  const prior=await store.get('SELECT request_hash,response_json,status FROM idempotency WHERE actor=? AND key=?',siteActor,siteKey(row.id));
  return !prior||prior.status===200&&prior.response_json==='null'&&verified(prior.request_hash,row.user_id,row);
}
