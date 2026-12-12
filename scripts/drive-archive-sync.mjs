import {execFile,spawn} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm,open,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {roots,batchSize,audioName,archiveRisks,driveId,safePath} from '../shared/drive-archive.mjs';
import {inventory,materialize,measureDuration,DescriptionError} from './drive-archive-files.mjs';
import {localReview} from './drive-archive-review.mjs';

const run=promisify(execFile);
const remote=source=>'gdrive:'+roots[source];
const maxBody=256*1024;
const encode=items=>JSON.stringify({items});
const digest=value=>createHash('sha256').update(value).digest('hex');
const approvedHash=fingerprint=>digest('approved:'+fingerprint);
class LinkConflict extends Error {
  constructor(index,wait){super('录音归属待核');this.index=index;this.wait=wait;}
}

async function rclone(args) {
  const result=await run('rclone',[...args,'--drive-skip-shortcuts'],{maxBuffer:32*1024*1024});
  return result.stdout;
}

async function scan(source,withSha256=false) {
  // 制单只要该后端原生支持的摘要。旧版 Drive 后端只提供 MD5。
  return JSON.parse(await rclone(['lsjson',remote(source),'--recursive','--fast-list','--hash',
    ...(withSha256?[]:['--hash-type','md5'])]));
}

const changed=()=>new Error('文件已变化，请重新同步');

// 一次只给 rclone 一个已核相对路径。路径经 stdin 传递，原文只走管道，不进参数或日志。
async function streamFile(source,file,consume) {
  const size=file.Size;
  if(!Object.hasOwn(roots,source)||!safePath(file.Path)||file.Path.split('/').at(-1)!==file.Name||
    !Number.isSafeInteger(size)||size<0||size>=Number.MAX_SAFE_INTEGER)throw changed();
  if(!size) {
    if(file.Hashes.md5.toLowerCase()!==createHash('md5').digest('hex'))throw changed();
    return createHash('sha256').digest('hex');
  }
  const child=spawn('rclone',['cat',remote(source),'--files-from-raw','-','--no-traverse',
    '--count',String(size+1),'--retries','1','--low-level-retries','1','--transfers','1','--drive-skip-shortcuts'],
    {stdio:['pipe','pipe','ignore']});
  let failed=false;
  const fail=()=>{failed=true;};
  child.once('error',fail);
  child.stdin.once('error',fail);
  const closed=new Promise(resolve=>child.once('close',resolve));
  child.stdin.end(file.Path+'\n');
  const md5=createHash('md5'),sha=createHash('sha256');
  let length=0;
  try {
    for await(const chunk of child.stdout) {
      length+=chunk.length;
      if(length>size)throw changed();
      md5.update(chunk);
      sha.update(chunk);
      if(consume)await consume(chunk);
    }
    if(await closed!==0||failed||length!==size||md5.digest('hex')!==file.Hashes.md5.toLowerCase())
      throw changed();
    return sha.digest('hex');
  } finally {
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await closed;
  }
}

// 试算不做批量落盘。逐篇读取，探测时长所需的可定位文件在写入首字节前就解除目录链接。
async function dryFiles(source,entries,visit) {
  const read=async file=>{
    const chunks=[];
    await streamFile(source,file,chunk=>{chunks.push(chunk);});
    return Buffer.concat(chunks);
  };
  const probe=async file=>{
    if(file.Size===0)return null;
    const path=join(tmpdir(),'drive-archive-'+randomUUID());
    const handle=await open(path,'wx+',0o600);
    try {
      await unlink(path);
      await streamFile(source,file,chunk=>handle.writeFile(chunk));
      const child=spawn('ffprobe',['-v','error','-protocol_whitelist','file','-show_entries','format=duration',
        '-of','default=noprint_wrappers=1:nokey=1','/proc/self/fd/3'],
        {stdio:['ignore','pipe','ignore',handle.fd],timeout:60000,killSignal:'SIGKILL'});
      let output='';
      child.stdout.setEncoding('utf8').on('data',s=>{output+=s;});
      const code=await new Promise((resolve,reject)=>child.once('error',reject).once('close',resolve));
      if(code!==0)throw changed();
      const seconds=Number.parseFloat(output);
      return Number.isFinite(seconds)&&seconds>=0?Math.round(seconds*1000):null;
    } finally {await handle.close();}
  };
  await visit(read,probe);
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
  let ready=false;
  return async function request(after,body,media=false) {
    // 直接应用批次也先识别服务端，旧 Worker 会丢弃私有字段。
    if(body&&!ready)await request(null);
    // 若握手之后站点突然退版，旧站没有此写路由。不能回落到旧 POST。
    const url=new URL(body?'/api/v1/drive-archive/sync/v2':'/api/v1/drive-archive/sync',origin);
    if(after)url.searchParams.set('after',after);
    if(media)url.searchParams.set('media','1');
    const response=await send(url,{method:body?'POST':'GET',body,redirect:'error',signal:AbortSignal.timeout(60000),
      headers:{authorization:'Bearer '+token,'content-type':'application/json','X-Archive-Audio-Version':'2'}});
    if(!response.ok) {
      if(response.status===409) {
        const failure=await response.json().catch(()=>null);
        if(failure?.error?.code==='AUDIO_SYNC_UPGRADE')
          throw new Error('同步接口 HTTP 409，请统一升级归档工具并核对音频 MD5');
        // 只接受本站指明的当前普通批次、单条位置和原子零写证明。裸 409、旧站和其他动作一律停。
        if(typeof body==='string'&&failure?.error?.code==='ARCHIVE_LINK_CONFLICT'&&
          failure.atomic===true&&failure.written===0&&typeof failure.wait==='boolean'&&failure.batch===digest(body)&&
          Number.isSafeInteger(failure.index)&&failure.index>=0) {
          const {items,action}=JSON.parse(body);
          if(action===undefined&&Array.isArray(items)&&items[failure.index]?.kind==='recording')
            throw new LinkConflict(failure.index,failure.wait);
        }
      }
      throw new Error('同步接口 HTTP '+response.status);
    }
    const {data}=await response.json();
    if(!body&&(data?.audioProtocol!==2||!media&&(data.recordingLinks!==true||!Array.isArray(data.links))))
      throw new Error('请统一升级归档网站和同步工具');
    if(body?!Number.isInteger(data?.written)||data.written<0:!Array.isArray(data?.items))
      throw new Error('归档响应无效');
    if(!body&&!media) {
      if(!(data.next===null||typeof data.next==='string'&&driveId.test(data.next)&&data.next!==after)||
        data.items.some(row=>typeof row?.id!=='string'||!driveId.test(row.id)||
          typeof row.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(row.fingerprint)||
          !['public','hidden','withdrawn'].includes(row.visibility)))
        throw new Error('归档响应无效');
      const ids=new Set(data.items.map(row=>row.id));
      for(const link of data.links)if(!Array.isArray(link)||link.length!==3||!ids.delete(link[0])||
        typeof link[1]!=='string'||!/^[a-f0-9]{64}$/.test(link[1])||![200,202,410].includes(link[2]))
        throw new Error('归档关联依据无效');
      ready=true;
    }
    return data;
  };
}

export async function synchronize({mode,apply,api,scanSource=scan,stage=apply?localFiles:dryFiles,log=console.log,review,includeReflections=false,exportVersions}) {
  if(!['import','daily','hourly'].includes(mode))throw new Error('请指定 import、daily 或 hourly');
  if(exportVersions&&apply)throw new Error('仅试算可另存核对依据');
  const previous=new Map(),links=new Map(),seen=new Set();
  if(apply||mode!=='import') {
    let after=null;
    do {
      const page=await api(after);
      for(const row of page.items)previous.set(row.id,row);
      for(const [id,hash,status] of page.links??[])links.set(id,{hash,status});
      after=page.next;
    } while(after);
  }
  const {ambiguous=new Set(),conflicts:old=new Set()}=await review?.readLinks?.()??{};
  const withheld=new Set(),conflicts=new Set(),versions=new Map();
  const folderKey=id=>digest('folder:'+id);
  let waiting=0;
  async function persist() {
    if(!apply)return;
    if(!review?.saveLinks)throw new Error('录音归属冲突，缺少本机待核账');
    await review.saveLinks(ambiguous,conflicts);
  }
  for(const source of mode==='hourly'?['haoduoyu']:Object.keys(roots)) {
    const all=inventory(source,await scanSource(source),includeReflections);
    for(const item of all) {
      if(seen.has(item.id))throw new Error('Drive 编号重复');
      seen.add(item.id);
    }
    const pending=[],local=source==='haoduoyu';
    const same=entry=>{
      const row=previous.get(entry.id);
      return row?.visibility==='public'&&(row.fingerprint===entry.fingerprint||
        review?.approved.has(entry.fingerprint)&&row.fingerprint===approvedHash(entry.fingerprint));
    };
    const entries=all.filter(entry=>{
      const row=previous.get(entry.id);
      if(row?.visibility==='withdrawn')return false;
      if(local&&(!links.has(entry.id)||links.get(entry.id).status===202))return true;
      return !same(entry)||mode==='import'&&row.fingerprint===entry.fingerprint;
    });
    const report={source,total:all.length,checked:entries.length,pending:0,missingDuration:0,written:0,waiting:0,conflicts:0};
    // 先核完整清单，再分批发送。只缓存已核摘要的同一份说明，避免两次读取拿到不同版本。
    const sidecars=local?all.map(entry=>({...entry,files:entry.files.filter(f=>f.Name==='本条说明.md')})):[];
    const selected=new Set(entries.map(entry=>entry.id));
    const inputs=entries.concat(sidecars.filter(entry=>!selected.has(entry.id)&&entry.files.length));
    function hold(id) {
      withheld.add(id);
      conflicts.add(folderKey(id));
      report.conflicts++;
    }
    if(inputs.length||sidecars.length)await stage(source,inputs,async(read,probe)=>{
      const cached=new Map(),claims=new Map(),unique=new Set(),duplicates=new Set(),proven=new Set();
      const load=async file=>{
        if(file.Name!=='本条说明.md')return read(file);
        if(!cached.has(file))cached.set(file,await read(file));
        return cached.get(file);
      };
      for(const entry of sidecars) {
        let site;
        try{site=(await materialize(entry,null,load)).site_recording;}
        catch(error){if(!(error instanceof DescriptionError))throw error;}
        if(!site){hold(entry.id);continue;}
        const key=digest('recording:'+site.id.toLowerCase());
        const matches=links.get(entry.id)?.hash===digest(JSON.stringify([site.id,site.mode,site.source]));
        claims.set(entry.id,{key,matches});
        if(matches)proven.add(key);
        if(unique.has(key))duplicates.add(key);
        unique.add(key);
      }
      const before=ambiguous.size;
      for(const entry of sidecars) {
        const claim=claims.get(entry.id);
        if(!claim)continue;
        const {key,matches}=claim;
        // 仅已有双向配对且版本、路径、文件摘要与文字许可未变的原件可保留。其余重号不能抢绑。
        if(duplicates.has(key)&&(!matches||!same(entry)))hold(entry.id);
        else if(!matches&&(ambiguous.has(key)||ambiguous.has(folderKey(entry.id))))hold(entry.id);
      }
      for(const key of duplicates)if(!proven.has(key))ambiguous.add(key);
      // 未确权的重号在首次提交前落账；单个目录消失、顺序变化或进程中断都不能把它变成原件。
      if(ambiguous.size!==before)await persist();
      let batch=[];
      async function flush() {
        while(apply&&batch.length) {
          try {report.written+=(await api(null,encode(batch))).written;break;}
          catch(error) {
            if(!(error instanceof LinkConflict))throw error;
            const [item]=batch.splice(error.index,1);
            if(error.wait){
              report.waiting++;waiting++;
              // 未验收已经由实时读取条件挡住。原件未变时不撤销已有许可。
              if(previous.get(item.id)?.fingerprint!==item.fingerprint)withheld.add(item.id);
            }else hold(item.id);
          }
        }
        batch=[];
      }
      for(const entry of entries) {
        if(withheld.has(entry.id))continue;
        let item;
        try{item=await materialize(entry,previous.get(entry.id)?.fingerprint??null,load);}
        catch(error){
          if(!(error instanceof DescriptionError))throw error;
          hold(entry.id);continue;
        }
        const types=archiveRisks(item);
        if(types.length) {
          if(!review?.approved.has(entry.fingerprint)) {
            pending.push({path:item.drive_path,types,fingerprint:entry.fingerprint});
            withheld.add(entry.id);
            continue;
          }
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
    if(apply&&review)await review.save(source,pending);
    if(exportVersions)versions.set(source,pending.map(({path,fingerprint})=>[digest(path),fingerprint]));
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
  if(conflicts.size||old.size)await persist();
  if(conflicts.size||waiting)throw new Error('录音归属待核 '+conflicts.size+'，等待验收 '+waiting+'，请复核本轮结果');
  for(const [source,pairs] of versions)await exportVersions(source,pairs);
  return missing;
}

async function audioInventory(source,scanSource) {
  const entries=inventory(source,await scanSource(source,true));
  const index=new Map(entries.map(entry=>[entry.id,entry]));
  if(index.size!==entries.length)throw changed();
  return index;
}

function matchedRecording(row,index) {
  const entry=index.get(row.id);
  if(!entry||entry.source!==row.source||roots[row.source]+'/'+entry.path!==row.drive_path||
    ![entry.fingerprint,approvedHash(entry.fingerprint)].includes(row.fingerprint))throw changed();
  return entry;
}

function matchedFile(entry,part) {
  const files=entry.files.filter(f=>f.ID===part.id);
  const file=files[0];
  if(files.length!==1||file.Name!==part.name||!audioName.test(file.Name)||file.Path!==entry.path+'/'+file.Name||
    !Number.isSafeInteger(file.Size)||file.Size<=0||file.IsDir||part.md5&&part.md5!==file.Hashes.md5.toLowerCase())
    throw changed();
  return file;
}

function listedSha(file) {
  const sha=file.Hashes.sha256;
  if(sha===undefined||sha==='')return null;
  if(typeof sha!=='string'||!/^[a-f0-9]{64}$/i.test(sha))throw changed();
  return sha.toLowerCase();
}

// Drive 的 rclone 清单未必有原生版本号。缺 SHA 时至少需要可核对的修改时间、长度及 MD5。
// 此处核对清单快照，网站仍独立验证 Google 的真实 version、父目录和 sha256Checksum。
function snapshot(file) {
  if(typeof file.ModTime!=='string'||file.ModTime.startsWith('0001-01-01')||!Number.isFinite(Date.parse(file.ModTime)))
    throw new Error('缺少音频 SHA-256 或版本依据，未核准任何文件');
  return JSON.stringify([file.ID,file.Path,file.Size,file.ModTime,file.Version,file.Metadata?.version,
    file.Hashes.md5.toLowerCase()]);
}

async function checkStreams(api,scanSource,streams) {
  if(!streams.length)return;
  const sources=new Map(),expected=new Map();
  // 每个实际取流的来源只复列一次元数据，不再读取媒体。
  for(const {row,part,version,sha256} of streams) {
    if(!sources.has(row.source))sources.set(row.source,await audioInventory(row.source,scanSource));
    const file=matchedFile(matchedRecording(row,sources.get(row.source)),part);
    const listed=listedSha(file);
    if(snapshot(file)!==version||listed&&listed!==sha256)throw changed();
    expected.set(row.id,row);
  }
  // 审核版本是站点给出的版本号。制单期间被撤回、隐藏、换版或移动时整批拒绝。
  let after=null;
  do {
    const page=await api(after,null,true);
    for(const current of page.items) {
      const row=expected.get(current.id);
      if(!row)continue;
      if(current.source!==row.source||current.drive_path!==row.drive_path||
        current.fingerprint!==row.fingerprint||current.version!==row.version)throw changed();
      expected.delete(current.id);
    }
    after=page.next;
  } while(after&&expected.size);
  if(expected.size)throw changed();
}

// 独立批次只选当前可见、已同步的文件。普通 daily/hourly 不执行授权，也不读取核准清单。
export async function planAudio({api,review,action,scope='all',scanSource=scan}) {
  const match=/^(dedao|haoduoyu|all)(?::([1-9]\d?))?$/.exec(scope);
  const targeted=scope.startsWith('ids:')?new Set(scope.slice(4).split(',')):null;
  if(!['audio-approve','audio-revoke','audio-reauthorize'].includes(action)||
    (targeted?![...targeted].every(id=>driveId.test(id)):!match)||
    (action==='audio-reauthorize'&&!targeted))throw new Error('usage');
  const limit=match?.[2]?Number(match[2]):Infinity;
  const grant=action!=='audio-revoke',items=[],sources=new Map(),selected=[],streams=[];
  const expected=action==='audio-approve'?'pending':grant?'held':'approved';
  let after=null,segments=0,held=0;
  do {
    const page=await api(after,null,true);
    if(!after)await review.invalidateAudio();
    for(const row of page.items) {
      if(!['dedao','haoduoyu'].includes(row.source)||!Array.isArray(row.audio)||
        typeof row.version!=='string'||!row.version)throw new Error('请核对归档接口版本');
      if(targeted?!targeted.has(row.id):match[1]!=='all'&&row.source!==match[1])continue;
      if(grant&&row.source==='haoduoyu'){
        if(!Array.isArray(page.eligible))throw new Error('请统一升级归档网站和同步工具');
        if(!page.eligible.includes(row.id))continue;
      }
      held+=row.audio.filter(file=>file.state==='held').length;
      const wanted=row.audio.filter(file=>file.state===expected);
      if(!wanted.length)continue;
      selected.push({row,wanted});
      if(selected.length===limit)break;
    }
    after=selected.length===limit?null:page.next;
  } while(after);
  if(targeted&&selected.length!==targeted.size)throw new Error('请核对指定录音及授权状态');
  if(new Set(selected.map(({row})=>row.id)).size!==selected.length)throw changed();
  const seen=new Set();
  for(const {row,wanted} of selected) {
    const audio=[];
    if(grant) {
      if(!sources.has(row.source))sources.set(row.source,await audioInventory(row.source,scanSource));
      const entry=matchedRecording(row,sources.get(row.source));
      for(const part of wanted) {
        if(seen.has(part.id))throw changed();
        seen.add(part.id);
        const file=matchedFile(entry,part);
        let sha256=listedSha(file);
        if(!sha256) {
          const version=snapshot(file);
          sha256=await streamFile(row.source,file);
          streams.push({row,part,version,sha256});
        }
        audio.push({id:part.id,name:part.name,size:file.Size,md5:file.Hashes.md5.toLowerCase(),sha256});
      }
    } else {
      for(const {id,name} of wanted)audio.push({id,name});
    }
    segments+=audio.length;
    items.push({id:row.id,version:row.version,path:row.drive_path,audio});
  }
  await checkStreams(api,scanSource,streams);
  const batch=await review.saveAudio({action,items});
  return {action,recordings:items.length,segments,held,batch};
}

export async function applyAudio({api,review,batch}) {
  const {action,items}=await review.readAudio(batch);
  if(!['audio-approve','audio-revoke','audio-reauthorize'].includes(action))throw new Error('usage');
  let written=0,group=[];
  const body=rows=>JSON.stringify({action,items:rows});
  async function flush() {
    if(group.length)written+=(await api(null,body(group))).written;
    group=[];
  }
  for(const {id,version,audio} of items) {
    const item={id,version,audio:audio.map(({id,md5,sha256})=>({id,md5,sha256}))};
    if(group.length===batchSize||Buffer.byteLength(body([...group,item]))>maxBody)await flush();
    group.push(item);
  }
  await flush();
  return {action,written};
}

async function main([mode,arg,confirm,...extra]) {
  const api=()=>apiClient(process.env.DRIVE_ARCHIVE_ORIGIN,process.env.DRIVE_ARCHIVE_SYNC_TOKEN);
  if(extra.length)throw new Error('usage');
  if(mode==='audio-plan'||mode==='audio-apply'&&confirm==='--apply'&&/^[a-f0-9]{64}$/.test(arg)) {
    const client=api();
    delete process.env.DRIVE_ARCHIVE_SYNC_TOKEN;
    const opts={api:client,review:await localReview()};
    console.log(mode==='audio-plan'?await planAudio({...opts,action:arg,scope:confirm}):await applyAudio({...opts,batch:arg}));
    return;
  }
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
      console.error('audio-plan audio-approve|audio-revoke [dedao|haoduoyu|all][:条数] 或 audio-apply 批次摘要 --apply');
      console.error('audio-plan audio-reauthorize ids:录音编号[,录音编号...] 只处理指定条目内暂停的音频');
      process.exitCode=2;
    } else {
      // 子进程的报错可能带文件名或正文，日志只输出已知的固定消息。
      console.error(/^录音归属待核 \d+，等待验收 \d+，请复核本轮结果$|^同步接口 HTTP \d+($|，请统一升级)|^请统一升级|^请核对指定录音|^单条超过 |^文件已变化|^缺少 HTTPS|^清单目录|^缺少音频 SHA-256|^请重新核对音频批次/.test(error.message)?
        error.message:'同步未完成，请检查本机清单、Drive 文件校验及依赖，修复后重跑。');
      process.exitCode=1;
    }
  }
}
