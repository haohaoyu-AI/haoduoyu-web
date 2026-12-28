// 微信读书读过的书：封面、进度、划线和想法。没有正文的书点开先看这里。
import {el,button} from './common.mjs';
import {icon,jacket} from './art.mjs';
import {notesOf} from './shelf.mjs';

const order=item=>[item.ch?.[0]||0,Number(/^\d+/.exec(item.range||'')?.[0]||0)];
// 按章归好，同一章里按原文先后。想法和划线是同一句时并成一条。
export function chaptersOf(read){
  const items=[...(read.marks||[]).map(m=>({text:m.text,date:m.date,ch:m.ch,range:m.range,notes:[]}))];
  for(const thought of read.thoughts||[]){
    const same=thought.quote&&items.find(i=>i.text===thought.quote&&i.ch?.[0]===thought.ch?.[0]);
    if(same)same.notes.push(thought);
    else items.push({text:thought.quote||'',date:thought.date,ch:thought.ch,range:thought.range,notes:[thought]});
  }
  items.sort((a,b)=>{const [x,m]=order(a),[y,n]=order(b);return x-y||m-n;});
  const chapters=[];
  for(const item of items){
    const title=item.ch?.[1]||'全书';
    if(chapters.at(-1)?.title!==title)chapters.push({title,index:item.ch?.[0]||0,items:[]});
    chapters.at(-1).items.push(item);
  }
  return chapters;
}
export const wereadLink=read=>/^https:\/\/weread\.qq\.com\/[\w/?=&%.-]*$/.test(read?.link||'')?read.link:'';
// 每条划线是一段可以选字的文字。pick 有值时整条可以点，弹出同一条菜单。
export function recordList(read,{onItem,jump}={}){
  const list=el('div',null,'record-list');
  for(const chapter of chaptersOf(read)){
    list.append(el('h3',chapter.title));
    for(const item of chapter.items){
      const node=el('article',null,'record-item');
      if(item.text){
        const quote=el('p',item.text,'record-quote');
        node.append(quote);
        if(onItem){
          node.tabIndex=0;
          node.setAttribute('role','button');
          node.setAttribute('aria-label','对这条划线做什么：'+item.text.slice(0,40));
          const act=()=>onItem(item,chapter,quote);
          node.onclick=()=>{if(!String(node.getRootNode().getSelection?.()||window.getSelection()))act();};
          node.onkeydown=event=>{if(event.target===node&&['Enter',' '].includes(event.key)){event.preventDefault();act();}};
        }
      }
      for(const note of item.notes)node.append(el('p','我的想法 · '+note.text,'record-thought'));
      const foot=el('small',item.date||'','muted');
      node.append(foot);
      if(jump&&item.text)foot.append(button('看原文',event=>{event.stopPropagation();jump(item,chapter);},'text-button'));
      list.append(node);
    }
  }
  return list;
}
export function recordPage(book,{cover,onItem,own,onOwn}){
  const read=book.read,page=el('div',null,'record-page');
  const head=el('header',null,'record-head');
  const art=jacket(book);
  cover(book,art);
  const about=el('div');
  const progress=read.state==='读完'?'已读完':read.progress>0?'读到 '+read.progress+'%':read.state||'';
  const hours=read.minutes>=60?Math.floor(read.minutes/60)+' 小时 '+read.minutes%60+' 分钟':read.minutes?read.minutes+' 分钟':'';
  about.append(el('h1',book.title),el('p',book.author||'作者不详','muted'),
    el('p',[progress,hours&&'读了 '+hours,read.last&&'最近 '+read.last].filter(Boolean).join(' · ')));
  const link=wereadLink(read);
  if(link){
    const go=el('a','继续读','primary');
    go.href=link;
    go.target='_blank';
    go.rel='noopener noreferrer';
    go.append(el('small','去微信读书'));
    about.append(go);
  }
  about.append(el('p','把这本书的 EPUB、TXT 或 PDF 放进云盘「好多鱼书房」，就能在这里直接读。','muted'));
  head.append(art,about);
  page.append(head);
  if(own)page.append(button('我在这里写的 '+own+' 条',onOwn,'line'));
  if(notesOf(book))page.append(el('h2','划线和想法 '),recordList(read,{onItem}));
  else page.append(el('p','这本还没有划线和想法。','muted'));
  return page;
}
export {icon};
