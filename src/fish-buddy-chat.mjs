import {buddyBatch} from './read-meter.mjs';
// 鱼搭子里的聊天：主人在网站上选阿雅或二哈，直接说话、交办、追问；东京接单台把话送进那位 bot 的专用对话，再把回信写回来。
// 这里只管三件事：
//   一、认人。收、发、读历史、开新对话，都要主人登录着，而且这次登录的设备开通过「鱼搭子聊天」这个范围、没被撤销。
//       开通过「交办给阿雅整理碎碎念」不算（见 ayah-devices.mjs，两本账各记各的）。
//   二、存话。单独一张表 matrix_buddy_chat，第一次用到时补建。不进审计表、不进业务备份、不进搜索，MCP 和后台钥匙读不到。
//       不涨全站改动号，别的页面不会因为聊天重读。
//   三、和接单台对接。接单台不用登录 cookie（它和二哈的浏览器共用一份登录），只认它自己那把私钥的签名；网站只有公钥。
//       接单台公钥与独立批准端公钥必须分别配置，缺一个就是整个关着。
// 回信只当文字存、当文字显示，从不当成主人的话再送出去。谁的回信归谁，由库里那句话自己的 who 决定，接单台改不了。
import {chatGeneration,chatDeviceState,chatDevicesAllowed,chatGrantGuard as grantGuard,chatGrantArgs as grantArgs,
  viewingId,markChatViewing} from './ayah-devices.mjs';
import {homeReport,homeSnapshot,homeView,homeRequests,pendingHome,homeReply} from './buddy-home.mjs';
import {memoryDesk} from './buddy-memory.mjs';
import {cliChat,cliDeskOps,agentDesks,agentCapabilities} from './buddy-cli.mjs';
import {frontPage,frontContext,frontTell,agentHand,agentAct,isFront} from './buddy-front.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {bodyFor,fail,requireOrigin} from './security.mjs';
import {storeFor} from './storage.mjs';

const BASE='/buddy/chat',DESK=BASE+'/desk',SIGNAL_ROW='fish-buddy:signal';
const ROUTE=/^\/buddy\/chat(?:\/(desk|(reader|aya|erha|agent-(?:aya|erha|shutong)|cli-(?:astra|sol|opus|sonnet|neon|carbon))(?:\/(cancel|reset|home|ready|tell|desk))?))?$/;
const WHO=['aya','erha'],UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const CHAT_LIMITS=Object.freeze({
  text:2000,        // 主人一句话最长
  reply:12000,      // 一封回信最长
  replies:20,       // 一句话最多挂几封回信
  open:4,           // 每位同时最多几句没办完
  hourly:120,       // 一小时最多发几句
  page:80,older:40, // 一次带出多少条
  stale:30*60000,   // 存下后这么久还没被接单台取走就作废，免得突然回一句旧话
  late:6*3600000,   // 一句话办完、没办成之后，迟到的回信还收多久
  hung:8*3600000,   // 取走以后这么久一点动静都没有（接单台停用了、退回旧版了）：不再算「在办」，照实显示丢了，也不挡着发新话、开新对话
  desk:3*60000,     // 接单台这么久没来过就算联系不上
  skew:60000,       // 签名里的时间最多差多少
});
const STAGES=['committed','accepted','queued','sent','working','hold-quota','hold-approval'],TAGS=['progress','done','need','refused','said'];
// 接单台报每一位现在开到哪一步：off 没开；all 只进核实过的本人对话。
const MODES=['off','all'];
// 接单台说「没办成」只能用这几个代号，页面按代号说人话；不收任何自由文字。
const WHYS=['stale','revoked','lost','maybe','nostop','over','detached','rejected','closed','unverified','toolong','offline','unsent','unsure','timeout','ended','crashed','unclear','quota','approval','withdrawn','stopped',
  // 原来那两类交办自己的原因（和碎碎念里的回执是同一批）：
  'scope','nodate','baddate','toomany','oversize','diary','open','unread','tired','unfit','malformed','cutoff'];
const SIGNED=/^t=(\d{13}),sig=([A-Za-z0-9+/]{86}==)$/;
// 能放心存、放心显示的文字：成形的 Unicode，没有控制字符，没有会把文字方向翻过来的隐藏字符。换行和制表符可以有。
const clean=text=>typeof text==='string'&&text.isWellFormed()&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text);
const reply=(data,status=200)=>Response.json({data},{status,headers:{'Cache-Control':'private, no-store'}});

export const chatRoute=route=>ROUTE.test(route);
/** 聊天开没开：只看有没有配接单台的公钥。 */
export const chatEnabled=env=>Boolean(chatGeneration(env));
export async function buddyChatVoiceAllowed(db,env,session,grant) {
  if(!chatEnabled(env)||!session||session.userId!==dailyNotesOwner(env))return false;
  const device=await chatDeviceState(storeFor(db),session.userId,session.hash,env);
  return device.state==='allowed'&&grant===device.tag;
}

// 正式迁移是 drizzle/0036_buddy_chat.sql，和这里逐条一致（测试会核对）。生产 D1 不经发布流程执行迁移，所以第一次用到时用同样的 DDL 补建
// （和 0032、0033 同一做法）：只有 CREATE ... IF NOT EXISTS，只碰这一张新表；匿名访问走不到这里，只有主人在开通过的设备上、或接单台签名请求才会触发。
export const BUDDY_CHAT_DDL=Object.freeze([
  ['CREATE TABLE IF NOT EXISTS `matrix_buddy_chat` (',
    '  `id` text PRIMARY KEY NOT NULL,',
    '  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,',
    "  `who` text NOT NULL CHECK (`who` IN ('aya','erha','-')),",
    '  `epoch` integer NOT NULL,',
    "  `role` text NOT NULL CHECK (`role` IN ('me','buddy','mark','state')),",
    '  `state` text NOT NULL,',
    '  `text` text NOT NULL,',
    '  `meta_json` text NOT NULL CHECK (json_valid(`meta_json`)),',
    '  `created_at` text NOT NULL,',
    '  `updated_at` text NOT NULL',
    ')'].join('\n'),
  'CREATE INDEX IF NOT EXISTS `matrix_buddy_chat_thread` ON `matrix_buddy_chat` (`user_id`,`who`,`created_at`)',
  // 接单台每隔几秒来问一次「有没有没办完的」：只走这个小索引，不扫整张表。
  "CREATE INDEX IF NOT EXISTS `matrix_buddy_chat_open` ON `matrix_buddy_chat` (`user_id`,`created_at`) WHERE `state` IN ('queued','taken')",
]);
const ready=new WeakMap();
function ensureSchema(db) {
  if(!ready.has(db))ready.set(db,db.batch(BUDDY_CHAT_DDL.map(sql=>db.prepare(sql))).catch(error=>{ready.delete(db);throw error;}));
  return ready.get(db);
}

const stateId=(owner,who)=>'state:'+owner+':'+who,deskId=owner=>'desk:'+owner;
/** 那一位最近一封回信是什么时候、是谁转来的事。跟着回信一起记在那一位的那一行里，页面看一眼就知道有没有新回信。 */
const keepLast=(db,owner,who,{at,via},now,only)=>db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
  SELECT ?,?,?,0,'state','-','',?,?,? WHERE ${only===true?'?=1':'EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=? AND created_at=?)'}
  ON CONFLICT(id) DO UPDATE SET meta_json=json_set(matrix_buddy_chat.meta_json,'$.last',json(?))${only===true?" WHERE json_extract(matrix_buddy_chat.meta_json,'$.last') IS NULL":''}`)
  .bind(stateId(owner,who),owner,who,JSON.stringify({last:{at,...(via?{via}:{})}}),now,now,...(only===true?[1]:[only,at]),JSON.stringify({at,...(via?{via}:{})}));
const routeGuard=`COALESCE((SELECT json_extract(meta_json,?) FROM matrix_buddy_chat WHERE id=?),'')=?`;
const routeArgs=(owner,who,destination)=>['$.home.'+who+'.destination',deskId(owner),destination||''];
// 仅给当前开通设备的页面比对点击时的目的地。切换模型与忙闲状态不改变标记。
async function routeTag(tag,who,destination) {
  if(!destination)return '';
  const encoded=new TextEncoder().encode(JSON.stringify(['buddy-route',tag,who,destination]));
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',encoded));
  return Array.from(digest.slice(0,16),b=>b.toString(16).padStart(2,'0')).join('');
}
const meta=row=>{try {return JSON.parse(row.meta_json)||{};} catch {return {};}};
/** 库里的一行 → 给页面的一条。设备编号、接单台的轮次编号不给页面。 */
function shown(row,now) {
  const m=meta(row),out={id:row.id,role:row.role,epoch:row.epoch,text:row.text,at:row.created_at};
  if(row.role==='me') {
    const stale=row.state==='queued'&&now-Date.parse(row.created_at)>CHAT_LIMITS.stale,hung=row.state==='taken'&&now-Date.parse(row.updated_at)>CHAT_LIMITS.hung;
    Object.assign(out,{state:stale||hung?'failed':row.state,kind:m.kind==='stop'?'stop':'say'});
    if(stale)out.why='stale';else if(hung)out.why=m.stage?'maybe':'lost';else if(row.state==='failed'&&WHYS.includes(m.why))out.why=m.why;
    if(row.state==='taken'&&!hung&&STAGES.includes(m.stage))out.stage=m.stage;
    if(m.kind==='stop'&&row.state==='failed'&&!m.commit&&['revoked','stale','nostop','unverified','offline','unsent'].includes(m.why))out.stopRetry=true;
    if(m.kind==='stop'&&typeof m.target==='string')out.target=m.target;
  }
  if(row.role==='buddy')Object.assign(out,{to:m.to,tag:TAGS.includes(m.tag)?m.tag:'said'});
  return out;
}
const COLUMNS='id,who,epoch,role,state,text,meta_json,created_at,updated_at';
/** 这个时间以后还有动静的才算「没办完」（存下还没取走的话最多半小时，取走的最多 8 小时）。 */
const alive=now=>new Date(now-CHAT_LIMITS.hung).toISOString();
const epochOf=id=>`COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE id=?${id}),0)`;
const sinceOf=id=>`COALESCE((SELECT json_extract(meta_json,'$.since') FROM matrix_buddy_chat WHERE id=?${id}),'')`;

/** 接单台最近来没来过、两位的聊天开没开；接单台是不是暂停着（暂停看状态信号那一行）。 */
function reach(deskRow,signalRow,now,generation) {
  let desk=null,paused=false;
  if(deskRow&&meta(deskRow).generation===generation) {const m=meta(deskRow),mode=who=>MODES.includes(m.on?.[who])?m.on[who]:'off';desk={at:deskRow.updated_at,slots:m.slots,on:{aya:mode('aya'),erha:mode('erha')}};}
  try {
    const signal=signalRow&&JSON.parse(signalRow.detail_json);
    paused=signal?.desk==='paused'&&Math.abs(now-Date.parse(signal.at))<5*60000;
  } catch {}
  return {desk,paused};
}
/** 现在能不能发给这一位；不能时给出原因代号。 */
function available({desk,paused},who,now,epoch) {
  if(paused)return 'paused';
  if(!desk||!(Math.abs(now-Date.parse(desk.at))<CHAT_LIMITS.desk))return 'silent';
  if(desk.on[who]==='all'&&desk.slots&&!desk.slots[who].includes(epoch))return 'off';
  return desk.on[who]==='off'?'off':'';
}

// ---- 浏览器这一边 ----

/**
 * 页面上那一份的「版本号」：聊天有任何变化它就跟着变，但算它只读十来行，不碰已经办完的话。
 * 靠两件事保证不漏：凡是多出一句（我说的、回信、分隔线），表里最大的行号一定变大；改一句的状态只发生在没办完的话上，
 * 那几句的样子（含按时间算出来的作废、超时）和更新时间都在里面，办完离开这一组也算变。以后要是新增「改已经办完的话」的写法，这里要一起改。
 */
const GLANCE_OPEN=40;
function glanceSql(db,owner) {
  const one=id=>db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE id=?`).bind(id);
  return [one(stateId(owner,'aya')),one(stateId(owner,'erha')),one(deskId(owner)),db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(SIGNAL_ROW),
    db.prepare('SELECT MAX(rowid) AS top FROM matrix_buddy_chat'),
    db.prepare(`SELECT id,who,epoch,role,state,'' AS text,meta_json,created_at,updated_at FROM matrix_buddy_chat
      WHERE state IN ('queued','taken') AND user_id=? ORDER BY created_at,rowid LIMIT ?`).bind(owner,GLANCE_OPEN),
    db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE id IN (?,?)`).bind(...agentDesks(owner))];
}
async function glance([aya,erha,deskRow,signal,top,open,agentDesk],owner,device,now) {
  const epoch={aya:aya.results[0]?.epoch||0,erha:erha.results[0]?.epoch||0},link=reach(deskRow.results[0],signal.results[0],now,device.generation);
  const can={aya:available(link,'aya',now,epoch.aya),erha:available(link,'erha',now,epoch.erha)};
  // 没办完的多到一次看不全（正常不会）：不给版本号，每次都整份读。
  const agents=agentCapabilities(agentDesk.results,device,now);
  const home=homeSnapshot(deskRow.results[0],can,now);
  if(home)for(const who of Object.keys(home))
    home[who].route=await routeTag(device.tag,who,meta(deskRow.results[0]).home[who].destination);
  const parts=[owner,agents,home,device.tag,epoch,can,link.paused,link.desk?.on||null,link.desk?.slots||null,top.results[0]?.top||0,
    open.results.map(row=>[shown(row,now),row.updated_at])];
  const bytes=open.results.length<GLANCE_OPEN&&new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(parts))));
  return {epoch,link,can,agents,home,tag:bytes?[...bytes.slice(0,16)].map(byte=>byte.toString(16).padStart(2,'0')).join(''):''};
}
const TAG=/^[0-9a-f]{32}$/;
/** 页面带着上次的版本号来问：没变就只回一句「没变」，不读聊天。变了、没带、带的不像样，都返回 null，由整份那条路回。 */
async function unchanged(db,owner,device,seen) {
  if(!TAG.test(seen||''))return null;
  const now=Date.now(),{tag}=await glance(await buddyBatch(db,glanceSql(db,owner)),owner,device,now);
  return tag===seen?reply({now:new Date(now).toISOString(),device:'allowed',grant:device.tag,same:true,tag}):null;
}
async function snapshot(db,owner,device,expire=true) {
  const now=Date.now(),thread=who=>db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE user_id=?1 AND who=?2 AND role IN ('me','buddy')
    AND created_at>=${sinceOf(3)} AND epoch=${epochOf(3)} ORDER BY created_at DESC,rowid DESC LIMIT ?4`).bind(owner,who,stateId(owner,who),CHAT_LIMITS.page+1);
  // 版本号和聊天在同一批里读，说的是同一刻的样子。
  const [aya,erha,...rest]=await buddyBatch(db,[thread('aya'),thread('erha'),...glanceSql(db,owner)]);
  // 页面只在网站核对后认定超时。若认领与作废同时发生，只让一次状态转换成功，再读最终状态。
  const stale=[...aya.results,...erha.results].filter(r=>r.state==='queued'&&now-Date.parse(r.created_at)>CHAT_LIMITS.stale);
  if(expire&&stale.length) {
    await db.batch(stale.map(r=>failRow(db,r.id,'stale',new Date(now).toISOString(),'queued')));
    return snapshot(db,owner,device,false);
  }
  const {epoch,link,can,agents,home,tag}=await glance(rest,owner,device,now);
  const chat=(rows,at)=>({epoch:at,more:rows.results.length>CHAT_LIMITS.page||at>0,
    messages:rows.results.slice(0,CHAT_LIMITS.page).reverse().map(row=>shown(row,now))});
  return reply({now:new Date(now).toISOString(),device:'allowed',grant:device.tag,desk:link.desk,paused:link.paused,can,agents,home,tag,
    chats:{aya:chat(aya,epoch.aya),erha:chat(erha,epoch.erha)}});
}
/** 往前翻：这一位更早的话，含以前的对话（中间有「新对话」的分隔）。 */
async function older(db,owner,url) {
  const who=url.searchParams.get('who'),before=url.searchParams.get('before');
  if([...url.searchParams.keys()].sort().join()!=='before,who'||!WHO.includes(who)||!Number.isFinite(Date.parse(before))||before.length>40)
    throw fail(400,'VALIDATION_ERROR','不支持的参数');
  const rows=(await db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role IN ('me','buddy','mark') AND created_at<?
    ORDER BY created_at DESC,rowid DESC LIMIT ?`).bind(owner,who,before,CHAT_LIMITS.older+1).all()).results,now=Date.now();
  return reply({who,more:rows.length>CHAT_LIMITS.older,messages:rows.slice(0,CHAT_LIMITS.older).reverse().map(row=>shown(row,now))});
}
function sayInput(input,limit=CHAT_LIMITS.text) {
  const keys=Object.keys(input).sort().join();
  if(!['id,text','id,stop','epoch,id,text','epoch,id,stop'].includes(keys)||('epoch' in input&&(!Number.isInteger(input.epoch)||input.epoch<0))||typeof input.id!=='string'||!UUID.test(input.id))throw fail(400,'VALIDATION_ERROR','这句话的格式不对');
  if('stop' in input) {
    if(typeof input.stop!=='string'||!UUID.test(input.stop))throw fail(400,'VALIDATION_ERROR','要停的那句编号不对');
    return {epoch:input.epoch??0,id:input.id,kind:'stop',target:input.stop,text:''};
  }
  const text=typeof input.text==='string'?input.text.replace(/\r\n?/g,'\n').trim():'';
  if(!text)throw fail(400,'VALIDATION_ERROR','先写点什么');
  if(text.length>limit)throw fail(413,'CHAT_TOO_LONG','太长了，一句最多 '+limit+' 个字');
  if(!clean(text))throw fail(400,'VALIDATION_ERROR','里面有显示不出来的隐藏字符，删掉再发');
  return {epoch:input.epoch??0,id:input.id,kind:'say',text};
}
const UNAVAILABLE={paused:'接单台现在是暂停的，这句没有发出。等它恢复再发。',silent:'现在联系不上接单台，这句没有发出。过一会儿再发。',
  off:'这一位的聊天现在没有打开，这句没有发出。'};
async function say(db,request,owner,who,device) {
  const input=sayInput(await bodyFor(request)),now=Date.now(),at=new Date(now).toISOString(),hour=new Date(now-3600000).toISOString();
  const one=id=>db.prepare(`SELECT ${COLUMNS},user_id FROM matrix_buddy_chat WHERE id=?`).bind(id);
  const openSql="SELECT COUNT(*) AS n FROM matrix_buddy_chat INDEXED BY matrix_buddy_chat_open WHERE state IN ('queued','taken') AND user_id=? AND who=? AND updated_at>?";
  const hourSql="SELECT COUNT(*) AS n FROM matrix_buddy_chat WHERE user_id=? AND who=? AND created_at>? AND role='me'";
  const [had,desk,signal,state,target]=await buddyBatch(db,[one(input.id),one(deskId(owner)),
    db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(SIGNAL_ROW),
    one(stateId(owner,who)),one(input.target||'')]);
  const same=row=>row.user_id===owner&&row.who===who&&row.role==='me'&&row.text===input.text&&(meta(row).kind||'say')===input.kind&&
    (meta(row).target||undefined)===input.target;
  // 同一个编号再来一次（没收到回话重发、连点两下、两个标签页）：是同一句就把已经存下的那句原样交回，不存第二条。
  if(had.results[0]) {
    if(!same(had.results[0]))throw fail(409,'CHAT_ID_TAKEN','这个编号已经用在别的话上了');
    return reply({message:shown(had.results[0],now),replayed:true});
  }
  const epoch=state.results[0]?.epoch||0;
  if(input.epoch!==epoch)throw fail(409,'CHAT_CHANGED','对话已切换，请重新核对后再发');
  const why=available(reach(desk.results[0],signal.results[0],now,device.generation),who,now,state.results[0]?.epoch||0);
  if(why)throw Object.assign(fail(409,'CHAT_UNAVAILABLE',UNAVAILABLE[why]),{why});
  if(input.kind==='stop') {
    const aim=target.results[0];
    if(!aim||aim.user_id!==owner||aim.who!==who||aim.role!=='me'||aim.state!=='taken'||meta(aim).kind==='stop')
      throw fail(409,'CHAT_NOT_RUNNING','那一句现在不在办，没有可停的');
  }
  const destination=meta(desk.results[0]).home?.[who]?.destination;
  if((request.headers.get('X-Buddy-Route')||'')!==await routeTag(device.tag,who,destination))
    throw fail(409,'CHAT_CHANGED','主聊天已变更，请刷新页面核对后再发');
  if(input.target&&meta(target.results[0]).destination!==destination)
    throw fail(409,'CHAT_CHANGED','主聊天已变更，请到原对话查看这条任务');
  const details={device:device.id,grant:device.grant,kind:input.kind,destination,...(input.target?{target:input.target}:{})};
  // 同一个写语句裁定对话位置和停止权。已提交、结果不明的停止都占位；只有明确未转达才释放。
  // 同一条 INSERT 内计算剩余名额，停止沿用独立的目标去重。
  const stopGuard=input.target?` AND EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=? AND state='taken' AND epoch=?)
    AND NOT EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role='me'
      AND json_extract(meta_json,'$.target')=? AND state<>'cancelled'
      AND NOT(state='failed' AND json_extract(meta_json,'$.commit') IS NULL AND
        COALESCE(json_extract(meta_json,'$.why'),'') IN ('revoked','stale','nostop','unverified','offline','unsent')))`:` AND (${openSql})<? AND (${hourSql})<?`;
  const sent=await db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
    SELECT ?,?,?,?,'me','queued',?,?,?,? WHERE COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE id=?),0)=?
    AND ${routeGuard} AND ${grantGuard}${stopGuard} ON CONFLICT(id) DO NOTHING`)
    .bind(input.id,owner,who,epoch,input.text,JSON.stringify(details),at,at,stateId(owner,who),epoch,
      ...routeArgs(owner,who,destination),...grantArgs(device,owner),
      ...(input.target?[input.target,epoch,owner,who,input.target]:[owner,who,alive(now),CHAT_LIMITS.open,owner,who,hour,CHAT_LIMITS.hourly])).run();
  const saved=await one(input.id).first();
  if(!saved&&!input.target) {
    const [open,recent]=await buddyBatch(db,[db.prepare(openSql).bind(owner,who,alive(now)),db.prepare(hourSql).bind(owner,who,hour)]);
    if(open.results[0].n>=CHAT_LIMITS.open)throw fail(409,'CHAT_BUSY','前面还有 '+CHAT_LIMITS.open+' 句没办完，等回了再发');
    if(recent.results[0].n>=CHAT_LIMITS.hourly)throw fail(429,'RATE_LIMITED','发得太密了，过一会儿再发');
  }
  if(!saved)throw fail(409,'CHAT_CHANGED',input.target?'已经请求停止或目标已结束，请核对状态':'对话或授权已变化，请重新核对');
  if(!same(saved))throw fail(409,'CHAT_ID_TAKEN','这个编号已经用在别的话上了');
  return reply({message:shown(saved,now),replayed:!sent.meta.changes},sent.meta.changes?201:200);
}
/** 撤回：只有还没被接单台取走的能撤。取走以后要停，走「请求停止」。 */
async function cancel(db,request,owner,who,device) {
  const input=await bodyFor(request);
  if(Object.keys(input).join()!=='id'||typeof input.id!=='string'||!UUID.test(input.id))throw fail(400,'VALIDATION_ERROR','编号不对');
  const done=await db.prepare(`UPDATE matrix_buddy_chat SET state='cancelled',updated_at=? WHERE id=? AND user_id=? AND who=? AND role='me' AND state='queued' AND ${grantGuard}`)
    .bind(new Date().toISOString(),input.id,owner,who,...grantArgs(device,owner)).run();
  if(!done.meta.changes)throw fail(409,'CHAT_TAKEN','这句已经送出去了，撤不回来');
  return reply({cancelled:true});
}
/** 新对话：从空白开始。旧的话留在「以前的对话」里能翻到，但不再带给 bot。还有话在办时不让开，免得回信落在两头。 */
const switchId=(owner,who)=>'switch:'+owner+':'+who;
async function reset(db,request,owner,who,device) {
  const input=await bodyFor(request);
  if(!['epoch','challenge,epoch'].includes(Object.keys(input).sort().join())||('challenge' in input&&!UUID.test(input.challenge))||!Number.isInteger(input.epoch)||input.epoch<0)throw fail(400,'VALIDATION_ERROR','对话编号不对');
  const id=stateId(owner,who),[state,open]=await buddyBatch(db,[db.prepare('SELECT epoch FROM matrix_buddy_chat WHERE id=?').bind(id),
    db.prepare("SELECT COUNT(*) AS n FROM matrix_buddy_chat WHERE state IN ('queued','taken') AND user_id=? AND who=? AND updated_at>?").bind(owner,who,alive(Date.now()))]);
  const epoch=state.results[0]?.epoch||0;
  // 页面手里的编号已经旧了（连点两下、另一台设备刚开过）：不再开第二次。
  if(input.epoch!==epoch)return reply({epoch,started:false});
  if(open.results[0].n)throw fail(409,'CHAT_BUSY','还有话在办。等它回了，或者先撤回、请求停止，再开新对话。');
  const desk=await db.prepare('SELECT meta_json,updated_at FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)).first();
  const link=reach(desk,null,Date.now(),device.generation).desk;
  // 撤销或关闭后位置留空。只向前找到下一个可用的位置，不能回到用过的对话。
  const next=link?.slots?.[who]?.find(i=>i>epoch);
  if(link?.on[who]!=='all'||!(Math.abs(Date.now()-Date.parse(link.at))<CHAT_LIMITS.desk)||next===undefined)
    throw fail(409,'CHAT_NO_SPARE','没有核实到可用的备用对话，已保留当前对话。');
  const key=switchId(owner,who),at=new Date().toISOString();
  if(!input.challenge) {
    const challenge=crypto.randomUUID();
    const info=JSON.stringify({challenge,grant:device.grant,next});
    const pending=await db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
      SELECT ?,?,?,?,'state','checking','',?,?,? WHERE ${grantGuard} ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,state='checking',
      meta_json=excluded.meta_json,created_at=excluded.created_at,updated_at=excluded.updated_at`).bind(key,owner,who,epoch,info,at,at,...grantArgs(device,owner)).run();
    if(!pending.meta.changes)throw fail(409,'CHAT_GRANT','授权已变化，请重新核对');
    return reply({epoch,challenge,pending:true},202);
  }
  const ticket=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(key).first();
  const m=ticket&&meta(ticket);
  if(!m||m.challenge!==input.challenge||m.grant!==device.grant||m.next!==next||Date.now()-Date.parse(ticket.created_at)>30000||ticket.state==='no')
    throw fail(409,'CHAT_NO_SPARE','未能确认备用对话，当前对话不变。');
  if(ticket.state==='checking')return reply({epoch,pending:true},202);
  // 先前的查询只用来提示。真正切换时在同一个写入中检查票据、当前对话、设备和所有在办消息。
  const [moved]=await buddyBatch(db,[
    db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
      SELECT ?,?,?,?,'state','-','',?,?,? WHERE COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE id=?),0)=?
      AND NOT EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE user_id=? AND who=? AND state IN ('queued','taken') AND updated_at>?)
      AND EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=? AND epoch=? AND state='yes' AND meta_json=? AND updated_at>?)
      AND EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=? AND meta_json=?)
      AND ${grantGuard} ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,updated_at=excluded.updated_at,
        meta_json=json_set(excluded.meta_json,'$.last',json(COALESCE(json_extract(matrix_buddy_chat.meta_json,'$.last'),'null')))`)
      .bind(id,owner,who,next,JSON.stringify({since:at}),at,at,id,epoch,owner,who,alive(Date.now()),key,epoch,ticket.meta_json,
        new Date(Date.now()-6000).toISOString(),deskId(owner),desk.meta_json,...grantArgs(device,owner)),
    db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
      SELECT ?,?,?,?,'mark','shown','','{}',?,? WHERE changes()=1 ON CONFLICT(id) DO NOTHING`)
      .bind('mark:'+owner+':'+who+':'+next,owner,who,next,at,at)]);
  if(!moved.meta.changes)throw fail(409,'CHAT_CHANGED','状态有变化，请核实当前对话。');
  return reply({epoch:next,started:true});
}
async function deskVerify(db,owner,input) {
  if(!exact(input,'who','challenge','ok')||!WHO.includes(input.who)||!UUID.test(input.challenge)||typeof input.ok!=='boolean')
    throw fail(400,'VALIDATION_ERROR','格式不对');
  const result=await db.prepare(`UPDATE matrix_buddy_chat SET state=?,updated_at=? WHERE id=? AND state='checking'
    AND json_extract(meta_json,'$.challenge')=? AND created_at>?`).bind(input.ok?'yes':'no',new Date().toISOString(),
      switchId(owner,input.who),input.challenge,new Date(Date.now()-30000).toISOString()).run();
  return reply({saved:Boolean(result.meta.changes)});
}

// ---- 接单台这一边// ---- 接单台这一边：只认签名 ----

async function deskBody(request,env,origin) {
  const url=new URL(request.url),match=SIGNED.exec(request.headers.get('x-buddy-desk-signature')||'');
  if(request.method!=='POST'||url.origin!==origin||url.search||!match||Math.abs(Date.now()-Number(match[1]))>CHAT_LIMITS.skew)
    throw fail(401,'UNAUTHORIZED','接单台签名无效');
  const body=await bodyFor(request.clone()),raw=await request.text();
  let valid=false;
  try {
    const bytes=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
    const key=await crypto.subtle.importKey('raw',bytes(env.BUDDY_CHAT_DESK_PUBLIC),{name:'Ed25519'},false,['verify']);
    valid=await crypto.subtle.verify('Ed25519',key,bytes(match[2]),new TextEncoder().encode(['POST',origin+'/api/v1'+DESK,match[1],raw].join('\n')));
  } catch {valid=false;}
  if(!valid)throw fail(401,'UNAUTHORIZED','接单台签名无效');
  return {input:body,stamp:Number(match[1])};
}
const exact=(input,...keys)=>Object.keys(input).sort().join()===['op',...keys].sort().join();
const handed=row=>{const m=meta(row);return {id:row.id,who:row.who,epoch:row.epoch,kind:m.kind==='stop'?'stop':'say',text:row.text,created_at:row.created_at,
  ayah:false,...(m.destination?{destination:m.destination}:{}),...(m.kind==='stop'?{target:m.target}:{})};};
/** 这句话现在还能不能交给接单台：发它的设备还开通着、存下还没太久。不能就当场作废，返回原因。 */
function expired(row,allowed,now) {
  if(!meta(row).grant||allowed.get(meta(row).device)?.grant!==meta(row).grant)return 'revoked';
  return now-Date.parse(row.created_at)>CHAT_LIMITS.stale?'stale':'';
}
const failRow=(db,id,why,at,from)=>db.prepare(`UPDATE matrix_buddy_chat SET state='failed',meta_json=json_set(meta_json,'$.why',?),updated_at=? WHERE id=? AND state=?`)
  .bind(why,at,id,from);

async function deskPull(db,owner,input,env,stamp,acceptViewing,acceptHome) {
  const hasHome=acceptHome&&exact(input,'on','slots','home');
  if(hasHome||exact(input,'on','slots')) {
    if(!input.slots||Object.keys(input.slots).sort().join()!=='aya,erha'||!WHO.every(who=>{
      const list=input.slots[who];
      return Array.isArray(list)&&list.every((n,i)=>Number.isInteger(n)&&n>=0&&n<200&&(!i||n>list[i-1]));
    }))throw fail(400,'VALIDATION_ERROR','专用对话编号不对');
  } else if(!exact(input,'on'))throw fail(400,'VALIDATION_ERROR','格式不对');
  if(!input.on||typeof input.on!=='object'||!exact({op:1,...input.on},'aya','erha')||!MODES.includes(input.on.aya)||!MODES.includes(input.on.erha))
    throw fail(400,'VALIDATION_ERROR','格式不对');
  const now=Date.now(),at=new Date(stamp).toISOString(),generation=chatGeneration(env);
  const negotiating=acceptHome&&!hasHome;
  const on=JSON.stringify({on:negotiating?{aya:'off',erha:'off'}:input.on,
    slots:negotiating?{aya:[],erha:[]}:input.slots,generation,home:hasHome?homeReport(input):undefined});
  // 报到时间只能向前推进。只有赢得这次写入的请求才能读取同一事务里的索引。
  const [tick,desk,open,visits]=await buddyBatch(db,[
    db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at) VALUES(?,?,'-',0,'state','-','',?,?,?)
      ON CONFLICT(id) DO UPDATE SET meta_json=excluded.meta_json,updated_at=excluded.updated_at WHERE excluded.updated_at>matrix_buddy_chat.updated_at`)
      .bind(deskId(owner),owner,on,at,at),
    db.prepare('SELECT who,state,meta_json,updated_at FROM matrix_buddy_chat WHERE changes()=1 AND id IN (?,?,?)')
      .bind(switchId(owner,'aya'),switchId(owner,'erha'),acceptViewing?viewingId(owner):null),
    db.prepare(`SELECT id,who,state,meta_json,created_at FROM matrix_buddy_chat WHERE changes()=1 AND state IN ('queued','taken') AND user_id=? ORDER BY created_at,rowid LIMIT 40`).bind(owner),
    homeRequests(db,owner)]);
  if(!tick.meta.changes)throw fail(409,'CHAT_REPLAY','已收到相同或更新的报到');
  const checks=desk.results.filter(x=>x.state==='checking'&&now-Date.parse(x.updated_at)<30000)
    .map(x=>({who:x.who,challenge:meta(x).challenge,next:meta(x).next}));
  const rows=open.results;
  const allowed=rows.length||visits?.results?.length?await chatDevicesAllowed(storeFor(db),owner,env):new Map(),items=[],dead=[],revoked=[];

  for(const row of rows) {
    if(row.state==='taken') {
      const m=meta(row),gone=m.kind!=='stop'&&(!m.grant||allowed.get(m.device)?.grant!==m.grant);
      if(gone)revoked.push(row.id);
      items.push({id:row.id,who:row.who,state:'taken',turn:m.turn||null,...(gone?{revoked:true}:{})});
      continue;
    }
    const dest=meta(row).destination;
    if(negotiating)continue; // 协议协商。等带上实际登记时再领。
    const why=expired(row,allowed,now)||(dest!==input.home?.[row.who]?.destination?'unverified':'');
    if(why)dead.push(failRow(db,row.id,why,at,'queued'));else items.push({id:row.id,who:row.who,state:'queued'});
  }
  if(dead.length)await db.batch(dead);
  // 老接单台会把 viewing 当成真实消息，只有明确支持 3 秒预热的版本才给它这个字段。
  const viewing=acceptViewing&&desk.results.some(row=>row.who==='-'&&meta(row).generation===generation&&
    Date.parse(row.updated_at)<=now&&now-Date.parse(row.updated_at)<180000);
  const homeReady=[];
  const requests=visits?.results?.length?await pendingHome(db,owner,visits.results,env,input,now,allowed,homeReady):[];
  return reply({now:at,items,checks,revoked,...(acceptViewing?{viewing}:{}),...(acceptHome?{homeProtocol:1,requests,homeReady}:{})});
}
async function deskClaim(db,owner,input,env) {
  if(!exact(input,'id','turn')||!UUID.test(input.id)||!UUID.test(input.turn))throw fail(400,'VALIDATION_ERROR','格式不对');
  const now=Date.now(),at=new Date(now).toISOString(),read=()=>db.prepare(`SELECT ${COLUMNS},user_id FROM matrix_buddy_chat WHERE id=?`).bind(input.id).first();
  let row=await read();
  if(!row||row.user_id!==owner||row.role!=='me')throw fail(404,'NOT_FOUND','没有这句话');
  if(row.state==='queued') {
    const why=expired(row,await chatDevicesAllowed(storeFor(db),owner,env),now);
    if(why) {await failRow(db,row.id,why,at,'queued').run();throw fail(409,'CHAT_GONE','这句已经作废');}
    await db.prepare(`UPDATE matrix_buddy_chat SET state='taken',meta_json=json_set(meta_json,'$.turn',?,'$.taken_at',?),updated_at=? WHERE id=? AND state='queued'`)
      .bind(input.turn,at,at,row.id).run();
    row=await read();
  }
  // 同一个轮次编号再来认领（上次没收到回话）：照样给。别的轮次已经认领的、撤回的、作废的：不给。
  if(row.state!=='taken'||meta(row).turn!==input.turn)throw fail(409,'CHAT_GONE','这句已经被取走或者撤回了');
  await checkTaken(db,owner,row,false,env);
  return reply(handed(row));
}
async function checkTaken(db,owner,row,sent,env) {
  if(row.state!=='taken'||meta(row).commit)throw fail(409,'CHAT_GONE','已结束或已提交，不能再投');
  const m=meta(row),device=(await chatDevicesAllowed(storeFor(db),owner,env)).get(m.device);
  const valid=m.grant&&device?.grant===m.grant;
  const changed=!(await db.prepare(`SELECT 1 AS ok WHERE ${routeGuard}`)
    .bind(...routeArgs(owner,row.who,m.destination)).first());
  if(changed||!valid||Date.now()-Date.parse(row.updated_at)>CHAT_LIMITS.hung) {
    const reason=sent||m.stage?'maybe':changed?'unverified':valid?'lost':'revoked';
    await db.prepare(`UPDATE matrix_buddy_chat SET state='failed',meta_json=json_set(meta_json,'$.why',?),updated_at=?
      WHERE id=? AND state='taken' AND json_extract(meta_json,'$.commit') IS NULL`).bind(reason,new Date().toISOString(),row.id).run();
    throw fail(409,'CHAT_GONE','这句已经作废');
  }
  return device;
}
async function deskPermit(db,owner,input,env) {
  if(!exact(input,'id','turn','sent')||!UUID.test(input.id)||!UUID.test(input.turn)||typeof input.sent!=='boolean')
    throw fail(400,'VALIDATION_ERROR','格式不对');
  await checkTaken(db,owner,await mine(db,owner,input),input.sent,env);
  return reply({prepared:true}); // 预检没有投递权，旧接单台也不能把它当作放行。
}
async function deskCommit(db,owner,input,env,stamp) {
  if(!exact(input,'id','turn','request')||![input.id,input.turn,input.request].every(x=>UUID.test(x)))throw fail(400,'VALIDATION_ERROR','格式不对');
  const row=await mine(db,owner,input),device=await checkTaken(db,owner,row,false,env);
  const destination=meta(row).destination;
  // 和撤销同库串行裁决。只有亲自完成这次状态改变的请求拿到投递权，重复提交也不能再次放行。
  const done=await db.prepare(`UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.commit',?,'$.stage','committed','$.stamp',?),updated_at=?
    WHERE id=? AND state='taken' AND json_extract(meta_json,'$.turn')=? AND json_extract(meta_json,'$.commit') IS NULL
    AND epoch=COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE id=?),0)
    AND updated_at>? AND ${grantGuard} AND ${routeGuard}`)
    .bind(input.request,stamp,new Date().toISOString(),row.id,input.turn,stateId(owner,row.who),alive(Date.now()),
      ...grantArgs(device,owner),...routeArgs(owner,row.who,destination)).run();
  if(!done.meta.changes) {
    await checkTaken(db,owner,await mine(db,owner,input),false,env);
    throw fail(409,'CHAT_GONE','不能提交投递');
  }
  return reply({committed:true});
}
/** 找到接单台认领过的那句：编号对、轮次对。对不上就是别的轮次或伪造的，不动。 */
async function mine(db,owner,input) {
  const row=await db.prepare(`SELECT ${COLUMNS},user_id FROM matrix_buddy_chat WHERE id=?`).bind(input.id).first();
  if(!row||row.user_id!==owner||row.role!=='me')throw fail(404,'NOT_FOUND','没有这句话');
  if(meta(row).turn!==input.turn)throw fail(409,'CHAT_GONE','轮次对不上');
  return row;
}
async function deskStage(db,owner,input,env,stamp) {
  if(input.stage==='committed'||!exact(input,'id','turn','stage')||!UUID.test(input.id)||!UUID.test(input.turn)||!STAGES.includes(input.stage))throw fail(400,'VALIDATION_ERROR','格式不对');
  const row=await mine(db,owner,input);
  const done=await db.prepare(`UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.stage',?,'$.stamp',?),updated_at=?
    WHERE id=? AND state='taken' AND COALESCE(json_extract(meta_json,'$.stamp'),0)<?`)
    .bind(input.stage,stamp,new Date(stamp).toISOString(),row.id,stamp).run();
  return reply({saved:Boolean(done.meta.changes)});
}
async function deskReply(db,owner,input,env,stamp) {
  if(!exact(input,'id','turn','n','tag','text')||!UUID.test(input.id)||!UUID.test(input.turn)||!Number.isInteger(input.n)||input.n<1||input.n>CHAT_LIMITS.replies||
    !TAGS.includes(input.tag)||typeof input.text!=='string')throw fail(400,'VALIDATION_ERROR','格式不对');
  const text=input.text.replace(/\r\n?/g,'\n').trim();
  if(!text||text.length>CHAT_LIMITS.reply||!clean(text))throw fail(400,'VALIDATION_ERROR','回信是空的、太长，或者带着隐藏字符');
  const row=await mine(db,owner,input),now=Date.now(),at=new Date(now).toISOString();
  // 还在办的随时收；办完、没办成之后只在几小时内还收迟到的。撤回的、别的状态不收。回信永远挂在原来那句下面，跟着它的 who 和对话编号走。
  const late=['done','failed'].includes(row.state)&&now-Date.parse(row.updated_at)<CHAT_LIMITS.late;
  if(row.state!=='taken'&&!late)throw fail(409,'CHAT_GONE','这句已经不收回信了');
  const final=input.tag!=='progress';
  const [added]=await buddyBatch(db,[
    db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at) VALUES(?,?,?,?,'buddy','shown',?,?,?,?)
      ON CONFLICT(id) DO NOTHING`).bind(row.id+':r'+input.n,owner,row.who,row.epoch,text,JSON.stringify({to:row.id,tag:input.tag}),at,at),
    final?db.prepare(`UPDATE matrix_buddy_chat SET state='done',updated_at=? WHERE id=? AND state='taken' AND changes()=1`).bind(at,row.id):
      db.prepare(`UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.stage','working','$.stamp',?),updated_at=?
        WHERE id=? AND state='taken' AND changes()=1 AND COALESCE(json_extract(meta_json,'$.stamp'),0)<?`).bind(stamp,at,row.id,stamp),
    keepLast(db,owner,row.who,{at,via:meta(row).via},at,row.id+':r'+input.n)]);
  if(added.meta.changes)return reply({saved:true});
  const prior=await db.prepare(`SELECT text,meta_json FROM matrix_buddy_chat
    WHERE id=? AND role='buddy' AND user_id=? AND who=? AND epoch=?`).bind(row.id+':r'+input.n,owner,row.who,row.epoch).first();
  if(!prior||prior.text!==text||meta(prior).to!==row.id||meta(prior).tag!==input.tag)
    throw fail(409,'CHAT_REPLY_CONFLICT','回信序号已被不同内容占用');
  return reply({saved:false,replayed:true});
}
async function deskFail(db,owner,input) {
  const turned=exact(input,'id','turn','why');
  if(!turned&&!exact(input,'id','why')||!UUID.test(input.id)||turned&&!UUID.test(input.turn)||!WHYS.includes(input.why))throw fail(400,'VALIDATION_ERROR','格式不对');
  const at=new Date().toISOString();
  // 带轮次的：认领过的那句没办成。不带轮次的：还没认领就被接单台拦下（比如涉及要单独批准的动作）。
  const done=turned?await failRow(db,(await mine(db,owner,input)).id,input.why,at,'taken').run():
    await db.prepare(`UPDATE matrix_buddy_chat SET state='failed',meta_json=json_set(meta_json,'$.why',?),updated_at=? WHERE id=? AND user_id=? AND role='me' AND state='queued'`)
      .bind(input.why,at,input.id,owner).run();
  return reply({saved:Boolean(done.meta.changes)});
}
/** 「请求停止」这一句办完了（已经转达、或者已经停下）。只对请求停止的那种话有用，普通的话要有回信或原因才算完。 */
async function deskSettle(db,owner,input) {
  if(!exact(input,'id','turn')||!UUID.test(input.id)||!UUID.test(input.turn))throw fail(400,'VALIDATION_ERROR','格式不对');
  const row=await mine(db,owner,input);
  if(meta(row).kind!=='stop')throw fail(409,'CHAT_GONE','这句不是请求停止');
  const done=await db.prepare(`UPDATE matrix_buddy_chat SET state='done',updated_at=? WHERE id=? AND state='taken'`).bind(new Date().toISOString(),row.id).run();
  return reply({saved:Boolean(done.meta.changes)});
}
/** bot 那边的专用对话被 Orca 收起来了、要新开一个时，把同一个对话里最近几句带过去接上。只给同一位、同一个对话编号里的。 */
async function deskHistory(db,owner,input) {
  if(!exact(input,'who','epoch','before')||!WHO.includes(input.who)||!Number.isInteger(input.epoch)||input.epoch<0||!UUID.test(input.before))
    throw fail(400,'VALIDATION_ERROR','格式不对');
  const at=(await db.prepare('SELECT created_at FROM matrix_buddy_chat WHERE id=? AND user_id=?').bind(input.before,owner).first())?.created_at;
  if(!at)throw fail(404,'NOT_FOUND','没有这句话');
  const rows=(await db.prepare(`SELECT role,text,state FROM matrix_buddy_chat WHERE user_id=? AND who=? AND epoch=? AND role IN ('me','buddy') AND created_at<? AND text<>''
    ORDER BY created_at DESC,rowid DESC LIMIT 12`).bind(owner,input.who,input.epoch,at).all()).results;
  return reply({messages:rows.reverse().filter(row=>row.role==='buddy'||row.state==='done').map(row=>({role:row.role,text:row.text.slice(0,1200)}))});
}
// 前台要用到主聊天这边的几样算法，由这里交过去，两边算的是同一套。
const FRONT={CHAT_LIMITS,SIGNAL_ROW,alive,available,deskId,keepLast,meta,reach,routeArgs,routeGuard,routeTag,shown,stateId};
const DESK_OPS={...cliDeskOps,memoryFeed:memoryDesk,letterGate:memoryDesk,letterPost:memoryDesk,agentTake:(db,owner,input,env,stamp)=>cliDeskOps.agentTake(db,owner,input,env,stamp,frontContext),
  agentHand:(db,owner,input,env)=>agentHand(db,owner,input,env,FRONT),agentAct,homeReply,pull:deskPull,claim:deskClaim,permit:deskPermit,commit:deskCommit,verify:deskVerify,stage:deskStage,reply:deskReply,fail:deskFail,settle:deskSettle,history:deskHistory};

export async function handleBuddyChat(db,request,route,env,origin,admitted) {
  if(!chatEnabled(env))throw fail(404,'BUDDY_CHAT_CLOSED','鱼搭子的聊天还没有打开');
  const [,part,who,action]=ROUTE.exec(route),owner=dailyNotesOwner(env);
  if(part==='desk') {
    const {input,stamp}=await deskBody(request,env,origin);
    if(!Object.hasOwn(DESK_OPS,input.op))throw fail(400,'VALIDATION_ERROR','格式不对');
    await ensureSchema(db);
    return DESK_OPS[input.op](db,owner,input,env,stamp,request.headers.get('X-Buddy-Accept-Viewing')==='1',request.headers.get('X-Buddy-Accept-Home')==='1');
  }
  // 只给浏览器里直接登录着的主人。MCP、助理钥匙、后台钥匙、老凭证都没有 session，进不来。
  const session=admitted?.session;
  if(!session||String(session.userId).toLowerCase()!==owner)throw fail(403,'FORBIDDEN','请由主人在网站上登录后使用');
  if(admitted.state?.initialized!==1)throw fail(503,'SETUP_REQUIRED','请先完成管理员初始化');
  if(who==='reader'?env.READING_ENABLED==='0'||action&&!['ready','cancel','desk'].includes(action):['ready','desk'].includes(action)||action==='tell'&&!isFront(who))throw fail(404,'NOT_FOUND','书房对话未开启');
  const url=new URL(request.url),read=request.method==='GET',direct=who==='reader'||who?.startsWith('cli-')||who?.startsWith('agent-');
  if(!read) {
    if(request.method!=='POST'||!who)throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
    if(url.search)throw fail(400,'VALIDATION_ERROR','不支持的参数');
    requireOrigin(request,origin);
    if(request.headers.get('x-public-business')!=='1'||request.headers.get('x-buddy-chat')!=='1')throw fail(403,'CSRF','请从网站页面操作');
  } else if(part&&(!direct||action))throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  // 读历史也一样要开通过的设备：撤销、退出、改密码以后，连以前的话都读不到。
  const device=await chatDeviceState(storeFor(db),session.userId,session.hash,env);
  if(device.state!=='allowed')throw Object.assign(fail(403,'CHAT_DEVICE','这台设备还没有开通鱼搭子聊天'),{device:device.state});
  // 设备查询卡住时从聊天这边复核，不读聊天表，也不给投递权。
  if(read&&!url.search&&request.headers.get('X-Buddy-Check')==='1')return reply({device:'allowed',grant:device.tag});
  await ensureSchema(db);
  if(read&&!url.search&&who!=='reader')await markChatViewing(db,request,origin,env,session.userId,device);
  if(direct&&action==='home')throw fail(404,'NOT_FOUND','所选对话没有主聊天记录');
  if(isFront(who)&&read)return frontPage(db,session.userId,who,request,device,env,FRONT);
  if(isFront(who)&&action==='tell') {
    if(request.headers.get('X-Buddy-Grant')!==device.tag)throw fail(409,'CHAT_GRANT','授权已变化，请核对后重新操作');
    return frontTell(db,request,session.userId,who,device,env,FRONT);
  }
  if(direct)return cliChat(db,request,session.userId,who,action,device,sayInput);
  if(read)return url.search?older(db,session.userId,url):
    await unchanged(db,session.userId,device,request.headers.get('X-Buddy-Seen'))||snapshot(db,session.userId,device);
  if(request.headers.get('X-Buddy-Grant')!==device.tag)throw fail(409,'CHAT_GRANT','授权已变化，请核对后重新操作');
  if(action==='home')return homeView(db,request,session.userId,who,device,async now=>{
    const at=[stateId(session.userId,who),deskId(session.userId)].map(id=>db.prepare('SELECT epoch,meta_json,updated_at FROM matrix_buddy_chat WHERE id=?').bind(id));
    const [here,desk,signal]=await buddyBatch(db,[...at,db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(SIGNAL_ROW)]);
    const epoch=here.results[0]?.epoch||0,link=reach(desk.results[0],signal.results[0],now,device.generation);
    return {epoch,desk:desk.results[0],can:available(link,who,now,epoch)};
  });
  if(action==='cancel')return cancel(db,request,session.userId,who,device);
  if(action==='reset')return reset(db,request,session.userId,who,device);
  return say(db,request,session.userId,who,device);
}
