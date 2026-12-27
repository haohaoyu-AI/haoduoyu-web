import {fail,now} from './security.mjs';
import {validDate} from '../shared/drive-archive.mjs';
import {shift} from './lib/time.mjs';

// One actual undated to-do per habit. The audit backup contains immutable goal changes
// and individual check-ins (including reversals), never additional completed to-dos.
const goalPrefix=user=>'todo-goal:'+user+':';
const logPrefix=user=>'todo-log:'+user+':';
const serial=n=>String(n).padStart(12,'0');
const invalid=()=>fail(400,'VALIDATION_ERROR','请核对习惯目标和记录。');
const conflict=()=>fail(409,'VERSION_CONFLICT','这项习惯已在别处更新，请刷新后再试。');
const unpack=row=>JSON.parse(row.detail_json);
function append(store,user,key,kind,detail) {
  store.queue('INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)',
    key,'user:'+user,'todo.'+kind,detail.id,JSON.stringify(detail),now());
}
async function latestGoal(store,user,id) {
  const key=goalPrefix(user)+id+':';
  const row=await store.get('SELECT detail_json FROM audit WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1',key,key+'~');
  return row?unpack(row):null;
}
// One indexed lookup per requested id in a single query. The current goal is
// authoritative even when an older client has accidentally ticked its base row.
export async function activeHabitIds(store,user,ids) {
  const keys=[...new Set(ids)].filter(uuid).map(id=>goalPrefix(user)+id+':');
  if(!keys.length)return new Set();
  const rows=await store.all(`SELECT detail_json FROM audit WHERE id IN (
    SELECT (SELECT id FROM audit WHERE id>=keys.value AND id<keys.value||'~' ORDER BY id DESC LIMIT 1)
    FROM json_each(?) AS keys)`,JSON.stringify(keys));
  return new Set(rows.map(unpack).filter(goal=>goal.active).map(goal=>goal.id));
}
export async function requireOrdinaryTodo(store,user,id) {
  if((await latestGoal(store,user,id))?.active)
    fail(409,'HABIT_ACTIVE','这是习惯。请在「未来待办」的习惯栏记录，或先转为待安排。');
}
export async function habitSnapshot(store,user,from,to) {
  const prefix=goalPrefix(user);
  const goals=await store.all(`SELECT detail_json FROM audit WHERE id>=? AND id<? ORDER BY id`,prefix,prefix+'~');
  if(!goals.length)return [];
  const byId=new Map();
  for(const row of goals) {
    const change=unpack(row);
    if(change.date>to)continue;
    const history=byId.get(change.id)?.history||[];
    if(change.date<=from)history.length=0;
    history.push(change);
    byId.set(change.id,{...change,history,records:[],log_versions:{}});
  }
  const rows=await store.all(`SELECT id,text,note,due_date,version,completed,deleted_at FROM matrix_unscheduled_todos
    WHERE user_id=? AND id IN (SELECT value FROM json_each(?))`,user,JSON.stringify([...byId.keys()]));
  const events=await store.all('SELECT detail_json FROM audit WHERE id>=? AND id<? ORDER BY id',
    logPrefix(user)+from+':',logPrefix(user)+to+':~');
  for(const row of events) {
    const log=unpack(row),habit=byId.get(log.id);
    if(!habit)continue;
    if(log.undo) {
      const old=habit.records.find(record=>record.token===log.undo);
      if(old)old.undone=true;
    } else habit.records.push({date:log.date,at:log.at,token:log.token});
    habit.log_versions[log.date]=log.version;
  }
  return rows.map(row=>({...byId.get(row.id),text:row.text,note:row.note,due_date:row.due_date,
    item_version:row.version,completed:Boolean(row.completed),deleted_at:row.deleted_at}));
}

export async function changeHabit(store,user,input,today,record) {
  const {id,version,date,token}=input;
  const current=await latestGoal(store,user,id);
  const row=await store.get('SELECT text,completed,deleted_at,version FROM matrix_unscheduled_todos WHERE user_id=? AND id=?',user,id);
  if((row?.deleted_at||row?.completed)&&(record||input.active!==false||!current))conflict();
  if(record) {
    const {goal_version,undo}=input;
    if(Object.keys(input).sort().join()!=='date,goal_version,id,token,undo,version'||!validDate(date)||date>today||
      date<shift(today,-6)||!undo&&date!==today||undo!==null&&!uuid(undo))invalid();
    if(!row||!current?.active||current.version!==goal_version)conflict();
    const prefix=logPrefix(user)+date+':'+id+':';
    const events=(await store.all('SELECT detail_json FROM audit WHERE id>=? AND id<? ORDER BY id',prefix,prefix+'~')).map(unpack);
    const replay=events.find(log=>log.token===token);
    if(replay) {
      if(replay.version!==version+1||replay.undo!==undo)conflict();
      return {replayed:true,data:replay};
    }
    if(events.length!==version||undo&&(!events.some(log=>log.token===undo&&!log.undo)||events.some(log=>log.undo===undo)))conflict();
    const data={id,version:version+1,date,token,undo,at:now()};
    append(store,user,prefix+serial(data.version),'log',data);
    return {data};
  }
  const {unit,period,target,active,text,item_version}=input;
  if(Object.keys(input).sort().join()!=='active,date,id,item_version,period,target,text,token,unit,version'||date!==today||
    !['times','days'].includes(unit)||!['week','month'].includes(period)||typeof active!=='boolean'||
    !Number.isInteger(target)||target<1||target>(unit==='days'?period==='week'?7:31:999)||
    typeof text!=='string'||text.length>500||!text.trim()||!text.isWellFormed()||text.includes('\0'))invalid();
  if(current?.token===token&&current.version===version+1&&current.unit===unit&&current.period===period&&
    current.target===target&&current.active===active&&row?.text===text)return {replayed:true,data:current};
  if((current?.version||0)!==version||!current&&!active||item_version!==(row?.version||0)||row&&row.text!==text)conflict();
  if(!row||active&&!current?.active) {
    const dated=await store.get('SELECT deleted_at FROM matrix_todos WHERE user_id=? AND id=?',user,id);
    if(dated&&(!row||!dated.deleted_at))conflict();
  }
  if(!row) {
    const stamp=now();
    store.queue('INSERT INTO matrix_unscheduled_todos(user_id,id,text,completed,version,created_at,updated_at) VALUES(?,?,?,0,1,?,?)',
      user,id,text.trim(),stamp,stamp);
  }
  const data={id,date,active,period,unit,target,token,version:version+1};
  append(store,user,goalPrefix(user)+id+':'+serial(data.version),'goal',data);
  return {data};
}
export const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
