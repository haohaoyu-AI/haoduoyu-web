import {createHash} from 'node:crypto';
import {roots,driveId,audioName,safePath,diaryPath,recordingFolder,validDate,weekday} from '../shared/drive-archive.mjs';

const textFiles=new Set(['语音转文字.md','AI整理.md','本条说明.md']);
const hash=(data,algo='sha256')=>createHash(algo).update(data).digest('hex');
const md5=file=>file.Hashes?.md5?.toLowerCase();
const pad=n=>n.padStart(2,'0');

function diaryFields(path,body) {
  const name=path.split('/').at(-1).slice(0,-3);
  const yearDir=/^(?:20)?(\d\d)年日记\//.exec(path);
  const year=yearDir?'20'+yearDir[1]:null;
  const ymd=/^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(name)
    ??/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})(?=\s|$)/.exec(name);
  const md=year&&(/^(\d{1,2})月(\d{1,2})日/.exec(name)??/^(\d{1,2})\.(\d{1,2})(?=\s|$)/.exec(name));
  const match=ymd??md;
  let date=match?[ymd?.[1]??year,pad(match.at(-2)),pad(match.at(-1))].join('-'):null;
  let title=name.slice(match?.[0].length??0).trim();
  const day=match&&/^(?:星期|周)?([一二三四五六日天])(?=\s|$)/.exec(title);
  if(day)title=title.slice(day[0].length).trim();
  const score=match&&/(?:^|\s)((?:[0-9](?:\.\d)?|10(?:\.0)?)|[？?])分?$/.exec(title);
  if(score)title=title.slice(0,score.index).trimEnd();
  if(!validDate(date)||path.split('/').includes('日期待核'))date=null;
  return {kind:'diary',body,date,weekday:day?'星期'+day[1]:weekday(date),title,
    score:score&&!/[？?]/.test(score[1])?Number(score[1]):null};
}

// 只隔离已下载且摘要一致的说明内容。读取、传输和版本错误必须中止同步。
export class DescriptionError extends Error {}
function description(text) {
  if(!text)return {};
  const json=/```json\s*([\s\S]*?)```/i.exec(text)?.[1]??text.trim();
  if(!json.startsWith('{'))return {};
  try{return JSON.parse(json);}
  catch(error){
    if(error instanceof SyntaxError)throw new DescriptionError('归档说明格式不完整');
    throw error;
  }
}

// 网站搬运用 note_id。桌面直存同时写十进制 note_id 和上报网站的 recording_id。
// 旧说明和其他来源没有确证时不猜，交由网站留待核对。
function siteRecording(info,category) {
  const {source,mode,note_id,recording_id}=info;
  const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
  if(!['app','web','desktop'].includes(source)||!['diary','long','note'].includes(mode)||
    info.classification!==category||category!==(mode==='long'?'02-长录音':'01-语音速记')||
    info.note_type!==(mode==='long'?'local_audio':mode==='note'?'note_audio':'audio'))return;
  if(recording_id!==undefined) {
    if(source!=='desktop'||!uuid(recording_id)||BigInt('0x'+recording_id.replaceAll('-','')).toString()!==note_id)
      throw new DescriptionError('桌面归档的两个录音编号不一致，请先核对');
    return {id:recording_id,source,mode};
  }
  if(uuid(note_id)&&mode!=='note')return {id:note_id,source,mode};
}

async function recordingFields(source,path,files,load) {
  const text={};
  const audio=[];
  for(const file of files) {
    if(audioName.test(file.Name))audio.push(file);
    else text[file.Name]=await load(file);
  }
  const info=description(text['本条说明.md']);
  const parts=path.split('/'),name=parts.at(-1);
  const dated=/^(\d{4}-\d\d-\d\d)(?:_|\s|$)/.exec(name);
  // 归档日期可能早于上传日期，永远不用 created_at、修改时间或月份补日。
  const candidate=info.business_day||dated?.[1];
  const date=!parts.includes('日期待核')&&validDate(candidate)?candidate:null;
  const title=typeof info.title==='string'&&info.title.trim()?info.title:
    name.slice(dated?.[0].length??0).replace(/_\d{6}$/,'');
  const duration=Number.isSafeInteger(info.duration_ms)&&info.duration_ms>=0?info.duration_ms:null;
  const site=source==='haoduoyu'?siteRecording(info,parts[0]):undefined;
  return {kind:'recording',date,title,category:parts[0],duration_ms:duration,...(site?{site_recording:site}:{}),
    transcript:text['语音转文字.md']??null,organized:text['AI整理.md']??null,
    audio:audio.map(file=>({id:file.ID,name:file.Name,md5:md5(file)}))};
}

// 先查文字、再量时长，待确认的录音不下载原声。
export async function measureDuration(files,probe) {
  let total=null;
  for(const file of files) {
    if(!audioName.test(file.Name))continue;
    const ms=await probe(file);
    if(ms===null)return null;
    total=(total??0)+ms;
  }
  return total;
}

// 只处理目标层的文件，跳过清单、图片、旧版本和快捷方式。根目录允许有同名的无关文件。
export function inventory(source,rows,includeReflections=false) {
  const diary=source==='obsidian',folders=new Map(),groups=new Map(),seen=new Set();
  for(const file of rows) {
    const path=file.Path,folder=path.slice(0,path.lastIndexOf('/'));
    if(path.split('/').includes('versions'))continue;
    if(diary) {
      if(file.IsDir||!diaryPath(path,includeReflections))continue;
    } else if(file.IsDir) {
      if(!recordingFolder(path))continue;
    } else if(!recordingFolder(folder)||!(textFiles.has(file.Name)||audioName.test(file.Name)))continue;
    if(!safePath(path)||path.split('/').at(-1)!==file.Name||seen.has(path)||!file.ID||!driveId.test(file.ID))
      throw new Error('归档路径重复或编号异常');
    seen.add(path);
    if(file.IsDir){folders.set(path,file.ID);continue;}
    if(!/^[a-f0-9]{32}$/.test(md5(file)))throw new Error('文件缺少 MD5，无法核对原文');
    const key=diary?path:folder;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(file);
  }
  const items=[];
  for(const [path,files] of groups) {
    files.sort((a,b)=>a.Name.localeCompare(b.Name,'en',{numeric:true}));
    const id=diary?files[0].ID:folders.get(path);
    if(!id)throw new Error('录音目录没有编号');
    const fingerprint=hash(JSON.stringify([diary?2:1,source,path,files.map(f=>[f.Name,f.ID,md5(f)])]));
    items.push({source,path,id,files,fingerprint});
  }
  return items;
}

export function verifyBytes(file,bytes) {
  if(bytes.length!==file.Size||hash(bytes,'md5')!==md5(file))throw new Error('文件已变化，请重新扫描');
}
export async function materialize(entry,previous,read) {
  const {source,path,id,files,fingerprint}=entry;
  async function load(file) {
    const bytes=await read(file);
    verifyBytes(file,bytes);
    try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
    catch(error){
      if(file.Name==='本条说明.md'&&error.code==='ERR_ENCODING_INVALID_ENCODED_DATA')throw new DescriptionError('归档说明编码无效');
      throw error;
    }
  }
  const fields=source==='obsidian'?diaryFields(path,await load(files[0])):
    await recordingFields(source,path,files,load);
  return {id,source,drive_path:roots[source]+'/'+path,previous,fingerprint,...fields};
}
