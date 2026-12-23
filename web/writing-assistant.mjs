import {state,runtime} from './core/state.mjs';
import {apiNetwork} from './core/api.mjs';
import {writingRequest} from '../shared/writing-request.mjs';
import {writingMarkup,writingPlain} from './writing-card.mjs';

const writingOwner=()=>state.me?.login&&!state.me.offlineIdentity&&state.me.recordingScope?
  runtime.sessionEpoch+'-'+state.me.recordingScope:'';
const writingDate=()=>state.page==='notes'?document.querySelector('#daily-notes')?.dataset.date:'';
const writingIdentity=()=>writingOwner()&&writingDate()?writingOwner()+'-'+writingDate():'';
let writingView=null,writingListening=false;
const writingVisible=view=>view&&view===writingView&&view.key===writingIdentity();
const writingCall=(date,body)=>apiNetwork('/writing-assistant'+(body?'':'?date='+encodeURIComponent(date)),{
  silent:true,headers:{'X-Writing-Owner':state.me?.recordingScope||''},...(body?{method:'POST',body}:{})
});
function clearWriting() {
  if(!writingView)return;
  clearTimeout(writingView.timer);
  for(const row of writingView.rows)row.node.querySelector(':scope > .wa-card')?.remove();
  writingView=null;
}
function writingStatus(row,view) {
  const job=view.jobs?.get(row.source);
  if(job&&job.version!==row.version)return null;
  return job||{source:row.source,version:row.version,state:'offer',revision:0,account:row.account};
}
function drawWriting(view) {
  if(!writingVisible(view))return;
  for(const row of view.rows) {
    const status=writingStatus(row,view);
    const warning=view.error||(!status?'原文已更新，请刷新碎碎念。':'');
    const html=warning?'<button type="button" class="btn small text" data-writing="refresh">重新核对</button>':
      view.jobs?writingMarkup(status):'正在核对写作委托…';
    let box=row.node.querySelector(':scope > .wa-card');
    if(!html){box?.remove();continue;}
    if(!box) {
      box=document.createElement('div');box.className='wa-card';box.setAttribute('aria-live','polite');
      row.node.append(box);
    }
    if(box.writingHTML!==html) {
      box.writingHTML=html;
      box.innerHTML=html+'<div class="wa-feedback" role="status"></div>';
    }
    box.querySelector('.wa-feedback').textContent=warning||view.feedback.get(row.source)||'';
    for(const button of box.querySelectorAll('button'))button.disabled=view.busy;
  }
}
function writingReceived(view,result) {
  if(!writingVisible(view)||view.date!==result?.date)return;
  view.jobs=new Map(result.items.map(job=>[job.source,job]));
  view.error='';
  clearTimeout(view.timer);
  if(result.items.some(item=>item.state==='running')&&!document.hidden)
    view.timer=setTimeout(()=>void refreshWriting(),3200);
}
export async function refreshWriting() {
  const view=writingView;
  if(!writingVisible(view)||view.busy)return;
  const seq=++view.seq;
  try {
    const data=await writingCall(view.date);
    if(seq===view.seq)writingReceived(view,data);
  }catch(err) {
    if(seq===view.seq&&err.name!=='AbortError')view.error='请联网核对写作委托。';
  }
  drawWriting(view);
}
async function submitWriting(button) {
  const view=writingView;
  if(!writingVisible(view)||view.busy)return;
  const row=view.rows.find(x=>x.node.contains(button));
  if(!row)return;
  const action=button.dataset.writing,job=writingStatus(row,view);
  if(action==='refresh')return refreshWriting();
  if(!job||!view.jobs)return;
  const source=row.source;
  if(action==='copy'&&job.draft) {
    try {
      await navigator.clipboard.writeText(writingPlain(job.draft));
      view.feedback.set(source,'底稿已复制。');
    } catch{view.feedback.set(source,'无法访问剪贴板，请长按或选中底稿复制。');}
    drawWriting(view);return;
  }
  const seq=++view.seq;
  view.feedback.delete(source);view.busy=true;drawWriting(view);
  const body={action,source,version:row.version,revision:job.revision,value:button.dataset.value||''};
  try {
    const result=await writingCall(view.date,body);
    if(seq===view.seq)writingReceived(view,result);
  } catch(err) {
    if(!writingVisible(view))return;
    try {
      // 写入响应丢失时只能读回，不自动重发计费请求。
      const data=await writingCall(view.date);
      if(seq!==view.seq)return;
      writingReceived(view,data);
      if((view.jobs.get(source)?.revision||0)===body.revision)
        view.feedback.set(source,err.status===409?'原文或委托已变，请先刷新页面。':'未确认这次操作，请核对后再试。');
    }catch {view.error='暂时无法确认结果，请联网后再核对。';}
  }finally{
    if(seq===view.seq){view.busy=false;drawWriting(view);}
  }
}
function listenWriting() {
  if(writingListening)return;
  writingListening=true;
  document.addEventListener('click',event=>{
    const button=event.target.closest?.('.wa-card button[data-writing]');
    if(button){event.preventDefault();void submitWriting(button);}
  });
  window.addEventListener('haoduoyu-todos-reset',clearWriting);
  window.addEventListener('haoduoyu:session-ready',()=>{if(!writingVisible(writingView))clearWriting();});
  window.addEventListener('online',()=>void refreshWriting());
  window.addEventListener('focus',()=>{if(!document.hidden)void refreshWriting();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshWriting();});
}
export function mountWriting(root,items) {
  if(typeof document==='undefined'||!root.isConnected||root.id!=='daily-notes')return;
  const key=writingIdentity();
  if(!key){clearWriting();return;}
  const entries=new Map(items.map(item=>[item.id,item])),rows=[];
  for(const node of root.querySelectorAll('#notes-entry-list .note-entry-saved[data-note-entry]')) {
    const item=entries.get(node.dataset.noteEntry);
    const intent=item?.canEdit&&!item.deleted&&!item.dirty&&!item.pending&&item.version>0&&writingRequest(item.serverText??item.draft);
    if(!intent) {node.querySelector(':scope > .wa-card')?.remove();continue;}
    rows.push({source:item.id,version:item.version,node,account:intent.account});
  }
  if(!rows.length){clearWriting();return;}
  listenWriting();
  const fingerprint=rows.map(r=>r.source+':'+r.version).join('|');
  if(key!==writingView?.key||writingView.fingerprint!==fingerprint||writingView.root!==root) {
    clearWriting();
    writingView={key,root,date:root.dataset.date,rows,fingerprint,seq:0,busy:false,jobs:null,feedback:new Map()};
    void refreshWriting();
  } else writingView.rows=rows;
  drawWriting(writingView);
}
