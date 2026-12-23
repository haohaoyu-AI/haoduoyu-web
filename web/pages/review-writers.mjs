import {e} from '../core/dom.mjs';
import {safeReviewUrl} from '../core/review-markdown.mjs';
import {shiftDay} from '../core/review-data.mjs';
import {axes,beijing,compareWriters,dimensions,dimensionValues,riskTypes,selectRows,unknown} from '../../shared/writer-performance.mjs';

const fmt = v => v==null?'—':v.toLocaleString('zh-CN',{maximumFractionDigits:2});
const fieldText = v => e(v||unknown);
const labels = (rows,k) => [...new Set(rows.flatMap(r=>dimensionValues(r,k)))];
const link = (value,text) => {
  const url=safeReviewUrl(value);
  return url?`<a href="${e(url)}" target="_blank" rel="noopener noreferrer">${text} ↗</a>`:'';
};
const highlight = ['阅读中位数','有效','缺样本','采样中位小时','总展现','估算阅读率%','千读赞','千读评','爆文率%','扑文率%'];
const heatKeys = ['阅读中位数','爆文率%','扑文率%','总展现','估算阅读率%','千读赞','千读评','采样中位小时'];
function article(r) {
  const s=r.sample;
  const risk=r.risks?.map(i=>`<p>${e(i.type)} ·「${e(i.quote)}」 ${e(i.source)} · ${beijing(i.at)}</p>`).join('');
  return `<article><strong>${fieldText(r.final||r.original)}</strong> ${link(r.url,'原文')}
    <p>原题 · ${fieldText(r.original)} ｜ 终题 · ${fieldText(r.final)}（${r.titleChange}）</p>
    <p>${e(r.account)} · 交稿编号 ${fieldText(r.pgc_id)} · 实发编号 ${fieldText(r.published&&(r.final_pgc_id||r.pgc_id))}</p>
    <p>${e(r.writer)} / ${fieldText(r.writer_model)} · 计划 ${fieldText(r.planned_writer)} · ${fieldText(r.takeoverText)} · ${fieldText(r.kind)}</p>
    <p>题材 ${fieldText(r.topic)} · 来源 ${fieldText(r.source)} ${link(r.sample_url,'对标')} · 套路 ${fieldText(r.pattern)}</p>
    <p>交稿版本 ${fieldText(r.draft_version)} · 实发版本 ${fieldText(r.final_version)}${r.history?' · '+e(r.history):''}</p>
    <p>配图 ${fieldText(r.image_editor)} · 审稿 ${fieldText(r.reviewer)} · ${r.audit?'疑点 '+Number(r.audit.suspect)+' / 确认错误 '+Number(r.audit.error):'审稿待补'}
    · 保留 ${r.retention==null?'—':fmt(r.retention*100)+'%'} ${r.discard_reason?'弃稿 · '+e(r.discard_reason):''}</p>
    <p>交稿 ${r.delivery||'待补'} · 实发（北京）${r.time||(r.pending?'待发':'待补')} ${e(r.weekday)} ${e(r.weekPart)} ${e(r.slot)}</p>
    <p>采样 ${s?s.age_hours+' 小时':'无满期样本'} ${s?.sampled_at?beijing(s.sampled_at):''} · 展现 ${fmt(s?.impressions)} · 阅读 ${fmt(s?.reads)}
    · 赞 ${fmt(s?.likes)} · 评论 ${fmt(s?.comments)} · ${fieldText(r.verdict)} ${e(r.basis)}</p>
    ${risk||(r.risks?'已查无提示':'风险未核查')}</article>`;
}
function select(key,label,pairs,f) {
  const options=pairs.map(([v,l])=>`<option value="${e(v)}" ${f[key]===v?'selected':''}>${e(l)}</option>`).join('');
  return `<label>${e(label)}<select class="input" name="${key}">${options}</select></label>`;
}
function controls(rows,f,open) {
  const filter=k=>select(k,dimensions[k],[['','全部'],...labels(rows,k).sort().map(v=>[v,v])],f);
  const top=['writer','kind','slot'];
  const more=Object.keys(dimensions).filter(k=>!top.includes(k));
  const dates=['start','end'].map(k=>`<label>${k==='start'?'从':'到'}<input class="input" name="${k}" type="date" value="${e(f[k])}"></label>`);
  return `<section class="review-panel"><div class="review-panel-head"><h2>写手排行榜</h2>
    <span class="review-note">V字 + Z极客 · 北京时间</span></div>
    <div class="writer-controls">${select('range','时间范围',[['7','近7天'],['30','近30天'],['90','近90天'],['custom','自定义']],f)}
    ${f.range==='custom'?dates.join(''):''}${top.map(filter).join('')}</div>
    <details ${open?'open':''} class="writer-more"><summary>更多筛选 · ${more.filter(k=>f[k]).length} 项已选</summary>
    <div class="writer-controls">${more.map(filter).join('')}</div></details>
    <p class="review-note">${e(f.start)} 至 ${e(f.end)} · 点列名排序，点数字或主笔查看稿件。</p>
    <details><summary>统计口径与缺失说明</summary>交稿按交稿日（缺时用存稿日），已发、待发追踪该批至今。采用率为已发 / 交稿。
    实发、改题和阅读按实发日。只取满24小时后首次有阅读的快照。缺样本含尚未满期。采样中位小时按实际记录，原判时长可能不同。
    逐篇合并后计算，爆扑率只含各号已判稿。估算阅读率只用展现大于零的稿件，以总阅读除以对应总展现。千读互动只用阅读大于零且对应互动有记录的稿件。
    原题与备选同文优先算原题，缺原题也可认出备选。比较时只忽略内部前缀、四种角度标签和首尾空白。
    万读含十万读。正文按去标题、样本、备选、套路、图片和排版后的连续三字片段重复计数交集 / 初稿片段，90% 起轻改，60% 起中改。
    审稿按交稿、正文按实发看覆盖，疑点和错误率分母为已审稿。风险按选中交稿或实发并集，一稿每类一次。— 表示待补或分母为零。</details></section>`;
}
function table(groups,cols,cell,f,axis='') {
  const heads=cols.map(k=>`<th><button data-sort="${e(k)}">${e(k)}${f.sort===k?(f.direction===1?' ↑':' ↓'):' ↕'}</button></th>`);
  const body=groups.map(g=>{
    const n=g.m.有效.value;
    const label=`${e(g.writer)}${axis?'<small>'+e(g.category)+'</small>':''}`;
    const count=n===0?'无有效样本':n<10?'样本少 · '+n+' 篇':n+' 篇';
    return `<tr><th>${cell('全部稿件',g.m.全部稿件,label)}<small>${g.rank?'第 '+g.rank+' 名 · ':''}${count}</small></th>
      ${cols.map(k=>`<td>${cell(k,g.m[k])}</td>`).join('')}</tr>`;
  });
  return `<div class="writer-scroll"><table><thead><tr><th>实际主笔${axis?' × '+axes[axis]:''}</th>${heads.join('')}</tr></thead>
    <tbody>${body.join('')}</tbody></table></div>`;
}
function heatmap(groups,parts,cell,{axis,heat}) {
  const cols=[...new Set(parts.map(g=>g.category))].sort();
  const matrix=new Map(groups.map(g=>[g.writer,new Map()]));
  let max=1;
  for(const g of parts) {
    matrix.get(g.writer).set(g.category,g.m);
    max=Math.max(max,g.m[heat].value||0);
  }
  function color(m) {
    if(!m)return '<td>—</td>';
    const c=m[heat],n=m.有效.value;
    const info=`<small>${n} 篇${n&&n<10?' · 少':''}</small><small>${fmt(m.采样中位小时.value)} 小时</small>`;
    const shade=Math.ceil((c.value||0)/max*6);
    const missing=m.缺样本.value?cell('缺样本',m.缺样本,'缺 '+m.缺样本.value+' 篇'):'';
    return `<td data-shade="${shade}">${cell(heat,c,fmt(c.value)+info)}${missing}</td>`;
  }
  const body=groups.map(g=>`<tr><th>${e(g.writer)}</th>${cols.map(v=>color(matrix.get(g.writer).get(v))).join('')}</tr>`);
  return `<div class="writer-scroll"><table><thead><tr><th>主笔 × ${axes[axis]}</th>${cols.map(k=>`<th>${e(k)}</th>`).join('')}</tr></thead>
    <tbody>${body.join('')}</tbody></table></div>`;
}
function board(rows,f,links) {
  const cell=(k,c,content=fmt(c.value))=>{
    const id=links.push([k,c])-1;
    return `<button data-cell="${id}" title="${e(c.note)}" ${c.list.length?'':'disabled'}>${content}</button>`;
  };
  const groups=compareWriters(rows,{sort:f.sort,direction:f.direction});
  const keys=Object.keys(groups[0].m);
  const edit=keys.indexOf('明确弃稿'),risk=keys.indexOf('核查覆盖%');
  const main=[...highlight,...keys.slice(1,edit).filter(k=>!highlight.includes(k))];
  const live=rows.filter(r=>r.live);
  const parts=compareWriters(live,f);
  return `<section class="review-panel"><h2>两号合榜 · ${rows.length} 稿</h2>
    <p class="review-note">默认按阅读中位数降序，不足 10 篇或主笔待核实不列名次。展现量与采样时长也会影响阅读。</p>
    ${table(groups,main,cell,f)}</section>
    <section class="review-panel"><h2>交叉比较 · ${live.length} 篇实发</h2><div class="writer-controls">
    ${select('axis','写手 ×',Object.entries(axes),f)}${select('heat','热力图',heatKeys.map(k=>[k,k]),f)}</div>
    ${parts.length?heatmap(groups,parts,cell,f)+'<h3>分组明细</h3>'+table(parts,highlight,cell,f,f.axis):'没有匹配的实发稿件'}</section>
    <section class="review-panel"><h2>改稿与审稿</h2>${table(groups,keys.slice(edit,risk),cell,f)}
    <h3>风险记录 · 图片提示不归责主笔</h3>${table(groups,keys.slice(risk),cell,f)}</section>`;
}
function supplement() {
  return `<details class="review-panel writer-proof"><summary>补充主笔、换号关联或风险证据</summary>
    <form><div class="writer-controls">
    <label>账号<select name="account" class="input"><option>V字</option><option>Z极客</option></select></label>
    <label>交稿编号<input name="pgc_id" class="input" required></label><label>换号后实发编号<input name="final_pgc_id" class="input"></label>
    <label>核实的主笔<input name="writer" class="input"></label><label>型号<input name="writer_model" class="input"></label>
    ${select('type','风险类别',[['','暂不补'],['clear','已查无提示'],...riskTypes.map(t=>[t,t])],{})}
    <label>平台原话<input name="quote" class="input"></label><label>证据来源<input name="source" class="input"></label>
    <label>发现时间（北京）<input type="datetime-local" name="at" class="input"></label></div>
    <button class="btn" type="submit">先核对</button> <output aria-live="polite"></output></form></details>`;
}
function bindSupplement(node,request,refresh) {
  const form=node.querySelector('form'),status=form.querySelector('output'),save=form.querySelector('button');
  let preview='';
  form.oninput=()=>{preview='';save.textContent='先核对';status.textContent=''};
  form.onsubmit=async event=>{
    event.preventDefault();
    const {type,quote,source,at,...record}=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,v.trim()]).filter(([,v])=>v));
    if(type==='clear')record.risks=[];
    else if(type) {
      if(!quote||!source||!at){status.textContent='请填写平台原话、证据来源和发现时间';return}
      record.risks=[{type,quote,source,at:at+':00+08:00'}];
    }
    if(!record.pgc_id||Object.keys(record).length<3){status.textContent='请填写交稿编号和补充资料';return}
    const fingerprint=JSON.stringify(record),apply=preview===fingerprint;
    save.disabled=true;
    try {
      const result=await request('/review/writers',{method:'POST',body:{record,apply}});
      if(result.conflicts.length)status.textContent='有冲突，保留原记录 · '+result.conflicts.join('、');
      else if(result.applied)await refresh();
      else if(!result.changed)status.textContent='已有相同资料';
      else {
        preview=fingerprint;
        status.textContent=result.missing.includes('review_article')?'网站还没有对应稿件，请核实编号。':'核对通过，确认后将补充缺失资料。';
        save.textContent='确认补充';
      }
    }catch{status.textContent='提交失败，请检查权限与资料后重试'}
    finally{save.disabled=false}
  };
}
function bindReport(node,links,f,paint) {
  node.onchange=({target:t})=>{
    if(t.closest('form')||!t.name)return;
    f[t.name]=t.value;
    if(t.name==='range'&&t.value!=='custom'){
      f.end=beijing(new Date().toISOString()).slice(0,10);f.start=shiftDay(f.end,1-Number(t.value));
    }
    paint();
  };
  node.onclick=event=>{
    const b=event.target.closest('button');
    if(!b||b.closest('form'))return;
    if(b.dataset.sort) {
      const wrap=b.closest('.writer-scroll'),index=[...node.querySelectorAll('.writer-scroll')].indexOf(wrap),left=wrap.scrollLeft;
      f.direction=f.sort===b.dataset.sort?-f.direction:-1;f.sort=b.dataset.sort;
      paint();node.querySelectorAll('.writer-scroll')[index].scrollLeft=left;return;
    }
    const dialog=node.querySelector('dialog');
    if(b.dataset.cell==null){dialog.close();return}
    const [k,c]=links[b.dataset.cell];
    dialog.innerHTML=`<button class="btn">关闭</button> <b>${e(k)} · ${c.list.length}篇 ${e(c.note)}</b>${c.list.map(article).join('')}`;
    dialog.showModal();dialog.scrollTop=0;
  };
}
export async function mountWriters(node,request,state={}) {
  const today=beijing(new Date().toISOString()).slice(0,10);
  const f=state.filters??={range:'30',start:shiftDay(today,-29),end:today,axis:'kind',heat:'阅读中位数',sort:'阅读中位数',direction:-1};
  let rows;
  try{({rows}=await (state.request??=request('/review/writers')))}
  catch{
    state.request=null;node.innerHTML='<button class="btn">读取失败，重试</button>';
    node.firstChild.onclick=()=>mountWriters(node,request,state);return;
  }
  function paint() {
    const matched=selectRows(rows,f),links=[];
    const invalid=!f.start||!f.end||f.start>f.end;
    const result=invalid?'请检查日期':matched.length?board(matched,f,links):'这段时间没有匹配的稿件';
    const form=node.querySelector('.writer-proof');
    node.innerHTML=controls(rows,f,node.querySelector('.writer-more')?.open)+result+'<dialog aria-label="文章明细"></dialog>';
    if(form)node.append(form);
    else {
      node.insertAdjacentHTML('beforeend',supplement());
      bindSupplement(node,request,async()=>{
        state.request=null;node.innerHTML='<p>资料已补充，正在更新…</p>';await mountWriters(node,request,state);
      });
    }
    bindReport(node,links,f,paint);
  }
  paint();
}
