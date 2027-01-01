import {guideRows,selectedRows} from './reading-guide.mjs';

// 只接受单调递增的明确编号。允许中间缺行，绝不按返回顺序猜测。
export function numbered(text,count){
  const result=new Map();
  let last=0;
  for(const line of text.split(/\r?\n/u)){
    if(!line.trim())continue;
    const match=/^【([1-9]\d*)】(.*)$/u.exec(line.trim());
    if(!match||+match[1]<=last||+match[1]>count||/【\s*\d+\s*】/u.test(match[2]))return new Map();
    last=+match[1];
    if(match[2].trim())result.set(last-1,match[2].trim());
  }
  return result;
}
export function decodeRow(value,pure,prefs,end){
  if(typeof value!=='string'||!value.trim())return;
  if(pure)return value==='略'?undefined:value;
  const rows=prefs.mode==='智能'?guideRows([value]):selectedRows([value],prefs.chosen,[end],prefs.mode==='混合');
  return rows?.[0]; // null 是合法留白，undefined 才需要补。
}

function preceding(span){
  const prev=span.parentElement.previousElementSibling;
  const lead=[prev?.previousElementSibling,prev].filter(node=>node?.matches('p')).map(node=>node.textContent);
  let prefix='';
  for(let node=span.previousElementSibling;node&&prefix.length<400;node=node.previousElementSibling)prefix=node.textContent+prefix;
  return [...lead,prefix].join(' ').trim().slice(-400);
}
export function quoteFor(batch,pure){
  const quote=batch.map((span,i)=>{
    const marked='【'+(i+1)+'】'+span.textContent.trim();
    if(pure)return marked;
    return (span.previousElementSibling?'':'段首 ')+marked+(span.nextElementSibling?'':' （段末）');
  }).join('\n');
  const before=!pure&&preceding(batch[0]).replace(/[【】]/gu,'');
  return before?'前文（仅供理解）：'+before+'\n'+quote:quote;
}

// 只保存七天内的普通回答。键不落原文、账号和偏好，缓存不可用时照常阅读。
const name='hdy-inline-v1';
export async function rowKeys(scope,model,fields,prefs,batch){
  if(!scope?.scope||!scope.bookId||!Number.isInteger(scope.chapter)||!model||!globalThis.crypto?.subtle)return [];
  return Promise.all(batch.map(async span=>{
    const key=JSON.stringify([scope,model,fields,prefs,preceding(span),span.textContent,!span.previousElementSibling,!span.nextElementSibling]);
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  })).catch(()=>[]);
}
export function cacheRows(entries=[],now=Date.now()){
  try{
    const saved=JSON.parse(localStorage.getItem(name)||'[]');
    const rows=new Map(saved.filter(([,item])=>item?.until>now&&typeof item.value==='string'));
    for(const [key,value] of entries)if(key&&value.length<=1200){
      rows.delete(key);
      rows.set(key,{value,until:now+7*86400000});
    }
    while(rows.size>256)rows.delete(rows.keys().next().value);
    if(entries.length||rows.size!==saved.length)localStorage.setItem(name,JSON.stringify([...rows]));
    return new Map([...rows].map(([key,item])=>[key,item.value]));
  }catch{return new Map();}
}
