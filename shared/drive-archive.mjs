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
