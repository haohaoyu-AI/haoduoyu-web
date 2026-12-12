export const roots={obsidian:'Obsidian知识库/日记',dedao:'得到大脑备份',haoduoyu:'好多鱼录音'};
export const driveId=/^[A-Za-z0-9_-]{1,180}$/;
export const audioName=/^音频(?:-\d+)?\.(mp3|m4a|mp4|webm|ogg|wav|aac|opus)$/i;
export const batchSize=20;
export const validDate=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)
  &&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
export const weekday=date=>date?'星期'+'日一二三四五六'[new Date(date).getUTCDay()]:null;
export function safePath(path) {
  return typeof path==='string'&&path.length<=4096&&!/[\x00-\x1f]/.test(path)
    &&path.split('/').every(part=>part&&part!=='.'&&part!=='..');
}
export function recordingFolder(relative) {
  const parts=relative.split('/');
  if(!safePath(relative)||parts.includes('versions'))return false;
  const [category,month]=parts;
  // 归档器的目录只有 分类/月/条目，日期待核也可能少一层。
  if(category==='日期待核')return parts.length===2||parts.length===3;
  return /^(?:01-语音速记|02-课堂录音|02-长录音|03-本地长录音|04-其他录音)$/.test(category)
    &&parts.length===3&&/^(?:\d{4}-\d{2}|日期待核)$/.test(month);
}

// 目录白名单也用于服务器复核，避免旧版同步机绕过新规则。
export function diaryPath(path) {
  if(!safePath(path)||!path.toLowerCase().endsWith('.md'))return false;
  const parts=path.split('/'),name=parts.at(-1);
  if(parts.some(part=>part.startsWith('待合并_')||part==='其他'||part==='versions'||part.startsWith('.')))return false;
  if(parts.length>1&&/^(?:20)?\d{2}年日记$/.test(parts[0]))return true;
  const dated=/^\d{4}(?:年\d{1,2}月\d{1,2}日|[-.]\d{1,2}[-.]\d{1,2}(?=\s|\.md$))/i.test(name);
  return dated&&(parts.length===1||parts.length===2&&parts[0]==='日期待核');
}
export function sensitiveTypes(...values) {
  const text=values.join('\n').normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'');
  const types=[];
  if(/密\s*[码碼]|口令|密钥|密鑰|\b(?:password|passwd|pwd|passcode|passphrase)\b/i.test(text))types.push('疑似密码');
  if(/(?:身份[证證]|[证證]件号|护照号)|(?:^|\D)(?:\d[ -]?){14}(?:\d|\d[ -]?\d[ -]?\d[ -]?[\dXx])(?!\d)/m.test(text))types.push('疑似证件号');
  if(/银行卡|银行账号|信用卡号|储蓄卡号|(?:^|\D)\d(?:[ -]?\d){12,18}(?!\d)/m.test(text))types.push('疑似银行卡号');
  if(/sk-[a-z0-9_-]{4,}|(?:api|access|secret|private)[ _-]?(?:key|token)|bearer\s+[a-z0-9._-]{8,}|(?:gh[pousr]_|github_pat_|AIza|AKIA)[a-z0-9_-]{8,}|接口密钥/i.test(text))types.push('疑似接口密钥');
  return types;
}
export const archiveRisks=item=>sensitiveTypes(item.drive_path,item.title,item.body,item.transcript,item.organized);
