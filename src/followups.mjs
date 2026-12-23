import {bodyFor,fail,requireOrigin} from './security.mjs';
import {consistentRead,mutate} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {addConfirmedTodo} from './todos.mjs';
import {today,validTarget,similarity} from './followup-reading.mjs';
import {asActor,current,finishReading,prefs,receipt,save,scope,sourceKey,sourceRow,stale,transferFollowups} from './followup-store.mjs';

const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const invalid=()=>{throw fail(400,'FOLLOWUP_INPUT','请核对跟进内容和日期。');};
const noAccess=()=>{throw fail(403,'FOLLOWUP_SCOPE','请重新登录并核对工作区。');};
const retryable=e=>e.phase==='reading'&&Date.now()-Date.parse(e.started)>120000;
const columns='id,text,completed,version,deleted_at';
async function candidates(store,owner,dates,ids) {
  const rows=await store.all(`SELECT ${columns},date,'day' AS kind FROM matrix_todos WHERE user_id=?
    AND (date IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?)))
    UNION ALL SELECT ${columns},due_date AS date,'future' AS kind FROM matrix_unscheduled_todos
    WHERE user_id=? AND (deleted_at IS NULL OR id IN (SELECT value FROM json_each(?)))`,
    owner,JSON.stringify([...dates]),JSON.stringify(ids),owner,JSON.stringify(ids));
  const byId=new Map();
  for(const row of rows)if(!byId.has(row.id)||byId.get(row.id).deleted_at)byId.set(row.id,row);
  return {byId,live:rows.filter(r=>!r.deleted_at)};
}
function nearest(rows,text,date) {
  let best=null,score=0.65;
  for(const row of rows) {
    if(row.kind==='day'&&row.date!==date)continue;
    const next=similarity(row.text,text);
    if(next>score){best=row;score=next;}
  }
  return best;
}
async function list(store,owner) {
  const setting=await prefs(store,owner),day=today();
  const data={...setting,today:day,items:[],reading:[]};
  if(!setting.enabled)return data;
  const rows=await store.all(`SELECT r.response_json,n.version FROM idempotency r
    JOIN matrix_note_entries n ON n.user_id=? AND n.id=substr(r.key,6)
    WHERE r.actor=? AND r.key>='note:' AND r.key<'note;' AND n.deleted_at IS NULL
    AND (json_extract(r.response_json,'$.phase')='reading' OR json_array_length(r.response_json,'$.items')>0)
    ORDER BY r.created_at DESC`,owner,scope(owner));
  const dates=new Set([day]),ids=[];
  for(const row of rows) {
    const entry=JSON.parse(row.response_json);
    if(entry.version!==row.version)continue;
    if(entry.phase==='reading') {
      data.reading.push({source:entry.source,version:entry.version,retry:retryable(entry),date:entry.date});
      continue;
    }
    for(const item of entry.items) {
      if(item.state==='ignored')continue;
      const date=item.date>=day?item.date:day;
      if(item.todo)ids.push(item.todo);else dates.add(date);
      data.items.push({...item,source:entry.source,version:entry.version,recorded:entry.date,mode:entry.mode,target:date});
    }
  }
  if(!data.items.length)return data;
  const {live,byId}=await candidates(store,owner,dates,ids);
  for(const item of data.items) {
    if(item.state==='pending') {
      item.match=nearest(live,item.text,item.target);
      continue;
    }
    const row=byId.get(item.todo);
    if(!row){item.state='unknown';continue;}
    if(row.deleted_at){item.state='deleted';continue;}
    item.link=row;
    item.state=row.completed?'done':'linked';
    item.overdue=!row.completed&&Boolean(row.date&&row.date<day)&&!item.ack;
  }
  // 不让大量旧回执挤掉还要处理的事。
  let closed=0;
  data.items=data.items.filter(item=>!['done','deleted'].includes(item.state)||++closed<=30);
  return data;
}

async function decide(store,actor,body) {
  const owner=actor.id,key=sourceKey(body.source);
  const entry=await receipt(store,owner,key);
  if(!entry||entry.version!==body.version||!current(entry,await sourceRow(store,owner,body.source)))stale();
  if(body.action==='retry') {
    if(!retryable(entry))stale();
    entry.started=new Date().toISOString();entry.generation=(await prefs(store,owner)).version;
    save(store,owner,key,entry);
    return {actor,job:entry};
  }
  const item=entry.items.find(x=>x.id===body.id);
  if(!item)stale();
  if(item.state!=='pending') {
    if(body.action==='ack'&&item.state==='linked'&&item.todo===body.todo&&!item.ack) {
      const row=(await candidates(store,owner,[],[item.todo])).byId.get(item.todo);
      if(!row||row.deleted_at||row.completed||!row.date||row.date>=today()||row.version!==body.todoVersion)stale();
      item.ack=today();
    } else if(item.action===body.action&&
      (body.action==='ignore'||body.action==='add'&&body.date===item.date||body.action==='link'&&body.todo===item.todo))
      return {replayed:true};
    else stale();
  } else if(body.action==='ignore') {
    item.state='ignored';item.action='ignore';
  } else {
    if(!['add','link'].includes(body.action)||!validTarget(body.date,today()))invalid();
    const {live}=await candidates(store,owner,[body.date],[]);
    const match=nearest(live,item.text,body.date);
    if(body.action==='link') {
      if(!match||match.id!==body.todo||match.version!==body.todoVersion)stale();
      item.todo=match.id;
    } else {
      if(match&&(body.distinct!==match.id||body.todoVersion!==match.version))
        throw fail(409,'FOLLOWUP_MATCH','已找到相似待办，请核对后再决定。');
      // 候选编号在首次分析时已经固定。待办写入和确认收据同一批提交。
      await addConfirmedTodo(store,actor,{id:item.id,text:item.text,date:body.date});
      item.todo=item.id;
    }
    Object.assign(item,{state:'linked',date:body.date,action:body.action});
  }
  save(store,owner,key,entry);
  return {actor};
}
async function change(store,actor,body) {
  const owner=actor.id,setting=await prefs(store,owner);
  if(body.action==='set') {
    if(typeof body.enabled!=='boolean')invalid();
    if(body.revision!==setting.version)stale();
    save(store,owner,'prefs',{enabled:body.enabled,version:setting.version+1});
    return {actor};
  }
  if(!setting.enabled)stale();
  if(body.action==='moved') {
    if(!uuid(body.from)||!uuid(body.to)||body.from===body.to)invalid();
    const {byId}=await candidates(store,owner,[],[body.from,body.to]);
    const from=byId.get(body.from),to=byId.get(body.to);
    if(!from?.deleted_at||!to||to.deleted_at||from.text!==to.text)stale();
    await transferFollowups(store,owner,[body]);
    return store.pending.length?{actor}:{replayed:true};
  }
  if(!uuid(body.source)||!Number.isSafeInteger(body.version))invalid();
  return decide(store,actor,body);
}
export async function handleFollowups(db,request,env,origin,session,expectedScope) {
  const owner=session?.userId;
  if(!owner||env.LOGIN_REQUIRED!=='1'||owner!==dailyNotesOwner(env)||owner!==env.PUBLIC_BUSINESS_USER_ID||
    request.headers.get('X-Followup-Owner')!==expectedScope)noAccess();
  const read=()=>consistentRead(db,store=>list(store,owner));
  if(request.method==='GET')return reply(await read());
  if(request.method!=='POST')invalid();
  requireOrigin(request,origin);
  if(request.headers.get('X-Public-Business')!=='1')noAccess();
  const body=await bodyFor(request);
  if(body.action==='match') {
    if(!uuid(body.source)||!validTarget(body.date,today()))invalid();
    return reply(await consistentRead(db,async store=>{
      if(!(await prefs(store,owner)).enabled)stale();
      const entry=await receipt(store,owner,sourceKey(body.source));
      const item=entry?.items.find(i=>i.id===body.id&&i.state==='pending');
      if(!item||entry.version!==body.version||!current(entry,await sourceRow(store,owner,body.source)))stale();
      return {match:nearest((await candidates(store,owner,[body.date],[])).live,item.text,body.date)};
    }));
  }
  const result=await mutate(db,store=>change(store,asActor(session),body));
  if(result.job)await finishReading(db,env,session,result.job);
  return reply(await read());
}
