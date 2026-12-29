// 只有现有归档服务能签名取件和交回文字。队列复用录音收尾状态，不触碰日记或碎碎念。
import {fail} from './security.mjs';
import {measure} from './read-meter.mjs';
import {mutate} from './storage.mjs';
import {FREE_WAIT,lectureColumns,lectureJoin} from './native-lecture.mjs';
import {NO_SPEECH} from '../shared/recording-level.mjs';

export const QUEUED='原声已保存，等待后台转写';
const changed=()=>fail(409,'RECORDING_CHANGED','录音已变化，请重新核对');
const invalid=()=>fail(400,'INVALID_TRANSCRIPT','请核对原声顺序与文字');
const source="r.mode='long' AND r.deleted_at IS NULL AND r.audio_store='buffer' AND r.drive_state='pending' AND coalesce(r.transcript,'')='' AND coalesce(r.organized,'')=''";
const metadata='SELECT r.id,r.version,r.audio_type,r.audio_bytes,r.status,r.error,'+lectureColumns+' FROM matrix_recordings r'+lectureJoin+' WHERE r.user_id=? AND '+source;
const parts='SELECT seq,start_ms,duration_ms,audio_key,bytes,status,error,transcript FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq';

// 只有收到 /finish 才能取走。旧版原生长课可按指定编号补转，不能扫历史录音重写。
function describe(row,segments) {
  const old=row?.lecture&&row.status==='failed'&&row.error===FREE_WAIT;
  if(!row||(!old&&!(row.status==='transcribing'&&row.error===QUEUED))||
    !segments.length||segments.length>64||row.lecture&&row.final_count!==segments.length)return null;
  let bytes=0;
  const files=[];
  for(const [i,s] of segments.entries()) {
    const hash=s.audio_key?.split(':').at(-1);
    if(s.seq!==i+1||!s.bytes||!s.duration_ms||s.transcript||
      s.audio_key!==row.id+':'+s.seq+':'+hash||!/^[a-f0-9]{64}$/.test(hash)||
      !(s.status==='done'&&s.error===QUEUED||s.status==='failed'&&s.error===FREE_WAIT))return null;
    bytes+=s.bytes;
    files.push({seq:s.seq,start_ms:s.start_ms,duration_ms:s.duration_ms,bytes:s.bytes,sha256:hash});
  }
  if(bytes!==row.audio_bytes)return null;
  return {id:row.id,version:row.version,audio_type:row.audio_type,segments:files};
}
// 入队、重试和还原都在同一事务推进全站修改号。只记真正空的查询，
// 不保存任务、原声或分段结果。每次请求仍独立验签、核对归属；每五分钟来一次，最多复用两轮。
// 换实例、修改号变化或满十五分钟时重新查询。
const emptyQueues=new WeakMap();
export async function queuedLong(db,owner,revision) {
  const now=Date.now(),last=emptyQueues.get(db);
  const known=Number.isSafeInteger(revision)&&revision>=0;
  if(known&&last?.owner===owner&&last.revision===revision&&now>=last.at&&now-last.at<15*60*1000)return {items:[]};
  const {results}=measure(db,'queue',await db.prepare(metadata+" AND r.status='transcribing' AND r.error=? ORDER BY r.updated_at,r.id LIMIT 8").bind(owner,QUEUED).all());
  if(!results.length) {
    if(known)emptyQueues.set(db,{owner,revision,at:now});
    return {items:[]};
  }
  emptyQueues.delete(db);
  const groups=await db.batch(results.map(row=>db.prepare(parts).bind(row.id)));
  for(const group of groups)measure(db,'queue',group);
  return {items:results.map((row,i)=>describe(row,groups[i].results)).filter(Boolean)};
}

export async function completeLong(db,owner,id,raw) {
  let body;
  try {body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{throw invalid();}
  if(!Number.isSafeInteger(body?.version)||!Array.isArray(body.segments))throw invalid();
  return (await mutate(db,async store=>{
    const row=await store.get(metadata+' AND r.id=?',owner,id);
    if(!row||row.version!==body.version)throw changed();
    const job=describe(row,await store.all(parts,id));
    if(!job||body.segments.length!==job.segments.length)throw changed();
    const lines=job.segments.map((s,i)=>{
      const v=body.segments[i];
      if(v?.seq!==s.seq||v?.sha256!==s.sha256)throw changed();
      if(typeof v.text!=='string'||v.text.length>60000||/[\u0000-\u0008\u000b-\u001f]/.test(v.text))throw invalid();
      return v.text.trim();
    });
    const transcript=lines.filter(Boolean).join('\n'),now=Date.now();
    const heard=/[\p{L}]/u.test(transcript);
    if(transcript&&!heard)throw invalid();
    // 两次更新同一事务。所有分段仍为空、摘要不变、总数一致，才能写入整条。
    store.queue(`UPDATE matrix_recording_segments SET status='done',error=NULL,model='sensevoice-local',
      transcript=nullif(json_extract(j.value,'$.text'),''),updated_at=? FROM json_each(?) AS j
      WHERE recording_id=? AND seq=CAST(j.key AS INTEGER)+1 AND coalesce(transcript,'')=''
      AND audio_key=recording_id||':'||seq||':'||json_extract(j.value,'$.sha256')
      AND ((status='done' AND error=?) OR (status='failed' AND error=?))`,
      now,JSON.stringify(job.segments.map((s,i)=>({sha256:s.sha256,text:lines[i]}))),id,QUEUED,FREE_WAIT);
    store.queue(`UPDATE matrix_recordings SET status=?,error=?,transcript=?,version=version+1,updated_at=?
      WHERE id=? AND user_id=? AND mode='long' AND deleted_at IS NULL AND status=? AND error=?
      AND version=? AND audio_store='buffer' AND drive_state='pending' AND coalesce(transcript,'')=''
      AND changes()=? AND (SELECT count(*) FROM matrix_recording_segments WHERE recording_id=?)=?`,
      heard?'done':'failed',heard?null:NO_SPEECH,transcript||null,now,id,owner,row.status,row.error,row.version,lines.length,id,lines.length);
    store.expectChange();
    if(heard)store.queue('DELETE FROM matrix_lecture_previews WHERE recording_id=?',id);
    return {actor:null,response:{id,status:heard?'done':'failed',version:row.version+1}};
  })).response;
}
