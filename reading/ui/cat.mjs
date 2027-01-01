// 小书童的神态。八个动作在一张透明图里，换动作只是挪一格，不用等新请求。
// 平时打盹，隔几十秒轻轻动一下；鼠标靠近抬头，问她时坐正，想的时候翻页，答完点头，好久没人动就打个哈欠再睡。
// 设了「减少动态」、猫不在眼前、页面切到后台，都不动，也不留定时器。
export const cat=(pose='nap')=>
  '<span class="book-cat" data-pose="'+pose+'" aria-hidden="true"><img alt="" src="/reading/kitten.webp" width="1408" height="176" draggable="false"></span>';

const between=(low,high)=>low+Math.random()*(high-low);
/**
 * holder 里放一只猫。sits 是小书童面板里坐着听的那只，其余是平时打盹的入口。
 * 回 mood(名字)：think 开始想，nod 答完点头，rest 没答成、停下，回到平常的样子。
 */
export function kitten(holder,{signal,sits=false,near=90,idle=240000}={}){
  const home=sits?'sit':'nap';
  holder.innerHTML=cat(home);
  const node=holder.firstElementChild,still=matchMedia('(prefers-reduced-motion:reduce)');
  let timer,reading=false,mood='rest',seen=false,close=false,asleep=!sits,moved=Date.now(),yawned=false,over=!signal||signal.aborted;
  const awake=()=>!over&&seen&&!document.hidden&&!still.matches;
  const pose=name=>{if(node.dataset.pose!==name)node.dataset.pose=name;};
  // 一个动作一个动作往下排：[样子, 停多久]，排完接着做 then。
  function play(steps,then){
    clearTimeout(timer);
    if(!awake())return;
    const [step,...rest]=steps;
    if(!step)return then?.();
    pose(step[0]);
    timer=setTimeout(()=>play(rest,then),step[1]);
  }
  function settle(){
    clearTimeout(timer);
    if(reading)return pose('sit');
    if(mood==='think'){
      if(awake())play([['sit',between(500,1100)],['lift',420],['turn',between(900,1500)]],settle);
      else pose('sit');
      return;
    }
    pose(close||!asleep?'sit':'nap');
    if(!awake()||close)return;
    if(asleep)timer=setTimeout(()=>{
      const bored=!yawned&&Date.now()-moved>idle;
      yawned||=bored;
      play(bored?[['wake',400],['yawn',1700],['wake',500]]:Math.random()<.65?[['flick',650]]:[['wake',900]],settle);
    },between(25000,55000));
    // 坐着没人理，过一阵打个哈欠，趴下睡。
    else timer=setTimeout(()=>play([['yawn',1700],['wake',700]],()=>{asleep=yawned=true;settle();}),Math.max(1000,moved+idle-Date.now()));
  }
  const stir=()=>{
    moved=Date.now();
    yawned=false;
    if(sits&&asleep&&mood==='rest'){asleep=false;play([['wake',220]],settle);}
  };
  const watch=globalThis.IntersectionObserver&&new IntersectionObserver(all=>{seen=all.at(-1).isIntersecting;settle();});
  if(watch)watch.observe(node);
  if(!over){
    const options={signal,passive:true};
    document.addEventListener('visibilitychange',settle,options);
    still.addEventListener?.('change',settle,options);
    for(const name of ['pointerdown','keydown','wheel'])window.addEventListener(name,stir,{...options,capture:true});
    if(matchMedia('(hover:hover) and (pointer:fine)').matches)window.addEventListener('pointermove',event=>{
      if(Date.now()-moved>1000)stir();
      if(!awake())return;
      const at=node.getBoundingClientRect();
      if(!at.width)return;
      const far=Math.hypot(Math.max(at.left-event.clientX,0,event.clientX-at.right),Math.max(at.top-event.clientY,0,event.clientY-at.bottom));
      const now=far<=(close?near*1.5:near);
      if(reading||now===close||mood!=='rest')return void(close=now);
      close=now;
      if(now)asleep?play([['wake',170]],settle):settle();
      else asleep?play([['sit',900],['wake',350]],settle):settle();
    },options);
    signal.addEventListener('abort',()=>{over=true;clearTimeout(timer);watch?.disconnect();},{once:true});
  }
  return {node,attend(on){reading=on;settle();},mood(next){
    const was=mood;
    mood=next==='think'?'think':'rest';
    moved=Date.now();
    if(sits)asleep=false;
    if(next==='nod'&&was==='think'&&awake())play([['nod',1000]],settle);
    else if(next!==was)settle();
  }};
}
