// 选中文字后的深色浮条。手机上系统自己的菜单通常贴在选区上方，这条放在选区下方或屏幕底部，两边不打架。
import {el,button} from './common.mjs';
import {chapterRange,clearRange,isWord} from './reader-selection.mjs';

const glyph={
  copy:'M9 9h11v11H9zM5 15H4V4h11v1',mark:'M4 20h16M7 15l8-10 4 3-8 10-5 1z',think:'M4 5h16v11h-9l-4 4v-4H4z',
  keep:'M7 4h10v16l-5-4-5 4z',word:'M4 5q4-1 8 1 4-2 8-1v13q-4-1-8 1-4-2-8-1zM12 6v13',
  ask:'M6 10V8a6 6 0 0 1 12 0v2M10 8v1m4-1v1M2 11q5 0 10 3 5-3 10-3v8q-5 0-10 3-5-3-10-3z'
};
const labels={copy:'复制',mark:'划线',unmark:'删划线',think:'写想法',keep:'摘抄',word:'查词',ask:'问书童'};
export function order(quote){
  return isWord(quote)?['word','ask','copy','mark','think','keep']:['ask','copy','mark','think','keep','word'];
}
// text：可以选字的区域。pick(range) 取出选文；act(name,pick) 执行。scroller 滚动时浮条跟着走。
export function createPickMenu({ui,text,scroller,pick,act,enabled=()=>true}){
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
    const view=scroller.getBoundingClientRect();
    const top=Math.min(...all.map(r=>r.top)),bottom=Math.max(...all.map(r=>r.bottom));
    if(bottom<view.top||top>view.bottom){bar.style.visibility='hidden';return;}
    bar.style.visibility='';
    const {width,height}=bar.getBoundingClientRect(),gap=10,coarse=touch.matches||finger;
    const first=all.reduce((a,b)=>b.top<a.top?b:a),last=all.reduce((a,b)=>b.bottom>a.bottom?b:a);
    let y,anchor=first;
    if(coarse){
      // 选区手柄大约要让开三十像素。选区太靠上时系统菜单会翻到下面，这时停在底部。
      y=bottom+34;
      anchor=last;
      if(y+height>view.bottom-gap||top-view.top<56)y=view.bottom-height-gap;
    }else{
      y=top-height-gap;
      if(y<view.top+4){y=bottom+gap;anchor=last;}
      if(y+height>view.bottom-4)y=Math.max(view.top+4,view.bottom-height-gap);
    }
    const middle=anchor.left+anchor.width/2;
    bar.style.left=Math.round(Math.max(view.left+8,Math.min(middle-width/2,view.right-width-8)))+'px';
    bar.style.top=Math.round(y)+'px';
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
    show(value,()=>fixed.getClientRects());
  }
  const later=ms=>{clearTimeout(timer);timer=setTimeout(check,ms);};
  // 点浮条时不能让浏览器先收起选区。
  // 手机上按住浮条的这一下也会收起选区，等手指离开再判断。
  bar.addEventListener('pointerdown',event=>{event.preventDefault();held=true;});
  bar.addEventListener('mousedown',event=>event.preventDefault());
  const options={signal:ui.signal,passive:true};
  document.addEventListener('selectionchange',()=>{
    if(down)return;
    if(!enabled()){if(!bar.hidden)hide();return;}
    if(!current?.fixed)later(finger?260:120);
  },options);
  scroller.addEventListener('pointerdown',event=>{finger=event.pointerType!=='mouse';down=!finger;if(current?.fixed)hide();},options);
  window.addEventListener('pointerup',()=>{if(down){down=false;later(30);}},options);
  for(const type of ['pointerup','pointercancel'])window.addEventListener(type,()=>{if(held){held=false;later(300);}},options);
  window.addEventListener('pointercancel',()=>{down=false;},options);
  scroller.addEventListener('scroll',()=>{if(!bar.hidden)place();},options);
  window.addEventListener('resize',()=>{if(!bar.hidden)place();},options);
  bar.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();hide();clearRange(text);scroller.focus({preventScroll:true});}});
  return {hide,show:(value,where,names)=>show({...value,fixed:true},where,names),get open(){return !bar.hidden;}};
}
