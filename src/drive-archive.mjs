import {archiveEditions,recordingSource,websiteEdition} from './recording-editions.mjs';
import {pairOnce} from './diary-pair-once.mjs';
import {diaryReader,reconcileBodies} from './diary-body.mjs';
import {applyDiaryIndex} from './muse-corrections.mjs';
import {applyTextEdits,originalTextHash} from './text-replace.mjs';
import {bodyFor,equalSecret,fail,digest} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {roots,driveId,audioName,batchSize,validDate,weekday,safePath,diaryPath,archiveRisks,recordingFolder} from '../shared/drive-archive.mjs';
import {audioConfigs,playArchiveAudio} from './drive-archive-audio.mjs';
import {linkRecordings,recordingVisible,recordingIndex} from './recording-links.mjs';
import {missingSiteRecordings} from './recording-schema.mjs';
import {catalogEdition,catalogState,diaryMark,touchCatalog} from './diary-catalog.mjs';
import {archiveVoiceSummaries,keptVoices,voiceMap} from './diary-voice.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';

const json=data=>Response.json({data});
const validId=id=>typeof id==='string'&&driveId.test(id);
const validHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const validMd5=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const optionalText=value=>value===null||typeof value==='string';
function check(condition) {
  if(!condition)throw fail(400,'INVALID_ARCHIVE','请核对归档字段和查询条件');
}
function notFound() {
  throw fail(404,'NOT_FOUND','归档不存在');
}
function validate(item,includeReflections) {
  check(item&&validId(item.id)&&validHash(item.fingerprint)&&(item.previous===null||validHash(item.previous)));
  check(item.date===null||validDate(item.date));
  check(typeof item.title==='string'&&item.title.length<=2000&&safePath(item.drive_path));
  check(typeof item.source==='string'&&Object.hasOwn(roots,item.source)&&item.drive_path.startsWith(roots[item.source]+'/'));
  const relative=item.drive_path.slice(roots[item.source].length+1);
  check(!relative.split('/').includes('日期待核')||item.date===null);
  check(item.approved===true||!archiveRisks(item).length);
  if(item.site_recording!==undefined) {
    const site=item.site_recording;
    check(item.source==='haoduoyu'&&item.kind==='recording'&&site&&typeof site.id==='string'&&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(site.id)&&
      ['web','app','desktop'].includes(site.source)&&['diary','long','note'].includes(site.mode)&&
      (site.mode!=='note'||site.source==='desktop')&&item.category===(site.mode==='long'?'02-长录音':'01-语音速记'));
  }
  if(item.source==='obsidian') {
    check(item.kind==='diary'&&diaryPath(relative,includeReflections)&&typeof item.body==='string');
    check(item.score===null||Number.isFinite(item.score)&&item.score>=0&&item.score<=10&&Number.isInteger(item.score*10));
    check(item.weekday===null||/^星期[日天一二三四五六]$/.test(item.weekday));
    return;
  }
  check(item.kind==='recording'&&recordingFolder(relative)&&relative.split('/')[0]===item.category);
  check(item.duration_ms===null||Number.isSafeInteger(item.duration_ms)&&item.duration_ms>=0);
  check(optionalText(item.transcript)&&optionalText(item.organized));
  check(Array.isArray(item.audio)&&item.audio.length<=100&&item.audio.every(file=>
    validId(file?.id)&&typeof file.name==='string'&&audioName.test(file.name)&&
    validMd5(file.md5)));
  check(new Set(item.audio.map(file=>file.id)).size===item.audio.length);
}

// 旧 #345 的未审核段可以首次制单。旧试验版无法区分撤回和待核的记录一律转入明确复核。
const validPlayId=id=>typeof id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
export function audioState(file) {
  if(file.state==='missing')return 'missing';
  if(file.state==='approved'&&validPlayId(file.playId)&&validMd5(file.md5)&&validHash(file.approvedSha256))return 'approved';
  if(file.state==='pending'||(!file.state&&!Object.hasOwn(file,'approvedSha256')))return 'pending';
  return 'held';
}
function packAudio(files) {
  if(files.length)files[0].reviewVersion=crypto.randomUUID();
  return JSON.stringify(files);
}
function syncedAudio(item,row,known) {
  if(item.kind==='diary')return '[]';
  const previous=new Map(JSON.parse(row?.audio_json??'[]').map(file=>[file.id,file]));
  const same=row?.visibility==='public'&&row.source===item.source&&row.drive_path===item.drive_path;
  const heldNames=new Set([...previous.values()].filter(file=>!same||['held','missing'].includes(audioState(file)))
    .map(file=>file.name));
  const files=item.audio.map(({id,name,md5})=>{
    const old=previous.get(id);
    previous.delete(id);
    // 不接收普通同步传来的核准或链接。撤回、缺失、转移到别的目录，均不可由普通批次重新核准。
    if(!old)return {id,name,md5,state:known.has(id)||heldNames.has(name)?'held':'pending'};
    const state=audioState(old);
    if(!same||state==='held'||state==='missing')return {id,name,md5,state:'held'};
    if(state==='approved'&&old.md5===md5&&old.name===name)
      return {id,name,md5,state,playId:old.playId,approvedSha256:old.approvedSha256,...(old.folders?{folders:old.folders}:{})};
    return {id,name,md5,state:'pending'};
  });
  // 同一录音还有文字却丢掉了最后一段时，也要记牢该文件曾经存在。
  for(const {id,name} of previous.values())files.push({id,name,state:'missing'});
  return packAudio(files);
}

async function audioPlan(db,after,env) {
  const {where,args}=recordingVisible('matrix_drive_archive',env);
  const rows=await storeFor(db).all(`SELECT id,source,drive_path,fingerprint,audio_json,${where} AS eligible FROM matrix_drive_archive
    WHERE kind='recording' AND visibility='public' AND coalesce(category,'')<>'03-历史录音' AND id>? ORDER BY id LIMIT ?`,...args,after,batchSize);
  const eligible=[];
  const items=rows.map(({audio_json,eligible:allowed,...row})=>{
    if(allowed)eligible.push(row.id);
    const files=JSON.parse(audio_json);
    return {...row,version:files[0]?.reviewVersion??row.fingerprint,
      audio:files.filter(file=>file.state!=='missing').map(file=>({id:file.id,name:file.name,md5:file.md5,state:audioState(file)}))};
  });
  return json({audioProtocol:2,eligible,items,next:items.length===batchSize?items.at(-1).id:null});
}

async function reviewAudio(db,items,action,env) {
  const grant=action!=='audio-revoke';
  const expected=action==='audio-approve'?'pending':grant?'held':'approved';
  check(Array.isArray(items)&&items.length>0&&items.length<=batchSize);
  const ids=items.map(item=>item?.id);
  check(ids.every(validId)&&new Set(ids).size===ids.length);
  const result=await mutate(db,async store=>{
    const {where,args}=grant?recordingVisible('matrix_drive_archive',env):{where:'1',args:[]};
    const rows=await store.all(`SELECT id,fingerprint,audio_json FROM matrix_drive_archive
      WHERE kind='recording' AND visibility='public' AND ${where} AND id IN (${ids.map(()=>'?').join(',')})`,...args,...ids);
    let written=0;
    for(const item of items) {
      const row=rows.find(row=>row.id===item.id);
      if(!row)notFound();
      const files=JSON.parse(row.audio_json),version=files[0]?.reviewVersion??row.fingerprint;
      check(Array.isArray(item.audio)&&item.audio.length>0&&item.audio.length<=100&&
        new Set(item.audio.map(f=>f?.id)).size===item.audio.length);
      let changed=false;
      for(const decision of item.audio) {
        const file=files.find(file=>file.id===decision?.id);
        if(!file||file.state==='missing')throw fail(409,'ARCHIVE_CHANGED','请重新核对音频批次');
        check(!grant||validHash(decision.sha256)&&validMd5(decision.md5));
        // 从录音目录往上数的各层目录编号。只存在库里，不出现在公开接口；播放时仍逐层去 Drive 核对。
        check(decision.folders===undefined||Array.isArray(decision.folders)&&decision.folders.length>0&&
          decision.folders.length<=4&&decision.folders.every(validId));
        const state=audioState(file);
        if(grant?state==='approved'&&file.approvedSha256===decision.sha256:state==='held')continue;
        if(item.version!==version||state!==expected)throw fail(409,'ARCHIVE_CHANGED','请重新核对音频批次和授权方式');
        if(grant) {
          check(!file.md5||file.md5===decision.md5);
          Object.assign(file,{state:'approved',md5:decision.md5,approvedSha256:decision.sha256,playId:crypto.randomUUID()});
          if(decision.folders)file.folders=decision.folders;
          else delete file.folders;
        } else {
          file.state='held';
          delete file.approvedSha256;
          delete file.playId;
          delete file.folders;
        }
        changed=true;
      }
      if(changed) {
        store.queue('UPDATE matrix_drive_archive SET audio_json=? WHERE id=?',packAudio(files),item.id);
        written++;
      }
    }
    return {written,replayed:!written};
  });
  return json({written:result.written});
}

const columns=['kind','source','date','weekday','title','score','body','category','duration_ms','transcript','organized','drive_path','audio_json','fingerprint'];
const upsert=`INSERT INTO matrix_drive_archive(id,${columns.join(',')}) VALUES(?,${columns.map(()=>'?').join(',')})
  ON CONFLICT(id) DO UPDATE SET visibility='public',${columns.map(name=>name+'=excluded.'+name).join(',')}`;

// 手动撤下也随业务备份保存一个只有编号和状态的回执，重建 Drive 副本时仍能生效。
const withdrawalActor='drive-archive-withdrawal';

async function sync(db,request,token,params,includeReflections,env) {
  if(!equalSecret(request.headers.get('authorization'),'Bearer '+token))
    throw fail(401,'UNAUTHORIZED','归档写入凭证无效');
  if(request.method==='GET') {
    const after=params.get('after')??'';
    check(!after||validId(after));
    if(params.get('media')==='1')return audioPlan(db,after,env);
    const kind=params.get('kind');
    check(kind===null||kind==='diary'||kind==='recording');
    const {items,links}=await recordingIndex(storeFor(db),after,env,kind);
    return json({audioProtocol:2,recordingLinks:true,items,links,next:items.length===500?items.at(-1).id:null});
  }
  if(request.method!=='POST')notFound();
  // 先核协议再读正文。日记、单条撤下/解除和每种批次共用这道检查。
  if(request.headers.get('X-Archive-Audio-Version')!=='2')
    throw fail(409,'AUDIO_SYNC_UPGRADE','请统一升级归档同步工具');
  const body=await bodyFor(request);
  const {items,action,id}=body;
  if(['diary-pair-state','diary-pair-verify','diary-pair-challenge','diary-pair-confirm','diary-pair-revoke'].includes(action))return pairOnce(db,request,env,body);
  const mediaAction=['audio-approve','audio-revoke','audio-reauthorize'].includes(action);
  if(Array.isArray(items)&&items.some(item=>item?.kind==='recording'&&
    Array.isArray(item.audio)&&item.audio.some(f=>!validMd5(f?.md5))))
    throw fail(409,'AUDIO_SYNC_UPGRADE','请统一升级归档同步工具并提供音频版本依据');
  if(mediaAction)return reviewAudio(db,items,action,env);
  if(action==='withdraw'||action==='release') {
    check(validId(id)&&items===undefined);
    // 手工撤下不会被下一轮同步覆盖。解除后先重新扫描，绝不直接把旧内容设为公开。
    const result=await mutate(db,async store=>{
      const row=await store.get('SELECT kind,visibility FROM matrix_drive_archive WHERE id=?',id);
      const prior=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',withdrawalActor,id);
      if(!row&&!prior)notFound();
      const state=action==='withdraw'?'withdrawn':'hidden';
      if(row?.visibility===state&&prior)return {replayed:true,written:0};
      check(action==='withdraw'||row?.visibility==='withdrawn'||prior?.response_json==='true');
      const receipt=JSON.stringify(action==='withdraw');
      store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)
        ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json,
        created_at=excluded.created_at`,withdrawalActor,id,digest(receipt),receipt,new Date().toISOString());
      if(row)store.queue('UPDATE matrix_drive_archive SET visibility=? WHERE id=?',state,id);
      if(row?.kind==='diary')await touchCatalog(store,[id]);
      return {written:1};
    });
    return json({written:result.written});
  }
  // 兼容旧同步脚本，不再排队、调用模型或消费旧队列。
  if(action==='voice-backfill'||action==='voice-step') {
    check(items===undefined&&id===undefined);
    return json({disabled:true,queued:0,done:null,left:0});
  }
  check(action===undefined||action==='hide');
  check(Array.isArray(items)&&items.length>0&&items.length<=batchSize);
  if(action==='hide')items.forEach(row=>check(validId(row?.id)&&validHash(row.previous)));
  else items.forEach(item=>validate(item,includeReflections));
  const ids=items.map(item=>item.id);
  check(new Set(ids).size===items.length);
  const result=await mutate(db,async store=>{
    const rows=await store.all(`SELECT id,kind,category,fingerprint,visibility,source,drive_path,audio_json,organized FROM matrix_drive_archive WHERE id IN (${ids.map(()=>'?').join(',')})`,...ids);
    const current=new Map(rows.map(row=>[row.id,row]));
    if(rows.some(row=>row.category==='03-历史录音'))
      throw fail(409,'ARCHIVE_CHANGED','历史录音由独立导入通道维护，普通同步不可改写');
    // 只有条目出现新 ID 时才查跨条目移动。即使来源条目已隐藏，仍不能当全新文件再放行。
    const added=[];
    for(const item of items)if(item.kind==='recording'&&!action) {
      const row=current.get(item.id);
      if(row?.visibility==='public'&&row.fingerprint===item.fingerprint)continue;
      const prior=new Set(JSON.parse(row?.audio_json??'[]').map(file=>file.id));
      for(const file of item.audio)if(!prior.has(file.id))added.push(file.id);
    }
    check(new Set(added).size===added.length);
    const known=new Set(added.length?(await store.all(`SELECT DISTINCT json_extract(f.value,'$.id') AS file_id
      FROM matrix_drive_archive a, json_each(a.audio_json) f WHERE a.kind='recording'
      AND json_extract(f.value,'$.id') IN (SELECT value FROM json_each(?))`,JSON.stringify(added))).map(r=>r.file_id):[]);
    const withdrawn=await store.all(`SELECT key FROM idempotency WHERE actor=? AND response_json='true'
      AND key IN (${ids.map(()=>'?').join(',')})`,withdrawalActor,...ids);
    const blocked=new Set(withdrawn.map(row=>row.key));
    const entries=action?[]:items.filter(item=>!blocked.has(item.id)&&current.get(item.id)?.visibility!=='withdrawn');
    for(const item of entries) {
      const row=current.get(item.id);
      check(!row||row.kind===item.kind);
      if((row?.fingerprint??null)!==item.previous&&!(row?.visibility==='public'&&row.fingerprint===item.fingerprint))
        throw fail(409,'ARCHIVE_CHANGED','归档已有更新，请重新同步');
    }
    const {added:linked,conflict,wait=false}=await linkRecordings(store,entries,current,env);
    // 仅此分支可以出具零写证明。mutate 的 replayed 分支复核 revision 后直接返回，不调用 commit。
    if(conflict)return {replayed:true,conflict:items.indexOf(conflict),wait};
    // 要换正文的日记：按新正文里的录音编号留下还对得上的整理版，旧日记改个标题、删一段，其余段的整理版照旧在。
    const toWrite=entries.filter(item=>{
      const row=current.get(item.id);
      return !(row?.visibility==='public'&&row.fingerprint===item.fingerprint);
    });
    const textEdits=await applyTextEdits(store,env.DAILY_NOTES_OWNER_ID,toWrite);
    const voices=await keptVoices(store,toWrite.map(item=>{
      const edit=item.kind==='diary'?textEdits.get(item.id):null;
      return edit?{...item,body:edit.text}:item;
    }),current);
    const corrections=await applyDiaryIndex(store,env.DAILY_NOTES_OWNER_ID,entries);
    const diaryChanged=[],incoming=[];
    let written=0;
    for(const item of items) {
      const row=current.get(item.id),before=row?.fingerprint??null;
      if(row?.visibility==='withdrawn'||blocked.has(item.id))continue;
      if(action==='hide') {
        if(!row||row.visibility==='hidden')continue;
        if(before!==item.previous)throw fail(409,'ARCHIVE_CHANGED','归档已有更新，请重新同步');
        store.queue("UPDATE matrix_drive_archive SET visibility='hidden' WHERE id=?",item.id);
        if(row.kind==='diary')diaryChanged.push(item.id);
        written++;
        continue;
      }
      if(row?.visibility==='public'&&before===item.fingerprint) {
        if(linked.has(item.id))written++; // 只补关联，不能重写原音频许可。
        continue;
      }
      const diary=item.kind==='diary';
      const correction=diary&&corrections.get(item.id);
      const textEdit=textEdits.get(item.id);
      const bodyText=diary?(textEdit?.text??item.body):null;
      const transcriptText=diary?null:(textEdit?.text??item.transcript);
      let diaryOrganized=voices.get(item.id)?.organized??null;
      if(diary&&textEdit) {
        const parsed=diaryOrganized?JSON.parse(diaryOrganized):{v:1};
        diaryOrganized=JSON.stringify({...parsed,rev:textEdit.rev});
      }
      store.queue(upsert,item.id,item.kind,item.source,correction?.date??item.date,
        correction?weekday(correction.date):diary?item.weekday??weekday(item.date):weekday(item.date),
        correction?.title??item.title,diary?item.score:null,bodyText,diary?null:item.category,diary?null:item.duration_ms,
        transcriptText,diary?diaryOrganized:item.organized,item.drive_path,syncedAudio(item,row,known),
        item.fingerprint);
      if(diary) {
        diaryChanged.push(item.id);
        incoming.push({...item,body:bodyText,date:correction?.date??item.date,title:correction?.title??item.title});
      }
      written++;
    }
    await reconcileBodies(store,env.DAILY_NOTES_OWNER_ID,incoming,diaryChanged);
    if(diaryChanged.length)await touchCatalog(store,diaryChanged);
    return {written,replayed:written===0};
  });
  if(result.conflict!==undefined)return Response.json({
    error:{code:'ARCHIVE_LINK_CONFLICT',message:'录音归属未核实，请复核'},
    atomic:true,written:0,index:result.conflict,wait:result.wait,batch:digest(JSON.stringify({items})),
  },{status:409});
  return json({written:result.written});
}

const summary="id,kind,source,date,weekday,title,score,CASE WHEN score IS NULL THEN '?' ELSE printf('%g',score) END AS score_label,category,duration_ms";

// 声音只在 Drive。放行过、又配好了 Drive 只读身份，才给播放地址。
function playable(id,files,enabled) {
  return files.filter(file=>enabled&&audioState(file)==='approved')
    .map(({name,playId})=>({name,url:'/api/v1/drive-archive/recordings/'+id+'/audio/'+playId}));
}

// 只抽取列表开头的可读内容。详情始终保留完整的 Markdown。
function diarySummary(text) {
  const visible=text.replace(/^\uFEFF/,'').replace(/^---[ \t]*\r?\n[\s\S]*?(?:\n---(?:\r?\n|$)|$)/,'')
    .replace(/<!--[\s\S]*?(?:-->|$)/g,'')
    // 和页面的 web/diary-text.mjs 同一标准：只去掉最末尾格式完全对得上的「原件」附件块。
    .replace(/(?:^|\r?\n)## 原件\r?\n\r?\n\[\[((?:[^\]|\r\n]*[\\/])?([^\]|\\/\r\n]+)\.note\.pdf)\|\2\]\]\r?\n\r?\n!\[\[\1\|\2\]\]\s*$/,'')
    .replace(/^#{1,6}[ \t]+.*$/gm,'')
    .replace(/!\[\[[^\]\n]*(?:\]\]|$)/g,'').replace(/^[ \t]*\[原件\]\([^\n]*\)[ \t]*$/gm,'')
    .replace(/!?(?:\[([^\]\n]*)\]\([^\n)]*\))/g,'$1').replace(/!?\[\[([^\]\n]+)\]\]/g,(_,s)=>s.split('|').at(-1)).replace(/[*_`]/g,'')
    .replace(/\s+/g,' ').trim();
  const chars=Array.from(visible);
  return chars.length>90?chars.slice(0,90).join('')+'…':visible;
}

function sentence(text,q) {
  if(!text)return null;
  // SQLite lower() 只折叠 ASCII；保持 JS 字符偏移和数据库匹配一致。
  const fold=s=>s.replace(/[A-Z]/g,ch=>ch.toLowerCase());
  const start=fold(text).indexOf(fold(q)),end=start+q.length;
  if(start<0)return text;
  const before=text.slice(0,start).split(/[。！？!?；\r\n]/).at(-1);
  const after=text.slice(end).match(/^[^。！？!?；\r\n]*[。！？!?；]?/)[0];
  return (before+text.slice(start,end)+after).trim();
}

async function diaryMonths(store,year,visible) {
  check(year!==null&&/^\d{4}$/.test(year));
  const rows=await store.all(`SELECT substr(date,1,7) AS month,count(*) AS count FROM matrix_drive_archive
    WHERE ${visible} AND kind='diary' AND date BETWEEN ? AND ? GROUP BY substr(date,1,7)`,year+'-01-01',year+'-12-31');
  const counts=new Map(rows.map(row=>[row.month,row.count]));
  const months=Array.from({length:12},(_,i)=>{
    const month=year+'-'+String(i+1).padStart(2,'0');
    return {month,count:counts.get(month)??0};
  });
  return json({year,months,total:rows.reduce((sum,row)=>sum+row.count,0)});
}

// 日记目录：一次给齐编号、日期、标题、分数和内容指纹，不带正文。手机拿着版本号来问，没变就只回一句没变，
// 差得不远就只给变了的（changed）和不再公开的（removed）。
// 整批撤下、关掉反思是直接改库或改开关，不经过同步口，所以版本里另带「反思开没开」和「还有没有公开的」。
async function diaryCatalog(store,known,visible,includeReflections) {
  const saved=await catalogState(store);
  const any=await store.get(`SELECT 1 AS yes FROM matrix_drive_archive WHERE ${visible} AND kind='diary' LIMIT 1`);
  const rest='.'+catalogEdition+(includeReflections?'r':'')+'.'+(any?'':'empty'),version=saved.version+rest;
  if(known===version)return json({version,unchanged:true});
  const fields='id,date,title,score,'+diaryMark+' AS mark';
  const pack=rows=>rows.map(row=>[row.id,row.date,row.title,row.score,row.mark]);
  const at=any?saved.changes.findIndex(change=>change.from+rest===known):-1;
  if(at>=0) {
    const ids=[...new Set(saved.changes.slice(at).flatMap(change=>change.ids))];
    const rows=await store.all(`SELECT ${fields} FROM matrix_drive_archive
      WHERE id IN (${ids.map(()=>'?').join(',')}) AND ${visible} AND +kind='diary'`,...ids);
    const shown=new Set(rows.map(row=>row.id));
    return json({version,changed:pack(rows),removed:ids.filter(id=>!shown.has(id))});
  }
  // 整表走一遍比走日期索引少读一半行（索引一行、正文一行各算一次），排序交给手机。
  const rows=any?await store.all(`SELECT ${fields} FROM matrix_drive_archive
    NOT INDEXED WHERE ${visible} AND kind='diary'`):[];
  return json({version,items:pack(rows)});
}

// 按编号成批取正文。已撤下的不返回，手机据此丢掉旧的。kind 前的加号是让数据库按编号找，不然它会把整类日记读一遍。
async function diaryTexts(store,ids,visible) {
  const list=(ids??'').split(',');
  check(list.length<=batchSize*5&&list.every(validId)&&new Set(list).size===list.length);
  const rows=await store.all(`SELECT id,${diaryMark} AS mark,body,organized FROM matrix_drive_archive
    WHERE id IN (${list.map(()=>'?').join(',')}) AND ${visible} AND +kind='diary'`,...list);
  // 每日录音的整理版跟着正文一起给（按录音段的编号对上），手机存下来，打开日记直接显示，不再现算。
  return json({items:rows.map(({organized,...row})=>{
    const voices=voiceMap(organized);
    return {...row,summary:diarySummary(row.body.slice(0,1280)),...(voices?{voices}:{})};
  })});
}

async function list(store,kind,params,visible,players,access,owner) {
  const filters=[visible,'kind=?'],args=[...access,kind];
  const year=params.get('year'),month=params.get('month'),pending=params.get('pending'),q=params.get('q');
  const limit=Number(params.get('limit')??50),offset=Number(params.get('offset')??0);
  check(Number.isInteger(limit)&&limit>=1&&limit<=100&&Number.isSafeInteger(offset)&&offset>=0);
  const date=params.get('date');
  if(date!==null) {
    check(validDate(date)&&year===null&&month===null&&pending===null);
    filters.push('date=?');
    args.push(date);
  } else if(pending!==null) {
    check(pending==='1'&&year===null&&month===null);
    filters.push('date IS NULL');
  } else if(year!==null||month!==null) {
    check(year===null||/^\d{4}$/.test(year));
    check(month===null||/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&(!year||month.startsWith(year+'-')));
    filters.push('date BETWEEN ? AND ?');
    args.push(month?month+'-01':year+'-01-01',month?month+'-31':year+'-12-31');
  }
  for(const key of ['source','category','drive_path']) {
    const value=params.get(key);
    if(value===null)continue;
    check(kind==='recording'&&value&&value.length<=4096);
    if(key==='source')check(['dedao','haoduoyu'].includes(value));
    if(key==='drive_path')check(safePath(value));
    filters.push(key+'=?');
    args.push(value);
  }

  // 在数据库里截取命中处的上下文，避免跨年查找时把整页长录音原稿搬进 Worker。
  let search='',hits='NULL AS match_field,NULL AS context';
  if(q!==null) {
    check(q.trim()&&q.length<=120&&!q.includes('\0'));
    const fields=kind==='diary'?['title','body']:['title','transcript','organized'];
    // 正文开头的元数据（导入日期、校验码）不算日记内容，搜「2026」不该把每篇都找出来。
    const source=field=>field==='body'?`(CASE WHEN substr(body,1,3)='---' AND instr(substr(body,4),char(10)||'---')>0
      THEN substr(body,instr(substr(body,4),char(10)||'---')+7) ELSE body END)`:field;
    const pos=field=>'instr(lower('+source(field)+'),search.term)';
    // 日记含本机副本的 UNION。允许规划器先算一次常量，避免每篇再遍历搜索词。
    search=(kind==='diary'?' JOIN':' CROSS JOIN')+' (SELECT lower(?) AS term) AS search';
    args.unshift(q);
    filters.push('('+fields.map(field=>pos(field)+'>0').join(' OR ')+')');
    const cases=select=>'CASE '+fields.map(field=>'WHEN '+pos(field)+'>0 THEN '+select(field)).join(' ')+' END';
    hits=cases(field=>"'"+field+"'")+' AS match_field,'+
      cases(field=>'substr('+source(field)+',max(1,'+pos(field)+'-72),length(search.term)+144)')+' AS context';
  }
  // text=1：日记页点开某一天时，那天的录音连原文一起给（只许按天要，一天就几条）。整理稿只拿来认「日记正文里是不是已经写了这条」，
  // 原文够长、存过整理版的再带上整理版（按原文算编号，和网站录的日记录音同一套）。不排队、不问 AI。
  const text=params.get('text');
  check(text===null||text==='1'&&kind==='recording'&&date!==null);
  const extra=kind==='diary'?'substr(body,1,1280) AS opening':'drive_path,audio_json'+(text?',transcript,organized,fingerprint':'');
  const rows=await store.all(`SELECT ${summary},${hits},${extra}
    FROM matrix_drive_archive${search} WHERE ${filters.join(' AND ')} ORDER BY date DESC,id DESC LIMIT ? OFFSET ?`,
    ...args,limit+1,offset);
  const sums=text?await archiveVoiceSummaries(store,rows.slice(0,limit)):null;
  const items=rows.slice(0,limit).map(({context,opening,audio_json,fingerprint,...item})=>{
    const audio=kind==='diary'?[]:playable(item.id,JSON.parse(audio_json),players.has(item.source));
    const voice=sums?.get(item.id);
    const contentHash=text&&kind==='recording'&&item.source==='dedao'&&item.date&&item.category!=='03-历史录音'&&typeof item.transcript==='string'
      ?originalTextHash('archive_recording',item.id,item.date,item.transcript):null;
    return {...item,snippet:sentence(context,q),audio_count:audio.length,
      ...(kind==='diary'?{summary:diarySummary(opening)}:{audio}),...(voice?{voice_summary:voice}:{}),
      ...(contentHash?{content_hash:contentHash}:{})};
  });
  if(text&&owner){
    await archiveEditions(store,owner,items.flatMap((item,i)=>item.source==='dedao'?
      [{item,source:recordingSource('dedao',rows[i],item.voice_summary)}]:[]));
  }
  return json({items,next:rows.length>limit?offset+limit:null});
}

// 日记列表上「这天有录音」的小标记：只给日子和条数，不带内容，一次给全（一天一行）。
// 算日记的录音：得到大脑的语音速记（课堂、长录音不算），加上网站/App 录的日记录音（随手记不算）。
// 网站自己的录音只认站内那份：搬进 Drive 以后的归档条目可能是桌面端随手记，不从归档这边数。
const voiceCategory='01-语音速记';
async function voiceDays(store,visible,ownerArgs,env,withSite) {
  const days=new Map();
  const add=rows=>{for(const {day,n} of rows)if(validDate(day))days.set(day,(days.get(day)??0)+n);};
  add(await store.all(`SELECT date AS day,count(*) AS n FROM matrix_drive_archive
    WHERE ${visible} AND kind='recording' AND source='dedao' AND category=? AND date IS NOT NULL GROUP BY date`,...ownerArgs,voiceCategory));
  // 录音库关着时网站录的那份看不到，这里也不数；主人没配置时不报错，只是不数。
  const owner=withSite&&env.RECORDING_LIBRARY==='1'?(()=>{try {return dailyNotesOwner(env);} catch {return null;}})():null;
  if(owner)add(await store.all(`SELECT business_day AS day,count(*) AS n FROM matrix_recordings
    WHERE user_id=? AND business_day IS NOT NULL AND mode='diary' AND deleted_at IS NULL GROUP BY business_day`,owner));
  return json({days:[...days].sort(([a],[b])=>a<b?-1:a>b?1:0)});
}

export async function handleDriveArchive(db,request,route,env) {
  const token=env.DRIVE_ARCHIVE_SYNC_TOKEN;
  if(env.PUBLIC_BUSINESS_MODE!=='1'||typeof token!=='string'||token.length<32)notFound();
  const params=new URL(request.url).searchParams;
  const includeReflections=env.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS==='1';
  if(route==='/drive-archive/sync'||route==='/drive-archive/sync/v2'&&request.method==='POST')
    return sync(db,request,token,params,includeReflections,env);
  const match=/^\/drive-archive\/(diaries|recordings)(?:\/([\w-]+)(?:\/audio\/([a-f0-9-]{36}))?)?$/.exec(route);
  if(!match||request.method!=='GET')notFound();
  const [,collection,id,part]=match,kind=collection==='diaries'?'diary':'recording';
  const store=kind==='diary'&&env.DAILY_NOTES_OWNER_ID?diaryReader(storeFor(db),env.DAILY_NOTES_OWNER_ID):storeFor(db);
  const read=withSite=>readArchive(store,request,env,kind,id,part,params,includeReflections,withSite);
  try {return await read(true);}
  catch(error) {
    if(kind!=='recording'||!await missingSiteRecordings(store,error))throw error;
    // 尚无站内录音表，仍按原有可见性和筛选条件读取得到，不允许任何站内归档绕过关联核对。
    return read(false);
  }
}
async function readArchive(store,request,env,kind,id,part,params,includeReflections,withSite) {
  // 在下一轮全量核对前，网站关掉开关也要立即停止展示。
  const scope=alias=>withSite?recordingVisible(alias,env):{where:alias+".source='dedao'",args:[]};
  const access=scope('matrix_drive_archive');
  const visible=kind==='recording'?"visibility='public' AND "+access.where:
    !includeReflections
    ?"visibility='public' AND instr(drive_path,'/反思/')=0":"visibility='public'";
  const ownerArgs=kind==='recording'?access.args:[];
  if(!id)return list(store,kind,params,visible,kind==='recording'?audioConfigs(env):null,ownerArgs,env.verifiedLoginUserId);
  if(kind==='diary'&&id==='catalog'&&part===undefined)
    return diaryCatalog(store,params.get('version'),visible,includeReflections);
  if(kind==='diary'&&id==='texts'&&part===undefined)return diaryTexts(store,params.get('ids'),visible);
  if(kind==='diary'&&id==='months'&&part===undefined)return diaryMonths(store,params.get('year'),visible);
  if(kind==='recording'&&id==='days'&&part===undefined)return voiceDays(store,visible,ownerArgs,env,withSite);
  check(validId(id));
  if(part!==undefined) {
    if(kind!=='recording'||!validPlayId(part))notFound();
    // 按本次核准的随机编号取段，旧序号及撤回前的链接一律失效。
    const lookup=`SELECT a.id,a.drive_path,a.source,f.value AS segment
      FROM matrix_drive_archive a,json_each(a.audio_json) f WHERE a.id=? AND a.kind='recording'
      AND a.visibility='public' AND ${scope('a').where} AND json_extract(f.value,'$.playId')=?`;
    const row=await store.get(lookup,id,...ownerArgs,part);
    if(!row?.segment)notFound();
    const file=JSON.parse(row.segment);
    if(audioState(file)!=='approved')notFound();
    const response=await playArchiveAudio(request,env,row,file);
    // 这一块已经整块取到。若取的时候站内刚撤回或换段，一个字节也不发。
    if(response.ok&&(await store.get(lookup,id,...ownerArgs,part))?.segment!==row.segment)notFound();
    return response;
  }
  const row=await store.get(`SELECT ${summary},drive_path,body,transcript,organized,audio_json,fingerprint
    FROM matrix_drive_archive WHERE ${visible} AND kind=? AND id=?`,...ownerArgs,kind,id);
  if(!row)notFound();
  const {audio_json,fingerprint,...detail}=row,audio=JSON.parse(audio_json);
  if(env.verifiedLoginUserId&&kind==='recording'&&row.source==='dedao'){
    const voice=row.category===voiceCategory?(await archiveVoiceSummaries(store,[row])).get(id):null;
    Object.assign(detail,await websiteEdition(store,env.verifiedLoginUserId,recordingSource('dedao',row,voice)));
  }
  const contentHash=kind==='diary'&&!row.id.startsWith('local_')&&row.date&&typeof row.body==='string'
    ?originalTextHash('diary',row.id,row.date,row.body)
    :kind==='recording'&&row.source==='dedao'&&row.date&&row.category!=='03-历史录音'&&typeof row.transcript==='string'
      ?originalTextHash('archive_recording',row.id,row.date,row.transcript):null;
  return json({...detail,audio:kind==='recording'?playable(row.id,audio,audioConfigs(env).has(row.source)):[],
    ...(contentHash?{content_hash:contentHash}:{})});
}
