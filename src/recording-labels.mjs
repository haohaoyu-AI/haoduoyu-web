// 长录音的标签。和 AI 整理的进度一样放在审计表里，一条录音一行，不加表；标签不进录音正文，也不改录音版本。
import {bodyFor,digest,fail} from './security.mjs';
import {storeFor} from './storage.mjs';
import {liveRecordings,recordingOfFolder,recordingVisible,visibleRecordingFolders} from './recording-links.mjs';
import {HISTORY_CATEGORY} from '../shared/history-recordings.mjs';

const prefix='recording-labels:';
export const SITE_ID_RE=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const ARCHIVE_ID_RE=/^archive:[\w-]{1,180}$/;
export const HISTORY_ID_RE=/^history:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const LABEL_MAX=12,LABELS_PER_RECORDING=6,DISMISSED_MAX=30;
export const recordingLabelsId=id=>prefix+id;
export const isRecordingLabelId=id=>typeof id==='string'&&(SITE_ID_RE.test(id)||ARCHIVE_ID_RE.test(id)||HISTORY_ID_RE.test(id));
const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const invalid=message=>fail(400,'VALIDATION_ERROR',message);
const originOf=saved=>saved?.origin==='import'?'import':null;

export function cleanLabels(labels,max=LABELS_PER_RECORDING) {
  if(!Array.isArray(labels))throw invalid('标签无效');
  const names=[...new Set(labels.map(name=>typeof name==='string'?name.trim():''))];
  if(names.length>max)throw invalid('一条录音最多 '+max+' 个标签');
  if(names.some(name=>!name||[...name].length>LABEL_MAX||!name.isWellFormed()||/[\x00-\x1F\x7F]/.test(name)))throw invalid('标签最多 '+LABEL_MAX+' 个字');
  return names;
}
export function cleanDismissed(list) {
  if(!Array.isArray(list))return [];
  const out=[];
  for(const item of list) {
    if(typeof item!=='string')continue;
    const name=item.trim();
    if(!name||[...name].length>LABEL_MAX||!name.isWellFormed()||/[\x00-\x1F\x7F]/.test(name))continue;
    if(!out.includes(name))out.push(name);
    if(out.length>=DISMISSED_MAX)break;
  }
  return out;
}
export async function findOwnedHistory(store,owner,historyId) {
  return store.get(`SELECT id,title,date,duration_ms,body,audio_json FROM matrix_drive_archive
    WHERE id=? AND kind='recording' AND source='haoduoyu' AND category=? AND visibility='hidden'
    AND id GLOB 'history:*' AND json_extract(body,'$.owner')=?`,
    historyId,HISTORY_CATEGORY,digest(owner));
}
export async function resolveLabelTarget(store,owner,id,env) {
  if(SITE_ID_RE.test(id)) {
    const row=(await liveRecordings(store,owner,[id]))[0];
    if(!row)throw fail(404,'NOT_FOUND','没有这条录音');
    if(row.mode!=='long')throw invalid('只有长录音能贴标签');
    return {key:row.id,kind:'site',row};
  }
  if(HISTORY_ID_RE.test(id)) {
    const row=await findOwnedHistory(store,owner,id);
    if(!row)throw fail(404,'NOT_FOUND','没有这条录音');
    return {key:id,kind:'history',row};
  }
  if(ARCHIVE_ID_RE.test(id)) {
    const folder=id.slice('archive:'.length);
    const row=await recordingOfFolder(store,owner,folder,env);
    if(row&&row.mode!=='long')throw invalid('只有长录音能贴标签');
    if(!row) {
      const access=recordingVisible('matrix_drive_archive',env);
      const archived=await store.get(`SELECT id,category FROM matrix_drive_archive
        WHERE id=? AND kind='recording' AND visibility='public' AND ${access.where}`,folder,...access.args);
      if(!archived)throw fail(404,'NOT_FOUND','没有这条录音');
      if(archived.category==='01-语音速记'||archived.category===HISTORY_CATEGORY)throw invalid('只有长录音能贴标签');
    }
    return {key:row?.id??id,kind:row?'site':'archive',row,folder};
  }
  throw invalid('请求字段无效');
}
export async function readLabelRow(store,owner,key) {
  try {
    const saved=JSON.parse((await store.get('SELECT detail_json FROM audit WHERE id=?',recordingLabelsId(key)))?.detail_json||'null');
    if(saved?.owner!==owner)return {labels:[],origin:null,dismissed:[]};
    return {
      labels:Array.isArray(saved.labels)?cleanLabels(saved.labels):[],
      origin:originOf(saved),
      dismissed:cleanDismissed(saved.dismissed),
    };
  } catch {
    return {labels:[],origin:null,dismissed:[]};
  }
}
export function queueLabelRow(store,owner,key,{labels,origin,dismissed}) {
  const cleanDis=cleanDismissed(dismissed).filter(name=>!labels.includes(name));
  if(labels.length||origin||cleanDis.length) {
    const payload={owner,labels,...(origin?{origin}:{}),...(cleanDis.length?{dismissed:cleanDis}:{})};
    store.queue(`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at`,
      recordingLabelsId(key),'recording-labels','recording.labels',key,JSON.stringify(payload),new Date().toISOString());
  } else {
    store.queue('DELETE FROM audit WHERE id=?',recordingLabelsId(key));
  }
}

/** 全部贴过的：{编号:[标签]}。删掉的录音先不列（那一行留着，找回来标签还在）。
 * 存进 Drive 满 30 天的录音，录音库按归档编号显示，所以同一份标签也挂在 archive:<目录> 下面。
 * origins 是同一行里记的来源（现在只有「导入」）：登记那条录音时写下，之后不改；没记的就是不知道，不猜。 */
export async function allLabels(store,owner,env) {
  const items={},origins={},dismissed={};
  for(const row of await store.all("SELECT entity_id,detail_json FROM audit WHERE id>='recording-labels:' AND id<'recording-labels;'"))
    try{
      const saved=JSON.parse(row.detail_json);
      if(saved.owner!==owner)continue;
      const labels=cleanLabels(saved.labels),origin=originOf(saved),dis=cleanDismissed(saved.dismissed);
      if(labels.length)items[row.entity_id]=labels;
      if(origin)origins[row.entity_id]=origin;
      if(dis.length)dismissed[row.entity_id]=dis;
    }catch{/* 看不懂的这一条当没贴过 */}
  const site=[...new Set([...Object.keys(items),...Object.keys(origins),...Object.keys(dismissed)])].filter(id=>SITE_ID_RE.test(id));
  const live=site.length?await liveRecordings(store,owner,site):[],kept=new Set(live.map(row=>row.id));
  for(const id of site)if(!kept.has(id)){delete items[id];delete origins[id];delete dismissed[id];}
  for(let at=0;at<live.length;at+=500)
    for(const [id,folder] of await visibleRecordingFolders(store,owner,live.slice(at,at+500),env)) {
      if(items[id])items['archive:'+folder]=items[id];
      if(origins[id])origins['archive:'+folder]=origins[id];
      if(dismissed[id])dismissed['archive:'+folder]=dismissed[id];
    }
  return {items,origins,dismissed};
}
/** 导入的长录音：登记时记一笔来源，和标签放在同一行，录音清掉时一起清。
 * 只认登记这一刻带来的标记；别的种类、别的来源带了也不记，更不因此拒收录音。 */
export function markImportedRecording(store,request,owner,input,source,lecture) {
  if(request.headers.get('x-recording-origin')!=='import'||input.mode!=='long'||lecture||!['web','app'].includes(source))return;
  store.queue('INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
    recordingLabelsId(input.id),'recording-labels','recording.labels',input.id,JSON.stringify({owner,labels:[],origin:'import'}),new Date().toISOString());
}
/** GET 列出全部贴过的（items）和记了来源的（origins）；PUT {id,labels} 整份换掉这一条的标签，空的就是都撕掉。write 是录音库自己的写法，会再核对一遍身份。 */
export async function handleRecordingLabels(db,request,env,owner,write) {
  if(new URL(request.url).search)throw invalid('不接受查询参数');
  if(request.method==='GET') {
    const {items,origins}=await allLabels(storeFor(db),owner,env);
    return json({items,origins});
  }
  if(request.method!=='PUT')throw fail(404,'NOT_FOUND','录音接口不存在');
  const input=await bodyFor(request);
  if(!input||typeof input!=='object'||Object.keys(input).some(key=>!['id','labels'].includes(key))||!isRecordingLabelId(input.id))
    throw invalid('请求字段无效');
  const labels=cleanLabels(input.labels),{id}=input;
  await write(async store=>{
    const {key}=await resolveLabelTarget(store,owner,id,env);
    const prior=await readLabelRow(store,owner,key);
    queueLabelRow(store,owner,key,{labels,origin:prior.origin,dismissed:prior.dismissed});
  });
  return json({id,labels});
}
