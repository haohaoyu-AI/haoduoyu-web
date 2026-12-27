// 仅本次鱼搭子页面持有解密密钥。表单草稿、历史和离线接口都不接触这里的正文。
import {apiNetwork} from './core/api.mjs';

const curve={name:'ECDH',namedCurve:'P-256'},hex=/^[0-9a-f]{64}$/;
const sessions=new Map(),encoder=new TextEncoder();
const encode=buffer=>btoa(String.fromCharCode(...new Uint8Array(buffer)));
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const stopped=()=>new DOMException('已停止同步','AbortError');
const bad=()=>new Error('暂时无法同步主聊天，请稍后重试。');

export function clearBuddyHome() {
  for(const item of sessions.values())item.cancel?.abort();
  sessions.clear();
}
function guard(who,item,signal) {
  if(sessions.get(who)!==item||signal?.aborted||item.cancel?.signal.aborted)throw stopped();
}
async function openBox({keyPair,id,version},who,box) {
  if(!box||box.key?.length!==88||box.iv?.length!==16||typeof box.data!=='string'||box.data.length>160000)throw bad();
  const publicKey=await crypto.subtle.importKey('raw',bytes(box.key),curve,false,[]);
  const secret=await crypto.subtle.deriveKey({name:'ECDH',public:publicKey},keyPair.privateKey,{name:'AES-GCM',length:256},false,['decrypt']);
  const additionalData=encoder.encode(['buddy-home-1',who,id,version].join('\n'));
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(box.iv),additionalData},secret,bytes(box.data));
  const d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain));
  if(d.who!==who||d.version!==version||d.id!==id||!hex.test(d.revision)||!Array.isArray(d.messages)||d.messages.length>60)throw bad();
  const seen=new Set(),messages=d.messages.map(m=>{
    if(!m||typeof m.id!=='string'||!hex.test(m.id)||seen.has(m.id)||!['me','buddy'].includes(m.role)||
       typeof m.text!=='string'||!m.text.trim()||typeof m.at!=='string'||!Number.isFinite(Date.parse(m.at)))throw bad();
    seen.add(m.id);
    return {id:'home-'+m.id,role:m.role,epoch:0,state:'done',at:m.at,text:m.text};
  });
  return {version,revision:d.revision,messages,more:d.more===true,busy:typeof d.busy==='boolean'?d.busy:null};
}

function delay(ms,signal) {
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(stopped());
    const abort=()=>{clearTimeout(timer);reject(stopped());};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
    signal.addEventListener('abort',abort,{once:true});
  });
}
// 空闲聊天原本每 20 秒轮询一次。首次进入先限次查这一份结果，无需整页重读。
export async function readBuddyHome({who,grant,version,revision,signal,refresh=false}) {
  if(signal?.aborted)throw stopped();
  if(!['aya','erha'].includes(who)||!grant||!hex.test(version)||!hex.test(revision)||!globalThis.crypto?.subtle)throw bad();
  let item=sessions.get(who);
  if(item?.version!==version||item.grant!==grant||item.observed!==revision||item.cancel?.signal.aborted) {
    item?.cancel?.abort();
    item={version,grant,observed:revision,at:0};
    sessions.set(who,item);
  }
  const now=Date.now();
  if(item.running)return null;
  if(!item.id&&(now-item.at<3500||!refresh&&item.revision===revision))return null;
  if(item.id&&(item.requested!==revision||now-item.at>40000)) {item.id=null;item.keyPair=null;}
  item.running=true;
  const controller=new AbortController(),stop=()=>controller.abort();
  const timer=setTimeout(stop,19000);
  item.cancel=controller;
  signal?.addEventListener('abort',stop,{once:true});
  try {
    let body;
    if(!item.id) {
      item.at=now;
      const keyPair=await crypto.subtle.generateKey(curve,false,['deriveKey']);
      const key=encode(await crypto.subtle.exportKey('raw',keyPair.publicKey));
      guard(who,item,signal);
      item.keyPair=keyPair;item.requested=revision;
      item.id=crypto.randomUUID();
      body={op:'start',id:item.id,key,version,revision};
    } else body={op:'read',id:item.id,version,revision};
    const call=payload=>apiNetwork('/buddy/chat/'+who+'/home',{method:'POST',body:payload,silent:true,cache:'no-store',
      headers:{'X-Public-Business':'1','X-Buddy-Chat':'1','X-Buddy-Grant':grant},signal:controller.signal,rejectAuthHeaders:true});
    let data=await call(body);
    guard(who,item,signal);
    for(const ms of [950,1650,2450,4100,4200]) {
      if(data?.id!==item.id)throw bad();
      if(data.pending!==true)break;
      await delay(ms,controller.signal);
      guard(who,item,signal);
      data=await call({op:'read',id:item.id,version,revision});
      guard(who,item,signal);
    }
    if(data?.id!==item.id)throw bad();
    if(data.pending===true)return null;
    let opened;
    try {opened=await openBox(item,who,data.box);} catch {throw bad();}
    guard(who,item,signal);
    if(opened.revision!==revision)throw Object.assign(bad(),{code:'HOME_CHANGED'});
    item.revision=opened.revision;item.at=now;item.id=null;item.keyPair=null;
    return opened;
  } catch(error) {
    item.id=null;item.keyPair=null;item.at=now;
    if(signal?.aborted||sessions.get(who)!==item)throw stopped();
    if(controller.signal.aborted)throw bad();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',stop);
    item.running=false;
    item.cancel=null;
  }
}

// 现有接口没有对单一主聊天生效的写操作。不能拿全局默认或直连对话的设置代替。
export async function changeBuddyHome() {
  throw Object.assign(new Error('请在 Orca 打开这位助手的主聊天，点输入框旁的模型和强度。改好后这里会同步。'),{code:'HOME_READ_ONLY'});
}
