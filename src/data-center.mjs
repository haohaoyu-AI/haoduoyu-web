import {sampleId,sampleView} from './read-meter.mjs';
// 「数据管理中心」（设置里，和 API 管理并列）：只读地看一眼数据在不在、数据库好不好、备份和同步有没有回执。
// 规矩：
//   一、只给浏览器里直接登录着的主人。助理（MCP）、后台钥匙、老凭证都进不来；唯一例外是备份回执那一个接口，只收美国服务器那把钥匙。
//   二、不建表、不加迁移：检查结果和备份回执各占审计表固定的一行，反复覆盖。
//   三、省读量：打开页面只读这几行固定的记录和后台钥匙的「最近用过」；数各个模块有多少条要主人点「重新检查」才做，
//      十分钟内不重复做，每次读了多少行原样记下来给主人看。
//   四、只报数字、时间和状态词。不返回正文、标题、文件名、钥匙和连接凭据，也不提供执行 SQL、改数据、删数据、恢复的入口。
//   五、拿不到可靠回执的一律写「未核实」（null / known:false），页面不许把它画成正常。
import {dailyNotesOwner} from './daily-notes.mjs';
import {bodyFor,fail,requireOrigin} from './security.mjs';

const BASE='/data-center',CHECK=BASE+'/check',RECEIPT=BASE+'/receipts/backup';
const SNAPSHOT='data-center:snapshot',RECEIPTS='data-center:backup-receipts',SIGNAL='fish-buddy:signal';
const CHECK_GAP_MS=10*60000,CHECKS_PER_DAY=24,KEEP_RECEIPTS=30,DAY=86400000;
// 页面用得上的只有这四类每天跑的后台程序；别的钥匙（助理、机器人、老凭证）不往页面带。
const JOB_KINDS=['server','archive','diary','recording'];
/** 这版网站需要的最新一项表结构。加了新迁移要跟着改（tests/data-center.test.mjs 会对着 drizzle 的清单核）。 */
export const DATA_CENTER_SCHEMA='0036_buddy_chat';
// 没有迁移登记表时，靠这几样东西在不在来认表结构到了哪一步（从新到旧）。
const MARKERS=[['0036_buddy_chat','table','matrix_buddy_chat'],
  ['0035_audit_bootstrap_index','index','matrix_audit_bootstrap'],['0034_drive_archive','table','matrix_drive_archive'],
  ['0033_recordings','table','matrix_recordings'],['0032_focus_widget_tags','table','matrix_focus_sessions']];
// Cloudflare D1 免费额度（2026-12-24 对着官方文档核过）：按天算，每天 UTC 0 点（北京时间 8 点）清零。
export const D1_FREE=Object.freeze({rowsReadPerDay:5_000_000,rowsWrittenPerDay:100_000,databaseBytes:500*1024*1024,resetUtcHour:0});
const PLACES=['server','drive','r2','local','other'],VERIFIED=['passed','failed','none'];
const reply=(data,status=200)=>Response.json({data},{status,headers:{'Cache-Control':'private, no-store'}});

export const dataCenterRoute=route=>route===BASE||route===CHECK||route===RECEIPT;
/** 后台钥匙的名单里只有这一条：美国服务器报「这次备份做得怎么样」。 */
export const dataCenterReceiptRoute=RECEIPT;

// 库里的时间有两种写法：多数表是 ISO 字符串，录音表是毫秒数。都换成 ISO；认不出的当没有。
const stamp=value=>{
  const time=typeof value==='number'?value:typeof value==='string'&&value.length<=40?Date.parse(value):NaN;
  return Number.isFinite(time)&&time>0&&time<8.64e15?new Date(time).toISOString():null;
};
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const readRow=(db,id)=>db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(id);
const saveRow=(db,id,action,detail,at)=>db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json`).bind(id,'data-center',action,id,JSON.stringify(detail),at);
function parsed(row) {
  try {const value=JSON.parse(row?.detail_json||'null');return value&&typeof value==='object'&&!Array.isArray(value)?value:null;} catch {return null;}
}

/** 一条备份回执：只有这五样，多一个字段、换一种写法都不收。没有文件名、路径和说明文字。 */
export function backupReceipt(input,now=Date.now()) {
  const bad=()=>fail(400,'VALIDATION_ERROR','备份回执格式不对');
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join()!=='at,bytes,ok,place,verified')throw bad();
  const at=typeof input.at==='string'?stamp(input.at):null,time=at?Date.parse(at):NaN;
  if(!at||time>now+5*60000||time<now-7*DAY||typeof input.ok!=='boolean'||!PLACES.includes(input.place)||!VERIFIED.includes(input.verified)||
    !Number.isSafeInteger(input.bytes)||input.bytes<0||input.bytes>1e13)throw bad();
  // 没备份成的不能同时说「核验通过」；没有大小的成功回执也不算数。
  if(!input.ok&&input.verified==='passed'||input.ok&&input.bytes===0)throw bad();
  return {at,ok:input.ok,place:input.place,bytes:input.bytes,verified:input.verified};
}
function savedReceipts(row,now) {
  const list=parsed(row)?.list;
  if(!Array.isArray(list))return [];
  const out=[];
  for(const item of list.slice(0,KEEP_RECEIPTS)) {
    try {
      const {received_at,...rest}=item||{},received=stamp(received_at);
      if(!received)continue;
      // 存下来的回执不再按「七天内」卡，只按格式认。
      out.push({...backupReceipt(rest,Date.parse(rest.at)),received_at:received});
    } catch {/* 认不出的那条不显示 */}
  }
  return out.filter(item=>Date.parse(item.received_at)<=now+5*60000);
}
async function takeReceipt(db,request) {
  if(request.method!=='PUT')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  const input=await bodyFor(request);
  if(JSON.stringify(input).length>300)throw fail(413,'PAYLOAD_TOO_LARGE','备份回执太长');
  const now=Date.now(),next=backupReceipt(input,now),list=savedReceipts(await readRow(db,RECEIPTS).first(),now);
  // 同一次备份重复报：照最后一次的写，不多占一条。
  const kept=list.filter(item=>item.at!==next.at),received_at=new Date(now).toISOString();
  const saved=[{...next,received_at},...kept].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,KEEP_RECEIPTS);
  await saveRow(db,RECEIPTS,'data-center.backup-receipt',{list:saved},received_at).run();
  return reply({at:next.at,saved:true,kept:saved.length});
}

function savedSnapshot(row) {
  const value=parsed(row);
  return value&&stamp(value.checked_at)&&Array.isArray(value.modules)?value:null;
}
function fishSignal(row) {
  const value=parsed(row),at=stamp(value?.at);
  return at&&['ok','paused','fault'].includes(value.desk)?{at,desk:value.desk}:null;
}
// 后台钥匙按种类归一下：只说哪一类、最近什么时候用过、有几把。不带名字和编号。
function keyKinds(rows) {
  const kinds={};
  for(const row of rows) {
    let permissions;
    try {permissions=JSON.parse(row.permissions_json);} catch {continue;}
    const first=Array.isArray(permissions)&&typeof permissions[0]==='string'?permissions[0]:'';
    const kind=first.startsWith('service:assistant:')?'assistant':first.startsWith('service:')?first.slice(8):first==='mcp'?'mcp':
      first==='read'||first==='write'?'legacy':'';
    if(!JOB_KINDS.includes(kind))continue;
    const used=stamp(row.last_used_at),entry=kinds[kind]??={count:0,last_used_at:null};
    entry.count++;
    if(used&&(!entry.last_used_at||used>entry.last_used_at))entry.last_used_at=used;
  }
  return kinds;
}
/** 打开页面读的：固定四行 + 没撤销的钥匙（十来把）。不数任何业务表。 */
async function overview(db) {
  const now=Date.now();
  const [snapshot,receipts,signal,keys,sample]=await db.batch([readRow(db,SNAPSHOT),readRow(db,RECEIPTS),readRow(db,SIGNAL),
    db.prepare('SELECT permissions_json,last_used_at FROM matrix_api_keys WHERE revoked_at IS NULL LIMIT 200'),readRow(db,sampleId(now))]);
  const rows=[snapshot,receipts,signal,keys,sample].reduce((sum,result)=>sum+(count(result.meta?.rows_read)??0),0);
  return reply({now:new Date(now).toISOString(),snapshot:savedSnapshot(snapshot.results[0]),backups:savedReceipts(receipts.results[0],now),
    desk:fishSignal(signal.results[0]),keys:keyKinds(keys.results),quota:D1_FREE,schema_expected:DATA_CENTER_SCHEMA,
    check_gap_seconds:CHECK_GAP_MS/1000,checks_per_day:CHECKS_PER_DAY,page_rows_read:rows,read_sample:sampleView(sample.results[0],now)});
}

// 每个模块一句只数数的查询：有多少条、最近一次改动（或最新一篇的日期）。不取任何正文列。
function moduleQueries(db,owner,has) {
  const q=(sql,...args)=>db.prepare(sql).bind(...args),actor='diary-input:'+owner,list=[];
  const add=(id,part,table,statement,stampKind='updated')=>{if(has(table))list.push({id,part,stampKind,statement});};
  add('diary','main','matrix_drive_archive',q("SELECT count(*) n,max(date) latest FROM matrix_drive_archive WHERE kind='diary'"),'date');
  add('recording','archive','matrix_drive_archive',q("SELECT count(*) n,max(date) latest FROM matrix_drive_archive WHERE kind='recording'"),'date');
  add('recording','main','matrix_recordings',q('SELECT count(*) n,max(updated_at) latest FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL',owner));
  add('note','main','matrix_note_entries',q('SELECT count(*) n,max(updated_at) latest FROM matrix_note_entries WHERE user_id=? AND deleted_at IS NULL',owner));
  add('todo','main','matrix_todos',q('SELECT count(*) n,max(updated_at) latest FROM matrix_todos WHERE user_id=?',owner));
  add('todo','unscheduled','matrix_unscheduled_todos',q('SELECT count(*) n,max(updated_at) latest FROM matrix_unscheduled_todos WHERE user_id=? AND deleted_at IS NULL',owner));
  add('article','main','matrix_review_articles',q('SELECT count(*) n,max(updated_at) latest FROM matrix_review_articles WHERE user_id=?',owner));
  add('article','ledger','matrix_articles',q('SELECT count(*) n,max(updated_at) latest FROM matrix_articles'));
  add('heart','main','matrix_idempotency',q("SELECT count(*) n,max(created_at) latest FROM matrix_idempotency WHERE actor=? AND key>='heart-entry:' AND key<'heart-entry;'",actor));
  add('report','main','matrix_ai_reports',q('SELECT count(*) n,max(created_at) latest FROM matrix_ai_reports WHERE user_id=?',owner));
  add('memo','main','matrix_memo_notes',q('SELECT count(*) n,max(updated_at) latest FROM matrix_memo_notes WHERE user_id=? AND deleted_at IS NULL',owner));
  return list;
}
const MODULES=['diary','recording','note','todo','article','heart','report','memo'];
const dateOnly=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value:null;

async function check(db,request,owner,origin) {
  if(request.method!=='POST')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  requireOrigin(request,origin);
  if(request.headers.get('x-public-business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
  const started=Date.now(),before=savedSnapshot(await readRow(db,SNAPSHOT).first());
  const waited=before?started-Date.parse(before.checked_at):Infinity;
  // 十分钟内查过：直接给上次的，不再数一遍。
  if(waited>=0&&waited<CHECK_GAP_MS)return reply({snapshot:before,saved:false,reason:'recent',retry_after_seconds:Math.ceil((CHECK_GAP_MS-waited)/1000)});
  // 一天（按 Cloudflare 的统计窗口，UTC 的一天）最多数 24 遍：就算一直点，花掉的读量也有个头。
  const today=new Date(started).toISOString().slice(0,10),doneToday=before?.day===today?count(before.checks_today)??0:0;
  if(doneToday>=CHECKS_PER_DAY)return reply({snapshot:before,saved:false,reason:'daily',
    retry_after_seconds:Math.ceil((Date.parse(today+'T00:00:00Z')+DAY-started)/1000)});
  let rowsRead=0,size=null;
  const seen=result=>{rowsRead+=count(result.meta?.rows_read)??0;size=count(result.meta?.size_after)??size;return result;};
  const master=seen(await db.prepare("SELECT type,name FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all());
  const names=new Set(master.results.map(row=>row.type+':'+row.name)),has=table=>names.has('table:'+table);
  const queries=moduleQueries(db,owner,has),actor='diary-input:'+owner,extra=[];
  const want=(id,table,statement)=>{if(has(table))extra.push({id,statement});};
  // 录音：按「转写到哪一步」「原声进没进 Drive」分组数（只有站内这张表，几百行）。
  want('recording-states','matrix_recordings',db.prepare(`SELECT status,drive_state,mode,count(*) n,min(updated_at) oldest FROM matrix_recordings
    WHERE user_id=? AND deleted_at IS NULL GROUP BY status,drive_state,mode`).bind(owner));
  // 日记补记代存：后台最近一次报到、还排着队没送进 Drive 的有几份。
  want('delivery-live','matrix_idempotency',db.prepare("SELECT created_at FROM matrix_idempotency WHERE actor=? AND key='delivery:heartbeat'").bind(actor));
  want('delivery-waiting','matrix_idempotency',db.prepare("SELECT count(*) n,min(created_at) oldest FROM matrix_idempotency WHERE actor=? AND key>='outbox:' AND key<'outbox;'").bind(actor));
  want('migrations','d1_migrations',db.prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1'));
  const results=queries.length+extra.length?await db.batch([...queries,...extra].map(item=>item.statement)):[];
  results.forEach(seen);
  const parts={};
  queries.forEach((item,index)=>{
    const row=results[index].results[0]||{};
    (parts[item.id]??={})[item.part]={count:count(row.n),latest:item.stampKind==='date'?dateOnly(row.latest):stamp(row.latest),latest_kind:item.stampKind};
  });
  const modules=MODULES.map(id=>({id,known:Boolean(parts[id]&&Object.values(parts[id]).every(part=>part.count!==null)),parts:parts[id]||{}}));
  const extras=Object.fromEntries(extra.map((item,index)=>[item.id,results[queries.length+index].results]));
  const recording={known:Boolean(extras['recording-states']),total:0,transcribing:0,transcribing_oldest:null,failed:0,
    drive_done:0,drive_pending:0,drive_pending_oldest:null,drive_failed:0};
  const older=(a,b)=>b&&(!a||b<a)?b:a;
  for(const row of extras['recording-states']||[]) {
    const n=count(row.n)??0,oldest=stamp(row.oldest);
    recording.total+=n;
    if(row.status==='failed')recording.failed+=n;
    else if(row.status!=='done') {recording.transcribing+=n;recording.transcribing_oldest=older(recording.transcribing_oldest,oldest);}
    // 随手记（note）不进 Drive，不算在「等着进 Drive」里。
    if(row.drive_state==='done')recording.drive_done+=n;
    else if(row.drive_state==='failed')recording.drive_failed+=n;
    else if(row.drive_state==='pending'&&row.mode!=='note') {recording.drive_pending+=n;recording.drive_pending_oldest=older(recording.drive_pending_oldest,oldest);}
  }
  const waiting=extras['delivery-waiting']?.[0];
  const delivery={known:has('matrix_idempotency'),live_at:stamp(extras['delivery-live']?.[0]?.created_at),
    waiting:waiting?count(waiting.n):null,oldest:stamp(waiting?.oldest)};
  const marker=MARKERS.find(([, type,name])=>names.has(type+':'+name));
  const ledger=extras.migrations?.[0]?.name;
  // 0036 只有聊天那张表，正式库不单独跑迁移，第一次用到聊天时网站自己补建（见 fish-buddy-chat.mjs）。还没建时要求到前一项就够，不误报「比网站需要的旧」。
  const schema={expected:has('matrix_buddy_chat')?DATA_CENTER_SCHEMA:MARKERS[1][0],
    found:typeof ledger==='string'&&/^[0-9]{4}_[a-z0-9_]{1,60}(?:\.sql)?$/.test(ledger)?ledger.replace(/\.sql$/,''):marker?.[0]||null,
    source:typeof ledger==='string'?'ledger':marker?'marker':'none',tables:master.results.filter(row=>row.type==='table'&&row.name.startsWith('matrix_')).length};
  const checked_at=new Date().toISOString();
  const snapshot={checked_at,day:today,checks_today:doneToday+1,took_ms:Date.now()-started,rows_read:rowsRead,database:{connected:true,size_bytes:size,schema},modules,recording,delivery};
  const written=seen(await saveRow(db,SNAPSHOT,'data-center.check',snapshot,checked_at).run());
  // 存检查结果这一下写了几行，也如实带回去（不再回头改库里那份）。
  return reply({snapshot:{...snapshot,rows_written:count(written.meta?.rows_written)},saved:true});
}

/**
 * 主人：GET 看、POST 重新检查。美国服务器的钥匙：只能 PUT 备份回执。其余一律 403。
 * admitted 是登录总闸认出来的结果（见 site-login.mjs 的 admit）。
 */
export async function handleDataCenter(db,request,route,env,origin,admitted) {
  if(new URL(request.url).search)throw fail(400,'VALIDATION_ERROR','不支持的参数');
  if(route===RECEIPT) {
    if(admitted?.service?.kind!=='server')throw fail(403,'FORBIDDEN','备份回执只收备份程序自己的钥匙');
    return takeReceipt(db,request);
  }
  const session=admitted?.session,owner=dailyNotesOwner(env);
  if(!session||String(session.userId).toLowerCase()!==owner)throw fail(403,'FORBIDDEN','数据管理中心只给登录着的主人看');
  if(admitted.state?.initialized!==1)throw fail(503,'SETUP_REQUIRED','请先完成管理员初始化');
  if(route===CHECK)return check(db,request,owner,origin);
  if(request.method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  return overview(db);
}
