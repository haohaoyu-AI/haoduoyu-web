import {el,button} from './common.mjs';
const clamp=(n,max=1)=>Math.max(0,Math.min(n,max));
const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));

export function createReader({ui,sync,settings,leave,back,saveSettings}){
  const {$,panel,notify,app,signal}=ui;
  const root=$('reader'), view=$('viewport'), text=$('text'), seek=$('seek');
  const prefs={size:20,zoom:100,theme:'paper',line:1.95,script:'original',...settings};
  let converter;
  async function prepare(signal){
    if(prefs.script==='cn'&&!converter){
      const {Converter}=await import('opencc-js/t2cn');
      signal.throwIfAborted();
      converter=Converter({from:'t',to:'cn'});
    }
  }
  const show=value=>prefs.script==='cn'&&converter?converter(value):value;
  let current,rendering,timer,reflow,touch;
  function theme(){
    app.dataset.theme=prefs.theme;
    text.style.fontSize=prefs.size+'px';
    text.style.lineHeight=String(prefs.line);
  }
  function mark(){
    const state=sync.read(current.book.id);
    $('save').setAttribute('aria-pressed',String(state.saved));
    $('save').setAttribute('aria-label',state.saved?'移出书架':'加入书架');
    $('save').title=$('save').getAttribute('aria-label');
  }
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
    const {progress}=position();
    seek.value=Math.round(progress*100);
    showMeter(progress);
  }
  function remember(){
    clearTimeout(timer);
    if(!current?.ready||!current.changed)return;
    current.changed=false;
    const next=position();
    const old=sync.read(current.book.id);
    if(old.chapter!==next.chapter||Math.abs(old.offset-next.offset)>.00001)sync.change(current.book.id,next);
  }
  function schedule(){
    current.changed=true;
    clearTimeout(timer);
    timer=setTimeout(remember,850);
  }
  function exit(restore=true){
    if(restore)remember();
    clearTimeout(timer);
    clearTimeout(reflow);
    sync.reading(null);
    rendering?.abort();
    current?.controller.abort();
    current?.doc.close?.();
    current=null;
    text.replaceChildren();
    $('panel').close();
    $('panel-body').replaceChildren();
    delete app.dataset.theme;
    if(restore)leave();
  }
  function completion(){
    current.shortOffset=1;
    view.scrollTop=view.scrollHeight;
    meter();
    schedule();
    notify('全书读完了');
  }
  function renderChapter(chapter,index,total){
    const title=el('h1',show(chapter.title));
    const count=el('small','第 '+(index+1)+' / '+total+' 节','kicker');
    const body=document.createDocumentFragment();
    body.append(count,title);
    for(const p of chapter.paragraphs)body.append(el('p',show(p)));
    const last=index+1===total;
    body.append(button(last?'读完本书':'下一章　→',()=>last?completion():go(index+1),'line end'));
    text.replaceChildren(body);
  }
  async function go(index,offset=0,explicit=true){
    if(!current||!Number.isInteger(index)||!current.doc.chapters[index])return;
    if(current.doc.renderPage)remember();
    clearTimeout(timer);
    rendering?.abort();
    rendering=new AbortController();
    const {signal}=rendering;
    const {doc}=current;
    current.index=index;
    current.shortOffset=offset;
    current.ready=false;
    const total=doc.chapters.length;
    const unit=doc.renderPage?'页':'章';
    $('prev').disabled=!index;
    $('next').disabled=index+1===total;
    $('prev').setAttribute('aria-label','上一'+unit);
    $('next').setAttribute('aria-label','下一'+unit);
    $('toc').lastChild.textContent=doc.renderPage?'页码':'目录';
    text.className=doc.renderPage?'pdf':'';
    view.scrollTo(0,0);
    if(doc.renderPage){
      const canvas=el('canvas');
      canvas.setAttribute('role','img');
      canvas.setAttribute('aria-label',doc.chapters[index].title);
      text.replaceChildren(el('small',(index+1)+' / '+total,'kicker'),canvas);
      try{
        await doc.renderPage(index,canvas,Math.min(1080,view.clientWidth-28)*prefs.zoom/100,signal);
      }catch{
        if(!signal.aborted)text.replaceChildren(el('p','这一页暂时无法显示'),button('重新加载',()=>go(index,offset),'line'));
        return;
      }
      if(signal.aborted)return;
      if(index===total-1)text.append(button('读完本书',completion,'line end'));
    }else renderChapter(doc.chapters[index],index,total);
    view.scrollTo(0,offset*Math.max(0,view.scrollHeight-view.clientHeight));
    meter();
    await frame();
    if(signal.aborted)return;
    current.ready=true;
    if(explicit)schedule();
  }
  function open(book,doc,controller){
    sync.reading(book.id);
    const state=sync.read(book.id);
    current={book,doc,controller,index:0,ready:false,changed:false};
    $('current').textContent=book.title;
    theme();
    mark();
    view.focus({preventScroll:true});
    go(clamp(state.chapter,doc.chapters.length-1),state.offset,false);
  }
  function toc(){
    const {doc,index}=current;
    const list=el('div',null,'chapters');
    const input=el('input');
    input.type='search';
    input.placeholder=doc.renderPage?'输入页码':'输入标题或序号';
    input.setAttribute('aria-label',input.placeholder);
    const update=()=>{
      const q=input.value.trim().toLowerCase();
      list.replaceChildren();
      const matches=doc.chapters.map((ch,i)=>({ch,i})).filter(({ch,i})=>!q||String(i+1)===q||show(ch.title).toLowerCase().includes(q)||ch.title.toLowerCase().includes(q));
      const active=matches.findIndex(m=>m.i===index);
      let first=Math.max(0,active-60),last=first+150;
      function range(){
        const nodes=matches.slice(first,last).map(({ch,i})=>{
          const btn=button(show(ch.title),()=>{$('panel').close();go(i);});
          if(i===index)btn.setAttribute('aria-current','true');
          return btn;
        });
        if(first)nodes.unshift(button('往前翻',()=>{last=first;first=Math.max(0,first-150);range();}));
        if(last<matches.length)nodes.push(button('往后翻',()=>{first=last;last+=150;range();}));
        list.replaceChildren(...(nodes.length?nodes:[el('p','没有找到相符的章节')]));
        list.scrollTop=0;
        list.querySelector('[aria-current]')?.scrollIntoView({block:'center'});
      }
      range();
    };
    input.oninput=update;
    input.onkeydown=e=>{
      if(e.key==='Enter'&&/^\d+$/.test(input.value)&&doc.chapters[Number(input.value)-1]){
        $('panel').close();
        e.preventDefault(); e.stopPropagation();
        go(Number(input.value)-1);
      }
    };
    panel(doc.renderPage?'跳到指定页':'目录',input,list);
    update();
  }
  function configure(){
    const pdf=!!current.doc.renderPage;
    const controls=el('div',null,'options');
    const row=(label,key,options)=>{
      const group=el('div',null,'option-row');
      group.append(el('span',label));
      for(const [val,name] of options){
        const b=button(name,async()=>{
          const offset=position().offset;
          const active=current;
          prefs[key]=val;
          if(key==='script'){
            try {await prepare(active.controller.signal);}
            catch {
              if(current!==active)return;
              prefs.script='original';
              $('panel').close();
              return notify('转换字库没有载入，已保留原文');
            }
            if(current!==active||prefs[key]!==val)return;
            go(current.index,offset,false);
          }
          for(const choice of group.querySelectorAll('button'))choice.setAttribute('aria-pressed',String(choice===b));
          theme();
          if(pdf&&key==='zoom')go(current.index,offset,false);
          else view.scrollTop=offset*Math.max(0,view.scrollHeight-view.clientHeight);
          saveSettings({...prefs});
        });
        b.setAttribute('aria-pressed',String(prefs[key]===val));
        group.append(b);
      }
      controls.append(group);
    };
    row('纸张','theme',[['paper','暖白'],['sage','浅绿'],['night','夜间']]);
    if(pdf)row('缩放','zoom',[100,125,150,200].map(n=>[n,n+'%']));
    else{
      row('文字','script',[['original','原文'],['cn','简体']]);
      row('字号','size',[16,18,20,24,28].map(n=>[n,String(n)]));
      row('行距','line',[[1.6,'紧凑'],[1.95,'标准'],[2.35,'宽松']]);
    }
    panel('阅读设置',controls);
  }
  $('back').onclick=back;
  $('save').onclick=()=>{
    const id=current.book.id,saved=!sync.read(id).saved;
    if(!sync.change(id,{saved}))return;
    mark();
    notify(sync.read(id).saved?'已加入我的书架':'已移出书架');
  };
  $('tune').onclick=configure;
  $('toc').onclick=toc;
  $('prev').onclick=()=>go(current.index-1);
  $('next').onclick=()=>go(current.index+1);
  seek.oninput=()=>showMeter(+seek.value/100);
  seek.onchange=()=>{
    const target=+seek.value*current.doc.chapters.length/10000;
    const index=Math.min(current.doc.chapters.length-1,Math.floor(target));
    go(index,target-index);
  };
  view.onscroll=()=>{if(current?.ready){meter();schedule();}};
  view.addEventListener('touchstart',e=>{touch=e.touches.length===1?e.touches[0]:null;},{passive:true});
  view.addEventListener('touchend',e=>{
    if(!touch||e.touches.length||!current||view.scrollWidth>view.clientWidth||window.getSelection()?.toString())return;
    const x=e.changedTouches[0].clientX-touch.clientX;
    const y=e.changedTouches[0].clientY-touch.clientY;
    if(Math.abs(x)>75&&Math.abs(x)>Math.abs(y)*2)go(current.index-Math.sign(x));
    touch=null;
  },{passive:true});
  ui.root.addEventListener('keydown',e=>{
    if(!current||root.hidden||$('panel').open||e.metaKey||e.altKey||e.ctrlKey||e.target===seek)return;
    if(e.key==='Escape'&&!e.isComposing&&!e.repeat){e.preventDefault();back();}
    if(['ArrowLeft','ArrowRight'].includes(e.key)&&view.scrollWidth<=view.clientWidth){
      e.preventDefault();
      go(current.index+(e.key==='ArrowLeft'?-1:1));
    }
  },{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)remember();},{signal});
  window.addEventListener('pagehide',remember,{signal});
  window.addEventListener('resize',()=>{
    clearTimeout(reflow);
    if(current?.doc.renderPage)reflow=setTimeout(()=>{if(current)go(current.index,position().offset,false);},150);
    else if(current?.ready)meter();
  },{signal});
  return {open,exit,prepare,active:()=>current?.book.id,destroy:()=>exit(false)};
}
