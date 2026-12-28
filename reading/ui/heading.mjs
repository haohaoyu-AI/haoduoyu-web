// 章名开头的号单独放进方块：「六 某某」「第六章 某某」「6 某某」。原来的字一个不少，拼起来和原来一样。
import {el} from './common.mjs';

const figures='〇零一二三四五六七八九十百千两廿卅';
const named=new RegExp('^\\s*第\\s*(['+figures+'\\d]{1,6})\\s*(?:[章回][\\s：:、.．·—-]*|(?:部分|[节節卷篇部集讲講课課话話幕])[\\s：:、.．·—-]+)(?=\\S)','u');
const english=/^\s*(?:chapter|part)\s+(\d{1,3}|[ivxlc]{1,6})(?:\s*[.:：—-]\s*|\s+)(?=\S)/iu;
const marked=new RegExp('^\\s*(['+figures+']{1,4}|\\d{1,3})\\s*(?:[、．：]|[.:](?!\\d))\\s*(?=\\S)','u');
const spaced=new RegExp('^\\s*(['+figures+']{1,4}|\\d{1,3})\\s+(?=\\S)','u');
// 「24 小时」「一 个人」这种，前面的字是数量。同一本里另有前一号或后一号，才当成章号。
const unit=/^(?:[个位种次岁年月日天周代世倍万亿元块只条本件座人点时分秒度里米]|小时|分钟|公里)/u;
const worth=text=>{
  if(/^\d+$/.test(text))return Number(text);
  let sum=0,digit=0;
  for(const c of text){
    const n='零一二三四五六七八九'.indexOf(c),ten={十:10,百:100,千:1000,廿:20,卅:30}[c];
    if(n>=0)digit=n;
    else if(c==='两')digit=2;
    else if(ten>10&&ten<100){sum+=ten;digit=0;}
    else if(ten){sum+=(digit||1)*ten;digit=0;}
  }
  return sum+digit;
};
// 返回 {no, lead, rest}：方块里的号、号连同后面的分隔、剩下的章名。没有号就返回 null。
export function splitTitle(title,titles=[]){
  const text=String(title||'');
  // 「第一卷 风起 · 第六章 某某」一行里两个号，放哪个都不对，照原样显示。
  if(/\S\s*·\s*第[^·]{1,8}[章回]/u.test(text))return null;
  const sure=named.exec(text)||english.exec(text)||marked.exec(text),loose=!sure&&spaced.exec(text);
  const found=sure||loose;
  if(!found)return null;
  const rest=text.slice(found[0].length),no=found[1];
  if(loose&&unit.test(rest)){
    const near=new Set(titles.map(t=>spaced.exec(String(t))?.[1]).filter(Boolean).map(worth)),at=worth(no);
    if(!near.has(at-1)&&!near.has(at+1))return null;
  }
  return {no:no.toUpperCase(),lead:found[0],rest};
}
// 整个章名仍是标题里的文字，读屏和笔记拿到的都是原来那一句；方块里的号只是画出来的。
export function chapterHeading(title,titles){
  const parts=splitTitle(title,titles),node=el('h1');
  if(!parts){node.textContent=title;return node;}
  const box=el('span',parts.lead,'chapter-no'),wide=Array.from(parts.no).reduce((n,c)=>n+(c.charCodeAt(0)<256?.58:1),0);
  box.dataset.no=parts.no;
  // 两三个字的号缩小一点，方块还是那么大。
  if(wide>1.25)box.style.setProperty('--fit',String(Math.max(.5,Math.round(145/wide)/100)));
  node.setAttribute('aria-label',title);
  node.append(box,el('span',parts.rest,'chapter-name'));
  return node;
}
