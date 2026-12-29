import {e} from './core/dom.mjs';
import {MATERIAL_NAMES as names} from '../shared/note-topics.mjs';

const heading=(item,n)=>e(item.text?.replace(/\s+/gu,' ').slice(0,n)||'查看原文');
const materialKeys=['diary','book','writing'];
const option=(key,title,current)=>`<option value="${e(key)}"${key===current?' selected':''}>${e(title)}</option>`;
const humanDate=date=>date?Number(date.slice(5,7))+' 月 '+Number(date.slice(8))+' 日':'待安排';
const clip=(s,n)=>s.length>n?s.slice(0,n).replace(/[\uD800-\uDBFF]$/u,'')+'…':s;

export function quoteWithMark(note,part){
  const {text}=note;
  if(!part||part.changed||!Number.isSafeInteger(part.start)||!Number.isSafeInteger(part.end))return e(text);
  return e(text.slice(0,part.start))+'<mark>'+e(text.slice(part.start,part.end))+'</mark>'+e(text.slice(part.end));
}
export const progressLabel=({total,done,habits=0})=>[
  total>habits?'待办 '+done+'/'+(total-habits):'',habits?'习惯 '+habits:''
].filter(Boolean).join(' · ');
export const taskLabel=tasks=>progressLabel({total:tasks.length,done:tasks.filter(t=>t.completed).length,habits:tasks.filter(t=>t.habit).length});
export function summaryButtons(id,info){
  if(!info?.total&&!info?.refs)return '';
  return `<div class="nw-compact">
    ${info.total?`<button type="button" data-nw-progress="${id}" aria-expanded="false">${progressLabel(info)}</button>`:''}
    ${info.refs?`<button type="button" data-nw-source="${id}" data-nw-mode="refs">引用 ${info.refs}</button>`:''}
  </div>`;
}
export function tasksHtml(tasks){
  return tasks.map(t=>t.habit?`<button type="button" class="nw-task nw-habit" data-nw-habit="${e(t.id)}">
    <span aria-hidden="true">↻</span><span>${e(t.text)}</span><small>去打卡 ›</small></button>`:
    `<button type="button" class="nw-task" data-nw-toggle="${e(t.id)}" role="checkbox" aria-checked="${t.completed}">
    <span aria-hidden="true">${t.completed?'✓':''}</span><span>${e(t.text)}</span><small>${e(humanDate(t.date))}</small></button>`).join('');
}
export function ideaOptions(pool){
  return option('','作为新想法','')+pool.map(row=>
    option(row.id,humanDate(row.date)+' · '+clip(row.text.replace(/\s+/gu,' '),43),'')).join('');
}
export function referenceButtons(refs){
  return refs.map(r=>`<button type="button" class="nw-reference" data-nw-ref="${e(r.id)}"><strong>${names[r.kind]}</strong>
    <span>${e(r.changed?'原文有改动，点开核对':clip(r.text,70))}${r.target?' → '+e(clip(r.target,30)):''}</span></button>`).join('');
}
function readOriginal(note,point) {
  return `<div class="nw-source">
    <div class="nw-start">${e(note.date.replaceAll('-','.'))} · ${note.category==='work'?'工作':'生活'}</div>
    <p class="nw-changed" role="status"${point?.changed?'':' hidden'}>原句有改动，请对照当前原文。</p>
    <div class="nw-original" tabindex="0">${quoteWithMark(note,point)}</div>
    ${(note.recordings||[]).map((id,i)=>
      `<button type="button" class="nw-link" data-nw-recording="${e(id)}">在录音库看原声${note.recordings.length>1?' '+(i+1):''} ›</button>`).join('')}
    <div class="nw-copies"></div>
  </div>`;
}
const message='<p class="form-message" role="alert"></p>';
function taskForm(part){
  return `<form class="nw-form" data-nw-form>
    <label>待办内容<input class="input" type="text" maxlength="500" data-nw-text value="${e(part.text)}" required></label>
    <label>执行日期 <small>留空则待安排</small><input type="date" class="input" data-nw-day value="${e(part.date||'')}"></label>
    ${message}<div class="form-actions"><button type="submit" class="btn primary" data-nw-apply>添加待办</button></div>
  </form>`;
}
function excerptForm(note,kind){
  return `<form class="nw-form" data-nw-form>
    <label>原话 <small>可划选一段，默认保留全文</small>
      <textarea class="input" readonly data-nw-excerpt rows="4">${e(note.text)}</textarea></label>
    <label>存到<select class="input" data-nw-kind>${['writing','idea','book','diary'].map(k=>option(k,names[k],kind)).join('')}</select></label>
    <div data-nw-link-idea${kind==='idea'?'':' hidden'}>
      <button type="button" class="nw-link" data-nw-ideas>关联已有想法</button>
      <select class="input" aria-label="加入哪个想法" data-nw-target hidden></select></div>
    ${message}<div class="nw-controls"><button type="button" data-nw-preview class="btn text">交给助手…</button>
      <button type="submit" class="btn primary" data-nw-apply>保存摘录</button></div>
  </form><section class="nw-preview" hidden><h3>只带以下原话</h3><div class="nw-say"></div>
    <p>先放进鱼搭子草稿，点发送才会交给助手。</p>
    <div class="nw-controls"><button type="button" class="btn text" data-nw-back>返回</button>
      <button type="button" class="btn" data-nw-share="aya">给阿雅</button>
      <button type="button" class="btn" data-nw-share="erha">给二哈</button></div></section>`;
}
export function workspaceHtml({data,point,mode,part}){
  const {note,tasks,references}=data;
  let content;
  if(mode==='todo'||mode==='next')content=taskForm(part);
  else if(mode==='excerpt'||mode==='idea')content=excerptForm(note,mode==='idea'?'idea':'writing');
  else if(mode==='tasks')content=`<div class="nw-task-list">${tasksHtml(tasks)||'暂无关联待办。'}</div>`;
  else if(mode==='refs')content=readOriginal(note,null)+referenceButtons(references);
  else content=readOriginal(note,point);
  return `<div class="nw-sheet" data-nw-doc="${e(note.id)}">${content}</div>`;
}
export function shelfFrame(kind){
  return `<div class="nw-sheet nw-shelf"><div class="nw-controls" aria-label="素材种类">${materialKeys.map(k=>
    `<button type="button" class="btn small" aria-pressed="${k===kind}" data-nw-shelf="${k}">${names[k]}</button>`).join('')}</div>
    <p class="nw-hint">从碎碎念引用，点开可看原句。</p>
    <div class="nw-list"></div><p role="status" class="nw-state hdy-wait">正在读取…</p>
    <button type="button" class="nw-link" data-nw-next hidden>下一页</button></div>`;
}
export function shelfRows(items) {
  return items.map(r=>`<button type="button" data-nw-source="${e(r.source)}" data-nw-point="${e(r.id)}"><time>${e(r.date)}</time>
    <span>${r.changed?'原文有改动，点开核对':heading(r,400)+(r.truncated?'…':'')}</span></button>`).join('');
}
