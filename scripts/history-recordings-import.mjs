import {parseArgs} from 'node:util';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {parseHistoryManifestText} from '../shared/history-recordings.mjs';

const {values:args}=parseArgs({options:{manifest:{type:'string'},validate:{type:'boolean'},preview:{type:'boolean'},
  apply:{type:'boolean'},'confirm-apply':{type:'string'},origin:{type:'string'},
  correct:{type:'string'},'confirm-correction':{type:'string'}}});
if(!args.manifest||[args.validate,args.preview,args.apply,args.correct].filter(Boolean).length!==1)
  throw Error('请提供 --manifest 文件名，并选择 --validate、--preview、--apply 或 --correct 序号');
const raw=await readFile(args.manifest);
const items=parseHistoryManifestText(new TextDecoder('utf-8',{fatal:true}).decode(raw))
  .map(({audio_name,drive_path,...item})=>item);
const checksum=createHash('sha256').update(raw).digest('hex');
console.log('清单条数',items.length,'文件 SHA-256',checksum);
if(!args.validate) {
  const secret=process.env.HISTORY_RECORDINGS_IMPORT_TOKEN;
  if(!secret||secret.length<32||args.origin!=='https://haoduoyu.xyz')throw Error('请核对导入凭证和指定站点');
  async function post(action,group,ticket) {
    const body=JSON.stringify({items:group,ticket});
    if(Buffer.byteLength(body)>262144)throw Error('单次超过 256 KiB，请先拆分清单');
    const response=await fetch(args.origin+'/api/v1/history-recordings/import/'+action,{
      method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-History-Import-Version':'1',
        Authorization:'Bearer '+secret},body});
    if(!response.ok)throw Error('导入接口返回 '+response.status+'，请重新预检');
    return (await response.json()).data;
  }

  // 先核整份，任何一组冲突都不启动写入。正式提交仍由服务器按当时可见记录重新去重。
  const groups=[],seen=new Set(),counts={create:0,link:0,changed:0,existing:0,review:0};
  let blocked=false;
  for(let start=0;start<items.length;start+=50) {
    const group=items.slice(start,start+50),preview=await post('preview',group);
    groups.push({group,preview});
    blocked||=preview.blocked;
    for(const [index,row] of preview.results.entries()) {
      const sha=group[index].sha256;
      const action=row.action==='create'&&seen.has(sha)?'link':row.action;
      if(sha&&action==='create')seen.add(sha);
      if(Object.hasOwn(counts,action))counts[action]++;
      if(row.review||row.date_status==='pending')counts.review++;
      console.log(start+index+1,action==='changed'?'有改动':action,row.date_status,row.status,row.review||'',
        row.fields?.join(',')||'',row.reason||'');
    }
  }
  console.log('新增',counts.create,'关联',counts.link,'待核',counts.review,'有改动',counts.changed,'已存在',counts.existing);
  if(blocked)throw Error('清单未通过，请处理来源冲突或补齐 Drive 文件编号');
  if(args.correct) {
    const n=Number(args.correct)-1;
    if(!Number.isSafeInteger(n)||!items[n]||args['confirm-correction']!==checksum)
      throw Error('请单独确认更正序号和整份文件 SHA-256');
    const row=groups[Math.floor(n/50)].preview.results[n%50];
    if(!row.correction)throw Error('该行没有可更正的历史索引，请核对预检结果');
    await post('correct',[items[n]],row.correction);
    console.log('已更正第',n+1,'条');
  }
  if(args.apply) {
    if(args['confirm-apply']!==checksum)throw Error('请先预览，获准后用 --confirm-apply 指定确认过的文件 SHA-256');
    for(const {group,preview} of groups) {
      let remaining=group.length;
      while(remaining) {
        const batch=await post('apply',group,preview.ticket);
        console.log('新增',batch.written,'关联',batch.linked,'本组剩余',batch.remaining);
        if(!Number.isInteger(batch.remaining)||batch.remaining>=remaining)throw Error('未能继续，请重新预检');
        remaining=batch.remaining;
      }
    }
  }
}
