import {execFile} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {roots,batchSize,audioName,archiveRisks,driveId} from '../shared/drive-archive.mjs';
import {inventory,materialize,measureDuration} from './drive-archive-files.mjs';
import {localReview} from './drive-archive-review.mjs';

const run=promisify(execFile);
const remote=source=>'gdrive:'+roots[source];
const maxBody=256*1024;
const encode=items=>JSON.stringify({items});
const approvedHash=fingerprint=>createHash('sha256').update('approved:'+fingerprint).digest('hex');

async function rclone(args) {
  const result=await run('rclone',[...args,'--drive-skip-shortcuts'],{maxBuffer:32*1024*1024});
  return result.stdout;
}

async function scan(source) {
  return JSON.parse(await rclone(['lsjson',remote(source),'--recursive','--fast-list','--hash','--hash-type','md5']));
}

async function localFiles(source,entries,visit) {
  // 每次使用新的本机私有临时目录。rclone 的目标始终是本地目录。
  const dir=await mkdtemp(join(tmpdir(),'drive-archive-'));
  try {
    const paths=entries.flatMap(e=>e.files.filter(f=>!audioName.test(f.Name)).map(f=>f.Path));
    const list=join(dir,'paths'),texts=join(dir,'texts');
    if(paths.length) {
      await writeFile(list,paths.join('\n')+'\n',{mode:0o600});
      await rclone(['copy',remote(source),texts,'--files-from-raw',list,'--fast-list']);
    }
    const read=file=>readFile(join(texts,file.Path));
    const probe=async file=>{
      if(file.Size===0)return null;
      const audio=join(dir,'probe');
      try {
        await rclone(['copyto',remote(source)+'/'+file.Path,audio]);
        const digest=createHash('md5');
        for await(const chunk of createReadStream(audio))digest.update(chunk);
        if(digest.digest('hex')!==file.Hashes.md5.toLowerCase())throw new Error('文件已变化，请重新扫描');
        const {stdout}=await run('ffprobe',['-v','error','-protocol_whitelist','file','-show_entries',
          'format=duration','-of','default=noprint_wrappers=1:nokey=1',audio],{timeout:60000});
        const seconds=Number.parseFloat(stdout);
        return Number.isFinite(seconds)&&seconds>=0?Math.round(seconds*1000):null;
      } finally {await rm(audio,{force:true});}
    };
    await visit(read,probe);
  } finally {await rm(dir,{recursive:true,force:true});}
}

export function apiClient(origin,token,send=fetch) {
  if(!origin||new URL(origin).origin!==origin||!origin.startsWith('https://')||!(token?.length>=32))
    throw new Error('缺少 HTTPS 站点或同步密钥');
  return async (after,body)=>{
    const url=new URL('/api/v1/drive-archive/sync',origin);
    if(after)url.searchParams.set('after',after);
    const response=await send(url,{method:body?'POST':'GET',body,redirect:'error',signal:AbortSignal.timeout(60000),
      headers:{authorization:'Bearer '+token,'content-type':'application/json'}});
    if(!response.ok)throw new Error('同步接口 HTTP '+response.status);
    const {data}=await response.json();
    if(body?!Number.isInteger(data?.written):!Array.isArray(data?.items))throw new Error('归档响应无效');
    return data;
  };
}

export async function synchronize({mode,apply,api,scanSource=scan,stage=localFiles,log=console.log,review,includeReflections=false}) {
  if(!['import','daily','hourly'].includes(mode))throw new Error('请指定 import、daily 或 hourly');
  const previous=new Map(),seen=new Set();
  if(apply||mode!=='import') {
    let after=null;
    do {
      const page=await api(after);
      for(const row of page.items)previous.set(row.id,row);
      after=page.next;
    } while(after);
  }
  // 只有清单完整、文件核对成功后，才能判断旧条目是否已离开同步范围。
  const withheld=new Set();
  for(const source of mode==='hourly'?['haoduoyu']:Object.keys(roots)) {
    const all=inventory(source,await scanSource(source),includeReflections);
    for(const item of all) {
      if(seen.has(item.id))throw new Error('Drive 编号重复');
      seen.add(item.id);
    }
    const pending=[];
    const entries=all.filter(item=>{
      const row=previous.get(item.id);
      if(row?.visibility==='withdrawn')return false;
      if(row?.visibility==='public'&&review?.approved.has(item.fingerprint)&&row.fingerprint===approvedHash(item.fingerprint))
        return false;
      return mode==='import'||row?.visibility==='hidden'||row?.fingerprint!==item.fingerprint;
    });
    const report={source,total:all.length,checked:entries.length,pending:0,missingDuration:0,written:0};
    if(entries.length)await stage(source,entries,async(read,probe)=>{
      let batch=[];
      async function flush() {
        if(apply&&batch.length)report.written+=(await api(null,encode(batch))).written;
        batch=[];
      }
      for(const entry of entries) {
        const item=await materialize(entry,previous.get(entry.id)?.fingerprint??null,read);
        const types=archiveRisks(item);
        if(types.length) {
          if(!review?.approved.has(entry.fingerprint)) {
            pending.push({path:item.drive_path,types,fingerprint:entry.fingerprint});
            withheld.add(entry.id);
            continue;
          }
          // 区分放行版和普通版。以后再同步时复核放行名单，取消放行也能撤下。
          item.approved=true;
          item.fingerprint=approvedHash(entry.fingerprint);
        }
        if(item.duration_ms===null)item.duration_ms=await measureDuration(entry.files,probe);
        if(!item.date)report.pending++;
        if(item.duration_ms===null)report.missingDuration++;
        if(Buffer.byteLength(encode([item]))>maxBody)throw new Error('单条超过 256 KiB，未截断');
        if(batch.length===batchSize||Buffer.byteLength(encode([...batch,item]))>maxBody)await flush();
        batch.push(item);
      }
      await flush();
    });
    if(review)await review.save(source,pending);
    log({...report,review:pending.length});
  }
  // 每小时只补好多鱼录音，全部来源的缺失核对留给 daily。
  const missing=[...previous.keys()].filter(id=>previous.get(id).visibility==='public'&&
    (withheld.has(id)||mode!=='hourly'&&!seen.has(id)));
  if(apply)for(let start=0;start<missing.length;start+=batchSize) {
    const items=missing.slice(start,start+batchSize).map(id=>({id,previous:previous.get(id).fingerprint}));
    await api(null,JSON.stringify({action:'hide',items}));
  }
  log({withdrawals:missing.length,apply});
  return missing;
}

async function main([mode,arg,confirm,...extra]) {
  const api=()=>apiClient(process.env.DRIVE_ARCHIVE_ORIGIN,process.env.DRIVE_ARCHIVE_SYNC_TOKEN);
  if(extra.length)throw new Error('usage');
  if(mode==='approve'&&Object.hasOwn(roots,arg)&&/^[1-9]\d*$/.test(confirm)) {
    await (await localReview()).approve(arg,Number(confirm));
    return;
  }
  if(['withdraw','release'].includes(mode)&&arg&&driveId.test(arg)&&confirm==='--apply') {
    const result=await api()(null,JSON.stringify({action:mode,id:arg}));
    console.log({action:mode,written:result.written});
    return;
  }
  if(!['import','daily','hourly'].includes(mode)||arg!==undefined&&arg!=='--apply'||confirm!==undefined)
    throw new Error('usage');
  const apply=arg==='--apply',client=apply||mode!=='import'?api():null;
  delete process.env.DRIVE_ARCHIVE_SYNC_TOKEN;
  await synchronize({mode,apply,api:client,review:await localReview(),
    includeReflections:process.env.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS==='1'});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {await main(process.argv.slice(2));}
  catch(error) {
    if(error.message==='usage') {
      console.error('import|daily|hourly [--apply] 或 withdraw|release ID --apply 或 approve 来源 清单序号');
      process.exitCode=2;
    } else {
      // 子进程的报错可能带文件名或正文，日志只输出已知的固定消息。
      console.error(/^同步接口 HTTP \d+$|^单条超过 |^文件已变化|^缺少 HTTPS|^清单目录/.test(error.message)?
        error.message:'同步未完成，请检查本机清单、Drive 文件校验及依赖，修复后重跑。');
      process.exitCode=1;
    }
  }
}
