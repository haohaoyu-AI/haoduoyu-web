// 临时音频层。现在用另一份独立的 D1（绑定 RECORDING_AUDIO），按块存放。
// 以后换成 R2 只改这一层：put / get / remove / bytesUsed 的调用方不变。
// 这份库不进网站备份，也没有写进 drizzle 日志（日志里的 SQL 会在主库上整份执行）。
import {createHash} from 'node:crypto';
import {RECORDING_PART_BYTES} from '../shared/recording-level.mjs';
import {fail} from './security.mjs';

// 十六进制参数由原生 Buffer 编码，避免 D1 把每个字节扩成一个 JSON 数字。
export const AUDIO_CHUNK_BYTES=900_000;
export const LONG_WINDOW=128*1024;
export const AUDIO_CACHE_BYTES=400*1024*1024;
export const AUDIO_DDL=Object.freeze([
  'CREATE TABLE IF NOT EXISTS `recording_audio` (\n'+
  '  `audio_key` text NOT NULL,\n'+
  '  `part` integer NOT NULL,\n'+
  '  `bytes` blob NOT NULL,\n'+
  '  PRIMARY KEY(`audio_key`, `part`)\n'+
  ');',
]);
const ready=new WeakMap();
function ensure(db) {
  if(!ready.has(db))ready.set(db,db.batch(AUDIO_DDL.map(sql=>db.prepare(sql))).catch(error=>{ready.delete(db);throw error;}));
  return ready.get(db);
}
function asBytes(value) {
  // 线上 D1 读 BLOB 经常给普通数组，不是 Uint8Array。漏掉这一支就会读出 0 字节。
  if(value==null)return new Uint8Array();
  if(value instanceof Uint8Array)return value;
  if(value instanceof ArrayBuffer)return new Uint8Array(value);
  if(ArrayBuffer.isView(value))return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
  if(Array.isArray(value))return Uint8Array.from(value);
  return new Uint8Array();
}
// D1 把原声拼成十六进制字符串交回来（hex() 是大写）。查表解回字节，一圈解两个字节（一次读四个字）：
// 本机 workerd 新开的 isolate 里 2 分钟一段（约 24 万字节）解码加打包约 5 毫秒；Buffer.from(hex,'hex')、
// Uint8Array.fromHex 都更慢（免费版一次请求只有 10 毫秒 CPU，后台补转一段要先读出原声）。
const PAIRS=new Uint8Array(65536),LITTLE=new Uint8Array(new Uint16Array([1]).buffer)[0]===1;
for(const hi of '0123456789abcdefABCDEF')for(const lo of '0123456789abcdefABCDEF')
  PAIRS[hi.charCodeAt(0)|lo.charCodeAt(0)<<8]=parseInt(hi,16)<<4|parseInt(lo,16);
export function fromHex(hex) {
  const text=new TextEncoder().encode(hex);
  if(!LITTLE||text.byteOffset&3)return Buffer.from(hex,'hex');
  // 四个字一读、写两个字节；字节数是单数时最后两个字单独解。
  const size=text.length>>1,out=new Uint8Array(size);
  const words=new Uint32Array(text.buffer,text.byteOffset,size>>1),pairs=new Uint16Array(out.buffer,0,size>>1);
  for(let i=0;i<words.length;i++){const word=words[i];pairs[i]=PAIRS[word&0xffff]|PAIRS[word>>>16]<<8;}
  if(size&1)out[size-1]=PAIRS[text[2*size-2]|text[2*size-1]<<8];
  return Buffer.from(out.buffer,0,size);
}
/** 字节转 base64 交给模型：运行时有原生的 toBase64 就用（不复制），没有就借 Buffer（也不复制）。 */
export function toBase64(bytes) {
  return typeof bytes.toBase64==='function'?bytes.toBase64():Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength).toString('base64');
}
export function cacheCeiling(env) {
  const raw=Number(env?.RECORDING_AUDIO_CACHE_BYTES);
  return Number.isSafeInteger(raw)&&raw>=0?raw:AUDIO_CACHE_BYTES;
}
/** 没有绑定就返回 null。调用方据此回 503，不在这里要求 R2。 */
export function audioStoreFor(env) {
  const db=env?.RECORDING_AUDIO;
  if(!db||typeof db.prepare!=='function')return null;
  return {
    async put(key,bytes) {
      await ensure(db);
      const data=asBytes(bytes);
      // 删除和写入放在同一次 batch 里。分开执行时，插入失败会把原来的音频先删掉。
      const batch=[db.prepare('DELETE FROM recording_audio WHERE audio_key=?').bind(key)];
      // 完整上传和断点上传共用块边界。两个版本的页面同时补传也不会在尾部多拼一段。
      const perStatement=Math.floor(AUDIO_CHUNK_BYTES/RECORDING_PART_BYTES);
      for(let first=0;first*RECORDING_PART_BYTES<data.length;first+=perStatement) {
        const args=[],values=[];
        for(let part=first;part<first+perStatement&&part*RECORDING_PART_BYTES<data.length;part++) {
          const offset=part*RECORDING_PART_BYTES,length=Math.min(RECORDING_PART_BYTES,data.length-offset);
          args.push(key,part,Buffer.from(data.buffer,data.byteOffset+offset,length).toString('hex'));
          values.push('(?,?,unhex(?))');
        }
        batch.push(db.prepare('INSERT INTO recording_audio(audio_key,part,bytes) VALUES '+values.join(',')).bind(...args));
      }
      await db.batch(batch);
      return data.byteLength;
    },
    async putPart(key,index,bytes) {
      await ensure(db);
      const part=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      const hash=createHash('sha512').update(part).digest('hex');
      await db.prepare(`INSERT INTO recording_audio(audio_key,part,bytes) VALUES(?,?,unhex(?)),(?,?,unhex(?))
        ON CONFLICT(audio_key,part) DO NOTHING`).bind(key,index,part.toString('hex'),key+':checks',index,hash).run();
    },
    async partsMatch(key,bytes) {
      await ensure(db);
      const {results}=await db.prepare('SELECT part,hex(bytes) AS hash FROM recording_audio WHERE audio_key=? ORDER BY part').bind(key+':checks').all();
      return results.length===Math.ceil(bytes.length/RECORDING_PART_BYTES)&&results.every(({part,hash},i)=>
        part===i&&createHash('sha512').update(bytes.subarray(i*RECORDING_PART_BYTES,(i+1)*RECORDING_PART_BYTES)).digest('hex')===hash.toLowerCase());
    },
    // 旧文件的键没有摘要。搬运端逐段下载时顺便计算，回执只读这 32 个字节。
    async savedDigest(key) {
      await ensure(db);
      const row=await db.prepare('SELECT lower(hex(bytes)) AS digest FROM recording_audio WHERE audio_key=? AND part=0 AND length(bytes)=32')
        .bind(key+':digest').first();
      return row?.digest||null;
    },
    async rememberDigest(key,hash) {
      await ensure(db);
      await db.prepare(`INSERT INTO recording_audio(audio_key,part,bytes)
        SELECT ?,0,unhex(?) WHERE EXISTS (SELECT 1 FROM recording_audio WHERE audio_key=?)
        ON CONFLICT(audio_key,part) DO NOTHING`).bind(key+':digest',hash,key).run();
    },
    async inventory(id) {
      await ensure(db);
      const rows=await db.prepare(`SELECT audio_key,sum(length(bytes)) AS size,min(length(bytes)) AS smallest,count(*) AS n,min(part) AS first,max(part) AS last,
        max(CASE WHEN substr(audio_key,-7)=':digest' AND length(bytes)=32 THEN lower(hex(bytes)) END) AS digest
        FROM recording_audio WHERE audio_key>=? AND audio_key<? GROUP BY audio_key`).bind(id+':',id+';').all();
      return new Map(rows.results.map(row=>[row.audio_key,row]));
    },
    // 旧库可能整段只有一个大 BLOB。只在 D1 算各块起止位置，跨块也只取本轮窗口。
    async window(key,size,start,limit=LONG_WINDOW) {
      await ensure(db);
      const end=Math.min(start+Math.min(limit,LONG_WINDOW),size);
      if(!Number.isSafeInteger(start)||start<0||end<=start)throw fail(409,'AUDIO_INCOMPLETE','原声位置无效');
      const row=await db.prepare(`WITH spans AS (
        SELECT part,length(bytes) AS n,sum(length(bytes)) OVER (ORDER BY part) AS stop FROM recording_audio WHERE audio_key=?
      ), pieces AS (
        SELECT hex(substr(a.bytes,1+max(0,?-(s.stop-s.n)),min(?,s.stop)-max(?,s.stop-s.n))) AS piece
        FROM spans s JOIN recording_audio a ON a.audio_key=? AND a.part=s.part
        WHERE s.stop>? AND s.stop-s.n<? ORDER BY s.part
      ) SELECT group_concat(piece,'') AS data FROM pieces
        WHERE (SELECT min(part)=0 AND min(n)>0 AND count(*)=max(part)+1 AND max(stop)=? FROM spans)`)
        .bind(key,start,end,start,key,start,end,size).first();
      if(row?.data?.length!==2*(end-start))throw fail(409,'AUDIO_INCOMPLETE','原声分块还没传齐');
      return fromHex(row.data);
    },
    async get(key,size) {
      await ensure(db);
      if(size>0&&size<=AUDIO_CHUNK_BYTES) {
        // 由 SQLite 拼出一份字符串，避免重试时在 JS 中再复制一遍所有原声块。
        const row=await db.prepare("SELECT group_concat(hex(bytes),'') AS data FROM (SELECT bytes FROM recording_audio WHERE audio_key=? ORDER BY part)").bind(key).first();
        return fromHex(row?.data||'');
      }
      // 旧库可能有 1.9 MB 的块，仍按原来的 BLOB 方式读取。新块使用较省 CPU 的字符串传输。
      const rows=(await db.prepare('SELECT CASE WHEN length(bytes)<=900000 THEN hex(bytes) ELSE bytes END AS bytes FROM recording_audio WHERE audio_key=? ORDER BY part').bind(key).all()).results||[];
      const parts=rows.map(row=>typeof row.bytes==='string'?fromHex(row.bytes):asBytes(row.bytes));
      const total=parts.reduce((sum,part)=>sum+part.byteLength,0);
      const out=new Uint8Array(total);
      let offset=0;
      for(const part of parts){out.set(part,offset);offset+=part.byteLength;}
      return out;
    },
    async remove(key) {
      await ensure(db);
      await db.prepare('DELETE FROM recording_audio WHERE audio_key=?').bind(key).run();
    },
    async removePrefix(prefix) {
      await ensure(db);
      // UUID 可能含大小写。用和库存查询相同的区间，避免 LIKE 连另一个编号一起删。
      if(!prefix.endsWith(':'))throw new Error('Invalid recording prefix');
      await db.prepare('DELETE FROM recording_audio WHERE audio_key>=? AND audio_key<?').bind(prefix,prefix.slice(0,-1)+';').run();
    },
    async bytesUsed() {
      await ensure(db);
      const row=await db.prepare('SELECT coalesce(sum(length(bytes)),0) AS n FROM recording_audio').first();
      return Number(row?.n)||0;
    },
  };
}
export async function requireAudioStore(env) {
  const store=audioStoreFor(env);
  if(!store)throw fail(503,'AUDIO_STORE_UNAVAILABLE','临时音频库还没接上，这段先留在设备里');
  return store;
}
