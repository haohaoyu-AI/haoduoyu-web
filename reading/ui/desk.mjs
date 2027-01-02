import {cat} from './cat.mjs';
import {shortTitle} from './short-title.mjs';
import {button,el} from './common.mjs';
import {readerRequest} from './chat.mjs';
import {category} from './shelf.mjs';

const names={noteDetails:'查看这条',bookDetails:'查看章节笔记',journalDetails:'查看当天详情',refresh:'查看近况',pause:'暂停自动阅读',resume:'恢复自动阅读',update:'立即更新',priority:'优先读',read:'立即读',pauseBook:'暂停这本',resumeBook:'恢复这本',reread:'重读',backfill:'补读',forbid:'禁止读这篇',settings:'保存安排'};
const status={paused:'已暂停',running:'正在工作',idle:'空闲',failed:'执行失败',pending:'待处理',read:'已读',organized:'仅整理',unknown:'无法确认',unread:'未读',forbidden:'禁读',waiting:'等待读取',partial:'已读部分',complete:'已读完'};
const results={pending:'处理中',unknown:'未完成',paused:'已暂停',resumed:'已恢复',applied:'已生效',registered:'已登记',queued:'等待调度',running:'处理中',partial:'部分完成',failed:'执行失败'};
function result(item){
  const text=item.state==='complete'?(item.action==='backfill'?'已读完':'处理完成'):results[item.state]||'已处理';
  return label(names,item.action)+' · '+text+(item.duplicate?'（沿用原任务）':'')+(item.why?' · '+label(reasons,item.why):'');
}
const reasons={'等待调度':'等待调度','日记版本未核实':'日记版本未核实','上次更新未完成':'上次更新未完成',invalid:'参数不适用',paused:'已暂停',disabled:'未开启或未授权',missing:'找不到资料',busy:'正在处理其他任务',failed:'处理失败',quota:'额度不足','cli-quota':'模型额度不足','cli-login':'模型需要重新登录'};
const label=(map,k)=>Object.hasOwn(map,k)?map[k]:'未知';
const date=t=>Number.isFinite(new Date(t).getTime())&&t?new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'';
const today=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
const line=(text,style='muted')=>el('p',text,style);
const group=()=>el('div',null,'desk-row');
const field=(name,type,value)=>{
  const box=el('label',name),input=el('input');
  input.type=type;
  if(type==='checkbox')input.checked=value;
  else input.value=value;
  box.append(input);
  return {box,input};
};
function list(parent,items,title){
  if(title)parent.append(el('strong',title));
  for(const s of items||[])if(typeof s==='string')parent.append(line(s,''));
  if(!items?.length)parent.append(line('暂无记录'));
}

/** 拆分书桌三块：当前在读、已读完（折叠）、接下来读队列（可排序）。 */
export function planDeskBooks(shelf=[],current=null,study={},savedQueue=[]){
  const active=current||shelf.find(b=>category(b)==='在读')||shelf[0]||null;
  const isDone=b=>study?.[b.id]?.state==='read'||study?.[b.id]?.state==='complete'||category(b)==='读完';
  const finished=shelf.filter(b=>b.id!==active?.id&&isDone(b));
  const pool=shelf.filter(b=>b.id!==active?.id&&!isDone(b));
  const byId=new Map(pool.map(b=>[b.id,b]));
  const ordered=[];
  for(const id of Array.isArray(savedQueue)?savedQueue:[]){
    if(byId.has(id)){ordered.push(byId.get(id));byId.delete(id);}
  }
  for(const b of byId.values())ordered.push(b);
  return {active,finished,queue:ordered};
}

export function openDesk({ui,mind,shelf,current,ask,check,chapter,preferences}){
  const dialog=ui.$('panel'),root=el('section',null,'reader-desk'),head=group(),tabs=group(),body=el('div'),message=line('');
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,ui.signal]);
  const active=()=>!signal.aborted&&dialog.open&&root.isConnected;
  const books=new Map(shelf.map(b=>[b.id,b.title]));
  const bookName=id=>books.get(id)||'书名未知';
  let tab='书桌',month=today().slice(0,7),data={},snap={},busy=false,detail;
  let queueOrder=Array.isArray(preferences?.get?.('deskQueue'))?[...preferences.get('deskQueue')]:[];
  let detailTimer,view=0;
  function clearDetail(){
    view++;
    clearTimeout(detailTimer);
    detail=null;
  }
  function conceal(){
    const redraw=!!detail;
    clearDetail();
    if(redraw&&active())draw();
  }
  dialog.addEventListener('close',()=>{clearDetail();controller.abort();},{once:true});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)conceal();},{signal});
  message.setAttribute('role','status');
  head.append(button('问小书童',()=>{dialog.close();ask();},'line'));
  root.append(head,tabs,message,body);
  ui.panel('小书童的书桌',root);
  const icon=el('span',null,'desk-cat');
  icon.innerHTML=cat('sit');
  ui.$('panel-title').prepend(icon);

  const request=(path,body)=>readerRequest(signal,data.grant,path,body);
  async function load(action,args={}){
    if(busy||!active())return;
    conceal();
    const issued=view;
    busy=true;
    let ticket;
    try{
      if(await check(signal)!==true||!active())throw Error();
      if(!action){
        data=await request('?desk=1');
        if(data.available&&data.receipt?.state!=='pending')action='refresh';
      }
      if(action&&active()){
        const id=crypto.randomUUID();
        ticket=await request('/desk',{base:data.base,id,action,...args});
        data={...data,base:id,receipt:{action,state:'pending',at:Date.now()},snapshot:null};
      }
      for(const wait of [600,1300,2400,4000,6000]){
        if(data.receipt?.state!=='pending'||!active())break;
        await new Promise(resolve=>setTimeout(resolve,wait));
        if(!active())return;
        data=await request('?desk=1'+(ticket?'&receipt='+ticket.id:''));
      }
      if(!active())return;
      if(issued===view&&!document.hidden&&ticket?.secret&&data.base===ticket.id&&data.receipt?.state==='done'){
        try{
          const result=await request('/desk',{action:'claim',id:ticket.id,secret:ticket.secret});
          if(active()&&issued===view&&!document.hidden){
            detail=result.details;
            detailTimer=setTimeout(conceal,30000);
          }
        }catch{/* 旧资料、已领取或已撤权，不保留正文 */}
      }
      snap=data.snapshot||{};
      message.textContent=data.receipt?.state==='failed'?'未执行 · '+label(reasons,data.receipt.why):'';
      if(data.receipt?.state!=='pending'&&tab!=='书桌'&&action&&data.base===ticket?.id&&data.activity?.[0]?.action===action)message.textContent=result(data.activity[0]);
    }catch(e){
      data={};snap={};
      message.textContent=e.code==='CHAT_DEVICE'?'请先开通这台设备的鱼搭子聊天。':'';
    }finally{
      busy=false;
      if(active())draw();
    }
  }
  function control(row,action,args={},title=names[action]){
    if(!snap.actions?.includes(action))return;
    row.append(button(title,()=>{
      if(busy)return;
      const values=typeof args==='function'?args():args;
      if(!values)return;
      const target=values.book?'《'+bookName(values.book)+'》':values.from?values.from+' 至 '+values.to:'';
      if(['read','reread','update','backfill','forbid','settings'].includes(action)&&
        !confirm('确定'+title+target+'？'+(['read','reread','update','backfill'].includes(action)?'可能使用订阅额度。':'')))return;
      void load(action,values);
    },'line'));
  }
  function moveQueue(ids,index,delta){
    const target=index+delta;
    if(target<0||target>=ids.length)return;
    const next=[...ids];
    [next[index],next[target]]=[next[target],next[index]];
    queueOrder=next;
    draw();
    if(preferences?.save)void preferences.save([['deskQueue',next]]).catch(()=>{});
    if(target===0&&snap.actions?.includes('priority')&&/^local-[a-f0-9]{64}$/.test(next[0])){
      void load('priority',{book:next[0]});
    }
  }
  function overview(){
    const {active:heroBook,finished,queue}=planDeskBooks(shelf,current,data.study,queueOrder);
    if(heroBook){
      const card=el('section',null,'desk-book desk-hero'),info=el('div'),title=shortTitle(heroBook.title);
      const study=data.study?.[heroBook.id],n=chapter(heroBook.id);
      const valid=Number.isInteger(study?.total)&&study.total>0&&Number.isInteger(study.read)&&study.read>=0&&study.read<=study.total;
      const pct=valid?Math.round(100*study.read/study.total):Math.round(heroBook.now?.progress||0);
      const spine=el('span');
      const letters=Array.from(title.replace(/\s+/gu,''));
      const lettering=el('b');
      for(const ch of letters.length>6?[...letters.slice(0,5),'…']:letters)lettering.append(el('span',ch));
      spine.append(lettering);
      spine.setAttribute('aria-hidden','true');
      info.append(el('small','正在读'),el('strong',title));
      const meterRow=el('div',null,'desk-meter-row');
      const meter=el('progress');
      meter.max=100;meter.value=pct;
      meter.setAttribute('aria-label','阅读进度');
      meterRow.append(meter,el('span',pct+'%','desk-count'));
      info.append(meterRow);
      if(valid)info.append(line('小书童预读 '+study.read+' / '+study.total+' 节','muted'));
      else if(heroBook.now?.at&&Number.isInteger(n)&&n>=0)info.append(line('读到第 '+(n+1)+' 节','muted'));
      card.append(spine,info);
      body.append(card);
    }

    // 折叠已读完
    const doneBox=el('details',null,'desk-finished');
    const doneSummary=el('summary');
    doneSummary.append(el('b','已读完'),el('small',finished.length+' 本','desk-count'));
    doneBox.append(doneSummary);
    if(finished.length){
      const doneList=el('div',null,'desk-done-list');
      for(const b of finished){
        const item=el('div',null,'desk-done-item');
        item.append(el('strong',shortTitle(b.title)),el('small',b.author||''));
        doneList.append(item);
      }
      doneBox.append(doneList);
    }else{
      doneBox.append(line('还没有读完的书'));
    }
    body.append(doneBox);

    // 接下来读（阅读队列排序）
    const queueBox=el('section',null,'desk-queue');
    queueBox.append(el('h3','接下来读'));
    const shownQueue=queue.slice(0,6);
    const ids=queue.map(b=>b.id);
    if(shownQueue.length){
      shownQueue.forEach((b,idx)=>{
        const row=el('div',null,'desk-queue-item');
        const info=el('div',null,'desk-queue-info');
        info.append(el('b',shortTitle(b.title)),el('small',b.author||''));
        const actions=el('div',null,'desk-queue-actions');
        if(idx>0)actions.append(button('↑ 上移',()=>moveQueue(ids,idx,-1),'desk-move'));
        if(idx<shownQueue.length-1)actions.append(button('↓ 下移',()=>moveQueue(ids,idx,1),'desk-move'));
        row.append(info,actions);
        queueBox.append(row);
      });
    }else{
      queueBox.append(line('暂无待读书目'));
    }
    body.append(queueBox);

    // 性格与记忆 & 阅读安排
    const links=el('div',null,'desk-links');
    links.append(
      button('性格与记忆',()=>{clearDetail();mind.manage({bookId:''});},'desk-link-row'),
      button('阅读安排',()=>{clearDetail();tab='安排';draw();},'desk-link-row')
    );
    body.append(links);
  }
  function library(){
    const search=field('查找书籍','search',''),results=el('div');
    function show(){
      results.replaceChildren();
      for(const [id,title] of books){
        if(!title.includes(search.input.value.trim()))continue;
        const study=data.study?.[id],item=snap.books?.[id],details=el('details'),row=group();
        const progress=study?.total?' · '+study.read+'/'+study.total+' 章':'';
        details.append(el('summary',title+' · '+label(status,study?.state)+progress+(item?.paused?' · 已暂停':'')+(item?.priority?' · 优先':'')));
        if(item?.notes?.length)list(details,item.notes,'整理进度');
        const n=chapter(id);
        if(n>0&&snap.actions?.includes('bookDetails'))control(row,'bookDetails',{book:id,chapter:n});
        else details.append(line('暂无可查看的章节笔记'));
        if(detail?.book===id){details.open=true;list(details,detail.notes,'已读章笔记');list(details,detail.ideas,'书童的认识');}
        if(/^local-[a-f0-9]{64}$/.test(id))for(const k of ['priority','read',item?.paused?'resumeBook':'pauseBook','reread'])control(row,k,{book:id});
        details.append(row.childElementCount?row:line('这本书暂未接通阅读安排'));
        results.append(details);
      }
      if(!results.childElementCount)results.append(line('没有找到书'));
    }
    search.input.oninput=show;
    body.append(search.box,results);show();
  }
  function calendar(){
    const choose=field('月份','month',month),grid=el('div',null,'desk-days'),day=el('div');
    choose.input.onchange=()=>{if(choose.input.value){month=choose.input.value;draw();}};
    const [y,m]=month.split('-').map(Number);
    for(const letter of '一二三四五六日')grid.append(el('small',letter));
    for(let i=0;i<(new Date(y,m-1,1).getDay()+6)%7;i++)grid.append(el('span'));
    for(let i=1;i<=new Date(y,m,0).getDate();i++){
      const date=month+'-'+String(i).padStart(2,'0'),entries=(snap.diary||[]).filter(x=>x.date===date);
      const cell=button(i,()=>{
        day.replaceChildren(el('strong',date));
        if(!entries.length)day.append(line('状态未知'));
        entries.forEach((item,n)=>{
          const row=group();
          row.append(el('span','第 '+(n+1)+' 篇 · '+label(status,item.state)));
          if(item.state!=='forbidden'&&item.id)control(row,'forbid',{entry:item.id});
          day.append(row);
        });
      });
      cell.append(el('small',entries.length===1?label(status,entries[0].state):entries.length?entries.length+'篇':'未知'));
      grid.append(cell);
    }
    body.append(choose.box,grid,day);
    if(!snap.actions?.includes('backfill'))return body.append(line('尚未接通补读'));
    const start=field('从','date',month+'-01'),end=field('到','date',month+'-01'),row=group();
    row.append(start.box,end.box);
    control(row,'backfill',()=>{
      const from=start.input.value,to=end.input.value;
      if(!from||!to||from>to||to>=today()||Date.parse(to)-Date.parse(from)>30*86400000)return ui.notify('请选择截至昨天、最多 31 天的范围');
      return {from,to};
    });
    body.append(el('h3','补读日记'),row);
  }
  function history(){
    const journal=tab==='学习日记',items=[...(journal?snap.journal||[]:snap.notes||[])];
    if(!items.length)body.append(line('暂无记录'));
    if(!journal&&items.length)body.append(line('点一条查看原文片段和关联记忆。30 秒后自动收起。'));
    const stamp=x=>x.created_at||x.date||'';
    for(const item of items.sort((a,b)=>stamp(b).localeCompare(stamp(a)))){
      if(!journal){
        const row=el('div',null,'desk-note');
        const opened=detail?.entry===item.id&&detail.version===item.version;
        const heading=date(item.created_at)+' · '+(item.category==='life'?'生活':'工作')+' · '+label(status,item.state);
        if(item.state==='unknown')row.append(line(heading));
        else if(snap.actions?.includes('noteDetails')){
          const pick=button(heading,()=>opened?conceal():load('noteDetails',{entry:item.id,version:item.version}),'line');
          pick.setAttribute('aria-expanded',String(opened));
          row.append(pick);
        }else row.append(line(heading),line('单条详情暂未接通'));
        if(opened){
          row.append(el('strong','碎碎念片段'),line(detail.preview||'无法确认',''));
          if(item.journalDate)row.append(line('学习日期 · '+item.journalDate));
          list(row,detail.ideas,'关联记忆');
          if(detail.questions?.length)list(row,detail.questions,'想和你聊');
        }
        body.append(row);
        continue;
      }
      const row=el('details');
      row.append(el('summary',item.date));
      const full=detail?.date===item.date?detail:null;
      if(full)row.open=true;
      list(row,full?.read||item.read,'读过');
      if(full){list(row,full.ideas,'新的认识');list(row,full.questions,'想和你聊');}
      else {
        list(row,item.ideas,'整理进度');
        control(row,'journalDetails',{entry:item.date});
        if(!snap.actions?.includes('journalDetails'))row.append(line('具体认识和问题未知'));
      }
      body.append(row);
    }
  }
  function settings(){
    const s=snap.settings;
    const ctrlRow=group();
    control(ctrlRow,snap.state==='paused'?'resume':'pause');
    control(ctrlRow,'update');
    if(ctrlRow.childElementCount)body.append(ctrlRow);
    if(s&&snap.actions?.includes('settings')){
      const form=el('form'),flags={};
      for(const [key,title] of [['books','自动读书'],['diary','自动读日记'],['notes','自动读碎碎念']]){
        const f=field(title,'checkbox',s[key]);flags[key]=f.input;form.append(f.box);
      }
      const time=field('每日阅读（北京）','time',s.time),amount=field('每天最多读多少字','number',s.amount);
      time.input.max='21:59';amount.input.min=24000;amount.input.max=1200000;
      time.input.required=amount.input.required=true;
      const model=el('select'),modelLabel=el('label','整理模型');
      model.append(new Option('Codex · Astra','cli-astra'),new Option('Codex · Sol','cli-sol'));
      model.value=s.model;model.required=true;modelLabel.append(model);
      form.append(time.box,amount.box,modelLabel);
      form.onsubmit=e=>e.preventDefault();
      control(form,'settings',()=>form.reportValidity()?{settings:{books:flags.books.checked,diary:flags.diary.checked,notes:flags.notes.checked,
        amount:amount.input.valueAsNumber,time:time.input.value,model:model.value}}:null);
      body.append(form,line('当日补读 22:00。自动阅读受已有授权限制。'));
    }else body.append(line('每日阅读 08:30 · 当日补读 22:00（接入书童后可调整）。'));
    body.append(el('h3','书房与鱼搭子'));
    if(preferences.synced('deskControls')){
      const key='deskControls',initial=preferences.get(key)??{web:true,guide:true},stamp=preferences.stamp(key);
      const web=field('允许逐次确认后联网','checkbox',initial.web),guide=field('允许随文陪读和逐句翻译','checkbox',initial.guide);
      const save=button('保存开关',async()=>{
        if(!confirm('将这两个开关同步到账号？'))return;
        save.disabled=true;
        try{
          if(await check(signal)!==true||!active()||stamp!==preferences.stamp(key))throw Error();
          const value={web:web.input.checked,guide:guide.input.checked};
          await preferences.save([[key,value]]);
          await preferences.refresh();
          const current=preferences.get(key);
          ui.notify(preferences.synced(key)&&current?.web===value.web&&current.guide===value.guide?'已同步到账号':'保存未生效');
        }catch{ui.notify('保存未生效');}
        if(active())draw();
      },'line');
      body.append(web.box,guide.box,save,line('关闭不改变各本书的陪读模式。联网仍需每次确认公开检索词。'));
    }else body.append(line('联网和陪读开关暂未同步。'));
  }
  function draw(){
    tabs.replaceChildren();body.replaceChildren();
    for(const [name,render] of Object.entries({'书桌':overview,'书籍':library,'日记':calendar,'碎碎念':history,'学习日记':history,'安排':settings})){
      const pick=button(name,()=>{clearDetail();tab=name;draw();});
      pick.setAttribute('aria-pressed',String(name===tab));tabs.append(pick);
      if(name===tab)render();
    }
    message.hidden=!message.textContent;
  }
  dialog.addEventListener('close',()=>{root.replaceChildren();detail=null;},{once:true});
  draw();void load();
}
