// 只跟读者停下来的这一段。沿用回答卡的订阅队列、个人记忆授权和缓存。
// 自动讲解不挤掉整本书的追问历史，关书童时也不保留开启状态。
import {button,el} from './common.mjs';
import {deep,prompts} from './prompts.mjs';

export function createLecture({head,body,target,signal,start,show}){
  const stage=el('div',null,'lecture');
  stage.setAttribute('aria-live','polite');
  body.append(stage);
  let running=false,current;
  const toggle=button('讲书',()=>{
    if(running){
      pause();
      current?.stop?.();
      return;
    }
    running=true;
    toggle.textContent='暂停讲书';
    toggle.setAttribute('aria-pressed','true');
    target.refresh();
    turn(target.current());
  },'lecture-toggle');
  toggle.title='讲解当前段落，翻到新段停稳后接着讲 · 走订阅额度';
  toggle.setAttribute('aria-pressed','false');
  head.querySelector('h2').after(toggle);
  if(start)queueMicrotask(()=>{if(!signal.aborted)toggle.click();});
  function pause(){
    running=false;
    toggle.textContent='继续讲书';
    toggle.setAttribute('aria-pressed','false');
  }
  function clear(){
    current?.controller.abort();
    current=null;
    stage.replaceChildren();
  }
  signal.addEventListener('abort',clear,{once:true});
  function turn(point){
    if(!running||signal.aborted)return;
    if(!point){clear();return;}
    // 同一段露出的字数受行宽、译文、工具栏影响，不据此重新提问。
    if(current&&current.point.chapter===point.chapter&&current.point.paragraph===point.paragraph&&!current.retry)return;
    clear();
    const controller=new AbortController();
    const lesson=current={controller,point,pause(){
      if(controller.signal.aborted)return;
      lesson.retry=true;
      pause();
    }};
    show({id:'lecture',kind:'part',label:'讲书',loose:true,lesson,
      build:()=>({quote:point.quote,chapterTitle:point.chapterTitle.slice(0,300),question:prompts.part,deep:deep.part})},stage);
    body.scrollTop=0;
  }
  return {turn,point:()=>current?.point};
}
