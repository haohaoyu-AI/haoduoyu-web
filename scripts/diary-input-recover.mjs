import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {digest,stable} from '../src/security.mjs';
import {validDate} from '../shared/drive-archive.mjs';

// 只读站长的本地备份。离线取出原文，由本人核对后决定是否重新保存。
export function diaryVersions(file,date) {
  const backup=file?.sha256?file:file?.data;
  if(!validDate(date)||!Array.isArray(backup?.data?.tables?.idempotency)||
    backup.sha256!==digest(JSON.stringify(stable(backup.data))))throw new Error('日期或备份校验失败');
  const found=new Map();
  let owner;
  for(const {actor,key,response_json} of backup.data.tables.idempotency) {
    if(!actor.startsWith('diary-input:')||key!==date&&!key.startsWith('save:'))continue;
    const value=JSON.parse(response_json);
    const row=key===date?value:value.previous;
    if(row?.date!==date)continue;
    if(owner&&owner!==actor||found.has(row.version))throw new Error('同日有多个归属或重复版本');
    owner=actor;
    found.set(row.version,row);
  }
  return [...found.values()].sort((a,b)=>a.version-b.version);
}

async function recover([file,date,version,...extra]) {
  if(!file||!date||extra.length||version!==undefined&&!/^[1-9]\d*$/.test(version))throw new Error('参数无效');
  const rows=diaryVersions(JSON.parse(await readFile(file,'utf8')),date);
  if(!version) {
    console.log(rows.map(({version,updated_at})=>({version,updated_at})));
    return;
  }
  const item=rows.find(row=>row.version===Number(version));
  if(!item)throw new Error('找不到该版');
  const dir=await mkdtemp(join(homedir(),'.haoduoyu-diary-'));
  const path=join(dir,date+'-v'+version+'.txt');
  await writeFile(path,item.text,{mode:0o600,flag:'wx'});
  console.log('已在本机单独保存，请私下核对',path);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {await recover(process.argv.slice(2));}
  catch {
    console.error('无法取回旧稿，请核对本人备份、校验和、日期和版本号。用法：diary-input-recover.mjs 备份文件 YYYY-MM-DD [版本号]');
    process.exitCode=1;
  }
}
