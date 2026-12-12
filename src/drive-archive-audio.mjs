import {fail} from './security.mjs';
import {audioName,driveId,roots,recordingFolder} from '../shared/drive-archive.mjs';

const folderType='application/vnd.google-apps.folder';
const types={mp3:'audio/mpeg',m4a:'audio/mp4',mp4:'audio/mp4',webm:'audio/webm',ogg:'audio/ogg',
  opus:'audio/ogg',wav:'audio/wav',aac:'audio/aac'};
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
    if(!location||init.method==='POST'&&![307,308].includes(response.status))throw unavailable();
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

async function readToken(config,send) {
  const {client_id,client_secret,refresh_token}=config;
  const response=await googleRequest(send,'https://oauth2.googleapis.com/token',{
    method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'refresh_token',client_id,client_secret,refresh_token}).toString(),
  });
  if(!response.ok)throw unavailable();
  const token=await response.json();
  if(!token.access_token)throw unavailable();
  return 'Bearer '+token.access_token;
}

// 只跟随 Drive 返回的父目录，逐层核对名字和指定的根目录 ID，拒绝快捷方式和移走的文件。
export async function playArchiveAudio(request,env,row,file,send=fetch) {
  let config;
  try {config=JSON.parse(env.DRIVE_ARCHIVE_AUDIO);} catch {}
  const rootId=config?.[row.source];
  if(!config?.client_id||!config.client_secret||!config.refresh_token||!rootId||!driveId.test(rootId))
    throw unavailable();
  const relative=row.drive_path.slice(roots[row.source].length+1);
  const type=types[audioName.exec(file.name)?.[1].toLowerCase()];
  if(!type||!driveId.test(file.id)||!recordingFolder(relative))throw missing();
  const range=request.headers.get('Range');
  if(range!==null&&!/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range))
    throw fail(416,'INVALID_RANGE','请选择单段原声');
  const authorization=await readToken(config,send);
  const names=[file.name,...relative.split('/').reverse()];
  let id=file.id;
  for(const [i,name] of names.entries()) {
    const meta=await googleRequest(send,fileUrl(id)+'?fields=name,parents,trashed,mimeType',{headers:{authorization}});
    if(meta.status===404)throw missing();
    if(!meta.ok)throw unavailable();
    const info=await meta.json();
    if(info.trashed||info.name!==name||info.parents?.length!==1||!driveId.test(info.parents[0]))throw missing();
    if(i===0) {
      // WebM、MP4 容器可能被 Drive 标成视频，二进制上传也可能保留通用类型。
      const mime=info.mimeType;
      const compatible=mime?.startsWith('audio/')||mime==='application/octet-stream'||
        type==='audio/webm'&&mime==='video/webm'||type==='audio/mp4'&&mime==='video/mp4'||
        type==='audio/ogg'&&mime==='application/ogg';
      if(info.parents[0]!==row.id||!compatible)throw missing();
    } else if(info.mimeType!==folderType)throw missing();
    id=info.parents[0];
  }
  if(id!==rootId)throw missing();
  const response=await googleRequest(send,fileUrl(file.id)+'?alt=media',{
    headers:{authorization,...(range?{Range:range}:{})},
  },true);
  if(response.status===404)throw missing();
  if(![200,206,416].includes(response.status))throw unavailable();
  const headers=new Headers({'Content-Type':type,'Accept-Ranges':'bytes','Cache-Control':'private, no-store'});
  const contentRange=response.headers.get('Content-Range');
  if(contentRange)headers.set('Content-Range',contentRange);
  if(response.status===416)return new Response(null,{status:416,headers});
  if(response.headers.has('Content-Length'))headers.set('Content-Length',response.headers.get('Content-Length'));
  return new Response(response.body,{status:response.status,headers});
}
