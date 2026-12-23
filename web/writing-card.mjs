import {e} from './core/dom.mjs';

const writingIcon=`<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1Z"/>
  <path d="m14 6 4 4M13 21h8"/></svg>`;
const writeButton=(action,label,main=false,value='')=>`<button class="btn small ${main?'primary':'text'}" type="button"
  data-writing="${action}" data-value="${e(String(value))}">${e(label)}</button>`;
const writeRow=(...buttons)=>`<div class="wa-actions">${buttons.join('')}</div>`;
const writeHead=(label,account)=>`<div class="wa-head">${writingIcon}<strong>${e(label)}</strong>${account?`<span>${e(account)}</span>`:''}</div>`;
const writeText=text=>`<div class="wa-text">${e(text)}</div>`;
const stopWriting=()=>writeButton('dismiss','停止');
function offerWriting(job) {
  const message=job.account?'我会先查这个账号写过的文章，再准备开头和提纲。':'这篇发在哪个账号？我会先查它的旧稿，再准备开头和提纲。';
  const actions=job.account?[writeButton('start','准备底稿',true,job.account)]:
    [writeButton('start','用 V字',true,'V字'),writeButton('start','用 Z极客',true,'Z极客')];
  return writeHead('写作委托',job.account)+writeText(message)+
    writeRow(...actions,writeButton('dismiss','仅记录'))+'<div class="wa-meta">确认后使用站内 AI，计入用量。不会自动发布。</div>';
}
function writingEvidence(job) {
  if(!job.sources?.length)return '<div class="wa-meta">未找到可参考的旧稿或手册，仅按你的委托起草。</div>';
  return `<details class="wa-refs"><summary>参考资料 · ${job.sources.length}</summary>${job.sources.map(s=>
    `<div>${e(s.label)}${s.detail?`<small>${e(s.detail)}</small>`:''}</div>`).join('')}</details>`;
}
function writingResult(job) {
  const d=job.draft,adopted=job.state==='adopted';
  const body=`<div class="wa-title">${e(d.title)}</div>${writeText(d.opening)}
    <ol>${d.outline.map(s=>`<li>${e(s)}</li>`).join('')}</ol>${writingEvidence(job)}`;
  const copy=writeButton('copy','复制底稿',adopted);
  return writeHead(adopted?'已采用 · 未发布':'底稿已备好',job.account)+(adopted?
    `<details class="wa-view"><summary>${e(d.title)}</summary>${body+writeRow(copy)}</details>`:
    body+writeRow(writeButton('adopt','采用这版',true),copy,job.options?.length?writeButton('reselect','换个方向'):''));
}
export function writingMarkup(job) {
  if(job.state==='offer')return offerWriting(job);
  if(job.state==='question')return writeHead('选个写作方向',job.account)+writeText(job.question)+
    writeRow(...job.options.map((value,index)=>writeButton('choose',value,index===0,index)),stopWriting())+writingEvidence(job);
  if(job.state==='running')return writeHead('正在准备底稿…',job.account)+
    writeText('可以先离开，稍后在这条碎碎念下查看。')+writeRow(stopWriting());
  if(job.state==='failed')return writeHead('底稿还没完成',job.account)+writeText(job.message)+
    writeRow(writeButton('retry','重新准备',true),stopWriting())+'<div class="wa-meta">重试可能再次计入 AI 用量。</div>';
  if(job.state==='ready'||job.state==='adopted')return writingResult(job);
  return '';
}
export function writingPlain(draft) {
  return [draft.title,draft.opening,draft.outline.map((s,i)=>(i+1)+'. '+s).join('\n')].join('\n\n');
}
