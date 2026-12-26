// 「允许这台设备交办给阿雅」：主人亲手在碎碎念里写「阿雅，…」时，网站开一张「是主人本人刚写的」证明，整理助手核对了才接。
// 光有网页登录或密码不够：自动化程序也会用主人的登录。所以每台设备先在这里申请，拿到一个只显示在这台设备上的 6 位码，
// 主人在自己的专属聊天里核对后，由那边用私钥签名来批准。网站只有公钥，网页、MCP、后台钥匙都批不了。
// 一台设备就是一次网页登录：退出、改密码踢下线、撤销以后马上失效。
// 状态全部记在审计表里（entity_id 固定，走现成索引），不加表。私密内容不进审计：只存正文的摘要。
import {randomInt,randomUUID} from 'node:crypto';
import {bodyFor,digest,fail,requireOrigin} from './security.mjs';
import {consistentRead,mutate,storeFor} from './storage.mjs';

const LEDGER='ayah-devices',CHAT_LEDGER='buddy-chat-devices',APPLY='ayah_device.apply',ALLOW='ayah_device.allow',REVOKE='ayah_device.revoke',ASKED='note.owner_request';
const APPLY_MS=10*60000,MAX_APPLIES=10,DAY=86400000,BASE='/auth/ayah-devices',CHAT_BASE='/auth/buddy-chat-devices';
// 两个范围各记各的账，互不通用：ayah 只管「在碎碎念里交办给阿雅整理」；buddy-chat 只管「在鱼搭子里和阿雅、二哈聊天并交办」。
// 开通过前一个不等于开通了后一个，撤销也各撤各的。
const BOOKS=Object.freeze({[BASE]:LEDGER,[CHAT_BASE]:CHAT_LEDGER}),SCOPES=Object.freeze({[LEDGER]:'ayah',[CHAT_LEDGER]:'buddy-chat'});
export const AYAH_CALL=/^阿雅[，,]/;
export const AYAH_APPROVER=BASE+'/approver';
const APPROVER_PUBLIC='/YymM86nPB1Ryvu1ln8lMiWF5/g5Jn+sBsdGtt2EDIA=';
const SIGNED=/^t=(\d{13}),sig=([A-Za-z0-9+/]{86}==)$/;
const APPLY_ID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const grantTag=row=>digest('buddy-chat:'+row.grant);
const deviceOf=sessionHash=>digest('ayah-device:'+sessionHash).slice(0,32);
const codeHash=(device,code)=>digest('ayah-code:'+device+':'+code);

function labelOf(request) {
  const ua=request.headers.get('user-agent')||'',find=list=>list.find(([,rule])=>rule.test(ua))?.[0];
  const system=find([['iPhone',/iPhone/],['iPad',/iPad/],['安卓手机',/Android/],['Windows 电脑',/Windows/],['Mac',/Macintosh|Mac OS X/],['Linux 电脑',/Linux/]])||'未知设备';
  const browser=find([['微信',/MicroMessenger/],['Edge',/Edg\//],['Firefox',/Firefox\/|FxiOS/],['Chrome',/Chrome\/|CriOS/],['Safari',/Safari\//]])||'浏览器';
  return system+' · '+browser+(/HeadlessChrome|Playwright|Puppeteer/i.test(ua)?' · 自动化程序':'');
}
async function liveSessions(store,owner) {
  const rows=await store.all('SELECT token_hash FROM sessions WHERE user_id=? AND expires_at>?',owner,new Date().toISOString());
  return new Map(rows.map(row=>[deviceOf(row.token_hash),row.token_hash]));
}
// 400 天只用来找可能仍有效的最早提交。之后同账本的行都要参与裁定，即使撤销端的钟更慢。
// 两次索引读取均限定聊天账本，不按行号扫其他业务。清单额外按原申请主键取说明。
async function chatLedgerRows(store,since,labels) {
  const window=`WHERE e.entity_id=? AND e.rowid>=(
    SELECT MIN(rowid) FROM audit INDEXED BY matrix_audit_entity_time WHERE entity_id=? AND created_at>?
  ) ORDER BY e.rowid`;
  const columns='e.id,e.rowid AS seq,e.action,e.detail_json,e.created_at';
  const args=[CHAT_LEDGER,CHAT_LEDGER,since];
  if(!labels)return store.all(`SELECT ${columns} FROM audit e INDEXED BY matrix_audit_entity_time ${window}`,...args);
  return store.all(`SELECT ${columns},json_extract(a.detail_json,'$.label') AS applied_label
    FROM audit e INDEXED BY matrix_audit_entity_time LEFT JOIN audit a ON e.action=? AND a.id=json_extract(e.detail_json,'$.apply')
      AND a.entity_id=e.entity_id AND a.action=? AND json_extract(a.detail_json,'$.device')=json_extract(e.detail_json,'$.device')
    ${window}`,ALLOW,APPLY,...args);
}
async function ledger(store,owner,book=LEDGER,{labels=false}={}) {
  const since=new Date(Date.now()-(book===CHAT_LEDGER?CHAT_GRANT_DAYS:400)*DAY).toISOString();
  const rows=book===CHAT_LEDGER?await chatLedgerRows(store,since,labels):
    await store.all('SELECT id,rowid AS seq,action,detail_json,created_at FROM audit WHERE entity_id=? AND created_at>? ORDER BY rowid',
      book,since);
  const live=await liveSessions(store,owner),devices=new Map();
  for(const row of rows) {
    const {device,...detail}=JSON.parse(row.detail_json);
    if(!live.has(device))continue;
    // 窗口外的后续提交只会使先前状态失效，不能成为当前申请或批准。
    if(book===CHAT_LEDGER&&row.created_at<=since){devices.delete(device);continue;}
    // 聊天只借用申请的说明，期限和授权代次绝不从同设备的旧记录继承。
    const before=book===LEDGER?devices.get(device):row.action===ALLOW?{label:row.applied_label}:null;
    devices.set(device,{...before,...detail,id:device,grant:row.id,seq:row.seq,session:live.get(device),state:row.action,at:row.created_at});
  }
  return {rows,devices};
}
// 每次批准由独立的审计行标识。聊天开关换钥匙后，旧批准和申请不会沿用。
// 聊天批准必须由独立的本人端签名。不能复用交办或接单台密钥，缺少任一配置即保持关闭。
export function chatGeneration(env) {
  const desk=env?.BUDDY_CHAT_DESK_PUBLIC,key=env?.BUDDY_CHAT_APPROVER_PUBLIC;
  if(![desk,key].every(k=>typeof k==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(k)&&btoa(atob(k))===k))return null;
  const legacy=[env.AYAH_APPROVER_PUBLIC,APPROVER_PUBLIC];
  if(key===desk||legacy.includes(key)||legacy.includes(desk))return null;
  return digest(JSON.stringify([desk,key]));
}
const waiting=row=>row?.state===APPLY&&Date.parse(row.expires_at)>Date.now();
// 聊天的批准要同时满足：最后一件事是批准、还是现在这两把钥匙、没过批准时写下的截止时间。没有截止时间的不算。
const chatAllowed=(row,generation)=>row?.state===ALLOW&&Boolean(generation)&&row.generation===generation&&Date.parse(row.until)>Date.now();

// 本人批准聊天时看到的条款。改动任何一句，正在等的申请都要重新核对（摘要会变）。
export const CHAT_GRANT_DAYS=400;
export const CHAT_TERMS=Object.freeze([
  '这次网页登录可以在鱼搭子里给阿雅、二哈发话和交办（含短语音转文字）、请求停止、开新对话，并查看那里的全部聊天记录。',
  '从批准时起最长 '+CHAT_GRANT_DAYS+' 天。退出登录、被踢下线、撤销或更换批准钥匙后失效。',
  '撤销前已经提交的消息可能仍会送达，无法撤回。',
  '设备说明来自浏览器自报，地区来自网络，只代表这一次网页登录，不能证明是哪一台硬件。',
  '不含在碎碎念里交办给阿雅，也不代表同意发布、删除、付款、对外发送或改权限，这些仍要另外确认。',
]);
/** 一份聊天申请的确认书原文。批准端显示它、对它算 SHA-256 得到 challenge 再签名，所以签的就是看到的那一份。row 取自那一行申请本身。 */
function chatStatement(origin,owner,row) {
  const statement=JSON.stringify({purpose:'haoduoyu.buddy-chat.device-approval',version:2,origin,account:digest('buddy-chat-account:'+owner).slice(0,32),
    keys:row.generation,apply_id:row.grant,device_id:row.id,label:row.label,country:row.country,applied_at:row.at,expires_at:row.expires_at,
    scope:'buddy-chat',grant_days:CHAT_GRANT_DAYS,terms:CHAT_TERMS});
  return {statement,challenge:digest(statement)};
}

/** 在写入碎碎念的同一个事务里调用：允许过的设备、网页直接提交、新建、主人点了发送，四样齐了才留证明。 */
export async function stampOwnerRequest(store,{request,session,owner,note,created}) {
  if(!created||!session||session.userId!==owner||request.headers.get('x-ayah-request')!=='1'||!AYAH_CALL.test(note.text))return;
  const device=deviceOf(session.hash);
  const approved=(await ledger(store,owner)).devices.get(device);
  if(approved?.state!==ALLOW)return;
  store.audit('user:'+owner,ASKED,note.id,{device,grant:approved.grant,text_sha256:digest(note.text),created_at:note.created_at});
}
/** 给整理助手核对用，不含正文。设备后来被撤销或退出了，证明一起作废。 */
export async function readOwnerRequest(store,owner,id) {
  const row=await store.get('SELECT detail_json,rowid AS seq FROM audit WHERE entity_id=? AND action=? ORDER BY rowid LIMIT 1',id,ASKED);
  if(!row)throw fail(404,'NOT_FOUND','这条没有本人交办的证明');
  const {device,grant,...proof}=JSON.parse(row.detail_json),approved=(await ledger(store,owner)).devices.get(device);
  // 旧证明没有批准编号，只接受原来那次批准（必定早于证明），重新批准不追认。
  const verified=approved?.state===ALLOW&&(grant?grant===approved.grant:approved.seq<row.seq);
  return reply({id,verified,...proof});
}

async function approverBody(request,env,origin) {
  const url=new URL(request.url),match=SIGNED.exec(request.headers.get('x-ayah-signature')||'');
  if(request.method!=='POST'||url.origin!==origin||url.search||!match||Math.abs(Date.now()-Number(match[1]))>60000)
    throw fail(401,'UNAUTHORIZED','批准签名无效');
  const body=await bodyFor(request.clone()),raw=await request.text();
  const chat=body.scope==='buddy-chat';
  if(chat&&!chatGeneration(env))throw fail(404,'BUDDY_CHAT_CLOSED','聊天未开启，不能批准');
  let valid=false;
  try {
    const bytes=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
    const key=await crypto.subtle.importKey('raw',bytes(chat?env.BUDDY_CHAT_APPROVER_PUBLIC:env.AYAH_APPROVER_PUBLIC||APPROVER_PUBLIC),{name:'Ed25519'},false,['verify']);
    valid=await crypto.subtle.verify('Ed25519',key,bytes(match[2]),new TextEncoder().encode(['POST',origin+'/api/v1'+AYAH_APPROVER,match[1],raw].join('\n')));
  } catch {valid=false;}
  if(!valid)throw fail(401,'UNAUTHORIZED','批准签名无效');
  // 查处理结果只给聊天用，验签和批准完全一样。要带申请编号和确认书摘要，不收短码：短码会重复，也证明不了看过哪一份。
  if(chat&&body.action==='result') {
    if(Object.keys(body).sort().join()!=='action,apply_id,challenge,scope'||typeof body.apply_id!=='string'||!APPLY_ID.test(body.apply_id)||
      typeof body.challenge!=='string'||!/^[a-f0-9]{64}$/.test(body.challenge))throw fail(400,'VALIDATION_ERROR','请提供申请编号和确认书摘要');
    return body;
  }
  // scope 不写就是原来的「交办给阿雅」。聊天必须显式写明，使用独立签名和本次申请的挑战。
  const fields=chat&&body.action==='approve'?['action,challenge,code,scope']:['action,code','action,code,scope'];
  if(!fields.includes(Object.keys(body).sort().join())||!['show','approve'].includes(body.action)||!/^\d{6}$/.test(body.code)||
    body.scope!==undefined&&!Object.values(SCOPES).includes(body.scope))throw fail(400,'VALIDATION_ERROR','请提供 6 位码');
  return body;
}
/**
 * 批准回执丢了、断了时查「那一份申请」的结果。只读，不会批准，也不会让申请失效。
 * final 为真才是定论。pending 时原来那次请求可能还在路上，只能再查，不能重新提交；过了申请的截止时间就一定有定论。
 */
async function chatResult(store,owner,origin,generation,{apply_id,challenge}) {
  const missing=()=>fail(404,'NOT_FOUND','没有这份申请，或内容对不上，请在网站的设备清单里核实');
  const applied=await store.get('SELECT rowid AS seq,detail_json,created_at FROM audit WHERE id=? AND entity_id=? AND action=?',
    apply_id,CHAT_LEDGER,APPLY);
  const asked=applied&&JSON.parse(applied.detail_json);
  if(!asked||asked.generation!==generation)throw missing();
  // 先按提交顺序定位同一设备紧随其后的事件。不能用时间戳预筛，否则会跳过倒序撤销，
  // 甚至把下一次申请的撤销算在这一份上。只读聊天账本的索引，最多取一行。
  const nextEvent=row=>store.get(`SELECT rowid AS seq,action,detail_json,created_at FROM audit INDEXED BY matrix_audit_entity_time
    WHERE entity_id=? AND rowid>? AND json_extract(detail_json,'$.device')=? ORDER BY rowid LIMIT 1`,
    CHAT_LEDGER,row.seq,asked.device);
  const next=await nextEvent(applied),live=(await liveSessions(store,owner)).has(asked.device);
  const base={scope:'buddy-chat',apply_id,challenge,now:new Date().toISOString()};
  if(next?.action===ALLOW) {
    const given=JSON.parse(next.detail_json);
    if(given.apply!==apply_id||given.challenge!==challenge||given.generation!==generation)throw missing();
    const after=await nextEvent(next);
    const active=live&&!after&&chatAllowed({...given,state:ALLOW},generation);
    const why=active?null:after?.action===REVOKE?'revoked':!live?'signed_out':'ended';
    return reply({...base,outcome:'approved',final:true,active,reason:why,
      receipt:receiptOf({label:asked.label,country:asked.country,at:applied.created_at,grant:apply_id},challenge,next.created_at,given.until)});
  }
  if(chatStatement(origin,owner,{...asked,id:asked.device,grant:apply_id,at:applied.created_at}).challenge!==challenge)throw missing();
  // 没批成。到期用数据库的钟判断，和批准写入时的检查是同一个条件，说了「过期」就不会再批成。
  const over=(await store.get("SELECT julianday(?)>julianday('now') AS open",asked.expires_at)).open!==1;
  // 原申请已退出设备账本后才发起的新申请，不再改变原来的到期结论。
  const replaced=next?.action===APPLY&&Date.parse(next.created_at)<=Date.parse(applied.created_at)+CHAT_GRANT_DAYS*DAY;
  const reason=replaced?'replaced':next?.action===REVOKE?'revoked':!live?'signed_out':over?'expired':null;
  return reply({...base,outcome:reason?'not_approved':'pending',final:Boolean(reason),active:false,reason});
}
const receiptOf=({label,country,at,grant},challenge,allowed_at,allowed_until)=>
  ({label,country,applied_at:at,allowed:true,scope:'buddy-chat',apply_id:grant,challenge,allowed_at,allowed_until});
/** 只认私钥签名。show 只看是哪台设备；approve 批准。码用过、过期、重新申请过、撤销过，都不能再用。 */
export async function approveDevice(db,request,env,origin,ownerOf) {
  const body=await approverBody(request,env,origin),{action,code,scope='ayah',challenge}=body,owner=await ownerOf(db,env);
  const generation=chatGeneration(env);
  if(action==='result')return consistentRead(db,store=>chatResult(store,owner,origin,generation,body));
  return (await mutate(db,async store=>{
    // 只在说明的那个范围里找：交办的码开不了聊天，聊天的码也开不了交办。没说范围的（原来的说法）只算交办。
    const book=Object.keys(SCOPES).find(key=>SCOPES[key]===scope),found=[];
    for(const row of (await ledger(store,owner,book)).devices.values())if((book!==CHAT_LEDGER||row.generation===generation)&&waiting(row)&&row.code_hash===codeHash(row.id,code))found.push(row);
    if(found.length!==1)throw fail(404,'NOT_FOUND','没有等着核对的设备用这个码，可能已过期或用过，请在设备上重新申请');
    const [row]=found,{id,label,country,at,expires_at}=row;
    if(book!==CHAT_LEDGER) {
      if(action==='approve')store.audit('ayah-approver',ALLOW,book,{device:id});
      return {replayed:action==='show',response:reply({label,country,applied_at:at,allowed:action==='approve',scope})};
    }
    // 六位码只用来找申请。批准必须签回这份确认书的摘要，重申、到期、撤销、换钥匙或条款有改动后不能复用。
    const seen=chatStatement(origin,owner,row);
    if(action==='show')return {replayed:true,response:reply({label,country,applied_at:at,allowed:false,scope,expires_at,...seen,now:new Date().toISOString()})};
    if(challenge!==seen.challenge)throw fail(409,'CHANGED','申请已变化，请重新核对');
    // 写入的同一刻再核一次没过期、登录还在。没写进去就按冲突重来，重读后照实拒绝。
    const allowed_at=new Date().toISOString(),until=new Date(Date.parse(allowed_at)+CHAT_GRANT_DAYS*DAY).toISOString();
    store.queue(`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) SELECT ?,?,?,?,?,? WHERE julianday(?)>julianday('now')
      AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND julianday(expires_at)>julianday('now'))`,
      randomUUID(),'ayah-approver',ALLOW,book,JSON.stringify({device:id,generation,apply:row.grant,challenge,until}),allowed_at,expires_at,row.session,owner);
    store.expectChange();
    return {response:reply(receiptOf(row,challenge,allowed_at,until))};
  })).response;
}

/** 鱼搭子聊天用：这次登录的这台设备开没开通「聊天」这个范围。只看聊天那本账，交办给阿雅那本不算。 */
export async function chatDeviceState(store,owner,sessionHash,env) {
  const id=deviceOf(sessionHash),here=(await ledger(store,owner,CHAT_LEDGER)).devices.get(id);
  if(!here||!here.generation||here.generation!==chatGeneration(env))return {id,state:'none'};
  return {id,tag:grantTag(here),grant:here.grant,generation:here.generation,session:sessionHash,state:chatAllowed(here,here.generation)?'allowed':waiting(here)?'waiting':'none'};
}
// 审批与撤销按同一审计表的提交顺序裁定；会话只作 SQL 参数，绝不保存在聊天表。
export const chatGrantGuard=`(SELECT id FROM matrix_audit WHERE entity_id='buddy-chat-devices'
    AND json_extract(detail_json,'$.device')=? ORDER BY rowid DESC LIMIT 1)=?
  AND EXISTS(SELECT 1 FROM matrix_sessions WHERE token_hash=? AND user_id=? AND julianday(expires_at)>julianday('now'))`;
export const chatGrantArgs=(device,owner)=>[device.id,device.grant,device.session,owner];
// 只记主人最近一次前台浏览的时间和本代配置。标记不能证明设备身份，也不授予收发权。
export const viewingId=owner=>'view:'+owner;
export async function markChatViewing(db,request,origin,env,owner,device) {
  const h=request.headers;
  if(h.get('X-Buddy-Viewing')!=='1'||device.state!=='allowed'||owner!==String(env.DAILY_NOTES_OWNER_ID).toLowerCase()||
    (h.has('Origin')&&h.get('Origin')!==origin)||(h.has('Sec-Fetch-Site')&&h.get('Sec-Fetch-Site')!=='same-origin'))return;
  const now=Date.now(),at=new Date(now).toISOString();
  // 同一位主人所有标签页共用一行。刷新、重进或多台同时看，45 秒内只写一次。
  try {
    await db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
      SELECT ?,?,'-',0,'state','-','',?,?,? WHERE ${chatGrantGuard}
      ON CONFLICT(id) DO UPDATE SET meta_json=excluded.meta_json,updated_at=excluded.updated_at
      WHERE matrix_buddy_chat.updated_at<=? OR matrix_buddy_chat.meta_json<>excluded.meta_json`)
      .bind(viewingId(owner),owner,JSON.stringify({generation:device.generation}),at,at,...chatGrantArgs(device,owner),new Date(now-45000).toISOString()).run();
  } catch {} // 预热失败时照常返回原本的授权核对或聊天读取结果。
}

/** 现在还开通着聊天的设备编号（登录还在、没撤销、没满 400 天）。接单台来取话时再核一遍用。 */
export async function chatDevicesAllowed(store,owner,env) {
  const generation=chatGeneration(env);
  return new Map([...(await ledger(store,owner,CHAT_LEDGER)).devices].filter(([,row])=>chatAllowed(row,generation)));
}

/** 设置页用的。只给浏览器里直接登录着的主人；MCP、后台钥匙进不来（见 site-login.mjs 的 accountRoute）。 */
export const ayahDeviceRoute=route=>[BASE,CHAT_BASE].some(base=>[base,base+'/apply',base+'/revoke'].includes(route));
export async function handleAyahDevices(db,request,route,origin,session,env) {
  const owner=session.userId,mine=deviceOf(session.hash),base=route.startsWith(CHAT_BASE)?CHAT_BASE:BASE,book=BOOKS[base];
  const generation=chatGeneration(env),allowed=row=>book===CHAT_LEDGER?chatAllowed(row,generation):row?.state===ALLOW;
  if(book===CHAT_LEDGER&&route===base+'/apply'&&!generation)throw fail(404,'BUDDY_CHAT_CLOSED','聊天未开启，不能申请');
  if(route===base) {
    if(request.method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
    // 前台聊天复核只需要本次授权，不读设备说明、不返回其他设备。
    if(book===CHAT_LEDGER&&request.headers.get('X-Buddy-Check')==='1') {
      const device=await chatDeviceState(storeFor(db),owner,session.hash,env);
      if(device.state==='allowed'&&request.headers.get('X-Buddy-Grant')===device.tag)
        await markChatViewing(db,request,origin,env,owner,device);
      return reply({state:device.state,...(device.state==='allowed'?{grant:device.tag}:{})});
    }
    const {devices}=await ledger(storeFor(db),owner,book,{labels:true}),here=book===CHAT_LEDGER&&(!generation||devices.get(mine)?.generation!==generation)?null:devices.get(mine);
    return reply({state:allowed(here)?'allowed':waiting(here)?'waiting':'none',expires_at:waiting(here)?here.expires_at:null,
      ...(book===CHAT_LEDGER&&allowed(here)?{grant:grantTag(here)}:{}),
      devices:[...devices.values()].filter(allowed).map(({id,label,at})=>({id,label,allowed_at:at,current:id===mine}))});
  }
  if(request.method!=='POST')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  requireOrigin(request,origin);
  if(request.headers.get('x-public-business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
  const input=await bodyFor(request);
  if(route===base+'/apply')return (await mutate(db,async store=>{
    const {rows,devices}=await ledger(store,owner,book),other=(await ledger(store,owner,book===LEDGER?CHAT_LEDGER:LEDGER)).devices,hour=new Date(Date.now()-3600000).toISOString();
    if(allowed(devices.get(mine)))throw fail(409,'ALREADY_ALLOWED',book===LEDGER?'这台设备已经可以交办了':'这台设备已经开通了');
    if(rows.filter(row=>row.action===APPLY&&row.created_at>hour).length>=MAX_APPLIES)throw fail(429,'RATE_LIMITED','申请太频繁，过一小时再试');
    const taken=code=>[...devices.values(),...other.values()].some(row=>waiting(row)&&row.code_hash===codeHash(row.id,code));
    let code;do code=String(randomInt(1000000)).padStart(6,'0');while(taken(code));
    const expires_at=new Date(Date.now()+APPLY_MS).toISOString();
    store.audit('user:'+owner,APPLY,book,{device:mine,...(book===CHAT_LEDGER?{generation}:{}),code_hash:codeHash(mine,code),expires_at,label:labelOf(request),country:typeof request.cf?.country==='string'?request.cf.country:null});
    return {response:reply({state:'waiting',code,expires_at})};
  })).response;
  if(typeof input.id!=='string'||!/^[a-f0-9]{32}$/.test(input.id))throw fail(400,'VALIDATION_ERROR','设备编号无效');
  return (await mutate(db,async store=>{
    const row=(await ledger(store,owner,book)).devices.get(input.id);
    if(!row||row.state===REVOKE)throw fail(404,'NOT_FOUND','没有这台设备，或者已经撤销');
    store.audit('user:'+owner,REVOKE,book,{device:input.id});
    return {response:reply({revoked:true,...(book===CHAT_LEDGER?{notice:'尚未提交的消息已作废。已提交的消息可能仍会送达，无法撤回。'}:{})})};
  })).response;
}
