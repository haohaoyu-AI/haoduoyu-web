import {fail} from './security.mjs';
import {audioName,driveId,roots,recordingFolder} from '../shared/drive-archive.mjs';

const folderType='application/vnd.google-apps.folder';
const types={mp3:'audio/mpeg',m4a:'audio/mp4',mp4:'audio/mp4',webm:'audio/webm',ogg:'audio/ogg',
  opus:'audio/ogg',wav:'audio/wav',aac:'audio/aac'};
export const audioType=file=>types[audioName.exec(file.name)?.[1].toLowerCase()];
const unavailable=()=>fail(503,'DRIVE_UNAVAILABLE','暂时无法读取原声');
const missing=()=>fail(404,'AUDIO_NOT_FOUND','原声不存在或位置已变更');
const fileUrl=id=>'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id);

// workerd 只支持 manual / follow。媒体跳转只接受 Google 下载地址，跨域时绝不转发授权。
async function googleRequest(send,url,init,media=false) {
  const headers={...init.headers};
  for(let hops=0;hops<=3;hops++) {
    const response=await send(url,{...init,headers,redirect:'manual'});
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

// 只允许服务账号本人，固定只读范围和收件地址。密钥、断言、短令牌均不做缓存。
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

async function readToken(config,send) {
  const {client_id,client_secret,refresh_token}=config;
  const grant=config.type==='service_account'?await serviceGrant(config):{grant_type:'refresh_token',client_id,client_secret,refresh_token};
  const response=await send(audience,{
    method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams(grant).toString(),
  });
  if(!response.ok){await response.body?.cancel();throw unavailable();}
  const token=await response.json();
  if(!credential(token.access_token))throw unavailable();
  return 'Bearer '+token.access_token;
}

// 只跟随 Drive 返回的父目录，逐层核对名字和指定的根目录 ID，拒绝快捷方式和移走的文件。
export async function playArchiveAudio(request,env,row,file,send=fetch) {
  const config=audioConfigs(env).get(row.source);
  if(!config)throw unavailable();
  const rootId=config[row.source];
  // 旧授权方式也须核对，切换身份不能绕过撤回。旧数据缺少放行记录时拒绝。
  const approved=file.approvedSha256;
  if(typeof approved!=='string'||!/^[a-f0-9]{64}$/.test(approved))throw missing();
  const relative=row.drive_path.slice(roots[row.source].length+1);
  const type=audioType(file);
  if(!type||!driveId.test(file.id)||!recordingFolder(relative))throw missing();
  const range=request.headers.get('Range');
  if(range!==null&&!/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range))
    throw fail(416,'INVALID_RANGE','请选择单段原声');
  const authorization=await readToken(config,send).catch(unavailable);
  const names=[file.name,...relative.split('/').reverse()];
  async function metadata(id) {
    const fields='name,parents,trashed,mimeType'+(id===file.id?',version,sha256Checksum,capabilities(canDownload)':'');
    const meta=await googleRequest(send,fileUrl(id)+'?fields='+fields,{headers:{authorization}});
    if(!meta.ok) {
      await meta.body?.cancel();
      if(meta.status===404)throw missing();
      throw unavailable();
    }
    const info=await meta.json();
    if(info.trashed!==false)throw missing();
    return info;
  }
  let id=file.id,version;
  for(const [i,name] of names.entries()) {
    const info=await metadata(id);
    if(info.name!==name||info.parents?.length!==1||!driveId.test(info.parents[0]))throw missing();
    if(i===0) {
      // WebM、MP4 容器可能被 Drive 标成视频，二进制上传也可能保留通用类型。
      const mime=info.mimeType;
      const compatible=mime?.startsWith('audio/')||mime==='application/octet-stream'||
        type==='audio/webm'&&mime==='video/webm'||type==='audio/mp4'&&mime==='video/mp4'||
        type==='audio/ogg'&&mime==='application/ogg';
      if(info.parents[0]!==row.id||!compatible)throw missing();
      if(!info.version||info.capabilities?.canDownload!==true||info.sha256Checksum!==approved)throw missing();
      version=info.version;
    } else if(info.mimeType!==folderType)throw missing();
    id=info.parents[0];
  }
  if(id!==rootId)throw missing();
  const root=await metadata(rootId);
  if(root.mimeType!==folderType||root.name!==roots[row.source])throw missing();
  const response=await googleRequest(send,fileUrl(file.id)+'?alt=media',{
    headers:{authorization,...(range?{Range:range}:{})},
  },true);
  try {
    if(response.status===404)throw missing();
    if(![200,206,416].includes(response.status))throw unavailable();
    if(response.status!==416) {
      // 收到响应头后复核，防止检查与取流之间换版或撤权。尚未向访客输出字节。
      const latest=await metadata(file.id);
      if(latest.version!==version||latest.name!==file.name||latest.parents?.length!==1||latest.parents[0]!==row.id||
        latest.capabilities?.canDownload!==true||latest.sha256Checksum!==approved)throw missing();
    }
  } catch(error) {
    await response.body?.cancel();
    throw error;
  }
  const headers=new Headers({'Content-Type':type,'Accept-Ranges':'bytes','Cache-Control':'private, no-store'});
  const contentRange=response.headers.get('Content-Range');
  if(contentRange)headers.set('Content-Range',contentRange);
  if(response.status===416)return new Response(null,{status:416,headers});
  if(response.headers.has('Content-Length'))headers.set('Content-Length',response.headers.get('Content-Length'));
  return new Response(response.body,{status:response.status,headers});
}
