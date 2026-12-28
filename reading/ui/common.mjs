export function el(name,text,style){
  const node=document.createElement(name);
  if(text!=null)node.textContent=text;
  if(style)node.className=style;
  return node;
}
export function button(label,fn,style){
  const node=el('button',label,style);
  node.type='button';
  node.onclick=fn;
  return node;
}
export const closeIcon='<svg viewBox="0 0 24 24" aria-hidden="true" class="icon"><path d="M5 5l14 14M5 19 19 5"/></svg>';
// 每次打开有自己的节点和监听器。上次打开的异步操作不会读写新书房。
export function createUI(root,signal){
  const $=id=>root.getElementById(id);
  let timer;
  function notify(message){
    if(signal.aborted)return;
    $('toast').textContent=message;
    $('toast').hidden=false;
    clearTimeout(timer);
    timer=setTimeout(()=>$('toast').hidden=true,3700);
  }
  function panel(title,...nodes){
    if(signal.aborted)return;
    $('panel-title').textContent=title;
    $('panel-body').replaceChildren(...nodes);
    $('panel').showModal();
  }
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  $('close').onclick=()=>$('panel').close();
  $('panel').addEventListener('click',event=>{
    if(event.target!==$('panel'))return;
    const rect=$('panel').getBoundingClientRect();
    if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)$('panel').close();
  });
  const app=root.body||$('reading-app');
  app.classList.add('reading-surface');
  // 有的 WebView 不给剪贴板接口，退回到老办法。
  async function copy(text){
    try{await navigator.clipboard.writeText(text);}
    catch{
      const area=el('textarea');
      area.value=text;
      area.className='copy-area';
      app.append(area);
      area.select();
      const done=document.execCommand('copy');
      area.remove();
      if(!done)return notify('没有复制成功，请用系统菜单复制');
    }
    notify('已复制');
  }
  return {$,panel,notify,copy,root,signal,app};
}
