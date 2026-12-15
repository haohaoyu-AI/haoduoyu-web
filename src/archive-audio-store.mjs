// 旧录音的原声副本，放在单独的 D1 库里（绑定 ARCHIVE_AUDIO_1 … ARCHIVE_AUDIO_9，免费版一个库最多 500 MB）。
// Drive 仍是正本，这里存的是原样字节，随时能重传；不进主库，也不进备份。没接上这些库时，旧录音只显示文字。
import {createHash} from 'node:crypto';
import {fail} from './security.mjs';
import {driveId} from '../shared/drive-archive.mjs';

// 一次只读写一块，免费版每个请求只有 10 毫秒计算时间。24 kbps 的录音一块约 85 秒。
export const ARCHIVE_AUDIO_PART=256*1024;
const ddl='CREATE TABLE IF NOT EXISTS archive_audio(audio_key TEXT NOT NULL,part INTEGER NOT NULL,bytes BLOB NOT NULL,PRIMARY KEY(audio_key,part))';
const ready=new WeakMap();
const numbers=[1,2,3,4,5,6,7,8,9];
const bound=(env,n)=>numbers.includes(n)&&typeof env['ARCHIVE_AUDIO_'+n]?.prepare==='function'?env['ARCHIVE_AUDIO_'+n]:null;
async function open(env,n) {
  const db=bound(env,n);
  if(!db)throw fail(503,'AUDIO_STORE_UNAVAILABLE','旧录音的音频库还没接上');
  if(!ready.has(db))ready.set(db,db.prepare(ddl).run().catch(error=>{ready.delete(db);throw error;}));
  await ready.get(db);
  return db;
}
// 编号带上原文件的 MD5。Drive 里换了原声以后，旧副本不会被当成新的播出来。
const audioKey=({id,md5})=>id+':'+md5;
export const hasCopy=(env,file)=>Boolean(file.copy&&bound(env,file.copy.db));
const bad=()=>fail(400,'INVALID_ARCHIVE_AUDIO','请核对原声副本的编号和内容');

export async function copyComplete(env,file,{db:n,bytes}={}) {
  if(!Number.isSafeInteger(bytes)||bytes<1||!numbers.includes(n))return false;
  const db=await open(env,n);
  const row=await db.prepare('SELECT count(*) AS n,max(part) AS last,max(length(bytes)) AS longest,sum(length(bytes)) AS size FROM archive_audio WHERE audio_key=?')
    .bind(audioKey(file)).first();
  const parts=Math.ceil(bytes/ARCHIVE_AUDIO_PART);
  return row.n===parts&&row.last===parts-1&&row.size===bytes&&row.longest<=ARCHIVE_AUDIO_PART;
}

// 调用前已经核过同步密钥。GET 看各库用量，PUT 存一块，DELETE 删掉一个文件的副本。
export async function handleArchiveAudioCopy(request,params,env) {
  if(request.method==='GET') {
    const stores=[];
    for(const n of numbers)if(bound(env,n)) {
      const {meta}=await (await open(env,n)).prepare('SELECT 1').all();
      stores.push({db:n,bytes:meta?.size_after??null});
    }
    return Response.json({data:{part:ARCHIVE_AUDIO_PART,stores}});
  }
  const file={id:params.get('file'),md5:params.get('md5')};
  if(!driveId.test(file.id??'')||!/^[a-f0-9]{32}$/.test(file.md5??''))throw bad();
  if(request.method==='DELETE') {
    let removed=0;
    for(const n of numbers)if(bound(env,n)) {
      const {meta}=await (await open(env,n)).prepare('DELETE FROM archive_audio WHERE audio_key=?').bind(audioKey(file)).run();
      removed+=meta?.changes??0;
    }
    return Response.json({data:{removed}});
  }
  const part=params.get('part')??'';
  if(request.method!=='PUT'||!/^\d{1,4}$/.test(part)||Number(request.headers.get('content-length'))>ARCHIVE_AUDIO_PART)throw bad();
  const bytes=Buffer.from(await request.arrayBuffer());
  if(!bytes.length||bytes.length>ARCHIVE_AUDIO_PART||
    createHash('sha256').update(bytes).digest('hex')!==request.headers.get('X-Part-Sha256'))throw bad();
  const db=await open(env,Number(params.get('db')));
  const {meta}=await db.prepare(`INSERT INTO archive_audio(audio_key,part,bytes) VALUES(?,?,unhex(?))
    ON CONFLICT(audio_key,part) DO UPDATE SET bytes=excluded.bytes`).bind(audioKey(file),Number(part),bytes.toString('hex')).run();
  return Response.json({data:{stored:bytes.length,bytes:meta?.size_after??null}});
}

export async function playCopy(request,env,file,type) {
  const total=file.copy.bytes,db=await open(env,file.copy.db);
  const missing=()=>fail(404,'AUDIO_NOT_FOUND','原声不存在或位置已变更');
  // 一行一块地取。D1 单个值最多 2 MB，几块拼成一个值会超。
  async function read(first,count) {
    const {results}=await db.prepare('SELECT hex(bytes) AS data FROM archive_audio WHERE audio_key=? AND part>=? AND part<? ORDER BY part')
      .bind(audioKey(file),first,first+count).all();
    if(results.length!==Math.min(count,Math.ceil(total/ARCHIVE_AUDIO_PART)-first))throw missing();
    return Buffer.concat(results.map(row=>Buffer.from(row.data,'hex')));
  }
  const headers={'Content-Type':type,'Accept-Ranges':'bytes','Cache-Control':'private, no-store'};
  const range=request.headers.get('Range');
  if(range===null) {
    const first=await read(0,1),parts=Math.ceil(total/ARCHIVE_AUDIO_PART);
    let next=1;
    return new Response(new ReadableStream({
      start(controller){controller.enqueue(first);},
      async pull(controller) {
        if(next>=parts)return controller.close();
        controller.enqueue(await read(next,6));
        next+=6;
      },
    }),{headers});
  }
  const match=/^bytes=(\d{0,16})-(\d{0,16})$/.exec(range);
  if(!match||!match[1]&&!match[2])throw fail(416,'INVALID_RANGE','请选择单段原声');
  const start=match[1]?Number(match[1]):Math.max(0,total-Number(match[2]));
  const wanted=match[1]&&match[2]?Math.min(Number(match[2]),total-1):total-1;
  if(start>=total||wanted<start)return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+total}});
  // 一次最多给到这一块的结尾。播放器会接着要下一块，长录音不用整份搬进来。
  const part=Math.floor(start/ARCHIVE_AUDIO_PART),from=part*ARCHIVE_AUDIO_PART;
  const end=Math.min(wanted,from+ARCHIVE_AUDIO_PART-1);
  const body=(await read(part,1)).subarray(start-from,end-from+1);
  if(body.length!==end-start+1)throw missing();
  return new Response(body,{status:206,headers:{...headers,'Content-Length':String(body.length),
    'Content-Range':'bytes '+start+'-'+end+'/'+total}});
}
