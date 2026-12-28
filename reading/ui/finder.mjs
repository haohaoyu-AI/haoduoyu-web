// 小书童找书：本人点了才去找。网站只排队，东京去找，找到的列在这里，点「存入书房」才存。
// 只在自己的云盘和公版书库里找。等着的时候隔一会儿看一次，关掉面板也会接着做。
import {button,el} from './common.mjs';

const sources={drive:'你的云盘',wikisource:'维基文库',gutenberg:'古登堡计划'};
const why={gone:'那边已经没有这本了',format:'这份文件书房打不开，没有存',locked:'这份加了密，打不开，没有存',size:'文件太大，书房放不下，没有存',
  busy:'对方这会儿太忙，过一会儿再试',offline:'这次没有连上，过一会儿再试',drive:'云盘这次没有写进去，再试一次'};
const size=bytes=>!bytes?'':bytes<1048576?Math.max(1,Math.round(bytes/1024))+' KB':(bytes/1048576).toFixed(1)+' MB';
const late=at=>Date.now()-Date.parse(at)>5*60000;
// 和 server/finder.mjs 的 days 一样，从找到那时算起：过了三天，东京那边不再留着这次找到的，要存得再找一次。
const old=at=>Date.now()-Date.parse(at)>3*86400000,stale=find=>!find.waiting&&old(find.got||find.at);
// 还能点一下存的：没存过，或者上次没成、但再试可能成。
const canSave=book=>!book.have&&book.format!=='other'&&(!book.save||book.save.done==='failed'&&!['format','locked','size','gone'].includes(book.save.reason));
const lack=save=>save.missing?'，缺 '+save.missing+' 篇':'';
// 送出去的那一次，网站上有没有。
const arrived=({find,save,drop},finds)=>find?finds.some(f=>f.id===find.id||f.waiting&&f.text===find.text):
  save?finds.some(f=>f.id===save.id&&f.books.some(b=>b.ref===save.ref&&b.save&&b.save.done!=='failed')):!finds.some(f=>f.id===drop);
const saving=finds=>finds.flatMap(find=>find.books.filter(book=>book.save?.waiting).map(book=>find.id+book.ref));

export function createFinder({ui,call,refresh}){
  const list=el('div',null,'finds'),state=el('p',null,'muted find-state'),input=el('input');
  input.maxLength=80;
  input.placeholder='书名，也可以加上作者';
  input.setAttribute('aria-label','要找的书');
  state.setAttribute('role','status');
  // turn 给每次来往排号，newest 是现在显示的那一份：晚到的旧列表不拿来盖掉新的。
  // unsure 是还不知道送到没有的那一次，last 是最近送的那本：同一本再点用原来的编号，不会多排。
  let finds=null,timer,until=0,busy=false,drawn='',turn=0,newest=0,unsure=null,last=null;
  // shelved 是已经为它刷过书架的，queued 是正忙时又点的「存入书房」。
  const shelved=new Set(),queued=[];
  const showing=()=>list.isConnected&&ui.$('panel').open,say=text=>{if(!ui.signal.aborted)state.textContent=text;};
  const cutOff='暂时连不上，请再打开一次',stay='这会儿连不上，下面是上次看到的样子。',later='上一次还在送，稍等再点。',full='前面几本还没找完，等一等再找下一本。';
  const clean=text=>text.normalize('NFC').replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g,'').replace(/\s+/g,' ').trim().slice(0,80).trim();
  function settle(next){
    const before=new Set(saving(finds||[])),done=next.flatMap(find=>find.books.filter(book=>before.has(find.id+book.ref)&&!book.save?.waiting));
    finds=next;
    draw();
    const kept=done.filter(book=>book.save?.done!=='failed');
    const fresh=next.flatMap(find=>find.books.filter(book=>['saved','have'].includes(book.save?.done)).map(book=>find.id+book.ref)).filter(key=>!shelved.has(key));
    for(const key of fresh)shelved.add(key);
    if(fresh.length)refresh();
    if(kept.length){
      if(!showing())ui.notify('《'+kept[0].title+'》'+(kept[0].save.done==='have'?'书房里已经有了':'已存进书房')+lack(kept[0].save));
    }
    wait();
  }
  // 有等着的、或者不知道送到没有才看。头一分钟勤一点，十分钟后不再看，下次打开面板再说。
  function wait(){
    clearTimeout(timer);
    if(ui.signal.aborted||!unsure&&state.textContent!==stay&&!finds?.some(find=>find.waiting)&&!saving(finds||[]).length||Date.now()>until)return;
    timer=setTimeout(()=>{if(document.hidden)return wait();void load();},until-Date.now()>9*60000?5000:20000);
  }
  // 看到了网站上现在的样子，说说那一次的结果。送到了就把写好的书名清掉，没送到就留着。
  function result(body,next){
    const ok=arrived(body,next);
    unsure=null;
    if(ok&&body.find){last=null;if(clean(input.value)===body.find.text)input.value='';}
    const group=body.save&&next.find(find=>find.id===body.save.id),failed=group?.books.some(book=>book.ref===body.save.ref&&book.save);
    say(ok?'':body.save&&!group?'这次找到的已经清掉了，要的话再找一次。':failed?'这本还没存成，原因写在它下面。':(body.find?'《'+body.find.text+'》':group?'《'+group.books.find(book=>book.ref===body.save.ref)?.title+'》':'')+'刚才没有送到，再点一次就好。');
  }
  async function load(){
    const mine=++turn;
    try{
      const next=(await call()).finds;
      if(ui.signal.aborted||busy||mine<newest)return;
      newest=mine;
      if(unsure)result(unsure,next);
      else if([cutOff,stay].includes(state.textContent)||state.textContent===full&&next.filter(find=>find.waiting&&!old(find.at)).length<3)say('');
      settle(next);
    }catch{if(!ui.signal.aborted&&!busy){if(!unsure&&!state.textContent)say(finds?stay:cutOff);if(finds)draw();wait();}}
  }
  // 没收到回信，也可能已经送到了：先看网站上有没有，再说结果。
  async function verify(body){
    say('没有收到回信，正在核对…');
    for(const gap of [600,2500]){
      await new Promise(done=>setTimeout(done,gap));
      if(ui.signal.aborted)return;
      let next;
      try{next=(await call()).finds;}catch{continue;}
      if(ui.signal.aborted)return;
      newest=++turn;
      settle(next);
      return result(body,next);
    }
    unsure=body;
    say('还没连上，不知道刚才送到没有。连上以后会自己核对。');
  }
  // before 是前一本没送到时说的话，这一本顺利也不擦掉它。
  async function send(body,before=''){
    if(busy){
      if(!body.save)return say(later);
      if(!queued.some(one=>one.save.ref===body.save.ref&&one.save.id===body.save.id))queued.push(body);
      draw();
      return;
    }
    busy=true;
    unsure=null;
    until=Date.now()+10*60000;
    const cut=navigator.onLine===false;
    try{
      const next=(await call(body)).finds;
      if(ui.signal.aborted)return;
      newest=++turn;
      settle(next);
      result(body,next);
    }catch(error){
      if(error?.many)say(full);
      else if(cut)say('没有送出去，请检查网络再试一次。');                              // 点的时候就没有网，不会送到
      else await verify(body);
    }finally{
      busy=false;
      // 这一本刚送过，先前说它没送到的那句不算了；别的几本照样说。
      const title=finds?.find(find=>find.id===body.save?.id)?.books.find(book=>book.ref===body.save.ref)?.title,
        rest=before.replace('《'+title+'》刚才没有送到，再点一次就好。','');
      if(rest&&!state.textContent.includes(rest))say(rest+state.textContent);
      const more=queued.shift();
      if(more&&!unsure&&!ui.signal.aborted)return void send(more,state.textContent);
      queued.length=0;
      if(finds)draw();
      if(finds)wait();
      else void load();
    }
  }
  function seek(text){
    if(busy)return say(later);
    say('正在送过去…');
    if(last?.text!==text||finds?.some(find=>find.id===last.id))last={id:crypto.randomUUID(),text};
    return send({find:last});
  }
  // entering 是从书架的搜索框带着字进来的，多半是回来看结果，找到过就不自动再找。
  function find(text,entering){
    const want=clean(text);
    if(!want)return;
    // 刚找过同一本就不再找一遍。
    if(finds?.some(find=>find.text===want&&!stale(find)&&(find.waiting||(entering||!late(find.got||find.at))&&find.books.length)))return say('这本找过了，就在下面。');
    void seek(want);
  }
  function line(find,book){
    const row=el('article',null,'found'),save=book.save,again=()=>void send({save:{id:find.id,ref:book.ref}});
    row.append(el('b','《'+book.title+'》'),el('small',[book.author||'作者不详',book.language,book.edition].filter(Boolean).join(' · ')),
      el('small',[sources[book.source],book.format==='other'?'':book.format.toUpperCase(),size(book.size)].filter(Boolean).join(' · ')));
    const names=save?.missing?lack(save)+'，篇名写在书的最后一页':'';
    if(book.have||save?.done==='have')row.append(el('small','书房里已经有了'+names,'found-done'));
    else if(book.format==='other')row.append(el('small','这种格式书房还打不开'));
    else if(queued.some(one=>one.save.ref===book.ref&&one.save.id===find.id))row.append(el('small','正在送过去…','answer-wait'));
    else if(save?.waiting)row.append(el('small',late(save.at)?'还在排队，那边暂时没有来取，不用重复点':'正在存…','answer-wait'));
    else if(save?.done==='saved')row.append(el('small','已存进书房'+(names||'，关掉面板就能在书架上看到'),'found-done'));
    else{
      if(save?.done==='failed')row.append(el('small',why[save.reason]||why.offline,'found-bad'));
      if(!stale(find)&&canSave(book))row.append(button(save?'再试一次':'存入书房',again,'line'));
    }
    return row;
  }
  function draw(){
    // 没变就不重画，免得正要点的按钮跳走。排队超过五分钟的说法会变，也算进去。
    const now=JSON.stringify([finds,queued,finds.map(find=>[late(find.at),stale(find),find.books.map(book=>book.save?.waiting&&late(book.save.at))])]);
    if(now===drawn)return;
    drawn=now;
    list.replaceChildren(...finds.map(find=>{
      const box=el('section',null,'answer'),head=el('div',null,'found-head');
      head.append(el('h3',find.text),button('清掉',()=>void send({drop:find.id}),'text-button'));
      box.append(head);
      if(find.waiting)box.append(el('p',late(find.at)?'还在排队，那边暂时没有来取。先留着，恢复后会接着找。':'正在找，一般一两分钟。关掉也会接着找。','answer-wait'));
      else if(!find.books.length&&!find.down.length)box.append(el('p','没有找到。换个写法，或者只写书名再试。','muted'));
      box.append(...find.books.map(book=>line(find,book)));
      const all=Object.keys(sources),names=list=>list.map(name=>sources[name]).join('、'),down=names(find.down),again=text=>button(text,()=>void seek(find.text),'line');
      // 没连上的地方有没有，这次不知道，不说成没有。
      if(down&&find.books.length)box.append(el('small',down+'这次没连上，可能不全。','muted'));
      else if(down)box.append(el('p',find.down.length===all.length?'三处这次都没连上，还不知道有没有这本。':
        down+'这次没连上，那边有没有还不知道。'+names(all.filter(name=>!find.down.includes(name)))+'里没有。','muted'),again('再试一次'));
      if(!find.waiting&&!find.books.length&&!find.down.includes('drive'))box.append(el('small','云盘里的 PDF 和 TXT 没有找。','muted'));
      if(stale(find)&&find.books.some(canSave))box.append(el('p','这是几天前找的，要存的话再找一次。','muted'),again('再找一次'));
      return box;
    }));
  }
  function open(text=''){
    const form=el('form');
    form.onsubmit=event=>{event.preventDefault();find(input.value);};
    const go=el('button','去找','primary');
    go.type='submit';
    form.append(input,go);
    input.value=text||last?.text||'';
    if(!busy&&!unsure)say('');
    ui.panel('小书童找书',el('p','在你自己的云盘、维基文库和古登堡计划里找，后两个都是公版书。找到后你点了才存，不花钱。','muted'),form,state,list);
    until=Date.now()+10*60000;
    void load().then(()=>{if(text)find(text,true);});
  }
  ui.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  window.addEventListener('online',()=>{if(unsure)void load();},{signal:ui.signal});
  return {open};
}
