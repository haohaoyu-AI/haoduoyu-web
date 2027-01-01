import {button,el} from './common.mjs';
import {sentenceEnd} from './known.mjs';

// 足迹只随已有的进度记录走，不另存原文，也不把上一条的历史递归装入。
export function footprint(old,next,point,at,device){
  const {paragraph=null,start=0,gap=0,length}=point||{};
  const now={chapter:next.chapter,offset:next.offset,progress:next.progress,paragraph,start,gap,length,at,device};
  const past=Array.isArray(old?.history)?old.history:[];
  const history=[now,...past.filter(p=>p&&!(p.chapter===now.chapter&&
    (paragraph===null?p.offset===now.offset:p.paragraph===paragraph&&p.start===start)))].slice(0,20);
  return {...point,device,history};
}

export function passage(doc,chapter,anchor){
  const {paragraph,start,length}=anchor||{};
  const line=doc.chapters[chapter]?.paragraphs?.[paragraph];
  if(!line||!Number.isInteger(start)||start<0||start>=line.length)return '';
  return line.slice(start,length>0?start+length:sentenceEnd(line,start+1));
}

export function resumeSection(doc,row,go,add){
  const root=el('section',null,'resume-section');
  const item=(p,last=false)=>{
    const title=doc.renderPage?'第 '+(p.chapter+1)+' 页':doc.chapters[p.chapter]?.title;
    const entry=button('',()=>go(p),'resume-entry');
    const when=p.at?new Date(p.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
    entry.append(el('b',last?'上次读到 · 回到这句 →':title),
      el('small',[last&&title,Math.floor(p.progress||0)+'%',when,p.device].filter(Boolean).join(' · ')));
    const quote=passage(doc,p.chapter,p);
    if(quote)entry.append(el('span',quote));
    return entry;
  };
  if(row.updatedAt)root.append(item({...row.anchor,chapter:row.chapter,offset:row.offset,progress:row.progress,at:row.readAt||row.updatedAt},true));
  else root.append(el('p','上次读到 · 还没有阅读记录'));
  const history=row.anchor?.history;
  if(Array.isArray(history)&&history.length){
    const details=el('details');
    details.append(el('summary','最近足迹 · '+history.length));
    for(const p of history.slice(0,20))if(p&&doc.chapters[p.chapter])details.append(item(p));
    root.append(details);
  }
  const head=el('div');
  head.append(el('strong','收藏的书签'),button('＋ 收藏此处',add,'text-button'));
  root.append(head);
  return root;
}
