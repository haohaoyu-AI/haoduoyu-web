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
  const rows=await store.all("SELECT action,detail_json,created_at FROM audit WHERE entity_id=? AND created_at>? ORDER BY created_at,rowid",
    book,new Date(Date.now()-400*DAY).toISOString());
  const live=new Set((await store.all('SELECT token_hash FROM sessions WHERE user_id=? AND expires_at>?',owner,new Date().toISOString())).map(row=>deviceOf(row.token_hash)));
  const devices=new Map();
  for(const row of rows) {
    const {device,...detail}=JSON.parse(row.detail_json),before=devices.get(device);
    devices.set(device,{...before,...detail,id:device,state:row.action,at:row.created_at});
  }
  for(const id of [...devices.keys()])if(!live.has(id))devices.delete(id);
  return {rows,devices};
}
const waiting=row=>row?.state===APPLY&&Date.parse(row.expires_at)>Date.now();

/** 在写入碎碎念的同一个事务里调用：允许过的设备、网页直接提交、新建、主人点了发送，四样齐了才留证明。 */
export async function stampOwnerRequest(store,{request,session,owner,note,created}) {
  if(!created||!session||session.userId!==owner||request.headers.get('x-ayah-request')!=='1'||!AYAH_CALL.test(note.text))return;
  const device=deviceOf(session.hash);
  if((await ledger(store,owner)).devices.get(device)?.state!==ALLOW)return;
  store.audit('user:'+owner,ASKED,note.id,{device,text_sha256:digest(note.text),created_at:note.created_at});
}
/** 给整理助手核对用，不含正文。设备后来被撤销或退出了，证明一起作废。 */
export async function readOwnerRequest(store,owner,id) {
  const row=await store.get('SELECT detail_json FROM audit WHERE entity_id=? AND action=? ORDER BY created_at LIMIT 1',id,ASKED);
  if(!row)throw fail(404,'NOT_FOUND','这条没有本人交办的证明');
  const {device,...proof}=JSON.parse(row.detail_json);
  return reply({id,verified:(await ledger(store,owner)).devices.get(device)?.state===ALLOW,...proof});
}

async function approverBody(request,env,origin) {
  const url=new URL(request.url),match=SIGNED.exec(request.headers.get('x-ayah-signature')||'');
  if(request.method!=='POST'||url.origin!==origin||url.search||!match||Math.abs(Date.now()-Number(match[1]))>60000)
    throw fail(401,'UNAUTHORIZED','批准签名无效');
  const body=await bodyFor(request.clone()),raw=await request.text();
  let valid=false;
  try {
    const bytes=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
    const key=await crypto.subtle.importKey('raw',bytes(env.AYAH_APPROVER_PUBLIC||APPROVER_PUBLIC),{name:'Ed25519'},false,['verify']);
    valid=await crypto.subtle.verify('Ed25519',key,bytes(match[2]),new TextEncoder().encode(['POST',origin+'/api/v1'+AYAH_APPROVER,match[1],raw].join('\n')));
  } catch {valid=false;}
  if(!valid)throw fail(401,'UNAUTHORIZED','批准签名无效');
  // scope 不写就是原来的「交办给阿雅」。聊天要明说：主人那句话里得带上「聊天」两个字，批准的一方才会带上这个范围。
  if(!['action,code','action,code,scope'].includes(Object.keys(body).sort().join())||!['show','approve'].includes(body.action)||!/^\d{6}$/.test(body.code)||
    body.scope!==undefined&&!Object.values(SCOPES).includes(body.scope))throw fail(400,'VALIDATION_ERROR','请提供 6 位码');
  return body;
}
/** 只认私钥签名。show 只看是哪台设备；approve 批准。码用过、过期、重新申请过、撤销过，都不能再用。 */
export async function approveDevice(db,request,env,origin,ownerOf) {
  const {action,code,scope='ayah'}=await approverBody(request,env,origin),owner=await ownerOf(db,env);
  return (await mutate(db,async store=>{
    // 只在说明的那个范围里找：交办的码开不了聊天，聊天的码也开不了交办。没说范围的（原来的说法）只算交办。
    const book=Object.keys(SCOPES).find(key=>SCOPES[key]===scope),found=[];
    for(const row of (await ledger(store,owner,book)).devices.values())if(waiting(row)&&row.code_hash===codeHash(row.id,code))found.push(row);
    if(found.length!==1)throw fail(404,'NOT_FOUND','没有等着核对的设备用这个码，可能已过期或用过，请在设备上重新申请');
    const [{id,label,country,at}]=found,response=reply({label,country,applied_at:at,allowed:action==='approve',scope});
    if(action==='show')return {replayed:true,response};
    store.audit('ayah-approver',ALLOW,book,{device:id});
    return {response};
  })).response;
}

/** 鱼搭子聊天用：这次登录的这台设备开没开通「聊天」这个范围。只看聊天那本账，交办给阿雅那本不算。 */
export async function chatDeviceState(store,owner,sessionHash) {
  const id=deviceOf(sessionHash),here=(await ledger(store,owner,CHAT_LEDGER)).devices.get(id);
  return {id,state:here?.state===ALLOW?'allowed':waiting(here)?'waiting':'none'};
}
/** 现在还开通着「交办给阿雅」的设备编号。聊天里说「整理碎碎念」时，接单台要它来确认这台设备本来就能交办。 */
export async function ayahDevicesAllowed(store,owner) {
  return new Set([...(await ledger(store,owner)).devices.values()].filter(row=>row.state===ALLOW).map(row=>row.id));
}
/** 现在还开通着聊天的设备编号（登录还在、没撤销、没满 400 天）。接单台来取话时再核一遍用。 */
export async function chatDevicesAllowed(store,owner) {
  return new Set([...(await ledger(store,owner,CHAT_LEDGER)).devices.values()].filter(row=>row.state===ALLOW).map(row=>row.id));
}

/** 设置页用的。只给浏览器里直接登录着的主人；MCP、后台钥匙进不来（见 site-login.mjs 的 accountRoute）。 */
export const ayahDeviceRoute=route=>[BASE,CHAT_BASE].some(base=>[base,base+'/apply',base+'/revoke'].includes(route));
export async function handleAyahDevices(db,request,route,origin,session) {
  const owner=session.userId,mine=deviceOf(session.hash),base=route.startsWith(CHAT_BASE)?CHAT_BASE:BASE,book=BOOKS[base];
  if(route===base) {
    if(request.method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
    const {devices}=await ledger(storeFor(db),owner,book),here=devices.get(mine);
    return reply({state:here?.state===ALLOW?'allowed':waiting(here)?'waiting':'none',expires_at:waiting(here)?here.expires_at:null,
      devices:[...devices.values()].filter(row=>row.state===ALLOW).map(({id,label,at})=>({id,label,allowed_at:at,current:id===mine}))});
  }
  if(request.method!=='POST')throw fail(405,'METHOD_NOT_ALLOWED','不支持的请求方法');
  requireOrigin(request,origin);
  if(request.headers.get('x-public-business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
  const input=await bodyFor(request);
  if(route===base+'/apply')return (await mutate(db,async store=>{
    const {rows,devices}=await ledger(store,owner,book),other=(await ledger(store,owner,book===LEDGER?CHAT_LEDGER:LEDGER)).devices,hour=new Date(Date.now()-3600000).toISOString();
    if(devices.get(mine)?.state===ALLOW)throw fail(409,'ALREADY_ALLOWED',book===LEDGER?'这台设备已经可以交办了':'这台设备已经开通了');
    if(rows.filter(row=>row.action===APPLY&&row.created_at>hour).length>=MAX_APPLIES)throw fail(429,'RATE_LIMITED','申请太频繁，过一小时再试');
    const taken=code=>[...devices.values(),...other.values()].some(row=>waiting(row)&&row.code_hash===codeHash(row.id,code));
    let code;do code=String(randomInt(1000000)).padStart(6,'0');while(taken(code));
    const expires_at=new Date(Date.now()+APPLY_MS).toISOString();
    store.audit('user:'+owner,APPLY,book,{device:mine,code_hash:codeHash(mine,code),expires_at,label:labelOf(request),country:typeof request.cf?.country==='string'?request.cf.country:null});
    return {response:reply({state:'waiting',code,expires_at})};
  })).response;
  if(typeof input.id!=='string'||!/^[a-f0-9]{32}$/.test(input.id))throw fail(400,'VALIDATION_ERROR','设备编号无效');
  return (await mutate(db,async store=>{
    const row=(await ledger(store,owner,book)).devices.get(input.id);
    if(!row||row.state===REVOKE)throw fail(404,'NOT_FOUND','没有这台设备，或者已经撤销');
    store.audit('user:'+owner,REVOKE,book,{device:input.id});
    return {response:reply({revoked:true})};
  })).response;
}
