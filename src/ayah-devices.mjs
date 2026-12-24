// 「允许这台设备交办给阿雅」：主人亲手在碎碎念里写「阿雅，…」时，网站开一张「是主人本人刚写的」证明，整理助手核对了才接。
// 光有网页登录或密码不够：自动化程序也会用主人的登录。所以每台设备先在这里申请，拿到一个只显示在这台设备上的 6 位码，
// 主人在自己的专属聊天里核对后，由那边用私钥签名来批准。网站只有公钥，网页、MCP、后台钥匙都批不了。
// 一台设备就是一次网页登录：退出、改密码踢下线、撤销以后马上失效。
// 状态全部记在审计表里（entity_id 固定，走现成索引），不加表。私密内容不进审计：只存正文的摘要。
import {randomInt} from 'node:crypto';
import {bodyFor,digest,fail,requireOrigin} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';

const LEDGER='ayah-devices',CHAT_LEDGER='buddy-chat-devices',APPLY='ayah_device.apply',ALLOW='ayah_device.allow',REVOKE='ayah_device.revoke',ASKED='note.owner_request';
const APPLY_MS=10*60000,MAX_APPLIES=10,DAY=86400000,BASE='/auth/ayah-devices',CHAT_BASE='/auth/buddy-chat-devices';
// 两个范围各记各的账，互不通用：ayah 只管「在碎碎念里交办给阿雅整理」；buddy-chat 只管「在鱼搭子里和阿雅、二哈聊天并交办」。
// 开通过前一个不等于开通了后一个，撤销也各撤各的。
const BOOKS=Object.freeze({[BASE]:LEDGER,[CHAT_BASE]:CHAT_LEDGER}),SCOPES=Object.freeze({[LEDGER]:'ayah',[CHAT_LEDGER]:'buddy-chat'});
export const AYAH_CALL=/^阿雅[，,]/;
export const AYAH_APPROVER=BASE+'/approver';
const APPROVER_PUBLIC='/YymM86nPB1Ryvu1ln8lMiWF5/g5Jn+sBsdGtt2EDIA=';
const SIGNED=/^t=(\d{13}),sig=([A-Za-z0-9+/]{86}==)$/;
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
/** 每台设备最后一件事说了算：apply 等核对，allow 可以交办，revoke 不行。登录已经没了的设备不算。 */
async function ledger(store,owner,book=LEDGER) {
  const rows=await store.all("SELECT id,rowid AS seq,action,detail_json,created_at FROM audit WHERE entity_id=? AND created_at>? ORDER BY rowid",
    book,new Date(Date.now()-400*DAY).toISOString());
  const live=new Map((await store.all('SELECT token_hash FROM sessions WHERE user_id=? AND expires_at>?',owner,new Date().toISOString())).map(row=>[deviceOf(row.token_hash),row.token_hash]));
  const devices=new Map();
  for(const row of rows) {
    const {device,...detail}=JSON.parse(row.detail_json),before=devices.get(device);
    devices.set(device,{...before,...detail,id:device,grant:row.id,seq:row.seq,session:live.get(device),state:row.action,at:row.created_at});
  }
  for(const id of [...devices.keys()])if(!live.has(id))devices.delete(id);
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
  const chat=body?.scope==='buddy-chat';
  if(chat&&!chatGeneration(env))throw fail(404,'BUDDY_CHAT_CLOSED','聊天未开启，不能批准');
  let valid=false;
  try {
    const bytes=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
    const key=await crypto.subtle.importKey('raw',bytes(chat?env.BUDDY_CHAT_APPROVER_PUBLIC:env.AYAH_APPROVER_PUBLIC||APPROVER_PUBLIC),{name:'Ed25519'},false,['verify']);
    valid=await crypto.subtle.verify('Ed25519',key,bytes(match[2]),new TextEncoder().encode(['POST',origin+'/api/v1'+AYAH_APPROVER,match[1],raw].join('\n')));
  } catch {valid=false;}
  if(!valid)throw fail(401,'UNAUTHORIZED','批准签名无效');
  // scope 不写就是原来的「交办给阿雅」。聊天必须显式写明，使用独立签名和本次申请的挑战。
  const fields=chat&&body.action==='approve'?['action,challenge,code,scope']:['action,code','action,code,scope'];
  if(!fields.includes(Object.keys(body).sort().join())||!['show','approve'].includes(body.action)||!/^\d{6}$/.test(body.code)||
    body.scope!==undefined&&!Object.values(SCOPES).includes(body.scope))throw fail(400,'VALIDATION_ERROR','请提供 6 位码');
  return body;
}
/** 只认私钥签名。show 只看是哪台设备；approve 批准。码用过、过期、重新申请过、撤销过，都不能再用。 */
export async function approveDevice(db,request,env,origin,ownerOf) {
  const {action,code,scope='ayah',challenge}=await approverBody(request,env,origin),owner=await ownerOf(db,env);
  const generation=chatGeneration(env);
  return (await mutate(db,async store=>{
    // 只在说明的那个范围里找：交办的码开不了聊天，聊天的码也开不了交办。没说范围的（原来的说法）只算交办。
    const book=Object.keys(SCOPES).find(key=>SCOPES[key]===scope),found=[];
    for(const row of (await ledger(store,owner,book)).devices.values())if((book!==CHAT_LEDGER||row.generation===generation)&&waiting(row)&&row.code_hash===codeHash(row.id,code))found.push(row);
    if(found.length!==1)throw fail(404,'NOT_FOUND','没有等着核对的设备用这个码，可能已过期或用过，请在设备上重新申请');
    const [{id,label,country,at,expires_at,grant}]=found;
    // 六位码只用来找申请。批准必须签回本次申请摘要，重申、到期、撤销或换钥匙后不能复用。
    const ticket=digest(JSON.stringify(['buddy-chat',origin,owner,id,grant,generation,expires_at]));
    if(book===CHAT_LEDGER&&action==='approve'&&challenge!==ticket)throw fail(409,'CHANGED','申请已变化，请重新核对');
    const response=reply({label,country,applied_at:at,allowed:action==='approve',scope,
      ...(book===CHAT_LEDGER&&action==='show'?{expires_at,challenge:ticket}:{})});
    if(action==='show')return {replayed:true,response};
    store.audit('ayah-approver',ALLOW,book,{device:id,...(book===CHAT_LEDGER?{generation}:{})});
    return {response};
  })).response;
}

/** 鱼搭子聊天用：这次登录的这台设备开没开通「聊天」这个范围。只看聊天那本账，交办给阿雅那本不算。 */
export async function chatDeviceState(store,owner,sessionHash,env) {
  const id=deviceOf(sessionHash),here=(await ledger(store,owner,CHAT_LEDGER)).devices.get(id);
  if(!here||!here.generation||here.generation!==chatGeneration(env))return {id,state:'none'};
  return {id,tag:grantTag(here),grant:here.grant,generation:here.generation,session:sessionHash,state:here?.state===ALLOW?'allowed':waiting(here)?'waiting':'none'};
}
/** 现在还开通着聊天的设备编号（登录还在、没撤销、没满 400 天）。接单台来取话时再核一遍用。 */
export async function chatDevicesAllowed(store,owner,env) {
  return new Map([...(await ledger(store,owner,CHAT_LEDGER)).devices].filter(([,row])=>row.state===ALLOW&&row.generation&&row.generation===chatGeneration(env)));
}

/** 设置页用的。只给浏览器里直接登录着的主人；MCP、后台钥匙进不来（见 site-login.mjs 的 accountRoute）。 */
export const ayahDeviceRoute=route=>[BASE,CHAT_BASE].some(base=>[base,base+'/apply',base+'/revoke'].includes(route));
export async function handleAyahDevices(db,request,route,origin,session,env) {
  const owner=session.userId,mine=deviceOf(session.hash),base=route.startsWith(CHAT_BASE)?CHAT_BASE:BASE,book=BOOKS[base];
  const generation=chatGeneration(env);
  if(book===CHAT_LEDGER&&route===base+'/apply'&&!generation)throw fail(404,'BUDDY_CHAT_CLOSED','聊天未开启，不能申请');
  if(route===base) {
    if(request.method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
    const {devices}=await ledger(storeFor(db),owner,book),here=book===CHAT_LEDGER&&(!generation||devices.get(mine)?.generation!==generation)?null:devices.get(mine);
    return reply({state:here?.state===ALLOW?'allowed':waiting(here)?'waiting':'none',expires_at:waiting(here)?here.expires_at:null,
      ...(book===CHAT_LEDGER&&here?.state===ALLOW?{grant:grantTag(here)}:{}),
      devices:[...devices.values()].filter(row=>row.state===ALLOW&&(book!==CHAT_LEDGER||generation&&row.generation===generation)).map(({id,label,at})=>({id,label,allowed_at:at,current:id===mine}))});
  }
  if(request.method!=='POST')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  requireOrigin(request,origin);
  if(request.headers.get('x-public-business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
  const input=await bodyFor(request);
  if(route===base+'/apply')return (await mutate(db,async store=>{
    const {rows,devices}=await ledger(store,owner,book),other=(await ledger(store,owner,book===LEDGER?CHAT_LEDGER:LEDGER)).devices,hour=new Date(Date.now()-3600000).toISOString();
    if(devices.get(mine)?.state===ALLOW&&(book!==CHAT_LEDGER||devices.get(mine).generation===generation))throw fail(409,'ALREADY_ALLOWED',book===LEDGER?'这台设备已经可以交办了':'这台设备已经开通了');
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
