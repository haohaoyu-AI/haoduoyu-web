import {notePageChange,pageRevision} from './page-revision.mjs';
// 专注记录（多台设备合计、长期保存）、挂件标签设置、待办标签。
// 数据都归碎碎念主人（DAILY_NOTES_OWNER_ID），读写权限与碎碎念相同：公开工作区免登录可读写，
// 写入需要同源 + X-Public-Business: 1。时间一律由服务器记，按北京时间切日。
import {bodyFor,fail} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {snapshotDate} from './business-snapshot.mjs';
import {noteEditor,limitNoteWrites} from './public-note-access.mjs';
import {BEIJING_OFFSET,DAY,beijingDay,shift} from './lib/time.mjs';
import {todoPredecessors} from './todo-lineage.mjs';
import {ensureFocusSchema} from './focus-schema.mjs';

export const FOCUS_ROUTES=['/focus','/widget-settings','/todo-tags'];
export const isFocusRoute=route=>FOCUS_ROUTES.some(base=>route===base||route.startsWith(base+'/'));
export const BUILTIN_TAGS=Object.freeze(['全部','工作','生活']);
export const DEFAULT_WIDGET_TAGS=BUILTIN_TAGS;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const fields='id,status,label,todo_id,todo_text,planned_seconds,segments_json,started_at,ended_at,device,version,created_at,updated_at';
const json=value=>Response.json({data:value},{headers:{'Cache-Control':'private, no-store'}});
const MAX_SESSION_MS=DAY; // 一次专注最多计 24 小时，忘了结束也不会把统计撑爆
const RANGE_ROWS=5000;

function id(value,name='专注记录') {
  if(typeof value!=='string'||!uuid.test(value))throw fail(400,'VALIDATION_ERROR',name+'标识无效');
  return value.toLowerCase();
}
export function tagName(value) {
  if(typeof value!=='string'||!value.isWellFormed())throw fail(400,'VALIDATION_ERROR','标签无效');
  const name=value.trim().normalize('NFC');
  if(!name||[...name].length>32||/[\u0000-\u001f\u007f]/.test(name))throw fail(400,'VALIDATION_ERROR','标签须为 1–32 字');
  return name;
}
function optionalTag(value) {
  if(value===undefined||value===null||value==='')return null;
  const name=tagName(value);
  if(name==='全部'||name==='无标签')throw fail(400,'VALIDATION_ERROR','「'+name+'」不能作为专注标签');
  return name;
}
/** 待办文字只是显示用的副本：待办本身允许的怪字符（控制符、坏掉的表情）直接去掉，不因此拒绝开始专注。 */
function todoText(value) {
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='string')throw fail(400,'VALIDATION_ERROR','待办文字无效');
  const text=value.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').trim();
  return text?[...text].slice(0,500).join(''):null;
}
function optionalText(value,max,name) {
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='string'||!value.isWellFormed()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
    throw fail(400,'VALIDATION_ERROR',name+'无效');
  const text=value.trim();
  if(!text)return null;
  return [...text].slice(0,max).join('');
}
function keysOnly(input,allowed,required=[]) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!allowed.includes(key))||
    required.some(key=>!Object.hasOwn(input,key)))throw fail(400,'VALIDATION_ERROR','专注字段无效');
}
function versionOf(input) {
  if(!Number.isSafeInteger(input.version)||input.version<1||input.version>=Number.MAX_SAFE_INTEGER)
    throw fail(400,'VALIDATION_ERROR','专注版本无效');
  return input.version;
}
function queryFor(query,allowed) {
  if([...query.keys()].some(key=>!allowed.includes(key)||query.getAll(key).length!==1))
    throw fail(400,'VALIDATION_ERROR','专注查询参数无效');
}
const iso=ms=>new Date(ms).toISOString();
const segmentsOf=row=>JSON.parse(row.segments_json);
// 一次专注最多计多久：定了时长的按计划时长封顶（到点没关也不多算），不限时的最多 24 小时。
const limitMs=planned=>planned?Math.min(planned*1000,MAX_SESSION_MS):MAX_SESSION_MS;
/** 实际计入的时段（进行中的按现在算，超过封顶的部分不算）。 */
function countedSpans(segments,now,planned=null) {
  const out=[];let budget=limitMs(planned);
  for(const [start,rawEnd] of segments) {
    if(budget<=0)break;
    const end=Math.min(rawEnd??now,start+budget);
    if(end>start){out.push([start,end]);budget-=end-start;}
  }
  return out;
}
function focusedMs(segments,now,planned=null) {
  let total=0;
  for(const [start,end] of segments)total+=Math.max(0,(end??now)-start);
  return Math.min(total,limitMs(planned));
}
export function sessionView(row,now=Date.now()) {
  const segments=segmentsOf(row),open=segments.at(-1)?.[1]===null;
  const focused=focusedMs(segments,now,row.planned_seconds);
  return {id:row.id,status:row.status,label:row.label,todo_id:row.todo_id,todo_text:row.todo_text,
    planned_seconds:row.planned_seconds,started_at:row.started_at,ended_at:row.ended_at,device:row.device,
    focused_seconds:Math.floor(focused/1000),running_since:open?iso(segments.at(-1)[0]):null,
    remaining_seconds:row.planned_seconds===null||row.status==='finished'?null:Math.max(0,row.planned_seconds-Math.floor(focused/1000)),
    segments:segments.map(([start,end])=>[iso(start),end===null?null:iso(end)]),
    version:row.version,created_at:row.created_at,updated_at:row.updated_at};
}

// 北京时间的日期区间 → UTC 毫秒
const dayStart=date=>Date.parse(date+'T00:00:00Z')-BEIJING_OFFSET;
export function periodRange(period,date) {
  if(period==='day')return {from:date,to:date};
  if(period==='week') {
    const weekday=(new Date(date+'T00:00:00Z').getUTCDay()+6)%7;
    const from=shift(date,-weekday);return {from,to:shift(from,6)};
  }
  if(period==='month') {
    const from=date.slice(0,8)+'01',next=new Date(Date.UTC(+date.slice(0,4),+date.slice(5,7),1)).toISOString().slice(0,10);
    return {from,to:shift(next,-1)};
  }
  throw fail(400,'VALIDATION_ERROR','period 只能是 day、week 或 month');
}
/** 把每段专注按北京时间零点拆开，累计到日期上。 */
export function splitByDay(segments,now,fromMs,toMs,planned=null) {
  const out=new Map();let budget=limitMs(planned);
  for(const [start,rawEnd] of segments) {
    let a=start;const end=Math.min(rawEnd??now,start+budget);
    budget-=Math.max(0,end-start);
    while(a<end) {
      const date=beijingDay(a),next=Math.min(end,dayStart(shift(date,1)));
      const lo=Math.max(a,fromMs),hi=Math.min(next,toMs);
      if(hi>lo)out.set(date,(out.get(date)||0)+hi-lo);
      a=next;
    }
    if(budget<=0)break;
  }
  return out;
}

async function ownerReady(store,owner) {
  if(!await store.get('SELECT id FROM users WHERE id=?',owner))throw fail(503,'NOTES_CONFIG','专注记录归属尚未核实');
}
async function reader(store,request,owner,env,origin) {
  const actor=await noteEditor(store,request,owner,env,'notes',origin);
  // 403 而不是 401：前端把 401 当作登录失效，会把其他登录身份踢出去。
  if(!actor)throw fail(403,'FORBIDDEN','专注记录只对网站主人开放');
  return actor;
}
async function activeRow(store,owner) {
  return store.get('SELECT '+fields+" FROM matrix_focus_sessions WHERE user_id=? AND status IN ('running','paused') AND deleted_at IS NULL ORDER BY started_at DESC LIMIT 1",owner);
}
async function rowFor(store,owner,sessionId) {
  return store.get('SELECT '+fields+' FROM matrix_focus_sessions WHERE user_id=? AND id=? AND deleted_at IS NULL',owner,sessionId);
}
async function rangeRows(store,owner,fromMs,toMs,label) {
  // 开始时间早于区间结束、且没结束或结束在区间开始之后的记录。
  const rows=await store.all('SELECT '+fields+' FROM matrix_focus_sessions WHERE user_id=? AND deleted_at IS NULL AND started_at<? AND (ended_at IS NULL OR ended_at>=?)'+
    (label===undefined?'':label===null?' AND label IS NULL':' AND label=?')+' ORDER BY started_at LIMIT ?',
  ...[owner,iso(toMs),iso(fromMs),...(label===undefined||label===null?[]:[label]),RANGE_ROWS+1]);
  if(rows.length>RANGE_ROWS)throw fail(413,'FOCUS_TOO_LARGE','这段时间的专注记录太多，请缩小范围');
  return rows;
}
function labelFilter(query) {
  if(!query.has('label'))return undefined;
  const value=query.get('label');
  if(value==='全部'||value==='')return undefined;
  if(value==='无标签')return null;
  return tagName(value);
}

export async function focusSummary(store,owner,{period='day',date,label}={},now=Date.now()) {
  const {from,to}=periodRange(period,date),fromMs=dayStart(from),toMs=dayStart(shift(to,1));
  const rows=await rangeRows(store,owner,fromMs,toMs,label);
  const days=new Map(),labels=new Map(),todos=new Map(),sessions=[];let total=0;
  for(const row of rows) {
    const parts=splitByDay(segmentsOf(row),now,fromMs,toMs,row.planned_seconds);
    let ms=0;for(const [day,value] of parts){days.set(day,(days.get(day)||0)+value);ms+=value;}
    if(!ms)continue;
    total+=ms;
    const key=row.label??'';labels.set(key,(labels.get(key)||0)+ms);
    if(row.todo_id) {
      const item=todos.get(row.todo_id)||{todo_id:row.todo_id,todo_text:row.todo_text,ms:0};
      item.ms+=ms;item.todo_text=row.todo_text||item.todo_text;todos.set(row.todo_id,item);
    }
    sessions.push({...sessionView(row,now),seconds_in_range:Math.floor(ms/1000)});
  }
  const dayList=[];for(let day=from;day<=to;day=shift(day,1))dayList.push({date:day,seconds:Math.floor((days.get(day)||0)/1000)});
  return {period,date,from,to,label:label===undefined?null:label??'无标签',timezone:'Asia/Shanghai',
    total_seconds:Math.floor(total/1000),session_count:sessions.length,days:dayList,
    labels:[...labels].map(([name,ms])=>({label:name||null,seconds:Math.floor(ms/1000)})).sort((a,b)=>b.seconds-a.seconds),
    todos:[...todos.values()].map(item=>({todo_id:item.todo_id,todo_text:item.todo_text,seconds:Math.floor(item.ms/1000)})).sort((a,b)=>b.seconds-a.seconds),
    sessions:sessions.reverse().slice(0,200)};
}

// An unchanged clock needs no history lookup. The token is only a freshness
// hint: the owner check and both sides of consistentRead still run on every call.
// Older windows get the full, unchanged response. Active clocks use a precise baseline and server time.
async function currentFocus(store,request,owner,now,today,revision,db) {
  const seen=request.headers.get('X-Focus-Check'),marker=today+':'+revision;
  if(seen===marker)return {same:true,marker,server_time:iso(now)};
  // A continuous run of reading saves or delivery pulses leaves the workbench
  // unchanged. Focus writes advance its fence. Gaps fall back to global revision.
  if(seen?.startsWith(today+':')) {
    const previous=Number(seen.slice(today.length+1));
    if(Number.isSafeInteger(previous)&&previous>=0&&previous<revision&&seen===today+':'+previous) {
      const fence=await pageRevision(db,'workbench',revision);
      if(previous>=fence.page_revision)return {same:true,marker:seen,server_time:iso(now)};
    }
  }
  const start=dayStart(today),end=start+DAY,before=iso(start),after=iso(end);
  // One pass instead of two. Keep paused sessions across any number of midnights.
  const rows=await store.all(`SELECT ${fields} FROM matrix_focus_sessions WHERE user_id=? AND deleted_at IS NULL
    AND (status IN ('running','paused') OR (started_at<? AND (ended_at IS NULL OR ended_at>=?)))
    ORDER BY started_at LIMIT ?`,owner,after,before,RANGE_ROWS+2);
  let active=null,total=0,count=0;
  for(const row of rows) {
    if(row.status==='running'||row.status==='paused')active=row;
    if(row.started_at>=after||row.ended_at!=null&&row.ended_at<before)continue;
    if(++count>RANGE_ROWS)throw fail(413,'FOCUS_TOO_LARGE','这段时间的专注记录太多，请缩小范围');
    total+=splitByDay(segmentsOf(row),now,start,end,row.planned_seconds).get(today)??0;
  }
  const session=active?sessionView(active,now):null;
  const current={session,today:{date:today,total_seconds:Math.floor(total/1000)},server_time:iso(now)};
  if(seen===null)return current;
  if(!active)return {...current,marker};
  if(active.status==='running'&&!(Date.parse(session.running_since)<=now))return current;
  return {...current,marker,clock:{today_ms:total,focused_ms:focusedMs(segmentsOf(active),now,active.planned_seconds)}};
}

async function handleRead(store,request,route,owner,env,origin,query,revision,db) {
  await reader(store,request,owner,env,origin);
  await ownerReady(store,owner);
  const now=Date.now(),today=beijingDay(now);
  if(route==='/focus/current') {
    queryFor(query,[]);
    return currentFocus(store,request,owner,now,today,revision,db);
  }
  if(route==='/focus/summary') {
    queryFor(query,['period','date','label']);
    const date=query.has('date')?snapshotDate(query.get('date')):today;
    return focusSummary(store,owner,{period:query.get('period')||'day',date,label:labelFilter(query)},now);
  }
  if(route==='/focus/daily') {
    queryFor(query,['from','to','label']);
    const to=query.has('to')?snapshotDate(query.get('to')):today,from=query.has('from')?snapshotDate(query.get('from')):shift(to,-29);
    if(from>to||Date.parse(to)-Date.parse(from)>366*DAY)throw fail(400,'VALIDATION_ERROR','日期范围需在 1–367 天内');
    const label=labelFilter(query),fromMs=dayStart(from),toMs=dayStart(shift(to,1));
    const rows=await rangeRows(store,owner,fromMs,toMs,label),days=new Map(),counts=new Map();
    for(const row of rows)for(const [day,ms] of splitByDay(segmentsOf(row),now,fromMs,toMs,row.planned_seconds)) {
      days.set(day,(days.get(day)||0)+ms);counts.set(day,(counts.get(day)||new Set()).add(row.id));
    }
    const out=[];for(let day=from;day<=to;day=shift(day,1))out.push({date:day,seconds:Math.floor((days.get(day)||0)/1000),sessions:counts.get(day)?.size||0});
    return {from,to,label:label===undefined?null:label??'无标签',timezone:'Asia/Shanghai',days:out,
      total_seconds:out.reduce((sum,day)=>sum+day.seconds,0)};
  }
  if(route==='/focus/todos') {
    queryFor(query,['ids']);
    const ids=query.has('ids')?query.get('ids').split(',').filter(Boolean).map(value=>id(value,'待办')):null;
    if(ids&&ids.length>200)throw fail(400,'VALIDATION_ERROR','一次最多查 200 条待办');
    if(ids&&!ids.length)return {todos:[]};
    const prior=ids&&env.verifiedLoginUserId===owner&&request.headers.get('X-Todo-Lineage')==='1'
      ?await todoPredecessors(store,owner,ids):new Map();
    const lookup=prior.size?[...new Set([...ids,...[...prior.values()].flatMap(set=>[...set])])]:ids;
    const rows=await store.all('SELECT '+fields+' FROM matrix_focus_sessions WHERE user_id=? AND deleted_at IS NULL AND todo_id IS NOT NULL'+
      (ids?' AND todo_id IN (SELECT value FROM json_each(?))':'')+' ORDER BY started_at LIMIT ?',owner,...(lookup?[JSON.stringify(lookup)]:[]),RANGE_ROWS+1);
    if(rows.length>RANGE_ROWS)throw fail(413,'FOCUS_TOO_LARGE','待办专注记录太多，请用 ids 指定待办');
    const totals=new Map();
    for(const row of rows) {
      const item=totals.get(row.todo_id)||{todo_id:row.todo_id,todo_text:row.todo_text,seconds:0,sessions:0,last_at:null};
      item.seconds+=Math.floor(focusedMs(segmentsOf(row),now,row.planned_seconds)/1000);item.sessions++;
      item.todo_text=row.todo_text||item.todo_text;item.last_at=row.ended_at||iso(now);
      totals.set(row.todo_id,item);
    }
    const shown=prior.size?ids.map(todo_id=>{
      const parts=[...(prior.get(todo_id)||[]),todo_id].map(id=>totals.get(id)).filter(Boolean);
      if(!parts.length)return null;
      const latest=parts.sort((a,b)=>b.last_at.localeCompare(a.last_at))[0];
      return {...latest,todo_id,seconds:parts.reduce((sum,x)=>sum+x.seconds,0),sessions:parts.reduce((sum,x)=>sum+x.sessions,0)};
    }).filter(Boolean):[...totals.values()];
    return {todos:shown.sort((a,b)=>b.seconds-a.seconds)};
  }
  if(/^\/focus\/sessions\/[^/]+$/.test(route)) {
    queryFor(query,[]);
    const row=await rowFor(store,owner,id(route.split('/')[3]));
    if(!row)throw fail(404,'NOT_FOUND','专注记录不存在');
    return sessionView(row,now);
  }
  if(route==='/widget-settings') {
    queryFor(query,[]);
    return widgetSettings(store,owner);
  }
  if(route==='/todo-tags') {
    queryFor(query,['ids']);
    const ids=(query.get('ids')||'').split(',').filter(Boolean).map(value=>id(value,'待办'));
    if(ids.length>200)throw fail(400,'VALIDATION_ERROR','一次最多查 200 条待办');
    if(!ids.length)return {tags:{}};
    const rows=await store.all('SELECT todo_id,tag FROM matrix_todo_tags WHERE user_id=? AND todo_id IN (SELECT value FROM json_each(?))',owner,JSON.stringify(ids));
    return {tags:Object.fromEntries(rows.map(row=>[row.todo_id,row.tag]))};
  }
  throw fail(404,'NOT_FOUND','专注接口不存在');
}

async function availableTags(store,owner) {
  const labels=await store.all('SELECT name FROM matrix_note_labels WHERE user_id=? AND name NOT IN (SELECT name FROM matrix_note_label_archives WHERE user_id=?) ORDER BY created_at,name LIMIT 200',owner,owner);
  return [...BUILTIN_TAGS,...labels.map(row=>row.name).filter(name=>!BUILTIN_TAGS.includes(name)&&name!=='无标签')];
}
export async function widgetSettings(store,owner) {
  const row=await store.get('SELECT tags_json,version,updated_at FROM matrix_widget_settings WHERE user_id=?',owner);
  const available=await availableTags(store,owner);
  const stored=row?JSON.parse(row.tags_json):[...DEFAULT_WIDGET_TAGS];
  // 碎碎念里删掉或归档的标签不再显示在挂件上；一个都不剩时回到默认。
  const tags=stored.filter(tag=>available.includes(tag));
  return {tags:tags.length?tags:[...DEFAULT_WIDGET_TAGS],available,version:row?.version||0,updated_at:row?.updated_at||null,
    is_default:!row};
}

async function handleWrite(db,request,route,owner,env,origin) {
  const method=request.method,query=new URL(request.url).searchParams;
  queryFor(query,[]);
  await noteEditor(storeFor(db),request,owner,env,'notes',origin,{write:true});
  limitNoteWrites(owner,'focus');
  const input=await bodyFor(request);
  const match=/^\/focus\/sessions\/([^/]+)(?:\/(pause|resume|finish))?$/.exec(route);
  const tagMatch=/^\/todo-tags\/([^/]+)$/.exec(route);
  let operation;
  if(route==='/focus/sessions'&&method==='POST')operation=startSession(input);
  else if(route==='/focus/records'&&method==='POST')operation=importRecord(input);
  else if(match&&match[2]&&method==='POST')operation=changeSession(id(match[1]),match[2],input);
  else if(match&&!match[2]&&method==='PATCH')operation=editSession(id(match[1]),input);
  else if(match&&!match[2]&&method==='DELETE')operation=deleteSession(id(match[1]),input);
  else if(route==='/widget-settings'&&method==='PUT')operation=saveWidgetSettings(input);
  else if(tagMatch&&method==='PUT')operation=saveTodoTag(id(tagMatch[1],'待办'),input);
  else throw fail(404,'NOT_FOUND','专注接口不存在');
  return (await mutate(db,async store=>{
    const actor=await noteEditor(store,request,owner,env,'notes',origin,{write:true});
    await ownerReady(store,owner);
    const result=await operation(store,owner,Date.now());
    if(!result.replayed&&route.startsWith('/focus/'))notePageChange(store,'focus');
    return result.replayed?{replayed:true,response:json(result.value)}:{actor,response:json(result.value)};
  })).response;
}

function startFields(input) {
  const planned=input.planned_minutes;
  if(planned!==undefined&&planned!==null&&(!Number.isInteger(planned)||planned<1||planned>1440))
    throw fail(400,'VALIDATION_ERROR','计划时长需为 1–1440 分钟');
  const todoId=input.todo_id===undefined||input.todo_id===null?null:id(input.todo_id,'待办');
  return {label:optionalTag(input.label),todo_id:todoId,todo_text:todoId?todoText(input.todo_text):null,
    planned_seconds:planned?Math.max(60,planned*60):null,device:optionalText(input.device,40,'设备名')};
}
const sameStart=(row,value)=>row.label===value.label&&row.todo_id===value.todo_id&&row.planned_seconds===value.planned_seconds;
function startSession(input) {
  keysOnly(input,['id','label','todo_id','todo_text','planned_minutes','device'],['id']);
  const sessionId=id(input.id),value=startFields(input);
  return async(store,owner,now)=>{
    const existing=await store.get('SELECT '+fields+',deleted_at FROM matrix_focus_sessions WHERE user_id=? AND id=?',owner,sessionId);
    if(existing) {
      if(existing.deleted_at||!sameStart(existing,value))throw fail(409,'IDEMPOTENCY_CONFLICT','这个专注标识已用于其他记录');
      return {replayed:true,value:sessionView(existing,now)};
    }
    const active=await activeRow(store,owner);
    if(active)throw fail(409,'FOCUS_ACTIVE','已有一个专注正在进行，请先继续或结束它');
    const time=iso(now),row={id:sessionId,status:'running',...value,segments_json:JSON.stringify([[now,null]]),
      started_at:time,ended_at:null,version:1,created_at:time,updated_at:time};
    store.queue('INSERT INTO matrix_focus_sessions(user_id,id,status,label,todo_id,todo_text,planned_seconds,segments_json,started_at,ended_at,device,version,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)',
      owner,row.id,row.status,row.label,row.todo_id,row.todo_text,row.planned_seconds,row.segments_json,row.started_at,null,row.device,1,time,time);
    return {value:sessionView(row,now)};
  };
}
function importRecord(input) {
  // 离线时在本机完成的专注，联网后补交。只收已结束的记录，同一个 id 重复提交只算一次。
  keysOnly(input,['id','label','todo_id','todo_text','device','started_at','ended_at','focused_seconds'],['id','started_at','ended_at','focused_seconds']);
  const sessionId=id(input.id),value=startFields(input);
  const start=Date.parse(input.started_at),end=Date.parse(input.ended_at),seconds=input.focused_seconds;
  if(typeof input.started_at!=='string'||typeof input.ended_at!=='string'||!Number.isFinite(start)||!Number.isFinite(end)||end<start||
    !Number.isInteger(seconds)||seconds<1||seconds>86400||seconds*1000>end-start+60000)
    throw fail(400,'VALIDATION_ERROR','补交的专注时间无效');
  return async(store,owner,now)=>{
    if(end>now+300000||start<now-400*DAY)throw fail(400,'VALIDATION_ERROR','补交的专注时间不在合理范围');
    const existing=await store.get('SELECT '+fields+',deleted_at FROM matrix_focus_sessions WHERE user_id=? AND id=?',owner,sessionId);
    if(existing) {
      if(existing.deleted_at||existing.status!=='finished'||existing.started_at!==iso(start)||!sameStart(existing,value))
        throw fail(409,'IDEMPOTENCY_CONFLICT','这个专注标识已用于其他记录');
      return {replayed:true,value:sessionView(existing,now)};
    }
    // 和已有专注真正计时的时段重叠的不收，免得同一段时间算两遍（比如离线时另一台设备也在专注）。
    // 按每段计时比，暂停中的、忘了结束的旧专注不会挡住补交。
    const from=Math.max(start,end-seconds*1000);
    const nearby=await store.all('SELECT segments_json,planned_seconds FROM matrix_focus_sessions WHERE user_id=? AND deleted_at IS NULL AND started_at<? AND (ended_at IS NULL OR ended_at>?) LIMIT ?',
      owner,iso(end),iso(from),RANGE_ROWS+1);
    if(nearby.length>RANGE_ROWS)throw fail(413,'FOCUS_TOO_LARGE','这段时间的专注记录太多，无法核对重叠');
    if(nearby.some(row=>countedSpans(segmentsOf(row),now,row.planned_seconds).some(([a,b])=>a<end&&b>from)))
      throw fail(409,'FOCUS_OVERLAP','这段时间已经有专注记录了');
    const time=iso(now),segments=[[from,end]];
    const row={id:sessionId,status:'finished',...value,segments_json:JSON.stringify(segments),started_at:iso(start),ended_at:iso(end),
      version:1,created_at:time,updated_at:time};
    store.queue('INSERT INTO matrix_focus_sessions(user_id,id,status,label,todo_id,todo_text,planned_seconds,segments_json,started_at,ended_at,device,version,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)',
      owner,row.id,row.status,row.label,row.todo_id,row.todo_text,row.planned_seconds,row.segments_json,row.started_at,row.ended_at,row.device,1,time,time);
    return {value:sessionView(row,now)};
  };
}
function changeSession(sessionId,action,input) {
  keysOnly(input,action==='finish'?['version','end_at','device']:['version','device'],['version']);
  const version=versionOf(input),device=optionalText(input.device,40,'设备名');
  const endAt=input.end_at===undefined||input.end_at===null?null:Date.parse(input.end_at);
  if(Number.isNaN(endAt)||input.end_at!==undefined&&input.end_at!==null&&typeof input.end_at!=='string')throw fail(400,'VALIDATION_ERROR','结束时间无效');
  const target={pause:'paused',resume:'running',finish:'finished'}[action];
  return async(store,owner,now)=>{
    const row=await rowFor(store,owner,sessionId);
    if(!row)throw fail(404,'NOT_FOUND','专注记录不存在');
    // 同一请求重发（网络重试）：状态已是目标且版本只多一。
    if(row.version===version+1&&row.status===target)return {replayed:true,value:sessionView(row,now)};
    if(row.version!==version)throw fail(409,'VERSION_CONFLICT','专注已在其他设备上变化，请刷新');
    if(row.status==='finished')throw fail(409,'FOCUS_FINISHED','这次专注已经结束');
    if(row.status===target)throw fail(409,'VERSION_CONFLICT','专注已是这个状态');
    const segments=segmentsOf(row),open=segments.at(-1)?.[1]===null;
    if(action==='pause'||action==='finish'&&open) {
      const last=segments.at(-1);
      // 计划时长到点后才点结束：end_at 可以把结束时间放回到点那一刻（不早于这段开始，不晚于现在）。
      // 定了时长的，网站自己算到点时刻，结束时间不会晚于它（不靠本机时钟，漏关也不多算）。
      const before=segments.slice(0,-1).reduce((sum,[a,b])=>sum+Math.max(0,b-a),0);
      const due=last[0]+Math.max(0,limitMs(row.planned_seconds)-before);
      last[1]=Math.min(endAt===null?now:Math.min(now,Math.max(last[0],endAt)),due);
    }
    if(action==='resume')segments.push([now,null]);
    const time=iso(now),ended=action==='finish'?iso(segments.at(-1)[1]??now):null;
    const value={...row,status:target,segments_json:JSON.stringify(segments),ended_at:ended,device:device??row.device,version:version+1,updated_at:time};
    store.queue('UPDATE matrix_focus_sessions SET status=?,segments_json=?,ended_at=?,device=?,version=?,updated_at=? WHERE user_id=? AND id=? AND version=?',
      value.status,value.segments_json,value.ended_at,value.device,value.version,time,owner,sessionId,version);
    store.expectChange();
    return {value:sessionView(value,now)};
  };
}
function editSession(sessionId,input) {
  // 改标签或关联的待办（开始后才想起来选标签的情况）。
  keysOnly(input,['version','label','todo_id','todo_text'],['version']);
  const version=versionOf(input);
  const patch={};
  if(Object.hasOwn(input,'label'))patch.label=optionalTag(input.label);
  if(Object.hasOwn(input,'todo_id')) {
    patch.todo_id=input.todo_id===null?null:id(input.todo_id,'待办');
    patch.todo_text=patch.todo_id?todoText(input.todo_text):null;
  } else if(Object.hasOwn(input,'todo_text'))throw fail(400,'VALIDATION_ERROR','改待办文字时要一起传 todo_id');
  if(!Object.keys(patch).length)throw fail(400,'VALIDATION_ERROR','没有要改的内容');
  return async(store,owner,now)=>{
    const row=await rowFor(store,owner,sessionId);
    if(!row)throw fail(404,'NOT_FOUND','专注记录不存在');
    const value={...row,...patch};
    if(row.version===version+1&&row.label===value.label&&row.todo_id===value.todo_id)return {replayed:true,value:sessionView(row,now)};
    if(row.version!==version)throw fail(409,'VERSION_CONFLICT','专注已在其他设备上变化，请刷新');
    const time=iso(now);Object.assign(value,{version:version+1,updated_at:time});
    store.queue('UPDATE matrix_focus_sessions SET label=?,todo_id=?,todo_text=?,version=?,updated_at=? WHERE user_id=? AND id=? AND version=?',
      value.label,value.todo_id,value.todo_text,value.version,time,owner,sessionId,version);
    store.expectChange();
    return {value:sessionView(value,now)};
  };
}
function deleteSession(sessionId,input) {
  keysOnly(input,['version'],['version']);
  const version=versionOf(input);
  return async(store,owner,now)=>{
    const row=await store.get('SELECT '+fields+',deleted_at FROM matrix_focus_sessions WHERE user_id=? AND id=?',owner,sessionId);
    if(!row)throw fail(404,'NOT_FOUND','专注记录不存在');
    if(row.deleted_at&&row.version===version+1)return {replayed:true,value:{id:sessionId,deleted:true}};
    if(row.deleted_at||row.version!==version)throw fail(409,'VERSION_CONFLICT','专注已在其他设备上变化，请刷新');
    const time=iso(now);
    // 软删除：数据还在库里，只是不再计入统计。进行中的先按现在收尾。
    const segments=segmentsOf(row);if(segments.at(-1)?.[1]===null)segments.at(-1)[1]=now;
    store.queue("UPDATE matrix_focus_sessions SET status='finished',segments_json=?,ended_at=coalesce(ended_at,?),version=?,updated_at=?,deleted_at=? WHERE user_id=? AND id=? AND version=?",
      JSON.stringify(segments),time,version+1,time,time,owner,sessionId,version);
    store.expectChange();
    return {value:{id:sessionId,deleted:true}};
  };
}
function saveWidgetSettings(input) {
  keysOnly(input,['tags','version'],['tags','version']);
  if(!Array.isArray(input.tags)||!input.tags.length||input.tags.length>30)throw fail(400,'VALIDATION_ERROR','挂件标签需要 1–30 个');
  const tags=input.tags.map(tagName);
  if(new Set(tags).size!==tags.length)throw fail(400,'VALIDATION_ERROR','挂件标签不能重复');
  if(!Number.isSafeInteger(input.version)||input.version<0)throw fail(400,'VALIDATION_ERROR','挂件设置版本无效');
  return async(store,owner)=>{
    const current=await widgetSettings(store,owner),stored=await store.get('SELECT tags_json,version FROM matrix_widget_settings WHERE user_id=?',owner);
    const unknown=tags.filter(tag=>!current.available.includes(tag));
    if(unknown.length)throw fail(400,'VALIDATION_ERROR','没有这个标签：'+unknown.join('、'));
    const sameTags=stored&&stored.tags_json===JSON.stringify(tags);
    if(sameTags&&(stored.version===input.version||stored.version===input.version+1))return {replayed:true,value:current};
    if((stored?.version||0)!==input.version)throw fail(409,'VERSION_CONFLICT','挂件设置已在其他设备上修改，请刷新');
    const time=new Date().toISOString(),version=input.version+1;
    if(stored) {
      store.queue('UPDATE matrix_widget_settings SET tags_json=?,version=?,updated_at=? WHERE user_id=? AND version=?',JSON.stringify(tags),version,time,owner,input.version);
      store.expectChange();
    } else store.queue('INSERT INTO matrix_widget_settings(user_id,tags_json,version,updated_at) VALUES(?,?,?,?)',owner,JSON.stringify(tags),version,time);
    return {value:{...current,tags,version,updated_at:time,is_default:false}};
  };
}
function saveTodoTag(todoId,input) {
  keysOnly(input,['tag'],['tag']);
  const tag=optionalTag(input.tag);
  return async(store,owner)=>{
    const row=await store.get('SELECT tag FROM matrix_todo_tags WHERE user_id=? AND todo_id=?',owner,todoId);
    if((row?.tag??null)===tag)return {replayed:true,value:{todo_id:todoId,tag}};
    if(tag!==null) {
      const available=await availableTags(store,owner);
      if(!available.includes(tag))throw fail(400,'VALIDATION_ERROR','没有这个标签，请先在碎碎念里建好');
    }
    const time=new Date().toISOString();
    if(tag===null)store.queue('DELETE FROM matrix_todo_tags WHERE user_id=? AND todo_id=?',owner,todoId);
    else store.queue('INSERT INTO matrix_todo_tags(user_id,todo_id,tag,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,todo_id) DO UPDATE SET tag=excluded.tag,updated_at=excluded.updated_at',owner,todoId,tag,time);
    return {value:{todo_id:todoId,tag}};
  };
}

export async function handleFocus(db,request,route,env,origin,initialRevision) {
  const owner=dailyNotesOwner(env),query=new URL(request.url).searchParams;
  await ensureFocusSchema(db);
  if(request.method==='GET')return consistentRead(db,async (store,revision)=>json(await handleRead(store,request,route,owner,env,origin,query,revision,db)),initialRevision);
  return handleWrite(db,request,route,owner,env,origin);
}
