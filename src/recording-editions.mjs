// 私人录音副本。只在调用方已核实原记录可见以后按来源和编号读取。
// 内容按摘要分块去重，当前版由最大序号确定。版本、正文和重试回执同一笔提交，随私人备份还原。
import {digest,fail,now} from './security.mjs';
import {diaryActor} from './muse.mjs';
import {inputRisks} from '../shared/drive-archive.mjs';
import {organizedMarkdown} from './recording-organize.mjs';
import {summaryMarkdown} from '../shared/diary-voice.mjs';

const actor=owner=>'diary-input:'+owner;
const keyOf=(kind,id)=>'recording-edition:'+kind+':'+id+':';
const revKey=n=>String(n).padStart(10,'0');
const textKey=hash=>'recording-text:'+hash+':';
const hash=value=>digest(JSON.stringify(value));
const missing=()=>fail(404,'EDITION_NOT_FOUND','没有这一版录音文字');
export const changed=()=>fail(409,'RECORDING_CHANGED','原件或助理稿已更新，请从头回读核对');
const invalid=()=>fail(400,'INVALID_EDITION','请核对录音、版本、保存编号与稿件内容');
const fields=['transcript','summary'];
// 历史清单不在私人备份内。空库重导会换播放编号，原来的来源键（含站主）和原声摘要才是稳定身份。
const historyParts=row=>[row.key,row.file?.approvedSha256];
export function historyIdentity(row) {
  const parts=historyParts(row);
  return !row.duplicate&&parts.every(x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x))?hash(parts):null;
}
const stableId=identity=>'v2-'+identity;
const cut=(text,start,size)=>{
  let end=Math.min(text.length,start+size);
  if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
  return text.slice(start,end);
};

export function recordingSource(kind,row,voice) {
  let summary=row.organized||'';
  if(kind==='site'&&summary) {
    try {const org=JSON.parse(summary);summary=org?.markdown||organizedMarkdown(org);} catch {summary='';}
  }
  if(voice?.sections)summary=summaryMarkdown(voice.sections)??voice.sections.map(s=>[s.title,...s.points].join('\n')).join('\n\n');
  if(kind==='history')summary=row.ai_summary||'';
  const transcript=row.transcript||'';
  const identity=kind==='site'?[row.created_at,row.started_at,row.source,row.mode]:
    kind==='history'?historyParts(row):[row.id];
  if(kind==='history'&&!historyIdentity(row))throw changed();
  return {kind,id:row.id,transcript,summary,identity:hash(identity),
    baseline:hash([identity,transcript,summary,kind==='site'?null:row.fingerprint])};
}

async function lookup(store,owner,kind,id,revision) {
  const prefix=keyOf(kind,id);
  const row=revision===undefined?
    await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key>=? AND key<? ORDER BY key DESC LIMIT 1',actor(owner),prefix,prefix+'~'):
    await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor(owner),prefix+revKey(revision));
  return row&&JSON.parse(row.response_json);
}
export async function editionIds(store,owner,kind,ids) {
  if(!ids.length||!owner)return new Set();
  const keys=ids.map(id=>keyOf(kind,id)+revKey(1));
  const rows=await store.all('SELECT key FROM idempotency WHERE actor=? AND key IN (SELECT value FROM json_each(?))',actor(owner),JSON.stringify(keys));
  const present=new Set(rows.map(r=>r.key));
  return new Set(ids.filter((id,i)=>present.has(keys[i])));
}
// 自动存入时碎碎念与录音同号。手动关联可以跨天、改绑，另记一个按碎碎念编号查找的指针。
// 只有已存第一版时才写。旧指针不能触发展示，下次读取仍核对当前关联、主人、可见性和版本。
const notePrefix=id=>'recording-note:'+id+':';
export function linkNoteEdition(store,owner,id,noteId) {
  if(!noteId||noteId===id)return;
  const encoded=JSON.stringify(id);
  store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at)
    SELECT actor,?,?,?,status,created_at FROM idempotency WHERE actor=? AND key=?
    ON CONFLICT(actor,key) DO NOTHING`,notePrefix(noteId)+id,digest(encoded),encoded,actor(owner),keyOf('site',id)+revKey(1));
}
// 按当页编号和当天录音索引一次找全（含旧版同日关联），不遍历往日录音、版本或正文。
export async function linkedNoteCopies(store,owner,rows) {
  if(!rows.length)return;
  const ids=JSON.stringify(rows.map(row=>row.id));
  const links=await store.all(`WITH candidates(id) AS (
    SELECT value FROM json_each(?)
    UNION SELECT id FROM matrix_recordings WHERE user_id=? AND business_day=? AND mode='note'
    UNION SELECT substr(k.key,-36) FROM json_each(?) n CROSS JOIN matrix_idempotency k
      ON k.actor=? AND k.key>=n.value AND k.key<n.value||'~')
    SELECT r.id,r.note_entry_id FROM candidates c CROSS JOIN matrix_recordings r ON r.id=c.id
    CROSS JOIN matrix_idempotency v ON v.actor=? AND v.key=?||r.id||?
    WHERE r.note_entry_id IN (SELECT value FROM json_each(?))
    AND r.user_id=? AND r.mode='note' AND r.status='done' AND r.deleted_at IS NULL
    ORDER BY r.started_at DESC,r.id`,ids,owner,rows[0].date,JSON.stringify(rows.map(row=>notePrefix(row.id))),
    actor(owner),actor(owner),'recording-edition:site:',':'+revKey(1),ids,owner).catch(async error=>{
      // 老库第一次打开录音功能才建表。只在明确报缺表且库里确实没有录音表时跳过，正常读不额外扫表结构。
      if(/\bno such table:\s*(?:main\.)?matrix_recordings\b/i.test(String(error?.message))&&
         !await store.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='matrix_recordings'"))return [];
      throw error;
    });
  const notes=new Map(rows.map(row=>[row.id,row]));
  for(const link of links)(notes.get(link.note_entry_id).recording_copies??=[]).push(link.id);
}
// 旧稿按播放 UUID 存放。只在本人的旧版范围内按第 1 版已有的完整身份核对，不猜标题、日期或当前播放编号。
export async function historyEditionIds(store,owner,identities) {
  const wanted=[...new Set(identities.filter(Boolean))],found=new Map();
  if(!owner||!wanted.length)return found;
  const present=await editionIds(store,owner,'history',wanted.map(stableId));
  const legacy=wanted.filter(identity=>{
    if(!present.has(stableId(identity)))return true;
    found.set(identity,stableId(identity));
    return false;
  });
  if(!legacy.length)return found;
  const root='recording-edition:history:';
  const rows=await store.all(`SELECT key,json_extract(response_json,'$.identity') AS identity FROM idempotency
    WHERE actor=? AND key>=? AND key<? AND length(key)=? AND substr(key,-11)=? AND json_extract(response_json,'$.identity') IN
    (SELECT value FROM json_each(?))`,actor(owner),root+'0',root+'g',root.length+47,':'+revKey(1),JSON.stringify(legacy));
  for(const {key,identity} of rows) {
    const id=key.slice(root.length,root.length+36);
    if(uuid.test(id))found.set(identity,found.has(identity)?null:id);
  }
  return found;
}
async function editionId(store,owner,source) {
  if(source.kind!=='history')return source.id;
  const found=await historyEditionIds(store,owner,[source.identity]);
  const id=found.get(source.identity);
  if(id===null)throw changed();
  return id??stableId(source.identity);
}
function put(store,owner,key,value,stamp,ignore=false) {
  const encoded=JSON.stringify(value);
  store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)'+
    (ignore?' ON CONFLICT(actor,key) DO NOTHING':''),actor(owner),key,digest(encoded),encoded,stamp);
}
function saveText(store,owner,text,stamp) {
  const ref=digest(text);
  for(let i=0,n=0;i<text.length;n++){
    // 两份 2 MiB 长稿（原件和新稿）同时落库也只需至多 36 个分块。
    const piece=cut(text,i,120000);
    put(store,owner,textKey(ref)+revKey(n),piece,stamp,true);
    i+=piece.length;
  }
  return ref;
}
async function loadText(store,owner,ref) {
  if(ref===digest(''))return '';
  const prefix=textKey(ref);
  const rows=await store.all('SELECT response_json FROM idempotency WHERE actor=? AND key>=? AND key<? ORDER BY key',actor(owner),prefix,prefix+'~');
  const text=rows.map(row=>JSON.parse(row.response_json)).join('');
  if(digest(text)!==ref)throw fail(409,'EDITION_INCOMPLETE','稿件分块不完整，请核对备份');
  return text;
}
function info(row) {
  const {revision,operation,at,restored_from}=row;
  return {revision,operation,at,restored_from,summary_outdated:!!row.summary_for&&row.summary_for!==row.transcript};
}
function original(source) {
  return {revision:0,operation:'original',at:null,identity:source.identity,baseline:source.baseline,
    transcript:digest(source.transcript),summary:digest(source.summary),summary_for:source.summary?digest(source.transcript):null};
}
// 页面只把助理写过的字段作为副本显示。原稿和原总结继续走原有读取路径。
export async function websiteEdition(store,owner,source) {
  const latest=await lookup(store,owner,source.kind,await editionId(store,owner,source));
  if(!latest||latest.identity!==source.identity)return {};
  const copy={...info(latest),source_changed:latest.baseline!==source.baseline};
  for(const field of fields)if(latest.edited.includes(field))copy[field]=await loadText(store,owner,latest[field]);
  return {recording_copy:copy};
}
// 日记一次带回一页语音速记。先按主键找每条最新的版本，再成批取这些版本实际引用的文字。
export async function archiveEditions(store,owner,rows) {
  if(!owner||!rows.length)return;
  const prefixes=rows.map(({source})=>keyOf(source.kind,source.id));
  const heads=await store.all(`SELECT k.key AS idx,
    (SELECT response_json FROM idempotency WHERE actor=? AND key>=k.value AND key<k.value||'~' ORDER BY key DESC LIMIT 1) AS head
    FROM json_each(?) k`,actor(owner),JSON.stringify(prefixes));
  const pending=[],refs=new Set();
  for(const {idx,head} of heads)if(head) {
    const latest=JSON.parse(head),{item,source}=rows[idx];
    if(latest.identity!==source.identity)continue;
    const copy={...info(latest),source_changed:latest.baseline!==source.baseline};
    item.recording_copy=copy;
    for(const field of fields)if(latest.edited.includes(field)) {
      pending.push({copy,field,ref:latest[field]});
      refs.add(latest[field]);
    }
  }
  if(!refs.size)return;
  const hashes=[...refs],texts=hashes.map(()=>[]);
  const pieces=await store.all(`SELECT k.key AS idx,t.response_json FROM json_each(?) k
    CROSS JOIN matrix_idempotency t ON t.actor=? AND t.key>=k.value AND t.key<k.value||'~' ORDER BY k.key,t.key`,
    JSON.stringify(hashes.map(textKey)),actor(owner));
  for(const {idx,response_json} of pieces)texts[idx].push(JSON.parse(response_json));
  const values=new Map(hashes.map((ref,i)=>{
    const text=texts[i].join('');
    if(digest(text)!==ref)throw fail(409,'EDITION_INCOMPLETE','稿件分块不完整，请核对备份');
    return [ref,text];
  }));
  for(const {copy,field,ref} of pending)copy[field]=values.get(ref);
}
export async function editionState(store,owner,source) {
  const id=await editionId(store,owner,source);
  const latest=await lookup(store,owner,source.kind,id);
  if(latest&&latest.identity!==source.identity)throw changed();
  const base=original(source),current=latest||base;
  // 同一条来自 Drive 的原文可能重导。未编辑字段跟随新原件，点名读取历史版时仍还原当时的整份快照。
  if(latest){
    for(const field of fields)if(!latest.edited.includes(field))current[field]=base[field];
    if(!latest.edited.includes('summary'))current.summary_for=base.summary_for;
  }
  const content_hash=hash([owner,source.kind,source.id,source.baseline,source.guard,current]);
  return {current,content_hash,editionId:id,source_changed:current.baseline!==source.baseline};
}
export async function readEdition(store,owner,source,state,body) {
  const {field='transcript',offset=0,limit=12000,revision}=body;
  if(!fields.includes(field)||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<2||limit>40000)throw invalid();
  if((offset||body.expected_hash!==undefined)&&body.expected_hash!==state.content_hash)throw changed();
  const base=original(source);
  let selected=state.current;
  if(revision==='source')selected=base;
  else if(revision!==undefined){
    if(!Number.isSafeInteger(revision)||revision<0||revision>state.current.revision)throw missing();
    selected=state.current.revision?await lookup(store,owner,source.kind,state.editionId,revision):base;
    if(!selected||selected.identity!==source.identity)throw missing();
  }
  const value=selected[field]===base[field]?source[field]:await loadText(store,owner,selected[field]);
  if(offset>value.length||/[\uDC00-\uDFFF]/.test(value[offset]||''))throw invalid();
  const text=cut(value,offset,limit),end=offset+text.length;
  return {...info(selected),field,text,offset,next:end<value.length?end:null,length:value.length,
    head:state.current.revision,source_changed:state.source_changed,content_hash:state.content_hash,
    has_transcript:selected.transcript!==digest(''),has_summary:selected.summary!==digest('')};
}
export async function editionHistory(store,owner,source,state,body) {
  const prefix=keyOf(source.kind,state.editionId),before=body.before??state.current.revision+1;
  if(!Number.isSafeInteger(before)||before<1||before>state.current.revision+1)throw invalid();
  if((body.before!==undefined||body.expected_hash!==undefined)&&body.expected_hash!==state.content_hash)throw changed();
  const rows=await store.all('SELECT response_json FROM idempotency WHERE actor=? AND key>=? AND key<? ORDER BY key DESC LIMIT 26',
    actor(owner),prefix,prefix+revKey(before));
  const items=rows.slice(0,25).map(row=>info(JSON.parse(row.response_json)));
  if(!state.current.revision)items.push(info(state.current));
  return {items,next_before:rows.length>25?items.at(-1).revision:null,content_hash:state.content_hash,source_changed:state.source_changed};
}

function validateText(text) {
  if(typeof text!=='string'||!text.isWellFormed()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)||
    /<!--|\bhdys?_[a-f0-9]{64}/i.test(text)||inputRisks(text).length)throw invalid();
}
const maxBytes=2*1024*1024;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// 长稿按 save_id 分次暂存，只在终段齐全且版本仍一致时发布。隔离不同连接、录音、用途和旧版本。
async function assemble(store,grant,body,stamp) {
  const {text,part,final,save_id}=body;
  validateText(text);
  if(text.length>40000)throw invalid();
  if(part===undefined&&final===undefined)return text;
  if(!Number.isSafeInteger(part)||part<1||part>128||typeof final!=='boolean'||!text.length)throw invalid();
  const who=actor(grant.userId),prefix='recording-stage:'+grant.id+':'+save_id+':';
  const binding=hash([body.kind,body.id,body.expected_hash,body.operation,body.audio_hash,body.accept_source_change]);
  const threshold=new Date(Date.now()-86400000).toISOString();
  const pieces=await store.all('SELECT key,request_hash,response_json FROM idempotency WHERE actor=? AND key>=? AND key<? AND created_at>=? ORDER BY key',
    who,prefix,prefix+'~',threshold);
  if(pieces.some((row,i)=>row.key!==prefix+revKey(i+1)||row.request_hash!==binding))throw changed();
  if(pieces.length>=part){
    if(final||JSON.parse(pieces[part-1].response_json)!==text)throw changed();
    return null; // 没有新增的待提交语句，调用方按重放返回。
  }
  if(pieces.length!==part-1)throw invalid();
  const value=pieces.map(row=>JSON.parse(row.response_json)).join('')+text;
  if(Buffer.byteLength(value)>maxBytes)throw invalid();
  store.queue("DELETE FROM idempotency WHERE actor=? AND key>='recording-stage:' AND key<'recording-stage;' AND created_at<?",who,threshold);
  if(final) {
    store.queue('DELETE FROM idempotency WHERE actor=? AND key>=? AND key<?',who,prefix,prefix+'~');
    return value;
  }
  store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,102,?)',
    who,prefix+revKey(part),binding,JSON.stringify(text),stamp);
  return null;
}
export async function writeEdition(store,grant,source,state,body) {
  const {save_id,expected_hash,operation,revision}=body;
  const owner=grant.userId,stamp=now(),id=source.kind==='history'?stableId(source.identity):source.id;
  const prefix=keyOf(source.kind,id);
  if(typeof save_id!=='string'||!uuid.test(save_id))throw invalid();
  const key='recording-save:'+grant.id+':'+save_id,signature=hash([source.kind,source.id,body.action,expected_hash,
    operation,revision,body.audio_hash,body.part,body.final,body.text,body.accept_source_change]);
  const receipt=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor(owner),key);
  if(receipt){
    const old=JSON.parse(receipt.response_json);
    if(old.signature!==signature)throw changed();
    return {replayed:true,data:{...old.result,replayed:true,head:state.current.revision}};
  }
  if(expected_hash!==state.content_hash||state.source_changed&&body.accept_source_change!==true)throw changed();
  if(body.part===undefined){
    const staged='recording-stage:'+grant.id+':'+save_id+':';
    if(await store.get('SELECT 1 FROM idempotency WHERE actor=? AND key>=? AND key<? LIMIT 1',actor(owner),staged,staged+'~'))throw changed();
  }
  const current=state.current,next={...current,revision:current.revision+1,at:stamp,by:grant.id,edited:[...(current.edited||[])]};
  delete next.restored_from;
  if(body.action==='restore') {
    if(!Number.isSafeInteger(revision)||revision<0||revision>=current.revision)throw invalid();
    const prior=await lookup(store,owner,source.kind,state.editionId,revision);
    if(!prior||prior.identity!==source.identity)throw missing();
    for(const field of fields){
      await loadText(store,owner,prior[field]);
      next[field]=prior[field];
    }
    Object.assign(next,{operation:'restore',restored_from:revision,summary_for:prior.summary_for,edited:[...fields]});
  } else {
    if(!['retranscribe','edit','summary'].includes(operation))throw invalid();
    const value=await assemble(store,grant,body,stamp);
    if(value===null)return {actor:diaryActor(grant),replayed:!store.pending.length,data:{staged:body.part,save_id,committed:false}};
    validateText(value);
    if(!value.trim()||Buffer.byteLength(value)>(operation==='summary'?128*1024:maxBytes))throw invalid();
    const field=operation==='summary'?'summary':'transcript';
    next[field]=saveText(store,owner,value,stamp);
    if(field==='summary')next.summary_for=current.transcript;
    if(!next.edited.includes(field))next.edited.push(field);
    next.operation=operation;
  }
  if(state.editionId!==id) {
    // 首次续写旧链时在同一事务内复制版本索引，保留旧回执，正文块仍去重。
    const old=keyOf(source.kind,state.editionId);
    store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at)
      SELECT actor,?||substr(key,?),request_hash,response_json,status,created_at FROM idempotency
      WHERE actor=? AND key>=? AND key<? AND json_extract(response_json,'$.identity')=?`,
      prefix,old.length+1,actor(owner),old,old+'~',source.identity);
  }
  if(!current.revision) {
    for(const field of fields)saveText(store,owner,source[field],stamp);
    put(store,owner,prefix+revKey(0),current,stamp);
  }
  if(state.source_changed){
    for(const field of fields)if(!next.edited.includes(field))saveText(store,owner,source[field],stamp);
  }
  next.baseline=source.baseline;
  put(store,owner,prefix+revKey(next.revision),next,stamp);
  if(source.noteId&&!current.revision)linkNoteEdition(store,owner,id,source.noteId);
  const result={...info(next),committed:true,save_id,content_hash:hash([owner,source.kind,source.id,source.baseline,source.guard,next])};
  put(store,owner,key,{signature,result},stamp);
  return {actor:diaryActor(grant),data:result};
}
