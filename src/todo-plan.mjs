import {bodyFor,digest,fail,now,requireOrigin} from './security.mjs';
import {consistentRead,mutate} from './storage.mjs';
import {limitPublicBusiness} from './public-business.mjs';
import {beijingDay,shift} from './lib/time.mjs';
import {dueSoon} from '../shared/todo-period.mjs';
import {changeSchedule,datedDetails,readScheduleReceipt} from './todo-schedule.mjs';
import {resolveTodoLineage,todoOrigins,TODO_CARRY_DAYS} from './todo-lineage.mjs';
import {activeHabitIds,habitSnapshot,changeHabit,uuid} from './todo-habits.mjs';

const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const invalid=()=>fail(400,'VALIDATION_ERROR','请核对待办和日期。');
const conflict=()=>fail(409,'VERSION_CONFLICT','重点已在别处更新，请刷新后再试。');
const starPrefix=(user,date)=>'todo-star:'+user+':'+date+':';
async function stars(store,user,date) {
  const prefix=starPrefix(user,date);
  return (await store.all(`SELECT detail_json FROM audit WHERE id IN
    (SELECT MAX(id) FROM audit WHERE id>=? AND id<? GROUP BY entity_id)`,prefix,prefix+'~')).map(row=>JSON.parse(row.detail_json));
}

// Each button has its own revision. A proposal is all-or-nothing and can only add;
// undo requires the exact proposal token, so it cannot remove a subsequent manual star.
async function star(store,user,input,today) {
  const {date,token,changes,source}=input;
  if(Object.keys(input).sort().join()!=='changes,date,source,token'||date!==today||!uuid(token)||
    !['manual','suggestion','undo'].includes(source)||!Array.isArray(changes)||!changes.length||
    changes.length>(source==='manual'?1:3)||changes.some(x=>!x||Object.keys(x).sort().join()!=='id,on,version'||
      !uuid(x.id)||typeof x.on!=='boolean'||!Number.isSafeInteger(x.version)||x.version<0||
      source!=='manual'&&x.on!==(source==='suggestion'))||new Set(changes.map(x=>x.id)).size!==changes.length)invalid();
  const current=await stars(store,user,date);
  const existing=new Map(current.map(x=>[x.id,x]));
  const replay=changes.every(x=>{
    const old=existing.get(x.id);
    return old?.token===token&&old.source===source&&old.version===x.version+1&&old.on===x.on;
  });
  if(replay)return {replayed:true,data:current};
  const rows=await resolveTodoLineage(store,user,changes.map(x=>x.id));
  for(const {id,on,version} of changes) {
    const old=existing.get(id),row=rows.get(id);
    if((old?.version||0)!==version||Boolean(old?.on)===on||source==='undo'&&(old?.token!==token||old.source!=='suggestion'))conflict();
    if(on) {
      if(!row||row.deleted||row.id!==id||row.completed)conflict();
      if(row.date!==today) {
        const due=row.date?(await datedDetails(store,user,[row]))[0]:
          await store.get('SELECT due_date FROM matrix_unscheduled_todos WHERE user_id=? AND id=?',user,id);
        if(!dueSoon(due?.due_date,today)&&(row.date||!(await activeHabitIds(store,user,[id])).has(id)))conflict();
      }
    }
    const detail={id,on,version:version+1,source,token};
    existing.set(id,detail);
    store.queue('INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)',
      starPrefix(user,date)+id+':'+String(version+1).padStart(12,'0'),'user:'+user,'todo.star',id,JSON.stringify(detail),now());
  }
  return {data:[...existing.values()]};
}

async function plan(store,user,today,query) {
  if(query.size===2&&query.has('id')&&query.has('schedule_version')) {
    const id=query.get('id'),version=Number(query.get('schedule_version'));
    if(!uuid(id)||!Number.isSafeInteger(version)||version<1||String(version)!==query.get('schedule_version'))invalid();
    return readScheduleReceipt(store,user,id,version);
  }
  if(query.size===1&&query.has('id')) {
    const id=query.get('id');
    if(!uuid(id))invalid();
    const row=(await resolveTodoLineage(store,user,[id])).get(id);
    if(!row||row.deleted)fail(404,'NOT_FOUND','待办不存在');
    const habit=row.date||row.completed?null:(await habitSnapshot(store,user,shift(today,-6),today)).find(x=>x.id===row.id&&x.active);
    return {today,row,habit};
  }
  if(query.size===1&&query.has('month')) {
    const month=query.get('month');
    if(!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month))invalid();
    const first=month+'-01',last=new Date(first+'T00:00:00Z');
    last.setUTCMonth(last.getUTCMonth()+1);last.setUTCDate(0);
    const from=shift(first,-(new Date(first).getUTCDay()+6)%7),to=shift(last.toISOString().slice(0,10),(7-last.getUTCDay())%7);
    const rows=await store.all(`SELECT id,date,text,completed,version FROM matrix_todos WHERE user_id=? AND date BETWEEN ? AND ? AND deleted_at IS NULL
      ORDER BY date,created_at,rowid`,user,from,shift(to,TODO_CARRY_DAYS));
    const items=(await datedDetails(store,user,rows)).filter(row=>row.date<=to);
    return {today,month,from,to,items,habits:await habitSnapshot(store,user,shift(from,-31),to)};
  }
  if(query.size)invalid();
  const upcoming=await store.all(`SELECT t.id,t.date,t.text,t.completed,t.version,l.template_id FROM matrix_todos t
    LEFT JOIN matrix_todo_template_links l ON t.user_id=l.user_id AND t.id=l.todo_id
    WHERE t.user_id=? AND t.date>=? AND t.deleted_at IS NULL AND (t.date=? OR t.completed=0)
    ORDER BY t.date,t.created_at,t.rowid`,user,today,today);
  // 从未安排的小集合出发，逐个用联合主键找退回记录，避免为每天的计划遍历全部历史。
  const returned=await store.all(`SELECT t.id,t.date FROM matrix_unscheduled_todos u CROSS JOIN matrix_todos t
    WHERE u.user_id=? AND u.deleted_at IS NULL AND t.user_id=u.user_id AND t.id=u.id AND t.deleted_at IS NOT NULL
    ORDER BY t.date,t.created_at,t.rowid`,user);
  const origins=[...(await todoOrigins(store,user,returned)).values()].map(({id,root_id,original_date})=>({id,root_id,original_date}));
  return {today,items:await datedDetails(store,user,upcoming),origins,
    stars:await stars(store,user,today),habits:await habitSnapshot(store,user,shift(today,-36),today)};
}

export async function handleTodoPlan(db,request,route,env,origin,session,revision) {
  const user=session?.userId,read=request.method==='GET';
  if(!user||env.LOGIN_REQUIRED!=='1'||user!==env.verifiedLoginUserId||user!==env.PUBLIC_BUSINESS_USER_ID||
    user!==env.DAILY_NOTES_OWNER_ID||request.headers.get('X-Todo-Owner')!==digest('recording-owner:'+user))
    fail(403,'FORBIDDEN','请使用本人登录的工作台。');
  const query=new URL(request.url).searchParams;
  if(!read) {
    requireOrigin(request,origin);
    if(request.headers.get('X-Public-Business')!=='1')fail(403,'CSRF','请刷新工作台。');
    if(query.size)invalid();
  }
  limitPublicBusiness(origin+':'+user,!read);
  const verify=async store=>{
    if(!await store.get('SELECT 1 FROM sessions WHERE user_id=? AND token_hash=? AND expires_at>?',user,session.hash,now()))
      fail(401,'LOGIN_REQUIRED','请重新登录。');
  };
  if(read&&route==='/todos/plan')return consistentRead(db,async store=>{
    await verify(store);
    return reply(await plan(store,user,beijingDay(Date.now()),query));
  },revision);
  if(request.method!=='POST'||!['star','schedule','goal','log'].some(name=>route==='/todos/plan/'+name))
    fail(404,'NOT_FOUND','接口不存在');
  const input=await bodyFor(request);
  const result=await mutate(db,async store=>{
    await verify(store);
    const today=beijingDay(Date.now());
    const actor={kind:'session',id:user,tokenHash:session.hash};
    if(route==='/todos/plan/star')return {actor,...await star(store,user,input,today)};
    if(!uuid(input.id)||!Number.isSafeInteger(input.version)||input.version<0||input.version>=Number.MAX_SAFE_INTEGER)invalid();
    if(route==='/todos/plan/schedule')return {actor,...await changeSchedule(store,user,input)};
    if(!uuid(input.token))invalid();
    return {actor,...await changeHabit(store,user,input,today,route==='/todos/plan/log')};
  });
  return reply(result.data);
}
