import {e} from './core/dom.mjs';
import {MATERIAL_NAMES as names} from '../shared/note-topics.mjs';
import {periodChoices} from '../shared/todo-period.mjs';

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
export const summaryButtons=(id,info)=>`<div class="nw-compact">
  ${info?.total?`<button type="button" data-nw-progress="${id}" aria-expanded="false">${progressLabel(info)}</button>`:''}
  ${info?.refs?`<button type="button" data-nw-source="${id}" data-nw-mode="refs">引用 ${info.refs}</button>`:''}
  <button type="button" data-nw-source="${id}" aria-haspopup="dialog">整理</button>
  </div>`;
export function tasksHtml(tasks){
  return tasks.map(t=>t.habit?`<button type="button" class="nw-task nw-habit" data-nw-habit="${e(t.id)}">
    <span aria-hidden="true">↻</span><span>${e(t.text)}</span><small>去打卡 ›</small></button>`:
    `<button type="button" class="nw-task" data-nw-toggle="${e(t.id)}" role="checkbox" aria-checked="${t.completed}">
    <span aria-hidden="true">${t.completed?'✓':''}</span><span>${e(t.text)}</span><small>${e(humanDate(t.date))}</small></button>`).join('');
}
function topicChoices(data,advice){
  const existing=(advice?.labels||[]).filter(l=>l!=='想法池'&&data.labels.includes(l)&&!data.note.labels.includes(l));
  const options=[...existing.map(name=>({name,ai:true})),...data.topics.filter(o=>!existing.includes(o.name)&&(!o.fresh||!existing.length))].slice(0,3);
  if(!options.length)return '';
  return `<div class="nw-topics"><span>建议标签</span>${options.map(o=>`<label>
    <input type="checkbox" data-nw-label value="${e(o.name)}">
    <span>${o.fresh?'新建 ':''}#${e(o.name)}${o.fresh?' · 提到 '+o.count+' 条':''}</span></label>`).join('')}</div>`;
}
function ideaPick(i,p,pool){
  const target=p.target||'';
  const options=pool?pool.filter(v=>v.id!==p.source).map(row=>
    option(row.id,humanDate(row.date)+' · '+clip(row.text.replace(/\s+/gu,' '),43),target)).join(''):'';
  return `<select data-nw-target="${i}" class="input" aria-label="加入哪个想法">${option('','作为这条碎碎念的想法',target)}${options}</select>
    ${pool?'':'<button type="button" class="nw-link" data-nw-ideas>关联已有想法</button>'}`;
}
export function pieceOptions(i,p,pool,today){
  if(p.kind==='idea')return ideaPick(i,p,pool);
  if(p.kind!=='todo')return p.kind?'':'<small>可以保留原样。需要整理时再选去向。</small>';
  const periods=periodChoices(today);
  const isFuture=!p.date;
  const preset=p.recurrence||p.due_date||p.period;
  const groups=[['','待安排'],['date','确定日期'],[periods.week,'本周'],[periods.next_week,'下周'],[periods.month,'本月'],[periods.next_month,'下个月']];
  if(preset&&!groups.some(a=>a[0]===preset))groups.push([preset,
    p.due_date?humanDate(p.due_date)+' 截止':p.recurrence==='week'?'每周':p.recurrence==='month'?'每月':p.period]);
  return `<input type="text" class="input nw-tasktext" maxlength="500" data-nw-text="${i}" value="${e(p.text)}" aria-label="待办内容">
    <div class="nw-dates"><select class="input" aria-label="安排时间" data-nw-when="${i}">${
      groups.map(([k,name])=>option(k,name,isFuture?preset||'':'date')).join('')}</select>
    <input class="input" type="date" data-nw-day="${i}" value="${e(p.date||today)}" aria-label="执行日期"${isFuture?' hidden':''}></div>`;
}
export function pieceHtml(p,i,model) {
  return `<div class="nw-piece" data-nw-row="${i}">
    <div class="nw-line"><label class="nw-pick">
        <input type="checkbox" data-nw-check="${i}"${p.checked?' checked':''}><span>${e(clip(p.quote,160))}</span></label>
      <select data-nw-kind="${i}" aria-label="片段 ${i+1} 的去向">${option('','选去向',p.kind)}${
        Object.entries(names).map(([k,v])=>option(k,v,p.kind)).join('')}</select>
    </div>
    <div class="nw-edit">${pieceOptions(i,p,model.pool,model.today)}</div>
    <div class="nw-line nw-sub"><small>${p.existing?'已有同名待办':p.referenced?'已引用':p.ai?(p.inferred?'AI 建议 · 请核对':'AI 建议'):p.kind?'可调整去向':''}</small>
      <button type="button" data-nw-show="${i}">看原句</button><button type="button" data-nw-duplicate="${i}">＋ 另选用途</button></div>
  </div>`;
}
export const rowsHtml=(m,start=0)=>m.parts.slice(start,m.visible).map((p,i)=>pieceHtml(p,i+start,m)).join('');
export function referenceButtons(refs){
  return refs.map(r=>`<button type="button" class="nw-reference" data-nw-ref="${e(r.id)}"><strong>${names[r.kind]}</strong>
    <span>${e(r.changed?'原文有改动，点开核对':clip(r.text,70))}${r.target?' → '+e(clip(r.target,30)):''}</span></button>`).join('');
}
export function workspaceHtml(model){
  const {data,advice,point,mode}=model,{note,tasks,references}=data;
  const selected=point||mode==='original';
  const linked=references.length||tasks.length;
  const changed=point?.changed;
  return `<div class="nw-sheet" data-nw-doc="${e(note.id)}">
    <div class="nw-start"><span>${e(note.date.replaceAll('-','.'))} · ${note.category==='work'?'工作':'生活'}</span>
      <button type="button" data-nw-shelf="diary">我的素材 ›</button></div>
    <details class="nw-source"${selected?' open':''}><summary>碎碎念原文 · ${[...note.text].length} 字</summary>
      <p class="nw-changed" role="status"${changed?'':' hidden'}>原句有改动，请对照当前原文。</p>
      <div class="nw-original" tabindex="0">${quoteWithMark(note,point)}</div>
      ${(note.recordings||[]).map((id,i)=>
        `<button type="button" class="nw-link" data-nw-recording="${e(id)}">在录音库看原声${note.recordings.length>1?' '+(i+1):''} ›</button>`).join('')}
      <div class="nw-copies"></div>
    </details>
    ${linked?`<details class="nw-links"${mode==='tasks'||mode==='refs'||tasks.length?' open':''}>
      <summary>${[taskLabel(tasks),
         references.length?'引用 '+references.length:''].filter(Boolean).join(' · ')}</summary>
      <div class="nw-task-list">${tasksHtml(tasks)}</div>${referenceButtons(references)}</details>`:''}
    ${topicChoices(data,advice)}
    <div class="nw-intro"><b>${mode==='next'?'接下来做什么':'挑选原话'}</b><button type="button" data-nw-select>自己划一句</button></div>
    <div class="nw-custom" hidden>
      <p>在下方原文中选中一段，点「加入所选」。</p>
      <textarea readonly class="input" rows="6" aria-label="选取原文"></textarea>
      <div><button type="button" class="btn small" data-nw-range>加入所选</button></div>
    </div>
    <p class="nw-hint">${e(clip(advice?.idea||'勾选后才保存。素材只引用原话，不写进日记。',80))}</p>
    <div class="nw-pieces">${rowsHtml(model)}</div>
    <button type="button" class="nw-link" data-nw-more${model.visible>=model.parts.length?' hidden':''}>查看更多片段</button>
    <div class="nw-bottom"><p class="form-message" role="alert"></p>
      <div class="nw-controls"><button type="button" data-nw-preview class="btn text" disabled>交给助手…</button>
      <button type="button" class="btn primary" data-nw-apply disabled>保存所选</button></div></div>
    <section class="nw-preview" hidden><h3>只带以下原话</h3><div class="nw-say"></div>
      <p>放进鱼搭子草稿后还可改字。点发送才会交给助手。</p>
      <div class="nw-controls"><button type="button" class="btn text" data-nw-back>返回</button>
        <button type="button" class="btn" data-nw-share="aya">给阿雅</button>
        <button type="button" class="btn" data-nw-share="erha">给二哈</button></div></section>
  </div>`;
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
