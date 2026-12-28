// 触屏上点进输入框或键盘让面板变矮后，把输入框和它的按钮都留在可见处。
// 只在焦点仍在框里时动。本人滑动过就不再抢，直到再次点进来。
export function keepVisible(input,action,signal){
  const coarse=matchMedia('(pointer:coarse)'),dialog=input.closest('dialog');
  const visible=()=>window.visualViewport?.height??innerHeight;
  let tapped=false,held=false,moved=false,wanted=false,timer,height=visible();
  // 手指离开满 350 毫秒再滚，免得双击选字时第二下落到发送按钮上。
  function show(){
    clearTimeout(timer);
    wanted=coarse.matches||tapped;
    if(!wanted||held)return;
    timer=setTimeout(()=>{
      wanted=false;
      if(signal.aborted||moved||!input.isConnected||input.getRootNode().activeElement!==input)return;
      const before=dialog.scrollTop;
      // 放不下两样时，后一句保证先看到正在写的字。
      for(const node of [action,input])node.scrollIntoView({block:'nearest'});
      // 刚滚上来的按钮先不接点按，隔半秒左右点两下时第二下不会误中。
      if(dialog.scrollTop!==before){action.inert=true;setTimeout(()=>{action.inert=false;},400);}
    },350);
  }
  const options={signal,passive:true};
  // 屏幕兼收手写笔的手机可能不报粗指针，所以还要看这次点按是不是鼠标。
  dialog.addEventListener('pointerdown',e=>{
    tapped=e.pointerType!=='mouse';
    held=true;
    clearTimeout(timer);
  },options);
  for(const type of ['pointerup','pointercancel'])window.addEventListener(type,()=>{
    held=false;
    if(wanted)show();
  },options);
  input.addEventListener('focus',()=>{moved=false;show();},options);
  // 收起键盘后焦点还在，再点一次只会弹键盘，不会重新触发 focus。
  input.addEventListener('click',()=>{moved=false;},options);
  for(const type of ['touchmove','wheel'])dialog.addEventListener(type,()=>{moved=true;},options);
  // 收键盘时不滚，免得把正在看的回答带走。
  for(const target of [window,window.visualViewport])target?.addEventListener('resize',()=>{
    const now=visible();
    if(now<height)show();
    height=now;
  },options);
}
