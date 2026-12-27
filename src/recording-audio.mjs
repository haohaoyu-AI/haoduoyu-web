// 临时音频层。现在用另一份独立的 D1（绑定 RECORDING_AUDIO），按块存放。
// 以后换成 R2 只改这一层：put / get / remove / bytesUsed 的调用方不变。
// 这份库不进网站备份，也没有写进 drizzle 日志（日志里的 SQL 会在主库上整份执行）。
import {createHash} from 'node:crypto';
import {RECORDING_PART_BYTES} from '../shared/recording-level.mjs';
import {fail} from './security.mjs';

// 十六进制参数由原生 Buffer 编码，避免 D1 把每个字节扩成一个 JSON 数字。
export const AUDIO_CHUNK_BYTES=900_000;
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
    async inventory(id) {
      await ensure(db);
      const rows=await db.prepare(`SELECT audio_key,sum(length(bytes)) AS size,count(*) AS n,min(part) AS first,max(part) AS last
        FROM recording_audio WHERE audio_key>=? AND audio_key<? GROUP BY audio_key`).bind(id+':',id+';').all();
      return new Map(rows.results.map(row=>[row.audio_key,row]));
    },
    // 按数据库原块定位。早期录音的块更大，仍只把请求窗口传给 Worker。
    async slice(key,offset,count) {
      const first=await db.prepare('SELECT length(bytes) AS n FROM recording_audio WHERE audio_key=? AND part=0').bind(key).first();
      if(!first?.n)return Buffer.alloc(0);
      const width=first.n,start=Math.floor(offset/width),end=Math.floor((offset+count-1)/width);
      const row=await db.prepare(`SELECT group_concat(data,'') AS data FROM (
        SELECT hex(substr(bytes,max(1,?-part*?+1),min(?,(part+1)*?)-max(?,part*?))) AS data
        FROM recording_audio WHERE audio_key=? AND part BETWEEN ? AND ? ORDER BY part)`)
        .bind(offset,width,offset+count,width,offset,width,key,start,end).first();
      return Buffer.from(row?.data||'','hex');
    },
    async get(key,size) {
      await ensure(db);
      if(size>0&&size<=AUDIO_CHUNK_BYTES) {
        // 由 SQLite 拼出一份字符串，避免重试时在 JS 中再复制一遍所有原声块。
        const row=await db.prepare("SELECT group_concat(hex(bytes),'') AS data FROM (SELECT bytes FROM recording_audio WHERE audio_key=? ORDER BY part)").bind(key).first();
        return Buffer.from(row?.data||'','hex');
      }
      // 旧库可能有 1.9 MB 的块，仍按原来的 BLOB 方式读取。新块使用较省 CPU 的字符串传输。
      const rows=(await db.prepare('SELECT CASE WHEN length(bytes)<=900000 THEN hex(bytes) ELSE bytes END AS bytes FROM recording_audio WHERE audio_key=? ORDER BY part').bind(key).all()).results||[];
      const parts=rows.map(row=>typeof row.bytes==='string'?Buffer.from(row.bytes,'hex'):asBytes(row.bytes));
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
      await db.prepare('DELETE FROM recording_audio WHERE audio_key LIKE ? ESCAPE ?').bind(prefix.replace(/[\\%_]/g,ch=>'\\'+ch)+'%','\\').run();
    },
    // 库里有哪几条录音的原声、各占多少。键都以录音编号开头。
    async owners() {
      await ensure(db);
      return (await db.prepare('SELECT substr(audio_key,1,36) AS id,sum(length(bytes)) AS bytes FROM recording_audio GROUP BY 1').all()).results;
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
