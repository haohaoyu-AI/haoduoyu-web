export const $=id=>document.getElementById(id);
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
let timer;
export function notify(message){
  $('toast').textContent=message;
  $('toast').hidden=false;
  clearTimeout(timer);
  timer=setTimeout(()=>$('toast').hidden=true,3700);
}
export function panel(title,...nodes){
  $('panel-title').textContent=title;
  $('panel-body').replaceChildren(...nodes);
  $('panel').showModal();
}
$('close').onclick=()=>$('panel').close();
$('panel').addEventListener('click',event=>{
  if(event.target!==$('panel'))return;
  const rect=$('panel').getBoundingClientRect();
  if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)$('panel').close();
});
