// 只为即将看到的条目读取关联数量和出处编号。不扫描历史正文，进度展开时再读关联的任务。
import {state} from './core/state.mjs';
import {apiNetwork} from './core/api.mjs';
import {bjtDate} from './core/format.mjs';
import {getOfflineRuntime} from './offline/runtime.mjs';
import {settleQueuedTodo,rememberSavedNote} from './pages/todo-actions.mjs';
import {closeModal} from './ui/modal.mjs';
import {toast} from './ui/toast.mjs';
import {clearPrivateIdeas,reloadIdeas} from './pages/ideas.mjs';
import {clearNoteWorkflow} from './pages/note-suggest.mjs';
import {noteScope,assertNoteScope,validNoteId,workspaceCall} from './note-workspace-api.mjs';
import {summaryButtons,tasksHtml,taskLabel} from './note-workspace-view.mjs';

let scope='',epoch=0,waiting=false,dirtyList='';
const summaries=new Map(),origins=new Map(),workspaceBatches=new Set(),mountedTasks=new WeakMap();
const inlineTaskReads=new WeakMap();
const by=(parent,sel)=>parent.querySelector(sel);
function clean(){
  epoch++;
  summaries.clear();origins.clear();workspaceBatches.clear();
}
function paintSoon(){
  if(waiting)return;
  waiting=true;
  requestAnimationFrame(()=>{
    waiting=false;
    if(scope!==noteScope()){
      const previous=scope;
      scope=noteScope();
      clean();
      if(previous){
        clearPrivateIdeas();clearNoteWorkflow();
        if(by(document,'#overlay .nw-sheet'))closeModal();
        for(const el of document.querySelectorAll('[data-note-origin-for],[data-note-actions-for]')){
          el.replaceChildren();delete el.dataset.noteUnlinked;delete el.dataset.nwKey;
          if(el.dataset.noteOriginFor)el.hidden=true;
        }
      }
    }
    if(scope)decorate();
  });
}
export function invalidate(){
  clean();paintSoon();
}
function fetchBatch(type,ids,cache){
  const batch=[...new Set(ids)].filter(id=>!cache.has(id)).slice(0,50);
  if(!batch.length||workspaceBatches.has(type))return;
  const ticket=epoch;
  workspaceBatches.add(type);
  workspaceCall({[type]:batch.join(',')},null,{scope,silent:true}).then(({items})=>{
    if(ticket!==epoch||scope!==noteScope())return;
    for(const id of batch)cache.set(id,null);
    for(const entry of items)cache.set(entry.id,entry);
  }).catch(()=>{
    // 不在断网时循环读取。重新联网后再更新。
    if(ticket===epoch)for(const id of batch)cache.set(id,false);
  }).finally(()=>{
    if(ticket!==epoch)return;
    workspaceBatches.delete(type);
    paintSoon();
  });
}
function near(node){
  const r=node?.getBoundingClientRect();
  return r&&r.bottom>=-480&&r.top<=innerHeight+480&&Boolean(r.width||r.height);
}
function decorate(){
  const notes=[],todos=[];
  for(const node of document.querySelectorAll('[data-note-actions-for]')){
    const id=node.dataset.noteActionsFor;
    if(!validNoteId(id)||node.closest('[hidden]'))continue;
    const info=summaries.get(id),key=[id,info?.total,info?.done,info?.habits,info?.refs].join('|');
    if(node.dataset.nwKey!==key){
      const open=by(node,'.nw-inline');
      node.dataset.nwKey=key;
      node.innerHTML=summaryButtons(id,info);
      if(open&&info?.total){
        node.append(open);
        by(node,'[data-nw-progress]').setAttribute('aria-expanded','true');
      }
    }
    if(!summaries.has(id)&&near(node.parentElement))notes.push(id);
  }
  for(const node of document.querySelectorAll('[data-note-origin-for]')){
    const id=node.dataset.noteOriginRoot||node.dataset.noteOriginFor;
    if(origins.get(id)===null)node.dataset.noteUnlinked='1';
    else delete node.dataset.noteUnlinked;
    if(!validNoteId(id)||node.parentElement?.closest('[hidden]'))continue;
    const origin=origins.get(id)?.source;
    if(origin){
      if(node.firstElementChild?.dataset.nwSource!==origin){
        const b=document.createElement('button');
        b.type='button';b.className='nw-origin';b.textContent='来自碎碎念';
        b.dataset.nwSource=origin;b.dataset.nwTodo=id;
        node.replaceChildren(b);
      }
      node.hidden=false;
    }else{
      node.hidden=true;
      if(!origins.has(id)&&near(node.parentElement))todos.push(id);
    }
  }
  fetchBatch('notes',notes,summaries);
  fetchBatch('todos',todos,origins);
}
export function mountTasks(node,id,rows,session,m=null){
  if(node)mountedTasks.set(node,{id,rows,session,m});
}
function updateProgress(id,tasks){
  const info=summaries.get(id);
  if(!info)return;
  const done=tasks.filter(t=>t.completed).length,habits=tasks.filter(t=>t.habit).length;
  if(info.total===tasks.length&&info.done===done&&(info.habits||0)===habits)return;
  Object.assign(info,{total:tasks.length,done,habits});
  paintSoon();
}
export async function expandTasks(button) {
  const id=button.dataset.nwProgress,parent=button.closest('[data-note-actions-for]'),session=noteScope();
  const existing=by(parent,'.nw-inline');
  if(existing){
    // 只取消本次展开的读取，重新展开时不沿用收起前的进度，勾选提交不受影响。
    inlineTaskReads.get(existing)?.abort();
    existing.remove();
    button.setAttribute('aria-expanded','false');
    return;
  }
  const node=document.createElement('div');
  node.className='nw-inline nw-task-list';node.textContent='正在读取…';
  button.setAttribute('aria-expanded','true');parent.append(node);
  const read=new AbortController();
  inlineTaskReads.set(node,read);
  try{
    const {tasks}=await workspaceCall({tasks:id},null,{scope:session,signal:read.signal});
    if(!node.isConnected)return;
    node.innerHTML=tasksHtml(tasks);
    mountTasks(node,id,tasks,session);
    updateProgress(id,tasks);
    if(!tasks.length){node.textContent='关联已有变化。';invalidate();}
  }catch(error){if(node.isConnected)node.textContent=error?.message||'请重试。';}
  finally{inlineTaskReads.delete(node);}
}
// 现有待办同步在弹窗打开时会主动跳过。等关闭后再原地刷新，保留手上的草稿。
function refreshLinkedAfterClose(){
  if(!dirtyList||document.querySelector('#overlay > *, .popover'))return;
  const previous=dirtyList;
  dirtyList='';
  if(previous===noteScope()&&state.page==='todos')void syncLinkedPage(previous);
}
async function syncLinkedPage(session){
  const active=()=>session===noteScope()&&state.page==='todos';
  try{
    const {syncTodosPage}=await import('./pages/todos.mjs');
    for(const delay of [0,350,1100]){
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
      if(!active()||await syncTodosPage()!==false)return;
    }
  }catch{}
  if(active())toast('已保存，待办页暂时没能刷新。',true);
}
export async function toggleTask(button){
  const node=button.closest('.nw-task-list'),entry=mountedTasks.get(node);
  if(!entry||entry.busy||entry.session!==noteScope()||entry.m?.busy)return;
  const task=entry.rows.find(t=>t.id===button.dataset.nwToggle);
  if(!task||task.habit)return;
  entry.busy=true;button.disabled=true;
  try{
    const type=task.kind==='future'?'unscheduled_todo':'todo';
    if(!await settleQueuedTodo(type,task.id))throw new Error('这件待办还在同步，请稍后再试。');
    assertNoteScope(entry.session);
    if(!node.isConnected)return;
    const route=(task.kind==='future'?'/unscheduled-todos/':'/todos/')+encodeURIComponent(task.id);
    if(task.kind==='future'&&!task.completed){
      const offline=getOfflineRuntime(),token=offline?.captureRateLimitContext?.();
      const {todo,source,next}=await apiNetwork(route+'/complete-today',{method:'POST',body:{date:bjtDate(),version:task.version}});
      assertNoteScope(entry.session);
      try {await offline?.acceptMovedTodo?.({source,todo},token);} catch { /* already committed */ }
      assertNoteScope(entry.session);
      if(next)await rememberSavedNote(type,next);
    }else{
      const saved=await apiNetwork(route,{method:'PATCH',body:{version:task.version,completed:!task.completed}});
      assertNoteScope(entry.session);
      await rememberSavedNote(type,saved);
    }
    assertNoteScope(entry.session);
    if(state.page==='ideas')void reloadIdeas().catch(()=>{});
    if(state.page==='todos'){
      dirtyList=entry.session;
      refreshLinkedAfterClose();
    }
    const {tasks}=await workspaceCall({tasks:entry.id},null,{scope:entry.session});
    for(const list of document.querySelectorAll('.nw-task-list')){
      const owner=mountedTasks.get(list);
      if(owner?.session!==entry.session||owner.id!==entry.id)continue;
      owner.rows=tasks;
      list.innerHTML=tasksHtml(tasks);
      if(owner.m)owner.m.data.tasks=tasks;
      const counter=list.closest('.nw-links')?.querySelector('summary');
      if(counter)counter.textContent=[taskLabel(tasks),owner.m?.data.references.length?'引用 '+owner.m.data.references.length:''].filter(Boolean).join(' · ');
    }
    by(node,'[data-nw-toggle="'+task.id+'"]')?.focus({preventScroll:true});
    if(summaries.get(entry.id))updateProgress(entry.id,tasks);
    else invalidate();
  }catch(err){
    if(entry.session===noteScope()){
      toast(err?.code==='HABIT_ACTIVE'?'这件事已设为习惯，请去习惯栏记录。':
        err?.status===409?'这件待办已更新，请收起再打开。':err?.message||'暂时不能更新这件待办。',true);
      invalidate();
    }
  }finally{entry.busy=false;button.disabled=false;}
}
export function observeNotes(){
  let lastPage='';
  const selector='[data-note-actions-for],[data-note-origin-for]';
  new MutationObserver(records=>{
    const page=state.page;
    refreshLinkedAfterClose();
    if(noteScope()!==scope)return paintSoon();
    if(page!==lastPage){lastPage=page;invalidate();return;}
    if(!scope||!['todos','notes','ideas'].includes(page))return;
    for(const rec of records){
      if(rec.type==='attributes'&&rec.target.matches('[data-note-origin-for]'))continue;
      if(rec.type==='attributes'&&rec.target.querySelector(selector))return paintSoon();
      for(const el of rec.addedNodes)if(el.nodeType===1&&(el.matches(selector)||el.querySelector(selector)))return paintSoon();
    }
  }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});
  document.addEventListener('scroll',()=>{if(scope&&['todos','notes'].includes(state.page))paintSoon();},{capture:true,passive:true});
  window.addEventListener('notes-links-refresh',invalidate);
  window.addEventListener('online',invalidate);
  window.addEventListener('pageshow',invalidate);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)invalidate();});
  paintSoon();
}
