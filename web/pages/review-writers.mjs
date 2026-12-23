import {e} from '../core/dom.mjs';
import {safeReviewUrl} from '../core/review-markdown.mjs';
import {shiftDay} from '../core/review-data.mjs';
import {metrics,selectRows,dimensions,beijing} from '../../shared/writer-performance.mjs';
const fmt=v=>v==null?'—':v.toLocaleString('zh-CN',{maximumFractionDigits:2});
const values=(rows,k)=>[...new Set(rows.map(r=>r[k]||'待补'))];
const show=v=>e(v??'待补');
function article(r){
 const s=r.sample,url=safeReviewUrl(r.url);
 return `<article><strong>${show(r.final||r.original)}</strong> ${url?`<a href="${e(url)}" target="_blank" rel="noopener noreferrer">原文 ↗</a>`:''}
 <p>原题 · ${show(r.original)} ｜ 终题 · ${show(r.final)}（${r.titleChange}）</p>
 <p>${e(r.account)} · ${show(r.pgc_id)} · ${e(r.writer)} / ${show(r.writer_model)}
     · 计划 ${show(r.planned_writer)} · ${r.takeover==null?'接替待补':r.takeover?'接替':'未接替'} · ${show(r.kind)}</p>
 <p>交稿版本 ${show(r.draft_version)} · 实发版本 ${show(r.final_version)} · 实发编号 ${show(r.final_pgc_id||r.pgc_id)}</p>
 <p>配图 ${show(r.image_editor)} · 审稿 ${show(r.reviewer)} · ${r.audit?'疑点 '+Number(r.audit.suspect)+' / 确认错误 '+Number(r.audit.error):'审稿待补'}
     · 保留 ${r.retention==null?'—':fmt(r.retention*100)+'%'} ${r.discard_reason?'弃稿 · '+e(r.discard_reason):''}</p>
 <p>交稿 ${r.delivery||'待补'} · 实发 ${r.time||(r.pending?'待发':'待补')} · ${s?s.age_hours+' 小时':'无满期样本'}</p>
 <p>展现 ${fmt(s?.impressions)} · 阅读 ${fmt(s?.reads)} · 赞 ${fmt(s?.likes)} · 评论 ${fmt(s?.comments)} · ${show(r.verdict)} ${e(r.basis)}</p>
 ${r.risks?.map(i=>`<p>${e(i.type)} ·「${e(i.quote)}」 ${e(i.source)} · ${beijing(i.at)}</p>`).join('')||(r.risks?'已查无提示':'风险未核查')}</article>`;
}
export async function mountWriters(node,read,account,state={}){
 const today=beijing(new Date().toISOString()).slice(0,10);
 const f=state.filters??={account,range:'30',start:shiftDay(today,-29),end:today,heat:'阅读中位数'};
 let rows;
 try{({rows}=await (state.request??=read('/review/writers')))}
 catch{state.request=null;node.innerHTML='<button class="btn">读取失败，重试</button>';node.firstChild.onclick=()=>mountWriters(node,read,account,state);return}
 const select=(k,label,items)=>`<label>${label}<select class="input" name="${k}">
    ${items.map(([v,l])=>`<option value="${e(v)}" ${f[k]===v?'selected':''}>${e(l)}</option>`).join('')}</select></label>`;
 const filter=([k,l])=>select(k,l,[['','全部'],...(k==='account'?['V字','Z极客']:values(rows,k)).map(v=>[v,v])]);
 function paint(){
 const matched=selectRows(rows,f),links=[];
 const button=(k,c,heat='')=>`<button data-cell="${links.push([k,c])-1}" title="${e(c.note)}" ${c.list.length?'':'disabled'}>${fmt(c.value)}${heat}</button>`;
 const block=account=>{
 const subset=matched.filter(r=>r.account===account);
 const groups=values(subset,'writer').map(w=>{const items=subset.filter(r=>r.writer===w);return {w,items,m:metrics(items)}});
 if(!groups.length)return '';
 const keys=Object.keys(groups[0].m);
 if(f.sort)groups.sort((a,b)=>{
 const x=a.m[f.sort].value,y=b.m[f.sort].value;
 return x==null||y==null?Number(x==null)-Number(y==null):(x-y)*f.direction;
 });
 const table=(title,cols,render,heat=false)=>`<h3>${title}</h3><div class="writer-scroll"><table><thead><tr><th>实际主笔</th>
    ${cols.map(k=>`<th>${heat?e(k):`<button data-sort="${e(k)}">${e(k)}${f.sort===k?(f.direction===1?' ↑':' ↓'):' ↕'}</button>`}</th>`).join('')}
    </tr></thead><tbody>
    ${groups.map(g=>`<tr><th>${e(g.w)}${g.m.有效.value<5?'<small>样本不足 · '+g.m.有效.value+'篇</small>':''}</th>
    ${cols.map(k=>render(g,k)).join('')}</tr>`).join('')}</tbody></table></div>`;
 const topics=values(subset.filter(r=>r.live),'topic');
 const heat=groups.map(g=>topics.map(t=>metrics(g.items.filter(r=>(r.topic||'待补')===t))[f.heat]));
 const max=Math.max(1,...heat.flat().map(c=>c.value||0));
 const regular=(g,k)=>`<td>${button(k,g.m[k])}</td>`;
 return `<section class="review-panel"><h2>${e(account)} · ${subset.length} 稿</h2>${table('写手对比',keys.slice(0,keys.indexOf('明确弃稿')),regular)}
 ${topics.length?table('题材热力图 · '+f.heat,topics,(g,k)=>{
 const c=heat[groups.indexOf(g)][topics.indexOf(k)];
 return `<td style="--intensity:${Math.round((c.value||0)/max*32)}%">
    ${button(k+' · '+f.heat,c,'<small>'+c.list.length+'篇'+(c.list.length<5?' · 不足':'')+'</small>')}</td>`;
 },true):''}
 ${table('改稿与审稿',keys.slice(keys.indexOf('明确弃稿'),keys.indexOf('核查覆盖%')),regular)}
 ${table('风险记录 · 图片提示不归责主笔',keys.slice(keys.indexOf('核查覆盖%')),regular)}</section>`;
 };
 node.innerHTML=`<section class="review-panel"><h2>写手表现</h2><div class="writer-controls">
 ${select('range','北京时间',[['7','近7天'],['30','近30天'],['90','近90天'],['custom','自定义']])}
 ${f.range==='custom'?['start','end'].map(k=>`<label>${k==='start'?'从':'到'}
    <input class="input" name="${k}" type="date" value="${e(f[k])}"></label>`).join(''):''}
 ${Object.entries(dimensions).slice(0,2).map(filter).join('')}
 ${select('heat','热力图',[['阅读中位数','阅读中位数'],['爆文率%','爆文率%']])}</div>
 <details ${node.querySelector('.writer-more')?.open?'open':''} class="writer-more"><summary>更多筛选 ·
 ${Object.keys(dimensions).slice(2).filter(k=>f[k]).length} 项已选</summary>
 <div class="writer-controls">${Object.entries(dimensions).slice(2).map(filter).join('')}</div></details>
 <p>${e(f.start)} 至 ${e(f.end)} · 横滑查看，点列名排序，点数字看文章。少于 5 篇仅供参考。</p>
 <details><summary>统计口径与缺失说明</summary>交稿按交稿日（缺时用存稿日），已发、待发追踪该批至今。采用率为已发 / 交稿。
    实发、改题和阅读按实发日。只取满24小时后首次有阅读的快照。爆扑率分母仅含同号已判稿，原判时长见详情。估算阅读率为有展现数据的阅读合计 / 对应展现合计，互动只用各项有记录的阅读作分母。
    万读含十万读。正文按去标题、样本、备选、套路、图片和排版后的连续三字片段重复计数交集 / 初稿片段，90% 起轻改，60% 起中改。
    审稿按交稿、正文按实发看覆盖，疑点和错误率分母为已审稿。风险按选中交稿或实发并集，一稿每类一次。— 表示待补或分母为零。</details></section>
 ${!f.start||!f.end||f.start>f.end?'请检查日期':matched.length?['V字','Z极客'].map(block).join(''):'这段时间没有匹配的稿件'}
 <dialog aria-label="文章明细"></dialog>`;
 node.onchange=({target:t})=>{
 f[t.name]=t.value;
 if(t.name==='range'&&t.value!=='custom'){f.end=today;f.start=shiftDay(today,1-Number(t.value))}
 paint();
 };
 node.onclick=event=>{
 const b=event.target.closest('button');if(!b)return;
 if(b.dataset.sort){const wrap=b.closest('.writer-scroll'),index=[...node.querySelectorAll('.writer-scroll')].indexOf(wrap),left=wrap.scrollLeft;
 f.direction=f.sort===b.dataset.sort?-f.direction:-1;f.sort=b.dataset.sort;paint();node.querySelectorAll('.writer-scroll')[index].scrollLeft=left;return}
 const dialog=node.querySelector('dialog');
 if(b.dataset.cell==null){dialog.close();return}
 const [k,c]=links[b.dataset.cell];
 dialog.innerHTML=`<button class="btn">关闭</button> <b>${e(k)} · ${c.list.length}篇 ${e(c.note)}</b>${c.list.map(article).join('')}`;
 dialog.showModal();dialog.scrollTop=0;
 };
 }
 paint();
}
