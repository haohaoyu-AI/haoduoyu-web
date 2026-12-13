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
export function diaryPath(path,includeReflections=false) {
  if(!safePath(path)||!path.toLowerCase().endsWith('.md'))return false;
  const parts=path.split('/'),name=parts.at(-1);
  if(parts.some(part=>part.startsWith('待合并_')||part==='其他'||part==='versions'||part.startsWith('.')))return false;
  if(parts.includes('反思'))return includeReflections===true&&parts[0]==='反思'&&parts.length===2;
  if(parts.length>1&&/^(?:20)?\d{2}年日记$/.test(parts[0]))return true;
  const dated=/^\d{4}(?:年\d{1,2}月\d{1,2}日|[-.]\d{1,2}[-.]\d{1,2}(?=\s|\.md$))/i.test(name);
  return dated&&(parts.length===1||parts.length===2&&parts[0]==='日期待核');
}

// 号码检查跳过独立的归档校验码。笔记编号也可能很长，卡号还要核对首位和 Luhn 校验位。
const checksum=/(?<![0-9a-z])[0-9a-f]{64}(?![0-9a-z])/gi;
const cardDigits=/(?<!\d)[3-69](?:[ -]?\d){14,18}(?!\d)/g;
const idDigits=/(?<!\d)[1-9]\d{5}[ -]?(?:19|20)\d\d[ -]?(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[ -]?\d{3}[\dx](?!\d)/i;
const luhn=s=>[...s].reverse().reduce((sum,c,i)=>{
  const n=Number(c)*(i%2?2:1);
  return sum+(n>9?n-9:n);
},0)%10===0;
const hasCard=text=>[...text.matchAll(cardDigits)].some(m=>luhn(m[0].replace(/\D/g,'')));
const normalize=text=>text.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'');
const keyValue=/sk-[a-z0-9_-]{4,}|bearer\s+[a-z0-9._-]{8,}|(?:gh[pousr]_|github_pat_|AIza|AKIA)[a-z0-9_-]{8,}/i;

// 导入时按敏感字样和号码筛查，待主人核对后再公开。
export function sensitiveTypes(...values) {
  const text=normalize(values.join('\n')),numbers=text.replace(checksum,' '),types=[];
  if(/密\s*[码碼]|口令|密钥|密鑰|\b(?:password|passwd|pwd|passcode|passphrase)\b/i.test(text))types.push('疑似密码');
  if(/身份[证證]|[证證]件号|护照号/.test(text)||idDigits.test(numbers))types.push('疑似证件号');
  if(/银行卡|银行账号|信用卡号|储蓄卡号/.test(text)||hasCard(numbers))types.push('疑似银行卡号');
  if(keyValue.test(text)||/(?<!oss)(?:api|access|secret|private)[ _-]?(?:key|token)|接口密钥/i.test(text))
    types.push('疑似接口密钥');
  return types;
}
export const archiveRisks=item=>sensitiveTypes(item.drive_path,item.title,item.body,item.transcript,item.organized);

// 当天公开保存只检查像凭据的值，允许叙述换证、补卡和忘记密码等日常经历。
export function inputRisks(value) {
  const text=normalize(value),numbers=text.replace(checksum,' '),types=[];
  // 先排除没有数字的文字。每个标志只向后找 24 个字符，候选值最多检查前 41 位。
  if(/\d/.test(text)&&/(?:密\s*[码碼]|口令|密钥|\b(?:password|passwd|pwd|passcode)\b)(?=[^\n]{0,64}\d)[^\n]{0,24}?(?<![a-z0-9])(?=[a-z0-9@#!_.$%*-]{0,40}\d)[a-z0-9@#!_.$%*-]{4}/i.test(text))
    types.push('密码');
  if(idDigits.test(numbers))types.push('证件号码');
  if(hasCard(numbers))types.push('银行卡号');
  if(keyValue.test(text)||/(?<!oss)(?:api|access|secret|private)[ _-]?(?:key|token)\s*[:=]\s*["']?[a-z0-9._-]{8,}/i.test(text))
    types.push('接口密钥');
  return types;
}
