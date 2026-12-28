import {digest,fail} from './security.mjs';
import {audioName,driveId,roots,recordingFolder} from '../shared/drive-archive.mjs';
import {HISTORY_AUDIO_EXT,HISTORY_CATEGORY,historyAudioFile,historyRecordingFolder} from '../shared/history-recordings.mjs';

// 一次最多给 512 KB，24 kbps 的录音约 3 分钟。播放器会接着要下一块，每一块都重新核对许可，撤下后就要不到了。
export const archiveAudioChunk=512*1024;
const patience=8000; // 等 Google 每个请求的最长时间，毫秒。超过就回「暂时取不到」，页面不会一直转。
const folderType='application/vnd.google-apps.folder';
const types={mp3:'audio/mpeg',m4a:'audio/mp4',mp4:'audio/mp4',webm:'audio/webm',ogg:'audio/ogg',
  opus:'audio/ogg',wav:'audio/wav',aac:'audio/aac'};
const historyTypes={...types,amr:'audio/amr',flac:'audio/flac'};
const audioType=file=>types[audioName.exec(file.name)?.[1].toLowerCase()];
const historyAudioType=file=>historyAudioFile(file?.name)?historyTypes[HISTORY_AUDIO_EXT.exec(file.name)?.[1].toLowerCase()]:undefined;
const compatibleAudio=(mime,type)=>Boolean(type)&&(mime?.startsWith('audio/')||mime==='application/octet-stream'||
      type==='audio/webm'&&mime==='video/webm'||type==='audio/mp4'&&mime==='video/mp4'||
      type==='audio/ogg'&&mime==='application/ogg');
const unavailable=()=>fail(503,'DRIVE_UNAVAILABLE','Google Drive 暂时没给出声音，请稍后再试');
const missing=()=>fail(404,'AUDIO_NOT_FOUND','原声不存在或位置已变更');
const fileUrl=id=>'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id);

// workerd 只支持 manual / follow。媒体跳转只接受 Google 下载地址，跨域时绝不转发授权。
async function googleRequest(send,url,init,media=false,probe) {
  const headers={...init.headers};
  for(let hops=0;hops<=3;hops++) {
    const response=await send(url,{...init,headers,redirect:'manual',cache:'no-store'}).catch(error=>{probe?.lost(error);throw unavailable();});
    if(![301,302,303,307,308].includes(response.status))return response;
    await response.body?.cancel();
    const location=response.headers.get('location');
    if(!location)throw unavailable();
    let next;
    try {next=new URL(location,url);} catch {throw unavailable();}
    if(next.protocol!=='https:'||next.username||next.password||next.port)throw unavailable();
    if(next.origin!==new URL(url).origin) {
      if(!media||!(next.hostname.endsWith('.googleusercontent.com')||next.hostname==='drive.usercontent.google.com'))
        throw unavailable();
      delete headers.authorization;
    }
    url=next.href;
  }
  throw unavailable();
}

const audience='https://oauth2.googleapis.com/token';
const encoded=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const credential=value=>typeof value==='string'&&value.length>0&&!/\s/.test(value);
const validRoot=id=>typeof id==='string'&&driveId.test(id);
const keyBody=value=>value.trim().replace(/^-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----$/g,'').replace(/\s/g,'');

// 每次请求只解析一次。这里只查必填项和格式，取流时才导入私钥、签名或换令牌。
export function audioConfigs(env) {
  const sources=new Map();
  if(!env.DRIVE_ARCHIVE_AUDIO)return sources;
  let config;
  try {config=JSON.parse(env.DRIVE_ARCHIVE_AUDIO);} catch {return sources;}
  if(!config||typeof config!=='object'||Array.isArray(config))return sources;
  const {dedao,haoduoyu,private_key,client_email,client_id,client_secret,refresh_token}=config;
  if(config.type==='service_account') {
    if(refresh_token||client_secret||config.sub||typeof private_key!=='string'||
      !/^MII[A-Za-z0-9+/]+={0,2}$/.test(keyBody(private_key))||
      typeof client_email!=='string'||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(client_email)||
      !validRoot(dedao)||!validRoot(haoduoyu)||dedao===haoduoyu)return sources;
  } else if(private_key||![client_id,client_secret,refresh_token].every(credential))return sources;
  // 兼容按单个来源配置的 OAuth。没有对应根目录的来源不发链接。
  for(const source of ['dedao','haoduoyu'])if(validRoot(config[source]))sources.set(source,config);
  return sources;
}

// 只允许服务账号本人，固定只读范围和收件地址。
async function serviceGrant({client_email,private_key,private_key_id}) {
  const iat=Math.floor(Date.now()/1000);
  const header=encoded({alg:'RS256',typ:'JWT',kid:private_key_id});
  const claims=encoded({iss:client_email,scope:'https://www.googleapis.com/auth/drive.readonly',
    aud:audience,iat,exp:iat+300});
  const unsigned=header+'.'+claims;
  const der=Buffer.from(keyBody(private_key),'base64');
  const algorithm='RSASSA-PKCS1-v1_5';
  const key=await crypto.subtle.importKey('pkcs8',der,{name:algorithm,hash:'SHA-256'},false,['sign']);
  const signature=Buffer.from(await crypto.subtle.sign(algorithm,key,Buffer.from(unsigned))).toString('base64url');
  return {grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:unsigned+'.'+signature};
}

// 短令牌一小时有效，只留在内存里，省得每一块都重新签名换令牌。换了配置就重新换，被拒就作废。不落库，不写日志。
let held=null;
async function readToken(env,config,send,probe,strict=false) {
  probe?.at('token');
  const raw=env.DRIVE_ARCHIVE_AUDIO;
  if(held?.raw===raw&&held.send===send&&held.until>Date.now())return held.value;
  const {client_id,client_secret,refresh_token}=config;
  const grant=config.type==='service_account'?await serviceGrant(config):{grant_type:'refresh_token',client_id,client_secret,refresh_token};
  const response=await send(audience,{
    method:'POST',redirect:'manual',cache:'no-store',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams(grant).toString(),signal:AbortSignal.timeout(patience),
  }).catch(error=>{probe?.lost(error);throw error;});
  if(!response.ok){probe?.seen(response.status);await response.body?.cancel();throw unavailable();}
  const token=strict?await completeDrivePage(response):await response.json();
  if(!credential(token.access_token))throw unavailable();
  const value='Bearer '+token.access_token;
  held=token.expires_in>600?{raw,send,value,until:Date.now()+(Math.min(token.expires_in,3600)-300)*1000}:null;
  return value;
}

// 书房只沿用回听的只读身份，不接受调用方指定账号。目录、主人和文件由书房自己核对。
export async function bookDrive(env,signal,send=fetch) {
  const config=audioConfigs(env).get('haoduoyu');
  if(!config)throw unavailable();
  const authorization=await readToken(env,config,send);
  const get=async(url,media=false,range='')=>{
    const response=await googleRequest(send,url,{headers:{authorization,...(media?{'Accept-Encoding':'identity'}:{}),
      ...(range?{Range:range}:{})},signal},media);
    if(response.status===(range?206:200))return response;
    await response.body?.cancel();
    if(response.status===401)held=null;
    if(response.status===404)throw missing();
    throw unavailable();
  };
  return {root:config.haoduoyu,json:async url=>(await get(url)).json(),media:(url,range)=>get(url,true,range)};
}

// 历史录音阅读只沿用回听的只读身份。调用方负责核实目录、主人、文件名和版本。
export async function historyDriveReader(env,signal,send=fetch) {
  const config=audioConfigs(env).get('haoduoyu');
  if(!config)throw unavailable();
  const authorization=await readToken(env,config,send,undefined,true);
  const get=async(url,media=false)=>{
    const response=await googleRequest(send,url,{headers:{authorization},signal},media);
    if(response.status===200)return response;
    await response.body?.cancel();
    if(response.status===401)held=null;
    if([403,404].includes(response.status))throw missing();
    throw unavailable();
  };
  const fields='id,name,parents,mimeType,trashed,version,owners(permissionId),size,sha256Checksum,capabilities(canDownload)';
  return {
    root:config.haoduoyu,
    async info(id) {
      if(!validRoot(id))throw missing();
      return completeDrivePage(await get(fileUrl(id)+'?fields='+fields));
    },
    async list(q) {
      const params=new URLSearchParams({q:'trashed = false and ('+q+')',pageSize:'100',
        fields:'nextPageToken,incompleteSearch,files('+fields+')'});
      const page=await completeDrivePage(await get('https://www.googleapis.com/drive/v3/files?'+params));
      if(page.nextPageToken||page.incompleteSearch||!Array.isArray(page.files))throw unavailable();
      return page.files;
    },
    async json(file,limit) {
      const size=Number(file.size);
      if(!validRoot(file.id)||!Number.isSafeInteger(size)||size<1||size>limit||
         file.mimeType!=='application/json'||file.capabilities?.canDownload!==true||!hash64(file.sha256Checksum))throw missing();
      const response=await get(fileUrl(file.id)+'?alt=media',true);
      const reader=response.body.getReader(),bytes=new Uint8Array(size);
      let offset=0;
      for(;;) {
        const {value,done}=await reader.read();
        if(done)break;
        if(offset+value.length>size){await reader.cancel();throw missing();}
        bytes.set(value,offset);offset+=value.length;
      }
      if(offset!==size||digest(bytes)!==file.sha256Checksum)throw missing();
      return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    }
  };
}

// 只跟随 Drive 返回的父目录，逐层核对名字和指定的根目录 ID，拒绝快捷方式和移走的文件。
// file.folders 是放行时记下的各层目录编号，只用来同时发出查询，少等几个来回；编号不对或没记，照样按 Drive 的父目录一层层查。
export async function playArchiveAudio(request,env,row,file,send=fetch) {
  const config=audioConfigs(env).get(row.source);
  if(!config)throw unavailable();
  const isHistory=row.source==='haoduoyu'&&row.category===HISTORY_CATEGORY;
  const rootId=config[row.source],folders=file.folders??[];
  // 历史清单的目录编号只用于预取，实际父目录始终以 Drive 的第一次回读为准。
  let home=isHistory?null:folders[0]??row.id;
  // 旧授权方式也须核对，切换身份不能绕过撤回。旧数据缺少放行记录时拒绝。
  const approved=file.approvedSha256;
  if(typeof approved!=='string'||!/^[a-f0-9]{64}$/.test(approved))throw missing();
  const relative=row.drive_path.slice(roots[row.source].length+1);
  const type=isHistory?historyAudioType(file):audioType(file);
  const validFolder=isHistory?historyRecordingFolder(relative):recordingFolder(relative);
  if(!type||!driveId.test(file.id)||!validFolder)throw missing();
  const headers={'Content-Type':type,'Accept-Ranges':'bytes','Cache-Control':'private, no-store'};
  const refuse=size=>new Response(null,{status:416,headers:{...headers,...(size?{'Content-Range':'bytes */'+size}:{})}});
  const range=request.headers.get('Range');
  if(range===null)return refuse(); // 不给整份，也不为它去问 Drive
  const match=/^bytes=(\d{0,16})-(\d{0,16})$/.exec(range);
  if(!match||!match[1]&&!match[2])throw fail(416,'INVALID_RANGE','请选择单段原声');
  const to=match[1]&&match[2]?Number(match[2]):Infinity;
  if(match[1]&&to<Number(match[1]))return refuse();
  const authorization=await readToken(env,config,send).catch(unavailable);
  const stop=new AbortController(),asked=new Map();
  async function ask(url,range) {
    const response=await googleRequest(send,url,{headers:{authorization,...(range?{Range:range}:{})},
      signal:AbortSignal.any([stop.signal,AbortSignal.timeout(patience)])},Boolean(range));
    if(response.ok||response.status===416&&range)return response;
    await response.body?.cancel();
    if(response.status===401)held=null;
    if(response.status===404)throw missing();
    throw unavailable();
  }
  const read=(id,fields)=>ask(fileUrl(id)+'?fields='+fields).then(response=>response.json().catch(()=>{throw unavailable();}));
  function folder(id) {
    if(!asked.has(id)) {
      const job=read(id,'name,parents,trashed,mimeType');
      job.catch(()=>{}); // 先发出去的查询可能用不上，它的失败等用到时再算
      asked.set(id,job);
    }
    return asked.get(id);
  }
  // 文件本身：位置、名字、格式、下载许可和放行时的 SHA-256 都要对上。version 是 Drive 的修订号，文件每动一次就变大，不会退回去。
  async function inspect() {
    const info=await read(file.id,'name,parents,trashed,mimeType,size,version,sha256Checksum,capabilities(canDownload)');
    // WebM、MP4 容器可能被 Drive 标成视频，二进制上传也可能保留通用类型。
    const mime=info.mimeType,size=Number(info.size);
    const compatible=compatibleAudio(mime,type);
    if(isHistory&&home===null) {
      if(info.parents?.length!==1||!driveId.test(info.parents[0]))throw missing();
      home=info.parents[0];
    }
    if(info.trashed!==false||info.name!==file.name||info.parents?.length!==1||info.parents[0]!==home||!compatible||
      info.capabilities?.canDownload!==true||info.sha256Checksum!==approved||!Number.isSafeInteger(size)||size<1||
      typeof info.version!=='string'||!/^\d+$/.test(info.version))throw missing();
    return {size,version:info.version};
  }
  async function bytes(start,end) {
    const response=await ask(fileUrl(file.id)+'?alt=media',`bytes=${start}-${end}`);
    if(response.status!==206){await response.body?.cancel();return null;}
    return {range:response.headers.get('Content-Range'),data:await response.arrayBuffer().catch(()=>{throw unavailable();})};
  }
  try {
    for(const id of [...folders,rootId])folder(id);
    // 先确认现在就是放行的那一版，再取声音，取完再确认一次，两次的修订号也要一样。
    // 只看指纹不够：取的时候换成别的内容、核对前又换回来，指纹看不出来，修订号看得出来。核对完之前一个字节也不发。
    const {size,version}=await inspect();
    const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));
    const end=Math.min(to,size-1,start+archiveAudioChunk-1);
    const part=start<size?await bytes(start,end):null;
    if((await inspect()).version!==version)throw unavailable();
    let id=home;
    for(const name of relative.split('/').reverse()) {
      const info=await folder(id);
      if(info.trashed!==false||info.name!==name||info.mimeType!==folderType||info.parents?.length!==1||!driveId.test(info.parents[0]))throw missing();
      id=info.parents[0];
    }
    const root=await folder(rootId);
    if(id!==rootId||root.trashed!==false||root.mimeType!==folderType||root.name!==roots[row.source])throw missing();
    if(start>=size)return refuse(size);
    const content=`bytes ${start}-${end}/${size}`;
    if(part?.range!==content||part.data.byteLength!==end-start+1)throw unavailable();
    return new Response(part.data,{status:206,headers:{...headers,'Content-Length':String(part.data.byteLength),'Content-Range':content}});
  } finally {stop.abort();}
}

// 固定两个已核实的 Drive 身份（同步和回听），不公开账号或原始权限编号。
// 身份由 Google 返回的 permission.id 决定，不信任显示名、邮箱前缀或调用方参数。
const uploadReaders=new Set([
  '03ff67cfd1eab0b475405caf820d05f153ae868c96783a4282ae9a0c9ca27ab3',
  '87affca56eb2273237481146713e8368f0067f20bcb7d6970e56388a6689b96c',
]);

const permissionTag=id=>digest('diary-upload-reader:'+id);
export function uploadOwner(page,readers=uploadReaders){
  return permissionOwner(page,readers,permissionTag);
}
function permissionOwner(page,readers,tag){
  const permissions=page?.permissions;
  if(page?.nextPageToken||!Array.isArray(permissions)||permissions.length>3)throw missing();
  let owner;
  const seen=new Set();
  for(const p of permissions){
    if(p?.type!=='user'||typeof p.id!=='string'||!p.id||seen.has(p.id)||
       p.deleted||p.pendingOwner||p.expirationTime)throw missing();
    seen.add(p.id);
    const trusted=readers.has(tag(p.id));
    if(p.role==='owner'&&!owner&&!trusted)owner=p.id;
    else if(p.role!=='reader'||!trusted)throw missing();
  }
  if(!owner)throw missing();
  return owner;
}

// 一次性核验和每日接回需要这组字段。每项都锁定对象、位置、版本，文件另锁定长度和两种摘要。
// 直接从 Drive 读到的主人和权限编号只用来交叉比对，完整权限仍逐项核对。
const proofFields=',version,owners(permissionId),permissionIds';
const permissionFields='nextPageToken,permissions(id,type,role,deleted,pendingOwner,expirationTime)';
const hash64=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function objectHash(node,root){
  if(!validRoot(node.id)||typeof node.version!=='string'||!/^\d+$/.test(node.version)||
     node.trashed!==false||node.mimeType!==folderType&&(!hash64(node.sha256Checksum)||
       typeof node.size!=='string'||!/^\d+$/.test(node.size)||!/^[a-f0-9]{32}$/.test(node.md5Checksum)))throw missing();
  return digest(JSON.stringify([node.id,node.name,root?null:node.parents,node.mimeType,node.version,
    node.size,node.sha256Checksum,node.md5Checksum]));
}
function checkedPermissions(page){
  uploadOwner(page);
  // 仅用于独立核验。两项布尔值必须显式为 false。有效期是可选时间戳，携带此字段一律拒绝。
  if(Object.hasOwn(page,'nextPageToken')||page.permissions.some(p=>
    p.deleted!==false||p.pendingOwner!==false||Object.hasOwn(p,'expirationTime')))throw missing();
  return page.permissions.map(p=>({id:permissionTag(p.id),type:p.type,role:p.role,
    deleted:p.deleted,pendingOwner:p.pendingOwner,expirationTime:null}))
    .sort((a,b)=>a.id.localeCompare(b.id,'en'));
}
function verifyPermissions(node,permissions,allowOmittedIds=false){
  const owner=permissionOwner({permissions},uploadReaders,id=>id);
  if(permissions.some(p=>!hash64(p.id)||p.deleted!==false||p.pendingOwner!==false||p.expirationTime!==null||
     Object.keys(p).length!==6)||node.owners?.length!==1||typeof node.owners[0]?.permissionId!=='string'||
     permissionTag(node.owners[0].permissionId)!==owner)throw missing();
  // 东京的逐项名单和网站直接读到的主人已经核过。只免去未返回的编号集合比对。
  if(allowOmittedIds&&!Object.hasOwn(node,'permissionIds'))return owner;
  if(!Array.isArray(node.permissionIds)||
     node.permissionIds.length!==permissions.length||node.permissionIds.some(id=>typeof id!=='string'||!id)||
     JSON.stringify(node.permissionIds.map(permissionTag).sort())!==JSON.stringify(permissions.map(p=>p.id).sort()))throw missing();
  return owner;
}

// 只接受 Drive 标准的单一权限拒读。未知扩展、details、混合原因和部分内容不能作为例外。
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const known=(object,keys)=>plain(object)&&Object.keys(object).every(key=>keys.includes(key));
function explicitDenial(body){
  const error=body?.error,reason=error?.errors?.[0];
  return known(body,['error'])&&known(error,['code','errors','message','status'])&&error.code===403&&
    (!Object.hasOwn(error,'status')||error.status==='PERMISSION_DENIED')&&
    (!Object.hasOwn(error,'message')||typeof error.message==='string')&&
    Array.isArray(error.errors)&&error.errors.length===1&&known(reason,['domain','reason','message'])&&
    (!Object.hasOwn(reason,'message')||typeof reason.message==='string')&&
    reason.domain==='global'&&reason.reason==='insufficientFilePermissions';
}
// JSON.parse 遇到同名字段会保留最后一份。原始对象成员数必须与解析结果相同。
async function strictJSON(response){
  try{
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(await response.arrayBuffer());
    if(raw.length>262144)throw unavailable();
    const parsed=JSON.parse(raw);
    let count=0;
    for(const match of raw.matchAll(/"(?:\\.|[^"\\])*"|:/g))if(match[0]===':')count++;
    const fields=value=>!value||typeof value!=='object'?0:
      (Array.isArray(value)?0:Object.keys(value).length)+Object.values(value).reduce((n,v)=>n+fields(v),0);
    if(fields(parsed)!==count)throw unavailable();
    return parsed;
  }catch{throw unavailable();}
}
export async function completeDrivePage(response){
  if(response.status!==200||response.redirected||response.headers.has('content-range')||
     !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||''))throw unavailable();
  const value=await strictJSON(response);
  if(!plain(value)||['error','errors','code','status','details'].some(k=>Object.hasOwn(value,k)))throw unavailable();
  return value;
}
function strictReader(send,scope){
  return async(url,init)=>{
    scope.signal.throwIfAborted();
    if(++scope.calls>(scope.texts?40:21))throw unavailable();
    const response=await send(url,{...init,redirect:'manual',signal:AbortSignal.any([scope.signal,init.signal])});
    // workerd 只接受 manual / follow。在 googleRequest 判断跳转之前拦下所有 3xx，令牌也一样。
    if(response.status>=300&&response.status<400){
      await response.body?.cancel();
      throw unavailable();
    }
    if(response.redirected||response.headers.has('content-range')||
        (response.status!==200&&response.status!==403))throw unavailable();
    return response;
  };
}

// 绑定时从配置的根向下走。客户端只能确认最后的目录编号，不能指定查询目标或 URL。
// 同名、分页、快捷方式和额外文件均留给人工核对。只看元数据，播放时另行逐块复核。
// probe 是可选的诊断记录本（见 diary-pair-probe.mjs），只告诉它走到哪一步和 Google 回的数字状态，不参与任何判断。
async function uploadFolder(env,path,send,probe,scope) {
  if(scope)send=strictReader(send,scope);
  const config=audioConfigs(env).get('haoduoyu');
  if(!config)throw unavailable();
  const authorization=await readToken(env,config,send,probe,Boolean(scope));
  const ask=async (url,allowDenied=false)=>{
    const response=await googleRequest(send,url,{headers:{authorization},signal:AbortSignal.timeout(patience)},false,probe);
    probe?.seen(response.status);
    if(allowDenied&&response.status===403){
      // 配额、域策略、未知原因的 403 都停。只接纳明确缺少文件权限的拒读，不记录 Google 错误原文。
      if(!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')||
        !explicitDenial(await strictJSON(response).catch(()=>null)))throw fail(503,'PAIR_ACL_UNKNOWN','权限拒读原因不唯一或不明确');
      scope.denied++;
      return deniedList;
    }
    if(scope)return completeDrivePage(response);
    if(!response.ok)throw unavailable();
    return response.json();
  };
  return walkFolder(config.haoduoyu,path,ask,probe,scope?.evidence,undefined,scope?.dailyReplay);
}
const deniedList=Symbol('denied');
async function walkFolder(rootId,path,ask,probe,evidence,collect,dailyReplay) {
  const extra=(evidence||collect)?proofFields:'';
  const replayHadIds=dailyReplay&&evidence?new Map():null;
  const checkReplayFields=(node,hash)=>{
    const owners=Array.isArray(node.owners)&&node.owners.length===1&&
      typeof node.owners[0]?.permissionId==='string'&&!!node.owners[0].permissionId;
    const permissionIds=Array.isArray(node.permissionIds)&&node.permissionIds.length>0&&
      node.permissionIds.every(id=>typeof id==='string'&&!!id);
    // 空值、坏格式、复查时才消失都不能当作从未返回。
    const required=Object.hasOwn(node,'permissionIds')||replayHadIds.get(hash);
    if(!owners||required&&!permissionIds){
      dailyReplay.onMissingFields({owners,permissionIds});
      throw missing();
    }
  };
  const acl=async (node,root=false)=>{
    probe?.at('acl');
    const page=await ask(fileUrl(node.id)+'/permissions?pageSize=100&fields='+permissionFields,Boolean(evidence));
    if(!extra)return uploadOwner(page);
    const hash=objectHash(node,root);
    // 原来的自动接回、助理绑定和上传永远没有 evidence，名单读不出仍拒绝。
    // 专项核验也逐项请求名单。仅当该项明确拒读时才使用专项流程提供的完整名单。
    const live=page===deniedList?null:checkedPermissions(page);
    if(collect)collect.push({hash,permissions:live});
    const permissions=evidence?evidence.get(hash):live;
    if(!permissions||live&&JSON.stringify(live)!==JSON.stringify(permissions))throw missing();
    if(replayHadIds){
      checkReplayFields(node,hash);
      replayHadIds.set(hash,Object.hasOwn(node,'permissionIds'));
    }
    const owner=verifyPermissions(node,permissions,Boolean(replayHadIds));
    evidence?.delete(hash);
    return owner;
  };
  probe?.at('root');
  const readRoot=()=>ask(fileUrl(rootId)+'?fields=name,mimeType,trashed'+extra);
  const root=await readRoot();
  const owner=await acl({...root,id:rootId},true);
  probe?.at('root');
  const parts=path.split('/');
  if(root.name!==roots.haoduoyu||root.trashed!==false||root.mimeType!==folderType||
     parts.shift()!==root.name||parts.length!==3||parts[0]!=='01-语音速记')throw missing();
  const children=async(parent,name)=>{
    probe?.at('list');
    if(!driveId.test(parent))throw missing();
    const q="'"+parent+"' in parents and trashed = false"+(name?" and name = '"+name.replaceAll('\\','\\\\').replaceAll("'","\\'")+"'":'');
    const fields='nextPageToken,incompleteSearch,files(id,name,parents,mimeType,trashed,size,sha256Checksum,md5Checksum,capabilities(canDownload)'+extra+')';
    const result=await ask('https://www.googleapis.com/drive/v3/files?'+new URLSearchParams({q,fields,pageSize:'100',spaces:'drive'}));
    if(extra&&(Object.hasOwn(result,'nextPageToken')||Object.hasOwn(result,'incompleteSearch')&&result.incompleteSearch!==false))throw missing();
    if(result.nextPageToken||result.incompleteSearch||!Array.isArray(result.files)||result.files.some(file=>
      typeof file.id!=='string'||!driveId.test(file.id)||file.trashed!==false||file.parents?.length!==1||file.parents[0]!==parent))throw missing();
    return result.files;
  };
  const folders=[],directories=[];
  let parent=rootId;
  for(const name of parts){
    const matches=await children(parent,name);
    if(matches.length!==1||matches[0].name!==name||matches[0].mimeType!==folderType)throw missing();
    parent=matches[0].id;
    folders.unshift(parent);
    directories.push(matches[0]);
  }
  // 各层目录和目录里每个文件的主人都得是根目录那一位，名单里只许再有登记过的只读身份。
  const sameOwner=async files=>{
    const targets=[...directories.slice().reverse(),...files];
    for(let i=0;i<targets.length;i+=4){
      const owners=await Promise.all(targets.slice(i,i+4).map(node=>acl(node)));
      if(owners.some(id=>id!==owner))throw missing();
    }
    if(extra){
      // 按原父目录再查一次。同名、移走、撤权、换版、改完又改回或中途多出文件，都不能签名或提交。
      const snapshot=(nodes,isRoot=false)=>JSON.stringify(nodes.map(n=>{
        const hash=objectHash(n,isRoot);
        if(replayHadIds?.has(hash))checkReplayFields(n,hash);
        return JSON.stringify([hash,n.owners?.map(p=>p.permissionId),n.permissionIds?.slice().sort(),n.capabilities?.canDownload]);
      }).sort());
      const now=await readRoot();
      if(snapshot([{...root,id:rootId}],true)!==snapshot([{...now,id:rootId}],true))throw missing();
      for(const folder of directories){
        const current=await children(folder.parents[0],folder.name);
        if(snapshot(current)!==snapshot([folder]))throw missing();
      }
      if(snapshot(await children(parent))!==snapshot(files))throw missing();
    }
  };
  return {folder:parent,folders,files:await children(parent),sameOwner};
}
const textTypes=['text/markdown','text/plain','application/octet-stream'];
const matched=(files,part,folders)=>{
  const file=files.find(f=>f.name===part.name);
  if(!file||file.capabilities?.canDownload!==true||file.sha256Checksum!==part.sha256||
     Number(file.size)!==part.bytes||!/^[a-f0-9]{32}$/.test(file.md5Checksum)||
     (part.seq?!compatibleAudio(file.mimeType,audioType(file)):!textTypes.includes(file.mimeType)))throw missing();
  return {id:file.id,name:file.name,md5:file.md5Checksum,folders};
};

export async function verifyDiaryUpload(env,path,folderId,expected,send=fetch) {
  if(!audioConfigs(env).has('haoduoyu')||expected.length>25)throw unavailable();
  const {folder,folders,files,sameOwner}=await uploadFolder(env,path,send);
  if(folder!==folderId)throw missing();
  if(files.length!==expected.length||new Set(files.map(file=>file.id)).size!==files.length)throw missing();
  await sameOwner(files);
  return expected.map(part=>matched(files,part,folders));
}

// 归档服务搬进 Drive 的普通目录：除了原声，还有它自己写的文字和说明（摘要网站算不出来）。
// 目录只按网站自己记的归档路径从根往下找，调用方给不了编号、路径或地址。原声每一段的名字、大小、SHA-256
// 都要等于网站收声时记下的；多出来的只许是下面三种文字文件，各最多一份。子目录、快捷方式、重名和别的文件都留给人工。
const archiveTexts=new Set(['语音转文字.md','AI整理.md','本条说明.md']);
export async function verifyArchivedDiary(env,path,parts,send=fetch,probe,scope) {
  if(!audioConfigs(env).has('haoduoyu')||!parts.length||parts.length>22)throw unavailable();
  if(!scope)return checkArchive(await uploadFolder(env,path,send,probe),parts,probe);
  const cancel=new AbortController();
  scope.signal=AbortSignal.any([scope.signal,cancel.signal]);
  try{
    const result=await checkArchive(await uploadFolder(env,path,send,probe,scope),parts,probe,scope.texts);
    if(scope.evidence.size)throw missing();
    scope.signal.throwIfAborted();
    return result;
  }finally{cancel.abort();}
}

// 供隔离核验端复用。ask 只提供 Google 的只读元数据，不能传入「核对通过」的结论。
export async function inspectArchivedDiary(rootId,path,parts,ask){
  return (await inspectArchiveEvidence(rootId,path,parts,ask)).records;
}
export async function inspectArchiveEvidence(rootId,path,parts,ask){
  if(!validRoot(rootId)||!parts.length||parts.length>22)throw missing();
  const records=[];
  const {folder}=await checkArchive(await walkFolder(rootId,path,ask,null,null,records),parts);
  return {folder,records:records.sort((a,b)=>a.hash.localeCompare(b.hash,'en'))};
}
async function checkArchive({folder,folders,files,sameOwner},parts,probe,expectedTexts){
  probe?.at('check');
  const texts=files.filter(file=>archiveTexts.has(file.name));
  if(expectedTexts&&(texts.length!==expectedTexts.length||expectedTexts.some(t=>!texts.some(f=>
      f.name===t.name&&Number(f.size)===t.bytes&&f.sha256Checksum===t.sha256))))throw missing();
  if(files.length!==parts.length+texts.length||new Set(files.map(file=>file.id)).size!==files.length||
     new Set(files.map(file=>file.name)).size!==files.length||
     texts.some(file=>!textTypes.includes(file.mimeType)||!/^[a-f0-9]{32}$/.test(file.md5Checksum)))throw missing();
  await sameOwner(files);
  probe?.at('check');
  const audio=parts.map(part=>matched(files,part,folders));
  return {folder,audio,files:files.map(file=>({id:file.id,name:file.name,md5:file.md5Checksum}))};
}
