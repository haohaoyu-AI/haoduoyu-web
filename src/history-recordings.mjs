import {historyEditionIds,historyIdentity,recordingSource,websiteEdition} from './recording-editions.mjs';
import {createHmac} from 'node:crypto';
import {bodyFor,digest,equalSecret,fail} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';
import {audioConfigs,playArchiveAudio} from './drive-archive-audio.mjs';
import {recordingVisible} from './recording-links.mjs';
import {sourceKey,historyIndex,matchResult,resultFields,resultText} from './history-results.mjs';
import {HISTORY_ROOT,HISTORY_CATEGORY,normalizeManifestItems,detectSuspectedDuplicate,titleFeatures,historyDateGroup} from '../shared/history-recordings.mjs';
import {validDate} from '../shared/drive-archive.mjs';

const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const missing=()=>fail(404,'NOT_FOUND','历史录音未开放或不存在');
const actor='history-youdao-link-v1';
// 冒号不属于普通归档目录 ID。hidden 保证即使回退网站，历史条目也不会混入普通录音列表。
const historyWhere=`kind='recording' AND source='haoduoyu' AND category=? AND visibility='hidden'
  AND id GLOB 'history:*' AND json_extract(body,'$.owner')=?`;

// 旧回执只能证明曾经关联过，目标的可见性和文件摘要要按本次数据库状态重查。
async function catalog(store,owner) {
  const access=recordingVisible('a',{DAILY_NOTES_OWNER_ID:owner});
  const archives=await store.all(`SELECT id,title,date,duration_ms,audio_json,category,drive_path,fingerprint,visibility,
    CASE WHEN category=? THEN body END AS meta, visibility='public' AND ${access.where} AS visible
    FROM matrix_drive_archive a WHERE kind='recording'`,HISTORY_CATEGORY,...access.args);
  const local=await store.all(`SELECT r.id,r.title,r.business_day AS date,r.duration_ms,r.deleted_at,
    group_concat(s.audio_key) AS keys FROM matrix_recordings r
    LEFT JOIN matrix_recording_segments s ON s.recording_id=r.id
    WHERE r.user_id=? GROUP BY r.id`,owner);
  const links=await store.all('SELECT key,request_hash,response_json FROM idempotency WHERE actor=?',actor);
  const receipts=new Map(links.map(link=>[link.key,{sha:link.request_hash,target:JSON.parse(link.response_json)}]));
  const history=new Map(),hashes=new Map(),unavailable=new Set(),legacy=new Map(),byTitle=new Map();
  function add(row,target,checksums,visible) {
    for(const hash of checksums)if(hash) {
      if(!visible)unavailable.add(hash);
      else {
        if(!hashes.has(hash))hashes.set(hash,new Set());
        hashes.get(hash).add(target);
      }
    }
    if(!visible)return;
    const feat=titleFeatures(row.title);
    if(!byTitle.has(feat.base))byTitle.set(feat.base,[]);
    byTitle.get(feat.base).push({id:target,title:row.title,date:row.date,duration_ms:row.duration_ms,_feat:feat});
  }
  for(const row of archives) {
    const files=JSON.parse(row.audio_json);
    if(row.category===HISTORY_CATEGORY) {
      const meta=JSON.parse(row.meta);
      if(meta.owner!==digest(owner)||row.visibility!=='hidden'||!row.id.startsWith('history:'))continue;
      history.set(meta.key,{...row,meta,file:files[0]});
      row.visible=true;
    }
    for(const file of files)if(file.md5&&!file.approvedSha256)legacy.set(file.md5,row.id);
    add(row,row.id,files.map(file=>file.approvedSha256),row.visible);
  }
  for(const row of local)add(row,'site:'+row.id,(row.keys||'').split(',').map(key=>key.split(':')[2]),row.deleted_at===null);
  return {history,receipts,hashes,unavailable,legacy,byTitle,add};
}

function changes(row,item,owner) {
  const {meta,file}=row;
  const fields={title:row.title,recorded_date:row.date,duration_ms:row.duration_ms,status:meta.status,
    raw_date_hint:meta.raw_date_hint,note:meta.note,drive_file_id:file?.id??null,sha256:file?.approvedSha256??null,
    drive_rel_path:file?(row.drive_path+'/'+file.name).slice(HISTORY_ROOT.length+1):null};
  const diff=Object.keys(fields).filter(k=>fields[k]!==item[k]);
  if((meta.duplicateKey??null)!==(item.duplicate_of?sourceKey(owner,item.duplicate_of):null))diff.push('duplicate_of');
  return diff;
}

function indexValues(item,key,owner,review,related,playId) {
  const meta={key,owner:digest(owner),status:item.status,review,raw_date_hint:item.raw_date_hint,note:item.note,
    duplicateKey:item.duplicate_of?sourceKey(owner,item.duplicate_of):null,related};
  const files=item.sha256?[{id:item.drive_file_id,name:item.audio_name,folders:item.drive_folders,
    approvedSha256:item.sha256,playId}]:[];
  return [item.title,item.recorded_date,item.duration_ms,item.drive_path,JSON.stringify(meta),
    JSON.stringify(files),digest(JSON.stringify(item))];
}

async function plan(store,items,owner,apply) {
  const {history,receipts,hashes,unavailable,legacy,byTitle,add}=await catalog(store,owner);
  const results=[];
  let pending=0,written=0,linked=0;
  for(const [index,item] of items.entries()) {
    const key=sourceKey(owner,item.source_id),sha=item.sha256??'';
    const prior=history.get(key),receipt=receipts.get(key),matches=hashes.get(sha);
    const result={index,status:item.status,date_status:item.date_status};
    results.push(result);
    if(prior) {
      const old=prior.file?.approvedSha256;
      if(old&&old!==sha)result.action='conflict';
      else if(prior.fingerprint===digest(JSON.stringify(item)))result.action='existing';
      else {
        result.fields=changes(prior,item,owner);
        result.action=result.fields.length?'changed':'existing';
        if(result.action==='changed') {
          if(sha&&!item.drive_file_id)result.reason='need_file_id';
          else if(!old&&matches)result.reason='already_linked';
          else result.previous=prior.fingerprint;
        }
      }
      continue;
    }
    if(receipt&&receipt.sha!==sha) {
      result.action='conflict';
      continue;
    }
    if(matches?.has(receipt?.target)) {
      result.action='existing';
      continue;
    }
    if(matches) {
      result.action='link';
      if(++pending<=25&&apply) {
        store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at)
          VALUES(?,?,?,?,200,?) ON CONFLICT(actor,key) DO UPDATE SET response_json=excluded.response_json,
          created_at=excluded.created_at WHERE request_hash=excluded.request_hash`,
          actor,key,sha,JSON.stringify(matches.values().next().value),new Date().toISOString());
        linked++;
      }
      continue;
    }
    if(sha&&!item.drive_file_id) {
      result.action='need_file_id';
      continue;
    }
    const suspicion=detectSuspectedDuplicate(item,byTitle.get(titleFeatures(item.title).base)??[]);
    result.action='create';
    result.review=receipt||unavailable.has(sha)?'unavailable_target':legacy.has(item.md5)?'legacy_md5':suspicion?.reason??null;
    const playId=apply&&pending<25?crypto.randomUUID():null,id=playId?'history:'+playId:'row:'+index;
    add({...item,date:item.recorded_date},id,[sha],true);
    if(++pending>25||!apply)continue;
    const related=item.duplicate_of?sourceKey(owner,item.duplicate_of):suspicion?.target?.id??null;
    store.queue(`INSERT INTO matrix_drive_archive
      (id,kind,source,category,title,date,duration_ms,drive_path,body,audio_json,visibility,fingerprint)
      VALUES(?,'recording','haoduoyu',?,?,?,?,?,?,?,'hidden',?)`,id,HISTORY_CATEGORY,
      ...indexValues(item,key,owner,result.review,related,playId));
    written++;
  }
  const blocked=results.some(r=>['conflict','need_file_id'].includes(r.action));
  if(apply&&blocked)throw fail(409,'HISTORY_CONFLICT','请先处理来源冲突或补齐云盘文件编号');
  return apply?{written,linked,remaining:pending-written-linked,replayed:!pending}:{results,blocked};
}

// 更正票据绑定单条清单和预览时的旧版本。普通导入永远不改索引行。
const sign=(secret,...parts)=>createHmac('sha256',secret).update(JSON.stringify(parts)).digest('hex');
async function correct(store,item,owner,secret,ticket) {
  const {history,hashes}=await catalog(store,owner);
  const key=sourceKey(owner,item.source_id),row=history.get(key);
  if(!row||!equalSecret(ticket,sign(secret,'correct',owner,item,row.fingerprint))||
     (row.file?row.file.approvedSha256!==item.sha256:hashes.has(item.sha256))||
     item.sha256&&!item.drive_file_id)throw fail(409,'HISTORY_CHANGED','需重新预览并单独确认更正');
  const marked=item.status==='suspected_duplicate',review=marked?'manifest_marked':
    row.meta.review==='manifest_marked'?null:row.meta.review;
  const related=item.duplicate_of?sourceKey(owner,item.duplicate_of):row.meta.duplicateKey?null:row.meta.related;
  store.queue(`UPDATE matrix_drive_archive SET title=?,date=?,duration_ms=?,drive_path=?,body=?,audio_json=?,fingerprint=?
    WHERE id=? AND fingerprint=? AND ${historyWhere}`,...indexValues(item,key,owner,review,related,row.id.slice(8)),
    row.id,row.fingerprint,HISTORY_CATEGORY,digest(owner));
  store.expectChange();
  return {corrected:1};
}

async function importManifest(db,request,route,env,verifyOwner) {
  const secret=env.HISTORY_RECORDINGS_IMPORT_TOKEN;
  if(typeof secret!=='string'||secret.length<32||request.method!=='POST'||
    request.headers.has('cookie')||request.headers.has('origin')||
    request.headers.get('x-history-import-version')!=='1'||
    !equalSecret(request.headers.get('authorization'),'Bearer '+secret))missing();
  const owner=await verifyOwner(db,env);
  const body=await bodyFor(request);
  const items=normalizeManifestItems(body.items);
  if(items.length>500)throw fail(400,'MANIFEST_LIMIT','一次最多预览 500 条');
  const ticket=sign(secret,'apply',owner,items);
  if(route==='/history-recordings/import/preview') {
    const preview=await consistentRead(db,store=>plan(store,items,owner,false));
    for(const row of preview.results)if(row.previous) {
      row.correction=sign(secret,'correct',owner,items[row.index],row.previous);
      delete row.previous;
    }
    return json({...preview,...(preview.blocked?{}:{ticket})});
  }
  if(env.HISTORY_RECORDINGS_APPLY!=='1')missing();
  if(route==='/history-recordings/import/correct'&&items.length===1)
    return json(await mutate(db,store=>correct(store,items[0],owner,secret,body.ticket)));
  if(route!=='/history-recordings/import/apply')missing();
  if(!equalSecret(ticket,body.ticket))throw fail(409,'PREVIEW_REQUIRED','请先预览同一份清单');
  return json(await mutate(db,store=>plan(store,items,owner,true)));
}

// 网页按线索年月看：先是有核实日期和线索日期的，按月从新到旧，同月里核实的在前；再是线索冲突；最后没有线索。
// 每组内按日期从新到旧。日期筛选也认线索，冲突的有一条线索落在范围内就算。
const groupRank={date:0,clue:0,conflict:1,none:2};
function orderedClues(records,params) {
  const from=params.get('from')||'',to=params.get('to')||'9999-12-31',ranged=params.has('from')||params.has('to');
  const rows=records.map(({id,date,hint})=>{
    const {group,clue_dates}=historyDateGroup(date,hint),days=date?[date]:clue_dates;
    return {id,group,clue_dates,days,rank:groupRank[group],day:days[0]||'',month:group==='conflict'?'':(days[0]||'').slice(0,7)};
  }).filter(row=>(params.get('conflict')!=='1'||row.group==='conflict')&&
    (!ranged||row.days.some(day=>day>=from&&day<=to)));
  const down=(a,b)=>a<b?1:a>b?-1:0;
  rows.sort((a,b)=>a.rank-b.rank||down(a.month,b.month)||(a.group===b.group?0:a.group==='date'?-1:1)||
    down(a.day,b.day)||down(a.id,b.id));
  return rows;
}
async function cluePage(store,where,args,params,offset) {
  const rows=orderedClues(await store.all(`SELECT id,date,json_extract(body,'$.raw_date_hint') AS hint FROM matrix_drive_archive
    WHERE ${where.join(' AND ')}`,...args),params);
  const page=rows.slice(offset,offset+25);
  const found=new Map((await store.all(`SELECT id,title,date,duration_ms,body,audio_json FROM matrix_drive_archive
    WHERE ${historyWhere} AND id IN (SELECT value FROM json_each(?))`,args[0],args[1],JSON.stringify(page.map(row=>row.id))))
    .map(({id,...row})=>[id,row]));
  // 两次读之间被改了日期或撤走的，宁可少一条，不按旧分组展示。
  return {rows:page.flatMap(({id,group,clue_dates})=>{
    const row=found.get(id);
    if(!row)return [];
    const now=historyDateGroup(row.date,JSON.parse(row.body).raw_date_hint);
    return now.group===group&&now.clue_dates.join()===clue_dates.join()?[{...row,group,clue_dates}]:[];
  }),next:rows.length>offset+25?offset+25:null};
}

// 与原导入共用来源键。只投影列表所需的元数据，不取录音正文或日记。
const cardColumns=`id,title,date,duration_ms,fingerprint,json_extract(body,'$.key') AS key,
  json_extract(body,'$.raw_date_hint') AS hint,json_extract(body,'$.review') AS review,
  json_extract(body,'$.status') AS status,json_extract(audio_json,'$[0]') AS audio`;
export async function resultRows(store,args,catalog) {
  const rows=await store.all(`SELECT ${cardColumns} FROM matrix_drive_archive WHERE ${historyWhere}
    ORDER BY date DESC,id DESC`,...args);
  const keys=new Set(),hashes=new Set(),conflicts=new Set();
  for(const row of rows) {
    row.file=JSON.parse(row.audio);
    const sha=row.file?.approvedSha256;
    if(keys.has(row.key))conflicts.add(row.key);
    if(sha&&hashes.has(sha))conflicts.add(sha);
    keys.add(row.key);
    if(sha)hashes.add(sha);
  }
  for(const row of rows) {
    row.duplicate=conflicts.has(row.key)||conflicts.has(row.file?.approvedSha256);
    row.item=row.duplicate?null:matchResult(catalog,row);
  }
  return rows;
}

async function previewResults(store,args,catalog) {
  if(!catalog)missing();
  const rows=await resultRows(store,args,catalog);
  const stats={preview:catalog.preview,cards:rows.length,expected:catalog.byKey.size,matched:0,
    ready:0,needs_review:0,missing_audio:0,kept_title:0,unmatched:0,aliases:catalog.aliases.size,linked:0};
  const targets=new Map();
  for(const row of rows) {
    if(!row.item){
      stats.unmatched++;
      const wanted=catalog.byKey.get(row.key);
      const reason=row.duplicate?'duplicate':!wanted?'unknown_source':wanted.baseline!==row.fingerprint?'changed_baseline':'audio_mismatch';
      stats[reason]=(stats[reason]||0)+1;
      continue;
    }
    targets.set(row.key,row.id);
    stats.matched++;
    stats[row.item.state]++;
    if(row.title!==row.item.original)stats.kept_title++;
  }
  if(stats.aliases) {
    const receipts=await store.all('SELECT key,request_hash,response_json FROM idempotency WHERE actor=?',actor);
    for(const receipt of receipts) {
      const alias=catalog.aliases.get(receipt.key);
      if(alias&&alias.sha===receipt.request_hash&&targets.has(alias.target)&&
         JSON.stringify(targets.get(alias.target))===receipt.response_json)stats.linked++;
    }
  }
  return json(stats);
}

// 只在新网页主动请求时汇总。先应用原来的标题、日期和线索条件，再按卡片统计，最后分页。
// 不能回听有可能只是暂时没取到播放入口，只有归档明确标记缺件才记作缺原声。
function inspectHistory(rows,found,inspect,catalog) {
  if(!inspect)return {selected:rows};
  const flags={
    all:()=>true,review:card=>card.result_status==='needs_review',
    warning:card=>['decode_anomaly','duration_anomaly'].includes(card.status),
    missing:card=>card.status==='missing_audio',linked:card=>card.alias_count>0,
    unknown:card=>card.result_status==='unavailable'
  };
  if(!Object.hasOwn(flags,inspect))throw fail(400,'INVALID_QUERY','请选择历史录音的核对范围');
  const totals=Object.fromEntries(Object.keys(flags).map(key=>[key,0]));
  const selected=rows.filter(({id})=>{
    const {card}=found.get(id);
    for(const [key,test] of Object.entries(flags))if(test(card))totals[key]++;
    return flags[inspect](card);
  });
  if(!catalog)totals.review=totals.linked=null;
  return {selected,totals};
}

async function resultPage(store,args,catalog,params,q,offset,enabled,owner) {
  const byClue=params.get('group')==='clue',needle=q.toLowerCase();
  const found=new Map(),inspect=params.get('inspect'),aliases=new Map();
  if(inspect&&catalog)for(const {target} of catalog.aliases.values())aliases.set(target,(aliases.get(target)||0)+1);
  for(const row of await resultRows(store,args,catalog)) {
    const {id,date,hint,file,title,duration_ms,status,review}=row;
    if(params.get('pending')==='1'&&date)continue;
    if(!byClue&&((params.has('from')&&(!date||date<params.get('from')))||
      (params.has('to')&&(!date||date>params.get('to')))))continue;
    const fields=resultFields(row);
    if(row.item&&aliases.has(row.key))fields.alias_count=aliases.get(row.key);
    if(needle&&![title,fields.original_title,fields.title].some(t=>t.toLowerCase().includes(needle)))continue;
    const audio=enabled&&file?{play:file.playId,extension:file.name.slice(file.name.lastIndexOf('.'))}:{};
    found.set(id,{id,date,hint,identity:historyIdentity(row),card:{...fields,date,duration_ms,status,review,raw_date_hint:hint,...audio}});
  }
  const rows=byClue?orderedClues([...found.values()],params):[...found.values()];
  const {selected,totals}=inspectHistory(rows,found,inspect,catalog);
  const page=selected.slice(offset,offset+25);
  const copies=await historyEditionIds(store,owner,page.map(row=>found.get(row.id).identity));
  const items=page.map(({id,group,clue_dates})=>{
    const card=found.get(id).card;
    return {...card,...(byClue?{group,clue_dates}:{}),
      ...(card.result_status==='needs_review'&&copies.get(found.get(id).identity)?{copy_id:id.slice(8)}:{})};
  });
  return json({result_version:1,items,next:selected.length>offset+25?offset+25:null,...(totals?{totals}:{})});
}

// 只记已通过查重的指纹，不缓存许可或任何文件。正式导入、更正和撤销都推进全局版本。
// 每个音频块仍在下载前后按主键复核原行，数据库版本、索引尾号或主卡变化均重新查重。
const uniqueHistory=new Map();
export async function historyCard(store,args,play,proof=null) {
  const selected=`SELECT ${cardColumns},drive_path,category,source${proof?',(SELECT max(rowid) FROM matrix_drive_archive) AS last_row':''}
    FROM matrix_drive_archive AS selected WHERE id='history:'||? AND ${historyWhere} AND json_extract(audio_json,'$[0].playId')=?`;
  const params=[play,...args,play];
  const query=selected+` AND NOT EXISTS(
      SELECT 1 FROM matrix_drive_archive WHERE ${historyWhere} AND id<>selected.id AND
        (json_extract(body,'$.key')=json_extract(selected.body,'$.key') OR
         json_extract(audio_json,'$[0].approvedSha256')=json_extract(selected.audio_json,'$[0].approvedSha256')))`;
  const lookup=[...params,...args];
  const key=proof&&digest(JSON.stringify([proof,args,play]));
  const prior=key&&uniqueHistory.get(key);
  if(prior&&prior.until>Date.now()){
    const row=await store.get(selected,...params);
    if(!row||row.status==='missing_audio')missing();
    if(prior.hash===digest(JSON.stringify(row)))return {row};
  }
  const row=await store.get(query,...lookup);
  if(!row||row.status==='missing_audio')missing();
  if(key){
    if(uniqueHistory.size>=64)uniqueHistory.delete(uniqueHistory.keys().next().value);
    uniqueHistory.set(key,{hash:digest(JSON.stringify(row)),until:Date.now()+120000});
  }
  return {row,query,lookup};
}

// 助理和网页共用主卡、原声摘要、阅读清单和内容核验。待回听的只允许从原声另起稿，不交付未审核的文件。
export async function historyContent(env,owner,row) {
  const access=await historyIndex(env,owner,{detail:true});
  const item=matchResult(access?.catalog,{...row,file:JSON.parse(row.audio)});
  if(item?.state==='needs_review')return {ready:false,content:{transcript:'',ai_summary:''}};
  if(item?.state!=='ready')missing();
  return {ready:true,content:await resultText(access,item)};
}
async function detail(store,args,env,session,play) {
  const {row,query,lookup}=await historyCard(store,args,play);
  const {content,ready}=await historyContent(env,session.userId,row);
  const copy=await websiteEdition(store,session.userId,recordingSource('history',{...row,...content,id:play,file:JSON.parse(row.audio)}));
  if(!ready&&!copy.recording_copy)missing();
  // Drive 往返期间可能退出、撤下或更正，交付前再次确认同一会话、同一条主卡。
  const current=await store.get(query+` AND EXISTS(SELECT 1 FROM sessions WHERE
    token_hash=? AND user_id=? AND expires_at>?)`,...lookup,session.hash,session.userId,new Date().toISOString());
  if(!current||JSON.stringify(current)!==JSON.stringify(row))missing();
  return json({result_version:1,detail_id:play,result_status:ready?'ready':'copy',...content,...copy});
}

async function sessionIndex(store,env,session,preview=false) {
  const catalog=await historyIndex(env,session.userId,{preview});
  if(!await store.get('SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?',
    session.hash,session.userId,new Date().toISOString()))throw fail(401,'LOGIN_REQUIRED','请先登录');
  return catalog;
}

export async function handleHistory(db,request,route,env,session,verifyOwner) {
  if(env.LOGIN_REQUIRED!=='1'||env.RECORDING_LIBRARY!=='1'||env.DIARY_PAGE!=='1'||
    env.DRIVE_ARCHIVE_PRIVATE_READ!=='1'||env.HISTORY_RECORDINGS!=='1'||
    typeof env.DRIVE_ARCHIVE_SYNC_TOKEN!=='string'||env.DRIVE_ARCHIVE_SYNC_TOKEN.length<32)missing();
  if(route.startsWith('/history-recordings/import/'))return importManifest(db,request,route,env,verifyOwner);
  const owner=await verifyOwner(db,env);
  if(request.method!=='GET'||!session?.userId||session.userId!==owner||
     request.headers.has('X-Diary-Owner')&&request.headers.get('X-Diary-Owner')!==digest('recording-owner:'+owner))
    throw fail(403,'FORBIDDEN','请由主人登录');
  const store=storeFor(db),args=[HISTORY_CATEGORY,digest(owner)];
  if(route==='/history-recordings/results-preview')
    return previewResults(store,args,await sessionIndex(store,env,session,true));
  const selected=/^\/history-recordings\/details\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(route);
  if(selected)return detail(store,args,env,session,selected[1]);
  const match=/^\/history-recordings\/audio\/([a-f0-9-]{36})$/.exec(route);
  if(match) {
    const query=`SELECT id,drive_path,category,source,audio_json FROM matrix_drive_archive
      WHERE id='history:'||? AND ${historyWhere} AND json_extract(audio_json,'$[0].playId')=?`;
    const row=await store.get(query,match[1],...args,match[1]);
    if(!row)missing();
    const response=await playArchiveAudio(request,env,row,JSON.parse(row.audio_json)[0]);
    if(response.ok) {
      const current=await store.get(query,match[1],...args,match[1]);
      if(current?.audio_json!==row.audio_json||current.drive_path!==row.drive_path)missing();
    }
    return response;
  }
  if(route!=='/history-recordings')missing();
  const params=new URL(request.url).searchParams;
  const q=params.get('q')?.trim()||'',offset=Number(params.get('offset')||0);
  if(q.length>200||!Number.isSafeInteger(offset)||offset<0)throw fail(400,'INVALID_QUERY','请核对查询条件');
  const where=[historyWhere,'instr(lower(title),lower(?))>0'];
  args.push(q);
  // group=clue 只多给网页用。不带这一项的（Windows 客户端）内容和顺序照旧。
  const byClue=params.get('group')==='clue';
  for(const [key,comparison] of [['from','>='],['to','<=']])if(params.has(key)){
    if(!validDate(params.get(key)))throw fail(400,'INVALID_DATE','日期无效');
    if(byClue)continue;
    where.push('date '+comparison+' ?');
    args.push(params.get(key));
  }
  if(params.get('pending')==='1')where.push('date IS NULL');
  const enabled=audioConfigs(env).has('haoduoyu');
  if(params.get('results')==='1')
    return resultPage(store,args.slice(0,2),await sessionIndex(store,env,session),params,q,offset,enabled,owner);
  let rows,next;
  if(byClue)({rows,next}=await cluePage(store,where,args,params,offset));
  else {
    rows=await store.all(`SELECT title,date,duration_ms,body,audio_json FROM matrix_drive_archive
      WHERE ${where.join(' AND ')} ORDER BY date DESC,id DESC LIMIT 26 OFFSET ?`,...args,offset);
    next=rows.length>25?offset+25:null;
  }
  const items=rows.slice(0,25).map(({body,audio_json,...row})=>{
    const {status,review,raw_date_hint}=JSON.parse(body),[file]=JSON.parse(audio_json);
    return {...row,status,review,raw_date_hint,...(enabled&&file?{play:file.playId,extension:file.name.slice(file.name.lastIndexOf('.'))}:{})};
  });
  return json({items,next});
}
