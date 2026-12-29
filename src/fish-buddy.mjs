// 「鱼搭子」：阿雅和二哈在不在忙、主人交办过的事办到哪了，集中在一页看。
// 这里不建任务账本、不派活：交办就是碎碎念里那一条「阿雅，…」「二哈，…」，接单台照旧读它、把回执和结果写回它。
// 这一页只做两件事：
//   一、把最近喊过名字的碎碎念原样读出来（只给登录着的主人），由页面按回执认出办到哪了；
//   二、存一份后台的「在不在忙」信号。信号只有几个固定的词，没有正文、标题、编号，带别的一律不收。
// 信号多久没来、来的是什么，都原样交给页面；页面不猜、不补。不加表，占审计表固定的一行。
import {buddyBatch} from './read-meter.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {chatEnabled,chatRoute,handleBuddyChat} from './fish-buddy-chat.mjs';
import {beijingDay} from './lib/time.mjs';
import {bodyFor,fail,requireOrigin} from './security.mjs';

const ROW='fish-buddy:signal',BASE='/buddy',SIGNAL=BASE+'/signal';
const DAY=86400000,DAYS=14,MAX_TASKS=30,MAX_TEXT=8000,FRESH_MS=5*60000,QUIET_MS=90000;
// 和接单台认称呼的写法一致（见接单台 routes.mjs）：称呼后面要有停顿，或直接跟「帮我、给我、请、选、挑」。
const CALLS=[['阿雅',/^阿雅[，,]/],['二哈',/^二哈(?:写作)?(?:[，,：:、\s]+|(?=帮我|给我|请|选|挑))/]];
const KINDS={aya:['digest','other'],erha:['topics','writing','other']},DESK=['ok','paused','fault'];
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});

export const buddyRoute=route=>route===BASE||route===SIGNAL||chatRoute(route);
export const buddyCalled=text=>CALLS.find(([,call])=>call.test(text.trimStart()))?.[0]||null;

/** 一个人的状态：on 开没开，busy 忙不忙，kind 在忙哪一类。多一个字段、换一种写法都不收。 */
function person(value,kinds) {
  const keys=value&&typeof value==='object'&&!Array.isArray(value)?Object.keys(value).sort().join():'';
  if(!['busy,on','busy,kind,on'].includes(keys)||typeof value.on!=='boolean'||typeof value.busy!=='boolean'||
    Object.hasOwn(value,'kind')&&!kinds.includes(value.kind))throw fail(400,'VALIDATION_ERROR','状态信号格式不对');
  return {on:value.on,busy:value.on&&value.busy,...(value.on&&value.busy&&value.kind?{kind:value.kind}:{})};
}
function signalInput(input) {
  if(Object.keys(input).sort().join()!=='aya,desk,erha'||!DESK.includes(input.desk))throw fail(400,'VALIDATION_ERROR','状态信号格式不对');
  return {desk:input.desk,aya:person(input.aya,KINDS.aya),erha:person(input.erha,KINDS.erha)};
}
function savedSignal(row,now) {
  let saved;
  try {saved=JSON.parse(row.detail_json);} catch {return null;}
  const at=Date.parse(saved?.at);
  if(!Number.isFinite(at))return null;
  try {return {...signalInput({desk:saved.desk,aya:saved.aya,erha:saved.erha}),at:saved.at,fresh:now-at<FRESH_MS&&at-now<FRESH_MS};} catch {return null;}
}
const readSignal=db=>db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(ROW);

// 信号单独变化，不复用。只缓存没有候选交办的事实，不缓存文字。
const emptyCalls=new WeakMap();
async function overview(db,owner,env,revision) {
  const now=Date.now(),since=beijingDay(now-(DAYS-1)*DAY);
  // 走碎碎念按天的索引，只看最近两周里开头两个字是称呼的。
  const last=emptyCalls.get(db);
  const known=Number.isSafeInteger(revision)&&revision>=0;
  const skip=known&&last?.owner===owner&&last.revision===revision&&last.since===since&&now>=last.at&&now-last.at<60000;
  const [signal,notes={results:[]}]=await buddyBatch(db,skip?[readSignal(db)]:[readSignal(db),db.prepare(`SELECT id,category,date,text,version,created_at,updated_at FROM matrix_note_entries
    WHERE user_id=? AND category IN ('life','work') AND date>=? AND deleted_at IS NULL AND substr(ltrim(text),1,2) IN ('阿雅','二哈')
    ORDER BY created_at DESC,id LIMIT 200`).bind(owner,since)]);
  if(!skip&&known&&!notes.results.length)emptyCalls.set(db,{owner,revision,since,at:now});
  else if(!skip)emptyCalls.delete(db);
  const tasks=[];
  for(const row of notes.results) {
    const who=buddyCalled(row.text);
    if(!who||tasks.length>=MAX_TASKS)continue;
    tasks.push({...row,who,text:row.text.length>MAX_TEXT?row.text.slice(0,MAX_TEXT)+'…':row.text,clipped:row.text.length>MAX_TEXT});
  }
  // chat：聊天开没开（见 fish-buddy-chat.mjs）。关着时页面还是原来的样子。
  return reply({now:new Date(now).toISOString(),signal:signal.results[0]?savedSignal(signal.results[0],now):null,tasks,chat:chatEnabled(env)});
}
/** 后台每分钟报一次。内容没变、离上次不到 90 秒的不重复写（一天约 720 次写，都是覆盖同一行）；不动全站改动号，别的页面不会因此重读。 */
async function report(db,request,origin) {
  requireOrigin(request,origin);
  if(request.headers.get('x-public-business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
  const input=await bodyFor(request);
  if(JSON.stringify(input).length>300)throw fail(413,'PAYLOAD_TOO_LARGE','状态信号太长');
  const next=signalInput(input),now=Date.now(),row=await readSignal(db).first(),before=row?savedSignal(row,now):null;
  const same=before&&JSON.stringify({desk:before.desk,aya:before.aya,erha:before.erha})===JSON.stringify(next);
  if(same&&now-Date.parse(before.at)<QUIET_MS)return reply({at:before.at,saved:false});
  const at=new Date(now).toISOString();
  await db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json`).bind(ROW,'fish-buddy','fish-buddy.signal',ROW,JSON.stringify({...next,at}),at).run();
  return reply({at,saved:true});
}
/** 只给浏览器里直接登录着的主人（接单台用的也是这样一份登录）。MCP、后台钥匙、老凭证都进不来。 */
export async function handleBuddy(db,request,route,env,origin,admitted) {
  // 聊天那几个口自己认人：浏览器要登录加开通过的设备，接单台只认签名。
  if(chatRoute(route))return handleBuddyChat(db,request,route,env,origin,admitted);
  const session=admitted?.session;
  if(!session||String(session.userId).toLowerCase()!==dailyNotesOwner(env))throw fail(403,'FORBIDDEN','请由主人在网站上登录后查看');
  if(admitted.state?.initialized!==1)throw fail(503,'SETUP_REQUIRED','请先完成管理员初始化');
  if(new URL(request.url).search)throw fail(400,'VALIDATION_ERROR','不支持的参数');
  if(route===BASE) {
    if(request.method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
    return overview(db,session.userId,env,admitted.state.revision);
  }
  if(request.method!=='PUT')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  return report(db,request,origin);
}
