import {digest,fail} from './security.mjs';
import {historyDriveReader} from './drive-archive-audio.mjs';
import {driveId,roots,validDate} from '../shared/drive-archive.mjs';
import {HISTORY_CATEGORY} from '../shared/history-recordings.mjs';

export const sourceKey=(owner,id)=>digest(JSON.stringify(['youdao_note',owner,id]));
const activeName='历史录音阅读清单-v1.json',draftName='历史录音阅读清单-v1.预览.json';
const directory='转写与总结',folderType='application/vnd.google-apps.folder';
const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const sourceId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,180}$/.test(id);
const text=value=>typeof value==='string'&&value.trim().length>0;
const title=value=>text(value)&&value.length<=400&&!/[\x00-\x1f\x7f]/.test(value);
const only=(object,keys)=>object&&typeof object==='object'&&Object.keys(object).every(key=>keys.includes(key));
function check(ok) {
  if(!ok)throw fail(404,'RESULT_UNAVAILABLE','这条录音的文字暂时不可用，请刷新列表');
}
function unavailable(){
  return fail(503,'RESULT_RETRY','暂时读不到录音文字，请稍后重试');
}
function oneChild(files,parent,name) {
  const matched=files.filter(file=>file.name===name&&file.parents?.length===1&&file.parents[0]===parent);
  check(matched.length===1);
  return matched[0];
}
function verify(node,owner,folder=false) {
  check(typeof node.id==='string'&&driveId.test(node.id)&&node.trashed===false&&
    node.owners?.length===1&&text(owner)&&node.owners[0].permissionId===owner&&
    node.mimeType===(folder?folderType:'application/json')&&typeof node.version==='string'&&/^\d+$/.test(node.version));
}
async function location(reader,preview) {
  const [root,top]=await Promise.all([reader.info(reader.root),
    reader.list("'"+reader.root+"' in parents and name='"+HISTORY_CATEGORY+"'")]);
  const owner=root.owners?.[0]?.permissionId;
  verify(root,owner,true);
  check(root.id===reader.root&&root.name===roots.haoduoyu);
  const category=oneChild(top,root.id,HISTORY_CATEGORY);
  verify(category,owner,true);
  const files=await reader.list("'"+category.id+"' in parents and (name='"+directory+"' or name='"+activeName+"' or name='"+draftName+"')");
  const folder=oneChild(files,category.id,directory);
  verify(folder,owner,true);
  const indices=files.filter(file=>file.name===activeName||file.name===draftName);
  check(indices.length===1&&(preview||indices[0].name===activeName));
  const index=oneChild(indices,category.id,indices[0].name);
  verify(index,owner);
  check(index.capabilities?.canDownload===true&&hash(index.sha256Checksum));
  return {owner,folder,index,stamp:digest(JSON.stringify([root.id,category.id,folder.id,owner,
    index.id,index.name,index.version,index.sha256Checksum]))};
}

// 文件本身和每一张卡的导入基线分别核实。重复来源或原声拒绝整份，别名绝不当主卡。
export function parseResults(data,owner) {
  check(only(data,['version','source','items','aliases'])&&data.version===1&&data.source==='youdao_note'&&Array.isArray(data.items)&&data.items.length>0&&
    data.items.length<=500&&Array.isArray(data.aliases)&&data.aliases.length<=500);
  const byKey=new Map(),files=new Set(),audio=new Set(),aliases=new Map();
  for(const item of data.items) {
    check(only(item,['id','original','baseline','sha','file','size','checksum','state','suggested'])&&
      sourceId(item.id)&&title(item.original)&&hash(item.baseline));
    const key=sourceKey(owner,item.id);
    check(!byKey.has(key));
    if(item.state==='missing_audio')check(item.sha===null&&!item.file&&!item.suggested);
    else {
      check(hash(item.sha)&&!audio.has(item.sha)&&typeof item.file==='string'&&driveId.test(item.file)&&
        !files.has(item.file)&&hash(item.checksum)&&Number.isSafeInteger(item.size)&&item.size>0&&item.size<=2*1024*1024);
      if(item.state==='ready'){
        const date=title(item.suggested)&&/^(.+)(\d{4})(\d{2})(\d{2})$/u.exec(item.suggested);
        check(date&&date[1].trim()&&validDate(date.slice(2).join('-')));
      } else check(item.state==='needs_review'&&!item.suggested);
      files.add(item.file);
      audio.add(item.sha);
    }
    byKey.set(key,item);
  }
  for(const alias of data.aliases) {
    check(only(alias,['id','target','sha'])&&sourceId(alias.id)&&sourceId(alias.target)&&hash(alias.sha));
    const key=sourceKey(owner,alias.id),target=sourceKey(owner,alias.target);
    check(!byKey.has(key)&&!aliases.has(key)&&byKey.get(target)?.sha===alias.sha);
    aliases.set(key,{target,sha:alias.sha});
  }
  return {byKey,aliases};
}

// 只有轻量目录留在 Worker 内存里。切换主人或 Drive 身份立即失效，失败不沿用旧目录。
// 普通列表有独立超时，预检和单条阅读始终绕过缓存，撤下清单后就不能再读正文。
let held;
export async function historyIndex(env,owner,{preview=false,detail=false,send=fetch}={}) {
  if(!env.DRIVE_ARCHIVE_AUDIO)return null;
  const list=!preview&&!detail,key=digest(JSON.stringify([owner,env.DRIVE_ARCHIVE_AUDIO]));
  if(list&&held?.key===key&&held.send===send&&held.until>Date.now())return held.catalog;
  const stop=new AbortController();
  const signal=detail?AbortSignal.any([stop.signal,AbortSignal.timeout(25000)]):stop.signal;
  let timer;
  const timeout=new Promise((_,reject)=>{
    // fail() 会直接抛错。定时器必须拒绝当前 Promise，让列表能走原题回退。
    timer=setTimeout(()=>{stop.abort();reject(new Error('Drive timeout'));},list?3000:15000);
  });
  async function load() {
    const reader=await historyDriveReader(env,signal,send),where=await location(reader,preview);
    const data=await reader.json(where.index,512*1024);
    const catalog=parseResults(data,owner);
    if(detail)return {catalog,where,reader};
    return {...catalog,preview:where.index.name===draftName,stamp:where.stamp};
  }
  try{
    const catalog=await Promise.race([load(),timeout]);
    if(list)held={key,send,catalog,until:Date.now()+30000};
    else if(held?.catalog?.stamp!==(detail?catalog.where.stamp:catalog.stamp))held=null;
    return catalog;
  }catch(e){
    held=list&&e.status!==404?{key,send,catalog:null,until:Date.now()+5000}:null;
    if(list)return null;
    throw e.status===404?fail(404,'RESULT_UNAVAILABLE','阅读清单暂不可用'):unavailable();
  }finally{clearTimeout(timer);}
}

export function matchResult(catalog,row) {
  const item=catalog?.byKey.get(row.key),file=row.file;
  if(!item||item.baseline!==row.fingerprint)return null;
  if(item.state==='missing_audio')return !file&&row.status==='missing_audio'?item:null;
  return file?.approvedSha256===item.sha&&row.id==='history:'+file.playId&&row.status!=='missing_audio'?item:null;
}

export function resultFields(row) {
  // 只替换与入库原题完全一致的显示文字。手改或来源不明时保留当前题，下载沿用原客户端文件名。
  const {file,item}=row,original=item?.original||row.title;
  const ready=item?.state==='ready';
  return {original_title:original,download_title:row.title,
    title:ready&&row.title===original?item.suggested:row.title,
    result_status:row.status==='missing_audio'?'missing_audio':item?.state||'unavailable',
    detail_id:ready?file.playId:null};
}

export async function resultText({reader,where},item) {
  const name=item.id+'.json';
  async function verifyFile() {
    const list=await reader.list("'"+where.folder.id+"' in parents and name='"+name+"'");
    const file=oneChild(list,where.folder.id,name);
    verify(file,where.owner);
    check(file.id===item.file&&file.sha256Checksum===item.checksum&&Number(file.size)===item.size&&
      file.capabilities?.canDownload===true);
    return file;
  }
  try{
    const file=await verifyFile(),data=await reader.json(file,2*1024*1024);
    check(data?.schema_version===1&&data.source_record?.source==='youdao'&&data.source_record.title===item.original&&
      data.suggested_display_title===item.suggested&&text(data.transcription?.transcript)&&text(data.ai_summary));
    for(const source of [data,data.source_record,data.transcription])
      check(source.source_note_id===item.id&&source.sha256===item.sha);
    const [after,current]=await Promise.all([verifyFile(),location(reader,false)]);
    check(current.stamp===where.stamp&&after.version===file.version);
    return {transcript:data.transcription.transcript,ai_summary:data.ai_summary};
  }catch(e){
    held=null;
    if(e.status===404)check(false);
    throw unavailable();
  }
}
