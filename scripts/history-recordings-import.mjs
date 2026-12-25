import {parseArgs} from 'node:util';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {parseHistoryManifestText} from '../shared/history-recordings.mjs';

const {values:args}=parseArgs({options:{manifest:{type:'string'},validate:{type:'boolean'},preview:{type:'boolean'},
  apply:{type:'boolean'},'confirm-apply':{type:'string'},origin:{type:'string'}}});
if(!args.manifest||[args.validate,args.preview,args.apply].filter(Boolean).length!==1)
  throw Error('请提供 --manifest 文件名，并选择 --validate、--preview 或 --apply');
const raw=await readFile(args.manifest);
const items=parseHistoryManifestText(new TextDecoder('utf-8',{fatal:true}).decode(raw))
  .map(({audio_name,drive_path,...item})=>item);
const checksum=createHash('sha256').update(raw).digest('hex');
console.log('清单条数',items.length,'文件 SHA-256',checksum);
if(!args.validate) {
  const secret=process.env.HISTORY_RECORDINGS_IMPORT_TOKEN;
  if(!secret||secret.length<32||args.origin!=='https://haoduoyu.xyz')throw Error('请核对导入凭证和指定站点');
  async function post(action,ticket) {
    const body=JSON.stringify({items,ticket});
    if(Buffer.byteLength(body)>262144)throw Error('单次超过 256 KiB，请先拆分清单');
    const response=await fetch(args.origin+'/api/v1/history-recordings/import/'+action,{
      method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-History-Import-Version':'1',
        Authorization:'Bearer '+secret},body});
    if(!response.ok)throw Error('导入接口返回 '+response.status+'，请重新预检');
    return (await response.json()).data;
  }
  const preview=await post('preview');
  for(const [index,row] of preview.results.entries())
    console.log(index+1,row.action,row.date_status,row.status,row.review||'');
  if(preview.blocked)throw Error('清单未通过，请处理来源冲突或补齐 Drive 文件编号');
  if(args.apply) {
    if(args['confirm-apply']!==checksum)throw Error('请先预览，获准后用 --confirm-apply 指定确认过的文件 SHA-256');
    let remaining=items.length;
    while(remaining) {
      const batch=await post('apply',preview.ticket);
      console.log('新增',batch.written,'关联',batch.linked,'剩余',batch.remaining);
      if(!Number.isInteger(batch.remaining)||batch.remaining>=remaining)throw Error('未能继续，请重新预检');
      remaining=batch.remaining;
    }
  }
}
