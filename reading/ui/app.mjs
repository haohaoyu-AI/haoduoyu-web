import {openDesk} from "./desk.mjs";
export {checkBookCitations} from './check-citations.mjs';
import {startSkin} from '../../web/core/skin.mjs';
import {createSync,latestReading,fileID,openStore} from './store.mjs';
import {button,el,createUI} from './common.mjs';
import {icon,jacket} from './art.mjs';
import {kitten} from './cat.mjs';
import {createMind} from './mind.mjs';
import {studyPreferences} from './preferences.mjs';
import {createOrganizer} from './arrange.mjs';
import {askNote,buildShelf,notesOf,progressOf,category,seriesOf} from './shelf.mjs';
import {createCovers,readTable,verdicts} from './covers.mjs';
import {createChat} from './chat.mjs';
import {createCompanion} from './companion.mjs';
import {createNotebook,kindOf} from './notebook.mjs';
import {createCloud} from './cloud.mjs';
import {discover} from './catalog.mjs';
import {createFinder} from './finder.mjs';
import {isNote} from '../merge.mjs';
import {createPickMenu} from './pick-menu.mjs';
import {gather} from './known.mjs';
import {deal,people,readQuotes} from './quotes.mjs';
import {guideTool,pageTool,reviewTool} from './book-tools.mjs';
import {shortTitle} from './short-title.mjs';
import {createTimer} from './timer.mjs';
import {createTutor} from './tutor.mjs';
import {findInBook} from './reader-selection.mjs';
import {chaptersOf,recordList,recordPage} from './record.mjs';
import {canLocate,createReader} from './reader.mjs';
import {buildBooklists,heroScenery,pickHomeBooks,shelfSortOptions,sortShelfBooks,studioIcons} from './studio-home.mjs';
import {nameTab,ownTabs,visitTab,windowHost} from '../../web/core/named-tab.mjs';

// 嵌在工作台里时，book 是上次停在哪本（刷新后接着读），换书、回书架时用 onBook 说一声。
export function mountReading(root,onBack,onDesk,{book:lately='',onBook}={}){
const lifetime=new AbortController();
const ui=createUI(root,lifetime.signal);
const {$,app,panel,notify}=ui;
const scroll=onBack?app:window;
// 电脑上书房自己占一个标签页或窗口，点「工作台」是叫回那一页，书房留着。手机上照旧。
const host=onBack?null:windowHost(), room=host?.kind==='room', tabs=!onBack&&ownTabs();
const visit=()=>room&&host.post('open-workbench')||tabs&&visitTab('desk');
const home=()=>{if(onBack)onBack();else if(!visit())location.assign('/');};
const desk=onDesk||onBack||(()=>{if(!visit()){if(tabs)location.assign('/');else window.open('/','_blank','noopener');}});
if(tabs)nameTab('room');
if(onBack||tabs||room)$('return-home').onclick=e=>{if(e.ctrlKey||e.metaKey||e.shiftKey)return;e.preventDefault();desk();};
// 单独打开时，皮肤由自己照工作台的设置换；嵌在工作台里就跟着外面。
if(!onBack)startSkin();
for(const button of root.querySelectorAll('.to-desk'))button.onclick=desk;
for(const mark of root.querySelectorAll('[data-icon]'))mark.innerHTML=icon(mark.dataset.icon);
const query=$('query');
const compactSearch=matchMedia('(max-width:420px)'),fullHint=query.placeholder;
const hintSearch=()=>{query.placeholder=compactSearch.matches?'在书架找书':fullHint;};
hintSearch();
compactSearch.addEventListener?.('change',hintSearch,{signal:ui.signal});
const page=$('library');
// Windows 独立阅读小窗会先按书名寻找单卷。它找完才收起套书，以免续读时跳到另一本。
const widget=!onBack&&!room&&typeof window.chrome?.webview?.postMessage==='function';
if(widget){
  const settle=new MutationObserver(()=>{
    if(!document.documentElement.hasAttribute('data-reading-settled'))return;
    settle.disconnect();
    draw();
  });
  settle.observe(document.documentElement,{attributes:true,attributeFilter:['data-reading-settled']});
  ui.signal.addEventListener('abort',()=>settle.disconnect(),{once:true});
}
const record=$('record'), recordView=$('record-view');
let organizer,preferences,mind,session, store, sync, reader, companion, tutor, chat, notebook, covers, cloud, finder, recordMenu, opening, locked=false, settling=false;
// 在书房里就向网站报到。登录、开通和多久说一次，都由下面 bootstrap 里那一段和 chat.warm 管。
let report=()=>{};
let filter='全部', local=[], drive=[], problems=[], weread=[], meta={}, links={}, checked=new Map(), shelf=[], reading=null, own=new Map(), ownNotes=[], quotes={books:new Map(),quotes:[]}, quoteState=null;
let view='home', shelfOrder='recent', shelfLimit=24, activeBooklist=null, resumePreviews={}, addedIndex=new Map();
let clock;
let lastFocus, oldScroll=0, paused=false, wake=()=>{};
// 从 Obsidian 的摘抄点「回到原文」进来的。
const wanted=!onBack&&/^#note=([\w-]{8,80})$/.exec(location.hash)?.[1];
const citation=!onBack&&!widget&&location.hash.startsWith('#cite=')&&new URLSearchParams(location.hash.slice(1));
let arriving=!!(wanted||citation);
// 刷新前正在读的那本，书架一出来就接着打开。阅读小窗由程序自己找书，不管。
let resume=onBack?lately:!arriving&&!widget&&history.state?.reading&&history.state.book||'';
// 历史里记着是哪本书：fresh 是从书架新进来的一步，其余只改眼前这一步。
function mark(fresh){
  if(onBack)return onBook?.(reading&&{id:reading.id,title:reading.short||reading.title});
  history[fresh?'pushState':'replaceState']({reading:true,book:reading?.id},'',location.pathname+'#read');
}

function destroy(){
  if(locked)return;
  locked=true;
  companion?.close();
  tutor?.close();
  void clock?.stop();
  lifetime.abort();
  opening?.abort();
  sync?.stop();
  reader?.destroy();
  store?.close();
  delete app.dataset.checking;
  $('panel').close();
  $('panel-body').replaceChildren();
}
function lock(){
  destroy();
  if(!onBack)document.title='书房 · 好多鱼';
  $('reader').hidden=record.hidden=true;
  recordView.replaceChildren();
  $('busy').hidden=true;
  $('busy-label').textContent='';
  $('current').textContent='';
  page.hidden=false;
  page.inert=false;
  page.replaceChildren(el('h2','请先登录好多鱼，再打开书房。'),button('返回工作台',home,'primary'));
  page.className='locked';
}
// Some Android WebViews support AbortController but not AbortSignal.any.
// Keep cancellation and the timeout active until the entire response has been read.
async function request(path,options={},consume){
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const sources=[ui.signal,options.signal].filter(Boolean);
  // 限的是「多久没有动静」，不是总时长。慢网下大书一直在收就不打断。
  const limit=options.signal||options.slow?30000:9000;
  let timer;
  const alive=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(new DOMException('读取超时','TimeoutError')),limit);};
  alive();
  try{
    for(const source of sources){
      if(source.aborted)throw new DOMException('已取消','AbortError');
      source.addEventListener('abort',cancel,{once:true});
    }
    const response=await fetch('/api/reading/'+path,{...options,signal:controller.signal,credentials:'same-origin',cache:'no-store',
      headers:{...(session?{'X-Reading-Owner':session.scope}:{}),...(options.memory?{'X-Reading-Memory':JSON.stringify(options.memory)}:{}),...(options.range?{Range:options.range}:{}),...(path==='sync'?{'X-Reading-Sync':'2'}:{}),
        ...(options.body?{'Content-Type':'application/json','X-CSRF-Token':session.csrf}:{})}});
    if(response.status===401||response.status===403||(path==='session'&&response.status===404)){
      if(!locked)lock();
      throw new Error('登录状态已变化');
    }
    if(locked)throw new Error('请重新登录');
    return await consume(response,alive);
  }finally{
    clearTimeout(timer);
    for(const source of sources)source.removeEventListener('abort',cancel);
  }
}
async function callCloud(path,body,keepalive=false){
  const options=body?{method:'PUT',slow:true,keepalive,body:JSON.stringify(body)}:{slow:true};
  return request(path,options,async response=>{
    if(!response.ok)throw Object.assign(new Error('暂时没有同步上'),{full:response.status===507});
    const result=await response.json();
    return path==='records'?{version:response.headers.get('x-reading-version'),records:result.records}:result;
  });
}
async function guideArchive(data){
  try{
    return await request('guide',{method:'PUT',body:JSON.stringify(data)},async response=>{
      if(!response.ok)throw new Error('译注暂时无法同步');
      return response.json();
    });
  }catch(error){
    if(error instanceof TypeError&&ui.readingCsrf()&&preferences?.synced('deskControls')&&
      preferences.get('deskControls')?.guide!==false)error.offline=true;
    throw error;
  }
}
async function remote(path,options){
  return request(path,options,async response=>{
    if(response.status===409)return {...await response.json(),conflict:true};
    if(!response.ok)throw new Error('暂时无法同步，请稍后再试');
    return response.json();
  });
}
const reasons={format:'这种格式在这里打不开，转成 EPUB 或 TXT 再放进来',size:'文件太大，PDF 最大 128 MB，图片 EPUB 最大 512 MB，TXT 最大 16 MB',
  folders:'子文件夹超过 150 个，这一个里面的书没有列出，把几个合并一下',record:'微信读书记录超过 24 MB，这次没有读进来',
  empty:'文件是空的，请重新放一次',file:'云盘没有给出可读的内容，请重新放一次'};
// 没有正文的那种，自己的编号就是微信读书的那个，别数两遍。
const bookIds=book=>[...new Set([book.id,...(book.read?['weread-'+book.read.id]:[])])];
const state=book=>progressOf(book,sync.read(book.id));
// 东京看图核对的结果：封面用哪张、能不能和微信读书的那条自动合。没有时，自己传进微信读书的书都先分开、只问。
function learnCovers(table){
  covers.learn(table);
  checked=verdicts(table);
}
const choice=(book,key)=>{
  const primary=key+':'+book.id;
  // 归并前在微信读书上选过，归并后又明确恢复自动时，不再用那份旧选择。
  return preferences.stamp(primary)||!book.read?preferences.get(primary):preferences.get(key+':weread-'+book.read.id);
};
function arrange(){
  const built=buildShelf({local,drive,weread,meta,links,checked});
  addedIndex=new Map(built.map((b,i)=>[b.id,built.length-i]));
  shelf=built.map(book=>({...book,manual:choice(book,'state'),now:state(book)}))
    .sort((a,b)=>b.now.at-a.now.at||a.title.localeCompare(b.title,'zh'));
}
const count=book=>notesOf(book)+bookIds(book).reduce((n,id)=>n+(own.get(id)||0),0);
const filters={
  '全部':()=>true,'在读':b=>category(b)==='在读','未读':b=>category(b)==='未读','读完':b=>category(b)==='读完',
  '有笔记':b=>count(b)>0,'能直接读':b=>!b.bodyless,'书单':()=>true
};
function collect(){
  const words=query.value.trim().normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean);
  let pool=shelf;
  if(filter==='书单'&&activeBooklist){
    const found=buildBooklists(shelf,b=>choice(b,'series')).find(l=>l.id===activeBooklist);
    pool=found?found.books:[];
  }
  return pool.filter(b=>words.every(k=>(b.title+' '+b.author).normalize('NFKC').toLowerCase().includes(k))&&filters[filter](b));
}
function displayPercent(progress){return progress===100?100:Math.min(99.9,Math.max(.1,Math.round(progress*10)/10));}
function openHome(){
  view='home';
  activeBooklist=null;
  query.value='';
  $('shelf-query').value='';
  if(organizer?.active())organizer.reset();
  else draw();
}
function openShelf({focusSearch=false,tab=null}={}){
  view='shelf';
  if(tab){filter=tab;activeBooklist=null;}
  shelfLimit=24;
  draw();
  if(focusSearch)$('shelf-query').focus();
}
function showResume(recent){
  const box=$('resume');
  box.hidden=!recent;
  box.replaceChildren();
  if(!recent)return;
  const hero=el('div',null,'studio-hero');
  hero.innerHTML=heroScenery;
  const coverWrap=button('',()=>choose(recent),'studio-hero-cover');
  coverWrap.setAttribute('aria-label','继续阅读《'+recent.title+'》');
  const art=jacket(recent);
  covers(recent,art);
  coverWrap.append(art);
  const head=el('div',null,'studio-hero-head');
  const statusLabel=category(recent)==='读完'?'最近读完':recent.now.progress>0?'正在阅读':'准备阅读';
  head.append(el('div',statusLabel,'studio-kicker'),el('h1',recent.short),el('p',recent.author?recent.author+'　著':'作者不详','studio-dim'));
  const preview=resumePreviews[recent.id];
  const mid=el('div',null,'studio-hero-mid');
  const chTitle=preview?.chapterTitle||'';
  if(chTitle)mid.append(el('span',chTitle,'studio-chapter'));
  const excerpt=preview?.excerpt||(recent.read?.marks?.at(-1)?.text||'');
  if(excerpt){
    const pin=button('',()=>choose(recent),'studio-pin');
    pin.append(el('small','上次读到'),document.createTextNode(excerpt));
    mid.append(pin);
  }
  const go=el('div',null,'studio-go');
  const cont=button('',()=>choose(recent),'studio-continue');
  cont.innerHTML='<span>继续阅读</span>'+studioIcons.right;
  const pct=recent.now.progress>0?displayPercent(recent.now.progress):0;
  const prog=el('div',null,'studio-progress');
  const track=el('span',null,'studio-track');
  const fill=el('i');
  fill.style.width=pct+'%';
  track.append(fill);
  prog.append(track,document.createTextNode(Math.round(pct)+'%'));
  go.append(cont,prog);
  hero.append(coverWrap,head,mid,go);
  box.append(hero);
}
function showRecent(books){
  const sec=$('recent-section'),grid=$('recent-books');
  sec.hidden=!books.length;
  if(!books.length){grid.replaceChildren();return;}
  grid.replaceChildren(...books.map(book=>{
    const btn=button('',()=>choose(book),'studio-vol');
    btn.dataset.book=book.id;
    btn.setAttribute('aria-label',(book.bodyless?'看《':'阅读《')+book.title+'》');
    const art=jacket(book);
    covers(book,art);
    const pct=book.now.progress;
    const sub=pct===100?'已读完':pct>0?'已读 '+Math.round(displayPercent(pct))+'%':book.author||'未读';
    btn.append(art,el('strong',book.short),el('small',sub));
    return btn;
  }));
}
function showDoors(){
  const shelfDoor=$('open-shelf');
  shelfDoor.innerHTML=studioIcons.books+'<div><b>我的书架</b><small>'+shelf.length+' 本藏书</small></div>'+studioIcons.next;
  const catDoor=$('shelf-cat');
  if(!catDoor.dataset.ready){
    catDoor.dataset.ready='1';
    catDoor.innerHTML=studioIcons.cat+'<div><b>小书童的书桌</b><small>阅读与记忆</small></div>'+studioIcons.next;
  }
  const noteDoor=$('shelf-companion');
  if(!noteDoor.dataset.ready){
    noteDoor.dataset.ready='1';
    noteDoor.innerHTML=studioIcons.notes+'<div><b>全部笔记</b><small>看划线与想法</small></div>'+studioIcons.next;
  }
}
const today=at=>new Date(at+8*3600000).toISOString().slice(0,10);
// 一本书里划过、想过的，按书里的先后。自己的笔记和微信读书里的是同一句时并成一条。AI 写的不算。
function linesOf(book,notes=ownNotes){
  const out=[],ids=bookIds(book),short=text=>(text||'').trim();
  const add=(text,thought,date,title,source,at)=>{
    const same=text&&out.find(line=>line.text===text);
    if(same){if(thought)same.thought=[same.thought,thought].filter(Boolean).join('\n');return;}
    if(text||thought)out.push({book,title:book.title,chapter:title,text,thought,date,source,at});
  };
  if(book.read)for(const chapter of chaptersOf(book.read))for(const item of chapter.items)
    add(short(item.text),item.notes.map(n=>short(n.text)).join('\n'),item.date||'',chapter.title,
      {...recordSource(book,{text:item.text},chapter),bookId:'weread-'+book.read.id},chapter.index);
  for(const note of notes)if(ids.includes(note.source.bookId)&&kindOf(note)!=='bookmark')
    add(short(note.source.quote),short(note.thought),today(note.created||note.updated||Date.now()),note.source.chapterTitle||'',note.source,note.source.chapter||0);
  return out;
}
// 整理一本书、找别处相近的句子时，现读一遍笔记，刚划的也算上。
const gathered=async book=>linesOf(book,await notebook.all()).map(({chapter:title,text,thought})=>({title,text,thought}));
async function elsewhere(source){
  const notes=await notebook.all();
  return shelf.filter(book=>!bookIds(book).includes(source.bookId)).flatMap(book=>linesOf(book,notes)).filter(line=>line.text);
}
// 没有正文的书也能问：只带划线和想法，不猜没划到的。
function askRecord(){
  const book=reading;
  if(!book||record.hidden||tutor.close())return;
  tutor.open({kind:'book',bodyless:true,source:recordSource(book,{text:''},null),tools:[pageTool(()=>gathered(book)),guideTool({author:book.author})],
    background:async()=>'读者的划线和想法：\n'+gather(await gathered(book),6000).text});
}
// 读后感：本人的原话已经存好，整理出来的放回同一条，分开标明。
function review(note){
  tutor.open({kind:'book',source:note.source,start:'整理成读后感',background:async()=>note.question+'\n读者的回答：\n'+note.thought,
    tools:[reviewTool(note,async ai=>{
      const latest=(await notebook.all()).find(n=>n.id===note.id);
      if(!latest)throw new Error('这条笔记已经删掉了，没有放进去');
      await notebook.save({...latest,ai});
    })]});
}
// 每日金句：东京程序放好句子，这里每天自己换一句。看过哪些只记在本机；没有句子就整张不显示。
const quoteBook=q=>{
  const {title,author,read,local,cover}=quotes.books.get(q.book),id=read&&'weread-'+read;
  // 有正文的那份优先。都不在书架上，就临时凑一本，只用来画封面、记出处。
  const mine=shelf.find(b=>local&&b.id===local)||shelf.find(b=>id&&!b.bodyless&&bookIds(b).includes(id))||shelf.find(b=>id&&bookIds(b).includes(id));
  return {mine,book:mine||{id:local||id,title,short:title,author,bodyless:true,...(read?{read:{id:read,cover}}:{})}};
};
const quoteSource=(q,book)=>({bookId:book.id,title:book.title,author:book.author||'',chapter:0,chapterTitle:'',offset:0,paragraph:null,start:null,quote:q.text,from:'weread'});
const likedNote=q=>ownNotes.find(n=>n.source.quote===q.text&&kindOf(n)!=='bookmark');
let quoteShown='',quoteBusy=false;
const openDiscover=(q='')=>discover({
  ui,remote,query:q,finder,
  getShelf:()=>shelf,
  openBook:b=>choose(b),
  onSaved:async saved=>{
    if(!saved?.bytes)return saved;
    const file=new File([saved.bytes],saved.filename||'book.epub',{type:'application/octet-stream'});
    await importFiles([file]);
    return shelf.find(b=>b.title===saved.title)||shelf[0]||saved;
  },
});
async function openQuoteOrigin(q,book,mine){
  if(!mine)return openDiscover(book.title);
  if(mine.bodyless)return showRecord(mine,q.text);
  const ok=await locate(quoteSource(q,mine));
  if(!ok&&!locked)await choose(mine);
}
function showQuote(next=false){
  const box=$('quote'),day=today(Date.now()),quiet=organizer.active()||!!query.value||view!=='home';
  if(quiet||widget||!quotes.quotes.length){box.hidden=true;return;}
  const {quote:q,state}=deal(quotes.quotes,quoteState,day,next);
  if(state!==quoteState){
    quoteState=state;
    void store.put([['prefs','quote',state]]).catch(()=>{/* 没记住，下次可能再看到这句 */});
  }
  const {mine,book}=quoteBook(q),liked=likedNote(q),face=[q.id,book.id,!!mine,book.read?.cover,!!liked,next].join();
  box.hidden=false;
  if(face===quoteShown&&box.firstChild)return;
  quoteShown=face;
  const held=box.contains(root.activeElement)&&root.activeElement.dataset.act;
  const mainBtn=button('',()=>void openQuoteOrigin(q,book,mine),'studio-quote-main');
  mainBtn.setAttribute('aria-label','今日金句：'+q.text+'，回到原文');
  const mark=el('b','“');
  const kicker=el('span','今日金句','studio-kicker');
  const line=el('q',q.text);
  const metaText=[book.author,book.short].filter(Boolean).join(' · ');
  const by=el('small',metaText);
  mainBtn.append(mark,kicker,line,by);
  mainBtn.insertAdjacentHTML('beforeend',studioIcons.next);
  const tools=el('div',null,'studio-quote-tools');
  const act=(name,label,go)=>{const b=button(label,go,'quote-act');b.dataset.act=name;return b;};
  const like=act('like',liked?'♥ 已喜欢':'♡ 喜欢',()=>likeQuote(q,book));
  like.setAttribute('aria-pressed',String(!!liked));
  const askBtn=act('ask','问书童',()=>askQuote(q,book));
  askBtn.classList.add('quote-words');
  tools.append(
    el('small',q.count?people(q.count)+'划过':'小书童选'),
    like,
    ...(quotes.quotes.length>1?[act('next','换一句',()=>showQuote(true))]:[]),
    askBtn
  );
  box.replaceChildren(mainBtn,tools);
  if(held)box.querySelector('[data-act='+held+']')?.focus({preventScroll:true});
}
function askQuote(q,book){
  if(tutor.close())return;
  tutor.open({kind:'ask',source:quoteSource(q,book),sentence:q.text});
}
// 喜欢就是摘抄一条，在「全部笔记」里，跟着笔记一起同步。再点一次收回；后来写了字的不替本人删。
async function likeQuote(q,book){
  if(quoteBusy)return;
  quoteBusy=true;
  try{
    const now=(await notebook.all()).find(n=>n.source.quote===q.text&&kindOf(n)!=='bookmark');
    if(!now){
      await notebook.save({source:quoteSource(q,book),kind:'excerpt'});
      notify('已收进「全部笔记」');
    }else if(now.kind==='excerpt'&&!now.thought&&!now.ai&&!now.question&&!now.pendingChat&&now.delivery!=='pending')await notebook.remove(now);
    else notify('这句在笔记里写过字，没有删，可以去「全部笔记」里改');
    await countOwn();
    if(!locked)showQuote();
  }catch(error){notify(error.message);}
  finally{quoteBusy=false;}
}
function card(book){
  const node=el('article',null,'book');
  const open=button('',()=>choose(book),'open');
  open.dataset.book=book.id;
  const art=jacket(book),marks=count(book);
  covers(book,art);
  open.append(art,el('strong',book.short),el('span',book.author||'作者不详','author'));
  const {progress}=book.now;
  const status=category(book),percent=progress>0&&progress<100?displayPercent(progress)+'%':'';
  const hint=[status==='读完'?(filter==='读完'?'':'读完'):status==='在读'?percent||'在读':book.manual||'',marks?'笔记 '+marks:''].filter(Boolean).join(' · ');
  open.append(el('small',hint||'','hint'));
  open.setAttribute('aria-label',(book.bodyless?'看《':'阅读《')+book.title+'》'+(book.bodyless?'的划线':''));
  // 书架上只显示短书名，鼠标停一下能看到完整的。
  const volume=seriesOf(book);
  if(volume&&query.value.trim())art.after(el('span','卷'+volume.volume.padStart(2,'0'),'volume-id'));
  open.title=[...new Set([book.title,book.file].filter(Boolean))].join(' · ');
  node.append(open);
  if(book.maybe?.length)node.append(button('和微信读书里的是同一本？',()=>askSame(book),'same'));
  return node;
}
// 书名像、作者没法确定时，由本人点一次。选过就记住。
function askSame(book){
  const save=async id=>{
    links={...links,[book.id]:id};
    $('panel').close();
    draw();
    await store.put([['prefs','links',links]]).catch(()=>notify('没有记住这次选择，下次还会再问'));
  };
  panel('是同一本书吗？',el('p','云盘或本机里的《'+book.title+'》'+(book.author?'，'+book.author:'')+'。合并后在这里读正文，微信读书的划线和想法都保留。'),
    ...book.maybe.slice(0,4).flatMap(read=>{
      const note=askNote(book,read,checked);
      // 两条同名的，按钮上再写各读到多少，才分得清点哪个。
      const twin=book.maybe.filter(one=>one.title===read.title).length>1?' · 读到 '+Math.round(progressOf({read}).progress)+'%':'';
      return [button('是《'+read.title+'》'+(read.author?' · '+read.author:'')+twin,()=>save(String(read.id)),'primary'),...(note?[el('p',note,'muted same-note')]:[])];
    }),
    button('不是同一本',()=>save(''),'line'));
}
function draw(){
  if(locked||!sync||!organizer||page.hidden)return;
  const held=root.activeElement,area=held&&['resume','recent-books','filters','books'].map($).find(box=>box&&box.contains(held));
  const nth=area&&Array.from(area.querySelectorAll('button')).indexOf(held),kept=held?.dataset?.book;
  arrange();
  const q=query.value.trim();
  const looking=widget&&!document.documentElement.hasAttribute('data-reading-settled');
  const inShelf=view==='shelf'||!!q||organizer.active()||looking;
  page.dataset.view=inShelf?'shelf':'home';
  $('home-view').hidden=inShelf;
  $('shelf-view').hidden=!inShelf;
  if(!inShelf){
    const {hero,recent}=pickHomeBooks(shelf,b=>Boolean(sync.read(b.id).anchor?.length));
    showResume(hero);
    showQuote();
    showRecent(recent);
    showDoors();
    $('note').hidden=!!shelf.length;
    if(!shelf.length)$('note').replaceChildren(el('strong','把想读的书放进来'),el('span','把 EPUB、TXT 或文字版 PDF 放进云盘「好多鱼书房」文件夹，这里会自动出现。'));
    const list=$('problems');
    list.hidden=!problems.length;
    list.replaceChildren(...(list.hidden?[]:[el('h3','云盘里还有 '+problems.length+' 个文件打不开'),
      ...problems.map(item=>{const line=el('p',item.name);line.append(el('small',reasons[item.problem]||reasons.file));return line;})]));
    return;
  }
  const orderKey=app.dataset.order==='title'?'title':shelfOrder;
  const result=sortShelfBooks(collect(),orderKey,addedIndex);
  $('heading').replaceChildren(q?'搜索结果':'我的书架',el('small',shelf.length+' 本藏书'));
  $('filters').replaceChildren(...Object.keys(filters).map(name=>{
    const b=button(name,()=>{
      filter=name;
      activeBooklist=null;
      shelfLimit=24;
      draw();
      $('filters').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
    b.setAttribute('aria-pressed',String(filter===name));
    return b;
  }));
  const sortSelect=$('shelf-sort');
  if(!sortSelect.options.length){
    for(const opt of shelfSortOptions){
      const o=document.createElement('option');
      o.value=opt.id;o.textContent=opt.label;
      sortSelect.append(o);
    }
  }
  sortSelect.value=shelfOrder;
  const showingBooklists=filter==='书单'&&!activeBooklist&&!q&&!organizer.active()&&!looking;
  const booklistsEl=$('booklists');
  booklistsEl.hidden=!showingBooklists;
  $('shelf-sort-bar').hidden=showingBooklists;
  if(showingBooklists){
    const lists=buildBooklists(shelf,b=>choice(b,'series'));
    booklistsEl.replaceChildren(...lists.map(item=>{
      const btn=button('',()=>{activeBooklist=item.id;shelfLimit=24;draw();});
      btn.append(el('strong',item.name),el('small',item.kind+' · '+item.books.length+' 本 →'));
      return btn;
    }));
    $('books').replaceChildren();
    $('shelf-more').hidden=true;
    $('find-more').hidden=true;
    $('note').hidden=!!lists.length;
    if(!lists.length)$('note').replaceChildren(el('strong','还没有书单'),el('span','导入更多书籍或使用「整理」把分卷归入系列后，这里会自动分组。'));
  }else{
    const listName=filter==='书单'&&activeBooklist?buildBooklists(shelf,b=>choice(b,'series')).find(l=>l.id===activeBooklist)?.name:'';
    $('shelf-count').textContent=(listName?listName+' · ':'')+result.length+' 本';
    $('note').hidden=!!result.length;
    if(!result.length)$('note').replaceChildren(...(shelf.length?[el('strong',q?'书架里没有这本':'这里暂时没有书'),button('看全部',()=>{filter='全部';activeBooklist=null;query.value='';$('shelf-query').value='';draw();},'line')]:
      [el('strong','把想读的书放进来'),el('span','把 EPUB、TXT 或文字版 PDF 放进云盘「好多鱼书房」文件夹，这里会自动出现。')]));
    const showAll=!!q||looking||organizer.active();
    const visible=showAll?result:result.slice(0,shelfLimit);
    $('books').replaceChildren(...organizer.cards(visible,!!q||looking));
    $('shelf-more').hidden=showAll||result.length<=shelfLimit;
    $('find-more').hidden=!q||result.length>0||organizer.active();
    $('find-more').textContent='搜新书《'+q.slice(0,30)+'》';
  }
  const list=$('problems');
  list.hidden=!problems.length||!!q||filter!=='全部';
  list.replaceChildren(...(list.hidden?[]:[el('h3','云盘里还有 '+problems.length+' 个文件打不开'),
    ...problems.map(item=>{const line=el('p',item.name);line.append(el('small',reasons[item.problem]||reasons.file));return line;})]));
  if(area&&!held.isConnected){
    const all=Array.from(area.querySelectorAll('button'));
    (kept?all.find(b=>b.dataset.book===kept):all[nth])?.focus({preventScroll:true});
  }
}
async function countOwn(){
  try{
    const next=new Map(),all=(await notebook.all()).filter(note=>kindOf(note)!=='bookmark');
    for(const note of all)next.set(note.source.bookId,(next.get(note.source.bookId)||0)+1);
    own=next;
    ownNotes=all;
  }catch{/* 本机笔记读不出时，书架照常显示 */}
}
function remember(book){
  lastFocus=book.id;
  oldScroll=onBack?app.scrollTop:window.scrollY;
}
function comeBack(){
  if(!onBack)document.title='书房 · 好多鱼';
  $('reader').hidden=record.hidden=true;
  recordView.replaceChildren();
  page.hidden=false;
  reading=null;
  onBook?.(null);
  draw();
  reader.undress();
  scroll.scrollTo(0,oldScroll);
  if(lastFocus)Array.from(root.querySelectorAll('.open')).find(b=>b.dataset.book===lastFocus)?.focus({preventScroll:true});
  void countOwn().then(draw);
}
function fromReader(){comeBack();cloud?.soon(0);}
const choose=book=>book.bodyless?showRecord(book):open(book);
// 没有正文的书：先看封面、进度、划线和想法，再决定去不去微信读书接着读。
const recordSource=(book,item,chapter)=>({bookId:book.id,title:book.title,author:book.author||'',chapter:Math.max(0,chapter?.index||0),
  chapterTitle:chapter?.title||'',offset:0,paragraph:null,start:null,quote:item.text,from:'weread'});
function showRecord(book,quote){
  if(opening||locked)return false;
  const inside=page.hidden;
  // 正在读别的书时跳过来：先把那本的位置存好收起，不然会盖在上面。
  if(reader.active())reader.exit();
  if(!inside)remember(book);
  reading=book;
  mark(!inside&&!resume);
  page.hidden=true;
  record.hidden=false;
  if(!onBack)document.title='《'+shortTitle(book.title)+'》';
  reader.dress();
  $('record-title').textContent=book.short;
  const mine=bookIds(book).reduce((n,id)=>n+(own.get(id)||0),0);
  recordView.replaceChildren(recordPage(book,{cover:covers,own:mine,onOwn:()=>openNotes(book),
    onItem:(item,chapter,node)=>recordMenu.show({quote:item.text,item,chapter,sentence:item.text,context:''},()=>node.getClientRects(),
      ['ask','copy','think','keep','word'])}));
  recordView.scrollTo(0,0);
  recordView.focus({preventScroll:true});
  if(quote)Array.from(recordView.querySelectorAll('.record-quote')).find(p=>p.textContent===quote)?.scrollIntoView({block:'center'});
  return true;
}
function leaveRecord(){
  recordMenu.hide();
  tutor.close();
  comeBack();
}
async function actOnRecord(name,pick){
  const book=reading;
  if(!book||record.hidden)return;
  const {item,chapter}=pick;
  const source=recordSource(book,{text:pick.quote},chapter);
  if(name==='copy'){await ui.copy(pick.quote);return;}
  if(name==='think')return companion.open({view:'write',source});
  if(name==='ask'||name==='word')return tutor.open({source,kind:name,sentence:item?.text||pick.quote,context:item?.text||'',bodyless:true,
    marks:chapter?.items.map(i=>i.text).filter(Boolean)});
  try{
    await notebook.save({source,kind:name==='keep'?'excerpt':'mark'});
    notify(name==='keep'?'已摘抄，在「笔记」里能看到':'已划线');
  }catch(error){notify(error.message);}
}
function openNotes(book){
  tutor.close();
  const chosen=links[book.id];
  companion.open({view:'book',source:{bookId:book.id},books:bookIds(book),more:!book.bodyless&&(book.read||chosen==='')?()=>{
    const box=el('section',null,'away-notes');
    // 点错了能改：分开后两本各自显示，笔记都不动。
    const again=button(chosen===''?'重新认一次微信读书里的同一本':'微信读书里的不是同一本，分开',async()=>{
      again.disabled=true;
      const next={...links};
      if(chosen==='')delete next[book.id];else next[book.id]='';
      try{await store.put([['prefs','links',next]]);}catch{again.disabled=false;return notify('没有存上，请再试一次');}
      links=next;
      companion.close();
      draw();
      notify(chosen===''?'已重新比对，拿不准的会在书架上问':'已分开');
    },'text-button');
    if(!notesOf(book)){box.append(again);return box;}
    box.append(el('h3','微信读书里的划线和想法'),again,recordList(book.read,{jump:item=>{
      const chapters=reader.active()===book.id&&reader.chapters();
      const spot=chapters&&findInBook(chapters,item.text,item.ch?.[1]);
      if(!spot)return notify('手头这一版里没有找到这句');
      companion.close();
      void reader.locate({bookId:book.id,...spot,offset:0});
    }}));
    return box;
  }:null});
}
async function locate(source,returning=false){
  if(locked)return false;
  // 打开原件可能需要等待，固定本次请求的书和位置。
  const {bookId,chapter,offset,paragraph,quote,from}=source||{};
  const target={bookId,chapter,offset,paragraph,returning};
  arrange();
  const book=shelf.find(item=>bookIds(item).includes(bookId));
  if(!book){
    notify(bookId?.startsWith('lib-')?'这本站内经典已经撤下，笔记还在。把这本书放进云盘就能接着读。':'书架上找不到这本书，请先放进云盘或重新导入');
    return false;
  }
  if(opening){
    notify('正在打开书籍，请稍后再试');
    return false;
  }
  if(book.bodyless)return showRecord(book,quote);
  // 在微信读书的划线上写的笔记没有章节位置，打开正文后按原句找。
  if(from==='weread'||bookId!==book.id){
    if(reader.active()!==book.id&&!await open(book,null,{...target,bookId:book.id,chapter:0,offset:0,paragraph:null}))return false;
    const spot=findInBook(reader.chapters(),quote||'',source.chapterTitle);
    if(!spot){notify('手头这一版里没有找到这句');return false;}
    return !!await reader.locate({bookId:book.id,...spot,offset:0,returning});
  }
  if(reader.active()!==book.id)return open(book,null,target);
  const found=await reader.locate(target);
  if(!found)notify('找不到这条笔记的原文位置');
  return !!found;
}
// 云盘的书每次向网站要，不在服务器留副本。最近读的三本留在本机，再打开更快，断网也能接着读。
async function obtain(book,signal){
  const saved=await store.get('blobs',book.id).catch(()=>null);
  if(saved)return saved;
  if(!book.cloud)throw new Error('本机没有找到原件，请再次导入同一个文件');
  const blob=await request('drive/'+book.id,{signal},async(response,alive)=>{
    if(!response.ok)throw new Error(response.status===404?'云盘里的这个文件有变动，请刷新书架再试':'云盘暂时没有响应，请稍后重试');
    const total=Number(response.headers.get('X-Reading-Size'))||book.size||0,parts=[];
    let got=0;
    const stream=response.body.getReader();
    for(;;){
      const {done,value}=await stream.read();
      if(done)break;
      alive();
      parts.push(value);
      got+=value.byteLength;
      if(total>1048576)$('busy-label').textContent='正在从云盘取《'+book.short+'》 '+Math.min(99,Math.floor(100*got/total))+'%';
    }
    return new Blob(parts,{type:response.headers.get('Content-Type')||''});
  });
  if(await fileID(blob)!==book.id)throw new Error('这次没有收完整，请再点一次');
  signal.throwIfAborted();
  void keep(book.id,blob);
  return blob;
}
// 云盘里的 EPUB 只取其中一段。漫画翻页、书架找封面都用它。
const partsOf=(book,signal)=>(from,to)=>request('drive/'+book.id,{signal,range:'bytes='+from+'-'+to},async(response,alive)=>{
  if(response.status!==206)throw new Error(response.status===404?'云盘里的这个文件有变动，请刷新书架再试':'云盘暂时没有响应，请稍后重试');
  const bytes=new Uint8Array(to-from+1),stream=response.body.getReader();
  let got=0;
  for(;;){
    const {done,value}=await stream.read();
    if(done)break;
    alive();
    if(got+value.byteLength>bytes.length)throw new Error('这次没有收完整，请再点一次');
    bytes.set(value,got);
    got+=value.byteLength;
  }
  if(got!==bytes.length)throw new Error('这次没有收完整，请再点一次');
  return bytes;
});
// 大的 EPUB 先看目录：是漫画就翻到哪页取哪页，不是再整本取。
async function openCloudPictures(book,formats,signal){
  if(!book.cloud||book.format!=='epub'||!(book.size>6*1048576)||await store.get('blobs',book.id).catch(()=>null))return null;
  const doc=await formats.openRemotePictures(partsOf(book,signal),book.size,book.title,signal);
  if(!doc&&book.size>128*1048576)throw new Error('这本文字书超过 128 MB，请换一份小一点的');
  return doc;
}
async function keep(id,blob){
  if(blob.size>40*1048576)return;
  try{
    const kept=[id,...(await store.get('prefs','kept')||[]).filter(x=>x!==id)],mine=new Set(local.map(b=>b.id));
    const old=kept.splice(3).filter(x=>!mine.has(x));
    if(old.length)await store.drop('blobs',old);
    await store.put([['blobs',id,blob],['prefs','kept',kept]]);
  }catch{/* 空间不够就不留，下次再从云盘取 */}
}
// 两台设备各读各的，都留着，打开时由本人挑一次。
function chooseDevice(row){
  return new Promise(resolve=>{
    let picked=null;
    $('panel').addEventListener('close',()=>resolve(picked),{once:true});
    const day=at=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
    const choice=(place,at,main)=>button('第 '+(place.chapter+1)+' 节 · '+day(at),()=>{picked=place;$('panel').close();},main?'primary':'line');
    panel('从哪里接着读？',el('p','两台设备都读过这本，位置不一样。'),choice(row,row.updatedAt,true),choice(row.other,row.other.at,false));
  });
}
function choosePosition(row){
  return new Promise(resolve=>{
    let useLocal=null;
    $('panel').addEventListener('close',()=>resolve(useLocal),{once:true});
    const choice=(text,local)=>button(text,()=>{useLocal=local;$('panel').close();},local?'line':'primary');
    panel('从哪里继续读？',el('p','另一台设备也更新了这本书。选择后再同步，书架沿用云端。'),
      choice('云端 · 第 '+(row.chapter+1)+' 节',false),choice('本机 · 第 '+(row.recovery.chapter+1)+' 节',true));
  });
}
async function open(book,file,source){
  if(opening||locked||(page.hidden&&!source))return false;
  const switching=page.hidden;
  if(!switching){
    tutor?.close();
    if(book)remember(book);
  }
  const controller=new AbortController(), {signal}=controller;
  $('toast').hidden=true;
  opening=controller;
  // 书一点开就说，取书、排版的工夫小书童那边先备好。
  report();
  $('busy-label').textContent=file?'正在导入本机…':'正在打开《'+book.short+'》';
  $('busy').hidden=false;
  const background=!switching?page:record.hidden?$('reader'):record,from=root.activeElement;
  background.inert=true;
  $('cancel').focus();
  function finishOpening(){
    if(opening!==controller)return;
    opening=null;
    background.inert=false;
    $('busy').hidden=true;
    // 没打开成，或者按了取消，键盘还在刚才那本书上。
    if(!background.hidden)from?.focus?.({preventScroll:true});
  }
  let doc;
  try{
    // 文字书照旧边载入阅读器边取正文。
    const formats=import('../formats/index.mjs');
    doc=file?null:await openCloudPictures(book,await formats,signal);
    if(!doc){
      const [{openDocument},blob]=await Promise.all([formats,file||obtain(book,signal)]);
      signal.throwIfAborted();
      doc=await openDocument(blob,{name:file?.name||book.title+'.'+(book.format||'txt'),signal});
    }
    signal.throwIfAborted();
    if(source?.citation&&(!canLocate(doc,source)||source.heading&&source.heading!==doc.chapters[source.chapter].title))
      throw new Error('这本书的章节和出处对不上，请核对版本');
    if(source&&!canLocate(doc,source))throw new Error('找不到这条笔记的原文位置');
    if(!doc.renderPage)await reader.prepare(signal);
    if(file){
      const id=await fileID(file);
      signal.throwIfAborted();
      const item={id,name:file.name,title:doc.title,author:doc.author,format:file.name.split('.').at(-1).toLowerCase(),category:'本机'};
      await store.put([['books',id,item],['blobs',id,file]]);
      local=[item,...local.filter(b=>b.id!==id)];
      arrange();
      book=shelf.find(b=>b.id===id);
    }
    // 打开过一次就知道书里写的书名和作者，用来和微信读书的记录对上。
    if(book.cloud&&!book.local&&!meta[book.id]&&(doc.author||doc.title)){
      meta={...meta,[book.id]:{title:book.format==='epub'?doc.title:'',author:doc.author||''}};
      void store.put([['prefs','meta',meta]]).catch(()=>{});
      arrange();
      book=shelf.find(b=>b.id===book.id)||book;
    }
    signal.throwIfAborted();
    // 新设备点书很快时，给已经发出的首次进度同步一点时间，离线也能打开。
    if(cloud)await Promise.race([cloud.pending(),new Promise(resolve=>setTimeout(resolve,700))]);
    await sync.look(book.id).catch(()=>{});
    signal.throwIfAborted();
    const pending=sync.read(book.id);
    if(pending.recovery&&!source){
      const latest=latestReading(pending);
      const which=latest?latest===pending.recovery:await choosePosition(pending);
      signal.throwIfAborted();
      if(which===null){doc.close?.();return;}
      sync.choose(book.id,which);
    }
    if(!pending.recovery&&pending.other&&!source&&!latestReading(pending)){
      const place=await chooseDevice(pending);
      signal.throwIfAborted();
      if(!place){doc.close?.();return;}
      sync.change(book.id,{chapter:place.chapter,offset:place.offset,progress:place.progress,anchor:place.anchor,other:null});
    }
    if(doc.scanned&&!doc.pictures&&!await acceptScan(book,signal)){doc.close?.();return false;}
    const last=sync.read(book.id);
    const exact=!source&&!doc.renderPage&&!pending.other&&!pending.recovery&&
      (await notebook.of([book.id]).catch(()=>[])).filter(n=>n.precise&&kindOf(n)==='bookmark'&&n.updated>=last.updatedAt)
        .sort((a,b)=>b.updated-a.updated)[0];
    signal.throwIfAborted();
    const first=!last.updatedAt&&!source&&!exact;
    page.hidden=record.hidden=true;
    recordView.replaceChildren();
    $('reader').hidden=false;
    reading=book;
    if(!onBack){
      document.title='《'+shortTitle(book.title)+'》';
    }
    mark(!switching&&!resume);
    // 原件交给阅读器后，返回键应退出阅读，不能再由加载框中止 PDF。
    finishOpening();
    const ready=reader.open(book,doc,controller,source,exact);
    clock?.look();
    if(source){
      const found=await ready;
      if(!found)notify('暂时无法显示这条笔记的原文');
      return !!found;
    }
    await ready;
    // 第一页慢的时候，可能已经退出去、换了一本，后面的就不做了。
    if(signal.aborted)return false;
    if(book.format==='pdf')void covers.page(book,doc).catch(()=>{});
    // 核对结果可能是刚才打开时才到的，按现在的书架再认一次，仍算同一本才问要不要跳过去。
    if(first){
      arrange();
      const now=shelf.find(b=>b.id===book.id);
      if(now?.read?.progress>0&&now.read.progress<100)offerPlace(now,doc);
    }
    return true;
  }catch(err){
    doc?.close?.();
    if(!signal.aborted&&!locked){
      finishOpening();
      const reason=err.name==='QuotaExceededError'?'本机空间不足，无法导入':err.name==='TimeoutError'?'读取超时，请稍后重试':
        err instanceof TypeError?'暂时无法读取，请检查网络或文件格式':err.message;
      if(source){
        notify(reason);
        return false;
      }
      panel('暂时打不开这本书',el('p',reason),button(file?'重新选文件':'重试',()=>{
        $('panel').close();
        if(file)$('file').click();else open(book);
      },'primary'));
    }
    return false;
  }finally{
    finishOpening();
  }
}
// 扫描版只有图，没有字。先说清楚，再由本人决定要不要只看图。
async function acceptScan(book,signal){
  if((await store.get('prefs','scans').catch(()=>null))?.includes(book.id))return true;
  signal.throwIfAborted();
  return new Promise(resolve=>{
    let yes=false;
    $('panel').addEventListener('close',()=>resolve(yes&&!signal.aborted),{once:true});
    panel('这本是扫描版',el('p','每一页都是图片，没有文字，所以不能选字、查词、问书童和摘抄。想要这些功能，请换一份 EPUB、TXT 或文字版 PDF。'),
      button('只看图',()=>{
        yes=true;
        $('panel').close();
        void store.get('prefs','scans').then(old=>store.put([['prefs','scans',[...(old||[]),book.id]]])).catch(()=>{});
      },'line'));
  });
}
// 在微信读书读过一半的书，第一次在这里打开时，问一声要不要跳过去。只按百分比估，不当成准确位置。
function offerPlace(book,doc){
  const percent=book.read.progress;
  panel('接着上次读？',el('p','微信读书里读到 '+percent+'%。两边排版不同，只能跳到差不多的地方。'),
    button('跳到 '+percent+'% 附近',()=>{
      $('panel').close();
      const at=Math.min(doc.chapters.length-.001,doc.chapters.length*percent/100);
      void reader.go(Math.floor(at),at%1);
    },'primary'),button('从头看',()=>$('panel').close(),'line'));
}
async function bootstrap(){
  session=await remote('session');
  if(locked)return;
  store=await openStore(session.scope);
  if(locked)return store.close();
  preferences=studyPreferences({store,remote,notify,signal:ui.signal,changed:()=>{if(preferences.get('deskControls')?.guide===false)reader?.stopGuide();else reader?.preferencesChanged();if(organizer)draw();if(mind&&!paused&&!document.hidden)void mind.refresh();}});
  await preferences.init();
  const settings=await store.get('prefs','reader');
  if(locked)return;
  sync=createSync({store,remote,notify,redraw:draw,enabled:settings?.progressSync!==false,cloud:session.sync!==false,scope:session.scope,moved:id=>cloud?.progress(id)});
  let generation=0;
  ui.readingCsrf=()=>locked||document.hidden||app.dataset.checking?null:session.csrf;
  async function check(signal,memory){
    if(locked||paused||document.hidden||app.dataset.checking)return false;
    const ticket=generation;
    try{
      const current=await remote('session',{signal,memory});
      if(locked||signal?.aborted)return false;
      if(current.scope!==session.scope){lock();return false;}
      if(ticket!==generation||paused||document.hidden)return false;
      session=current;
      if(memory&&!current.memoryCurrent){
        mind.reset();
        void preferences.refresh();
        return 'changed';
      }
      return true;
    }catch{return false;}
  }
  notebook=createNotebook({scope:session.scope,signal:ui.signal});
  notebook.watch(()=>{void countOwn().then(draw);if(!settling)cloud?.soon();});
  mind=createMind({ui,preferences,remote,store,books:()=>shelf});
  chat=createChat({scope:session.scope,check,signal:ui.signal});
  tutor=createTutor({ui,desk:()=>{tutor.close();$('shelf-cat').click();},chat,mind,notebook,scope:session.scope,library:elsewhere,
    currentBook:()=>({book:reader?.book(),chapters:reader?.chapters()}),jump:source=>void locate(source),around:change=>reader?.active()?reader.around(change):change()});
  companion=createCompanion({ui,review,synced:()=>cloud?.state(),scope:session.scope,locate,check,chat,notebook});
  covers=createCovers({store,request,range:partsOf,signal:ui.signal});
  organizer=createOrganizer({ui,preferences,draw,all:()=>shelf,render:card,choose,cover:covers,read:choice});
  reader=createReader({ui,archive:guideArchive,owner:()=>ui.readingCsrf()?session.scope:null,clock:()=>clock,syncState:()=>cloud?.state(),redraw:draw,chat,mind,sync,settings,preferences,companion,tutor,notebook,bookIds,openNotes,returnTo:s=>locate(s,true),jumpTo:s=>locate(s),gathered,leave:fromReader,back:onBack||(()=>history.back()),
    onRemember:info=>{
      if(!info?.bookId)return;
      resumePreviews={...resumePreviews,[info.bookId]:info};
      void store.put([['prefs','resumePreview',resumePreviews]]).catch(()=>{});
    },
    saveSettings:opts=>store.put([['prefs','reader',opts]]).catch(()=>notify('无法保存偏好'))});
  if(!widget)clock=createTimer({ui,scope:session.scope,csrf:()=>session.csrf,embedded:!!onBack,shown:()=>!paused&&!!reader.active(),
    // 正文上不弹东西：手机上把收着的栏露出来，按钮自己写着「到点」。在书架上才用一行小字。
    due:time=>{
      if(reader.active()&&!paused){reader.showBars();$('timer-news').textContent='定时到了，读了 '+time;}
      else if(!paused)notify('定时到了，读了 '+time);
      try{navigator.vibrate?.([120,80,120]);}catch{/* 不让震就算了 */}
    }});
  function finishProgress(){
    if(locked)return;
    reader?.remember();
    sync.hold();
    return cloud?.sendLast();
  }
  const closeReading=async()=>{
    const timer=clock?.stop()??Promise.resolve('idle');
    const saving=finishProgress();
    if(saving)await Promise.race([saving,new Promise(resolve=>setTimeout(resolve,1600))]);
    return timer;
  };
  window.addEventListener('reading-close',closeReading,{signal:ui.signal});
  window.addEventListener('pagehide',closeReading,{signal:ui.signal});
  if(!onBack){
    window.readingClose=closeReading;
    ui.signal.addEventListener('abort',()=>{if(window.readingClose===closeReading)delete window.readingClose;},{once:true});
  }
  // 划线页里也能自己选几个字，用的是同一条菜单。
  recordMenu=createPickMenu({ui,text:recordView,scroller:recordView,act:actOnRecord,enabled:()=>!record.hidden&&!companion.active,
    pick:range=>{
      const node=range.startContainer.parentElement?.closest('.record-quote');
      if(!node||!node.contains(range.endContainer))return;
      const box=document.createElement('div'),line=el('p',String(range));
      box.append(line);
      if(!line.textContent.trim())return;
      const list=node.closest('.record-list'),titles=Array.from(list.children);
      const title=titles.slice(0,titles.indexOf(node.parentElement)).filter(n=>n.localName==='h3').at(-1)?.textContent||'';
      return {quote:line.textContent,item:{text:node.textContent},chapter:{title,index:0,items:[{text:node.textContent}]}};
    }});
  // 看得见、十分钟内动过才报到。看书架时东京只是醒着等，书开着、正在打开或从链接直接去一本书，就先把选中的模型备好。
  let touched=Date.now();
  report=()=>{
    if(!paused&&!locked&&!app.dataset.checking&&Date.now()-touched<600000)void chat.warm({shelf:!reader.active()&&!opening&&!arriving});
  };
  for(const name of ['pointerdown','keydown','wheel','touchmove'])window.addEventListener(name,()=>{
    const rested=Date.now()-touched>=600000;
    touched=Date.now();
    if(rested)report();
  },{signal:ui.signal,passive:true,capture:true});
  const near=setInterval(report,3000);
  // 只在书房前台按需更新。停用时不会请求近况，关页后没有常驻任务。
  const tick=setInterval(()=>{if(!paused&&!document.hidden&&!locked)void mind.refresh();},300000);
  ui.signal.addEventListener('abort',()=>clearInterval(tick),{once:true});
  ui.signal.addEventListener('abort',()=>clearInterval(near),{once:true});
  report();
  const back=onBack||(()=>history.back());
  $('record-back').onclick=back;
  kitten($('record-tutor'),{signal:ui.signal});
  $('record-tutor').onclick=askRecord;
  record.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||event.defaultPrevented||event.repeat)return;
    event.preventDefault();
    if(recordMenu.open)recordMenu.hide();
    else if(!tutor.close())back();
  });
  [local,meta,links]=await Promise.all([store.get('books'),store.get('prefs','meta').then(v=>v||{}),store.get('prefs','links').then(v=>v||{})]);
  resumePreviews=await store.get('prefs','resumePreview').catch(()=>null)||{};
  quoteState=await store.get('prefs','quote').catch(()=>null);
  quotes=(await store.get('prefs','quotes').catch(()=>null))?.kept||quotes;
  const saved=await store.get('prefs','cloud').catch(()=>null);
  learnCovers(await store.get('prefs','covers').catch(()=>null));
  if(saved){drive=saved.books||[];problems=saved.problems||[];weread=(await store.get('prefs','weread').catch(()=>null))?.books||[];}
  if(locked)return;
  await sync.init();
  await countOwn();
  if(locked)return;
  if(session.records&&!session.sync)cloud=createCloud({scope:session.scope,signal:ui.signal,places:sync,call:callCloud,
    busy:id=>isNote(id)&&companion.active,
    // 别的设备的改动写回来了：重画书架和正文里的线，不再触发一次上传。
    changed:()=>{settling=true;try{notebook.changed();}finally{settling=false;}void countOwn().then(draw);}});
  const synced=cloud?.run();
  void preferences.refresh();
  if(locked)return;
  for(const node of [query,$('search-trigger'),$('open-shelf'),$('shelf-cat'),$('shelf-companion'),$('organize'),$('import'),$('discover')])node.disabled=false;
  $('room-settings').disabled=false;
  $('room-settings').innerHTML=studioIcons.settings;
  $('room-settings').onclick=()=>reader.configure();
  $('brand-home').onclick=openHome;
  $('shelf-return').onclick=openHome;
  $('open-shelf').onclick=()=>openShelf();
  $('search-trigger').onclick=()=>openShelf({focusSearch:true});
  $('shelf-discover').onclick=()=>openDiscover(query.value);
  $('shelf-sort').onchange=e=>{shelfOrder=e.target.value;shelfLimit=24;draw();};
  $('shelf-more').onclick=()=>{shelfLimit+=24;draw();};
  const shelfQuery=$('shelf-query');
  shelfQuery.oninput=()=>{query.value=shelfQuery.value;filter='全部';activeBooklist=null;shelfLimit=24;draw();};
  const napper=$('shelf-cat');
  napper.title='小书童的书桌';
  napper.onclick=()=>{
    if(tutor.close())return;
    const current=reader.book()||shelf.find(b=>category(b)==='在读'&&b.now.progress>0&&b.now.progress<100&&b.now.at);
    openDesk({ui,mind,shelf,current,ask,check,chapter:id=>sync.read(id).chapter,preferences});
  };
  function ask(){
    if(tutor.close())return;
    tutor.open({kind:'shelf',source:{bookId:'',title:'书房',chapterTitle:'书架',quote:''},
      find:(name,online)=>{
        tutor.close();
        if(online)return openDiscover(name);
        query.value=name;
        shelfQuery.value=name;
        view='shelf';
        filter='全部';activeBooklist=null;draw();shelfQuery.focus();
      }});
  };
  // 从书架打开的对话，不管是点小书童还是点金句开的，点书或开始整理就收起。读书时的对话不受影响。
  page.addEventListener('click',e=>{
    if(tutor.active&&!e.target.closest(app.dataset.tutor==='shelf'?'#shelf-cat':'.quote-words,[data-act=like]'))tutor.close();
  },{capture:true,signal:ui.signal});
  $('shelf-companion').onclick=()=>companion.open();
  query.oninput=()=>{shelfQuery.value=query.value;if(query.value.trim())view='shelf';filter='全部';activeBooklist=null;shelfLimit=24;draw();};
  $('search').onsubmit=event=>{event.preventDefault();if(query.value.trim())view='shelf';query.blur();draw();};
  if(session.records)finder=createFinder({ui,refresh:()=>void loadDrive(generation,true),call:body=>request('wishes',body?{method:'PUT',body:JSON.stringify(body)}:{},async response=>{
    if(!response.ok)throw Object.assign(new Error(),{many:response.status===429});
    return response.json();
  })});
  $('find-more').onclick=()=>openDiscover(query.value);
  $('discover').onclick=()=>openDiscover(query.value);
  $('import').onclick=()=>{
    panel('加书',el('p','推荐：把 EPUB、TXT 或文字版 PDF 放进云盘根目录的「好多鱼书房」文件夹。手机和电脑都会自动出现，点开就能读。'),
      session.drive?button('我放好了，刷新书架',()=>{$('panel').close();void loadDrive(generation,true,true);},'primary'):'',
      el('p','也可以只在这台设备上读一个文件，不上传。清理网页数据会移除它。','muted'),
      button('选本机文件',()=>{$('panel').close();$('file').click();},'line'));
  };
  $('file').onchange=event=>{
    const file=event.target.files[0];
    event.target.value='';
    if(file)open(null,file);
  };
  $('cancel').onclick=()=>opening?.abort();
  if(!onBack)window.addEventListener('popstate',()=>{
    if(!locked&&page.hidden){
      const shut=reader.active()&&$('panel').open&&!opening;
      if(shut)$('panel').close();
      if(shut||companion.back()||tutor.close())mark(true);
      else if(!record.hidden)leaveRecord();
      else {opening?.abort();reader.exit();}
    }
    else if(location.hash)history.replaceState(null,'',location.pathname);
  },{signal:ui.signal});
  let asked=0;
  // 云盘清单两分钟内不重复问。取不到时沿用上次看到的书架，不把书变没。
  async function loadDrive(ticket,force=false,told=false){
    if(!session.drive)return covers.settle();
    if(!force&&Date.now()-asked<120000)return;
    asked=Date.now();
    let table;
    try{
      const result=await remote('drive',{slow:true});
      // 中途切走又回来的也照收：换了人登录，网站不会给，这里也已经锁上。
      if(locked)return;
      drive=result.books||[];
      problems=result.problems||[];
      $('source-status').textContent=result.enabled?'':'还没连上云盘的「好多鱼书房」文件夹。';
      void store.put([['prefs','cloud',{books:drive,problems}]]).catch(()=>{});
      draw();
      if(told)notify('书架已刷新，云盘里有 '+drive.length+' 本能读');
      void takeQuotes(result.quotes);
      table=readCovers(result.covers).then(fresh=>{if(fresh&&!locked)draw();}).catch(()=>{});
      if(result.weread){
        const old=await store.get('prefs','weread').catch(()=>null);
        if(old?.version!==result.weread.version){
          const books=await request('weread',{slow:true},response=>{if(!response.ok)throw new Error();return response.json();});
          if(locked||!Array.isArray(books))return;
          weread=books;
          await store.put([['prefs','weread',{version:result.weread.version,books}]]).catch(()=>{});
        }else weread=old.books;
        draw();
      }
    }catch{
      asked=0;
      if(!locked)$('source-status').textContent='云盘暂时连不上，先显示上次的书架。';
    }finally{await table;covers.settle();}
  }
  // 每日金句，版本没变就用本机存着的。认不出、取不到都接着用上次的；云盘里撤掉了才清空。
  async function takeQuotes(file){
    try{
      const old=await store.get('prefs','quotes');
      if((old?.version||'')===(file?.version||''))return;
      const got=file?readQuotes(await request('quotes',{slow:true},response=>{if(!response.ok)throw new Error();return response.json();})):{books:new Map(),quotes:[]};
      if(!got||locked)return;
      quotes=got;
      await store.put([['prefs','quotes',{version:file?.version||'',kept:got}]]).catch(()=>{});
      if(!locked)draw();
    }catch{/* 下次再取 */}
  }
  // 东京核对好的封面地址，版本没变就用本机存着的。取不到不碍事，封面还有别处可找。返回有没有换。
  async function readCovers(file){
    try{
      const old=await store.get('prefs','covers');
      // 早先存下、还没核过格式的，重取一次。
      if((old?.version||'')===(file?.version||'')&&(!file||'sure' in old)){
        if(old)learnCovers(old);                       // 可能是另一个窗口收下的
        return false;
      }
      const table=readTable(file&&await request('covers',{slow:true},response=>{if(!response.ok)throw new Error();return response.json();}));
      learnCovers(table);
      await store.put([['prefs','covers',{...table,version:file?.version||''}]]).catch(()=>{});   // 本机存不下也照新的画
      return true;
    }catch{return false;}                              // 下次再取
  }
  async function recheck(){
    if(document.hidden||paused||locked)return;
    const ticket=++generation;
    try{
      const current=await remote('session');
      if(ticket!==generation||locked)return;
      if(session.scope!==current.scope)return lock();
      session=current;
      delete app.dataset.checking;
      report();
      void cloud?.look();
      void preferences.refresh();
      covers.retry();
      await Promise.all([loadDrive(ticket),sync.refresh().catch(()=>notify('暂时无法更新进度'))]);
    }catch{
      // 登录失效时 request 已经锁上。走到这里只是网络不通，继续看本机已有的内容，写入等联网。
      if(ticket!==generation||locked)return;
      delete app.dataset.checking;
      notify('网络不通，先看本机已有的内容');
    }
  }
  wake=recheck;
  // 收起内容，回来核对过登录才放出来。电脑上两个标签页来回看，离开不久的就不遮，核对照做；别处退出登录时那边会马上告诉这里。
  let left=0;
  function cover(event){
    finishProgress();
    mind?.reset();
    cloud?.flush();
    generation++;
    left=Date.now();
    if(!(tabs||room)||event?.type==='pagehide')app.dataset.checking='true';
  }
  function uncover(){
    if((tabs||room)&&Date.now()-left>600000)app.dataset.checking='true';
    void recheck();
  }
  const options={signal:ui.signal};
  document.addEventListener('visibilitychange',()=>document.hidden?cover():uncover(),options);
  window.addEventListener('pagehide',cover,options);
  window.addEventListener('pageshow',e=>{if(e.persisted)recheck();},options);
  window.addEventListener('online',recheck,options);
  draw();
  const early=pickUp();
  await loadDrive(generation,true);
  await early;
  await pickUp(true);
  if(citation)await openCitation().finally(()=>{arriving=false;});
  if(wanted)await openNote(wanted,synced).finally(()=>{arriving=false;});
}
// 接着打开刷新前那本。本机书架里有就不等云盘。
async function pickUp(last){
  if(!resume)return;
  const book=!locked&&!page.hidden&&!opening&&shelf.find(b=>bookIds(b).includes(resume));
  if(book||last){
    if(book)await choose(book);
    resume='';
    // 没打开成，就是停在书架上。
    if(!locked&&!page.hidden){
      onBook?.(null);
      if(!onBack&&location.hash)history.replaceState(null,'',location.pathname);
    }
  }
}
// 旧回答只带书名和从 1 开始的章号。等云盘加载后核对，重名时不猜版本。
async function openCitation(){
  if(locked||page.hidden||opening)return;
  const title=citation.get('cite'),number=citation.get('chapter'),heading=citation.get('heading');
  const matches=shelf.filter(b=>!b.bodyless&&(b.title===title||b.titles?.includes(title)));
  if(!title?.trim()||!(/^[1-9]\d{0,5}$/).test(number)||!matches.length)return notify('书架上找不到这条出处对应的书');
  if(matches.length!==1)return notify('书架上有多本同名书，请手动选择版本');
  const book=matches[0];
  if(citation.get('book')!==book.id)return notify('这本书的章节和出处对不上，请核对版本');
  await open(book,null,{bookId:book.id,chapter:Number(number)-1,offset:0,paragraph:null,citation:true,heading});
}
async function openNote(id,synced){
  const find=async()=>(await notebook.all()).find(note=>note.id===id);
  let note=await find();
  if(!note){await synced;note=await find();}
  if(locked||page.hidden)return;
  if(!note)return notify('没有找到这条摘抄，可能已经在书房里删掉了');
  await locate(note.source);
}
if(!onBack&&!resume&&location.hash)history.replaceState(null,'',location.pathname);
if(!onBack&&typeof BroadcastChannel==='function'){
  const login=new BroadcastChannel('haoduoyu-site-login');
  login.onmessage=e=>{if(e.data==='signed-out')lock();};
  ui.signal.addEventListener('abort',()=>login.close(),{once:true});
}
bootstrap().catch(()=>{
  if(!locked)$('note').replaceChildren(el('strong','书房暂时无法打开'),
    onBack?button('返回工作台',home,'line'):button('重新加载',()=>location.reload(),'line'));
});
function back(){
  if(locked)return false;
  if(companion?.back())return true;
  if($('panel').open)$('panel').close();
  else if(tutor?.close())return true;
  else if(opening)opening.abort();
  else if(reader?.active())reader.exit();
  else if(!record.hidden)leaveRecord();
  else if(organizer?.active())organizer.reset();
  else if(view==='shelf'){openHome();return true;}
  else return false;
  return true;
}
return {back,destroy,
  pause(){
    if(locked)return;
    void clock?.stop();
    paused=true;
    mind?.reset();
    reader?.pause();
    finishProgress();
    ui.app.dataset.paused='true';
    cloud?.flush();
  },
  resume(){
    if(locked)return;
    paused=false;
    delete ui.app.dataset.paused;
    reader?.resume();
    clock?.look();
    void wake();
  }
};
}

if(document.getElementById('reading-app'))mountReading(document);
