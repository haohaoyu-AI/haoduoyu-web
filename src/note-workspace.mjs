import {randomUUID} from 'node:crypto';
import {bodyFor,digest,fail,now,requireOrigin,stable} from './security.mjs';
import {consistentRead,mutate} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {limitNoteWrites} from './public-note-access.mjs';
import {noteLabel} from './note-entry-validation.mjs';
import {labelsFor,labelsForView} from './note-entries.mjs';
import {periodFits,validPeriod,RECURRENCES} from '../shared/todo-period.mjs';
import {validDate} from '../shared/drive-archive.mjs';
import {bySource,eventKey,invalid,isIdea,oneNote,progressFor,readWorkspace,stages,stale,taskGroups,taskState,uid} from './note-workspace-read.mjs';

const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
function checkFields(item,allowed){
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!allowed.includes(k)))invalid();
}
const taskText=text=>text.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const builtIn=value=>['生活','工作'].includes(value);
const ordinal=value=>String(value).padStart(12,'0');
const insertLog='INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)';
const append=(store,owner,key,action,source,data,stamp)=>store.queue(insertLog,key,'user:'+owner,action,source,JSON.stringify(data),stamp);

function checkChoice(row,c){
  const task=c?.kind==='todo',idea=c?.kind==='idea';
  checkFields(c,['kind','start','end',...(task?['date','text','period','recurrence','due_date']:idea?['idea']:[])]);
  const {kind,start,end}=c;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>row.text.length)invalid('片段超出了原文');
  const snippet=row.text.slice(start,end);
  if(!snippet.trim()||!snippet.isWellFormed())invalid('请选择原文中完整的词句');
  const location={start,end,proof:digest(snippet)};
  if(!task){
    if(!['idea','book','writing','diary'].includes(kind)||idea&&c.idea!==undefined&&!uid(c.idea))invalid();
    return {kind,...location,...(idea?{idea:c.idea||row.id}:{})};
  }
  const {date,text,period=null,recurrence=null,due_date=null}=c;
  if(typeof text!=='string'||text.length>500||!text.trim()||!text.isWellFormed()||/[\u0000-\u001f]/.test(text))invalid('请填写 1 至 500 字的待办');
  if(date!==null&&(typeof date!=='string'||!validDate(date)||period!==null||recurrence!==null||due_date!==null))invalid('请核对执行日期');
  if(period!==null&&!validPeriod(period)||recurrence!==null&&(!RECURRENCES.includes(recurrence)||!periodFits(period,recurrence))||
    due_date!==null&&(typeof due_date!=='string'||!validDate(due_date)))invalid('请核对待安排的时间和截止日期');
  return {kind,...location,text:text.trim(),date,period,recurrence,due_date};
}

// A label-only edit follows protocol 3. It cannot rewrite text, recategorize the note,
// resurrect a deleted entry or cause an old assistant request to be dispatched again.
async function addLabels(store,owner,row,add,stamp){
  if(!add.length)return [];
  const current=labelsForView(row,await labelsFor(store,owner,[row],3),3);
  const extra=[...new Set(add.map(v=>noteLabel(v,true)))].filter(v=>!current.includes(v));
  if(!extra.length)return [];
  const labels=[...current,...extra].sort();
  const custom=labels.filter(v=>!builtIn(v));
  const all=await store.all('SELECT name FROM matrix_note_labels WHERE user_id=?',owner);
  const missing=extra.filter(v=>!builtIn(v)&&!all.some(e=>e.name===v));
  if(all.length+missing.length>200||custom.length>200)throw fail(409,'NOTES_LIMIT','自建标签已达上限');
  for(const value of missing)store.queue('INSERT INTO matrix_note_labels(user_id,name,created_at) VALUES(?,?,?)',owner,value,stamp);
  if(row.category==='life')store.queue(`INSERT INTO matrix_note_entry_label_overrides(user_id,entry_id,labels_json)
    VALUES(?,?,?) ON CONFLICT(user_id,entry_id) DO UPDATE SET labels_json=excluded.labels_json`,owner,row.id,JSON.stringify(custom));
  store.queue(`INSERT INTO matrix_note_entry_label_sets(user_id,entry_id,labels_json) VALUES(?,?,?)
    ON CONFLICT(user_id,entry_id) DO UPDATE SET labels_json=excluded.labels_json`,
    owner,row.id,JSON.stringify(row.category==='life'?labels.filter(builtIn):labels));
  store.queue(`UPDATE matrix_note_entries SET version=version+1,change_seq=(SELECT revision FROM matrix_control WHERE id=1),updated_at=?
    WHERE user_id=? AND id=? AND version=? AND deleted_at IS NULL`,stamp,owner,row.id,row.version);
  store.expectChange();
  return extra;
}

// A later move, carry or completion must not turn the same original choice into
// a fresh one. Distinct days and distinct passages can legitimately share a title.
const selection=c=>digest(JSON.stringify([taskText(c.text),c.start,c.end,c.proof,c.date,c.period,c.recurrence,c.due_date]));
// Allocate task ids on the server. The task, reverse index, original range, labels and
// receipt are committed in one revision. A dropped acknowledgement is safe to retry.
function createTasks(store,owner,row,choices,stamp) {
  const inputs=choices.map(c=>({...c,id:randomUUID()}));
  const dated=inputs.filter(c=>c.date),later=inputs.filter(c=>!c.date);
  if(dated.length)store.queue('INSERT INTO matrix_todos(user_id,id,date,text,completed,version,created_at,updated_at,note) VALUES '+
    dated.map(()=>"(?,?,?,?,0,1,?,?,'')").join(','),...dated.flatMap(c=>[owner,c.id,c.date,c.text,stamp,stamp]));
  if(later.length)store.queue('INSERT INTO matrix_unscheduled_todos(user_id,id,text,completed,version,created_at,updated_at,period,recurrence,due_date) VALUES '+
    later.map(()=>'(?,?,?,0,1,?,?,?,?,?)').join(','),...later.flatMap(c=>[owner,c.id,c.text,stamp,stamp,c.period,c.recurrence,c.due_date]));
  for(const input of inputs){
    const {id,date,start,end,proof}=input;
    append(store,owner,eventKey(owner,'todo')+id,'idea.todo',row.id,
      {todo_id:id,kind:date?'dated':'future',start,end,proof,selection:selection(input)},stamp);
  }
  return inputs.map(c=>c.id);
}

function pieceKey(p){return [p.kind,p.start,p.end,p.proof,p.idea??''].join('/');}
async function accept(store,owner,row,body,stamp){
  checkFields(body,['id','version','request_id','choices','labels']);
  const {choices,labels=[]}=body;
  if(!Array.isArray(choices)||!Array.isArray(labels)||labels.length>5||choices.length>20||!choices.length&&!labels.length)
    invalid('请选择 1 至 20 项或勾选标签');
  const items=choices.map(c=>checkChoice(row,c));
  const tasks=items.filter(c=>c.kind==='todo'), pieces=items.filter(c=>c.kind!=='todo');
  const targets=new Set(pieces.map(c=>c.idea).filter(id=>id&&id!==row.id));
  if(targets.size>3)invalid('一次最多关联 3 个已有想法');
  for(const id of targets)if(!await oneNote(store,owner,id)||!await isIdea(store,owner,id))stale();
  const signatures=new Map();
  const linked=tasks.length?(await taskGroups(store,owner,[row.id],row,signatures)).get(row.id)||[]:[];
  const existing=new Set(signatures.values());
  const toAdd=tasks.filter(c=>{
    const key=selection(c);
    if(existing.has(key))return false;
    // Legacy links had no selection digest. Compare the current day and
    // passage where available, never the title alone.
    if(linked.some(t=>!signatures.has(t.id)&&!t.changed&&taskText(t.text)===taskText(c.text)&&
      (t.date||null)===c.date&&(t.start===undefined||t.start===c.start&&t.end===c.end)))return false;
    existing.add(key);return true;
  });
  if(toAdd.length>8||toAdd.length+linked.length>20)invalid('一次最多新增 8 件，每条碎碎念最多关联 20 件待办');
  const previous=pieces.length?(await bySource(store,owner,[row.id])).get(row.id)||[]:[];
  const saved=new Set(previous.map(r=>pieceKey(JSON.parse(r.detail_json))));
  const refs=[];
  for(const p of pieces){
    const key=pieceKey(p);
    if(saved.has(key))continue;
    saved.add(key);
    const ref=eventKey(owner,'piece')+p.kind+':'+stamp+':'+randomUUID();
    refs.push(ref);
    append(store,owner,ref,'note.reference',row.id,p,stamp);
  }
  const added=await addLabels(store,owner,row,labels,stamp);
  const created=createTasks(store,owner,row,toAdd,stamp);
  return {tasks:created,refs,labels:added,skipped:tasks.length+pieces.length+labels.length-created.length-refs.length-added.length};
}

async function changeStage(store,owner,row,input,stamp){
  checkFields(input,['id','version','request_id','stage','token']);
  const {stage,token}=input;
  if(!['active','parked','landed','dropped'].includes(stage)||!await isIdea(store,owner,row.id))invalid('请先打开对应想法');
  const tasks=(await taskGroups(store,owner,[row.id])).get(row.id)||[];
  const last=(await stages(store,owner,[row.id])).get(row.id);
  const current=progressFor(row,tasks,last);
  if(token!==current.token)stale();
  const revision=current.revision+1;
  const event={stage,revision,...(stage==='active'?{acknowledged:taskState(tasks)}:{})};
  append(store,owner,eventKey(owner,'stage')+row.id+':'+ordinal(revision),'idea.progress',row.id,event,stamp);
  return {stage,revision};
}

export async function handleNoteWorkspace(db,request,env,origin,session,initialRevision){
  const owner=dailyNotesOwner(env);
  if(!session?.hash||session.userId!==owner||env.verifiedLoginUserId!==owner||env.PUBLIC_BUSINESS_USER_ID!==owner)
    throw fail(403,'FORBIDDEN','请由本人登录同一工作区');
  if(request.headers.has('X-Note-Owner')&&request.headers.get('X-Note-Owner')!==digest('recording-owner:'+owner))
    throw fail(403,'FORBIDDEN','工作区已切换，请重新打开');
  const query=new URL(request.url).searchParams;
  if(request.method==='GET')return consistentRead(db,async store=>reply(await readWorkspace(store,owner,query,env)),initialRevision);
  if(request.method!=='POST')throw fail(405,'NOT_ALLOWED','请使用页面操作');
  requireOrigin(request,origin);
  if(request.headers.get('X-Public-Business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
  limitNoteWrites(owner,'note-organize');
  const body=await bodyFor(request);
  if(query.size||!uid(body.id)||!uid(body.request_id)||!Number.isSafeInteger(body.version)||body.version<1)invalid();
  const key=eventKey(owner,'op')+body.request_id;
  const expected=digest(JSON.stringify(stable(body)));
  const actor={kind:'session',id:owner,tokenHash:session.hash};
  return (await mutate(db,async store=>{
    const receipt=await store.get("SELECT detail_json FROM audit WHERE id=? AND action='note.accept'",key);
    if(receipt) {
      const saved=JSON.parse(receipt.detail_json);
      if(saved.hash!==expected)throw fail(409,'IDEMPOTENCY_CONFLICT','这次操作内容有变化，请重新打开');
      return {replayed:true,response:reply(saved.result)};
    }
    const row=await oneNote(store,owner,body.id);
    if(!row||row.version!==body.version)stale();
    const stamp=now();
    const result=Object.hasOwn(body,'stage')?await changeStage(store,owner,row,body,stamp):await accept(store,owner,row,body,stamp);
    if(result.skipped&&!result.tasks.length&&!result.refs.length&&!result.labels.length)return {replayed:true,response:reply(result)};
    append(store,owner,key,'note.accept',row.id,{hash:expected,result},stamp);
    return {actor,response:reply(result)};
  })).response;
}
