// 在能直接调用 MCP 的私有客户端中，逐块取一条录音。不要把令牌、音频或返回体输出到终端。
// 命令行模式只从私有标准输入接收 JSON，输出目录必须尚不存在，不下载到仓库。
import {createHash} from 'node:crypto';
import {mkdir,open,realpath} from 'node:fs/promises';
import {basename,dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const check=condition=>{if(!condition)throw Error('原声未通过核验');};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const types={'audio/mpeg':'mp3','audio/mp4':'m4a','audio/webm':'webm','audio/wav':'wav','audio/ogg':'ogg',
  'audio/aac':'aac','audio/amr':'amr','audio/flac':'flac'};
export async function getRecordingAudio({kind,id},directory,call){
  check(['site','history','dedao'].includes(kind)&&typeof id==='string'&&/^[a-zA-Z0-9_-]{1,180}$/.test(id));
  const plan=await call({kind,id});
  const {audio_hash,chunk_bytes,segments}=plan;
  check(plan.id===id&&plan.kind===kind&&plan.partial===false&&/^[0-9a-f]{64}$/.test(audio_hash)&&chunk_bytes===524288&&
    Array.isArray(segments)&&segments.length>0&&segments.length<=100);
  // 目标父目录也按实际位置核对，拒绝经符号链接落进代码目录。
  const dest=resolve(await realpath(dirname(resolve(directory))),basename(resolve(directory)));
  const rel=relative(fileURLToPath(new URL('../',import.meta.url)),dest);
  check(!isAbsolute(rel)&&rel.startsWith('..'+sep));
  await mkdir(dest,{mode:0o700});
  for(const [i,part] of segments.entries()){
    const segment=i+1;
    check(part.segment===segment);
    let offset=0,total=part.bytes,mime,file;
    const hash=createHash('sha256');
    try {
      do {
        const response=await call({kind,id,audio_hash,segment,offset});
        total??=response.total;mime??=response.mime;
        check(response.id===id&&response.kind===kind&&response.segment===segment&&response.audio_hash===audio_hash&&
          response.offset===offset&&response.total===total&&Number.isSafeInteger(total)&&total>offset&&response.mime===mime&&
          response.sha256===part.sha256&&typeof response.base64==='string');
        const bytes=Buffer.from(response.base64,'base64');
        check(bytes.length===Math.min(chunk_bytes,total-offset)&&sha(bytes)===response.chunk_sha256);
        offset+=bytes.length;
        check(response.next===(offset===total?null:offset));
        const ext=Object.hasOwn(types,mime)?types[mime]:'bin';
        file??=await open(resolve(dest,'segment-'+segment+'.'+ext),'wx',0o600);
        await file.writeFile(bytes);
        hash.update(bytes);
      }while(offset<total);
      if(part.sha256!==null)check(hash.digest('hex')===part.sha256);
    }finally{await file?.close();}
  }
  return {segments:segments.length,complete:true,all_source_hashes:segments.every(part=>Boolean(part.sha256))};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const chunks=[];
    for await(const data of process.stdin)chunks.push(data);
    const {token,kind,id}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    check(typeof token==='string'&&/^hdy_[a-f0-9]{64}$/.test(token));
    const call=async args=>{
      const response=await fetch('https://haoduoyu.xyz/mcp',{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
        signal:AbortSignal.timeout(60000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'read_recording_audio',arguments:args}})});
      check(response.ok);
      const {result}=await response.json();
      check(!result.isError);
      return JSON.parse(result.content[0].text);
    };
    console.log(JSON.stringify(await getRecordingAudio({kind,id},process.argv[2],call)));
  }catch{
    console.error('未完成。不要使用残缺文件，请核对授权并改用新的私人目录。');
    process.exitCode=1;
  }
}
