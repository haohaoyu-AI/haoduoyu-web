import {footprint,passage,resumeSection} from './resume.mjs';
import {roomSettings} from './room-settings.mjs';
import {latestReading} from './store.mjs';
import {showStudy} from './chat.mjs';
import {el,button} from './common.mjs';
import {kitten} from './cat.mjs';
import {icon} from './art.mjs';
import {chapterRange,clearRange,excerpt,joinLines,locateQuote,textPoint,paragraphOffset} from './reader-selection.mjs';
import {clickedLine,onPage} from './focus-text.mjs';
import {guideBias} from './guide-feedback.mjs';
import {guideControls,guideSettings} from './reading-guide.mjs';
import {locationPattern} from '../question.mjs';
import {inlineTranslation} from './inline-translation.mjs';
import {createPickMenu} from './pick-menu.mjs';
import {createBars} from './bars.mjs';
import {chapterHeading} from './heading.mjs';
import {erase,paint,supported} from './highlight.mjs';
import {fonts,readLook,themes,usual,writeLook} from './look.mjs';
import {bare,kindOf} from './notebook.mjs';
import {createContents} from './contents.mjs';
import {shortTitle} from './shelf.mjs';
import {contextOf,lastPart,mentions,readSoFar,sentenceEnd,sentenceStart} from './known.mjs';
import {guideTool,pageTool,talkTool} from './book-tools.mjs';
import {joinSeen,readSeen} from '../merge.mjs';
const clamp=(n,max=1)=>Math.max(0,Math.min(n,max));
const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));

export function canLocate(doc,{chapter,paragraph,offset}){
  const part=Number.isInteger(chapter)&&doc.chapters[chapter];
  return !!part&&Number.isFinite(offset)&&offset>=0&&offset<=1&&
    (paragraph===null||(Number.isInteger(paragraph)&&paragraph>=0&&paragraph<part.paragraphs.length));
}

export function createReader({ui,archive,owner,clock,syncState,redraw,chat,mind,sync,settings,preferences,leave,back,saveSettings,companion,returnTo,jumpTo,gathered,tutor,notebook,bookIds,openNotes,onRemember}){
  const {$,panel,notify,app,signal}=ui;
  const root=$('reader'), view=$('viewport'), text=$('text'), seek=$('seek');
  const {rest,look:chosen}=readLook(settings),prefs={zoom:100,script:'original',tone:'jade',...rest};
  const phone=matchMedia('(max-width:620px)');
  // 皮肤记在最外面的 html 上，嵌在工作台里、单独打开都一样。
  const system=matchMedia('(prefers-color-scheme:dark)');
  const dark=()=>prefs.followDesk!==false?document.documentElement.dataset.skin==='night':
    !prefs.skin||prefs.skin==='auto'?system.matches:prefs.skin==='dark';
  const style=key=>chosen[key]??usual(phone.matches,dark())[key];
  const keep=()=>saveSettings(writeLook(prefs,chosen));
  let converter;
  async function simplify(){
    if(!converter){
      const {Converter}=await import('opencc-js/t2cn');
      converter??=Converter({from:'t',to:'cn'});
    }
    return converter;
  }
  async function prepare(signal){
    if(prefs.script==='cn'&&!converter){
      await simplify();
      signal.throwIfAborted();
    }
  }
  const show=value=>prefs.script==='cn'&&converter?converter(value):value;
  let current,rendering,timer,reflow,touch,followPage,marks=[];
  // 最近一小会儿每次看到的是哪几段的哪一截。一直在屏幕上停够这么久的才算读过，一晃而过的不算。
  let watch=0,trail=[],chosenLine,hoverLine,hoverTimer,flashTimer,resumePin;
  function dismissPin(){
    clearTimeout(flashTimer);
    resumePin=null;
    erase('pin');
  }
  function clearPoint(){
    clearTimeout(hoverTimer);
    dismissPin();
    chosenLine=hoverLine=null;
  }
  text.addEventListener('pointermove',event=>{
    if(event.pointerType!=='mouse'||event.buttons||!current?.ready||!textual())return;
    clearTimeout(hoverTimer);
    if(event.target.closest('p'))hoverTimer=setTimeout(()=>{
      if(!current?.ready||!text.contains(event.target)||chapterRange(text))return;
      const point=clickedLine(text,event);
      if(point)hoverLine={...point,at:Date.now()};
    },450);
  },{signal,passive:true});
  text.addEventListener('pointerleave',()=>clearTimeout(hoverTimer),{signal});
  text.addEventListener('click',event=>{
    if(!current?.ready||!textual()||event.detail!==1||menu.open||chapterRange(text))return;
    // 只记下点在哪，给小书童参考。纸面上不变色，书签也不拿它当「选中的句子」，免得存了看不见的一句。
    dismissPin();
    chosenLine=clickedLine(text,event);
  },{signal});
  const dwell=750;
  // 行高取整数像素，一行一行不会越差越多。
  const lineHeight=()=>Math.round(style('size')*style('line'));
  function dress(){
    app.dataset.theme=style('theme');
    app.dataset.font=style('font');
    (ui.root.host||app).classList.toggle('reading-night',style('theme')==='night');
  }
  function undress(){
    delete app.dataset.theme;
    delete app.dataset.font;
    (ui.root.host||app).classList.remove('reading-night');
  }
  // 书开着时换了皮肤：没自己选过底色的，跟着换。只换颜色，不动排版和位置。
  const skin=new MutationObserver(()=>{if(app.dataset.theme)dress();});
  skin.observe(document.documentElement,{attributes:true,attributeFilter:['data-skin']});
  signal.addEventListener('abort',()=>skin.disconnect(),{once:true});
  function theme(){
    dress();
    text.style.setProperty('--size',style('size')+'px');
    text.style.lineHeight=lineHeight()+'px';
  }
  const bars=createBars({$,root,view,signal,prefs,keep,changed(){if(current?.ready)arm();}});
  function position(){
    const {doc,index}=current;
    const range=view.scrollHeight-view.clientHeight;
    const offset=range>0?clamp(view.scrollTop/range):current.shortOffset;
    if(range>0)current.shortOffset=offset;
    const progress=Number((100*(index+offset)/doc.chapters.length).toFixed(5));
    return {chapter:index,offset,progress};
  }
  function showMeter(progress){
    $('percent').textContent=(progress===100?100:progress<1&&progress>0?'<1':Math.floor(progress))+'%';
    seek.setAttribute('aria-valuetext',$('percent').textContent);
  }
  function meter(){
    const {progress}=reading();
    seek.value=Math.round(progress*100);
    $('section-count').textContent=(current.index+1)+' / '+current.doc.chapters.length;
    showMeter(progress);
  }
  // 只是换了排法、没往下读的，最远处不动。
  function remember(manual=null){
    clearTimeout(timer);timer=null;
    if(!current?.ready||current.review||trip||!current.changed)return;
    current.changed=false;
    const point=manual||originalAnchor(),next=savedPosition();
    const movedAt=current.movedAt??Date.now();
    current.movedAt=null;
    const old=sync.read(current.book.id);
    if(!manual&&old.saved&&old.chapter===next.chapter&&Math.abs(old.offset-next.offset)<=.00001&&
      old.anchor?.paragraph===point?.paragraph&&old.anchor?.start===point?.start)return;
    const anchor=footprint(old.anchor,next,point,movedAt,phone.matches?'手机':'电脑');
    // 读到过的最远处单独记，往回翻不会变小。以后「只讲读过的部分」都以它为准。
    const far=old.reach,further=!far||(next.chapter>far.chapter||next.chapter===far.chapter&&next.offset>far.offset);
    sync.change(current.book.id,{...next,anchor,saved:true,reach:further?{chapter:next.chapter,offset:next.offset}:far},movedAt);
    if(onRemember){
      const ch=current.doc.chapters[next.chapter];
      const excerpt=passage(current.doc,next.chapter,point)||'';
      onRemember({bookId:current.book.id,chapter:next.chapter,chapterTitle:ch?.title||'',excerpt:excerpt.slice(0,140),at:movedAt});
    }
  }
  const textual=()=>!current.doc.renderPage&&!current.doc.pictures;
  // 进度始终按原文排版保存。只在落盘时量一次，避免每次滚动引起重排。
  function savedPosition(){
    return unmoved()?parked.at:plainPosition();
  }
  // 小书童面板也要保存原文排版的位置，切后台时可直接采用它。
  function plainPosition(){
    if(!parallel.enabled())return position();
    const was=view.scrollTop,{lines,first,top}=onScreen(),p=lines[first];
    if(!p)return position();
    const at=shownFrom(p,top),y=letter(p,at).top;
    text.dataset.measuring='';
    try{
      // 隐去译文后浏览器可能已把滚动位置限制到新的章尾，先量再取实际位置。
      const delta=letter(p,at).top-y;
      view.scrollTop+=delta;
      return position();
    }finally{
      delete text.dataset.measuring;
      view.scrollTop=was;
    }
  }
  // 从屏幕最上面那一段起往下数，按段落二分查找。
  function onScreen(){
    const {top,bottom}=bars.pane(),lines=text.getElementsByTagName('p');
    let from=0,to=lines.length;
    while(from<to){const mid=from+to>>1;if(lines[mid].getBoundingClientRect().bottom<=top)from=mid+1;else to=mid;}
    return {lines,first:from,top,bottom};
  }
  function arm(){if(!watch)watch=setTimeout(look,400);}
  // 一段露出来的是从几成到几成。
  function shown(line,top,low){
    const at=line.getBoundingClientRect(),all=at.height||1;
    return [at.top>=top-1?0:(top-at.top)/all,at.bottom<=low+1?1:(low-at.top)/all];
  }
  // 段落里连着看到了哪：接得上（最多差一行）才往下算，中间快速滑过去的就断在那里。
  const joined=(line,from,i)=>from<=(current.reached.get(i)||0)+lineHeight()/(line.offsetHeight||1);
  // 记下真正读过的段落：从头到尾每一截都停过。小书童只用这些，不按位置去猜。
  function look(){
    watch=0;
    if(!current?.ready||app.dataset.paused||document.hidden||!textual()){trail=[];return;}
    if(current.review){parallel.schedule();trail=[];return;}
    // 面板开着时接着看，关上就能从头算，不多等。
    if($('panel').open||companion.active){trail=[];return arm();}
    parallel.schedule();
    const {lines,first,top,bottom}=onScreen(),low=Math.min(bottom,tutor.top?.()??Infinity),now=performance.now(),parts=new Map(),done=[];
    for(let i=first;i<lines.length&&lines[i].getBoundingClientRect().top<low;i++)parts.set(i,shown(lines[i],top,low));
    const key=[first,...parts.values()].join();
    trail.push({now,parts,key});
    // 留到够久的那一次为止，更早的不用了。
    trail.splice(0,Math.max(0,trail.findLastIndex(t=>now-t.now>=dwell)));
    const long=now-trail[0].now>=dwell;
    if(long)for(const i of parts.keys()){
      const all=trail.map(t=>t.parts.get(i));
      if(all.includes(undefined))continue;
      const from=Math.max(...all.map(p=>p[0])),to=Math.min(...all.map(p=>p[1]));
      if(to>from&&joined(lines[i],from,i))current.reached.set(i,Math.max(current.reached.get(i)||0,to));
      if(current.reached.get(i)>=1)done.push(i);
    }
    if(!long||trail[0].key!==key)arm();
    const old=sync.read(current.book.id).seen||'',seen=joinSeen(old,done.length?current.index+':'+done.join():'');
    // 停着看不算动过进度，时间不变，免得只是打开看一眼就盖过另一台。
    if(seen!==old)sync.keep(current.book.id,{seen});
  }
  // 选着字的这一段，从头到眼前有没有跳着看。整段早就读过的也算没跳。
  function unbroken(i){
    if((readSeen(sync.read(current.book.id).seen).get(current.index)||[]).some(([from,to])=>from<=i&&i<=to))return true;
    const line=text.querySelectorAll('p')[i],{top,bottom}=bars.pane();
    return !!line&&joined(line,shown(line,top,bottom)[0],i);
  }
  // 现在停在哪：屏幕上最后一段看得完整的。
  function stop(){
    const {lines,first,bottom}=onScreen();
    let last=first-1;
    while(last+1<lines.length&&lines[last+1].getBoundingClientRect().bottom<=bottom+1)last++;
    return {chapter:current.index,paragraph:last};
  }
  // 排版宽度变了以后，屏幕最上面那一段还停在原处。换字号时整段都会变高，word 为真就按最上面那个字算。
  function hold(change,word=false){
    const edge=bars.pane().top;
    const line=current?.ready&&Array.from(text.querySelectorAll('p')).find(p=>p.getBoundingClientRect().bottom>edge+4);
    const at=line&&word?shownFrom(line,edge):0,spot=()=>at?letter(line,at):line.getBoundingClientRect();
    const before=line&&spot().top;
    change();
    bars.fit();
    if(!line)return;
    view.scrollTop+=spot().top-before;
    // 顶栏重新露出来、或变高了，会压住最上面的字，再往下让出那一截。
    const under=bars.pane().top+Math.min(0,before-edge)-spot().top;
    if(under>0)view.scrollTop-=under;
  }
  // 开着小书童时，宽窗口正文变窄、字重新换行，窄窗口正文往上让出选中的那句。本人其实还停在打开前的地方：进度照那里算，
  // 没再翻动就关上的，照原样放回去；这期间换过字号、转过屏幕的，按打开前最上面那个字放回去。翻走又翻回同一处也算翻动过。
  // 书签也记打开前的那一行。
  let parked=null;
  const unmoved=()=>parked?.index===current.index&&view.scrollTop===parked.still;
  const reading=()=>unmoved()?parked.at:position();
  // 换简体、缩放要按比例放回来：正文变窄过，就照眼前这种排法算。
  const spotNow=()=>parked&&view.clientWidth!==parked.width?plainPosition():savedPosition();
  const wordTop=({line,from})=>(from?letter(line,from):line.getBoundingClientRect()).top;
  function beside(open){
    let spot=parked;
    if(!unmoved()){
      const {lines,first,top}=onScreen(),line=lines[first],word=line&&{line,n:first,from:shownFrom(line,top)};
      spot={index:current.index,width:view.clientWidth,top:view.scrollTop,at:plainPosition(),fits:view.scrollHeight<=view.clientHeight,word,wordTop:word&&wordTop(word),edge:top,
        mark:!textual()||line?spotPlace():null,held:spotsHere().map(note=>note.id)};
    }
    open();
    parked=Object.assign(spot,{still:view.scrollTop});
  }
  // 换字号、转屏幕挪动的，不算本人翻动。
  function restyle(word){
    const still=unmoved();
    // 刚翻到的地方还没来得及记，先照旧的排法记下，算读过。
    if(word)remember();
    hold(theme,word);
    current.top=view.scrollTop;
    if(!still)return;
    Object.assign(parked,{still:view.scrollTop,restyled:true});
    if(word)rehearse();
  }
  // 转成简体时正文整个换过，按第几段找回来。
  function sameWord({word}){
    if(word&&!word.line.isConnected)word.line=text.getElementsByTagName('p')[word.n]||word.line;
    return !!word?.line.isConnected;
  }
  // 打开前最上面那个字放回原来的高度。顶栏比打开时高了，让出多的那一截。
  function putBack({word,wordTop:was,edge}){
    view.scrollTop+=wordTop(word)-was;
    const under=bars.pane().top-Math.max(edge,was);
    if(under>0)view.scrollTop-=under;
  }
  // 照现在的排法马上记一次。一屏就放得下的章没有位置可算，读完了就还是读完了。正在回看别处的不记。
  function jot({fits}){
    // 收起小书童或重排造成的滚动事件不算本人翻页，短章也要同步基准。
    current.top=view.scrollTop;
    if(fits)return;
    meter();
    // 重排只更新当前显示，不产生阅读事件。
  }
  // 开着小书童换了字号、行距：先照收起以后的宽窄排一遍，量出会停在哪，马上记下，再照原样摆回来。
  // 等不到收起就刷新、关掉、切走被系统收走的，再打开也还在原处。
  function rehearse(){
    const {tutor:open}=app.dataset,back=parked;
    if(!open||!sameWord(back))return;
    delete app.dataset.tutor;
    bars.rail();
    putBack(back);
    if(!back.fits)back.at=plainPosition();
    app.dataset.tutor=open;
    bars.rail();
    view.scrollTop=back.still;
    jot(back);
  }
  // 一段的头几行滚出去了，露在外面的从第几个字开始。
  function shownFrom(line,edge){
    let from=0,to=Math.max(0,line.textContent.length-1);
    while(from<to){const mid=from+to>>1;if(letter(line,mid).top<edge-3)from=mid+1;else to=mid;}
    return from;
  }
  function originalAnchor(){
    if(!textual()||!text.getElementsByTagName('p').length)return null;
    const {paragraph,start}=unmoved()&&parked.mark||spotPlace();
    return {paragraph,start,gap:Math.round(bars.pane().top-view.getBoundingClientRect().top+12)};
  }
  function flash(chapter,anchor){
    const quote=passage(current.doc,chapter,anchor);
    if(quote)showRange({...anchor,chapter,quote:show(quote)},false,3000);
  }
  function restoreAnchor(anchor){
    if(!anchor||!textual())return;
    const {paragraph,start,gap}=anchor;
    if(![paragraph,start,gap].every(Number.isSafeInteger)||paragraph<0||start<0)return;
    const line=text.getElementsByTagName('p')[paragraph];
    if(line&&start<line.textContent.length)
      view.scrollTop+=letter(line,start).top-Math.max(bars.pane().top-3,view.getBoundingClientRect().top+Math.min(gap,view.clientHeight/3));
  }
  function schedule(){
    $('recall').hidden=true;
    if(current.review||trip)return;
    current.restoring=null;
    current.changed=true;
    current.movedAt=Date.now();
    // 持续滚动也要落盘，不能一直等松手。
    timer??=setTimeout(remember,850);
  }
  function exit(restore=true){
    void clock()?.stop();
    clearPoint();
    if(restore)remember();
    parallel.reset(true);
    clearTimeout(timer);timer=null;
    clearTimeout(reflow);
    clearTimeout(watch);
    watch=0;
    trail=[];
    sync.reading(null);
    rendering?.abort();
    menu.hide();
    tutor.close();
    marks=[];
    erase();
    clearTimeout(tripTimer);
    trip=null;
    strip.hidden=true;
    current?.controller.abort();
    current?.doc.close?.();
    current=null;
    $('review-location').hidden=true;
    touch=null;
    text.replaceChildren();
    $('panel').close();
    $('panel-body').replaceChildren();
    undress();
    if(restore)leave();
  }
  function completion(){
    parked=null;
    current.shortOffset=1;
    view.scrollTop=view.scrollHeight;
    meter();
    schedule();
    if(!current.review)notify('全书读完了');
  }
  function renderChapter(chapter,index,total){
    const title=chapterHeading(show(chapter.title),current.doc.chapters.map(ch=>ch.title));
    const hints=prefs.selectionHints||0;
    // 第几节放在章末，正文上面只有章名。
    const count=el('small','第 '+(index+1)+' / '+total+' 节'+(hints<3?' · 选中文字可查词、问书童':''),'kicker');
    if(hints<3){
      prefs.selectionHints=hints+1;
      keep();
    }
    const body=document.createDocumentFragment();
    body.append(title);
    for(const p of chapter.paragraphs)body.append(el('p',show(p)));
    const last=index+1===total;
    body.append(count,button(last?'读完本书':'下一章　→',()=>last?completion():go(index+1),'line end'));
    text.replaceChildren(body);
  }
  async function go(index,offset=0,explicit=true,paragraph=null,anchor=null){
    if(!current||!Number.isInteger(index)||!current.doc.chapters[index])return;
    if(current.ready&&current.changed)remember();
    parallel.reset();
    followPage?.(true);
    $('guide-options').hidden=$('translate').hidden=!textual();
    text.toggleAttribute('data-personal',!!guide().tone);
    text.dataset.tone=guide().tone||prefs.tone;
    // 本人翻章、拖进度条，算翻动过。
    if(explicit)parked=null;
    if(index!==current.index)passed(Math.sign(index-current.index));
    clearTimeout(timer);timer=null;
    rendering?.abort();
    rendering=new AbortController();
    const {signal}=rendering;
    const {doc}=current;
    current.index=index;
    current.shortOffset=offset;
    current.ready=false;
    current.reached=new Map();
    clearPoint();
    trail=[];
    touch=null;
    menu.hide();
    marks=[];
    erase();
    const total=doc.chapters.length;
    const unit=doc.renderPage?'页':'章';
    $('prev').disabled=!index;
    $('next').disabled=index+1===total;
    $('prev').setAttribute('aria-label','上一'+unit);
    $('next').setAttribute('aria-label','下一'+unit);
    $('toc').lastChild.textContent=$('toc').title=doc.renderPage?'页码':'目录';
    showSpot();
    bars.fit(!!doc.renderPage&&prefs.zoom>100);
    text.className=doc.renderPage?'pdf':'';
    view.scrollTo(0,0);
    if(doc.renderPage){
      const canvas=el('canvas');
      canvas.setAttribute('role','img');
      canvas.setAttribute('aria-label',doc.chapters[index].title);
      const sheet=el('div',null,'pdf-page'),layer=el('div',null,'textLayer');
      sheet.append(canvas,layer);
      const count=el('small',(index+1)+' / '+total+(doc.scanned&&!doc.pictures?' · 扫描版，没有文字，不能选字':''),'kicker');
      text.replaceChildren(count,sheet);
      text.classList.toggle('pictures',!!doc.pictures);
      const slow=doc.pictures&&setTimeout(()=>{count.textContent='正在取第 '+(index+1)+' 页…';},400);
      try{
        // 和文字书的白栏一样宽。图片书整页放得下，上下两条栏的地方先让出来，收起时图不跟着变。
        const {top,bottom}=bars.room();
        await doc.renderPage(index,canvas,Math.min(1000,view.clientWidth-(doc.pictures?0:28))*prefs.zoom/100,signal,layer,
          doc.pictures&&prefs.zoom===100?Math.max(200,view.clientHeight-top-bottom-34):0);
        clearTimeout(slow);
        if(doc.pictures)count.textContent=(index+1)+' / '+total;
      }catch{
        clearTimeout(slow);
        if(!signal.aborted)text.replaceChildren(el('p','这一页暂时无法显示'),button('重新加载',()=>go(index,offset),'line'));
        return;
      }
      if(signal.aborted)return;
      if(index===total-1)text.append(button('读完本书',completion,'line end'));
    }else{
      renderChapter(doc.chapters[index],index,total);
      if(parallel.enabled())parallel.prepare();
      if(!offset&&paragraph===null)bars.top();
    }
    view.scrollTo(0,offset*Math.max(0,view.scrollHeight-view.clientHeight));
    if(paragraph!==null){
      const target=text.getElementsByTagName('p')[paragraph];
      target.dataset.located='';
      const delta=target.getBoundingClientRect().top-bars.pane().top;
      view.scrollTop+=delta-16;
    }
    current.restoring=parallel.enabled()?anchor:null;
    restoreAnchor(anchor);
    const placed=view.scrollTop,initialHeight=view.scrollHeight;
    meter();
    await frame();
    if(signal.aborted)return;
    current.ready=true;
    current.top=view.scrollTop;
    // 第一屏绘制和下一帧之间，滚动事件可能先于 ready 到达。只补记排版未变时的实际移动。
    const moved=!app.dataset.paused&&initialHeight===view.scrollHeight&&Math.abs(current.top-placed)>1;
    if(moved)meter();
    // 字一露出来就选了的，这时补上浮条。
    menu.look();
    void decorate();
    if(anchor)flash(index,anchor);
    if(explicit||moved&&performance.now()<current.scrollUntil)schedule();
    followPage?.();
    if(parallel.enabled()&&!chat.model()){
      const active=current;
      void chat.load().then(()=>{if(current===active&&chat.model())parallel.schedule();}).catch(()=>{});
    }else parallel.schedule();
    arm();
    return true;
  }
  function bookmark(){
    // beside 是眼前这种宽窄下的比例，回来时宽窄没变就用它，关掉小书童变宽了就用原来的。
    return current.review||{bookId:current.book.id,...reading(),paragraph:null,beside:{width:view.clientWidth,offset:position().offset}};
  }
  function locate(source,previous){
    if(!current||source.bookId!==current.book.id||!canLocate(current.doc,source))return false;
    // 先保存跳转前的阅读进度。只回看笔记，不把定位产生的滚动记成新进度。
    remember();
    current.review=source.returning?null:previous||bookmark();
    $('review-location').hidden=!current.review;
    view.focus({preventScroll:true});
    return go(source.chapter,source.offset,false,source.paragraph);
  }
  function open(book,doc,controller,source,legacy){
    const pin=legacy?.source;
    const previous=current&&source?bookmark():null;
    if(current){remember();exit(false);}
    sync.reading(book.id);
    // 只改变打开位置。没有翻页就不生成新事件，也不删除另一台的历史。
    const row=sync.read(book.id),latest=!row.recovery&&latestReading(row);
    const state=latest===row.other&&latest?{...row,...latest,updatedAt:latest.at}:row;
    current={book,doc,controller,legacy,index:0,ready:false,changed:false};
    // 屏幕上只画短书名。文字仍是完整的：Windows 小窗拿它去书架上找同一本。
    const key=guideKey();
    if(key&&textual()){
      try{if(localStorage.getItem(key)==='on')parallel.restore();}catch{}
    }
    const brief=book.short||shortTitle(book.title);
    $('current').textContent=book.title;
    void showStudy($('study-status'),book.id,doc.chapters.length,controller.signal);
    $('current').dataset.short='《'+brief+'》';
    $('current').title=book.title;
    theme();
    bars.fit(false);
    bars.start();
    $('recall').textContent='先看看这本书讲什么';
    $('recall').dataset.start='开书导读';
    $('recall').hidden=!!source||!!pin||state.chapter>0||state.offset>.02;
    if(source)return locate(source,previous||{bookId:book.id,paragraph:null,
      chapter:clamp(state.chapter,doc.chapters.length-1),offset:state.offset});
    view.focus({preventScroll:true});
    if(pin&&textual()&&canLocate(doc,pin))return go(pin.chapter,pin.offset,false).then(ready=>{
      if(!ready||current?.doc!==doc)return ready;
      showRange(pin,true,3000);
      current.top=view.scrollTop;
      current.changed=false;
      return true;
    });
    return go(clamp(state.chapter,doc.chapters.length-1),state.offset,false,null,state.anchor);
  }
  // 从目录、书签、划线跳走：先保留出发点，短暂回看不写进度，上面留一个小按钮能回去。
  // 在外面又跳一次，记着的还是最初读的地方。离开跳到的地方三屏以上，就当接着读了，按钮自己收起。
  let trip=null,tripTimer;
  const strip=el('div',null,'contents-return');
  const stay=button('',()=>{settle();schedule();});
  stay.innerHTML=icon('close');
  stay.setAttribute('aria-label','不用回去');
  strip.hidden=true;
  strip.append(button('回到刚才的位置',()=>void goBack()),stay);
  view.before(strip);
  function whereNow(){
    const {top}=view.getBoundingClientRect(),{lines,first}=textual()?onScreen():{},line=lines?.[first];
    return {...position(),top:view.scrollTop,left:view.scrollLeft,line:line?first:null,gap:line?line.getBoundingClientRect().top-top:0};
  }
  // 收起按钮，眼前的字留在原处。
  function settle(){
    clearTimeout(tripTimer);
    trip=null;
    if(strip.hidden)return;
    const held=strip.contains(strip.getRootNode().activeElement);
    hold(()=>{strip.hidden=true;});
    if(held)view.focus({preventScroll:true});
  }
  function passed(screens){
    if(!trip||current.review)return;
    trip.moved+=screens;
    clearTimeout(tripTimer);
    const journey=trip;
    if(Math.abs(trip.moved)>=3)tripTimer=setTimeout(()=>{
      if(trip===journey){settle();schedule();}
    },300);
  }
  function moveTo(scroll){
    current.restoring=null;
    view.scrollTop=scroll;
    current.top=view.scrollTop;
    meter();
  }
  async function leap({chapter,paragraph=null,start=null,offset=0,quote='',spot=false,note}){
    if(!current)return;
    if(!canLocate(current.doc,{chapter,paragraph,offset}))return notify('手头这一版里找不到这个位置');
    remember();
    clearTimeout(tripTimer);
    const active=current,from=trip?.from||whereNow();
    $('panel').close();
    if(!current.review){
      trip={from,moved:0};
      strip.hidden=false;
    }
    const done=await go(chapter,offset,true,spot?null:paragraph);
    if(!done||current!==active)return;
    const line=paragraph===null?null:text.getElementsByTagName('p')[paragraph];
    if(line){
      // 小按钮可能占掉一条，书签的位置按没有它的时候算。
      if(spot){
        strip.hidden=true;
        const range=view.scrollHeight-view.clientHeight;
        strip.hidden=!trip;
        moveTo(offset*Math.max(0,range));
      }
      const range=spot||!quote?null:locateQuote(text,{quote,paragraph,start})[0],at=range?.getClientRects()[0]||letter(line,start||0);
      const {top,bottom}=onScreen(),down=at.top-top,room=bottom-top;
      // 书签回到当时那一屏，字号换过就把那一行放到最上面。划线在很长的段落里时，露出那一句。
      if(spot?down<0||down>room*.4:at.bottom>bottom-40)moveTo(view.scrollTop+down-(spot?16:room*.25));
    }
    if(spot&&(note?.precise||note?.favorite))showRange(note.source,true);
    else if(spot&&quote)showRange({paragraph,start,quote},false,3000);
    if(!trip)return;
    trip.moved=0;
    if(chapter===from.chapter&&Math.abs(view.scrollTop-from.top)<view.clientHeight*.3)settle();
  }
  async function goBack(){
    if(!trip||!current)return;
    const {from}=trip,active=current;
    clearTimeout(tripTimer);
    trip=null;
    strip.hidden=true;
    view.focus({preventScroll:true});
    if(!await go(from.chapter,from.offset,false)||current!==active)return;
    const line=from.line===null?null:text.getElementsByTagName('p')[from.line];
    if(line)moveTo(view.scrollTop+line.getBoundingClientRect().top-view.getBoundingClientRect().top-from.gap);
    view.scrollLeft=from.left;
  }
  const contents=createContents({ui,notebook,bookIds,openNotes,show,simplify,jump:leap});
  const toc=()=>current&&contents.open(current);

  // 指定句子时记到那一行，不指定时记这一屏的开头。多枚书签分开取消。
  let marking=false,spotFrame=0,tall=0;
  function letter(line,at=0){
    if(!line.textContent)return line.getBoundingClientRect();
    const [node,from]=textPoint(line,Math.max(0,Math.min(at,line.textContent.length-1)));
    const range=document.createRange();
    range.setStart(node,from);
    range.setEnd(node,from+1);
    return range.getClientRects()[0]||line.getBoundingClientRect();
  }
  function spotsHere(){
    const here=(current?.spots||[]).filter(({source})=>source.chapter===current.index);
    if(!here.length||!textual())return here;
    if(!current.ready)return [];
    const {lines,top,bottom}=onScreen(),mark=unmoved()&&parked.mark;
    return here.filter(({id,source})=>{
      // 开着小书童没翻动，打开前那一屏里的也算在眼前。
      if(mark&&(parked.held.includes(id)||source.paragraph===mark.paragraph&&source.start===mark.start))return true;
      const line=lines[source.paragraph??0],at=line&&letter(line,(source.start||0)+(source.focus||0));
      return !!at&&at.bottom>top+2&&at.top<bottom-2;
    });
  }
  function showSpot(){
    if(!marking)$('mark-spot').setAttribute('aria-pressed',String(spotsHere().length>0));
  }
  const spotSoon=()=>{spotFrame||=requestAnimationFrame(()=>{spotFrame=0;if(current)showSpot();});};
  // 换字号、开小书童、收起按钮都会让这一屏的内容变。
  const resized=new ResizeObserver(()=>{tall=view.scrollHeight;spotSoon();});
  resized.observe(text);
  resized.observe(view);
  signal.addEventListener('abort',()=>resized.disconnect(),{once:true});
  // 从半句露出来的，往后让到下一句开头，列表里看着才是一句整话。
  function spotPlace(){
    const short=words=>Array.from(words).slice(0,40).join('').trimEnd();
    if(!textual()||!text.querySelector('p')){
      const words=Array.from(text.querySelector('.textLayer')?.childNodes||[],node=>node.nodeName==='BR'?'\n':node.textContent).join('');
      return place({quote:short(joinLines(words).trim())});
    }
    const {lines,first,top,bottom}=onScreen(),shown=(i,at)=>!!lines[i]&&letter(lines[i],at).bottom<=bottom;
    const cutOff=at=>letter(lines[paragraph],at).top<top-3;
    let paragraph=Math.min(first,lines.length-1),start=0,words=lines[paragraph].textContent;
    if(!words)return place({paragraph,start,quote:''});
    if(cutOff(0)){
      const from=shownFrom(lines[paragraph],top);
      const next=sentenceEnd(words,from),after=next+/^\s*/u.exec(words.slice(next))[0].length;
      if(after<words.length&&shown(paragraph,after))start=after;
      else if(shown(paragraph+1,0))words=lines[++paragraph].textContent;
      else start=from+/^[\s，。！？；：、,.!?;:…”’」』》）)\]]*/u.exec(words.slice(from))[0].length%(words.length-from);
    }
    return place({paragraph,start,quote:short(words.slice(start))});
  }
  function showRange(source,scroll=false,ms=3000){
    const ranges=locateQuote(text,source);
    if(!ranges.length)return;
    const range=ranges[0],at=range.getBoundingClientRect(),{top,bottom}=bars.pane();
    if(scroll){
      const target=source.focus?letter(range.startContainer.parentElement.closest('p'),paragraphOffset(range)+source.focus):at;
      moveTo(view.scrollTop+target.top-top-Math.min(110,(bottom-top)*.18));
      chosenLine={...source,focus:source.focus||0,restored:true};
    }
    paint({pin:ranges});
    clearTimeout(flashTimer);
    // 译注换行或拆分文本节点后重画同一句，计时从首次定位开始。
    resumePin=source;
    flashTimer=setTimeout(dismissPin,ms);
  }
  function pinSentence(pick){
    if(!Number.isInteger(pick.paragraph))return;
    settle();
    current.review=null;
    $('review-location').hidden=true;
    clearRange(text);
    schedule();
    remember({paragraph:pick.paragraph,start:pick.start,length:pick.quote.length,gap:16});
    showRange(pick,false,3000);
    notify('已记住这句话，下次从这里接着读');
  }
  async function collect(pick){
    if(marking||!current?.ready)return;
    const active=current,source=pick?place(pick):unmoved()&&parked.mark||spotPlace();
    if(active.spots?.some(n=>['chapter','paragraph','start'].every(k=>n.source[k]===source[k])))return notify('这句话已收藏');
    marking=true;
    try{
      const saved=await notebook.save({source,kind:'mark',spot:true,...(pick?{favorite:true}:{})});
      if(active!==current)return;
      active.spots=[...(active.spots||[]).filter(n=>n.id!==saved.id),saved];
      clearRange(text);
      $('panel').close();
      notify('已加书签');
    }catch(error){notify(error.message);}
    finally{marking=false;if(current)showSpot();}
  }
  function bookmarks(){
    if(!current?.ready)return;
    remember();
    const row=sync.read(current.book.id),latest=latestReading(row);
    let state=latest&&latest===row.other?{...latest,updatedAt:latest.at}:row;
    // 旧版选句同时是续读位置和收藏。仍显示旧标记，不为迁移伪造阅读事件。
    const legacy=current.legacy;
    if(legacy&&legacy.updated>=state.updatedAt&&current.spots?.some(n=>n.id===legacy.id)){
      const {chapter,offset,paragraph,start,quote}=legacy.source;
      state={chapter,offset,progress:100*(chapter+offset)/current.doc.chapters.length,updatedAt:legacy.updated,
        anchor:{paragraph,start,length:quote.length,gap:16,history:state.anchor?.history}};
    }
    const resume=resumeSection(current.doc,state,async p=>{
      const active=current;
      await leap({chapter:p.chapter,offset:p.offset,paragraph:p.paragraph??null,start:p.start,spot:true});
      if(current===active&&active.index===p.chapter&&active.ready){
        restoreAnchor(p);
        active.top=view.scrollTop;
        meter();
        flash(p.chapter,p);
      }
    },()=>collect());
    contents.open(current,resume);
  }
  const canFollow=()=>current?.ready&&textual()&&!root.hidden&&!document.hidden&&!app.dataset.paused&&
    !$('panel').open&&!companion.active&&!menu.open&&!chapterRange(text);
  const guide=()=>guideSettings(prefs.guides?.[current.book.id]);
  const {attend}=kitten($('reader-tutor'),{signal});
  let appliedBias='';
  const bias=()=>preferences&&current&&guide().mode!=='自选'?guideBias(preferences,current.book.id):'';
  function preferencesChanged(){
    if(!current?.ready||!parallel.enabled()||guide().mode==='自选')return;
    const next=bias();
    if(next===appliedBias)return;
    appliedBias=next;
    parallel.schedule();
  }
  function cacheScope(){
    const scope=owner?.();
    return scope&&current&&preferences?.get('deskControls')?.guide!==false?{scope,bookId:current.book.id,chapter:current.index}:null;
  }
  function guideKey(){
    const info=cacheScope();
    return info&&'hdy-reading-guide:'+JSON.stringify([info.scope,info.bookId]);
  }
  const parallel=inlineTranslation({
    cacheScope,archive,
    ahead:()=>position().offset>=.7&&current.doc.chapters[current.index+1]?.paragraphs,
    display:show,
    attend,
    chat,text,follow:pick=>openBook('',pick),button:$('translate'),notify,
    screen(){
      if(!canFollow()||tutor.active)return;
      const area=onScreen();
      area.bottom=Math.min(area.bottom,tutor.top?.()??Infinity);
      return area;
    },
    settings:()=>{
      appliedBias=bias();
      return {...guide(),bias:appliedBias};
    },
    enrich:fields=>mind?.guide(fields,current.book.id),
    context(pure,next=false){
      const {book,doc}=current,index=current.index+Number(next),location=book.id+' '+index;
      return {title:book.title.slice(0,300),chapterTitle:doc.chapters[index].title.slice(0,300),
        ...(!pure&&locationPattern.test(location)?{location}:{})};
    },
    layout(change,wrapped){
      const still=unmoved();
      const anchor=current.restoring;
      hold(change,true);
      if(anchor&&!wrapped&&!still)restoreAnchor(anchor);
      if(still)Object.assign(parked,{still:view.scrollTop,restyled:true});
      current.top=view.scrollTop;
      tall=view.scrollHeight;
      if(wrapped){
        void decorate();
        if(resumePin)paint({pin:locateQuote(text,resumePin)});
      }
      trail=[];
      meter();
      arm();
    }
  });
  function switchTranslation(){
    if(!current?.ready||!textual())return;
    if(!parallel.enabled()&&preferences?.get('deskControls')?.guide===false)return notify('随文陪读已在小书童的书桌关闭');
    clearRange(text);
    menu.hide();
    current.restoring=null;
    parallel.toggle();
    saveGuide();
  }
  function saveGuide(){
    const key=guideKey();
    try{if(key)localStorage.setItem(key,parallel.enabled()&&!parallel.paused()?'on':'off');}catch{}
  }
  // 追问或进入讲书时只让书童接单。收起后从原文停留处恢复。
  const observer=new MutationObserver(()=>{
    if(!parallel.enabled())return;
    if(tutor.active)parallel.reset();
    else parallel.schedule();
  });
  observer.observe(app,{attributes:true,attributeFilter:['data-tutor']});
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  const companionButton=$('translate');
  let press,long=false;
  const cancelPress=()=>clearTimeout(press);
  companionButton.onpointerdown=e=>{
    if(e.button!==0)return;
    long=false;
    cancelPress();
    press=setTimeout(()=>{if(current?.ready&&textual()){long=true;configure(true);}},520);
  };
  companionButton.onpointerup=companionButton.onpointerleave=companionButton.onpointercancel=cancelPress;
  // 长按弹窗后松手，阻止浏览器把合成点击送到刚出现的遮罩。
  companionButton.addEventListener("touchend",event=>{
    if(long&&event.cancelable)event.preventDefault();
  },{passive:false,signal});
  companionButton.oncontextmenu=e=>e.preventDefault();
  companionButton.onclick=e=>{
    cancelPress();
    if(!long||!e.detail)switchTranslation();
    long=false;
  };
  signal.addEventListener('abort',cancelPress,{once:true});
  signal.addEventListener('abort',()=>parallel.reset(true),{once:true});
  window.addEventListener('online',()=>parallel.retry(),{signal});
  function applyRoom(key){
    if(prefs.followDesk===false)app.dataset.interface=dark()?'dark':'light';
    else delete app.dataset.interface;
    app.dataset.topics=prefs.topics===false?'off':'on';
    app.dataset.order=prefs.order||'recent';
    app.dataset.shelf=prefs.shelfView||'cover';
    app.toggleAttribute('data-hide-study',prefs.prestudy===false);
    root.toggleAttribute('data-icons',prefs.labels===false);
    root.toggleAttribute('data-auto-hide',!!prefs.autoHide);
    root.toggleAttribute('data-keep-bars',prefs.autoHide===false);
    root.toggleAttribute('data-no-meter',prefs.meter===false);
    if(key==='progressSync')sync.setEnabled(prefs.progressSync);
    if(current){dress();bars.start();}
    if(key){keep();if(key==='order'||key==='shelfView')redraw();}
  }
  system.addEventListener('change',()=>applyRoom(),{signal});
  applyRoom();
  function configure(onlyGuide=false,tab=0){
    const pdf=!!current?.doc.renderPage;
    if(onlyGuide){
      if(!current||!textual())return;
      const book=current.book,settings=guide();
      let changed=false;
      const options=guideControls({settings,allowed:preferences?.get('deskControls')?.guide!==false,parallel:{...parallel,async clear(regenerate){changed=false;await parallel.clear(regenerate);if(current?.book===book)saveGuide();},pause(){parallel.pause();saveGuide();}},tone:prefs.tone,toggle:switchTranslation,ask:openBook,close:()=>$('panel').close(),
        save:patch=>{
          const next={...guide(),...patch};
          prefs.guides={...prefs.guides,[book.id]:next};
          if(patch.tone){text.dataset.tone=patch.tone;text.toggleAttribute('data-personal',true);}
          changed=settings.mode!==next.mode||JSON.stringify(settings.chosen)!==JSON.stringify(next.chosen);
          if('preload' in patch)parallel.preload(next.preload);
          keep();
        }});
      $('panel').addEventListener('close',()=>{
        if(changed&&current?.book===book&&parallel.enabled())parallel.refresh();
      },{once:true});
      return panel('陪读设置',options);
    }
    const layout=el('div',null,'options');
    const preview=el('div',current&&text.querySelector('p')?.textContent.slice(0,58)||'窗外月明，纸上有光。','room-preview');
    preview.dataset.paper=style('theme');
    preview.style.fontFamily=style('font')==='serif'?'var(--serif)':style('font')==='system'?'system-ui':'var(--sans)';
    preview.style.fontSize=style('size')+'px';
    preview.style.lineHeight=style('line');
    const plain=usual(phone.matches);
    async function update(key,val){
      const active=current,offset=current?spotNow().offset:0;
      if(key==='reset'){
        for(const k of ['theme','font','size','line'])delete chosen[k];
        prefs.zoom=100;
        prefs.script='original';
      }else if(key==='script'||key==='zoom')prefs[key]=val;
      else if(val===undefined||key!=='theme'&&val===plain[key])delete chosen[key];
      else chosen[key]=val;
      if(key==='script'){
        try{await prepare(active?.controller.signal||signal);}
        catch{prefs.script='original';notify('转换字库没有载入，已保留原文');}
        if(current!==active||signal.aborted)return;
      }
      if(current){
        if(pdf||key==='script'||key==='reset'){
          theme();
          if(key!=='theme')await go(current.index,offset,false);
        }else restyle(true);
      }
      keep();
      if($('panel').open&&current===active)configure(false,1);
    }
    const row=(label,key,options)=>{
      const group=el('div',null,'option-row');
      group.append(el('span',label));
      for(const [val,name] of options){
        const b=button(name,()=>update(key,val));
        b.setAttribute('aria-pressed',String((key==='theme'?chosen.theme:prefs[key]??style(key))===val));
        group.append(b);
      }
      layout.append(group);
    };
    const step=(label,key,min,max,by)=>{
      const value=style(key),group=el('div',null,'option-row room-step');
      group.append(el('span',label));
      for(const dir of [-1,1]){
        const next=Number((value+dir*by).toFixed(2));
        const b=button(dir===1?'＋':'−',()=>update(key,next));
        b.disabled=next<min||next>max;
        b.setAttribute('aria-label',(dir===1?'增加':'减小')+label);
        group.append(b);
        if(dir<0)group.append(el('output',String(value)));
      }
      layout.append(group);
    };
    row('纸张','theme',themes);
    if(pdf)row('缩放','zoom',[100,125,150,200].map(n=>[n,n+'%']));
    else{
      row('字体','font',fonts);
      step('字号','size',12,40,1);
      step('行距','line',1.2,3,.05);
      row('文字','script',[['original','原文'],['cn','简体']]);
    }
    layout.append(button('恢复默认排版',()=>update('reset'),'text-button'));
    roomSettings({ui,prefs,tab,configure,apply:applyRoom,preview,layout,clock:clock(),syncState,compact:current?bars.small():innerWidth<=860,
      guide:current&&textual()?()=>configure(true):null,manage:()=>mind.manage({bookId:current?.book.id||''})});
  }
  const selection=()=>current?.ready&&excerpt(text,chapterRange(text));
  const place=pick=>{
    const {book,doc,index}=current;
    return {bookId:book.id,title:book.title,author:book.author||'',chapter:index,
      chapterTitle:text.querySelector('h1')?.textContent||doc.chapters[index].title,
      offset:position().offset,paragraph:pick.paragraph??null,start:pick.start??null,quote:pick.quote,
      simplified:prefs.script==='cn'&&!!converter};
  };
  // 每一章画一次线：自己的划线和想法、微信读书里的划线。原文对不上的就不画，仍留在笔记里。
  async function decorate(){
    const active=current,{index,doc,book}=active;
    // 按页看的书只有书签要看，读一次就够，有变动再读。
    if(doc.renderPage&&active.spots&&!active.stale)return showSpot();
    let own;
    active.stale=false;
    try{own=await notebook.of(bookIds(book));}catch{return;}
    if(current!==active)return;
    active.spots=own.filter(note=>kindOf(note)==='bookmark'&&note.source.bookId===book.id);
    own=own.filter(note=>kindOf(note)!=='bookmark');
    showSpot();
    if(doc.renderPage||active.index!==index||!active.ready)return;
    const lines=text.querySelectorAll('p');
    marks=own.filter(note=>note.source.quote&&note.source.chapter===index&&!note.source.from)
      .map(note=>({note,quote:note.source.quote,ranges:locateQuote(text,note.source)}));
    const known=new Set(marks.map(m=>m.quote));
    for(const item of [...(book.read?.marks||[]),...(book.read?.thoughts||[]).map(t=>({text:t.quote,thought:t.text}))]){
      if(!item.text||known.has(item.text)||item.text.length<4)continue;
      const quote=show(item.text.trim());
      if(![...lines].some(p=>p.textContent.includes(quote.split('\n')[0])))continue;
      marks.push({away:item,quote,ranges:locateQuote(text,{quote})});
    }
    marks=marks.filter(m=>m.ranges.length);
    paint({mark:marks.filter(m=>m.away?!m.away.thought:kindOf(m.note)!=='thought').flatMap(m=>m.ranges),
      thought:marks.filter(m=>m.away?.thought||m.note&&kindOf(m.note)==='thought').flatMap(m=>m.ranges)});
  }
  notebook.watch(()=>{
    if(current)current.stale=true;
    if(current?.ready)void decorate();
  });
  const chapterText=()=>{
    const {doc,index}=current;
    return {label:doc.renderPage?'本页概括':'本章概括',
      text:async()=>doc.pageText?doc.pageText(index):doc.chapters[index].paragraphs.join('\n')};
  };
  // 读过的部分：真正停留过的段落，且不超过 upto。跳过去的不算；没有记录就少带，不去猜。
  const read=(upto=stop())=>readSoFar(current.doc.chapters,sync.read(current.book.id).seen,upto);
  function who(pick){
    if(!textual())return null;
    const {book,index}=current,paragraph=pick.paragraph??0,line=current.doc.chapters[index].paragraphs[paragraph]||'',whole=unbroken(paragraph);
    return {find:name=>{
      // 界面可能换成了简体，原文里要按原来的字找。
      const plain=text.querySelectorAll('p')[paragraph]?.textContent||'',from=Math.max(0,Number.isInteger(pick.start)?pick.start:plain.indexOf(name));
      const original=line.slice(from,from+name.length);
      // 选着字的这一段不一定看完了，只取到这句话为止。
      const upto={chapter:index,paragraph,from:whole?0:sentenceStart(line,from),end:sentenceEnd(line,from+name.length)};
      const same=original&&show(original)===name?original:name;
      return mentions(read(upto),same);
    },jump:spot=>{
      if(innerWidth<=760)tutor.close();
      void jumpTo({bookId:book.id,chapter:spot.chapter,paragraph:spot.paragraph,offset:0,quote:spot.quote});
    }};
  }
  function currentText(){
    if(!textual())return [];
    const pins=spotsHere().filter(n=>n.precise).map(n=>n.source);
    const pane=onScreen();
    pane.bottom=Math.min(pane.bottom,tutor.top?.()??Infinity);
    return onPage(pane,chosenLine,Date.now()-hoverLine?.at<15000?hoverLine:null,pins,shownFrom)
      .map(p=>({...p,chapter:current.index,chapterTitle:current.doc.chapters[current.index].title,offset:position().offset}));
  }
  // 书里的「小书童」按钮：对着整本已经读过的部分。
  function openBook(start='',pick){
    if(!current?.ready)return;
    $('recall').hidden=true;
    const {book,index,doc}=current,chapters=doc.chapters,source={...place({quote:''}),paragraph:null,start:null},here=textual()&&stop();
    let still;
    // 面板一打开，露出来的字就少了。没翻动过，仍以打开前停的地方为准。
    const known=()=>read(current.index===index&&view.scrollTop===still?here:stop());
    const recent=async max=>textual()?lastPart(known(),max):doc.pageText?doc.pageText(index):'';
    const tools=[
      ...(textual()?[talkTool(async()=>(known().find(c=>c.chapter===index)?.lines||[]).join('\n'),
        question=>{tutor.close();companion.open({view:'write',source,note:{id:crypto.randomUUID(),revision:0,source,thought:'',ai:'',kind:'thought',review:true,question,created:Date.now()}});})]:[]),
      pageTool(()=>gathered(book)),
      guideTool({author:book.author,titles:textual()?chapters.map(c=>c.title):[],
        opening:async()=>textual()?chapters.slice(0,3).flatMap(c=>c.paragraphs).join('\n').slice(0,1500):doc.pageText?doc.pageText(0):''})];
    // 还没读过什么的书，另外几样都说不出来，导读放最前面。
    if(textual()&&!known().length)tools.unshift(tools.pop());
    let options=currentText(),delay;
    const location=textual()?{
      atEnd:()=>view.scrollTop+view.clientHeight>=view.scrollHeight-5,
      list:()=>options,
      update:()=>{options=canFollow()?currentText():[];},
      light:choice=>{if(choice.chapter===current.index)showRange(choice,false,2900);},
      listen:(refresh,signal)=>{
        // 真实滚动停稳后再换段。排入译文产生的滚动已由 layout 对齐，不算翻动。
        followPage=(reset=false)=>{
          clearTimeout(delay);
          if(reset){options=[];refresh();return;}
          delay=setTimeout(()=>{
            if(signal.aborted||!canFollow()||current.doc!==doc)return;
            location.update();
            refresh();
          },480);
        };
        text.addEventListener('click',()=>followPage(),{signal});
        signal.addEventListener('abort',()=>{clearTimeout(delay);followPage=null;},{once:true});
      }
    }:null;
    const earlierMarks=point=>marks.filter(({note})=>note?.source.chapter===point.chapter&&
      Number.isInteger(note.source.paragraph)&&note.source.paragraph<point.paragraph).map(m=>({quote:m.quote}));
    beside(()=>hold(()=>tutor.open({kind:'book',guidePick:pick,source,start,tools,location,
      annotations:()=>parallel.annotations(),marks:earlierMarks,background:()=>recent(3000)}),true));
    still=view.scrollTop;
  }
  // 打开侧栏会改变排版宽度。以选中的这句为准，前后停在同一处，手机上露在面板上方。
  function consult(pick,kind){
    if(current?.ready&&!signal.aborted)beside(()=>aside(pick,kind));
  }
  function aside(pick,kind){
    const range=chapterRange(text)?.cloneRange()||pick.ranges?.[0];
    const before=range?.getBoundingClientRect().top;
    const done=readSeen(sync.read(current.book.id).seen).get(current.index)||[],lines=Array.from(text.querySelectorAll('p'),p=>p.textContent);
    const context=pick.context&&contextOf(lines,pick,i=>done.some(([from,to])=>from<=i&&i<=to),unbroken);
    tutor.open({source:place(pick),kind,sentence:pick.sentence,context:context||'',chapter:chapterText(),who:who(pick)});
    clearRange(text);
    if(!range)return;
    paint({pick:pick.ranges||[range]});
    bars.fit();
    const now=range.getBoundingClientRect(),room=tutor.top?.()??Infinity;
    view.scrollTop+=now.top-before;
    const {top,bottom}=bars.pane(),after=range.getBoundingClientRect(),limit=Math.min(bottom,room)-14;
    if(after.bottom>limit)view.scrollTop+=Math.min(after.bottom-limit,Math.max(0,after.top-top-14));
  }
  async function act(name,pick){
    if(!current?.ready)return;
    if(name==='pin')return pinSentence(pick);
    if(name==='star')return collect(pick);
    if(name==='copy'){await ui.copy(pick.quote);return clearRange(text);}
    if(name==='ask'||name==='word')return consult(pick,name);
    if(name==='think'){
      clearRange(text);
      return companion.open({view:'write',source:place(pick),note:pick.note&&kindOf(pick.note)!=='excerpt'?pick.note:null});
    }
    try{
      if(name==='unmark'){if(!bare(pick.note))return;await notebook.remove(pick.note);return notify('已删掉这条划线');}
      const source=place(pick);
      if(name==='mark'&&marks.some(({note})=>bare(note)&&note.source.quote===source.quote&&
        note.source.paragraph===source.paragraph&&note.source.start===source.start)){
        clearRange(text);
        return notify('这句已经划过了');
      }
      await notebook.save({source,kind:name==='keep'?'excerpt':'mark'});
      clearRange(text);
      notify(name==='keep'?'已摘抄，在「笔记」里能看到':'已划线');
    }catch(error){notify(error.message);}
  }
  // 选区只盖住字，行与行之间露出纸。浏览器自带的会连行距一起染；不支持时仍用它。
  document.addEventListener('selectionchange',()=>{
    const range=current?.ready&&textual()&&supported()&&chapterRange(text);
    if(range)paint({sel:[range.cloneRange()]});else erase('sel');
    if(!range&&text.hasAttribute('data-picked')){parallel.schedule();followPage?.();}
    text.toggleAttribute('data-picked',!!range);
  },{signal});
  const menu=createPickMenu({ui,text,scroller:view,act,pane:()=>bars.pane(true),pick:range=>excerpt(text,range),
    enabled:()=>!!current?.ready&&!root.hidden&&!$('panel').open&&!companion.active});
  // 图片书点左右两边翻页，中间不动。放大后要拖着看，就不接点按。
  view.addEventListener('click',event=>{
    if(!current?.ready||!current.doc.pictures||event.target.closest('button')||view.scrollWidth>view.clientWidth)return;
    const {left,width}=view.getBoundingClientRect(),at=(event.clientX-left)/width;
    if(at<.35||at>.65)go(current.index+(at<.35?-1:1)*(current.doc.rtl?-1:1));
  });
  // 点一下正文中间，收起或叫出顶栏和底栏。正选着字、开着菜单时这一下是用来取消的，不算。
  let finger='mouse',calm=true,wait;
  view.addEventListener('pointerdown',event=>{finger=event.pointerType;calm=!menu.open&&!chapterRange(text);clearTimeout(wait);},{capture:true,passive:true});
  view.addEventListener('click',event=>{
    if(!current?.ready||!calm||menu.open||chapterRange(text)||event.target.closest('button,a'))return;
    const mouse=finger==='mouse',{left,width}=view.getBoundingClientRect(),at=(event.clientX-left)/width,edge=current.doc.pictures&&view.scrollWidth<=view.clientWidth?.35:.12;
    if(mouse&&(!bars.small()||event.detail>1)||at<edge||at>1-edge)return;
    // 鼠标双击是选词，等一等再动。
    if(mouse)wait=setTimeout(()=>{if(current?.ready&&!menu.open&&!chapterRange(text))bars.toggle();},280);
    else bars.toggle();
  });
  // 点一下画过线的地方，弹出同一条菜单。
  text.addEventListener('click',event=>{
    if(!current?.ready||chapterRange(text)||menu.open)return;
    const hit=marks.find(m=>m.ranges.some(range=>Array.from(range.getClientRects()).some(r=>
      event.clientX>=r.left-2&&event.clientX<=r.right+2&&event.clientY>=r.top-2&&event.clientY<=r.bottom+2)));
    if(!hit)return;
    const lines=Array.from(text.querySelectorAll('p')),first=hit.ranges[0];
    const paragraph=lines.findIndex(p=>p.contains(first.startContainer));
    const plain=bare(hit.note);
    menu.show({quote:hit.quote,paragraph,start:paragraphOffset(first),ranges:hit.ranges,note:hit.note,sentence:hit.quote,
      context:lines[paragraph]?.textContent||''},()=>hit.ranges.flatMap(range=>Array.from(range.getClientRects())),
      ['ask','copy',...(plain?['unmark']:hit.away?['mark']:[]),'think','keep','word']);
  });
  $('return-position').onclick=()=>{
    const spot=current?.review;
    if(spot)void returnTo(spot.bookId===current.book.id&&spot.beside?.width===view.clientWidth?{...spot,offset:spot.beside.offset}:spot);
  };
  $('continue-here').onclick=()=>{
    if(!current?.ready||!current.review)return;
    current.review=parked=null;
    $('review-location').hidden=true;
    text.querySelector('[data-located]')?.removeAttribute('data-located');
    view.focus({preventScroll:true});
    meter();
    schedule();
    remember();
    arm();
  };
  $('back').onclick=back;
  $('study-status').onclick=()=>notify($('study-status').textContent);
  $('reader-tutor').title='问小书童';
  $('reader-tutor').onclick=()=>{
    if(tutor.close())return;
    const pick=selection();
    if(pick&&!pick.tooLong)return consult(pick,'ask');
    openBook();
  };
  $('recall').onclick=()=>openBook($('recall').dataset.start);
  $('reader-notes').onclick=()=>current&&openNotes(current.book);
  $('guide-options').onclick=()=>configure(true);
  $('tune').onclick=()=>configure(false,1);
  $('mark-spot').title='书签 · 续读、收藏和最近足迹';
  $('mark-spot').onclick=bookmarks;
  $('toc').onclick=toc;
  $('prev').onclick=()=>go(current.index-1);
  $('next').onclick=()=>go(current.index+1);
  seek.oninput=()=>showMeter(+seek.value/100);
  seek.onchange=()=>{
    const target=+seek.value*current.doc.chapters.length/10000;
    const index=Math.min(current.doc.chapters.length-1,Math.floor(target));
    go(index,target-index);
  };
  // 只在主动滚动后恢复跟译，程序定位、排版和切回前台不触发。
  function intent(e){
    if(current&&e.isTrusted)current.scrollUntil=performance.now()+800;
  }
  for(const type of ['wheel','touchmove','pointerdown'])view.addEventListener(type,intent,{passive:true,signal});
  view.onscroll=()=>{
    if(!current?.ready||app.dataset.paused)return;
    if(!unmoved())parked=null;
    if(current.top===view.scrollTop)return;
    current.restoring=null;
    if(tall===view.scrollHeight&&performance.now()<current.scrollUntil&&cacheScope())parallel.resumeOnScroll?.();
    followPage?.();
    // 换字号会带着位置跳，那不是读过去的。
    if(tall===view.scrollHeight){chosenLine=hoverLine=null;clearTimeout(hoverTimer);}
    const moved=tall===view.scrollHeight;
    if(moved)passed((view.scrollTop-current.top)/(view.clientHeight||1));
    tall=view.scrollHeight;
    current.top=view.scrollTop;
    spotSoon();
    parallel.schedule();
    meter();
    if(moved)schedule();
    arm();
  };
  function turn(direction){
    if(prefs.pages){
      const {top,bottom}=bars.pane(true),end=view.scrollHeight-view.clientHeight;
      if(direction>0?view.scrollTop<end-1:view.scrollTop>1){
        view.scrollBy(0,direction*Math.max(lineHeight(),bottom-top-lineHeight()));
        return;
      }
    }
    go(current.index+direction,prefs.pages&&direction<0?1:0);
  }
  view.addEventListener('touchstart',e=>{
    touch=e.touches.length===1&&!chapterRange(text)?e.touches[0]:null;
  },{passive:true});
  view.addEventListener('touchcancel',()=>{touch=null;},{passive:true});
  view.addEventListener('touchend',e=>{
    const start=touch;
    touch=null;
    if(!start||e.touches.length||!current||view.scrollWidth>view.clientWidth||chapterRange(text))return;
    const x=e.changedTouches[0].clientX-start.clientX;
    const y=e.changedTouches[0].clientY-start.clientY;
    if(Math.abs(x)>75&&Math.abs(x)>Math.abs(y)*2)turn(-Math.sign(x)*(current.doc.rtl?-1:1));
  },{passive:true});
  ui.root.addEventListener('keydown',e=>{
    const noFocus=ui.root===document&&e.target===document.body&&!document.querySelector('dialog[open]');
    if(!current||root.hidden||(!root.contains(e.target)&&!noFocus)||$('panel').open||e.defaultPrevented||
      e.isComposing||e.metaKey||e.altKey||e.ctrlKey||e.shiftKey||e.target===seek)return;
    if(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(e.key))intent(e);
    if((e.key==='t'||e.key==='T')&&!e.repeat&&e.keyCode!==229&&!app.dataset.paused&&!companion.active&&
      !e.target?.isContentEditable&&!e.target?.closest?.('input,textarea,select,[role=textbox],[contenteditable],dialog')&&canFollow()){
      e.preventDefault();
      switchTranslation();
    }
    if(e.key==='Escape'&&!e.repeat){
      e.preventDefault();
      if(menu.open){menu.hide();clearRange(text);}
      else if(!bars.exitImmersion()&&!tutor.close())back();
    }
    if(e.key==='Enter'&&e.target===view&&!e.repeat){
      const pick=selection();
      if(pick&&!pick.tooLong){e.preventDefault();menu.hide();consult(pick,'ask');}
    }
    if(['ArrowLeft','ArrowRight'].includes(e.key)&&view.scrollWidth<=view.clientWidth){
      if(chapterRange(text))return;
      e.preventDefault();
      turn((e.key==='ArrowLeft'?-1:1)*(current.doc.rtl?-1:1));
    }
  },{signal});
  $('panel').addEventListener('close',()=>{parallel.schedule();followPage?.();},{signal});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){parallel.reset();remember();sync.hold();}
    else {arm();followPage?.();parallel.schedule();}
  },{signal});
  window.addEventListener('pagehide',()=>{remember();sync.hold();},{signal});
  phone.addEventListener('change',()=>{if(current)restyle(false);},{signal});
  window.addEventListener('resize',()=>{
    clearTimeout(reflow);
    // 转屏幕、收放键盘挤动的，不算本人翻动。正回看别处时不算停在原处。
    if(current?.ready)current.top=view.scrollTop;
    if(current&&!current.review&&parked?.index===current.index)parked.still=view.scrollTop;
    if(current?.doc.renderPage)reflow=setTimeout(async()=>{
      if(!current||app.dataset.paused)return;
      const kept=unmoved()&&parked;
      if(!await go(current.index,position().offset,false)||!kept)return;
      // 重画的工夫关掉了小书童，也放回打开前的地方。
      if(kept===parked){kept.still=view.scrollTop;meter();}
      else if(!parked)view.scrollTop=kept.at.offset*Math.max(0,view.scrollHeight-view.clientHeight);
    },150);
    else if(current?.ready){meter();arm();parallel.schedule();}
  },{signal});
  return {remember,configure,preferencesChanged,stopGuide:()=>{if(parallel.enabled())parallel.toggle();},open,exit,prepare,locate,go,dress,undress,showBars:()=>bars.top(),active:()=>current?.book.id,book:()=>current?.book,chapters:()=>current?.doc.chapters,
    // 小书童关上时排版宽度会变。盯住屏幕最上面那个字，变完停回原处，再去掉临时标出的那句。
    pause(){
      remember();
      clearTimeout(watch);
      watch=0;trail=[];
      if(!current?.ready)return;
      const {lines,first,top}=onScreen(),line=lines[first],at=line&&shownFrom(line,top);
      current.paused={width:view.clientWidth,scroll:view.scrollTop,line,at,gap:line&&letter(line,at).top-top};
    },
    resume(){
      if(!current?.ready)return;
      bars.fit();
      const kept=current.paused;
      if(kept){
        view.scrollTop=kept.scroll;
        if(view.clientWidth!==kept.width&&kept.line?.isConnected)
          view.scrollTop+=letter(kept.line,kept.at).top-bars.pane().top-kept.gap;
        current.top=view.scrollTop;
        current.paused=null;
      }
      view.focus({preventScroll:true});arm();meter();followPage?.();parallel.schedule();
    },
    around(change){
      const back=current&&unmoved()?parked:null;
      if(back)remember();
      parked=null;
      hold(()=>{change();erase('pick');},true);
      parallel.schedule();
      // 按页看的书认不出最上面是哪个字，照比例放。
      if(back&&!back.word)view.scrollTop=back.at.offset*Math.max(0,view.scrollHeight-view.clientHeight);
      else if(back&&!back.restyled&&view.clientWidth===back.width)view.scrollTop=back.top;
      else if(back&&sameWord(back)){
        putBack(back);
        // 滚动数可能刚好没变，不会有滚动事件。
        jot(back);
      }
    },destroy:()=>exit(false)};
}
