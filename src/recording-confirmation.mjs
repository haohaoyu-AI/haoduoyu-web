// 确认只针对本人看到的这一份逐字稿。与整理进度共用已有字段，暂停包也能完整保留。
import {createHash} from 'node:crypto';
import {fail} from './security.mjs';

export const transcriptDigest=text=>createHash('sha256').update(text).digest('hex');
export const completedText=segments=>segments.filter(s=>s.status==='done').map(s=>s.transcript).filter(Boolean).join('\n');
export function confirmedDigest(row) {
  try {return JSON.parse(row.organized)?.confirmed_sha256||null;} catch {return null;}
}
export function sameConfirmation(row,text) {
  const digest=confirmedDigest(row);
  return Boolean(digest&&row.transcript===text&&digest===transcriptDigest(text));
}

export async function confirmLong(db,owner,row,segments,status,error) {
  const text=completedText(segments);
  if(!text||row.transcript!==text||segments.some(s=>s.status!=='done'))throw fail(409,'NOT_READY','原文已变化，请重新核对');
  // 防止确认请求与重新转写、另一台设备或删除交错。仅确认同版、相同分段拼出的全文。
  const digest=transcriptDigest(text);
  const changed=await db.prepare(`UPDATE matrix_recordings SET status=?,error=?,updated_at=?,
      organized=json_set(CASE WHEN json_valid(organized) AND substr(trim(organized),1,1)='{'
        THEN organized ELSE '{}' END,'$.confirmed_sha256',?)
    WHERE id=? AND user_id=? AND mode='long' AND status='failed' AND error=? AND deleted_at IS NULL
      AND transcript=? AND version IS ?
      AND NOT EXISTS(SELECT 1 FROM matrix_recording_segments WHERE recording_id=? AND status IS NOT 'done')
      AND transcript=(SELECT group_concat(transcript,char(10)) FROM
        (SELECT transcript FROM matrix_recording_segments WHERE recording_id=? AND length(transcript)>0 ORDER BY seq))`)
    .bind(status,error,Date.now(),digest,row.id,owner,row.error,text,row.version,row.id,row.id).run();
  if(!changed.meta.changes)throw fail(409,'NOT_READY','原文已变化，请重新核对');
}
