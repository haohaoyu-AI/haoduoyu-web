import {catalog,searchCatalog} from '../library/index.mjs';
import {createSync,fileID,openStore} from './store.mjs';
import {button,el,createUI} from './common.mjs';
import {icon,jacket} from './art.mjs';
import {createCompanion} from './companion.mjs';
import {canLocate,createReader} from './reader.mjs';

export function mountReading(root,onBack){
const lifetime=new AbortController();
const ui=createUI(root,lifetime.signal);
const {$,app,panel,notify}=ui;
const scroll=onBack?app:window;
const home=()=>onBack?onBack():location.assign('/');
if(onBack)$('return-home').onclick=e=>{e.preventDefault();onBack();};
const companionIcon='<svg viewBox="0 0 24 24" aria-hidden="true" class="icon"><path d="M6 10V8a6 6 0 0 1 12 0v2M10 8v1m4-1v1M2 11q5 0 10 3 5-3 10-3v8q-5 0-10 3-5-3-10-3zM12 14v8"/></svg>';
for(const mark of root.querySelectorAll('[data-icon]')){
  mark.innerHTML=mark.dataset.icon==='companion'?companionIcon:icon(mark.dataset.icon);
}
const query=$('query');
const page=$('library');
let session, store, sync, reader, companion, opening, requestedId, locked=false;
let screen='discover', filter='全部', library=[], drive=[];
let lastFocus, oldScroll=0;

function destroy(){
  if(locked)return;
  locked=true;
  companion?.close();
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
  $('reader').hidden=true;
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
  const timer=setTimeout(()=>controller.abort(new DOMException('读取超时','TimeoutError')),options.signal?45000:9000);
  try{
    for(const source of sources){
      if(source.aborted)throw new DOMException('已取消','AbortError');
      source.addEventListener('abort',cancel,{once:true});
    }
    const response=await fetch('/api/reading/'+path,{...options,signal:controller.signal,credentials:'same-origin',cache:'no-store',
      headers:{...(path.startsWith('public/')?{'X-Reading-Layout':'local'}:{}),...(session?{'X-Reading-Owner':session.scope}:{}),
        ...(options.body?{'Content-Type':'application/json','X-CSRF-Token':session.csrf}:{})}});
    if(response.status===401||response.status===403||(path==='session'&&response.status===404)){
      if(!locked)lock();
      throw new Error('登录状态已变化');
    }
    if(locked)throw new Error('请重新登录');
    return await consume(response);
  }finally{
    clearTimeout(timer);
    for(const source of sources)source.removeEventListener('abort',cancel);
  }
}
async function remote(path,options){
  return request(path,options,async response=>{
    if(response.status===409)return {...await response.json(),conflict:true};
    if(!response.ok)throw new Error('暂时无法同步，请稍后再试');
    return response.json();
  });
}
function label(book){
  if(book.id.startsWith('local-'))return '本机 · '+book.format.toUpperCase();
  if(book.id.startsWith('drive-'))return '云盘 · '+book.format.toUpperCase();
  return book.description;
}
function collect(){
  const q=query.value.trim().normalize('NFKC').toLowerCase();
  const inShelf=screen==='shelf';
  const privateBooks=[...library,...drive].filter(b=>!q||q.split(/\s+/u).every(k=>
    (b.title+' '+b.author).normalize('NFKC').toLowerCase().includes(k)));
  const matches=[...privateBooks,...searchCatalog(q)];
  const allowed=inShelf?matches.filter(b=>sync.read(b.id).saved):matches;
  if(inShelf)allowed.sort((a,b)=>sync.read(b.id).updatedAt-sync.read(a.id).updatedAt);
  if(filter==='全部')return allowed;
  if(filter==='在读')return allowed.filter(b=>sync.read(b.id).progress>0&&sync.read(b.id).progress<100);
  if(filter==='已读完')return allowed.filter(b=>sync.read(b.id).progress===100);
  return allowed.filter(b=>b.category===filter);
}
function showResume(){
  const box=$('resume');
  const recent=[...library,...drive,...catalog].filter(b=>{
    const s=sync.read(b.id);
    return (screen!=='shelf'||s.saved)&&s.progress>0&&s.progress<100;
  }).sort((a,b)=>sync.read(b.id).updatedAt-sync.read(a.id).updatedAt)[0];
  box.hidden=!recent||!!query.value||filter!=='全部';
  box.replaceChildren();
  if(box.hidden)return;
  const s=sync.read(recent.id);
  const link=button('',()=>open(recent),'resume');
  link.append(jacket(recent),el('strong',recent.title),el('small','已读 '+displayPercent(s.progress)+'%'),
    el('span','继续阅读 ›'));
  box.append(link);
}
function displayPercent(progress){return progress===100?100:Math.min(99.9,Math.max(.1,Math.round(progress*10)/10));}
function card(book){
  const state=sync.read(book.id);
  const node=el('article',null,'book');
  const read=button('',()=>open(book),'open');
  read.setAttribute('aria-label','阅读《'+book.title+'》');
  read.append(jacket(book),el('strong',book.title),el('span',book.author||'作者不详','author'));
  const hint=el('small',label(book),'hint');
  if(state.progress>0)hint.textContent+=(state.progress===100?' · 已读完':' · '+displayPercent(state.progress)+'%');
  read.append(hint);
  const star=button('',()=>{
    const saved=!sync.read(book.id).saved;
    if(!sync.change(book.id,{saved}))return;
    draw();
    notify(saved?'已加入我的书架':'已移出书架，阅读进度保留');
  },'star');
  star.innerHTML=icon('shelf');
  star.setAttribute('aria-pressed',String(state.saved));
  star.title=(state.saved?'移出书架':'加入书架')+' · '+book.title;
  star.setAttribute('aria-label',star.title);
  node.append(read,star);
  return node;
}
function draw(){
  if(locked||!sync||page.hidden)return;
  const inShelf=screen==='shelf';
  const q=query.value.trim();
  const result=collect();
  const categories=inShelf?['全部','在读','已读完']:['全部',...new Set([...library,...drive,...catalog].map(b=>b.category))];
  const list=$('books');
  const headline=q?'搜索结果':inShelf?'我的书架':'精选书库';
  $('local-status').hidden=!inShelf||session.sync!==false;
  $('heading').replaceChildren(headline,el('small',result.length+' 本'));
  $('filters').replaceChildren(...categories.map(c=>{
    const b=button(c,()=>{
      filter=c;
      draw();
      $('filters').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
    b.setAttribute('aria-pressed',String(filter===c));
    return b;
  }));
  $('foot').hidden=!result.some(b=>b.id.startsWith('lib-'));
  showResume();
  $('note').hidden=!!result.length;
  if(!result.length){
    const msg=q?'没有找到可直接阅读的版本':filter!=='全部'?'这里暂时没有书':'把想读的书加到这里';
    $('note').replaceChildren(el('strong',msg),el('span',q?'换个书名、作者或导入自己的电子书。':'在「找书」点书签图标，或者导入 EPUB、TXT 和 PDF。'),
      button('回到全部书籍',()=>switchTab('discover'),'line'));
  }
  list.replaceChildren(...result.map(card));
}
function switchTab(which){
  screen=which;
  filter='全部';
  query.value='';
  query.placeholder=which==='shelf'?'在我的书架中查找':'搜索书名或作者';
  for(const id of ['shelf','discover'])$(id).setAttribute('aria-pressed',String(id===which));
  draw();
  scroll.scrollTo(0,0);
}
function fromReader(){
  if(!onBack)document.title='书房 · 好多鱼';
  $('reader').hidden=true;
  page.hidden=false;
  draw();
  scroll.scrollTo(0,oldScroll);
  if(lastFocus)Array.from(root.querySelectorAll('.open')).find(b=>b.getAttribute('aria-label')===lastFocus)?.focus({preventScroll:true});
}
async function obtain(book,signal){
  if(book.id.startsWith('local-')){
    const blob=await store.get('blobs',book.id);
    if(!blob)throw new Error('本机没有找到原件，请再次导入同一个文件');
    return blob;
  }
  const endpoint=book.id.startsWith('lib-')?'public/':'drive/';
  return request(endpoint+book.id,{signal},async response=>{
    if(!response.ok)throw new Error(response.status===404?'此版本暂不可用，请刷新书库':'书源暂时没有响应，请稍后重试');
    if(endpoint==='public/'&&response.headers.get('X-Reading-Layout')==='local'){
      const {formatBook,fingerprint}=await import('../library/edition.mjs');
      const {fingerprints}=await import('../library/fingerprints.mjs');
      const number=Number(book.id.slice(4));
      const text=(await response.text()).replace(/\r\n?/g,'\n').normalize('NFC');
      if(await fingerprint(text)!==fingerprints[number])throw new Error('书源版本不符，请重试');
      signal.throwIfAborted();
      return new Blob([formatBook(text,number)],{type:'text/plain;charset=utf-8'});
    }
    return response.blob();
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
async function locate(source,returning=false){
  if(locked)return false;
  // 打开原件可能需要等待，固定本次请求的书和位置。
  const {bookId,chapter,offset,paragraph}=source||{};
  const target={bookId,chapter,offset,paragraph,returning};
  const book=[...library,...drive,...catalog].find(item=>item.id===bookId);
  if(!book){
    notify('本机找不到这本书，请先导入同一版本或刷新书库');
    return false;
  }
  if(opening){
    notify('正在打开书籍，请稍后再试');
    return false;
  }
  if(reader.active()!==book.id)return open(book,null,target);
  const found=await reader.locate(target);
  if(!found)notify('找不到这条笔记的原文位置');
  return !!found;
}
async function open(book,file,source){
  if(opening||locked||(page.hidden&&!source))return false;
  const switching=page.hidden;
  if(!switching){
    lastFocus=root.activeElement?.getAttribute('aria-label');
    oldScroll=onBack?app.scrollTop:window.scrollY;
  }
  const controller=new AbortController(), {signal}=controller;
  $('toast').hidden=true;
  opening=controller;
  requestedId=book?.id;
  $('busy-label').textContent=file?'正在导入本机…':'正在打开《'+book.title+'》';
  $('busy').hidden=false;
  const background=switching?$('reader'):page;
  background.inert=true;
  $('cancel').focus();
  function finishOpening(){
    if(opening!==controller)return;
    requestedId=null;
    opening=null;
    background.inert=false;
    $('busy').hidden=true;
  }
  let doc;
  try{
    const [{openDocument},blob]=await Promise.all([import('../formats/index.mjs'),file||obtain(book,signal)]);
    signal.throwIfAborted();
    doc=await openDocument(blob,{name:file?.name||book.title+'.'+(book.format||'txt'),signal});
    signal.throwIfAborted();
    if(source&&!canLocate(doc,source))throw new Error('找不到这条笔记的原文位置');
    if(!doc.renderPage)await reader.prepare(signal);
    if(file){
      const id=await fileID(file);
      signal.throwIfAborted();
      book={id,title:doc.title,author:doc.author,format:file.name.split('.').at(-1).toLowerCase(),category:'本机'};
      await store.put([['books',id,book],['blobs',id,file]]);
      library=[book,...library.filter(b=>b.id!==id)];
    }
    signal.throwIfAborted();
    const pending=sync.read(book.id);
    if(pending.recovery&&!source){
      const which=await choosePosition(pending);
      signal.throwIfAborted();
      if(which===null){doc.close?.();return;}
      sync.choose(book.id,which);
    }
    if(file&&!sync.read(book.id).saved)sync.change(book.id,{saved:true});
    page.hidden=true;
    $('reader').hidden=false;
    if(!onBack){
      document.title=book.title+' · 好多鱼书房';
      if(!switching)history.pushState({reading:true},'',location.pathname+'#read');
    }
    // 原件交给阅读器后，返回键应退出阅读，不能再由加载框中止 PDF。
    finishOpening();
    const ready=reader.open(book,doc,controller,source);
    if(source){
      const found=await ready;
      if(!found)notify('暂时无法显示这条笔记的原文');
      return !!found;
    }
  }catch(err){
    doc?.close?.();
    if(!signal.aborted&&!locked){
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
async function bootstrap(){
  session=await remote('session');
  if(locked)return;
  store=await openStore(session.scope);
  if(locked)return store.close();
  const settings=await store.get('prefs','reader');
  if(locked)return;
  sync=createSync({store,remote,notify,redraw:draw,cloud:session.sync!==false});
  let generation=0;
  ui.readingCsrf=()=>locked||document.hidden||app.dataset.checking?null:session.csrf;
  async function check(signal){
    if(locked||document.hidden||app.dataset.checking)return false;
    const ticket=generation;
    try{
      const current=await remote('session',{signal});
      if(locked||signal?.aborted)return false;
      if(current.scope!==session.scope){lock();return false;}
      if(ticket!==generation||document.hidden)return false;
      session=current;
      return true;
    }catch{return false;}
  }
  companion=createCompanion({ui,scope:session.scope,locate,check});
  reader=createReader({ui,sync,settings,companion,returnTo:s=>locate(s,true),leave:fromReader,back:onBack||(()=>history.back()),
    saveSettings:opts=>store.put([['prefs','reader',opts]]).catch(()=>notify('无法保存偏好'))});
  library=await store.get('books');
  if(locked)return;
  await sync.init();
  if(locked)return;
  for(const node of [query,$('shelf-companion'),$('import'),$('search').querySelector('button')])node.disabled=false;
  for(const key of ['shelf','discover'])$(key).onclick=()=>switchTab(key);
  $('shelf-companion').onclick=()=>companion.open(null);
  query.oninput=()=>{filter='全部';draw();};
  $('search').onsubmit=event=>{event.preventDefault();query.blur();draw();};
  $('import').onclick=()=>{
    panel('导入书籍',el('p','支持 EPUB、TXT 和 PDF。文件只保存在这台设备的浏览器里，不上传原书。'),
      el('p',session.sync===false?'书架和进度保存在此设备。清理网页数据会移除本机书籍和进度。':
        '换设备后导入同一文件，即可同步阅读进度。清理网页数据会移除本机副本。','muted'),
      button('选择文件',()=>{$('panel').close();$('file').click();},'primary'));
  };
  $('file').onchange=event=>{
    const file=event.target.files[0];
    event.target.value='';
    if(file)open(null,file);
  };
  $('cancel').onclick=()=>opening?.abort();
  if(!onBack)window.addEventListener('popstate',()=>{
    if(!locked&&page.hidden){
      if(companion.back())history.pushState({reading:true},'',location.pathname+'#read');
      else {opening?.abort();reader.exit();}
    }
    else if(location.hash)history.replaceState(null,'',location.pathname);
  },{signal:ui.signal});
  async function loadDrive(ticket){
    let result;
    try {result=session.drive===false?{books:[]}:await remote('drive');}catch{ /* A failed refresh can't confirm access. */ }
    if(locked||ticket!==generation)return;
    drive=(result?.books||[]).map(b=>({...b,category:'云盘'}));
    $('source-status').textContent=result?'':'云盘书库暂时无法连接，其他书籍可正常阅读。';
    const lost=id=>id?.startsWith('drive-')&&!drive.some(book=>book.id===id);
    if(lost(requestedId))opening?.abort();
    if(lost(reader.active())){
      companion.close();
      opening?.abort();
      reader.exit();
      if(!onBack)history.replaceState(null,'',location.pathname);
      notify('此云盘版本已变更或暂时不可用');
    }
    if(!drive.length&&filter==='云盘')filter='全部';
    draw();
  }
  async function recheck(){
    if(document.hidden||locked)return;
    const ticket=++generation;
    try{
      const current=await remote('session');
      if(ticket!==generation||locked)return;
      if(session.scope!==current.scope)return lock();
      session=current;
      await Promise.all([loadDrive(ticket),sync.refresh().catch(()=>notify('暂时无法更新进度'))]);
      if(ticket===generation)delete app.dataset.checking;
    }catch{
      if(ticket===generation&&!locked)lock();
    }
  }
  function cover(){generation++;app.dataset.checking='true';}
  const options={signal:ui.signal};
  document.addEventListener('visibilitychange',()=>document.hidden?cover():recheck(),options);
  window.addEventListener('pagehide',cover,options);
  window.addEventListener('pageshow',e=>{if(e.persisted)recheck();},options);
  window.addEventListener('online',recheck,options);
  draw();
  await loadDrive(generation);
}
if(!onBack&&location.hash)history.replaceState(null,'',location.pathname);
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
  else if(opening)opening.abort();
  else if(reader?.active())reader.exit();
  else return false;
  return true;
}
return {back,destroy};
}

if(document.getElementById('reading-app'))mountReading(document);
