// 长录音的标签。和 AI 整理的进度一样放在审计表里，一条录音一行，不加表；标签不进录音正文，也不改录音版本。
import {bodyFor,fail} from './security.mjs';
import {storeFor} from './storage.mjs';

const prefix='recording-labels:',uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,archived=/^archive:[\w-]{1,180}$/;
export const LABEL_MAX=12,LABELS_PER_RECORDING=6;
export const recordingLabelsId=id=>prefix+id;
const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const invalid=message=>fail(400,'VALIDATION_ERROR',message);
function clean(labels) {
  if(!Array.isArray(labels))throw invalid('标签无效');
  const names=[...new Set(labels.map(name=>typeof name==='string'?name.trim():''))];
  if(names.length>LABELS_PER_RECORDING)throw invalid('一条录音最多 '+LABELS_PER_RECORDING+' 个标签');
  if(names.some(name=>!name||[...name].length>LABEL_MAX||!name.isWellFormed()||/[\x00-\x1F\x7F]/.test(name)))throw invalid('标签最多 '+LABEL_MAX+' 个字');
  return names;
}
/** GET 列出全部贴过的；PUT {id,labels} 整份换掉这一条的标签，空的就是都撕掉。write 是录音库自己的写法，会再核对一遍身份。 */
export async function handleRecordingLabels(db,request,owner,write) {
  if(new URL(request.url).search)throw invalid('不接受查询参数');
  if(request.method==='GET') {
    const rows=await storeFor(db).all("SELECT entity_id,detail_json FROM audit WHERE id>='recording-labels:' AND id<'recording-labels;'"),items={};
    for(const row of rows)try{const saved=JSON.parse(row.detail_json);if(saved.owner===owner)items[row.entity_id]=clean(saved.labels);}catch{/* 看不懂的这一条当没贴过 */}
    return json({items});
  }
  if(request.method!=='PUT')throw fail(404,'NOT_FOUND','录音接口不存在');
  const input=await bodyFor(request);
  if(!input||typeof input!=='object'||Object.keys(input).some(key=>!['id','labels'].includes(key))||typeof input.id!=='string'||
    !uuid.test(input.id)&&!archived.test(input.id))throw invalid('请求字段无效');
  const labels=clean(input.labels),{id}=input;
  await write(async store=>{
    if(uuid.test(id)) {
      const row=await store.get('SELECT mode,deleted_at FROM matrix_recordings WHERE id=? AND user_id=?',id,owner);
      if(!row||row.deleted_at)throw fail(404,'NOT_FOUND','没有这条录音');
      if(row.mode!=='long')throw invalid('只有长录音能贴标签');
    }
    if(labels.length)store.queue(`INSERT INTO audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,created_at=excluded.created_at`,
      recordingLabelsId(id),'recording-labels','recording.labels',id,JSON.stringify({owner,labels}),new Date().toISOString());
    else store.queue('DELETE FROM audit WHERE id=?',recordingLabelsId(id));
  });
  return json({id,labels});
}
