import {e} from '../core/dom.mjs';
import {safeReviewUrl} from '../core/review-markdown.mjs';
import {shiftDay} from '../core/review-data.mjs';
import {accountRows,articleFigure,axes,beijing,compareWriters,dimensions,dimensionValues,inNumerator,metricNotes,metrics,riskTypes,selectRows,unknown,
  writerEligible,writerAccounts} from '../../shared/writer-performance.mjs';

// 写手排行榜跟着「内容复盘」顶上的账号走：选 V字 就只看 V字 的稿件，选 Z极客 就只看 Z极客，不合榜。
// 每个账号各记各的筛选、排序、展开了哪些；点开的明细也挂在账号下面，切号就收掉。
const writerFmt = v => v==null?'—':v.toLocaleString('zh-CN',{maximumFractionDigits:2});
const writerText = v => e(v||unknown);
const writerLink = (value,text) => {
  const url=safeReviewUrl(value);
  return url?`<a href="${e(url)}" target="_blank" rel="noopener noreferrer">${text} ↗</a>`:'';
};
// 主榜用三列比较，交叉比较保留原来的七列。
export const writerLead = ['阅读中位数','爆文率%','扑文率%'];
const writerCross = ['阅读中位数','有效','缺样本','爆文率%','扑文率%','估算阅读率%','总展现'];
const writerHeat = ['阅读中位数','爆文率%','扑文率%','总展现','估算阅读率%','千读赞','千读评','采样中位小时'];
const writerSampleKeys = new Set(['有效','平均阅读','阅读中位数','最高阅读','万读','十万读','总展现','采样中位小时','估算阅读率%','千读赞','千读评','爆','中','扑','爆文率%','扑文率%']);

export function writerDefaults(now = new Date()) {
  const today=beijing(now.toISOString()).slice(0,10);
  return {range:'30',start:shiftDay(today,-29),end:today,axis:'kind',heat:'阅读中位数',sort:'阅读中位数',direction:-1};
}
/** 这个账号的那一份界面状态。切到别的号：收掉上一个号点开的明细和填到一半的补充表单。 */
export function writerView(state,account,now) {
  state.views??=new Map();
  if(state.account!==account) {
    const previous=state.views.get(state.account);
    if(previous){
      previous.detail=null;previous.form=null;previous.proof=null;
      if(previous.saved==='updated')previous.saved=null;
      if(!previous.submitting?.apply)previous.submitting=null;
    }
    state.account=account;
  }
  if(!state.views.has(account))state.views.set(account,{
    filters:writerDefaults(now),rows:null,request:null,detail:null,open:new Set(),sections:new Set(),more:false,form:null,proof:null,
  });
  return state.views.get(account);
}
/** 读这个账号的榜单。回来得晚、这时已经换了号：只把结果记在它自己的账号下，返回 null，不许画到屏幕上。 */
export async function loadWriterRows(state,request,account) {
  const view=writerView(state,account);
  const ticket=view.request??={};
  view.readFailed=false;
  let rows;
  try {
    ticket.promise??=request('/review/writers?account='+encodeURIComponent(account));
    const result=await ticket.promise;
    // 回话里点了名的账号不对，或者夹着别的号的行：一律不要。
    if(!Array.isArray(result?.rows)||(result.account!==undefined&&result.account!==account))throw new Error('invalid writer response');
    rows=ticket.rows??=accountRows(result?.rows,account);
  } catch {
    if(view.request===ticket){view.request=null;view.readFailed=ticket;}
    return state.account===account&&view.readFailed===ticket?{failed:true}:null;
  }
  if(view.request!==ticket)return null;
  view.rows=rows;
  if(view.saved==='pending')view.saved='updated';
  return state.account===account?{rows}:null;
}

/** 先按账号限定稿件，再筛选、汇总、排名。榜上、明细里的每个数都出自这里。 */
export function writerBoardModel(allRows,account,f) {
  const rows=accountRows(allRows,account);
  const invalid=!f.start||!f.end||f.start>f.end;
  const matched=invalid?[]:selectRows(rows,f);
  const groups=matched.length?compareWriters(matched,{sort:f.sort,direction:f.direction}):[];
  const live=matched.filter(r=>r.live);
  const parts=live.length?compareWriters(live,f):[];
  return {account,rows,invalid,matched,groups,live,parts,total:metrics(matched),filters:f};
}
const writerSameCell = (a,b) => a&&b&&a.key===b.key&&a.writer===b.writer&&a.category===b.category&&a.scope===b.scope;
/** 明细指的是哪一格：scope 为 all（整个账号）、main（一位写手）、part（写手 × 分组）。找不到就是 null。 */
export function writerCell(model,detail) {
  if(!detail)return null;
  if(detail.scope==='all')return model.matched.length?model.total[detail.key]??null:null;
  const list=detail.scope==='part'?model.parts:model.groups;
  const group=list.find(g=>g.writer===detail.writer&&(detail.scope!=='part'||g.category===detail.category));
  return group?.m[detail.key]??null;
}

function writerSelect(key,label,pairs,f) {
  const options=pairs.map(([v,l])=>`<option value="${e(v)}" ${String(f[key]??'')===String(v)?'selected':''}>${e(l)}</option>`).join('');
  return `<label>${e(label)}<select class="input" name="${e(key)}">${options}</select></label>`;
}

function writerControls(model,view,tools='') {
  const f=model.filters,labels=k=>[...new Set(model.rows.flatMap(r=>dimensionValues(r,k)))].sort();
  const filter=k=>writerSelect(k,dimensions[k],[['','全部'],...labels(k).map(v=>[v,v])],f);
  const more=Object.keys(dimensions),chosen=more.filter(k=>f[k]).length;
  const dates=['start','end'].map(k=>`<label>${k==='start'?'从':'到'}<input class="input" name="${k}" type="date" value="${e(f[k])}"></label>`);
  return `<div class="writer-filters">${writerSelect('range','时间范围',[['7','近7天'],['30','近30天'],['90','近90天'],['custom','自定义']],f)}
    ${f.range==='custom'?dates.join(''):''}
    <button class="btn" type="button" data-writer-more aria-expanded="${view.more?'true':'false'}">筛选与排序${chosen?' · 已选 '+chosen+' 项':''}</button>
    ${chosen?'<button class="btn text" type="button" data-writer-clear>清空筛选</button>':''}</div>
    ${view.more?`<div class="writer-filters writer-filters-more">${tools}${more.map(filter).join('')}</div>`:''}`;
}
function writerSummary(model,view,tools) {
  const f=model.filters;
  return `<div class="writer-head"><div><h2>写手排行榜 · ${e(model.account)}</h2>
    <p class="review-note">${e(f.start)} 至 ${e(f.end)} · 北京时间</p></div>
    ${writerControls(model,view,tools)}</div>`;
}
function writerTotals(t,cell) {
  const figure=(k,label=k)=>`<span class="writer-total">${e(label)} ${cell({scope:'all',key:k},t[k],'<b>'+writerFmt(t[k].value)+'</b>')}</span>`;
  return `<p class="writer-totals">${figure('全部稿件','共')}${figure('实发')}${figure('有效')}${figure('缺样本')}</p>`;
}
function writerHighlight(groups,f) {
  const first=groups.filter(g=>g.rank===1);
  let title,note='以下稿件仍可查看，暂不排名。';
  if(!groups.length)title='当前没有符合排名条件的写手';
  else if(!first.length){
    title=`按${e(f.sort)}${f.direction===1?'从低到高':'从高到低'}查看`;
    note='只在阅读中位数从高到低时排名。';
  }else{
    const leader=first[0],median=writerFmt(leader.m.阅读中位数.value);
    const names=first.map(g=>e(g.writer)).join('、');
    const label=groups.length===1?'仅此一位达标':first.length>1?'并列第一':'第一';
    title=`${names} · ${label}　阅读中位数 ${median}`;
    const basis=first.length===1?`${leader.m.有效.value} 篇有效稿，`:'';
    note=`${basis}${groups.length} 位写手参评。按阅读中位数排名，单篇爆文对它的影响较小。`;
  }
  return `<div class="writer-highlight"><strong>${title}</strong><p class="review-note">${note}</p></div>`;
}
const writerMetric = (key,c) => writerFmt(c.value)+(key.endsWith('%')&&c.value!=null?'%':'');
/** 一位写手一行：电脑上排成表，手机上每行是一张卡片，数字旁边带着名字，不用横着拖。 */
function writerRows(groups,cols,cell,{scope,head=false,f,open,extra}) {
  const sortable=k=>`<button type="button" data-sort="${e(k)}" aria-label="按${e(k)}排序">${e(k.replace(/%$/,''))}` +
    `${f.sort===k?(f.direction===1?' ↑':' ↓'):''}</button>`;
  const body=groups.map(g=>{
    const id={scope,writer:g.writer,category:g.category},key=JSON.stringify([scope,g.writer,g.category]),shown=open?.has(key);
    const name=cell({...id,key:'全部稿件'},g.m.全部稿件,e(g.writer)+(scope==='part'?' <span class="writer-part">'+e(g.category)+'</span>':''));
    const figures='<div class="writer-figs">'+cols.map(k=>
      `<div class="writer-fig"><small>${e(k.replace(/%$/,''))}</small>${cell({...id,key:k},g.m[k],writerMetric(k,g.m[k]))}</div>`).join('')+'</div>';
    const toggle=extra?`<button class="btn text writer-toggle" type="button" data-writer-toggle="${e(key)}" aria-expanded="${
      shown?'true':'false'}">${shown?'收起':'全部指标'}</button>`:'';
    const all=extra&&shown?`<div class="writer-all">${extra.map(([title,keys])=>`<section><h4>${e(title)}</h4><div class="writer-grid">${
      keys.map(k=>`<div class="writer-fig"><small>${e(k)}</small>${cell({...id,key:k},g.m[k])}</div>`).join('')}</div></section>`).join('')}</div>`:'';
    const rank=head&&g.rank?`<span class="writer-place">第 ${g.rank} 名</span>`:'';
    const n=g.m.有效.value,reason=g.writer===unknown?'主笔待核实 · ':n<10?'样本少 · ':'';
    let sample='有效 '+n+' 篇';
    if(head)sample=cols.includes('有效')?reason.replace(/ · $/,''):cell({...id,key:'有效'},g.m.有效,reason+sample);
    return `<article class="writer-row${head&&g.rank===1?' is-first':''}"><div class="writer-who">${rank}${name}<small>${sample}</small></div>
      ${figures}${toggle}${all}</article>`;
  });
  const top=head?`<div class="writer-row writer-row-head" aria-hidden="false"><span>实际主笔</span>${
    cols.map(k=>`<span>${sortable(k)}</span>`).join('')}${extra?'<span></span>':''}</div>`:'';
  return `<div class="writer-table${head?' has-head':''}" data-writer-cols="${cols.length}">${top}${body.join('')}</div>`;
}
function writerHeatmap(model,cell) {
  const {groups,parts,filters:{axis,heat}}=model;
  const cols=[...new Set(parts.map(g=>g.category))].sort();
  const matrix=new Map(groups.map(g=>[g.writer,new Map()]));
  let max=1;
  for(const g of parts){matrix.get(g.writer)?.set(g.category,g);max=Math.max(max,g.m[heat].value||0);}
  const color=g=>{
    if(!g)return '<td>—</td>';
    const m=g.m,c=m[heat],n=m.有效.value,id={scope:'part',writer:g.writer,category:g.category};
    const info=`<small>有效 ${n} 篇${n&&n<10?' · 少':''}</small>`;
    const missing=m.缺样本.value?cell({...id,key:'缺样本'},m.缺样本,'缺 '+m.缺样本.value+' 篇'):'';
    return `<td data-shade="${Math.ceil((c.value||0)/max*6)}">${cell({...id,key:heat},c)}${info}${missing}</td>`;
  };
  const body=groups.filter(g=>matrix.get(g.writer).size).map(g=>`<tr><th>${e(g.writer)}</th>${cols.map(v=>color(matrix.get(g.writer).get(v))).join('')}</tr>`);
  return `<div class="writer-scroll"><table><thead><tr><th>主笔 × ${e(axes[axis])}</th>${cols.map(k=>`<th>${e(k)}</th>`).join('')}</tr></thead>
    <tbody>${body.join('')}</tbody></table></div>`;
}
const writerSection = (id,title,body,view,note='') => `<details class="writer-section" data-writer-section="${id}"${view.sections.has(id)?' open':''}>
  <summary><span>${e(title)}</span>${note?`<small>${e(note)}</small>`:''}</summary>${view.sections.has(id)?body:''}</details>`;
const writerNotes = `<p class="writer-notes">交稿按交稿日（缺时用存稿日），已发、待发追踪该批至今。采用率为已发 ÷ 交稿。
  实发、改题和阅读按实发日（北京时间）。只取满 24 小时后首次有阅读的那次记录；缺样本含尚未满期。采样中位小时按实际记录，原判时长可能不同。
  逐篇合并后计算，爆扑率只含本号已判稿。估算阅读率只用展现大于零的稿件，以总阅读除以对应总展现。千读互动只用阅读大于零且对应互动有记录的稿件。
  原题与备选同文优先算原题，缺原题也可认出备选。比较时只忽略内部前缀、四种角度标签和首尾空白。
  万读含十万读。正文按去标题、样本、备选、套路、图片和排版后的连续三字片段重复计数交集 ÷ 初稿片段，90% 起轻改，60% 起中改。
  审稿按交稿、正文按实发看覆盖，疑点和错误率分母为已审稿。风险按选中交稿或实发并集，一稿每类一次。— 表示待补或分母为零。
  有效不足 10 篇、主笔待核实的不排名次；阅读是 0 也算有效，不当成缺。</p>`;
// 保存回执与读取状态分别记录。即使下次 GET 失败，也不能再让用户确认同一笔补充。
function writerReceipt(account,view) {
  if(!view.saved)return '';
  const saved=account+' 的补充已保存。';
  if(view.readFailed)return saved+'榜单未刷新，无需重复提交。';
  return saved+(view.saved==='updated'?'榜单已更新。':'正在刷新榜单…');
}
function writerAlert(account,view) {
  if(!view.readFailed)return '';
  const message=writerReceipt(account,view)||(account+(view.rows?' 的榜单未刷新。':' 的榜单读取失败。'));
  return `<div class="writer-read-error" role="alert"><strong>${e(message)}${view.rows?'当前显示的是上次读取的数据。':''}</strong>
    <button class="btn" type="button" data-writer-retry>重试读取榜单</button></div>`;
}
function writerSupplement(account,view) {
  const v=view.form||{},input=(name,label,extra='')=>`<label>${e(label)}<input name="${name}" class="input" value="${e(v[name]||'')}" ${extra}></label>`;
  return `<form class="writer-proof" data-writer-form><input type="hidden" name="account" value="${e(account)}">
    <p class="review-note">补到 <strong>${e(account)}</strong> 名下（跟着顶上选的账号，要补另一个号先切过去）。已有的资料不会被盖掉。</p>
    <div class="writer-filters">${input('pgc_id','交稿编号','required')}${input('final_pgc_id','换号后实发编号')}${input('writer','核实的主笔')}${input('writer_model','型号')}
    ${writerSelect('type','风险类别',[['','暂不补'],['clear','已查无提示'],...riskTypes.map(t=>[t,t])],v)}
    ${input('quote','平台原话')}${input('source','证据来源')}${input('at','发现时间（北京）','type="datetime-local"')}</div>
    <button class="btn" type="submit" ${view.submitting?'disabled':''}>${view.proof?.ready?'确认补充':'先核对'}</button>
    <output aria-live="polite">${e(view.proof?.status||writerReceipt(account,view))}</output></form>`;
}
function writerBoard(model,view,links) {
  const f=model.filters;
  const cell=(id,c,content=writerFmt(c.value))=>{
    const n=links.push(id)-1;
    return `<button type="button" data-cell="${n}" title="${e(metricNotes[id.key]||'')}" ${c.list.length?'':'disabled'}>${content}</button>`;
  };
  const sortable=model.groups[0]?Object.keys(model.groups[0].m).slice(1):[];
  const tools=sortable.length?`${writerSelect('sort','排序',sortable.map(k=>[k,k]),f)}
    <button class="btn" type="button" data-writer-direction aria-label="排序方向">${f.direction===1?'从低到高 ↑':'从高到低 ↓'}</button>`:'';
  const head=writerSummary(model,view,tools);
  if(model.invalid)return head+'<p class="review-empty">请检查日期：开始不能晚于结束。</p>';
  if(!model.rows.length)return head+`<p class="review-empty">${e(model.account)} 还没有写手数据。这里不会拿另一个号的数来凑。</p>`;
  if(!model.matched.length)return head+`<p class="review-empty">${e(model.account)} 这段时间没有匹配的稿件。换个时间范围或清空筛选再看。</p>`;
  const keys=Object.keys(model.groups[0].m),edit=keys.indexOf('明确弃稿'),risk=keys.indexOf('核查覆盖%');
  const eligible=model.groups.filter(writerEligible),others=model.groups.filter(g=>!writerEligible(g));
  const cols=[f.sort,...writerLead.filter(k=>k!==f.sort)].slice(0,3);
  const rest=keys.slice(1,edit).filter(k=>!cols.includes(k)&&k!=='有效');
  const reading=rest.filter(k=>writerSampleKeys.has(k)),delivery=rest.filter(k=>!writerSampleKeys.has(k));
  const extra=[['阅读与互动',reading],['交稿与采用',delivery],['改稿与审稿',keys.slice(edit,risk)],['平台风险',keys.slice(risk)]];
  const table=groups=>writerRows(groups,cols,cell,{scope:'main',head:true,f,open:view.open,extra});
  const unranked=others.length&&eligible.length?writerSection('unranked','未参评 · '+others.length+' 组',
    view.sections.has('unranked')?table(others):'',view,'有效不足 10 篇或主笔待核实'):'';
  const cross=()=>`<div class="writer-filters">${writerSelect('axis','写手 ×',Object.entries(axes),f)}${
    writerSelect('heat','热力图看',writerHeat.map(k=>[k,k]),f)}</div>
    ${model.parts.length?
      writerHeatmap(model,cell)+'<h3>分组明细</h3>'+writerRows(model.parts,writerCross,cell,{scope:'part',f}):'<p class="review-empty">没有匹配的实发稿件</p>'}`;
  return head+`<section class="writer-rank" aria-label="${e(model.account)} 写手排行">
    ${writerHighlight(eligible,f)}
    ${table(eligible.length?eligible:others)}
    <p class="review-note writer-rank-note">主笔已核实、有效稿满 10 篇才参评。取发布满 24 小时后的首次阅读记录，爆文率和扑文率只算已判稿。点名字或数字看稿件。</p></section>`+
    unranked+writerTotals(model.total,cell)+
    writerSection('cross','交叉比较',view.sections.has('cross')?cross():'',view,model.live.length+' 篇实发，按分组看谁在哪类稿上更好')+
    writerSection('edit','改稿与审稿',view.sections.has('edit')?writerRows(model.groups,keys.slice(edit,risk),cell,{scope:'main',f}):'',view,'几位写手并排看')+
    writerSection('risk','平台风险记录',view.sections.has('risk')?writerRows(model.groups,keys.slice(risk),cell,{scope:'main',f}):'',view,'图片提示不归责主笔')+
    writerSection('notes','统计口径与缺失说明',writerNotes,view);
}

// ---------- 明细 ----------
function writerFullRecord(r) {
  const s=r.sample;
  const risk=r.risks?.map(i=>`<p>${e(i.type)} ·「${e(i.quote)}」 ${e(i.source)} · ${beijing(i.at)}</p>`).join('');
  return `<p>原题 · ${writerText(r.original)} ｜ 终题 · ${writerText(r.final)}（${e(r.titleChange)}）</p>
    <p>${e(r.account)} · 交稿编号 ${writerText(r.pgc_id)} · 实发编号 ${writerText(r.published&&(r.final_pgc_id||r.pgc_id))}</p>
    <p>${e(r.writer)} / ${writerText(r.writer_model)} · 计划 ${writerText(r.planned_writer)} · ${writerText(r.takeoverText)} · ${writerText(r.kind)}</p>
    <p>题材 ${writerText(r.topic)} · 来源 ${writerText(r.source)} ${writerLink(r.sample_url,'对标')} · 套路 ${writerText(r.pattern)}</p>
    <p>交稿版本 ${writerText(r.draft_version)} · 实发版本 ${writerText(r.final_version)}${r.history?' · '+e(r.history):''}</p>
    <p>配图 ${writerText(r.image_editor)} · 审稿 ${writerText(r.reviewer)} · ${r.audit?'疑点 '+Number(r.audit.suspect)+' / 确认错误 '+Number(r.audit.error):'审稿待补'}
    · 保留 ${r.retention==null?'—':writerFmt(r.retention*100)+'%'} ${r.discard_reason?'弃稿 · '+e(r.discard_reason):''}</p>
    <p>交稿 ${e(r.delivery||'待补')} · 实发（北京）${e(r.time||(r.pending?'待发':'待补'))} ${e(r.weekday)} ${e(r.weekPart)} ${e(r.slot)}</p>
    <p>采样 ${s?writerFmt(s.age_hours)+' 小时':'无满期样本'} ${s?.sampled_at?beijing(s.sampled_at):''} · 展现 ${writerFmt(s?.impressions)} · 阅读 ${writerFmt(s?.reads)}
    · 赞 ${writerFmt(s?.likes)} · 评论 ${writerFmt(s?.comments)} · ${writerText(r.verdict)} ${e(r.basis)}</p>
    ${risk||(r.risks?'<p>已查无提示</p>':'<p>风险未核查</p>')}`;
}
/** 这篇稿在这个数字里用到的是哪几个数，写成一句人话。 */
export function writerFigureLine(key,r,now=Date.now()) {
  const s=r.sample,n=writerFmt;
  if(key==='缺样本')return r.time&&now-Date.parse(r.time.replace(' ','T')+':00+08:00')<86400000?'发出还不到 24 小时，样本没到期':'满 24 小时后还没有阅读记录';
  if(key==='估算阅读率%')return `阅读 ${n(s?.reads)} ÷ 展现 ${n(s?.impressions)}`;
  if(key==='千读赞')return `赞 ${n(s?.likes)} ÷ 阅读 ${n(s?.reads)}`;
  if(key==='千读评')return `评论 ${n(s?.comments)} ÷ 阅读 ${n(s?.reads)}`;
  if(key==='总展现')return `展现 ${n(s?.impressions)}`;
  if(key==='采样中位小时')return `发布后 ${n(s?.age_hours)} 小时取的样`;
  if(['爆','中','扑','爆文率%','扑文率%'].includes(key))return `判定 ${r.verdict||'未判'} · 阅读 ${n(s?.reads)}`;
  if(writerSampleKeys.has(key))return `阅读 ${n(s?.reads)}`;
  if(['交稿','交稿日待补','已发','待发','采用率%','明确弃稿'].includes(key))
    return `交稿 ${r.delivery||'待补'} · ${r.published?'已发':r.discard_reason?'弃稿 · '+r.discard_reason:r.pending?'待发':'未发'}`;
  if(['标题覆盖%','原题','备选','人工改题','改题来源待补'].includes(key))return `标题 · ${r.titleChange}`;
  if(['正文覆盖%','平均保留%'].includes(key))return r.retention==null?'没有正文保留率':`正文保留 ${n(r.retention*100)}%`;
  if(['审稿覆盖%','事实疑点','事实疑点率%','确认错误','确认错误率%'].includes(key))
    return r.audit?`已审 · 疑点 ${r.audit.suspect?'有':'无'} · 确认错误 ${r.audit.error?'有':'无'}`:'还没有审稿记录';
  if(key==='核查覆盖%'||key==='未核查'||key==='已查无提示'||riskTypes.includes(key))
    return r.risks?(r.risks.length?'平台提示 · '+[...new Set(r.risks.map(i=>i.type))].join('、'):'已查无提示'):'风险未核查';
  return s?`阅读 ${n(s.reads)}`:r.published?'还没有满期样本':'';
}
function writerCheckText(key,c) {
  const n=c.list.length;
  if(c.value==null)return '— 表示分母是 0，或者要用的资料还没补上。下面是本来该算进来的稿件。';
  if(key==='阅读中位数'||key==='采样中位小时')return `下面 ${n} 篇从高到低排，标着「中间」的就是取到的那篇（两篇就取平均）。`;
  if(inNumerator(key,c.list[0]??{})!==null)return `${c.note}：下面 ${n} 篇是分母，标着「计入」的是分子。`;
  if(key==='平均保留%')return `把下面 ${n} 篇的正文保留百分比相加，再除以 ${n}。`;
  if(key==='平均阅读')return `${c.note}：把下面每篇的阅读相加，再除以 ${n} 篇。`;
  if(c.note&&/\//.test(c.note))return `${c.note}：下面每篇都写了用到的数，加起来就是这两个数。`;
  if(key==='总展现')return `下面 ${n} 篇的展现加起来就是这个数。`;
  if(key==='最高阅读')return n===1?'下面就是阅读最高的那一篇。':`下面 ${n} 篇并列最高。`;
  if(c.value===n)return `下面列的就是这 ${n} 篇。`;
  return `这个数出自下面 ${n} 篇。`;
}
export function writerDetailHtml(model,detail,now=Date.now(),notice='') {
  const c=writerCell(model,detail);
  if(!c)return '';
  const key=detail.key,f=model.filters,who=detail.scope==='all'?'全部写手':detail.writer;
  const note=key==='平均保留%'&&c.list.length?writerFmt(c.list.reduce((sum,r)=>sum+r.retention*100,0))+'% / '+c.list.length:c.note;
  const figure=r=>articleFigure(key,r);
  const list=[...c.list].sort((a,b)=>{
    const x=figure(a),y=figure(b);
    return x!=null&&y!=null&&x!==y?y-x:String(b.time||b.delivery||'').localeCompare(String(a.time||a.delivery||''));
  });
  const middle=new Set();
  if((key==='阅读中位数'||key==='采样中位小时')&&list.length){const n=list.length;middle.add(list[Math.floor(n/2)]).add(list[Math.floor((n-1)/2)]);}
  const lacking=writerSampleKeys.has(key)?writerCell(model,{...detail,key:'缺样本'}):null;
  const gap=lacking?.value?`<p class="writer-detail-gap">另有 ${lacking.value} 篇实发稿还没有满期样本，没算进这个数。
    <button class="btn text" type="button" data-writer-jump="缺样本">看这 ${lacking.value} 篇</button></p>`:'';
  const item=r=>{
    const counted=inNumerator(key,r),mark=middle.has(r)?'<span class="writer-mark">中间</span>':counted?'<span class="writer-mark">计入</span>':'';
    const line=[writerFigureLine(key,r,now),r.time?'实发 '+r.time:r.delivery?'交稿 '+r.delivery:'',detail.scope==='all'?r.writer:'']
      .filter(Boolean).map(e).join(' · ');
    return `<li class="writer-detail-item"><p class="writer-detail-title"><strong>${
      writerText(r.final||r.original)}</strong>${mark} ${writerLink(r.url,'原文')}</p>
      <p class="writer-detail-line">${line}</p><details><summary>这篇的全部资料</summary>${writerFullRecord(r)}</details></li>`;
  };
  const fact=(k,v)=>`<div><dt>${e(k)}</dt><dd>${v}</dd></div>`;
  return `<div class="writer-detail-body"><div class="writer-detail-head"><button class="btn" type="button" data-writer-close>← 返回榜单</button>
    <span class="review-note">${e(model.account)} · 写手排行榜</span>
    <button class="btn text" type="button" data-writer-close aria-label="关闭明细">关闭 <span aria-hidden="true">×</span></button>${notice}</div>
    <h2 id="writer-detail-title">${e(who)}${detail.scope==='part'?' · '+e(detail.category):''} · ${e(key)}</h2>
    <p class="writer-detail-value"><strong>${writerFmt(c.value)}</strong>${note?` <span>${e(note)}</span>`:''}</p>
    <dl class="writer-detail-facts">${fact('账号',e(model.account))}${fact('写手',e(who))}${detail.scope==='part'?fact(axes[f.axis]||'分组',e(detail.category)):''}
      ${fact('时间',e(f.start)+' 至 '+e(f.end)+'（北京时间）')}${fact('口径',e(metricNotes[key]||''))}${fact('怎么核对',e(writerCheckText(key,c)))}</dl>
    ${gap}<h3>对应文章 · ${list.length} 篇</h3>
    ${list.length?`<ol class="writer-detail-list">${list.map(item).join('')}</ol>`:'<p class="review-empty">没有对应的稿件。</p>'}</div>`;
}

/** 复盘资料重新读过了：各账号的榜单也要重新问一次。手里那份先留着画，新的回来再换。 */
export function writerRefresh(state,account=state?.account) {
  // 也要处理在驾驶舱或文章详情切换账号后，再回到原账号的情况。
  if(state&&state.account!==account)writerView(state,account);
  for(const view of state?.views?.values()||[])view.request=null;
}
/** 整块的字符串：榜单 + 明细用的空对话框。links 里按顺序记着每个能点的数字指的是哪一格。 */
export function writerBoardHtml(model,view,links=[]) {
  const receipt=writerReceipt(model.account,view);
  const notice=writerAlert(model.account,view)||(receipt&&!view.sections.has('proof')?`<p role="status">${e(receipt)}</p>`:'');
  return notice+writerBoard(model,view,links)+
    writerSection('proof','补充主笔、换号关联或风险证据',writerSupplement(model.account,view),view)+
    '<dialog class="writer-detail" aria-labelledby="writer-detail-title"></dialog>';
}

function writerDialog(model,view,detail) {
  return writerDetailHtml(model,detail,Date.now(),writerAlert(model.account,view));
}
function writerBind(node,request,state,account,view,model,links,paint) {
  const f=view.filters,dialog=node.querySelector('dialog.writer-detail');
  const show=detail=>{
    const html=writerDialog(model,view,detail);
    if(!html){view.detail=null;if(dialog.open)dialog.close();return;}
    view.detail=detail;dialog.innerHTML=html;
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
  };
  node.onchange=({target:t})=>{
    if(!t.name)return;
    if(t.closest('[data-writer-form]')){view.form=Object.fromEntries(new FormData(t.form));view.proof=null;return;}
    f[t.name]=t.name==='direction'?Number(t.value):t.value;
    if(t.name==='range'&&t.value!=='custom'){f.end=beijing(new Date().toISOString()).slice(0,10);f.start=shiftDay(f.end,1-Number(t.value));}
    if(t.name==='sort')f.direction=-1;
    paint();
  };
  node.oninput=({target:t})=>{
    const form=t.closest?.('[data-writer-form]');
    if(!form)return;
    view.form=Object.fromEntries(new FormData(form));
    if(view.saved==='updated')view.saved=null;
    if(view.submitting&&!view.submitting.apply){
      view.submitting=null;
      form.querySelector('button[type=submit]').disabled=false;
    }
    view.proof=null;
    form.querySelector('button[type=submit]').textContent='先核对';
    form.querySelector('output').textContent=writerReceipt(account,view);
  };
  node.onclick=event=>{
    if(event.target===dialog){dialog.close();return;}
    const b=event.target.closest('button');
    if(!b||b.type==='submit')return;
    if(b.dataset.writerRetry!==undefined&&view.readFailed&&state.node===node&&state.account===account)
      return mountWriters(node,request,state,account);
    if(b.dataset.writerClose!==undefined){dialog.close();return;}
    if(b.dataset.writerJump){show({...view.detail,key:b.dataset.writerJump});return;}
    if(b.dataset.cell!=null){view.from=links[b.dataset.cell];show(links[b.dataset.cell]);return;}
    if(b.dataset.sort){f.direction=f.sort===b.dataset.sort?-f.direction:-1;f.sort=b.dataset.sort;paint();return;}
    if(b.dataset.writerDirection!==undefined){f.direction=-f.direction;paint();return;}
    if(b.dataset.writerMore!==undefined){view.more=!view.more;paint();return;}
    if(b.dataset.writerClear!==undefined){for(const k of Object.keys(dimensions))delete f[k];paint();return;}
    if(b.dataset.writerToggle){view.open.has(b.dataset.writerToggle)?view.open.delete(b.dataset.writerToggle):view.open.add(b.dataset.writerToggle);paint();}
  };
  // 关掉明细：账号、筛选、排序、页面位置都没动过；焦点回到刚才点的那个数字上。
  dialog.onclose=()=>{
    const from=view.from;view.detail=null;view.from=null;
    const at=links.findIndex(id=>writerSameCell(id,from));
    if(at>=0)node.querySelector(`[data-cell="${at}"]`)?.focus({preventScroll:true});
  };
  for(const section of node.querySelectorAll('[data-writer-section]'))section.ontoggle=()=>{
    const id=section.dataset.writerSection,was=view.sections.has(id);
    if(section.open===was)return;
    section.open?view.sections.add(id):view.sections.delete(id);
    paint();
  };
  bindWriterSupplement(node,request,state,account,view);
}
function bindWriterSupplement(node,request,state,account,view) {
  const form=node.querySelector('[data-writer-form]');
  const current=()=>state.account===account&&state.node===node&&form?.isConnected;
  if(form)form.onsubmit=async event=>{
    event.preventDefault();
    if(!current()||view.submitting)return;
    const status=form.querySelector('output'),save=form.querySelector('button[type=submit]');
    const say=text=>{
      view.proof={...view.proof,status:text};
      if(current())status.textContent=text;
      else if(state.account===account)state.node?.paintWriterBoard?.();
    };
    const fields=new FormData(form);
    const {type,quote,source,at,...record}=Object.fromEntries([...fields].map(([k,v])=>[k,v.trim()]).filter(([,v])=>v));
    // 账号只认顶上选的这一个，表单里改不了，也不会带着上一个号的内容发出去。
    record.account=account;
    if(type==='clear')record.risks=[];
    else if(type) {
      if(!quote||!source||!at){say('请填写平台原话、证据来源和发现时间');return}
      record.risks=[{type,quote,source,at:at+':00+08:00'}];
    }
    if(!record.pgc_id||Object.keys(record).length<3){say('请填写交稿编号和补充资料');return}
    const fingerprint=JSON.stringify(record),apply=view.proof?.ready===fingerprint;
    const proof=view.proof,draft=view.form??=Object.fromEntries(fields);
    const unchanged=()=>proof===view.proof&&draft===view.form;
    const submission=view.submitting={apply};
    save.disabled=true;
    let result;
    try {
      result=await request('/review/writers',{method:'POST',body:{record,apply}});
      if(view.submitting!==submission)return;
    }catch{
      if(view.submitting===submission&&unchanged())say('提交失败，请检查权限与资料后重试');
      return;
    }finally{
      if(view.submitting===submission){
        view.submitting=null;
        if(state.account===account&&state.node)
          for(const button of state.node.querySelectorAll('[data-writer-form] button[type=submit]'))button.disabled=false;
      }
    }
    // 写入已经结束。只作废这个账号的旧读请求，切回来时用当前节点重读，保留后来输入的内容。
    if(result.applied){
      view.request=null;view.readFailed=false;view.saved='pending';
      if(unchanged()){view.form=null;view.proof=null;}
      if(state.account===account&&state.node&&state.node.isConnected!==false)return mountWriters(state.node,request,state,account);
      return;
    }
    // 核对回包属于这份草稿。页面重画时把结果放到新表单，换号或改过内容就丢弃。
    if(!unchanged()||state.account!==account)return;
    if(result.conflicts.length)say('有冲突，保留原记录 · '+result.conflicts.join('、'));
    else if(!result.changed)say('已有相同资料');
    else {
      view.proof={ready:fingerprint};
      say(result.missing.includes('review_article')?account+' 还没有对应稿件，请核实编号。':'核对通过，确认后将补充到 '+account+'。');
      save.textContent='确认补充';
    }
  };
}
/** 画这个账号的写手排行榜。node 每次整页重画都会换新的；state 由页面控制器留着，换登录才丢。 */
export async function mountWriters(node,request,state={},account=state.account) {
  state.node=node;
  if(!writerAccounts.includes(account)) {
    state.account=account;
    node.innerHTML=`<p class="review-empty">写手排行榜只统计 ${writerAccounts.map(e).join(' 和 ')}，当前查看的是 ${e(account||'未选账号')}。</p>`;
    return;
  }
  const view=writerView(state,account);
  const mount=state.mount={};
  const current=()=>state.mount===mount&&state.node===node&&state.account===account;
  function paint() {
    if(!current())return;
    const keep=[...node.querySelectorAll('.writer-scroll')].map(el=>el.scrollLeft),inside=node.querySelector('dialog.writer-detail')?.scrollTop||0;
    const focused=node.ownerDocument?.activeElement;
    const editing=focused?.closest?.('[data-writer-form]')&&focused.name;
    const model=writerBoardModel(view.rows,account,view.filters),links=[];
    node.dataset.writerAccount=account;
    node.innerHTML=writerBoardHtml(model,view,links);
    node.querySelectorAll('.writer-scroll').forEach((el,i)=>{el.scrollLeft=keep[i]||0;});
    writerBind(node,request,state,account,view,model,links,paint);
    if(view.detail) {
      const dialog=node.querySelector('dialog.writer-detail'),html=writerDialog(model,view,view.detail);
      if(html){dialog.innerHTML=html;dialog.showModal();dialog.scrollTop=inside;}
      else view.detail=null;
    } else if(editing) {
      const field=node.querySelector('[data-writer-form]')?.elements.namedItem(editing);
      field?.focus({preventScroll:true});
      if(focused.selectionStart!=null)field?.setSelectionRange(focused.selectionStart,focused.selectionEnd);
    }
  }
  node.paintWriterBoard=paint;
  // 这个号读过：先画手里这份（同一个号，不会串），新的回来再换上。没读过就老实说正在读。
  const shown=view.rows;
  view.readFailed=false;
  if(shown)paint();
  else {node.dataset.writerAccount=account;node.innerHTML=`<p class="review-status hdy-wait" role="status" aria-live="polite">正在读取 ${e(account)} 的写手排行榜…</p>`;}
  const result=await loadWriterRows(state,request,account);
  if(!result||!current())return;
  if(result.failed) {
    if(view.rows){paint();return;}
    node.innerHTML=writerAlert(account,view);
    node.querySelector('button').onclick=()=>current()&&mountWriters(node,request,state,account);
    return;
  }
  // 和刚画的是同一份就不重画，免得把正在填的表单、正在看的明细顶掉。
  if(result.rows!==shown)paint();
}
