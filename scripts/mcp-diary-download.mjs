// 私有客户端。凭证只从标准输入读取，不接受清单自报的网址，不重定向，不覆盖文件。
import {createHash} from 'node:crypto';
import {mkdir,open,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {audioName} from '../shared/drive-archive.mjs';

const endpoint='https://haoduoyu.xyz/mcp/diary-audio';
const ensure=value=>{if(!value)throw Error('下载未通过核验');};
export async function download(plan,directory,send=fetch){
  const {ticket,chunk_bytes:chunk}=plan.download;
  ensure(typeof ticket==='string'&&/^[\w.-]{100,350}$/.test(ticket)&&chunk===524288&&
    Array.isArray(plan.parts)&&plan.parts.length>0&&plan.parts.length<=100);
  await mkdir(directory,{mode:0o700});
  let requests=0,bytes=0;
  for(const [index,part] of plan.parts.entries()){
    ensure(part.seq===index+1&&typeof part.name==='string'&&audioName.test(part.name)&&/^[0-9a-f]{64}$/.test(part.sha256));
    const file=await open(resolve(directory,part.name),'wx',0o600);
    const hash=createHash('sha256');
    let offset=0,total=part.bytes;
    try{
      do{
        const response=await send(endpoint,{headers:{Authorization:'Bearer '+ticket,'X-Audio-Segment':String(part.seq),
          Range:'bytes='+offset+'-'},redirect:'error',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(30000)});
        requests++;
        ensure(response.status===206);
        const range=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range'));
        ensure(range&&Number(range[1])===offset);
        total??=Number(range[3]);
        ensure(Number.isSafeInteger(total)&&total===Number(range[3])&&Number(range[2])===Math.min(total,offset+chunk)-1);
        const data=Buffer.from(await response.arrayBuffer());
        ensure(data.length>0&&data.length===Math.min(total-offset,chunk));
        await file.writeFile(data);
        hash.update(data);offset+=data.length;bytes+=data.length;
      }while(offset<total);
      ensure(hash.digest('hex')===part.sha256);
    }finally{await file.close();}
  }
  if(plan.storage==='buffer')await writeFile(resolve(directory,'本条说明.md'),plan.sidecar,{flag:'wx',mode:0o600});
  return {verified:true,segments:plan.parts.length,requests,bytes};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const chunks=[];
    for await(const data of process.stdin)chunks.push(data);
    const plan=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    console.log(JSON.stringify(await download(plan,process.argv[2])));
  }catch{
    console.error('未完成，请勿上传残缺文件。核对授权、有效期和文件后改用新的私有目录。');
    process.exitCode=1;
  }
}
