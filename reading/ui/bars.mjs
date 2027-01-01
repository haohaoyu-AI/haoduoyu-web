// 阅读页的顶栏、底部进度条和左边那列按钮。都浮在正文上面，出现和收起时正文一动不动。
// 手机和小窗：往下读就收起，往上滑一点或点一下正文中间再出来。电脑上顶栏一直在，进度条平时收着。
// 收起只是看不见，键盘和读屏照样走得到，走到就露出来。
const narrow=860,sided=1063;
export function createBars({$,root,view,signal,changed}){
  const head=root.querySelector('.reader-bar'),foot=root.querySelector('.pager'),tools=root.querySelector('.controls');
  const toc=$('toc'),clock=$('timer');
  let safe=0,last=0,travel=0,hand=-1e9,near=false,until=0,timer,flat=true,was;
  const small=()=>root.clientWidth<=narrow;
  const lit=()=>root.dataset.bars!=='off';
  const reached=bar=>!!bar.querySelector(':focus-visible');
  function set(on){
    if(lit()===on)return;
    root.dataset.bars=on?'on':'off';
    travel=0;
    changed();
  }
  // 电脑上进度条什么时候收：鼠标离开底部，又过了一小会儿。
  function tick(){
    clearTimeout(timer);
    if(small())return;
    const rest=until-performance.now();
    set(near||rest>0);
    if(!near&&rest>0)timer=setTimeout(tick,rest+10);
  }
  function linger(ms){until=Math.max(until,performance.now()+ms);tick();}
  // 按钮在不在左边那一列，正文的宽窄跟着差一点。
  const rail=()=>root.toggleAttribute('data-rail',root.clientWidth>=sided&&root.clientHeight>400&&flat);
  // 左边放得下就竖着放一列，放不下收进顶栏。最窄时顶栏也放不下「目录」，它留在底栏。
  function fit(zoomed=!flat){
    flat=!zoomed;
    const width=root.clientWidth;
    if(!width)return;
    const home=width<=narrow?foot:tools;
    if(toc.parentNode!==home){
      const focused=toc.getRootNode().activeElement===toc;
      home.prepend(toc);
      if(focused)toc.focus({preventScroll:true});
    }
    // 定时也一样：手机顶栏已经满了，放在底栏「目录」旁边。
    if(clock.parentNode!==home){
      const focused=clock.getRootNode().activeElement===clock;
      if(home===foot)toc.after(clock);else $('tune').before(clock);
      if(focused)clock.focus({preventScroll:true});
    }
    for(const item of tools.children)item.title||=item.getAttribute('aria-label')||item.textContent.trim();
    rail();
    root.toggleAttribute('data-wide',!flat);
    safe=parseFloat(getComputedStyle(head).paddingTop)||0;
    if(was===small())return;
    was=small();
    if(was){clearTimeout(timer);set(true);}else linger(0);
  }
  // 正文真正露在外面的上下边。被两条栏和「回到刚才」盖住的不算。
  // beside 为真时不扣那个小按钮：它只挡中间一小块，两边的字照样看得见、选得到。
  function pane(beside=false){
    const box=view.getBoundingClientRect();
    // 画着才算盖住。Windows 阅读小窗平时把两条栏整个隐去，位置还在。
    const over=bar=>getComputedStyle(bar).opacity!=='0';
    const covered=small()||!root.hasAttribute('data-auto-hide')?over(foot):lit()||reached(foot);
    // 浮在底栏上面的「回到刚才」这类小按钮，占着的那一条也不算露出来。
    const floats=beside?[]:Array.from(root.querySelectorAll('#review-location,.contents-return'),n=>n.getBoundingClientRect()).filter(r=>r.height).map(r=>r.top);
    return {top:Math.max(box.top+safe,over(head)?head.getBoundingClientRect().bottom:0),
      bottom:Math.min(box.bottom,covered?foot.getBoundingClientRect().top:Infinity,...floats)};
  }
  const options={signal,passive:true};
  // 只认本人动手滚的。程序跳到某一段、换宽度后挪回原处，都不算往下读。
  const mine=()=>{hand=performance.now();};
  view.addEventListener('wheel',mine,options);
  view.addEventListener('touchmove',mine,options);
  view.addEventListener('keydown',event=>{if([' ','PageDown','PageUp','ArrowDown','ArrowUp','Home','End'].includes(event.key))mine();},options);
  view.addEventListener('pointerdown',event=>{if(event.target===view&&event.offsetX>=view.clientWidth)mine();},options);
  view.addEventListener('scroll',()=>{
    // 回弹时会滚过头，按夹住以后的位置算。
    const at=Math.max(0,Math.min(view.scrollTop,view.scrollHeight-view.clientHeight)),by=at-last,now=performance.now();
    last=at;
    if(now-hand>400){travel=0;return;}
    hand=now;
    if(!small()||!by||root.hasAttribute('data-keep-bars'))return;
    if(at<=head.offsetHeight)return set(true);
    travel=Math.sign(by)===Math.sign(travel)?travel+by:by;
    if(travel>24&&!near)set(false);
    else if(travel<-14)set(true);
  },options);
  function hover(event){
    if(event.pointerType!=='mouse'||event.buttons)return;
    // 只算正文这一栏的底部。去点左边最下面那个圆按钮，不叫出进度条。
    const box=view.getBoundingClientRect(),{left,right}=foot.getBoundingClientRect(),low=box.bottom-event.clientY,inside=event.clientX>=left&&event.clientX<=right;
    // 电脑上贴着底边才叫出来，不然想选最下面一两行字，鼠标刚过去就被它盖住。已经亮着的，鼠标在它上面就不收。
    const now=inside&&(small()||root.hasAttribute('data-auto-hide')?low<44||event.clientY-box.top<44:low<(lit()?90:36));
    if(now===near)return;
    near=now;
    if(small()){if(near)set(true);}
    else if(near)tick();
    else linger(500);
  }
  root.addEventListener('pointermove',hover,options);
  root.addEventListener('pointerleave',event=>{if(near&&event.pointerType==='mouse'&&!event.buttons){near=false;if(!small())linger(500);}},options);
  for(const type of ['focusin','focusout'])root.addEventListener(type,()=>changed(),options);
  new ResizeObserver(()=>{if(!signal.aborted)fit();}).observe(root);
  return {fit,rail,pane,small,
    // 两条栏都在时，正文上下各要让出多少。图片书按这个定大小，收起时图不跟着变。
    room:()=>({top:head.offsetHeight,bottom:small()?foot.offsetHeight:0}),
    // 刚打开、回到章首时露出来。
    start(){if(small())set(true);else{until=0;linger(3500);}},
    top(){if(small())set(true);},
    toggle(){
      if(small())return set(!lit());
      const on=!lit();
      until=0;near=false;
      if(on)linger(4000);else tick();
    }};
}
