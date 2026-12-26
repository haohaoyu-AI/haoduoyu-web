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
  return {$,panel,notify,root,signal,app};
}
