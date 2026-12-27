// 只为即将看到的条目读取关联数量和出处编号。不扫描历史正文，进度展开时再读关联的任务。
import {state} from './core/state.mjs';
import {apiNetwork} from './core/api.mjs';
import {closeModal} from './ui/modal.mjs';
import {toast} from './ui/toast.mjs';
import {clearPrivateIdeas,reloadIdeas} from './pages/ideas.mjs';
import {clearNoteWorkflow} from './pages/note-suggest.mjs';
import {noteScope,assertNoteScope,validNoteId,workspaceCall} from './note-workspace-api.mjs';
import {summaryButtons,tasksHtml} from './note-workspace-view.mjs';

let scope='',epoch=0,waiting=false;
const summaries=new Map(),origins=new Map(),workspaceBatches=new Set(),mountedTasks=new WeakMap();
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
          el.replaceChildren();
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
    // 不在断网时循环读取。点击整理仍可主动重试。
    if(ticket===epoch)for(const id of batch)cache.set(id,null);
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
    const info=summaries.get(id),key=[id,info?.total,info?.done,info?.refs].join('|');
    if(!node.firstChild||node.dataset.nwKey!==key){
      const open=by(node,'.nw-inline');
      node.dataset.nwKey=key;
      node.innerHTML=summaryButtons(id,info);
      if(open&&info?.total){
        node.append(open);
        by(node,'[data-nw-progress]').setAttribute('aria-expanded','true');
      }
    }
    if(!summaries.has(id)&&near(node))notes.push(id);
  }
  for(const node of document.querySelectorAll('[data-note-origin-for]')){
    const id=node.dataset.noteOriginRoot||node.dataset.noteOriginFor;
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
export async function expandTasks(button) {
  const id=button.dataset.nwProgress,parent=button.closest('[data-note-actions-for]'),session=noteScope();
  const existing=by(parent,'.nw-inline');
  if(existing){existing.remove();button.setAttribute('aria-expanded','false');return;}
  const node=document.createElement('div');
  node.className='nw-inline nw-task-list';node.textContent='正在读取…';
  button.setAttribute('aria-expanded','true');parent.append(node);
  try{
    const {tasks}=await workspaceCall({tasks:id},null,{scope:session});
    if(!node.isConnected)return;
    node.innerHTML=tasksHtml(tasks);
    mountTasks(node,id,tasks,session);
    if(!tasks.length){node.textContent='关联已有变化。';invalidate();}
  }catch(error){if(node.isConnected)node.textContent=error?.message||'请重试。';}
}
export async function toggleTask(button){
  const node=button.closest('.nw-task-list'),entry=mountedTasks.get(node);
  if(!entry||entry.busy||entry.session!==noteScope()||entry.m?.busy)return;
  const task=entry.rows.find(t=>t.id===button.dataset.nwToggle);
  if(!task)return;
  entry.busy=true;button.disabled=true;
  try{
    const route=(task.kind==='future'?'/unscheduled-todos/':'/todos/')+encodeURIComponent(task.id);
    await apiNetwork(route,{method:'PATCH',body:{version:task.version,completed:!task.completed}});
    assertNoteScope(entry.session);
    if(state.page==='ideas')void reloadIdeas().catch(()=>{});
    const {tasks}=await workspaceCall({tasks:entry.id},null,{scope:entry.session});
    const done=tasks.filter(t=>t.completed).length;
    for(const list of document.querySelectorAll('.nw-task-list')){
      const owner=mountedTasks.get(list);
      if(owner?.session!==entry.session||owner.id!==entry.id)continue;
      owner.rows=tasks;
      list.innerHTML=tasksHtml(tasks);
      if(owner.m)owner.m.data.tasks=tasks;
      const counter=list.closest('.nw-links')?.querySelector('summary');
      if(counter)counter.textContent=counter.textContent.replace(/待办 \d+\/\d+/u,'待办 '+done+'/'+tasks.length);
    }
    by(node,'[data-nw-toggle="'+task.id+'"]')?.focus({preventScroll:true});
    const info=summaries.get(entry.id);
    if(info){Object.assign(info,{total:tasks.length,done});paintSoon();}
    else invalidate();
  }catch(err){
    if(entry.session===noteScope()){
      toast(err?.status===409?'这件待办已更新，请收起再打开。':err?.message||'暂时不能更新这件待办。',true);
      invalidate();
    }
  }finally{entry.busy=false;button.disabled=false;}
}
export function observeNotes(){
  let lastPage='';
  const selector='[data-note-actions-for],[data-note-origin-for]';
  new MutationObserver(records=>{
    const page=state.page;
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
  window.addEventListener('online',invalidate);
  window.addEventListener('pageshow',invalidate);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)invalidate();});
  paintSoon();
}
