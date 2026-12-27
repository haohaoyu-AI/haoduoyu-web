// 书架里只读这些读书片段。书房使用独立的弹窗，合上心得时不能打断原页或退出书房。
import {workspaceCall,noteScope} from './note-workspace-api.mjs';
import {quoteWithMark,shelfRows} from './note-workspace-view.mjs';

export function mountBookExcerpts(dialog,root,signal){
  const location=root.getElementById('resume'),scope=noteScope();
  if(!location||!scope)return;
  const launch=document.createElement('button');
  launch.type='button';launch.className='line';launch.textContent='读书心得';
  launch.setAttribute('aria-haspopup','dialog');
  location.after(launch);
  const panel=document.createElement('dialog');
  panel.className='nw-book-sheet nw-sheet';
  panel.setAttribute('aria-label','读书心得');
  dialog.prepend(panel);
  let generation=0,reading=false,detail=0;
  const active=t=>t===generation&&panel.open&&!signal.aborted&&scope===noteScope()&&panel.isConnected;
  const find=q=>panel.querySelector(q);
  function close(){
    generation++;reading=false;
    panel.close();panel.replaceChildren();launch.focus({preventScroll:true});
  }
  function back(){
    if(!panel.open)return false;
    if(reading){
      reading=false;detail++;
      find('.nw-content').hidden=false;
      find('.nw-detail').replaceChildren();
      find('.nw-return').textContent='回书房';
      find('.nw-list button')?.focus({preventScroll:true});
    }else close();
    return true;
  }
  async function shelf(){
    const seq=++generation;
    reading=false;
    panel.innerHTML=`<div class="nw-line"><h2>读书心得</h2><button class="btn nw-return" type="button">回书房</button></div>
      <section class="nw-content"><p class="nw-hint">来自碎碎念，点开查看原句。</p>
        <div class="nw-shelf"><div class="nw-list"></div></div><p class="nw-state" role="status">正在读取…</p>
        <button class="btn nw-next" type="button" hidden>查看更多</button></section><section class="nw-detail"></section>`;
    find('.nw-return').onclick=back;
    panel.showModal();
    const list=find('.nw-list'),notice=find('.nw-state'),more=find('.nw-next');
    let before=null;
    const read=async()=>{
      more.disabled=true;
      try{
        const result=await workspaceCall({shelf:'book',...(before?{before}:{})},null,{scope});
        if(!active(seq))return;
        list.insertAdjacentHTML('beforeend',shelfRows(result.items));
        notice.textContent=list.childElementCount?'':'在碎碎念点「整理」，选择「读书心得」保存后就能在这里看到原话。';
        before=result.next;more.hidden=!before;
      }catch(error){if(active(seq)){notice.textContent='暂时没有读到，请重试。';more.hidden=false;more.textContent='重试';}}
      finally{more.disabled=false;}
    };
    more.onclick=read;
    list.onclick=async event=>{
      const button=event.target.closest('button[data-nw-source]');
      if(!button||!active(seq)||reading||more.disabled)return;
      const target=find('.nw-detail');
      reading=true;
      const step=++detail;
      find('.nw-content').hidden=true;find('.nw-return').textContent='返回心得';
      target.textContent='正在打开原文…';
      try{
        const {note,references}=await workspaceCall({note:button.dataset.nwSource},null,{scope});
        if(!active(seq)||!reading||step!==detail)return;
        const part=references.find(r=>r.id===button.dataset.nwPoint);
        target.innerHTML=`<p>${part&&!part.changed?'碎碎念原文':'原文有改动，请核对'}</p>
          <div class="nw-original" tabindex="0">${quoteWithMark(note,part)}</div>`;
        find('.nw-original').focus({preventScroll:true});
        find('mark')?.scrollIntoView({block:'center'});
      }catch(error){if(active(seq)&&reading&&detail===step)target.textContent='没有读到这条碎碎念，请返回后重试。';}
    };
    await read();
  }
  panel.addEventListener('cancel',event=>{event.preventDefault();event.stopPropagation();back();});
  signal.addEventListener('abort',()=>{generation++;panel.remove();},{once:true});
  launch.onclick=()=>{if(scope===noteScope()&&!panel.open)void shelf();};
  return {back};
}
