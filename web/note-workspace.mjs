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
import {quoteWithMark,workspaceHtml,ideaOptions,shelfRows,shelfFrame} from './note-workspace-view.mjs';
import {invalidate,observeNotes,mountTasks,toggleTask,expandTasks} from './note-workspace-index.mjs';

const alertOf=(err,fallback='暂时无法读取，请重试。')=>err?.name==='AbortError'?'':err?.message||fallback;
const ctxLive=m=>m.root.isConnected&&m.scope===noteScope()&&m.serial===runtime.modalRequestVersion;
const by=(parent,sel)=>parent.querySelector(sel);
const norm=text=>String(text||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
const matchesTask=(p,t)=>!t.changed&&norm(p.text)===norm(t.text)&&(p.date||null)===(t.date||null)&&
  (t.start===undefined||p.start===t.start&&p.end===t.end);
const titles={todo:'转成待办',next:'添加下一步',idea:'放进想法池',excerpt:'摘录原话',tasks:'关联待办',refs:'原文与引用'};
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
// 只预填一件待办。优先使用点过的原句，保留它在原文中的位置，改写待办标题不会改原话。
export function taskDraft(data,options,point,advice,today){
  const {note,tasks}=data;
  const hit=point&&!point.changed&&Number.isSafeInteger(point.start)&&Number.isSafeInteger(point.end)&&
    notePart(note.text,point.start,point.end,note.date,'todo');
  const parts=sketchPlan(note,advice,today);
  const first=parts.find(p=>p.kind==='todo'&&!tasks.some(t=>matchesTask(p,t)||
    !t.changed&&t.start===p.start&&t.end===p.end));
  const full=notePart(note.text,0,note.text.length,note.date,'todo');
  const match=hit||first||parts.find(p=>p.kind==='idea')||(parts.length===1?parts[0]:full);
  if(!match)throw Error('这条记录没有文字。');
  const suggest=options.mode==='next'||(hit&&!first);
  if(suggest)return {...match,...nextIdeaAction(match,advice,tasks),date:null};
  const pending=match.period||match.recurrence||match.due_date||match.ai&&!match.date;
  return {...match,date:pending?null:match.date&&match.date>=today?match.date:today};
}
function modelFor(data,options,session){
  const {note,references,tasks}=data,{mode}=options;
  if(options.original!==undefined&&options.original!==note.text)throw Error(selectionMsg);
  const point=references.find(r=>r.id===options.point)||(options.todo?tasks.find(t=>t.original===options.todo||t.id===options.todo):null);
  const part=mode==='todo'||mode==='next'?taskDraft(data,options,point,adviceForNote(note),bjtDate()):null;
  return {data,point,mode,part,scope:session,identity:notesIdentityNow()};
}
function chosenExcerpt(m){
  const {text,date}=m.data.note,box=by(m.root,'[data-nw-excerpt]');
  // textarea 把换行转成 LF。写入仍使用原文的 UTF-16 位置。
  const offset=n=>{
    if(!text.includes('\r\n'))return n;
    let i=0;
    while(n-->0&&i<text.length){if(text[i]==='\r'&&text[i+1]==='\n')i++;i++;}
    return i;
  };
  const selected=box.selectionEnd>box.selectionStart;
  const part=notePart(text,selected?offset(box.selectionStart):0,selected?offset(box.selectionEnd):text.length,date);
  if(!part)throw Error('请选中要用的那句话。');
  return part;
}
function formChoice(m){
  if(m.part){
    const text=by(m.root,'[data-nw-text]').value.trim();
    if(!text)throw Error('请补上待办内容。');
    // 改写标题时保留原来的出处。只有明确改成另一句原话才重新定位。
    const {note}=m.data;
    const other=!m.point&&norm(text)!==norm(m.part.text)&&
      splitNote(note.text,note.date).filter(p=>norm(p.text)===norm(text)||norm(p.quote)===norm(text));
    const {start,end}=other?.length===1?other[0]:m.part;
    return {kind:'todo',text,date:by(m.root,'[data-nw-day]').value||null,start,end,period:null,recurrence:null,due_date:null};
  }
  const {start,end}=chosenExcerpt(m),kind=by(m.root,'[data-nw-kind]').value,target=by(m.root,'[data-nw-target]').value;
  return {start,end,kind,...(kind==='idea'&&target?{idea:target}:{})};
}
async function saveSelection(m){
  if(m.busy||m.loading||!ctxLive(m))return;
  const {id,version}=m.data.note,choice=formChoice(m);
  const payload={id,version,choices:[choice],labels:[]};
  const signature=JSON.stringify(payload);
  if(m.signature!==signature){m.signature=signature;m.request=crypto.randomUUID();}
  const controls=[...m.root.querySelectorAll('input,textarea,select,button')].filter(el=>!el.disabled);
  const button=by(m.root,'[data-nw-apply]'),title=button.textContent;
  m.busy=true;signal(m,'');
  for(const c of controls)c.disabled=true;
  button.textContent='正在保存…';
  try{
    const result=await workspaceCall(null,{...payload,request_id:m.request},{scope:m.scope});
    if(!ctxLive(m))return;
    closeModal();
    toast(result.skipped?'已有相同关联':choice.kind==='todo'?'已添加待办，已关联原话':choice.kind==='idea'?'已放进想法池':'已保存摘录');
    quietNoteAdvice(id);
    await afterLink(id,result,m.scope,m.identity);
  }finally{
    m.busy=false;
    if(ctxLive(m)){for(const c of controls)c.disabled=false;button.textContent=title;}
  }
}
async function loadTargets(m,button){
  if(m.loading)return;
  m.loading=true;button.disabled=true;
  try{
    const {items}=await workspaceCall({pool:'1'},null,{scope:m.scope,context:m.context});
    if(!ctxLive(m))return;
    const pool=items.filter(i=>i.id!==m.data.note.id),select=by(m.root,'[data-nw-target]');
    if(!pool.length)return signal(m,'还没有其他想法，可以先保存为新想法。');
    select.innerHTML=ideaOptions(pool);
    select.hidden=false;button.hidden=true;select.focus();
  }finally{button.disabled=false;m.loading=false;}
}
function preview(m,show) {
  const panel=by(m.root,'.nw-preview');
  if(show) {
    m.excerpt=chosenExcerpt(m);
    m.words=selectedWords(m.data.note,[m.excerpt]);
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
    if(note.version!==m.data.note.version||selectedWords(note,[m.excerpt])!==m.words)throw Error(selectionMsg);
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
  if('nwRef' in ds)return showPoint(m,m.data.references.find(r=>r.id===ds.nwRef));
  if('nwIdeas' in ds)return loadTargets(m,target);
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
  openModal(titles[options.mode]||'碎碎念原文','<div class="nw-sheet hdy-wait" role="status">正在核对原文和关联…</div>');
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
    const copies=by(m.root,'.nw-copies');
    if(copies)noteRecordingCopies(copies,{id,recordingCopies:data.note.recording_copies},false);
    mountTasks(by(m.root,'.nw-task-list'),id,data.tasks,session,m);
    by(m.root,'[data-nw-form]')?.addEventListener('submit',event=>{
      event.preventDefault();
      void saveSelection(m).catch(err=>{if(ctxLive(m))signal(m,alertOf(err));});
    });
    by(m.root,'[data-nw-kind]')?.addEventListener('change',event=>{
      by(m.root,'[data-nw-link-idea]').hidden=event.target.value!=='idea';
      signal(m,'');
    });
    m.root.addEventListener('click',event=>{
      const button=event.target.closest('button');
      if(!button||!ctxLive(m))return;
      void sheetClick(m,button).catch(err=>{if(ctxLive(m))signal(m,alertOf(err));});
    });
    by(own,'.modal-head button')?.focus({preventScroll:true});
    if(m.point&&by(m.root,'.nw-source'))requestAnimationFrame(()=>{if(ctxLive(m))showPoint(m,m.point);});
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
    message.textContent=list.firstChild?'':'还没有素材。在碎碎念的「⋯」里选「摘录原话」即可添加。';
    m.before=next;more.hidden=!next;
  }catch(error){
    if(ctxLive(m)){message.textContent=alertOf(error);more.textContent='重试';more.hidden=false;}
  }finally{
    m.busy=false;more.disabled=false;message.classList.remove('hdy-wait');
  }
}
function openShelf(kind) {
  if(!['diary','writing','book'].includes(kind)||!noteScope())return;
  closePopover();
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
