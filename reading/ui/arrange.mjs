import {guideTopics} from '../preferences.mjs';
import {el,button} from './common.mjs';
import {category,seriesOf,shelfRows} from './shelf.mjs';
import {jacket} from './art.mjs';

// 平时只显示封面。点「整理」后才出现多选和批量操作，套书此时展开成单卷。
export function createOrganizer({ui,preferences,all,render,draw,choose,cover,read}){
  const {$,notify,panel}=ui,selected=new Set(),bar=$('organize-bar'),switcher=$('organize');
  let active=false,saving=false,visible=[];
  const items=()=>all().filter(book=>selected.has(book.id));
  function reset(){active=false;selected.clear();draw();}
  const run=async(area,value,list=items())=>{
    if(!list.length||saving)return;
    saving=true;
    try{
      const changes=list.map(book=>[area+':'+book.id,value]);
      if(await preferences.save(changes)){
        $('panel').close();
        reset();
        notify(area==='series'?(value==='-'?'已单独显示':value?'已放入「'+value+'」':'已恢复自动分组'):
          value?'已将 '+list.length+' 本移到「'+value+'」':'已恢复按进度归类');
      }
    }catch(err){notify(err.message);}
    finally{saving=false;}
  };
  function group(){
    const input=el('input'),form=el('form',null,'series-form'),samples=el('div',null,'series-samples');
    input.placeholder='系列名称';
    input.setAttribute('aria-label','系列名称');
    input.maxLength=60;
    const guesses=items().map(book=>seriesOf(book)?.name||'');
    if(guesses.every(n=>n===guesses[0]))input.value=guesses[0]||'';
    const names=[...new Set(all().map(b=>read(b,'series')).filter(s=>s&&s!=='-'))];
    for(const name of names)samples.append(button(name,()=>{input.value=name;input.focus();},'line'));
    const ok=el('button','放入系列','primary');
    ok.type='submit';
    form.onsubmit=e=>{
      e.preventDefault();
      const name=input.value.trim();
      if(!name||name==='-'){input.focus();return;}
      if(items().length===1&&!names.includes(name))return notify('新建一个系列至少要选两本书');
      void run('series',name);
    };
    form.append(input,ok);
    panel('整理系列',el('p','已选 '+items().length+' 本。每卷保留自己的进度和笔记。','muted'),form,samples,
      button('单独显示',()=>void run('series','-'),'line'),button('恢复自动分组',()=>void run('series',null),'text-button'));
    input.focus();
  }
  function move(){
    panel('移动 '+items().length+' 本书',...['读完','在读','未读'].map(label=>button('移到「'+label+'」',()=>void run('state',label),'line')),
      button('重新跟随阅读进度',()=>void run('state',null),'text-button'));
  }
  function resolve(){
    const row=preferences.conflicts()[0];
    if(!row)return;
    const [area,id]=row.key.split(':'),book=all().find(b=>b.id===id);
    const topic=area.startsWith('guide-')&&guideTopics[area.slice(6)];
    const label=data=>data===null?'默认':typeof data==='string'?(data==='-'?'单独显示':data):
      area==='deskControls'?'联网'+(data.web?'开':'关')+' · 陪读'+(data.guide?'开':'关'):
      data.text||[data.style,data.notes?'碎碎念':'',data.diary?'日记':'',data.learn?'学习偏好':'',data.quiet?'暂停关联':''].filter(Boolean).join(' · ')||'默认设置';
    const decide=async keep=>{
      try{
        await preferences.save(keep?[[row.key,row.value]]:[],row.stamp);
        $('panel').close();if(preferences.conflicts().length)resolve();
      }catch(error){notify(error.message);}
    };
    panel('两台设备改了同一项',el('p',topic?topic+' · '+(id==='all'?'所有书籍':book?.short||id):book?.short||({deskControls:'书桌开关',memory:'小书童的记忆',tutor:'小书童偏好'})[area]||'书架归类'),
      button('保留本机 · '+label(row.value),()=>void decide(true),'line'),
      button('保留另一台 · '+label(preferences.get(row.key)),()=>void decide(false),'line'));
  }
  function tools(){
    const conflicts=preferences.conflicts().length;
    switcher.textContent=active?'完成':conflicts?'整理 · '+conflicts:'整理';
    switcher.setAttribute('aria-pressed',String(active));
    switcher.setAttribute('aria-label',active?'完成整理':'整理书架');
    bar.hidden=!active;
    if(!active)return bar.replaceChildren();
    const n=items().length,full=visible.length>0&&visible.every(b=>selected.has(b.id));
    const toggle=button(full?'取消全选':'全选',()=>{
      for(const book of visible)if(full)selected.delete(book.id);else selected.add(book.id);
      draw();
    },'control');
    const action=(label,fn,cls='line')=>{const btn=button(label,fn,cls);btn.disabled=!n||saving;return btn;};
    bar.replaceChildren(el('span','已选 '+n+' 本'),toggle,action('标为读完',()=>void run('state','读完'),'primary'),action('移动',move),action('系列',group));
    if(conflicts)bar.append(button('核对 '+conflicts+' 项',resolve,'line'));
  }
  switcher.onclick=()=>{active=!active;selected.clear();draw();};
  function volumePanel(row){
    const list=el('div',null,'volumes');
    for(const book of row.books){
      const open=button('',()=>{$('panel').close();choose(book);},'volume');
      const art=jacket(book),v=seriesOf(book);
      cover(book,art);
      const info=el('span'),progress=book.now.progress;
      const volume=v&&(v.name===row.name||row.books.every(b=>seriesOf(b)?.key===v.key))?v.volume:'';
      const title=volume?(/^\d+$/.test(volume)?'第 '+volume.padStart(2,'0')+' 卷':volume+'卷'):book.short;
      const label=category(book)+(progress>0&&progress<100?' · '+Math.round(progress*10)/10+'%':'');
      open.title=book.title;
      open.setAttribute('aria-label','打开《'+book.title+'》 · '+label);
      info.append(el('strong',title),el('small',label));
      open.append(art,info,el('b','›'));
      open.dataset.book=book.id;
      list.append(open);
    }
    panel(row.name,list,button('单独显示这 '+row.books.length+' 册',()=>void run('series','-',row.books),'text-button'));
  }
  function seriesCard(row){
    const node=el('article',null,'book series'),open=button('',()=>volumePanel(row),'open');
    const featured=row.books.find(book=>category(book)==='在读')||row.books[0];
    const art=jacket({...featured,short:row.name.replace(/（.*$/u,'')||row.name}),stack=el('span',null,'stack'),n=row.books.length,done=row.books.filter(b=>category(b)==='读完').length;
    cover(featured,art);stack.append(art,el('span',n+' 册','volumes-count'));
    open.dataset.book=featured.id;
    open.setAttribute('aria-label','选择《'+row.name+'》的分卷，共 '+n+' 册');
    const volume=seriesOf(featured)?.volume;
    const progress=category(featured)==='在读'?(volume?'在读 · '+(/^\d+$/.test(volume)?'第 '+volume+' 卷':volume+'卷'):'在读'):'';
    open.append(stack,el('strong',row.name),el('span',row.books.find(b=>b.author)?.author||'系列','author'),
      el('small',progress||(done===n?'读完':done?'已读完 '+done+' 册':''),'hint'));
    node.append(open);
    return node;
  }
  function item(book){
    const node=render(book);
    if(!active)return node;
    node.querySelector('.same')?.remove();
    const control=node.querySelector('.open');
    control.setAttribute('aria-label','选择《'+book.title+'》');
    control.setAttribute('aria-pressed',String(selected.has(book.id)));
    control.onclick=()=>{
      if(selected.has(book.id))selected.delete(book.id);else selected.add(book.id);
      control.setAttribute('aria-pressed',String(selected.has(book.id)));tools();
    };
    return node;
  }
  function cards(books,searching){
    visible=books;
    tools();
    return (active||searching?books.map(book=>({book})):shelfRows(books,b=>read(b,'series')))
      .map(row=>row.book?item(row.book):seriesCard(row));
  }
  return {active:()=>active,reset,cards};
}
