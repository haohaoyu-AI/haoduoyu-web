// 日记正文、得到录音原文、站内录音转写的「按处替换」错词修正（不开放整篇改写）。
// 每次替换都在持久回执表留一版（actor = diary-input:<owner>，key = orig-rev:...），改前原文每一版都能精确找回：
// 每条原文第一版存整篇，之后只存改动处，读的时候从整篇起逐版推出来，每版用 previous_hash 核对。
// 随现有 v22/v23 私人备份导出恢复，不新增表、不泄露进 /api/v1/audit。
// 同时记录 Drive 归档条目的替换清单（orig-edits:...），同步重导或备份恢复后仍可保住错词修正。
import {bodyFor,digest,fail,now} from './security.mjs';
import {storeFor,mutate} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {visibleDiary} from './muse-week.mjs';
import {saved,voiceMap} from './diary-voice.mjs';
import {touchCatalog} from './diary-catalog.mjs';
import {visibleRecordingFolders} from './recording-links.mjs';
import {limitNoteWrites} from './public-note-access.mjs';
import {beijingDay} from './lib/time.mjs';
import {driveId,inputRisks,validDate} from '../shared/drive-archive.mjs';
import {voiceKey,voiceParts} from '../shared/diary-voice.mjs';

const KINDS=Object.freeze(['diary','archive_recording','recording']);
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const MAX_TERM=80,MAX_CONTEXT=200,MIN_CONTEXT=2,MAX_TEXT_BYTES=512*1024,MAX_EDITS_PER_ITEM=200;
const CONTROL=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const actorKey=owner=>'diary-input:'+owner;
const revPrefix=(kind,id)=>'orig-rev:'+kind+':'+id+':';
const editsKey=(kind,id)=>'orig-edits:'+kind+':'+id;
const padRev=n=>String(n).padStart(6,'0');

export function originalTextHash(kind,id,date,text) {
  return digest(JSON.stringify(['original-text',kind,String(id),String(date),String(text??'')]));
}

export function textReplaceEnabled(env) {
  return env.DIARY_PAGE==='1'&&env.RECORDING_LIBRARY==='1'&&
    env.DRIVE_ARCHIVE_PRIVATE_READ==='1'&&typeof env.DRIVE_ARCHIVE_SYNC_TOKEN==='string'&&
    env.DRIVE_ARCHIVE_SYNC_TOKEN.length>=32;
}

function parseOrganizedObject(raw) {
  if(typeof raw!=='string'||!raw)return null;
  try {
    const parsed=JSON.parse(raw);
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:null;
  } catch {return null;}
}

function validPiece(value,max,allowEmpty=false) {
  if(typeof value!=='string'||!value.isWellFormed()||CONTROL.test(value))return false;
  const len=[...value].length;
  return (allowEmpty||len>=1)&&len<=max;
}

function validateInput(body) {
  if(!body||typeof body!=='object'||Array.isArray(body))throw fail(400,'VALIDATION_ERROR','请提供有效的替换参数');
  const allowed=['date','id','kind','expected_hash','old_text','new_text','context_before','context_after'];
  if(Object.keys(body).some(key=>!allowed.includes(key)))
    throw fail(400,'VALIDATION_ERROR','存在不支持的字段，仅允许 date、id、kind、expected_hash、old_text、new_text、context_before、context_after');
  const {date,id,kind,expected_hash:expected,old_text:oldText,new_text:newText}=body;
  const contextBefore=body.context_before===undefined?'':body.context_before;
  const contextAfter=body.context_after===undefined?'':body.context_after;
  if(!validDate(date)||date>beijingDay(Date.now()))
    throw fail(400,'VALIDATION_ERROR','请提供不晚于今天的北京时间日期（YYYY-MM-DD）');
  if(typeof id!=='string'||!id||!(UUID.test(id)||driveId.test(id)))
    throw fail(400,'VALIDATION_ERROR','条目 id 格式无效');
  if(kind!==undefined&&!KINDS.includes(kind))
    throw fail(400,'VALIDATION_ERROR','kind 须为 diary、archive_recording 或 recording');
  if(typeof expected!=='string'||!HASH.test(expected))
    throw fail(400,'VALIDATION_ERROR','请先读取最新原文并提供 64 位 expected_hash');
  if(!validPiece(oldText,MAX_TERM)||!oldText.trim()||oldText.includes('<!--'))
    throw fail(400,'VALIDATION_ERROR','old_text 须为 1–80 字的非空纯文字');
  if(!validPiece(newText,MAX_TERM)||!newText.trim()||newText.includes('<!--')||/\bhdys?_[a-f0-9]{64}/i.test(newText))
    throw fail(400,'VALIDATION_ERROR','new_text 须为 1–80 字的非空纯文字');
  if(newText===oldText)
    throw fail(400,'VALIDATION_ERROR','新词与原词相同，无需替换');
  if(inputRisks(newText).length)
    throw fail(400,'SENSITIVE_TEXT','新词含疑似敏感凭据，已拒绝修改');
  if(!validPiece(contextBefore,MAX_CONTEXT,true)||!validPiece(contextAfter,MAX_CONTEXT,true))
    throw fail(400,'VALIDATION_ERROR','前后文须为不超过 200 字的纯文字');
  if([...contextBefore.trim()].length+[...contextAfter.trim()].length<MIN_CONTEXT)
    throw fail(400,'VALIDATION_ERROR','必须提供至少 2 字的前后文（context_before 或 context_after）精确定位替换位置');
  return {date,id,kind:kind??null,expected,oldText,newText,contextBefore,contextAfter};
}

// 防止替换落入日记 YAML 元数据或归档 HTML 注释标记内部。
function protectedDiaryRanges(body) {
  const ranges=[];
  const frontmatter=/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
  if(frontmatter)ranges.push([0,frontmatter[0].length]);
  for(const match of body.matchAll(/<!--[\s\S]*?-->/g))ranges.push([match.index,match.index+match[0].length]);
  return ranges;
}

function applySingleReplacement(source,{oldText,newText,contextBefore,contextAfter},isDiary) {
  const needle=contextBefore+oldText+contextAfter;
  const hits=[];
  let pos=0;
  while((pos=source.indexOf(needle,pos))!==-1) {
    hits.push(pos);
    if(hits.length>1)break;
    pos+=1;
  }
  if(hits.length===0)throw fail(409,'TEXT_NOT_FOUND','原文中未找到匹配该前后文与原词的位置，未做修改');
  if(hits.length>1)throw fail(409,'TEXT_AMBIGUOUS','前后文在原文中匹配到多处位置，请提供更长的前后文精确定位，未做修改');
  const start=hits[0]+contextBefore.length,end=start+oldText.length;
  if(isDiary) {
    for(const [a,b] of protectedDiaryRanges(source)) {
      if(start<b&&end>a)throw fail(400,'PROTECTED_MARKER','不能修改日记头部元数据或归档标记，请缩小范围至正文');
    }
  }
  const updated=source.slice(0,start)+newText+source.slice(end);
  if(Buffer.byteLength(updated,'utf8')>MAX_TEXT_BYTES)
    throw fail(413,'TEXT_TOO_LARGE','替换后正文超过允许上限');
  return {updated,index:start};
}

async function resolveTarget(store,env,owner,{date,id,kind}) {
  const found=[];
  if(!kind||kind==='diary') {
    const row=await store.get('SELECT id,date,title,fingerprint,body,organized FROM matrix_drive_archive WHERE '+
      visibleDiary(env)+' AND id=? AND date=? AND body IS NOT NULL',id,date);
    if(row)found.push({kind:'diary',row,text:row.body});
  }
  if(!kind||kind==='archive_recording') {
    const row=await store.get(`SELECT id,date,title,fingerprint,transcript,category FROM matrix_drive_archive
      WHERE kind='recording' AND source='dedao' AND visibility='public' AND coalesce(category,'')<>'03-历史录音'
        AND id=? AND date=? AND transcript IS NOT NULL`,id,date);
    if(row)found.push({kind:'archive_recording',row,text:row.transcript});
  }
  if((!kind||kind==='recording')&&UUID.test(id)) {
    const row=await store.get(`SELECT * FROM matrix_recordings
      WHERE id=? AND user_id=? AND business_day=? AND status='done' AND deleted_at IS NULL AND transcript IS NOT NULL`,
      id.toLowerCase(),owner,date);
    if(row)found.push({kind:'recording',row,text:row.transcript});
  }
  if(!found.length)throw fail(404,'NOT_FOUND','找不到对应日期和编号的可修正原文，请核对 date、id 和 kind');
  if(found.length>1)throw fail(400,'AMBIGUOUS_TARGET','该编号对应多种条目，请明确指定 kind（diary、archive_recording 或 recording）');
  return found[0];
}

async function copyVoiceSummaryIfNeeded(store,oldKey,newKey,inlineSections=null) {
  if(!oldKey||!newKey||oldKey===newKey)return null;
  const existing=await saved(store,[oldKey,newKey]);
  const sections=inlineSections??existing.get(oldKey)??null;
  if(!sections)return null;
  if(!existing.has(newKey)) {
    const targetId='diary-voice:'+newKey;
    const oldRow=await store.get('SELECT detail_json FROM audit WHERE id=?', 'diary-voice:'+oldKey);
    const detail=oldRow?.detail_json??JSON.stringify({v:1,sections,model:'carried'});
    store.queue("INSERT OR IGNORE INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,'diary-voice','diary-voice.summary',?,?,?)",
      targetId,targetId,detail,now());
  }
  return existing.get(newKey)??sections;
}

async function nextDiaryOrganized(store,row,newBody) {
  const prevObj=parseOrganizedObject(row.organized);
  const oldVoices=voiceMap(row.organized)||{};
  const oldParts=voiceParts(row.body,row.title);
  const newParts=voiceParts(newBody,row.title);
  const nextVoices={};
  const pairable=oldParts.length===newParts.length;
  for(let i=0;i<newParts.length;i++) {
    const part=newParts[i];
    if(Object.hasOwn(oldVoices,part.key)) {
      nextVoices[part.key]=oldVoices[part.key];
      continue;
    }
    if(pairable&&oldParts[i].key!==part.key) {
      const carried=await copyVoiceSummaryIfNeeded(store,oldParts[i].key,part.key,oldVoices[oldParts[i].key]??null);
      if(carried)nextVoices[part.key]=carried;
    }
  }
  const rev=(Number.isSafeInteger(prevObj?.rev)&&prevObj.rev>=1?prevObj.rev:0)+1;
  return JSON.stringify({v:1,...(Object.keys(nextVoices).length?{voices:nextVoices}:{}),rev});
}

// 按版本顺序给每一版补上改前全文。带 previous_text 的（旧格式，或新格式里存整篇的那几版）直接用；
// 没带的由上一版推出：上一版改前全文 + index（JS 的 UTF-16 下标）+ old_text + new_text。
// 每一版都用 previous_hash 核对，对不上就给 null，绝不给没核对过的文字。
export function resolveRevisions(revisions) {
  let last=null;
  return revisions.map(item=>{
    const full=typeof item.previous_text==='string';
    let text=null;
    if(full)text=item.previous_text;
    else if(last&&last.rev===item.rev-1&&last.new_hash===item.previous_hash&&
      last.text.startsWith(last.old_text,last.index))
      text=last.text.slice(0,last.index)+last.new_text+last.text.slice(last.index+last.old_text.length);
    if(text!==null&&originalTextHash(item.kind,item.id,item.date,text)!==item.previous_hash)text=null;
    last=text===null?null:{...item,text};
    return text;
  });
}

// 对外的样子和每版都存整篇时一样，字段先后也一样；推不出来的那一版明说。
function revisionView(item,text) {
  const {kind,id,date,rev,previous_hash,new_hash,previous_text:_,previous_text_from:__,...rest}=item;
  return {kind,id,date,rev,previous_hash,new_hash,previous_text:text,
    ...(text===null?{previous_text_error:'这一版的改前全文没有通过核对，未返回；改动处仍可参考'}:{}),...rest};
}

async function readHistory(db,request,env,grant) {
  const query=new URL(request.url).searchParams;
  if([...query.keys()].some(k=>!['date','id','kind'].includes(k)))
    throw fail(400,'VALIDATION_ERROR','只接受 date、id 和可选 kind 参数');
  const date=query.get('date'),id=query.get('id'),kind=query.get('kind');
  if(!validDate(date)||date>beijingDay(Date.now())||typeof id!=='string'||!id||!(UUID.test(id)||driveId.test(id))||
    kind!==null&&!KINDS.includes(kind))
    throw fail(400,'VALIDATION_ERROR','请核对 date、id 和 kind');
  const owner=grant.userId,who=actorKey(owner),store=storeFor(db);
  const target=await resolveTarget(store,env,owner,{date,id,kind:kind??null});
  const prefix=revPrefix(target.kind,target.row.id);
  const rows=await store.all('SELECT key,response_json,created_at FROM idempotency WHERE actor=? AND key>=? AND key<? ORDER BY key ASC',
    who,prefix,prefix+'~');
  const revisions=rows.map(row=>JSON.parse(row.response_json));
  const texts=resolveRevisions(revisions);
  return reply({
    kind:target.kind,id:target.row.id,date,
    current_hash:originalTextHash(target.kind,target.row.id,date,target.text),
    revision_count:revisions.length,
    revisions:revisions.map((item,index)=>revisionView(item,texts[index])),
  });
}

export async function textReplace(db,request,env,grant) {
  if(!grant||(!grant.mcp&&!grant.session)||!textReplaceEnabled(env))
    throw fail(403,'FORBIDDEN','未开放原文错词替换');
  if(request.method==='GET')return readHistory(db,request,env,grant);
  if(request.method!=='POST'||new URL(request.url).search)
    throw fail(400,'VALIDATION_ERROR','请使用 POST 提交替换参数');
  const input=validateInput(await bodyFor(request));
  const owner=grant.userId,who=actorKey(owner);
  limitNoteWrites('text-replace:'+owner,'notes');
  const result=await mutate(db,async store=>{
    const target=await resolveTarget(store,env,owner,input);
    const {kind,row,text:before}=target;
    const beforeHash=originalTextHash(kind,row.id,input.date,before);
    if(beforeHash!==input.expected)
      throw fail(409,'TEXT_CHANGED','原文已变化或 expected_hash 不匹配，请先回读最新原文和 content_hash 再替换');
    const {updated,index}=applySingleReplacement(before,input,kind==='diary');
    const afterHash=originalTextHash(kind,row.id,input.date,updated);
    const prefix=revPrefix(kind,row.id);
    const last=await store.get(`SELECT key,request_hash,json_extract(response_json,'$.drive_state') AS drive_state
      FROM idempotency WHERE actor=? AND key>=? AND key<? ORDER BY key DESC LIMIT 1`,
      who,prefix,prefix+'~');
    const rev=last?Number(last.key.slice(prefix.length))+1:1;
    if(!Number.isSafeInteger(rev)||rev>MAX_EDITS_PER_ITEM)
      throw fail(409,'EDIT_LIMIT','该条目错词修正已达上限，请直接编辑原件');
    // 接着上一版改的只存改动处。第一版、中间经别的途径变过（哈希接不上，含改了归属日期）的，重新存整篇。
    // 归档后第一次改词也存整篇：archivedTranscript 直接取这一版，不必推。
    const chained=last?.request_hash===beforeHash&&!(kind==='recording'&&row.drive_state==='done'&&last.drive_state!=='done');
    const stamp=now();
    const snapshot={
      kind,id:row.id,date:input.date,rev,
      previous_hash:beforeHash,new_hash:afterHash,
      ...(chained?{previous_text_from:rev-1}:{previous_text:before}),
      old_text:input.oldText,new_text:input.newText,
      context_before:input.contextBefore,context_after:input.contextAfter,
      ...(kind==='recording'?{drive_state:row.drive_state||'none',audio_store:row.audio_store||'none'}:{}),
      index,by:grant.session?'user:'+owner:'key:'+grant.id,edited_at:stamp,
    };
    store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)',
      who,prefix+padRev(rev),afterHash,JSON.stringify(snapshot),stamp);
    let version=null;
    if(kind==='diary') {
      const organized=await nextDiaryOrganized(store,row,updated);
      store.queue("UPDATE matrix_drive_archive SET body=?,organized=? WHERE id=? AND fingerprint=? AND kind='diary' AND visibility='public'",
        updated,organized,row.id,row.fingerprint);
      store.expectChange();
      await touchCatalog(store,[row.id]);
    } else if(kind==='archive_recording') {
      await copyVoiceSummaryIfNeeded(store,voiceKey(before),voiceKey(updated));
      store.queue("UPDATE matrix_drive_archive SET transcript=? WHERE id=? AND fingerprint=? AND kind='recording' AND source='dedao' AND visibility='public'",
        updated,row.id,row.fingerprint);
      store.expectChange();
    } else {
      if(row.mode==='diary')await copyVoiceSummaryIfNeeded(store,voiceKey(before),voiceKey(updated));
      version=row.version+1;
      store.queue(`UPDATE matrix_recordings SET transcript=?,version=?,updated_at=?
        WHERE id=? AND user_id=? AND version=? AND status='done' AND deleted_at IS NULL`,
        updated,version,Date.parse(stamp),row.id,owner,row.version);
      store.expectChange();
      const linked=(await visibleRecordingFolders(store,owner,[row],env).catch(()=>new Map())).get(row.id);
      if(linked) {
        const archiveRow=await store.get("SELECT id,fingerprint,transcript FROM matrix_drive_archive WHERE id=? AND kind='recording' AND source='haoduoyu' AND visibility='public'",linked);
        if(archiveRow&&archiveRow.transcript===before) {
          store.queue("UPDATE matrix_drive_archive SET transcript=? WHERE id=? AND fingerprint=? AND kind='recording' AND source='haoduoyu' AND visibility='public'",
            updated,archiveRow.id,archiveRow.fingerprint);
        }
      }
    }
    if(kind==='diary'||kind==='archive_recording') {
      const eKey=editsKey(kind,row.id);
      const priorRow=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',who,eKey);
      const prior=priorRow?JSON.parse(priorRow.response_json):null;
      // 即使原件指纹变过也接着旧清单追加，只刷新 base_fingerprint；applyTextEdits 会自动跳过不再命中的旧条目。
      const prevEdits=Array.isArray(prior?.edits)?prior.edits:[];
      const ledger={base_fingerprint:row.fingerprint,rev,edits:[...prevEdits,
        {oldText:input.oldText,newText:input.newText,contextBefore:input.contextBefore,contextAfter:input.contextAfter}]};
      store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)
        ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json,created_at=excluded.created_at`,
        who,eKey,afterHash,JSON.stringify(ledger),stamp);
    }
    return {
      actor:diaryActor(grant),
      data:{
        kind,id:row.id,date:input.date,
        replaced:true,revision:rev,
        previous_hash:beforeHash,content_hash:afterHash,
        ...(version!==null?{version}:{}),
        old_text:input.oldText,new_text:input.newText,
      },
    };
  });
  return reply(result.data);
}

// Drive 同步重导或备份恢复后，按保存的替换记录把错词修正叠加到相同来源文本上。
export async function applyTextEdits(store,owner,items) {
  if(!owner||!items.length)return new Map();
  const keys=[];
  for(const item of items) {
    if(item.kind==='diary')keys.push(editsKey('diary',item.id));
    else if(item.kind==='recording'&&item.source==='dedao')keys.push(editsKey('archive_recording',item.id));
  }
  if(!keys.length)return new Map();
  const rows=await store.all('SELECT key,response_json FROM idempotency WHERE actor=? AND key IN (SELECT value FROM json_each(?))',
    actorKey(owner),JSON.stringify(keys));
  const byKey=new Map(rows.map(row=>[row.key,JSON.parse(row.response_json)]));
  const result=new Map();
  for(const item of items) {
    const kind=item.kind==='diary'?'diary':item.kind==='recording'&&item.source==='dedao'?'archive_recording':null;
    if(!kind)continue;
    const ledger=byKey.get(editsKey(kind,item.id));
    if(!ledger||!Array.isArray(ledger.edits)||!ledger.edits.length)continue;
    let text=kind==='diary'?item.body:item.transcript;
    if(typeof text!=='string')continue;
    let applied=0;
    for(const edit of ledger.edits) {
      try {
        text=applySingleReplacement(text,edit,kind==='diary').updated;
        applied++;
      } catch {
        // 如果 Drive 原文件本身已由主人在外部改过，未命中的旧替换静默跳过，继续尝试后续替换，不阻塞同步。
      }
    }
    if(applied>0)result.set(item.id,{text,rev:ledger.rev||applied});
  }
  return result;
}

// 每日回听接回比对云盘「语音转文字.md」「本条说明.md」时，若录音归档后（drive_state='done'）才改过错词，
// 取「归档后第一次改词之前」的原文来算大小和摘要；若仅在归档前改过词，云盘本就是改后文字，返回 null 沿用现稿。
export async function archivedTranscript(store,owner,id) {
  if(!owner||!id)return null;
  const prefix=revPrefix('recording',id),who=actorKey(owner);
  const first=await store.get(`SELECT key FROM idempotency
    WHERE actor=? AND key>=? AND key<? AND json_extract(response_json,'$.drive_state')='done'
    ORDER BY key ASC LIMIT 1`,who,prefix,prefix+'~');
  if(!first)return null;
  // 写入时这一版一定存整篇；万一没有，就从前面的版本推。推不出来要报错，不能当成「归档后没改过」。
  const rows=await store.all(`SELECT response_json FROM idempotency WHERE actor=? AND key<=? AND key>=coalesce((
    SELECT max(key) FROM idempotency WHERE actor=? AND key>=? AND key<=? AND json_type(response_json,'$.previous_text')='text'),?)
    ORDER BY key ASC`,who,first.key,who,prefix,first.key,prefix);
  const text=resolveRevisions(rows.map(row=>JSON.parse(row.response_json))).at(-1)??null;
  if(text===null)throw fail(409,'DIARY_TRANSFER_CONFLICT','归档时的原文没有通过历史核对，请先查这条录音的改词历史');
  return text;
}
