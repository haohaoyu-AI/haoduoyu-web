// 阅读页的顶栏、底部进度条和左边那列按钮。都浮在正文上面，出现和收起时正文一动不动。
// 手机和小窗：往下读就收起，往上滑一点或点一下正文中间再出来。电脑上顶栏一直在，进度条平时收着。
// 收起只是看不见，键盘和读屏照样走得到，走到就露出来。
const narrow=860;
export function createBars({$,root,view,signal,prefs,keep,changed}){
  const head=root.querySelector('.reader-bar'),foot=root.querySelector('.pager'),tools=root.querySelector('.controls');
  const toc=$('toc'),clock=$('timer');
  let safe=0,last=0,travel=0,hand=-1e9,near=false,until=0,timer,flat=true,was;
  const small=()=>innerWidth<=narrow;
  const lit=()=>root.dataset.bars!=='off';
  const reached=bar=>!!bar.querySelector(':focus-visible');
  const immersive=()=>!small()&&!!prefs.immersive;
  function reflect(){
    root.toggleAttribute('data-immersive',immersive());
    root.toggleAttribute('data-keep-tutor',!!prefs.keepTutor);
    $('immerse').setAttribute('aria-pressed',String(immersive()));
  }
  function toggleImmersion(){
    prefs.immersive=!immersive();
    reflect();
    near=false;
    until=0;
    if(immersive())view.focus({preventScroll:true});
    linger(immersive()?0:3500);
    keep();
    changed();
  }
  $('immerse').onclick=toggleImmersion;
  const blank=event=>!small()&&(event.target===view||event.target===$('text'));
  // 双击页边时浏览器也可能选到附近的字，只阻止空白处的默认选词。
  view.addEventListener('mousedown',event=>{
    if(event.detail===2&&blank(event))event.preventDefault();
  },{signal});
  view.addEventListener('dblclick',event=>{
    if(blank(event))toggleImmersion();
  },{signal});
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
  const rail=()=>root.toggleAttribute('data-rail',!small());
  // 手机把目录和计时放到底栏。桌面展开书童时仍用左右两栏。
  function fit(zoomed=!flat){
    flat=!zoomed;
    const width=root.clientWidth;
    if(!width)return;
    const title=$('current');
    title.removeAttribute('data-truncated');
    if(small()&&title.scrollWidth>title.clientWidth)title.setAttribute('data-truncated','');
    const home=small()?foot:tools;
    if(toc.parentNode!==home){
      const focused=toc.getRootNode().activeElement===toc;
      home.prepend(toc);
      if(focused)toc.focus({preventScroll:true});
    }
    // 定时也一样：手机顶栏已经满了，放在底栏「目录」旁边。
    if(clock.parentNode!==home){
      const focused=clock.getRootNode().activeElement===clock;
      if(home===foot)toc.after(clock);else $('mark-spot').after(clock);
      if(focused)clock.focus({preventScroll:true});
    }
    for(const item of tools.children)item.title||=item.getAttribute('aria-label')||item.textContent.trim();
    rail();
    reflect();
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
    const over=bar=>getComputedStyle(bar).visibility!=='hidden'&&getComputedStyle(bar).opacity!=='0';
    const covered=immersive()?lit()||reached(foot):small()||!root.hasAttribute('data-auto-hide')?over(foot):lit()||reached(foot);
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
    const now=immersive()?head.contains(event.target)||foot.contains(event.target)||Math.min(low,event.clientY-box.top,event.clientX-box.left,box.right-event.clientX)<28:inside&&(small()||root.hasAttribute('data-auto-hide')?low<44||event.clientY-box.top<44:low<(lit()?90:36));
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
  return {fit,rail,pane,small,exitImmersion:()=>{if(!immersive())return false;toggleImmersion();return true;},
    // 两条栏都在时，正文上下各要让出多少。图片书按这个定大小，收起时图不跟着变。
    room:()=>({top:head.offsetHeight,bottom:small()?foot.offsetHeight:0}),
    // 刚打开、回到章首时露出来。
    start(){reflect();near=false;if(small())set(true);else{until=0;linger(immersive()?0:3500);}},
    top(){if(small())set(true);},
    toggle(){
      if(small())return set(!lit());
      const on=!lit();
      until=0;near=false;
      if(on)linger(4000);else tick();
    }};
}
