import {apiNetwork} from './core/api.mjs';
import {state,runtime} from './core/state.mjs';
import {e,icon} from './core/dom.mjs';
import {bjtDate} from './core/format.mjs';

const followOwner=()=>state.me?.login&&!state.me.offlineIdentity&&state.me.recordingScope?
  runtime.sessionEpoch+'-'+state.me.recordingScope:'';
const followVisible=()=>['notes','todos'].includes(state.page);
let followIdentity='',followData=null,followSequence=0,followLocked=false,followError='',followRegistered=false,
  followReview=false,followExpanded=false,followTimer,followHandlers;
let followChoosing=null;
const followRequest=body=>apiNetwork('/followups',{silent:true,headers:{'X-Followup-Owner':state.me?.recordingScope||''},
  ...(body?{method:'POST',body}:{})});
const followLabel=d=>d===bjtDate()?'今天':d===new Date(Date.parse(bjtDate())+86400000).toISOString().slice(0,10)?'明天':
  d?Number(d.slice(5,7))+'月'+Number(d.slice(8,10))+'日':'日期待核对';
const followButton=(action,title,primary=false)=>`<button type="button" class="btn small ${primary?'primary':'text'}"
  data-fu="${action}" ${action==='settings'?'aria-expanded="'+followReview+'"':''} ${followLocked?'disabled':''}>${e(title)}</button>`;
const followHeader=()=>`<div class="fu-title">${icon('check',16)}<strong>私人执行助理</strong></div>`;
const followEnabled=()=>followIdentity&&followIdentity===followOwner()&&followData?.enabled;
const followStatus=item=>({done:'已完成',deleted:'待办已删除，已停止跟进',unknown:'待核对',pending:'等你确认',
  linked:item.overdue?'已过期':item.link?.kind==='future'?'已关联未来待办':'已加入'+followLabel(item.link?.date)})[item.state];
function followActions(item) {
  const changing=followChoosing?.id===item.id;
  const date=changing?followChoosing.date:item.target;
  const match=changing?followChoosing.match:item.match;
  const dateField=changing?`<label class="fu-date">安排日期 <input type="date" class="input" data-fu-date
    value="${e(date)}" min="${followData.today}"></label>`:'';
  const when=followButton('change',changing?'取消改期':'改日期');
  const add=followButton('add','加入'+followLabel(date),true);
  const decide=match?`<div class="fu-match">可能已有 · ${match.completed?'已完成':match.kind==='future'?'未来待办':followLabel(match.date)}
    <strong>${e(match.text)}</strong></div>
    <div class="fu-actions">${followButton('link','关联这条',true)}${followButton('distinct','另建一条')}${when}${followButton('ignore','忽略')}</div>`:
    `<div class="fu-actions">${add}${when}${followButton('ignore','忽略')}</div>`;
  return dateField+decide;
}
function followCard(item) {
  const pending=item.state==='pending',open=item.link?followButton('open','查看待办'):'';
  const overdue=item.overdue?'这件事还要继续吗？':'';
  const info=pending&&!item.date?'原话没有明确日期，可自行选择':item.date&&item.date<followData.today&&pending?'原计划 '+followLabel(item.date):'';
  return `<article class="fu-item" data-fu-id="${e(item.id)}"><div class="fu-name">${e(item.link?.text||item.text)}</div>
    <div class="fu-source"><span>${e(followStatus(item))}</span> · ${followLabel(item.recorded)}的工作碎碎念${info?' · '+info:''}
    ${item.mode==='rules'?' · 按原话识别':''}</div>
    <details class="fu-quote"><summary>看原话</summary><div>${e(item.quote)}</div></details>
    ${pending?followActions(item):`<div class="fu-actions">${overdue}${open}${overdue?followButton('ack','不再提醒'):''}</div>`}</article>`;
}
function followWaiting(job) {
  return `<div class="fu-wait" data-fu-job="${e(job.source)}">${job.retry?
    '上次没收到结果，重试可能再次计费。'+followButton('retry','重新识别'):'正在核对工作碎碎念…'}</div>`;
}
function followPanel() {
  const warning=followError?`<div class="fu-error" role="alert">${e(followError)} ${followButton('reload','重新核对')}</div>`:'';
  if(!followData)return warning;
  const pending=followData.items.filter(i=>i.state==='pending'||i.overdue);
  const rest=followData.items.filter(i=>!pending.includes(i));
  const summary=followData.enabled?(pending.length?pending.length+' 件待确认':followData.reading.length?'核对中':'已开启'):'了解并开启';
  const settings=`<div class="fu-prefs">
    <p>只跟进开启后新保存的工作碎碎念。确认后才加入待办，三端同步。使用待办模型时计入 AI 用量，未配置时按原话识别。</p>
    <p>开启后，工作碎碎念只提示本人承诺，暂停原有的灵感和标签建议。生活碎碎念不受影响。</p>
    ${followButton('set',followData.enabled?'暂停跟进':'开启私人执行助理',!followData.enabled)}${followButton('settings','收起')}</div>`;
  const top=`<div class="fu-top">${followHeader()}${followButton('settings',summary)}</div>`;
  const history=rest.length?`<div class="fu-history">${followButton('history',(followExpanded?'收起':'查看')+'跟进记录 · '+rest.length)}
    ${followExpanded?rest.map(followCard).join(''):''}</div>`:'';
  return top+(followReview?settings:'')+warning+followData.reading.map(followWaiting).join('')+pending.map(followCard).join('')+history;
}
function followFill(node,html) {
  if(node.__fuHtml===html)return;
  node.__fuHtml=html;node.hidden=!html;node.innerHTML=html;
}
export function paintNoteFollowup(node,item) {
  const rows=followEnabled()&&!item.deleted&&!item.dirty?followData.items.filter(i=>i.source===item.id&&i.version===item.version):[];
  let box=node.querySelector(':scope > .fu-note');
  if(!rows.length){box?.remove();return;}
  if(!box){box=document.createElement('div');box.className='fu-note';node.append(box);}
  followFill(box,rows.map(followCard).join('')+(followError?`<div class="fu-error" role="alert">${e(followError)}${followButton('reload','重新核对')}</div>`:''));
}
function followPaint() {
  if(!followVisible()||typeof document==='undefined')return;
  const node=document.querySelector('#followup-panel');
  if(node)followFill(node,followIdentity===followOwner()&&followIdentity?followPanel():'');
  if(state.page==='notes') {
    for(const el of document.querySelectorAll('.note-entry-saved[data-note-entry]'))
      paintNoteFollowup(el,{id:el.dataset.noteEntry,version:Number(el.dataset.fuVersion)});
    const progress=document.querySelector('#followup-progress');
    if(progress)followFill(progress,followEnabled()?followData.reading.map(followWaiting).join('')+(followError?e(followError):''):'');
  }
}
function followReset() {
  clearTimeout(followTimer);followSequence++;followIdentity=followOwner();followData=null;followError='';
  followReview=false;followExpanded=false;followLocked=false;followChoosing=null;
}
function followSchedule() {
  clearTimeout(followTimer);
  if(followEnabled()&&followData.reading.some(job=>!job.retry)&&followVisible())
    followTimer=setTimeout(()=>void refreshFollowups(),3500);
}
const followLinks=data=>JSON.stringify(data.items.filter(i=>i.todo).map(i=>[i.id,i.todo,i.state,i.link?.version,i.link?.date]));
export async function refreshFollowups(force=false) {
  if(followOwner()!==followIdentity)followReset();
  if(!followIdentity||followLocked||!force&&!followVisible()){followPaint();return;}
  const ticket=++followSequence;
  try {
    const next=await followRequest();
    if(ticket!==followSequence||followIdentity!==followOwner())return;
    if(state.page==='todos'&&followEnabled()&&next.enabled&&followLinks(next)!==followLinks(followData)) {
      try {await followHandlers?.reconcile();} catch { /* 列表请求失败时仍可显示已核实的跟进结果。 */ }
      if(ticket!==followSequence||followIdentity!==followOwner())return;
    }
    followData=next;followError='';
    if(followChoosing&&!followData.items.some(i=>i.id===followChoosing.id&&i.state==='pending'))followChoosing=null;
  } catch(err) {
    if(ticket!==followSequence||followIdentity!==followOwner()||err.name==='AbortError')return;
    followData=null;followChoosing=null;
    followError='暂时无法核对跟进状态，联网后再试。';
  }
  followPaint();followSchedule();
}
// 同一条工作记录只交给一处识别。未开启的用户继续走原有的碎碎念建议。
export async function handlesNote(item) {
  if(!followOwner()||!(item.labels?.includes('工作')||item.category==='work'&&!item.labels?.includes('生活')))return false;
  const before=followOwner();
  await refreshFollowups(true);
  return Boolean(before!==followOwner()||followEnabled()||!followData);
}
async function followChange(body) {
  if(followLocked||!followIdentity||followIdentity!==followOwner())return;
  const ticket=++followSequence;
  followLocked=true;followError='';followPaint();
  try {
    const result=await followRequest(body);
    if(ticket!==followSequence||followIdentity!==followOwner())return;
    if(body.action==='match')followChoosing={id:body.id,date:body.date,match:result.match};
    else {
      followData=result;followChoosing=null;followReview=false;
      if(body.action==='add'||body.action==='link') {
        followExpanded=true;
        if(state.page==='todos')followHandlers?.updated();
      }
    }
  } catch(err) {
    if(ticket!==followSequence||followIdentity!==followOwner())return;
    followChoosing=null;
    try {
      const next=await followRequest();
      if(ticket!==followSequence||followIdentity!==followOwner())return;
      followData=next;
      const accepted=followData.items.find(i=>i.id===body.id&&i.link);
      followError=accepted?'已核对，待办已关联。':err.status===409?err.message:'已重新核对，请查看最新状态。';
      if(accepted&&state.page==='todos')followHandlers?.updated();
    } catch {if(ticket===followSequence){followData=null;followError='暂时不能确认结果，请联网后核对。';}}
  } finally {
    if(ticket===followSequence){followLocked=false;followPaint();followSchedule();}
  }
}
function followAction(target,date) {
  if(followLocked||!followIdentity||followIdentity!==followOwner())return;
  const type=target.dataset.fu;
  if(type==='reload')return refreshFollowups();
  if(!followData)return;
  if(type==='settings'){followReview=!followReview;followPaint();return;}
  if(type==='history'){followExpanded=!followExpanded;followPaint();return;}
  if(type==='set')return followChange({action:'set',enabled:!followData.enabled,revision:followData.version});
  if(type==='retry') {
    const job=followData.reading.find(j=>j.source===target.closest('[data-fu-job]')?.dataset.fuJob);
    if(job)return followChange({action:'retry',source:job.source,version:job.version});
  }
  const item=followData.items.find(i=>i.id===target.closest('[data-fu-id]')?.dataset.fuId);
  if(!item)return;
  const {id,source,version}=item,base={id,source,version};
  if(date)return followChange({...base,action:'match',date});
  if(type==='open')return followHandlers?.open(item.link);
  if(type==='change') {
    followChoosing=followChoosing?.id===id?null:{id,date:item.target,match:item.match};followPaint();
    document.querySelector('[data-fu-date]')?.focus();return;
  }
  const choice=followChoosing?.id===id?followChoosing:{date:item.target,match:item.match};
  const match=choice.match;
  const decision={...base,action:type,date:choice.date};
  if(type==='link')Object.assign(decision,{todo:match.id,todoVersion:match.version});
  if(type==='distinct')Object.assign(decision,{action:'add',distinct:match.id,todoVersion:match.version});
  if(type==='ack')Object.assign(decision,{todo:item.todo,todoVersion:item.link.version});
  return followChange(decision);
}
export async function movedFollowup(from,to) {
  if(!followEnabled())return;
  try {await followRequest({action:'moved',from,to});} finally {void refreshFollowups();}
}
export function mountFollowups(events) {
  followHandlers=events;
  if(!followRegistered) {
    followRegistered=true;
    document.addEventListener('click',event=>{
      const target=event.target.closest?.('[data-fu]');
      if(target){event.preventDefault();void followAction(target);}
    });
    document.addEventListener('change',event=>{
      if(event.target.matches?.('[data-fu-date]')&&event.target.value)void followAction(event.target,event.target.value);
    });
    window.addEventListener('haoduoyu-todos-reset',()=>{followReset();followPaint();});
    window.addEventListener('haoduoyu:session-ready',()=>void refreshFollowups());
    window.addEventListener('online',()=>void refreshFollowups());
    window.addEventListener('haoduoyu:todo-changed',()=>{if(followEnabled())void refreshFollowups();});
    window.addEventListener('focus',()=>{if(!document.hidden)void refreshFollowups();});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshFollowups();});
  }
  followPaint();void refreshFollowups();
}
