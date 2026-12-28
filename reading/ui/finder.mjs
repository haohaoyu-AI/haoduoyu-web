// 小书童找书：本人点了才去找。网站只排队，东京去找，找到的列在这里，点「存入书房」才存。
// 只在自己的云盘和公版书库里找。等着的时候隔一会儿看一次，关掉面板也会接着做。
import {button,el} from './common.mjs';

const sources={drive:'你的云盘',wikisource:'维基文库',gutenberg:'古登堡计划'};
const why={gone:'那边已经没有这本了',format:'这份文件书房打不开，没有存',locked:'这份加了密，打不开，没有存',size:'文件太大，书房放不下，没有存',
  busy:'对方这会儿太忙，过一会儿再试',offline:'这次没有连上，过一会儿再试',drive:'云盘这次没有写进去，再试一次'};
const size=bytes=>!bytes?'':bytes<1048576?Math.max(1,Math.round(bytes/1024))+' KB':(bytes/1048576).toFixed(1)+' MB';
const late=at=>Date.now()-Date.parse(at)>5*60000;
const saving=finds=>finds.flatMap(find=>find.books.filter(book=>book.save?.waiting).map(book=>find.id+book.ref));

export function createFinder({ui,call,refresh}){
  const list=el('div',null,'finds'),state=el('p',null,'muted'),input=el('input');
  input.maxLength=80;
  input.placeholder='书名，也可以加上作者';
  input.setAttribute('aria-label','要找的书');
  state.setAttribute('role','status');
  let finds=null,timer,until=0,busy=false,drawn='';
  const showing=()=>list.isConnected&&ui.$('panel').open;
  function settle(next){
    const before=new Set(saving(finds||[])),done=next.flatMap(find=>find.books.filter(book=>before.has(find.id+book.ref)&&!book.save?.waiting));
    finds=next;
    draw();
    const kept=done.filter(book=>book.save?.done!=='failed');
    if(kept.length){
      refresh();
      if(!showing())ui.notify('《'+kept[0].title+'》'+(kept[0].save.done==='have'?'书房里已经有了':'已存进书房'));
    }
    wait();
  }
  // 有等着的才看。头一分钟勤一点，十分钟后不再看，下次打开面板再说。
  function wait(){
    clearTimeout(timer);
    if(ui.signal.aborted||!finds?.some(find=>find.waiting)&&!saving(finds||[]).length||Date.now()>until)return;
    timer=setTimeout(()=>{if(document.hidden)return wait();void load();},until-Date.now()>9*60000?5000:20000);
  }
  async function load(){
    try{settle((await call()).finds);state.textContent='';}
    catch{if(!ui.signal.aborted){if(!finds)state.textContent='暂时连不上，请再打开一次';wait();}}
  }
  async function send(body){
    if(busy)return;
    busy=true;
    until=Date.now()+10*60000;
    try{settle((await call(body)).finds);state.textContent='';return true;}
    catch(error){if(!ui.signal.aborted)state.textContent=error?.many?'前面几本还没找完，等一等再找下一本。':'没有送出去，请检查网络再试一次。';}
    finally{busy=false;}
  }
  function find(text){
    const want=text.trim().slice(0,80);
    if(!want)return;
    // 刚找过同一本就不再找一遍。
    if(finds?.some(find=>find.text===want&&(find.waiting||!late(find.at)&&find.books.length)))return;
    state.textContent='正在送过去…';
    void send({find:{id:crypto.randomUUID(),text:want}}).then(ok=>{if(ok)input.value='';});
  }
  function line(find,book){
    const row=el('article',null,'found'),save=book.save,again=()=>void send({save:{id:find.id,ref:book.ref}});
    row.append(el('b','《'+book.title+'》'),el('small',[book.author||'作者不详',book.language,book.edition].filter(Boolean).join(' · ')),
      el('small',[sources[book.source],book.format==='other'?'':book.format.toUpperCase(),size(book.size)].filter(Boolean).join(' · ')));
    if(book.have||save?.done==='have')row.append(el('small','书房里已经有了','found-done'));
    else if(book.format==='other')row.append(el('small','这种格式书房还打不开'));
    else if(save?.waiting)row.append(el('small',late(save.at)?'还在排队，那边暂时没有来取，不用重复点':'正在存…','answer-wait'));
    else if(save?.done==='saved')row.append(el('small','已存进书房，关掉面板就能在书架上看到','found-done'));
    else{
      if(save?.done==='failed')row.append(el('small',why[save.reason]||why.offline,'found-bad'));
      if(!['format','locked','size','gone'].includes(save?.reason))row.append(button(save?'再试一次':'存入书房',again,'line'));
    }
    return row;
  }
  function draw(){
    // 没变就不重画，免得正要点的按钮跳走。排队超过五分钟的说法会变，也算进去。
    const now=JSON.stringify([finds,finds.map(find=>late(find.at))]);
    if(now===drawn)return;
    drawn=now;
    list.replaceChildren(...finds.map(find=>{
      const box=el('section',null,'answer'),head=el('div',null,'found-head');
      head.append(el('h3',find.text),button('清掉',()=>void send({drop:find.id}),'text-button'));
      box.append(head);
      if(find.waiting)box.append(el('p',late(find.at)?'还在排队，那边暂时没有来取。先留着，恢复后会接着找。':'正在找，一般一两分钟。关掉也会接着找。','answer-wait'));
      else if(!find.books.length)box.append(el('p','没有找到。换个写法，或者只写书名再试。','muted'));
      box.append(...find.books.map(book=>line(find,book)));
      if(find.down.length)box.append(el('small',find.down.map(name=>sources[name]).join('、')+'这次没连上，可能不全。','muted'));
      return box;
    }));
  }
  function open(text=''){
    const form=el('form');
    form.onsubmit=event=>{event.preventDefault();find(input.value);};
    const go=el('button','去找','primary');
    go.type='submit';
    form.append(input,go);
    input.value=text;
    state.textContent='';
    ui.panel('小书童找书',el('p','在你自己的云盘、维基文库和古登堡计划里找，后两个都是公版书。找到后你点了才存，不花钱。','muted'),form,state,list);
    until=Date.now()+10*60000;
    void load().then(()=>{if(text)find(text);});
  }
  ui.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  return {open};
}
