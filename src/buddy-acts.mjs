// 小书童能自己办的事：格式写死，逐项核对。模型只能从这里挑一样，内容必须是主人这句话里的原字。
// 纯计算，不碰数据库和网络。东京那边有一份同样的副本，先查一遍再交过来；算数的是网站这一遍。
import {digest} from './security.mjs';

const line=value=>String(value||'').normalize('NFC').replace(/\s+/gu,' ').trim();
/** 主人自己说的那部分：引号里的、代码块、引用行、贴进来的长段都不算，免得别处抄来的「去做某事」被当成主人的意思。 */
export function ownWords(text) {
  let own=String(text||'').normalize('NFC').replace(/\r\n?/g,'\n').replace(/```[\s\S]*?(```|$)/g,'\n').replace(/^\s*[>│].*$/gm,'');
  own=own.replace(/「[^」]*(」|$)|『[^』]*(』|$)|“[^”]*(”|$)|"[^"]*("|$)|《[^》]*》/g,' ');
  const parts=own.split('\n').map(part=>part.trim()).filter(Boolean);
  // 长长的一篇多半是贴进来的，只认头一行和末一行。
  return own.length>300&&parts.length>2?parts[0]+'\n'+parts.at(-1):own;
}
const WANTS={
  todo:/待办|提醒|记得|别忘|不要忘|要做|todo|记一下|记下|记上|记个|记一[条件]|加一?[条个件]|安排/i,
  note:/碎碎念|随手记|记一笔|记一下|记下|记上|记录|记一?条/,
  find:/找|搜|有没有|想看|想读|下载|弄一?本/,
  save:/存|收下|放进|加进|要这|就要|下载|要第|第.{1,3}本/,
  remember:/记住|记着|记得|别忘|不要忘|以后/,
  forget:/忘掉|忘了|忘记|别记|不要记|不用记|删掉|去掉/,
};
const STOP=/(?:不要|不用|别|先不|不想|不必)(?:再)?(?:帮我|给我)?(?:记|加|找|搜|存|下载|提醒)/;
/** 主人这句话里有没有这层意思。 */
export function wants(text,kind) {
  const own=ownWords(text);
  return Object.hasOwn(WANTS,kind)&&WANTS[kind].test(own)&&(['forget','remember'].includes(kind)||!STOP.test(own));
}
/** 是不是主人的原字：按顺序最多分三段从原话里取，中间跳过的字里不能有「不、别、没」。 */
export function fromOwner(value,text) {
  const piece=line(value),all=line(text);
  if(!piece)return false;
  if(all.includes(piece))return true;
  const fit=(at,from,left)=>{
    if(at===piece.length)return true;
    if(!left)return false;
    for(let size=piece.length-at;size>=2;size--)
      for(let spot=all.indexOf(piece.slice(at,at+size),from);spot>=0;spot=all.indexOf(piece.slice(at,at+size),spot+1))
        if((!at||!/[不别没勿非]/.test(all.slice(from,spot)))&&fit(at+size,spot+size,left-1))return true;
    return false;
  };
  return piece.length<=300&&fit(0,0,3);
}
const only=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join()===keys;
const words=(value,max)=>typeof value==='string'&&value.isWellFormed()&&line(value).length>0&&value.length<=max&&!/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);
const realDay=value=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const later=(day,days)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);

/** 核对一个动作。对的返回整理好的一份，不对的返回 null，一律不办。today 是北京时间的今天。 */
export function checkAct(act,text,today) {
  if(!act||!wants(text,act.do))return null;
  if(act.do==='todo') {
    if(!only(act,'do,items')||!Array.isArray(act.items)||!act.items.length||act.items.length>5)return null;
    const items=[];
    for(const item of act.items) {
      if(!only(item,'date,text')||!words(item.text,500)||!fromOwner(item.text,text))return null;
      const date=item.date??today;
      if(!realDay(date)||date<today||date>later(today,730))return null;
      if(!items.some(row=>row.text===line(item.text)&&row.date===date))items.push({text:line(item.text),date});
    }
    return {do:'todo',items};
  }
  if(act.do==='note')return only(act,'do,text')&&words(act.text,2000)&&fromOwner(act.text,text)?{do:'note',text:act.text.trim()}:null;
  if(act.do==='find')return only(act,'do,text')&&words(act.text,80)&&!/\n/.test(act.text)&&fromOwner(act.text,text)?{do:'find',text:line(act.text)}:null;
  if(act.do==='save')return only(act,'do,n')&&Number.isInteger(act.n)&&act.n>0&&act.n<=20?{do:'save',n:act.n}:null;
  return null;
}
const COUNT=['','一','二','三','四','五','六','七','八','九','十'];
/** 主人说的是不是这一本：只有一本，或者说了第几本，或者说了书名。 */
export function picked(text,n,books) {
  const own=line(text),book=books[n-1];
  if(!book)return false;
  if(books.length===1)return true;
  return new RegExp('(?:^|[^\\d])'+n+'(?:[^\\d]|$)').test(own)||(n<=10&&new RegExp('第'+COUNT[n]+'(?![十百])').test(own))||n===2&&/第两/.test(own)||
    book.title.length>1&&own.includes(line(book.title))&&books.filter(other=>other.title===book.title).length===1;
}
/** 由这句话的编号算出来的编号：再来一次还是同一个，所以不会记两条。 */
export function derivedId(id,what) {
  const h=digest('buddy-act:'+id+':'+what);
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}
