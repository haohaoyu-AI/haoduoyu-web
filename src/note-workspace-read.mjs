// The existing idea.todo event is the source→task link. Its id also indexes the reverse
// lookup for new tasks. A material stores offsets and a digest only, never a second text.
// All reads are behind the signed-in owner's workspace check in note-workspace.mjs.
import {digest,fail} from './security.mjs';
import {labelsFor,labelsForView} from './note-entries.mjs';
import {ideaRows,ideaStatus,ideaPriority} from './idea-pool.mjs';
import {linkedNoteCopies} from './recording-editions.mjs';
import {siteRecordingRows} from './recording-schema.mjs';
import {activeHabitIds} from './todo-habits.mjs';
import {resolveTodoLineage} from './todo-lineage.mjs';
import {recommendTopics} from '../shared/note-topics.mjs';

export const uid=value=>typeof value==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(value);
export const invalid=(message='请核对所选内容')=>{throw fail(400,'VALIDATION_ERROR',message);};
export const stale=()=>{throw fail(409,'VERSION_CONFLICT','原文、标签或进度刚有变化，请重新打开再选。');};
export const eventKey=(owner,kind)=>'note-ref:'+owner+':'+kind+':';
const fullFields='id,category,date,text,created_at,updated_at,version';
const liveNotes=' FROM matrix_note_entries WHERE user_id=? AND deleted_at IS NULL';
const taskKey=owner=>eventKey(owner,'todo');
const fields='id,entity_id,detail_json,created_at';
const unbox=row=>JSON.parse(row.detail_json);
export const oneNote=(store,owner,id)=>store.get('SELECT '+fullFields+liveNotes+' AND id=?',owner,id);
const unique=arr=>[...new Set(arr)];
const short=(s,size=100)=>s.slice(0,size).replace(/[\uD800-\uDBFF]$/u,'').trim();
const notFound=()=>{throw fail(404,'NOTE_MISSING','这条碎碎念已不在列表中');};

export function locatePiece(note,piece) {
  const {start,end,proof}=piece;
  const text=note.text.slice(start,end);
  return end<=note.text.length&&digest(text)===proof?text:null;
}
const pieceInfo=(ref,note,limit=256)=>{
  const {kind,start,end,idea}=unbox(ref);
  const text=locatePiece(note,unbox(ref));
  return {id:ref.id,source:note.id,date:note.date,kind,start,end,idea,text:text===null?'':short(text,limit),
    changed:text===null,truncated:text!==null&&text.length>limit};
};

export async function taskGroups(store,owner,ids,detail=null,signatures=null) {
  const groups=new Map();
  if(!ids.length)return groups;
  const rows=await store.all(`SELECT ${fields} FROM audit WHERE entity_id IN (SELECT value FROM json_each(?))
    AND action='idea.todo' AND (id NOT LIKE 'note-ref:%' OR (id>=? AND id<?)) ORDER BY created_at,rowid`,
    JSON.stringify(ids),taskKey(owner),taskKey(owner)+'~');
  const links=rows.map(row=>({source:row.entity_id,...unbox(row)})).filter(link=>uid(link.todo_id));
  if(!links.length)return groups;
  const todos=await resolveTodoLineage(store,owner,unique(links.map(l=>l.todo_id)));
  const future=unique([...todos.values()].filter(t=>t.kind==='future'&&!t.deleted).map(t=>t.id));
  const habits=future.length?await activeHabitIds(store,owner,future):new Set();
  for(const link of links){
    const t=todos.get(link.todo_id);
    if(!t||t.deleted)continue;
    const list=groups.get(link.source)||[];
    if(list.some(other=>other.id===t.id))continue;
    const task={...t,original:link.todo_id};
    if(signatures&&link.selection)signatures.set(t.id,link.selection);
    if(habits.has(t.id))Object.assign(task,{habit:true,completed:false});
    if(detail?.id===link.source&&link.proof) {
      if(locatePiece(detail,link)===null)task.changed=true;
      else Object.assign(task,{start:link.start,end:link.end});
    }
    list.push(task);
    groups.set(link.source,list);
  }
  return groups;
}

export async function stages(store,owner,ids) {
  if(!ids.length)return new Map();
  const rows=await store.all(`SELECT ${fields} FROM audit WHERE id IN (SELECT MAX(id) FROM audit
    WHERE entity_id IN (SELECT value FROM json_each(?)) AND action='idea.progress'
    AND id>=? AND id<? GROUP BY entity_id)`,JSON.stringify(ids),eventKey(owner,'stage'),eventKey(owner,'stage')+'~');
  return new Map(rows.map(r=>[r.entity_id,{...unbox(r),at:r.created_at}]));
}
const stageLabels={parked:'先放一放',landed:'已落地',dropped:'不做了',active:'推进中'};
export const taskState=todos=>digest(JSON.stringify(todos.map(t=>[t.id,t.version,t.completed,!!t.habit])));
export function progressFor(note,todos,stage) {
  const manual=ideaStatus(note.text,[],note.updated_at);
  const signature=taskState(todos);
  const token=digest(JSON.stringify([note.version,stage?.revision??0,signature]));
  const value={token,revision:stage?.revision??0};
  if(stage&&stage.stage!=='active')return {...value,status:stage.stage,label:stageLabels[stage.stage],landed_at:stage.stage==='landed'?stage.at:null};
  if(!stage&&manual.status!=='idea')return {...value,...manual};
  if(todos.length&&todos.every(t=>t.completed)&&stage?.acknowledged!==signature)
    return {...value,status:'step',label:'这一步已完成',landed_at:null};
  if(todos.length)return {...value,status:'todo',label:'推进中',landed_at:null};
  return {...value,...(stage?{status:'idea',label:'推进中',landed_at:null}:manual)};
}

const refQuery=(scope='')=>`SELECT ${fields} FROM audit WHERE action='note.reference' AND ${scope} id>=? AND id<? ORDER BY id DESC`;
export async function bySource(store,owner,ids) {
  const each=new Map();
  if(!ids.length)return each;
  const prefix=eventKey(owner,'piece');
  const rows=await store.all(refQuery('entity_id IN (SELECT value FROM json_each(?)) AND '),
    JSON.stringify(ids),prefix,prefix+'~');
  for(const row of rows) {
    const refs=each.get(row.entity_id)||[];
    refs.push(row);
    each.set(row.entity_id,refs);
  }
  return each;
}

async function noteSummary(store,owner,ids){
  const found=await store.all('SELECT id,version'+liveNotes+' AND id IN (SELECT value FROM json_each(?))',owner,JSON.stringify(ids));
  const valid=found.map(row=>row.id);
  const todos=await taskGroups(store,owner,valid), refs=await bySource(store,owner,valid);
  return {items:found.map(row=>{
    const list=todos.get(row.id)||[];
    const habits=list.filter(t=>t.habit).length;
    return {...row,total:list.length,done:list.filter(t=>t.completed).length,refs:refs.get(row.id)?.length??0,...(habits?{habits}:{})};
  })};
}
async function taskSources(store,owner,ids) {
  const keys=ids.map(id=>taskKey(owner)+id);
  const matches=await store.all(`SELECT ${fields} FROM audit WHERE id IN (SELECT value FROM json_each(?)) AND action='idea.todo'`,JSON.stringify(keys));
  // Older idea links use random primary keys. Look them up by the indexed candidate
  // note IDs, not a substring search over every audit event in the workspace.
  const remaining=ids.filter(id=>!matches.some(m=>m.id===taskKey(owner)+id));
  if(remaining.length){
    const legacy=await store.all(`WITH ideas(id) AS (
      SELECT entry_id FROM matrix_note_entry_labels WHERE user_id=? AND label='想法池'
      UNION SELECT entry_id FROM matrix_note_entry_label_overrides WHERE user_id=? AND labels_json LIKE '%"想法池"%'
      UNION SELECT entry_id FROM matrix_note_entry_label_sets WHERE user_id=? AND labels_json LIKE '%"想法池"%')
      SELECT ${fields} FROM audit WHERE entity_id IN (SELECT id FROM ideas) AND action='idea.todo'
        AND id NOT LIKE 'note-ref:%' AND json_extract(detail_json,'$.todo_id') IN (SELECT value FROM json_each(?))`,
      owner,owner,owner,JSON.stringify(remaining));
    matches.push(...legacy);
  }
  if(!matches.length)return {items:[]};
  const live=await store.all('SELECT id'+liveNotes+' AND id IN (SELECT value FROM json_each(?))',owner,JSON.stringify(matches.map(r=>r.entity_id)));
  const allowed=new Set(live.map(r=>r.id));
  return {items:matches.filter(r=>allowed.has(r.entity_id)).map(r=>({id:unbox(r).todo_id,source:r.entity_id}))};
}

async function sourceDetail(store,owner,id,env){
  const note=await oneNote(store,owner,id);
  if(!note)notFound();
  if(env.RECORDING_LIBRARY==='1'){
    await linkedNoteCopies(store,owner,[note]);
    // The only lookup outside of the current day is by exact recording ID.
    // A manually rebound cross-day recording with an assistant edition also has a pointer.
    const recordings=await siteRecordingRows(store,`SELECT id FROM matrix_recordings
      WHERE user_id=? AND business_day=? AND note_entry_id=? AND mode='note' AND status='done' AND deleted_at IS NULL
      UNION SELECT id FROM matrix_recordings WHERE id=? AND user_id=? AND note_entry_id=?
      AND mode='note' AND status='done' AND deleted_at IS NULL`,owner,note.date,id,id,owner,id);
    note.recordings=unique([...recordings.map(r=>r.id),...note.recording_copies||[]]);
  }
  const labels=await labelsFor(store,owner,[note],3);
  note.labels=labelsForView(note,labels,3);
  const all=(await store.all('SELECT name FROM matrix_note_labels WHERE user_id=? ORDER BY name LIMIT 200',owner)).map(row=>row.name);
  const recent=await store.all(`SELECT substr(text,1,1200) AS sample${liveNotes}
    AND category=? AND id<>? ORDER BY date DESC,created_at DESC LIMIT 64`,owner,note.category,id);
  const topics=recommendTopics(note.text,all,note.labels,recent.map(r=>r.sample));
  const tasks=(await taskGroups(store,owner,[id],note)).get(id)||[];
  const entries=(await bySource(store,owner,[id])).get(id)||[];
  const references=entries.map(r=>pieceInfo(r,note));
  const targetIds=unique(references.map(r=>r.idea).filter(v=>v&&v!==id));
  if(targetIds.length){
    const names=await store.all('SELECT id,substr(text,1,52) AS title'+liveNotes+' AND id IN (SELECT value FROM json_each(?))',owner,JSON.stringify(targetIds));
    for(const ref of references)if(ref.idea!==id&&ref.idea)ref.target=names.find(n=>n.id===ref.idea)?.title||'原想法已移走';
  }
  return {note,labels:all,topics,tasks,references};
}

// The signed-in view also includes ideas created from just part of an entry.
// Other sources are shown as references; they never replace the chosen main text.
export async function privateIdeas(store,owner) {
  const tagged=await ideaRows(store,owner), prefix=eventKey(owner,'piece')+'idea:';
  const refs=await store.all(refQuery()+' LIMIT 1501',prefix,prefix+'~');
  const byId=new Map(tagged.map(n=>[n.id,n]));
  const sources=unique(refs.map(r=>r.entity_id)).filter(id=>!byId.has(id));
  if(sources.length){
    const other=await store.all('SELECT '+fullFields+liveNotes+' AND id IN (SELECT value FROM json_each(?))',owner,JSON.stringify(sources));
    for(const n of other)byId.set(n.id,n);
  }
  const rows=new Map(tagged.map(n=>[n.id,{...n,pieces:[]}]));
  for(const r of refs){
    const n=byId.get(r.entity_id);
    if(!n)continue;
    const piece=pieceInfo(r,n);
    if(piece.idea===n.id&&!rows.has(n.id))rows.set(n.id,{...n,text:piece.changed?'原句有改动，点开核对':piece.text,pieces:[]});
  }
  for(const r of refs){
    const n=byId.get(r.entity_id);
    if(!n)continue;
    const piece=pieceInfo(r,n);
    rows.get(piece.idea)?.pieces.push(piece);
  }
  const list=[...rows.values()].sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id)).slice(0,500);
  const ids=list.map(row=>row.id), tasks=await taskGroups(store,owner,ids), states=await stages(store,owner,ids);
  const items=list.map(row=>{
    const todos=tasks.get(row.id)||[];
    const source=byId.get(row.id);
    return {...row,...progressFor(source,todos,states.get(row.id)),...ideaPriority(row.text),todos};
  });
  return {items,total:rows.size,truncated:rows.size>list.length||refs.length>1500};
}

export async function isIdea(store,owner,id) {
  const refs=await bySource(store,owner,[id]);
  return refs.get(id)?.some(r=>unbox(r).idea===id)||(await ideaRows(store,owner,[id])).length>0;
}
async function shelf(store,owner,kind,before) {
  if(!['diary','writing','book'].includes(kind))invalid();
  const prefix=eventKey(owner,'piece')+kind+':';
  if(before&&(!before.startsWith(prefix)||before.length>180))invalid();
  const entries=await store.all(`SELECT a.id AS piece_id,a.entity_id,a.detail_json,n.id,n.text,n.date
    FROM audit a CROSS JOIN matrix_note_entries n ON n.user_id=? AND n.id=a.entity_id AND n.deleted_at IS NULL
    WHERE a.action='note.reference' AND a.id>=? AND a.id<? ORDER BY a.id DESC LIMIT 21`,owner,prefix,before||prefix+'~');
  const items=entries.slice(0,20).map(row=>pieceInfo({...row,id:row.piece_id},row,400));
  return {items,next:entries.length>20?items.at(-1).id:null};
}
export async function readWorkspace(store,owner,query,env) {
  const value=name=>query.get(name), single=query.size===1;
  if(single&&value('pool')==='1')return privateIdeas(store,owner);
  if(single&&uid(value('note')))return sourceDetail(store,owner,value('note'),env);
  if(single&&uid(value('tasks'))){
    const id=value('tasks');
    if(!await store.get('SELECT id'+liveNotes+' AND id=?',owner,id))notFound();
    const tasks=(await taskGroups(store,owner,[id])).get(id)||[];
    return {tasks:tasks.map(({id,kind,text,date,completed,version,habit})=>({id,kind,text,date,completed,version,...(habit?{habit}:{})}))};
  }
  if(query.has('shelf')&&(single||query.size===2&&query.has('before')))return shelf(store,owner,value('shelf'),value('before'));
  if(single&&(value('todos')||value('notes'))){
    const ids=unique((value('todos')||value('notes')).split(','));
    if(ids.length>50||!ids.every(uid))invalid();
    return query.has('todos')?taskSources(store,owner,ids):noteSummary(store,owner,ids);
  }
  invalid();
}
