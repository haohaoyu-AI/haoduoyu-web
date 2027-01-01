// 选字浮条跟着真实选区摆放，优先在上方，放不下再到下方。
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
const labels={star:'收藏',pin:'续读',copy:'复制',mark:'划线',unmark:'删划线',think:'写想法',keep:'摘抄',word:'查词',ask:'问书童'};
export function order(quote){
  return isWord(quote)?['word','ask','copy','mark','think','keep']:['ask','copy','mark','think','keep','word'];
}
// 先让开选区和触摸手柄。挤不下时先缩间距，再换成一行文字按钮，不移动正文。
// view 扣掉了阅读栏，screen 是紧凑布局最后可以借用的屏幕范围。
export function menuPosition(lines,{width,height},view,touch,screen){
  const first=lines.reduce((a,b)=>a.top<b.top?a:b),last=lines.reduce((a,b)=>a.bottom>b.bottom?a:b);
  const above=first.top-height,below=last.bottom;
  const point=(line,y,tail='')=>{
    const middle=(line.left+line.right)/2;
    const x=Math.max(view.left,Math.min(middle-width/2,view.right-width));
    return {x,y,tail:touch||screen?'':tail,arrow:Math.max(20,Math.min(middle-x,width-20))};
  };
  // 手机上给选区上方的系统菜单留一行，靠近顶边时它可能出现在下方。
  const up=touch?64:12,down=touch?(first.top-view.top<56?64:34):12;
  if(above-up>=view.top)return point(first,above-up,'down');
  if(below+down+height<=view.bottom)return point(last,below+down,'up');
  if(above>=view.top+4)return point(first,Math.max(view.top,above-up));
  if(below+height+4<=view.bottom)return point(last,Math.min(view.bottom-height,below+down));
  if(!screen)return null;

  // 长选段占满一屏时，能借上下栏就借；宽窗还可以放到文字旁边。
  if(above>=screen.top)return point(first,screen.top);
  if(below+height<=screen.bottom)return point(last,screen.bottom-height);
  const left=Math.min(...lines.map(r=>r.left)),right=Math.max(...lines.map(r=>r.right));
  const y=Math.max(screen.top,Math.min(first.top,screen.bottom-height));
  if(right+8+width<=view.right)return {x:right+8,y};
  if(left-8-width>=view.left)return {x:left-8-width,y};
  // 极端情况下整屏都是选文。贴在盖字最少的一边，给另一端留出拖动空间。
  const covered=y=>lines.reduce((sum,r)=>sum+Math.max(0,Math.min(y+height,r.bottom)-Math.max(y,r.top))*r.width,0);
  const end=Math.max(screen.top,screen.bottom-height);
  return covered(screen.top)<covered(end)?point(first,screen.top):point(last,end);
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
    const area=scroller.getBoundingClientRect(),page=pane(),vv=window.visualViewport;
    const style=getComputedStyle(bar),safe=edge=>parseFloat(style.getPropertyValue('--safe-'+edge))||0;
    const x=vv?.offsetLeft||0,y=vv?.offsetTop||0;
    const left=Math.max(area.left,x+safe('left'))+8,right=Math.min(area.right,x+(vv?.width||innerWidth)-safe('right'))-8;
    const tutor=ui.app.querySelector('.tutor:not([hidden])')?.getBoundingClientRect();
    const stop=tutor&&tutor.left<=area.left?tutor.top:Infinity;
    const screen={top:Math.max(area.top,y+safe('top'))+4,
      bottom:Math.min(area.bottom,y+(vv?.height||innerHeight)-safe('bottom'),stop)-4};
    const high=Math.max(screen.top,page.top),low=Math.min(screen.bottom,page.bottom);
    const lines=Array.from(rects?.()||[]).filter(r=>r.width&&r.height&&r.bottom>high&&r.top<low&&r.right>left-8&&r.left<right+8);
    if(!lines.length||low<=high||left>=right){bar.style.visibility='hidden';return;}
    bar.style.visibility='';
    bar.style.maxWidth=(right-left)+'px';
    bar.removeAttribute('data-compact');
    const bounds={left,right,top:high+4,bottom:low-4},coarse=touch.matches||finger;
    let pos=menuPosition(lines,bar.getBoundingClientRect(),bounds,coarse);
    if(!pos){
      bar.setAttribute('data-compact','');
      pos=menuPosition(lines,bar.getBoundingClientRect(),bounds,coarse,screen);
    }
    bar.style.left=pos.x+'px';
    bar.style.top=pos.y+'px';
    bar.dataset.tail=pos.tail&&bar.scrollWidth<=bar.clientWidth?pos.tail:'';
    bar.style.setProperty('--tail',(pos.arrow||0)+'px');
  }
  function show(value,where,names=order(value.quote)){
    current=value;
    rects=where;
    bar.replaceChildren(...names.map(name=>{
      const item=button('',()=>{const chosen=current;hide();if(chosen)act(name,chosen);});
      item.dataset.act=name;
      item.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+glyph[name==='unmark'?'mark':name==='star'?'pin':name]+'"/></svg><span></span>';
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
    if(text.id==='text'&&Number.isInteger(value.paragraph))names.splice(2,0,'pin','star');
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
  function reposition(){if(!bar.hidden&&!held)place();}
  scroller.addEventListener('scroll',reposition,options);
  window.addEventListener('resize',reposition,options);
  window.visualViewport?.addEventListener('resize',reposition,options);
  window.visualViewport?.addEventListener('scroll',reposition,options);
  ui.app.addEventListener('transitionend',e=>{if(e.target.matches('.reader-bar'))reposition();},options);
  const observer=new ResizeObserver(reposition);
  observer.observe(text);
  if(text!==scroller)observer.observe(scroller);
  ui.signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  bar.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();hide();clearRange(text);scroller.focus({preventScroll:true});}});
  // look：能选字了再看一眼，之前选好的不漏掉。
  return {hide,look,show:(value,where,names)=>show({...value,fixed:true},where,names),get open(){return !bar.hidden;}};
}
