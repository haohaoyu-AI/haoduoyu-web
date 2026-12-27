// 保存原话仍由原编辑器负责。只有本人主动确认的关联才会写入。
import {state,runtime} from './core/state.mjs';
import {beginModalRequests} from './core/requests.mjs';
import {bjtDate} from './core/format.mjs';
import {openModal,closeModal} from './ui/modal.mjs';
import {closePopover} from './ui/popover.mjs';
import {toast} from './ui/toast.mjs';
import {navigate} from './controller.mjs';
import {notesIdentityNow,refreshNoteAfterOrganize} from './daily-notes-controller.mjs';
import {reloadIdeas} from './pages/ideas.mjs';
import {registerNoteWorkflow,adviceForNote,quietNoteAdvice} from './pages/note-suggest.mjs';
import {draftBuddyExcerpt} from './pages/fish-buddy-chat.mjs';
import {BUDDY_CHAT_TEXT_MAX} from './fish-buddy-chat.mjs';
import {noteRecordingCopies} from './recording-copy.mjs';
import {installNoteOpener,noteScope,organizeSource,workspaceCall,validNoteId} from './note-workspace-api.mjs';
import {advisedTask,splitNote,notePart,sketchPlan,selectedWords,nextIdeaAction} from './core/note-segments.mjs';
import {quoteWithMark,workspaceHtml,rowsHtml,pieceOptions,pieceHtml,shelfRows,shelfFrame} from './note-workspace-view.mjs';
import {invalidate,observeNotes,mountTasks,toggleTask,expandTasks} from './note-workspace-index.mjs';

const alertOf=(err,fallback='暂时无法读取，请重试。')=>err?.name==='AbortError'?'':err?.message||fallback;
const ctxLive=m=>m.root.isConnected&&m.scope===noteScope()&&m.serial===runtime.modalRequestVersion;
const by=(parent,sel)=>parent.querySelector(sel);
const norm=text=>String(text||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
const matchesTask=(p,t)=>!t.changed&&norm(p.text)===norm(t.text)&&(p.date||null)===(t.date||null)&&
  (t.start===undefined||p.start===t.start&&p.end===t.end);
const checked=m=>m.parts.filter(p=>p.checked);
const pickedLabels=m=>[...m.root.querySelectorAll('[data-nw-label]:checked')].map(el=>el.value);
const selectionMsg='原文刚有变化，请重新打开再选。';

async function afterLink(id,result,session,identity) {
  if(noteScope()!==session)return;
  invalidate();
  if(result.labels.length)await refreshNoteAfterOrganize(id,identity).catch(()=>false);
  if(noteScope()!==session)return;
  if(state.page==='ideas')void reloadIdeas().catch(()=>{});
}
async function linkAdvice(id,session,original,todos){
  const identity=notesIdentityNow();
  const {note}=await workspaceCall({note:id},null,{scope:session});
  if(note.text.trim()!==original)throw Error(selectionMsg);
  const parts=splitNote(note.text,note.date);
  const choices=todos.map(t=>advisedTask(note,parts,t,bjtDate()));
  const result=await workspaceCall(null,{id,version:note.version,request_id:crypto.randomUUID(),choices},{scope:session});
  await afterLink(id,result,session,identity);
  return result;
}
function showPoint(m,part){
  const area=by(m.root,'.nw-source');
  area.open=true;
  const content=by(area,'.nw-original');
  by(area,'.nw-changed').hidden=!part?.changed;
  content.innerHTML=quoteWithMark(m.data.note,part);
  const mark=by(area,'mark')||content;
  mark.scrollIntoView({block:'center'});
  content.focus({preventScroll:true});
}
function signal(m,text){
  const target=by(m.root,'.form-message');
  if(!target)return;
  target.textContent=text;
  if(text)target.scrollIntoView({block:'nearest'});
}
function update(m){
  const count=checked(m).length,labels=pickedLabels(m).length;
  const accept=by(m.root,'[data-nw-apply]');
  accept.disabled=m.busy||!(count+labels);
  accept.textContent=m.busy?'正在保存…':count+labels?'保存所选 · '+(count+labels):'保存所选';
  by(m.root,'[data-nw-preview]').disabled=m.busy||!count;
  by(m.root,'[data-nw-more]').hidden=m.visible>=m.parts.length;
  for(const el of m.root.querySelectorAll('[data-nw-row]')){
    el.classList.toggle('nw-chosen',Boolean(m.parts[Number(el.dataset.nwRow)]?.checked));
  }
}
function kindOptions(m,index){
  const p=m.parts[index];
  by(m.root,'[data-nw-row="'+index+'"] .nw-edit').innerHTML=pieceOptions(index,p,m.pool,m.today);
}
function noteChange(m,target){
  const row=target.closest('[data-nw-row]');
  if(!row){update(m);return;}
  const index=Number(row.dataset.nwRow),part=m.parts[index];
  if(!part)return;
  const ds=target.dataset;
  if('nwCheck' in ds)part.checked=target.checked;
  if('nwKind' in ds&&part.kind!==target.value){
    part.kind=target.value;
    part.checked=Boolean(part.kind);
    by(row,'[data-nw-check]').checked=part.checked;
    kindOptions(m,index);
  }
  if('nwText' in ds)part.text=target.value;
  if('nwTarget' in ds)part.target=target.value;
  if('nwDay' in ds)part.date=target.value;
  if('nwWhen' in ds){
    const value=target.value,input=by(row,'[data-nw-day]');
    input.hidden=value!=='date';
    if(value===part.defaultSchedule?.key)Object.assign(part,part.defaultSchedule.spec);
    else {
      part.date=input.hidden?null:input.value;
      part.period=value&&value!=='date'?value:null;
      part.recurrence=null;part.due_date=null;
    }
  }
  update(m);
}
function copyRow(m,part){
  if(m.parts.length>=5000)throw Error('片段过多，请分次整理。');
  const next={...part,source:m.data.note.id,kind:'',checked:false,ai:false,existing:false,referenced:false};
  m.parts.splice(m.visible,0,next);
  const index=m.visible++;
  by(m.root,'.nw-pieces').insertAdjacentHTML('beforeend',pieceHtml(next,index,m));
  const row=by(m.root,'[data-nw-row="'+index+'"]');
  row.scrollIntoView({block:'center'});by(row,'[data-nw-kind]').focus({preventScroll:true});
  update(m);
}
function customRange(m){
  const text=m.data.note.text,box=by(m.root,'.nw-custom textarea');
  // Textareas collapse CRLF to LF. Keep original UTF-16 offsets, including emoji.
  const offset=n=>{
    if(!text.includes('\r\n'))return n;
    let i=0;
    while(n-->0&&i<text.length){if(text[i]==='\r'&&text[i+1]==='\n')i++;i++;}
    return i;
  };
  const part=notePart(text,offset(box.selectionStart),offset(box.selectionEnd),m.data.note.date);
  if(!part)throw Error('请在原文里选中要用的那一句。');
  by(m.root,'.nw-custom').hidden=true;
  copyRow(m,part);
}
function modelFor(data,options,session) {
  const {note,references,tasks}=data,today=bjtDate(),advice=adviceForNote(note),mode=options.mode;
  const point=references.find(r=>r.id===options.point)||(options.todo?tasks.find(t=>t.original===options.todo):null);
  const parts=sketchPlan(note,advice,today);
  if(mode==='todo'||mode==='next'||mode==='idea'){
    const kind=mode==='idea'?'idea':'todo';
    const hit=point&&!point.changed&&notePart(note.text,point.start,point.end,note.date,kind);
    const proposed=parts.filter(p=>p.kind===kind&&!tasks.some(t=>matchesTask(p,t)));
    if(hit||!proposed.length||mode==='next'){
      const match=hit||parts.find(p=>p.kind==='idea')||parts[0]||notePart(note.text,0,note.text.length,note.date,kind);
      if(match){
        const next=mode==='next'||(mode==='todo'&&Boolean(hit)&&!proposed.length);
        if(!next&&parts.includes(match))Object.assign(match,{kind,checked:true});
        else parts.unshift({...match,kind,checked:true,...(next?
          {...nextIdeaAction(match,advice,tasks),date:null,period:null,recurrence:null,due_date:null}:{})});
      }
    }else if(proposed.length===1)proposed[0].checked=true;
    parts.sort((a,b)=>Number(b.kind===kind)-Number(a.kind===kind));
  }
  for(const p of parts){
    p.source=note.id;
    if(p.recurrence||p.due_date){
      const {period,recurrence,due_date}=p;
      p.defaultSchedule={key:recurrence||due_date,spec:{date:null,period,recurrence,due_date}};
    }
    p.existing=p.kind==='todo'&&tasks.some(t=>matchesTask(p,t));
    p.referenced=references.some(r=>!r.changed&&r.start===p.start&&r.end===p.end&&r.kind===p.kind);
    if(p.existing||p.referenced)p.checked=false;
  }
  return {data,parts,point,mode,scope:session,today,advice,identity:notesIdentityNow(),visible:Math.min(6,parts.length)};
}

function toChoice(p) {
  const {kind,start,end}=p;
  if(!kind)throw Error('请给勾选的每一段选一个去向。');
  if(kind==='todo'){
    if(!p.text.trim())throw Error('请补上待办内容。');
    if(p.date==='')throw Error('请选好执行日期，或改成待安排。');
    return {start,end,kind,text:p.text.trim(),date:p.date||null,
      period:p.period||null,recurrence:p.recurrence||null,due_date:p.due_date||null};
  }
  return {start,end,kind,...(kind==='idea'&&p.target?{idea:p.target}:{})};
}
async function saveSelection(m){
  const {id,version}=m.data.note,choices=checked(m).map(toChoice),labels=pickedLabels(m);
  if(m.busy||!choices.length&&!labels.length)return;
  const payload={id,version,choices,labels};
  const signature=JSON.stringify(payload);
  if(m.signature!==signature){m.signature=signature;m.request=crypto.randomUUID();}
  m.busy=true;update(m);
  const controls=[...m.root.querySelectorAll('input,select,button:not([disabled])')].filter(el=>!el.disabled);
  for(const c of controls)c.disabled=true;
  try{
    const result=await workspaceCall(null,{...payload,request_id:m.request},{scope:m.scope});
    if(!ctxLive(m))return;
    const counts=[result.tasks.length&&'待办 '+result.tasks.length,result.refs.length&&'引用 '+result.refs.length,
      result.labels.length&&'标签 '+result.labels.length,result.skipped&&'已跳过重复 '+result.skipped].filter(Boolean);
    closeModal();
    toast(counts.join(' · ')||'已保留原有的关联');
    quietNoteAdvice(id);
    await afterLink(id,result,m.scope,m.identity);
  }finally{
    m.busy=false;
    if(ctxLive(m)){for(const c of controls)c.disabled=false;update(m);}
  }
}
async function loadTargets(m,button){
  if(m.pool||m.loading)return;
  m.loading=true;
  button.disabled=true;
  try{
    const {items}=await workspaceCall({pool:'1'},null,{scope:m.scope,context:m.context});
    if(!ctxLive(m))return;
    m.pool=items.filter(i=>i.id!==m.data.note.id);
    for(let i=0;i<m.visible;i++)if(m.parts[i].kind==='idea')kindOptions(m,i);
    if(!m.pool.length)signal(m,'还没有其他想法。可以先把这一句放进想法池。');
  }finally{button.disabled=false;m.loading=false;}
}
function preview(m,show) {
  const panel=by(m.root,'.nw-preview');
  if(show) {
    m.words=selectedWords(m.data.note,checked(m));
    if(m.words.length>BUDDY_CHAT_TEXT_MAX)throw Error('这次原话超过 '+BUDDY_CHAT_TEXT_MAX+' 字，请少选一些。');
    by(panel,'.nw-say').textContent=m.words;
  }else{
    m.words='';by(panel,'.nw-say').textContent='';
  }
  m.root.classList.toggle('nw-previewing',show);panel.hidden=!show;
  if(show)by(panel,'[data-nw-back]').focus();
  else by(m.root,'[data-nw-preview]').focus();
}
async function toBuddy(m,who) {
  if(m.busy||!m.words||!['aya','erha'].includes(who))return;
  m.busy=true;
  try{
    const {note}=await workspaceCall({note:m.data.note.id},null,{scope:m.scope,context:m.context});
    if(!ctxLive(m))return;
    if(note.version!==m.data.note.version||selectedWords(note,checked(m))!==m.words)throw Error(selectionMsg);
    const words=m.words;
    if(by(m.root,'.nw-say').textContent!==words||by(m.root,'.nw-preview').hidden)return;
    await navigate('buddy',undefined,true);
    const active=()=>noteScope()===m.scope&&state.page==='buddy';
    if(!active())throw Error('未能打开鱼搭子，原话保留在碎碎念。');
    await draftBuddyExcerpt(who,words,active);
    if(active())toast('已放进'+(who==='aya'?'阿雅':'二哈')+'的草稿，还没有发送。');
  }catch(error){
    if(noteScope()!==m.scope)return;
    if(ctxLive(m)){preview(m,false);signal(m,alertOf(error));}
    else if(alertOf(error))toast(alertOf(error),true);
  }finally{m.busy=false;}
}
async function sheetClick(m,target) {
  if(m.busy)return;
  const ds=target.dataset;
  signal(m,'');
  if('nwMore' in ds){
    const from=m.visible;
    m.visible=Math.min(m.parts.length,from+8);
    by(m.root,'.nw-pieces').insertAdjacentHTML('beforeend',rowsHtml(m,from));
    update(m);return;
  }
  if('nwShow' in ds)return showPoint(m,m.parts[Number(ds.nwShow)]);
  if('nwRef' in ds)return showPoint(m,m.data.references.find(r=>r.id===ds.nwRef));
  if('nwSelect' in ds){
    const panel=by(m.root,'.nw-custom'),area=by(panel,'textarea');
    panel.hidden=!panel.hidden;
    if(!panel.hidden){area.value=m.data.note.text;area.focus();area.scrollIntoView({block:'nearest'});}
    return;
  }
  if('nwDuplicate' in ds)return copyRow(m,m.parts[Number(ds.nwDuplicate)]);
  if('nwRange' in ds)return customRange(m);
  if('nwIdeas' in ds)return loadTargets(m,target);
  if('nwApply' in ds)return saveSelection(m);
  if('nwPreview' in ds)return preview(m,true);
  if('nwBack' in ds)return preview(m,false);
  if('nwShare' in ds)return toBuddy(m,ds.nwShare);
  if('nwRecording' in ds){
    const module=await import('./recording-library.mjs');
    if(!ctxLive(m)||!m.data.note.recordings?.includes(ds.nwRecording))return;
    closeModal();
    try{await module.openNoteRecording(ds.nwRecording);}
    catch(error){if(m.scope===noteScope())toast(alertOf(error,'暂时无法打开录音库。'),true);}
  }
}
async function openSource(id,options) {
  const session=noteScope();
  if(!session)return;
  closePopover();
  openModal('整理碎碎念','<div class="nw-sheet hdy-wait" role="status">正在核对原文和关联…</div>');
  const serial=runtime.modalRequestVersion,context=beginModalRequests();
  const body=by(document,'#overlay .modal-body');
  if(!body)return;
  const live=()=>serial===runtime.modalRequestVersion&&session===noteScope()&&body.isConnected;
  try{
    const data=await workspaceCall({note:id},null,{scope:session,context});
    if(!live())return;
    const m=Object.assign(modelFor(data,options,session),{serial,context});
    body.innerHTML=workspaceHtml(m);m.root=body.firstElementChild;
    const own=by(document,'#overlay .modal');
    own?.classList.add('nw-modal');
    noteRecordingCopies(by(m.root,'.nw-copies'),{id,recordingCopies:data.note.recording_copies},false);
    mountTasks(by(m.root,'.nw-task-list')||m.root,id,data.tasks,session,m);
    m.root.addEventListener('input',event=>{
      if(ctxLive(m)&&event.target.matches('input,select'))noteChange(m,event.target);
    });
    m.root.addEventListener('change',event=>{
      if(ctxLive(m)&&event.target.matches('input,select'))noteChange(m,event.target);
    });
    m.root.addEventListener('click',event=>{
      const button=event.target.closest('button');
      if(!button||!ctxLive(m))return;
      void sheetClick(m,button).catch(err=>{if(ctxLive(m))signal(m,alertOf(err));});
    });
    update(m);
    by(own,'.modal-head button')?.focus({preventScroll:true});
    if(m.point)requestAnimationFrame(()=>{if(ctxLive(m))showPoint(m,m.point);});
  }catch(error){
    if(live()){body.textContent=alertOf(error);body.setAttribute('role','alert');}
  }
}

async function shelfPage(m) {
  const list=by(m.root,'.nw-list'),more=by(m.root,'[data-nw-next]'),message=by(m.root,'.nw-state');
  if(m.busy)return;
  m.busy=true;more.disabled=true;
  message.textContent='正在读取…';
  try{
    const {items,next}=await workspaceCall({shelf:m.kind,...(m.before?{before:m.before}:{})},null,m);
    if(!ctxLive(m))return;
    list.insertAdjacentHTML('beforeend',shelfRows(items));
    message.textContent=list.firstChild?'':'还没有素材。打开一条碎碎念，点「整理」即可添加。';
    m.before=next;more.hidden=!next;
  }catch(error){
    if(ctxLive(m)){message.textContent=alertOf(error);more.textContent='重试';more.hidden=false;}
  }finally{
    m.busy=false;more.disabled=false;message.classList.remove('hdy-wait');
  }
}
function openShelf(kind) {
  if(!['diary','writing','book'].includes(kind)||!noteScope())return;
  openModal('我的素材',shelfFrame(kind));
  const root=by(document,'#overlay .nw-shelf');
  if(!root)return;
  const m={root,kind,serial:runtime.modalRequestVersion,context:beginModalRequests(),scope:noteScope()};
  by(root,'[data-nw-next]').onclick=()=>void shelfPage(m);
  void shelfPage(m);
}
// 习惯进度与普通待办分开请求。按实际呈现的目标行定位，不抢在进度返回之前报错。
function awaitHabit(id,active){
  const item=()=>by(document,'#tp-list-future-habits [data-habit="'+id+'"]');
  if(item()||!active())return Promise.resolve(item());
  return new Promise(resolve=>{
    const finish=()=>{observer.disconnect();clearTimeout(timeout);resolve(active()?item():null);};
    const observer=new MutationObserver(()=>{if(!active()||item())finish();});
    const timeout=setTimeout(finish,10000);
    observer.observe(document.body,{subtree:true,childList:true});
  });
}
async function visitHabit(button){
  const id=button.dataset.nwHabit,scope=noteScope();
  const active=()=>scope===noteScope()&&state.page==='todos';
  if(!scope||!validNoteId(id)||button.disabled)return;
  button.disabled=true;
  try{
    const {setTodoPanel}=await import('./pages/todos.mjs');
    if(!button.isConnected||scope!==noteScope())return;
    if(state.page!=='todos')await navigate('todos',undefined,true);
    else closeModal();
    if(!active())return;
    await setTodoPanel('future');
    if(!active()||state.todoPanel!=='future')return;
    const box=()=>by(document,'#tp-list-future-habits');
    await awaitHabit(id,()=>active()&&state.todoPanel==='future');
    if(!active()||state.todoPanel!=='future')return;
    if(box()?.hidden)by(document,'[data-tp="fold"][data-id="future-habits"]')?.click();
    const row=box()?.querySelector('[data-habit="'+id+'"]');
    if(!row){toast('习惯已有变化，请查看「未来待办」。',true);invalidate();return;}
    row.querySelector('[data-tp="log"]')?.focus({preventScroll:true});
    row.scrollIntoView({block:'center'});
  }catch(error){
    if(scope===noteScope())toast(alertOf(error,'暂时无法查看习惯。'),true);
  }finally{button.disabled=false;}
}
function onClick(event){
  const trigger=event.target.closest?.('button[data-nw-source],button[data-nw-progress],button[data-nw-toggle],button[data-nw-shelf],button[data-nw-habit]');
  if(!trigger||trigger.disabled||trigger.closest('.nw-book-sheet')||!noteScope())return;
  event.preventDefault();event.stopPropagation();
  const ds=trigger.dataset;
  if(ds.nwSource)organizeSource(ds.nwSource,{point:ds.nwPoint,todo:ds.nwTodo,mode:ds.nwMode||((ds.nwPoint||ds.nwTodo)?'original':'')});
  else if(ds.nwProgress)void expandTasks(trigger);
  else if(ds.nwHabit)void visitHabit(trigger);
  else if(ds.nwToggle)void toggleTask(trigger);
  else if(ds.nwShelf)openShelf(ds.nwShelf);
}
export function installNoteWorkspace(){
  if(typeof MutationObserver==="undefined"||!document.body)return;
  installNoteOpener((id,options)=>void openSource(id,options));
  registerNoteWorkflow({scope:noteScope,open:organizeSource,link:linkAdvice});
  document.addEventListener('click',onClick,true);
  observeNotes();
}
