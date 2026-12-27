// 顺延沿用旧编号算法。每次只记一条父子关系，主键按副本查，entity_id 按原件查。
// 旧数据没有关系记录，只对可能是顺延的 v5 编号按原算法核对，绝不用标题猜。
import {shift} from './lib/time.mjs';

export const TODO_CARRY_DAYS=7;
export async function carriedTodoId(id) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('haoduoyu-todo-carry-v1:'+id)));
  bytes[6] = bytes[6] & 0x0f | 0x50; bytes[8] = bytes[8] & 0x3f | 0x80;
  const hex = [...bytes.slice(0,16)].map(byte => byte.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}`;
}
const childKey=(user,id)=>'todo-child:'+user+':'+id;
const thread=(user,id)=>'todo-thread:'+user+':'+id;
const isCopy=id=>id?.[14]==='5';
export function recordCarry(store,user,row,child,stamp) {
  const detail={id:child,parent_id:row.id,root_id:row.root_id||row.id,original_date:row.original_date||row.date,
    source_id:row.pool_id||row.source_id||row.root_id||row.id,
    ...(row.legacy_chain?{legacy_chain:row.legacy_chain}:{})};
  store.queue('INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)',
    childKey(user,child),'user:'+user,'todo.carry',thread(user,detail.root_id),JSON.stringify(detail),stamp);
}

export async function todoOrigins(store,user,rows) {
  const result=new Map(),copies=rows.filter(row=>isCopy(row.id));
  if(!copies.length)return result;
  const keys=copies.map(row=>childKey(user,row.id));
  for(const row of await store.all("SELECT detail_json FROM audit WHERE id IN (SELECT value FROM json_each(?)) AND action='todo.carry'",JSON.stringify(keys))) {
    const detail=JSON.parse(row.detail_json);
    result.set(detail.id,detail);
  }
  // Historic chains: read a month of predecessor candidates at a time, only for this user.
  const pending=copies.filter(row=>!result.has(row.id)&&row.date);
  if(!pending.length)return result;
  let end=pending.map(row=>row.date).sort().at(-1);
  const parents=new Map();
  while(pending.length) {
    const start=shift(end,-35);
    let nextEnd='';
    const prior=await store.all('SELECT id,date FROM matrix_todos WHERE user_id=? AND date>=? AND date<?',user,start,end);
    for(const row of prior)parents.set(await carriedTodoId(row.id),row);
    for(let i=pending.length-1;i>=0;i--) {
      const child=pending[i];
      let root=child;
      const legacy_chain=[];
      while(isCopy(root.id)) {
        const parent=parents.get(root.id);
        if(!parent||parent.date>=root.date||parent.date<shift(root.date,-TODO_CARRY_DAYS))break;
        legacy_chain.push(parent.id);
        root=parent;
      }
      if(isCopy(root.id)&&shift(root.date,-TODO_CARRY_DAYS)<start) {
        const next=root.date<start?root.date:start;
        if(next>nextEnd)nextEnd=next;
        continue;
      }
      if(root!==child)result.set(child.id,{id:child.id,parent_id:parents.get(child.id).id,root_id:root.id,original_date:root.date,legacy_chain});
      pending.splice(i,1);
    }
    end=nextEnd;
  }
  return result;
}

async function fetchRows(store,user,ids) {
  const result=new Map();
  if(!ids.length)return result;
  const columns='id,text,completed,deleted_at,updated_at,version';
  const rows=await store.all(`WITH wanted AS (SELECT value FROM json_each(?))
    SELECT ${columns},date FROM matrix_todos WHERE user_id=? AND id IN (SELECT value FROM wanted)
    UNION ALL SELECT ${columns},NULL AS date FROM matrix_unscheduled_todos WHERE user_id=? AND id IN (SELECT value FROM wanted)`,JSON.stringify(ids),user,user);
  for(const row of rows) {
    if(result.has(row.id)&&(row.deleted_at||!result.get(row.id).deleted))continue;
    result.set(row.id,{id:row.id,kind:row.date?'dated':'future',date:row.date,text:row.text,completed:Boolean(row.completed),
      deleted:row.deleted_at!==null,updated_at:row.updated_at,version:row.version});
  }
  return result;
}

// A lookup may start at a note's original id, an intermediate copy or a future task.
// The returned map stays keyed by the requested ids, including tombstones.
export async function resolveTodoLineage(store,user,ids) {
  const rows=await fetchRows(store,user,[...new Set(ids)]),found=new Map();
  if(!rows.size)return found;
  const origins=await todoOrigins(store,user,[...rows.values()]);
  const keys=new Set();
  for(const row of rows.values()) {
    row.root_id=origins.get(row.id)?.root_id||row.id;
    keys.add(thread(user,row.root_id));
    found.set(row.id,row);
  }
  const heads=new Map();
  for(const row of await store.all(`SELECT detail_json FROM audit WHERE rowid IN (
    SELECT (SELECT rowid FROM audit WHERE entity_id=keys.value AND action='todo.carry'
      ORDER BY created_at DESC,rowid DESC LIMIT 1) FROM json_each(?) AS keys)`,JSON.stringify([...keys]))) {
    const detail=JSON.parse(row.detail_json);
    heads.set(detail.root_id,detail.id);
  }
  const latest=await fetchRows(store,user,[...heads.values()]);
  let legacy=[];
  for(const [id,row] of found) {
    const current=latest.get(heads.get(row.root_id));
    if(current)found.set(id,{...current,root_id:row.root_id});
    else if(row.date)legacy.push(id);
  }
  while(legacy.length) {
    const children=await Promise.all(legacy.map(id=>carriedTodoId(found.get(id).id)));
    const next=await fetchRows(store,user,children);
    legacy=legacy.filter((id,i)=>{
      const child=next.get(children[i]),prior=found.get(id);
      if(!child?.date||child.date<=prior.date||child.date>shift(prior.date,TODO_CARRY_DAYS))return false;
      found.set(id,{...child,root_id:prior.root_id});
      return true;
    });
  }
  return found;
}

// Only the owner UI asks for totals across a carry chain. Return earlier ids for
// each requested copy; unrelated entries (including identical titles) stay apart.
export async function todoPredecessors(store,user,ids) {
  const copies=ids.filter(isCopy),result=new Map();
  if(!copies.length)return result;
  const origins=await todoOrigins(store,user,[...(await fetchRows(store,user,copies)).values()]);
  if(!origins.size)return result;
  const threads=new Set([...origins.values()].map(x=>thread(user,x.root_id)));
  const parents=new Map();
  for(const row of await store.all("SELECT detail_json FROM audit WHERE entity_id IN (SELECT value FROM json_each(?)) AND action='todo.carry'",
    JSON.stringify([...threads]))) {
    const {id,parent_id}=JSON.parse(row.detail_json);
    parents.set(id,parent_id);
  }
  for(const [id,origin] of origins) {
    const prior=new Set();
    let current=id;
    while(parents.has(current)&&!prior.has(parents.get(current))) {
      current=parents.get(current);
      prior.add(current);
    }
    for(const ancestor of origin.legacy_chain||[])prior.add(ancestor);
    prior.add(origin.root_id);
    result.set(id,prior);
  }
  return result;
}
