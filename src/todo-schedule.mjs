import {fail,now} from './security.mjs';
import {recordCarry,resolveTodoLineage,todoOrigins} from './todo-lineage.mjs';
import {validDate} from '../shared/drive-archive.mjs';

const key=(user,id,version)=>'todo-schedule:'+user+':'+id+':'+version;
const conflict=()=>fail(409,'VERSION_CONFLICT','待办已变化，请刷新后再安排。');
const clean=row=>({...row,completed:Boolean(row.completed)});
export async function returnedToPool(store,user,id,version) {
  const row=await store.get("SELECT detail_json FROM audit WHERE id=? AND action='todo.schedule'",key(user,id,version-1));
  return row&&JSON.parse(row.detail_json).to===null;
}

// A move leaves the undated row in place as a tombstone. It still owns the deadline.
// A carried row can have a nearer source if it has since gone back through 待安排.
export async function datedDetails(store,user,rows) {
  if(!rows.length)return [];
  const origins=await todoOrigins(store,user,rows);
  const ids=new Set(rows.map(row=>row.id));
  for(const data of origins.values())ids.add(data.source_id||data.root_id);
  const sources=await store.all(`SELECT id,due_date,period FROM matrix_unscheduled_todos
    WHERE user_id=? AND deleted_at IS NOT NULL AND id IN (SELECT value FROM json_each(?))`,user,JSON.stringify([...ids]));
  const byId=new Map(sources.map(row=>[row.id,row]));
  const parents=new Set([...origins.values()].map(data=>data.parent_id));
  return rows.map(row=>{
    const origin=origins.get(row.id),source=byId.get(row.id)||byId.get(origin?.source_id||origin?.root_id);
    return {...clean(row),...(parents.has(row.id)?{carried_forward:true}:{}),...(origin?{root_id:origin.root_id,original_date:origin.original_date}:{}),
      ...(source?{scheduled:true,due_date:source.due_date,period:source.period}:{})};
  });
}

async function scheduleState(store,user,id,version) {
  const entry=key(user,id,version);
  const prior=await store.get("SELECT detail_json FROM audit WHERE id=? AND action='todo.schedule'",entry);
  const row=await store.get('SELECT id,text,date,completed,note,created_at,updated_at,deleted_at,version FROM matrix_todos WHERE user_id=? AND id=?',user,id);
  if(!row)fail(404,'NOT_FOUND','待办不存在');
  const source=await store.get('SELECT id,text,note,completed,period,due_date,recurrence,created_at,updated_at,deleted_at,version FROM matrix_unscheduled_todos WHERE user_id=? AND id=?',user,id);
  const saved=prior&&JSON.parse(prior.detail_json);
  if(saved&&(row.version!==version+1||saved.to===null&&source?.version!==saved.source_version))conflict();
  return {entry,saved,row,source};
}
// Confirm an interrupted move without making a second write. Only the exact,
// still-current revision is usable, including the returned undated item.
export async function readScheduleReceipt(store,user,id,version) {
  const {saved,row,source}=await scheduleState(store,user,id,version);
  if(!saved)return {confirmed:false};
  return {confirmed:true,date:saved.date,to:saved.to,todo:clean(row),source:source&&clean(source)};
}

// The dated version guards the whole operation, including the undated row and its note.
// The audit entry also distinguishes an intentional return from an unrelated deletion.
export async function changeSchedule(store,user,input) {
  const {id,date,version,to}=input;
  if(Object.keys(input).sort().join()!=='date,id,to,version'||!validDate(date)||version<1||
    to!==null&&(!validDate(to)||to.startsWith('0000')||to===date))fail(400,'VALIDATION_ERROR','请选择另一天。');
  const {entry,saved,row,source}=await scheduleState(store,user,id,version);
  if(saved) {
    if(saved.to!==to||saved.date!==date)conflict();
    return {replayed:true,data:{todo:clean(row),source:source&&clean(source)}};
  }
  if(row.deleted_at||row.completed||row.version!==version||row.date!==date||source&&!source.deleted_at)conflict();
  if(await store.get('SELECT 1 FROM matrix_todo_template_links WHERE user_id=? AND todo_id=?',user,id))
    fail(409,'TEMPLATE_TODO','常用待办按天记录，请在目标日期添加。');
  const latest=(await resolveTodoLineage(store,user,[id])).get(id);
  if(latest?.id!==id)fail(409,'TODO_CARRIED','已顺延，请在最新一条上改期。');
  const stamp=now(),deleted=to===null?stamp:null;
  // The old carry algorithm can only recover predecessors within seven days.
  // Pin an existing, verified link before changing the date on this copy.
  if(latest.root_id!==id) {
    const origin=(await todoOrigins(store,user,[row])).get(id);
    if(origin?.legacy_chain&&!origin.source_id)recordCarry(store,user,{...origin,id:origin.parent_id},id,stamp);
  }
  store.queue('UPDATE matrix_todos SET date=?,deleted_at=?,updated_at=?,version=version+1 WHERE user_id=? AND id=? AND version=?',
    to||date,deleted,stamp,user,id,version);
  store.expectChange();
  let future=source;
  if(to===null) {
    const [details]=await datedDetails(store,user,[row]);
    // A legacy repeat already made its next occurrence at /move. Return only this occurrence.
    future={id,text:row.text,note:row.note,period:details.period||null,due_date:details.due_date||null,recurrence:null,
      completed:false,version:(source?.version||0)+1,deleted_at:null,created_at:source?.created_at||stamp,updated_at:stamp};
    if(source)store.queue(`UPDATE matrix_unscheduled_todos SET text=?,note=?,completed=0,deleted_at=NULL,
      recurrence=NULL,version=version+1,updated_at=? WHERE user_id=? AND id=? AND version=? AND deleted_at IS NOT NULL`,
      row.text,row.note,stamp,user,id,source.version);
    else store.queue(`INSERT INTO matrix_unscheduled_todos(user_id,id,text,note,period,due_date,completed,version,created_at,updated_at)
      VALUES(?,?,?,?,?,?,0,1,?,?)`,user,id,row.text,row.note,future.period,future.due_date,stamp,stamp);
    store.expectChange();
  }
  store.queue('INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)',
    entry,'user:'+user,'todo.schedule',id,JSON.stringify({date,to,source_version:future?.version}),stamp);
  return {data:{todo:clean({...row,date:to||date,deleted_at:deleted,updated_at:stamp,version:version+1}),source:future&&clean(future)}};
}
