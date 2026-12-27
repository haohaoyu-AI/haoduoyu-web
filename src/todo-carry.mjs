import {fail,now} from './security.mjs';
import {authenticateBusiness as authenticate,requireBusinessUser as requireAdmin,requireBusinessCsrf as requireCsrf} from './business-access.mjs';
import {mutate,storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';

/** Days looked back for unfinished one-off to-dos. Older ones are left where they are. */
import {carriedTodoId,TODO_CARRY_DAYS,todoOrigins,recordCarry} from './todo-lineage.mjs';
export {carriedTodoId,TODO_CARRY_DAYS};
const CARRY_LIMIT = 50;
// A counted to-do ("2/4 次 …") is a quota for its own day, so it does not move to the next one.
const counted = text => /^\s*\d{1,3}\/(\d{1,3}|∞) ?次/.test(text);
const shift = (date,days) => new Date(Date.parse(date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);

/** POST /todo-carry: unfinished one-off to-dos from the last week reappear today. The originals stay
 * unfinished on their own day, so history still shows what was and was not done on each day. */
export async function handleTodoCarry(db,request,origin) {
  if(request.method!=='POST')throw fail(404,'NOT_FOUND','接口不存在');
  if(new URL(request.url).search)throw fail(400,'VALIDATION_ERROR','顺延接口不接受查询参数');
  const first=await authenticate(storeFor(db),request,'write');requireAdmin(first);requireCsrf(request,first,origin);
  const result=await mutate(db,async store=>{
    const actor=await authenticate(store,request,'write');requireAdmin(actor);requireCsrf(request,actor,origin);
    const today=beijingDay(Date.now());
    const rows=await store.all(`SELECT t.id,t.date,t.text,t.note FROM matrix_todos t
      LEFT JOIN matrix_todo_template_links l ON l.user_id=t.user_id AND l.todo_id=t.id
      WHERE t.user_id=? AND t.date>=? AND t.date<? AND t.completed=0 AND t.deleted_at IS NULL AND l.todo_id IS NULL
      ORDER BY t.date,t.created_at,t.rowid LIMIT ?`,actor.id,shift(today,-TODO_CARRY_DAYS),today,CARRY_LIMIT*4);
    const carried=[],stamp=now();
    const ids=await Promise.all(rows.map(row=>carriedTodoId(row.id)));
    const existing=new Set((await store.all('SELECT id FROM matrix_todos WHERE user_id=? AND id IN (SELECT value FROM json_each(?))',
      actor.id,JSON.stringify(ids))).map(row=>row.id));
    const fresh=rows.filter((row,i)=>!counted(row.text)&&!existing.has(ids[i])).slice(0,CARRY_LIMIT);
    const origins=await todoOrigins(store,actor.id,fresh);
    for(const row of fresh) {
      const id=ids[rows.indexOf(row)];
      recordCarry(store,actor.id,{...row,...origins.get(row.id)},id,stamp);
      store.queue('INSERT INTO matrix_todos(user_id,id,date,text,completed,version,created_at,updated_at,note) VALUES(?,?,?,?,0,1,?,?,?)',
        actor.id,id,today,row.text,stamp,stamp,row.note||'');
      carried.push({id,date:today,text:row.text,from:row.date});
    }
    const response=Response.json({data:{date:today,carried}});
    return carried.length?{actor,response}:{replayed:true,response};
  });
  return result.response;
}
