// 点「目录」打开的面板：目录、书签、划线、笔记放在一处，点哪条就到哪里。要改要删仍去笔记面板。
import {el,button} from './common.mjs';
import {icon} from './art.mjs';
import {kindOf,kinds} from './notebook.mjs';
import {quoteFinder} from './reader-selection.mjs';

/** 目录一行一条，带上属于哪一条（up）、下面有没有东西（kids）。书里没有层级时就是按章平铺。 */
export function rowsOf(chapters,toc){
  const path=[];
  const rows=(toc||chapters.map((chapter,i)=>({title:chapter.title,chapter:i,level:0}))).map(row=>({...row,up:-1,kids:false}));
  for(const [i,row] of rows.entries()){
    if(row.level){row.up=path[row.level-1];rows[row.up].kids=true;}
    path[row.level]=i;
  }
  return rows;
}
/** 正读着的这一章是哪一行：不超过它的最后一行。 */
export function rowAt(rows,chapter){
  let best=-1;
  for(const [i,row] of rows.entries())if(row.chapter<=chapter&&(best<0||row.chapter>=rows[best].chapter))best=i;
  return best;
}
export const above=(rows,i)=>{const out=[];for(let up=rows[i]?.up??-1;up>=0;up=rows[up].up)out.unshift(up);return out;};
/** 收起来的卷，下面的不显示。 */
export function unfolded(rows,open){
  const out=[];
  let shut=Infinity;
  for(const [i,row] of rows.entries()){
    if(row.level>shut)continue;
    out.push(i);
    shut=row.kids&&!open.has(i)?row.level:Infinity;
  }
  return out;
}
const values={〇:0,零:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9},units={十:10,百:100,千:1000};
/** 「第十二章」「第 12 回」里的数。 */
export function numberIn(title){
  const text=/^第\s*([〇零一二两三四五六七八九十百千万\d]+)\s*[章回话話节節卷部篇集]/u.exec(title.normalize('NFKC'))?.[1];
  if(!text)return null;
  if(/^\d+$/.test(text))return Number(text);
  if(!/[十百千万]/.test(text))return Number(Array.from(text,c=>values[c]??c).join(''));
  let sum=0,part=0,digit=0;
  for(const c of text){
    if(c in values)digit=values[c];
    else if(c==='万'){sum+=(part+digit)*10000;part=digit=0;}
    else if(c in units){part+=(digit||1)*units[c];digit=0;}
    else return null;
  }
  return sum+part+digit;
}
const same=text=>text;
/** 搜标题和序号。simple 把繁体换成简体，两边都换过再比，打哪种都找得到。返回 {i, nth}，nth 说明是按「第几节」对上的。 */
export function searchRows(rows,chapters,words,simple=same){
  const plain=text=>simple(text.normalize('NFKC').toLowerCase()).replace(/\s+/gu,'');
  if(rows.simple!==simple){
    rows.simple=simple;
    rows.keys=rows.map(row=>plain(row.title)+(row.kids||chapters[row.chapter]?.title===row.title?'':'\n'+plain(chapters[row.chapter]?.title||'')));
  }
  const key=plain(words),number=/^\d{1,6}$/.test(key)?Number(key):null;
  if(!key)return [];
  return rows.flatMap((row,i)=>{
    const nth=number===row.chapter+1&&rows[i+1]?.chapter!==row.chapter;
    return rows.keys[i].includes(key)||number!==null&&numberIn(row.title)===number?[{i,nth:false}]:nth?[{i,nth:true}]:[];
  });
}
/** 打了一个数，回车去哪。书里有「第 99 章」就去那章，没有才去第 99 节；好几卷都从第一章数起的，也按第几节。 */
export function chapterFor(rows,chapters,number){
  let named=rows.filter(row=>numberIn(row.title)===number);
  // 第三卷和第三章都是 3，说的多半是章。
  if(named.length>1)named=named.filter(row=>!/^第[^章回话話节節集]*[卷部篇]/u.test(row.title.normalize('NFKC')));
  return new Set(named.map(row=>row.chapter)).size===1?named[0].chapter:chapters[number-1]?number-1:undefined;
}

// 几千条也只画眼前的：六十条一段，没到的先占住高度，滚近了再填。tall 是一条大约多高。
export function longList(box,make,tall){
  const size=60;
  let items=[],parts=[],asked=0;
  function fill(part){
    if(part.full)return;
    part.full=true;
    const {node}=part,before=node.offsetHeight,passed=node.offsetTop+before<=box.scrollTop;
    node.style.height='';
    node.append(...items.slice(part.from,part.from+size).map(make));
    // 上面那段填好后高矮有出入，眼前的不跟着动。
    if(passed)box.scrollTop+=node.offsetHeight-before;
  }
  function near(){
    asked=0;
    for(const part of parts){
      const top=part.node.offsetTop-box.scrollTop;
      if(top>box.clientHeight*2)break;
      if(top+part.node.offsetHeight>=-box.clientHeight)fill(part);
    }
  }
  const soon=()=>{asked||=requestAnimationFrame(near);};
  box.addEventListener('scroll',soon,{passive:true});
  new ResizeObserver(soon).observe(box);
  // at：这一条离列表顶上多远。不给就放中间。
  function show(i,at){
    const part=parts[Math.floor(i/size)];
    if(!part)return;
    fill(part);
    const row=part.node.children[i-part.from];
    box.scrollTop=row.offsetTop-(at??(box.clientHeight-row.offsetHeight)/2);
    near();
  }
  return {show,set(next,{focus=-1,at,top=0}={}){
    items=next;
    parts=[];
    for(let from=0;from<items.length;from+=size){
      const node=el('div');
      node.style.height=tall*Math.min(size,items.length-from)+'px';
      parts.push({node,from,full:false});
    }
    box.replaceChildren(...parts.map(part=>part.node));
    box.scrollTop=top;
    if(focus>=0)show(focus,at);else near();
  }};
}

const names={toc:'目录',mark:'划线',note:'笔记'};
const none={bookmark:'还没有收藏，选中原句也可以收藏。',mark:'还没有划线。选中文字，点「划线」就会留在这里。',
  note:'还没有想法和摘抄。选中文字，点「写想法」或「摘抄」就会留在这里。'};
const day=at=>new Date(at+8*3600000).toISOString().slice(0,10);
const pause=()=>new Promise(resolve=>setTimeout(resolve));
const inOrder=(a,b)=>a.chapter-b.chapter||(a.paragraph??-1)-(b.paragraph??-1)||(a.start??0)-(b.start??0)||a.offset-b.offset;

export function createContents({ui,notebook,bookIds,openNotes,jump,show,simplify}){
  const {$,panel,notify,signal}=ui;
  // 每本打开着的书记一份：目录怎么排、哪几卷展开着、微信读书的划线在哪。关掉书就没了。
  const kept=new WeakMap();
  let view=null;
  const pageName=chapter=>'第 '+(chapter+1)+' 页';

  function open({book,doc,index},resume){
    if(!kept.has(doc))kept.set(doc,{rows:null,open:null,found:new Map()});
    const tabs=el('div',null,'contents-tabs'),body=el('div',null,'contents-body');
    tabs.setAttribute('role','tablist');
    const v=view={book,doc,index,memo:kept.get(doc),paged:!!doc.renderPage,tab:'',tabs,body,off:new Set(),items:null,finding:false,turn:0,quiet:false};
    for(const [name,label] of Object.entries(names)){
      const tab=button(label,()=>choose(v,name));
      tab.setAttribute('role','tab');
      tab.dataset.tab=name;
      tabs.append(tab);
    }
    if(resume)panel('书签',resume,body);
    else panel(book.title,tabs,body);
    choose(v,resume?'bookmark':'toc');
    void gather(v);
  }
  $('panel').addEventListener('close',()=>{
    if(!view||$('panel').open)return;
    view.tabs.remove();
    view.body.remove();
    view=null;
  });
  function choose(v,name){
    v.tab=name;
    v.off.clear();
    for(const tab of v.tabs.children)tab.setAttribute('aria-selected',String(tab.dataset.tab===name));
    if(name==='toc')tocPage(v);else notePage(v);
  }
  const live=v=>view===v&&!signal.aborted;

  // ── 目录 ──
  function tocPage(v){
    const {doc,memo,paged,index}=v,{chapters}=doc;
    const input=el('input'),list=el('div',null,'chapters contents-list');
    input.type='search';
    input.enterKeyHint='go';
    let rows=memo.rows,simple,results=[],now,here,typed='';
    const label=()=>{
      const titled=rows&&rows.paged!==true;
      input.placeholder=paged?titled?'输入页码或标题':'输入页码':'输入标题或序号';
      input.inputMode=paged&&!titled?'numeric':'search';
      input.setAttribute('aria-label',input.placeholder);
    };
    const go=chapter=>void jump({chapter});
    const long=longList(list,entry=>{
      if('page' in entry)return line(button(pageName(entry.page),()=>go(entry.page),'contents-go'),0);
      const {i,nth}=entry,row=rows[i],title=show(row.title),to=button(title,()=>go(row.chapter),'contents-go');
      if(i===now)to.setAttribute('aria-current','true');
      else if(here.has(i))to.dataset.here='';
      const box=line(to,typed?0:row.level);
      if(typed){
        const where=[...above(rows,i).map(up=>show(rows[up].title)),...(nth?['第 '+(row.chapter+1)+(paged?' 页':' 节')]:[])];
        if(where.length)to.append(el('small',where.join(' · ')));
      }else if(row.kids){
        const opened=memo.open.has(i),fold=button('',()=>{
          const at=box.getBoundingClientRect().top-list.getBoundingClientRect().top;
          if(!memo.open.delete(i))memo.open.add(i);
          const shown=unfolded(rows,memo.open);
          long.set(shown.map(i=>({i})),{focus:shown.indexOf(i),at});
          list.querySelector('[data-row="'+i+'"]')?.focus({preventScroll:true});
        },'contents-fold');
        fold.dataset.row=i;
        fold.innerHTML=icon('fold');
        fold.setAttribute('aria-expanded',String(opened));
        fold.setAttribute('aria-label',(opened?'收起':'展开')+title);
        box.append(fold);
      }
      return box;
    },44);
    function draw(){
      typed=input.value.trim();
      if(!rows)return;
      if(!typed){
        const shown=unfolded(rows,memo.open);
        long.set(shown.map(i=>({i})),{focus:shown.indexOf(now)});
        return;
      }
      results=searchRows(rows,chapters,typed,simple);
      // 章名对得上的在前，按「第几节」对上的在后。
      if(!paged)results=[...results.filter(r=>!r.nth),...results.filter(r=>r.nth)];
      const page=/^\d{1,6}$/.test(typed)&&chapters[Number(typed)-1]?Number(typed)-1:-1;
      if(paged&&page>=0&&!results.some(r=>rows[r.i].chapter===page))results.unshift({page});
      if(results.length)long.set(results);
      else{long.set([]);list.append(el('p',paged&&/^\d+$/.test(typed)?'这本一共 '+chapters.length+' 页':'没有找到相符的章节','contents-none'));}
    }
    // 打字时才取简体字库，两种字都找得到。取不到就按原字找。
    let asked;
    input.oninput=()=>{
      draw();
      if(asked||!/\p{Script=Han}/u.test(input.value))return;
      asked=true;
      simplify().then(found=>{simple=found;if(live(v)&&v.tab==='toc'&&input.isConnected)draw();},()=>{asked=false;});
    };
    input.onkeydown=e=>{
      if(e.key!=='Enter'||e.isComposing)return;
      const typed=input.value.trim(),number=/^\d+$/.test(typed)&&Number(typed);
      const to=number!==false?rows&&!paged?chapterFor(rows,chapters,number):chapters[number-1]&&number-1:results.length===1?rows[results[0].i].chapter:undefined;
      e.preventDefault();
      e.stopPropagation();
      if(to!==undefined)go(to);else input.blur();
    };
    function ready(toc){
      if(!rows){
        rows=rowsOf(chapters,toc);
        rows.paged=paged&&!toc;
        // 只有页码的不记着：多半是这次没取到目录，下回点开再去读。
        memo.rows=rows.paged?null:rows;
        // 不长的目录全展开，长的只展开正读着的那一卷。
        memo.open=new Set(rows.length<=80?rows.keys():[]);
      }
      now=rowAt(rows,index);
      here=new Set(above(rows,now));
      for(const i of here)memo.open.add(i);
      label();
      draw();
    }
    label();
    v.body.replaceChildren(input,list);
    if(rows||!doc.loadToc)return ready(doc.toc);
    // PDF 和图片书的目录现读。页码不用等它。
    list.replaceChildren(el('p','正在读目录…','contents-none'));
    void Promise.race([doc.loadToc(),new Promise(resolve=>setTimeout(resolve,6000))]).then(toc=>{
      if(live(v)&&v.tab==='toc'&&list.isConnected)ready(toc||null);
    });
  }
  function line(main,level){
    const box=el('div',null,'contents-row');
    box.dataset.level=Math.min(level,5);
    box.append(main);
    return box;
  }

  // ── 书签、划线、笔记 ──
  const place=({chapter,paragraph=null,start=null,offset=0})=>({chapter,paragraph,start,offset:offset||0});
  async function gather(v){
    const {book,doc,memo}=v,ids=bookIds(book),turn=++v.turn;
    // 整理到一半又有改动时，只认最后开始的那一次。
    const latest=()=>live(v)&&v.turn===turn;
    let own;
    try{own=await notebook.of(ids);}catch{own=[];}
    if(!latest())return;
    const items=[],text=value=>(value||'').trim();
    for(const note of own){
      const kind=kindOf(note),{source}=note,quote=text(source.quote);
      const sure=source.bookId===book.id&&source.from!=='weread'&&!!doc.chapters[source.chapter];
      if(kind==='bookmark'){
        // 两台设备各加了一次的，只列一条，取消时一起取消。
        const twin=items.find(item=>item.kind===kind&&['chapter','paragraph','start'].every(k=>item[k]===(source[k]??null)));
        if(twin){twin.more.push(note);continue;}
      }
      items.push({kind,quote,thought:text(note.thought),ai:text(note.ai),note,more:[],hint:source.chapterTitle,
        date:note.created||note.updated?day(note.created||note.updated):'',...(sure?place(source):{chapter:null})});
    }
    const mine=new Set(items.filter(item=>item.kind==='mark').map(item=>item.quote));
    for(const mark of book.read?.marks||[])if(text(mark.text)&&!mine.has(text(mark.text)))
      items.push({kind:'mark',quote:text(mark.text),away:true,hint:mark.ch?.[1],date:mark.date||'',chapter:null});
    for(const thought of book.read?.thoughts||[])
      items.push({kind:'thought',quote:text(thought.quote),thought:text(thought.text),away:true,hint:thought.ch?.[1],date:thought.date||'',chapter:null});
    count(v,items);
    const isSpot=item=>item.kind==='bookmark';
    // 微信读书的划线没有位置，拿原句到正文里找。书长、条数多时分几次找，不卡住页面。
    const lost=items.filter(item=>item.chapter===null),key=item=>item.quote+'\n'+(item.hint||'');
    const waited=lost.some(item=>!memo.found.has(key(item)));
    if(waited){
      // 书签自己带着位置，不用等，先列出来。
      v.items=items.filter(isSpot);
      v.finding=true;
      if(v.tab==='bookmark'&&!v.quiet)notePage(v,true);
      const finder=quoteFinder(doc.chapters);
      let from=performance.now();
      const breathe=async()=>{if(performance.now()-from>10){await pause();from=performance.now();}return latest();};
      for(let i=0;i<doc.chapters.length;i++){finder.ready(i);if(!await breathe())return;}
      for(const item of lost)if(!memo.found.has(key(item))){
        const spot=finder.find(item.quote,item.hint);
        memo.found.set(key(item),spot&&{...spot,start:Math.max(0,doc.chapters[spot.chapter].paragraphs[spot.paragraph].indexOf(item.quote.split('\n')[0]))});
        if(!await breathe())return;
      }
    }
    for(const item of lost){const spot=memo.found.get(key(item));if(spot)Object.assign(item,place(spot));}
    // 找的这会儿可能取消过书签，书签以列表里现有的为准。
    const rest=items.filter(item=>!isSpot(item));
    v.items=[...(waited?v.items:items).filter(isSpot),...rest.filter(item=>item.chapter!==null).sort(inOrder),...rest.filter(item=>item.chapter===null)];
    v.finding=false;
    if(v.tab!=='toc'&&!v.quiet&&!(waited&&v.tab==='bookmark'&&!lost.some(isSpot)))notePage(v,true);
  }
  function count(v,items){
    const of={bookmark:0,mark:0,note:0};
    for(const {kind} of items)of[kind in of?kind:'note']++;
    for(const tab of v.tabs.children)if(tab.dataset.tab!=='toc')
      tab.replaceChildren(names[tab.dataset.tab],...(of[tab.dataset.tab]?[el('small',String(of[tab.dataset.tab]))]:[]));
  }
  const heading=(v,chapter)=>v.paged?pageName(chapter):show(v.doc.chapters[chapter].title);
  function notePage(v,again=false){
    const {tab}=v,old=again&&v.body.querySelector('.contents-list'),top=old?.scrollTop||0;
    const list=el('div',null,'contents-list contents-notes');
    const foot=tab==='bookmark'?[]:[button('要改、要删，去笔记面板',()=>{$('panel').close();openNotes(v.book);},'text-button contents-edit')];
    v.body.replaceChildren(list,...foot);
    if(!v.items||v.finding&&tab!=='bookmark')return list.append(el('p','正在整理…','contents-none'));
    const items=v.items.filter(({kind})=>tab==='note'?!['mark','bookmark'].includes(kind):kind===tab);
    // 刚取消的书签还留在原处，点错了再点一下就放回去。
    if(tab==='bookmark')items.push(...v.off);
    if(!items.length)return list.append(el('p',none[tab],'contents-none'));
    if(tab==='bookmark'){
      longList(list,item=>spotRow(v,item),68).set(items.filter(item=>item.chapter!==null||!v.finding).sort((a,b)=>(a.chapter===null)-(b.chapter===null)||inOrder(a,b)),{top});
      return;
    }
    const rows=[];
    let last;
    for(const item of items){
      if(item.chapter!==last)rows.push({head:item.chapter===null?'手头这一版里没有对上原文的':heading(v,item.chapter)});
      last=item.chapter;
      rows.push(item);
    }
    longList(list,noteRow,96).set(rows,{top});
  }
  const cut=(text,max)=>text.length>max?text.slice(0,max).replace(/[\ud800-\udbff]$/,'')+'…':text;
  function noteRow(item){
    if(item.head!==undefined)return el('h3',item.head);
    const found=item.chapter!==null,node=found?button('',()=>void jump(item),'contents-note'):el('div',null,'contents-note');
    if(item.quote)node.append(el('span',cut(item.quote,240),'contents-quote'));
    if(item.thought)node.append(el('span',cut(item.thought,400),'contents-said'));
    if(item.ai)node.append(el('span','AI 写的 · '+cut(item.ai,160),'contents-ai'));
    node.append(el('small',[item.kind==='mark'?'':kinds[item.kind],item.away?'微信读书':'',item.date].filter(Boolean).join(' · ')));
    return node;
  }
  function spotRow(v,item){
    const found=item.chapter!==null,to=found?button('',()=>void jump({...item,spot:true}),'contents-go'):el('div',null,'contents-go'),box=line(to,0);
    to.append(el('b',found?heading(v,item.chapter):'手头这一版里没有对上原文的'));
    if(item.note.precise)to.append(el('small','读到这里','pin-label'));
    if(item.quote)to.append(el('span',item.quote+(/[。！？!?…”」』]$/u.test(item.quote)?'':'…'),'contents-quote'));
    const off=button('',async()=>{
      off.disabled=true;
      v.quiet=true;
      try{
        if(v.off.has(item)){
          const {id:_,...note}=item.note;
          item.note=await notebook.save({...note,revision:0});
          v.off.delete(item);
          v.items.push(item);
        }else{
          for(const note of [item.note,...item.more.splice(0)])await notebook.remove(note);
          v.items=v.items.filter(other=>other!==item);
          v.off.add(item);
        }
        count(v,v.items);
      }catch(error){notify(error.message);}
      finally{v.quiet=off.disabled=false;}
      state();
    },'contents-off');
    off.innerHTML=icon('mark');
    const state=()=>{
      const on=!v.off.has(item);
      off.setAttribute('aria-pressed',String(on));
      off.setAttribute('aria-label',on?'取消书签':'放回书签');
      box.toggleAttribute('data-off',!on);
    };
    state();
    box.append(off);
    return box;
  }
  // 另一台设备的改动刚收下来：开着的面板跟着换新。自己在列表里点的不重画。
  notebook.watch(()=>{if(view&&!view.quiet)void gather(view);});
  return {open};
}
