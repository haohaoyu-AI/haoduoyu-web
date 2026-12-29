// 选中文字后的深色浮条。手机上系统自己的菜单通常贴在选区上方，这条放在选区下方或屏幕底部，两边不打架。
import {el,button} from './common.mjs';
import {chapterRange,clearRange,isWord} from './reader-selection.mjs';

const glyph={
  pin:'M6 3h12v18l-6-4.6L6 21z',
  copy:'M7.5 8.6a1.6 1.6 0 0 1 1.6-1.6h9.3A1.6 1.6 0 0 1 20 8.6v10.8a1.6 1.6 0 0 1-1.6 1.6H9.1a1.6 1.6 0 0 1-1.6-1.6zM4 17V5a2 2 0 0 1 2-2h11M11 12h5.5M11 16h4',
  mark:'M6.5 16.5 12 3.5l5.5 13M8.4 12h7.2M4 21h16',
  think:'M12 3.5c4.7 0 8 3.2 8 7.4 0 4.3-3.3 7.5-8 7.5-.9 0-1.7-.1-2.5-.3L5.7 20.5l.5-4.2C4.8 14.9 4 13 4 10.9c0-4.2 3.3-7.4 8-7.4zM8.7 11h.01M12 11h.01M15.3 11h.01',
  keep:'M10 6.5C7.2 7.5 5 9.8 5 13.5V17h5v-5H7.3M19 6.5c-2.8 1-5 3.3-5 7V17h5v-5h-2.7',
  word:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0M15.2 15.2 20.5 20.5',
  ask:'M7 10.2V8.5a5 5 0 0 1 10 0v1.7M10.3 8.7v.6M13.7 8.7v.6M3 11.8c3.5 0 6.3.7 9 2.2 2.7-1.5 5.5-2.2 9-2.2V19c-3.5 0-6.3.7-9 2.2-2.7-1.5-5.5-2.2-9-2.2zM12 14v7'
};
const labels={pin:'读到这里',copy:'复制',mark:'划线',unmark:'删划线',think:'写想法',keep:'摘抄',word:'查词',ask:'问书童'};
export function order(quote){
  return isWord(quote)?['word','ask','copy','mark','think','keep']:['ask','copy','mark','think','keep','word'];
}
// text：可以选字的区域。pick(range) 取出选文；act(name,pick) 执行。scroller 滚动时浮条跟着走。
// pane 给出没被顶栏、底栏盖住的上下边，不给就按 scroller 自己的。
export function createPickMenu({ui,text,scroller,pick,act,enabled=()=>true,pane=()=>scroller.getBoundingClientRect()}){
  const bar=el('div',null,'pick-menu');
  bar.setAttribute('role','toolbar');
  bar.setAttribute('aria-label','选中文字后');
  bar.hidden=true;
  ui.app.append(bar);
  const touch=matchMedia('(pointer:coarse)');
  let timer,current,rects,down=false,finger=false,held=false;
  function hide(){
    clearTimeout(timer);
    bar.hidden=true;
    current=rects=null;
  }
  function place(){
    const all=Array.from(rects?.()||[]).filter(r=>r.width||r.height);
    if(!all.length)return hide();
    const {left,right}=scroller.getBoundingClientRect(),{top:high,bottom:low}=pane(),view={left,right,top:high,bottom:low};
    const top=Math.min(...all.map(r=>r.top)),bottom=Math.max(...all.map(r=>r.bottom));
    if(bottom<view.top||top>view.bottom){bar.style.visibility='hidden';return;}
    bar.style.visibility='';
    const {width,height}=bar.getBoundingClientRect(),gap=12,coarse=touch.matches||finger;
    const first=all.reduce((a,b)=>b.top<a.top?b:a),last=all.reduce((a,b)=>b.bottom>a.bottom?b:a);
    // side 是尖角朝哪边。手机上离选区远，不画尖角。
    let y,anchor=first,side='';
    if(coarse){
      // 选区手柄大约要让开三十像素。选区太靠上时系统菜单会翻到下面，这时停在底部。
      y=bottom+34;
      anchor=last;
      if(y+height>view.bottom-gap||top-view.top<56)y=view.bottom-height-gap;
    }else{
      y=top-height-gap;
      side='down';
      if(y<view.top+4){y=bottom+gap;anchor=last;side='up';}
      if(y+height>view.bottom-4){y=Math.max(view.top+4,view.bottom-height-gap);side='';}
    }
    const middle=anchor.left+anchor.width/2,x=Math.round(Math.max(view.left+8,Math.min(middle-width/2,view.right-width-8)));
    bar.style.left=x+'px';
    bar.style.top=Math.round(y)+'px';
    bar.dataset.tail=side;
    bar.style.setProperty('--tail',Math.round(Math.max(20,Math.min(middle-x,width-20)))+'px');
  }
  function show(value,where,names=order(value.quote)){
    current=value;
    rects=where;
    bar.replaceChildren(...names.map(name=>{
      const item=button('',()=>{const chosen=current;hide();if(chosen)act(name,chosen);});
      item.dataset.act=name;
      item.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+glyph[name==='unmark'?'mark':name]+'"/></svg><span></span>';
      item.lastChild.textContent=labels[name];
      return item;
    }));
    bar.hidden=false;
    place();
  }
  function check(){
    clearTimeout(timer);
    if(held)return;
    if(!enabled())return hide();
    const range=chapterRange(text);
    if(!range){if(!current?.fixed)hide();return;}
    const value=pick(range);
    if(!value)return hide();
    if(value.tooLong){
      hide();
      return ui.notify('一次最多选 1000 字，缩短一点再试');
    }
    // 拖动手柄时选区节点一直在变，用克隆定位，手松开后再重算。
    const fixed=range.cloneRange();
    const names=order(value.quote);
    if(text.id==='text'&&Number.isInteger(value.paragraph))names.splice(3,0,'pin');
    show(value,()=>fixed.getClientRects(),names);
  }
  const later=ms=>{clearTimeout(timer);timer=setTimeout(check,ms);};
  // 点浮条时不能让浏览器先收起选区。
  // 手机上按住浮条的这一下也会收起选区，等手指离开再判断。
  bar.addEventListener('pointerdown',event=>{event.preventDefault();held=true;});
  bar.addEventListener('mousedown',event=>event.preventDefault());
  const options={signal:ui.signal,passive:true};
  function look(){
    if(down)return;
    if(!enabled()){if(!bar.hidden)hide();return;}
    if(!current?.fixed)later(finger?260:120);
  }
  document.addEventListener('selectionchange',look,options);
  scroller.addEventListener('pointerdown',event=>{finger=event.pointerType!=='mouse';down=!finger;if(current?.fixed)hide();},options);
  window.addEventListener('pointerup',()=>{if(down){down=false;later(30);}},options);
  for(const type of ['pointerup','pointercancel'])window.addEventListener(type,()=>{if(held){held=false;later(300);}},options);
  window.addEventListener('pointercancel',()=>{down=false;},options);
  scroller.addEventListener('scroll',()=>{if(!bar.hidden)place();},options);
  window.addEventListener('resize',()=>{if(!bar.hidden)place();},options);
  bar.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();hide();clearRange(text);scroller.focus({preventScroll:true});}});
  // look：能选字了再看一眼，之前选好的不漏掉。
  return {hide,look,show:(value,where,names)=>show({...value,fixed:true},where,names),get open(){return !bar.hidden;}};
}
