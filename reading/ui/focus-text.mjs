import {textPoint} from './reader-selection.mjs';
import {sentenceStart,sentenceEnd} from './known.mjs';

// 浏览器在 ShadowRoot 内不一定能从坐标给出光标。按这一段的文字矩形找最近的字，不依赖字号和行数。
function character(line,x,y){
  const value=line.textContent;
  if(!value.length)return;
  const cursor=document.createRange();
  const rect=i=>{
    const [node,at]=textPoint(line,i);
    cursor.setStart(node,at);cursor.setEnd(node,at+1);
    return cursor.getBoundingClientRect();
  };
  let lo=0,hi=value.length-1;
  while(lo<hi){
    const mid=(lo+hi)>>1,box=rect(mid);
    if(box.bottom<y||box.top<=y&&box.right<x)lo=mid+1;
    else hi=mid;
  }
  let best=lo,distance=Infinity;
  for(let n=Math.max(0,lo-1);n<=Math.min(value.length-1,lo+1);n++){
    const box=rect(n);
    const delta=Math.max(0,box.left-x,x-box.right)+Math.max(0,box.top-y,y-box.bottom)*2;
    if(delta<distance){best=n;distance=delta;}
  }
  if(distance>28)return;
  return best&&/[\udc00-\udfff]/u.test(value[best])?best-1:best;
}
function point(line,paragraph,at){
  const value=line.textContent;
  if(!value||at===undefined)return;
  const first=Math.max(0,sentenceStart(value,at),at-90);
  const from=first+(/^\s*/u.exec(value.slice(first))[0].length);
  const end=sentenceEnd(value,at+1);
  const quote=value.slice(from,end).trimEnd();
  return quote?{paragraph,start:from,quote,focus:Math.max(0,at-from)}:undefined;
}
export function clickedLine(text,event){
  const p=event.target.closest('p');
  if(!p||!text.contains(p))return;
  const index=Array.prototype.indexOf.call(text.getElementsByTagName('p'),p);
  if(index>=0)return point(p,index,character(p,event.clientX,event.clientY));
}

// 只摘画面内的字。优先点过、明确停留过的段落，其次是上次停下的句子，最后取靠近中间的候选段落。
export function onPage({lines,first,top,bottom},chosen,hover,bookmarks,visibleStart){
  const options=[],middle=top+(bottom-top)*.42;
  for(let i=first;i<lines.length;i++){
    const line=lines[i],box=line.getBoundingClientRect();
    if(box.top>=bottom)break;
    if(Math.min(bottom,box.bottom)-Math.max(top,box.top)<12)continue;
    const from=box.top<top?visibleStart(line,top):0,until=box.bottom>bottom?visibleStart(line,bottom):line.textContent.length;
    const explicit=chosen?.paragraph===i&&chosen.start+chosen.focus>=from&&chosen.start+chosen.focus<until?chosen:null;
    const guess=explicit||hover?.paragraph===i&&hover.start+hover.focus>=from&&hover.start+hover.focus<until&&hover;
    const anchor=p=>p.start+(p.focus||0);
    const bookmark=bookmarks.find(p=>p.paragraph===i&&anchor(p)>=from&&anchor(p)<until);
    const at=guess?guess.start+guess.focus:bookmark?anchor(bookmark):from;
    const start=Math.max(from,Math.min(at-120,Math.max(from,until-640)));
    const quote=line.textContent.slice(start,Math.min(until,start+640)).trimEnd();
    if(!quote.trim())continue;
    const score=explicit?-4:guess?-3:bookmark?-2:Math.max(0,box.top-middle,middle-box.bottom);
    options.push({paragraph:i,start,quote,score,explicit:!!explicit});
  }
  return options.sort((a,b)=>a.score-b.score).slice(0,8);
}
