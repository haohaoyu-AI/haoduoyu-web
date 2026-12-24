// 长录音的标签。和 AI 整理的进度一样放在审计表里，一条录音一行，不加表；标签不进录音正文，也不改录音版本。
import {bodyFor,fail} from './security.mjs';
import {storeFor} from './storage.mjs';
import {liveRecordings,recordingOfFolder,visibleRecordingFolders} from './recording-links.mjs';

const prefix='recording-labels:',uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,archived=/^archive:[\w-]{1,180}$/;
export const LABEL_MAX=12,LABELS_PER_RECORDING=6;
export const recordingLabelsId=id=>prefix+id;
const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const invalid=message=>fail(400,'VALIDATION_ERROR',message);
const originOf=saved=>saved?.origin==='import'?'import':null;
function clean(labels) {
  if(!Array.isArray(labels))throw invalid('标签无效');
  const names=[...new Set(labels.map(name=>typeof name==='string'?name.trim():''))];
  if(names.length>LABELS_PER_RECORDING)throw invalid('一条录音最多 '+LABELS_PER_RECORDING+' 个标签');
  if(names.some(name=>!name||[...name].length>LABEL_MAX||!name.isWellFormed()||/[\x00-\x1F\x7F]/.test(name)))throw invalid('标签最多 '+LABEL_MAX+' 个字');
  return names;
}
/** 全部贴过的：{编号:[标签]}。删掉的录音先不列（那一行留着，找回来标签还在）。
 * 存进 Drive 满 30 天的录音，录音库按归档编号显示，所以同一份标签也挂在 archive:<目录> 下面。
 * origins 是同一行里记的来源（现在只有「导入」）：登记那条录音时写下，之后不改；没记的就是不知道，不猜。 */
async function allLabels(store,owner,env) {
  const items={},origins={};
  for(const row of await store.all("SELECT entity_id,detail_json FROM audit WHERE id>='recording-labels:' AND id<'recording-labels;'"))
    try{
      const saved=JSON.parse(row.detail_json);
      if(saved.owner!==owner)continue;
      const labels=clean(saved.labels),origin=originOf(saved);
      if(labels.length)items[row.entity_id]=labels;
      if(origin)origins[row.entity_id]=origin;
    }catch{/* 看不懂的这一条当没贴过 */}
  const site=[...new Set([...Object.keys(items),...Object.keys(origins)])].filter(id=>uuid.test(id));
  const live=site.length?await liveRecordings(store,owner,site):[],kept=new Set(live.map(row=>row.id));
  for(const id of site)if(!kept.has(id)){delete items[id];delete origins[id];}
  for(let at=0;at<live.length;at+=500)
    for(const [id,folder] of await visibleRecordingFolders(store,owner,live.slice(at,at+500),env)) {
      if(items[id])items['archive:'+folder]=items[id];
      if(origins[id])origins['archive:'+folder]=origins[id];
    }
  return {items,origins};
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
  if(request.method==='GET')return json(await allLabels(storeFor(db),owner,env));
  if(request.method!=='PUT')throw fail(404,'NOT_FOUND','录音接口不存在');
  const input=await bodyFor(request);
  if(!input||typeof input!=='object'||Object.keys(input).some(key=>!['id','labels'].includes(key))||typeof input.id!=='string'||
    !uuid.test(input.id)&&!archived.test(input.id))throw invalid('请求字段无效');
  const labels=clean(input.labels),{id}=input;
  await write(async store=>{
    const site=uuid.test(id),row=site?(await liveRecordings(store,owner,[id]))[0]:await recordingOfFolder(store,owner,id.slice('archive:'.length),env);
    if(site&&!row)throw fail(404,'NOT_FOUND','没有这条录音');
    if(row&&row.mode!=='long')throw invalid('只有长录音能贴标签');
    const key=row?.id??id; // 归档那条认得出是哪条站内录音的，记在站内编号下，两处看到的是同一份
    // 同一行里还记着来源：换标签、撕光标签都不动它。
    let origin=null;
    try{const saved=JSON.parse((await store.get('SELECT detail_json FROM audit WHERE id=?',recordingLabelsId(key)))?.detail_json||'null');
      if(saved?.owner===owner)origin=originOf(saved);}catch{/* 看不懂的旧行：照没记过来源处理 */}
    if(labels.length||origin)store.queue(`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at`,
      recordingLabelsId(key),'recording-labels','recording.labels',key,JSON.stringify({owner,labels,...(origin?{origin}:{})}),new Date().toISOString());
    else store.queue('DELETE FROM audit WHERE id=?',recordingLabelsId(key));
  });
  return json({id,labels});
}
