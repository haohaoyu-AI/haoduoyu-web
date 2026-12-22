// 设置 → API 管理 →「每个功能用哪家」：每个功能一张小卡，先看现在用谁，点「修改」再选先后、模型和强度。
import {e} from '../core/dom.mjs';
import {aiButton,aiMessage} from './ai-provider-cards.mjs';

const ABOUT={realtime:'边说边出字，只能用 OpenAI。',transcribe:'日记、长录音录完转成文字。',
  todo:'一句话加待办、清单指令、读碎碎念、补标签、整理想法都用它。',recording:'录音转成文字后整理要点。',
  body:'每周把大小便记录整理成一段小结。',diagnosis:'内容复盘里分析一篇文章。'};
export const EFFORTS=[['','自动'],['low','低'],['medium','中'],['high','高']];
const effortName=value=>EFFORTS.find(([id])=>id===value)?.[1]||'';
const DEFAULT_MODELS={claude:'claude-opus-5-6'};
const pickedAttr=on=>on?' selected':'';
/** 价格跟在模型名后面；价目里没有的写明未计价。 */
export function modelLabel({id,price}) {
  if(!price)return id+'（未计价）';
  return id+(price.per_minute?`（$${price.per_minute}/分钟）`:`（$${price.input_per_million} / $${price.output_per_million}）`);
}
const saidProvider=(item,plain)=>`${e(item.name)}${item.provider==='compatible'?'':` · ${e(item.model||item.effective_model||plain||'默认模型')}`}`;
/** 首选的那家用不了时，说清楚为什么、现在用谁。 */
function nowLine(feature,cards) {
  if(feature.off)return '<p class="ai-now is-warn">已关闭，待办按原文添加。</p>';
  const first=feature.providers[0];
  if(!first)return `<p class="ai-now is-warn">还没有${feature.fixed?' OpenAI ':'能用的'}钥匙</p>`;
  const whyNot=item=>{
    const words=item.has_key?cards.find(card=>card.provider===item.provider)?.state_text.split('，')[0]:'还没有钥匙';
    return !words||words==='可用'?'暂时用不了':words;
  };
  if(!feature.now)return `<p class="ai-now is-bad">现在用不了：${feature.providers.map(item=>e(item.name+' '+whyNot(item))).join('，')}</p>`;
  if(feature.now.provider===first.provider)return '';
  const next=feature.providers.find(item=>item.provider===feature.now.provider);
  return `<p class="ai-now is-warn">${e(first.name)} ${e(whyNot(first))}，现在用 ${e(next?.name||feature.now.provider)}</p>`;
}
function featureText(feature) {
  const [first,...backup]=feature.providers;
  if(!first)return '';
  return `<p class="ai-order"><b>${saidProvider(first)}</b>${feature.effort?`<span>强度${effortName(feature.effort)}</span>`:''}</p>
    ${backup.length?`<p class="ai-tip">备用：${backup.map(item=>saidProvider(item)).join('，再用 ')}</p>`:
      feature.fixed||feature.choices.filter(item=>item.allowed).length<2?'':'<p class="ai-tip">没有备用</p>'}`;
}
function providerSelect(feature,draft,index,cards) {
  const mine=draft.providers[index]?.provider||'',label=index?`备用 ${index}`:'先用';
  const options=feature.choices.map(choice=>{
    const keyed=cards.some(card=>card.provider===choice.provider&&card.keys.length),taken=draft.providers.some((item,at)=>at!==index&&
      item.provider===choice.provider);
    // 首选可以直接换成备用里的那家（两家对调）；备用里不重复列。
    const why=choice.reason||(keyed||choice.provider===mine?'':'还没有钥匙')||(taken&&index?'已经选了':'');
    return `<option value="${choice.provider}"${pickedAttr(choice.provider===mine)}${why&&choice.provider!==mine?' disabled':''}>${
      e(choice.name)}${why?`（${e(why)}）`:''}</option>`;
  }).join('');
  return `<label>${label}<select class="input" data-ai-pick="provider" data-feature="${feature.id}" data-index="${index}"
    data-f="feature:${feature.id}:provider:${index}">${index?`<option value=""${pickedAttr(!mine)}>不用</option>`:
      mine?'':'<option value="" selected disabled>请选择</option>'}${options}</select></label>`;
}
function modelSelect(feature,draft,index,models) {
  const item=draft.providers[index];
  if(!item)return '';
  if(item.provider==='compatible')return '<p class="ai-tip">模型跟着钥匙走</p>';
  const list=models[item.provider],rows=(feature.capability==='audio'?list?.audio:list?.text)||[];
  const usual=feature.providers.find(one=>one.provider===item.provider&&!one.model)?.effective_model||DEFAULT_MODELS[item.provider];
  const shown=item.model&&!rows.some(row=>row.id===item.model)?[{id:item.model,plain:true},...rows]:rows;
  const note=list?.loading?'正在读取模型…':list?.error?e(list.error):list&&!list.live&&rows.length?'没读到完整列表，先列几个常用的':'';
  return `<label>模型<select class="input" data-ai-pick="model" data-feature="${feature.id}" data-index="${index}"
    data-f="feature:${feature.id}:model:${index}"><option value="">默认${usual?`（${e(usual)}）`:''}</option>${shown.map(row=>
      `<option value="${e(row.id)}"${pickedAttr(row.id===item.model)}>${e(row.plain?row.id:modelLabel(row))}</option>`).join('')}</select>${
      note?`<small>${note}</small>`:''}</label>`;
}
function effortSelect(feature,draft) {
  if(!feature.effort_supported)return '';
  return `<label class="ai-effort">强度<select class="input" data-ai-pick="effort" data-feature="${feature.id}" data-f="feature:${feature.id}:effort">${
    EFFORTS.map(([id,label])=>`<option value="${id}"${pickedAttr(id===draft.effort)}>${label}</option>`).join('')}</select></label>`;
}
function featureEditor(feature,draft,ui) {
  const {cards,models,busy}=ui,{id}=feature,key='save-feature::'+id,allowed=feature.choices.filter(item=>item.allowed).length;
  const rows=Array.from({length:Math.min(allowed,draft.providers.length+1)},(_,index)=>`<div class="ai-pick">${
    providerSelect(feature,draft,index,cards)}${modelSelect(feature,draft,index,models)}</div>`).join('');
  const tips=[feature.capability==='audio'?'':'模型后面是每百万 token 的价格：输入 / 输出。','没选的服务，这个功能不会用。',
    id==='todo'?'句子短，便宜的小模型就够。':''].join('');
  const off=id==='todo'?`<label class="ai-off"><input type="checkbox" data-ai-pick="off" data-feature="todo" data-f="feature:todo:off"${
    draft.off?' checked':''}>全部关闭（待办按原文添加）</label>`:'';
  const reset=feature.custom?aiButton('恢复原来的顺序','reset-feature',{id,busy,kind:'btn text'}):'';
  return `<form class="ai-form ai-feature-form" data-ai-form="feature" data-feature="${id}">${off}${
    draft.off?'':`${rows}${effortSelect(feature,draft)}<p class="ai-tip">${tips}</p>`}
    <div class="form-actions"><button class="btn primary" type="submit" data-f="${key}"${busy?' aria-disabled="true"':''}${
      ui.dirty(id)?'':' disabled'}>${busy===key?'正在保存…':'保存'}</button>${
      aiButton('取消','cancel-feature',{id,kind:'btn'})}${reset}</div>${aiMessage(ui.messages[id])}</form>`;
}
function featureRow(feature,ui) {
  const draft=ui.drafts[feature.id];
  return `<li class="ai-feature" data-ai-feature-row="${feature.id}">
    <header><h3>${e(feature.name)}</h3>${feature.fixed||draft||!ui.keyed?'':
    aiButton('修改','edit-feature',{id:feature.id,more:` aria-label="修改${e(feature.name)}"`})}
    ${ABOUT[feature.id]?`<p class="ai-tip">${ABOUT[feature.id]}</p>`:''}</header>
    ${draft?featureEditor(feature,draft,ui):`${featureText(feature)}${ui.keyed?nowLine(feature,ui.cards):''}${
      ui.messages[feature.id]?aiMessage(ui.messages[feature.id]):''}`}</li>`;
}
export function renderFeatureRows(box,ui) {
  const top='<h2>每个功能用哪家</h2>',{view}=box;
  if(!view)return top+(box.error?'<p class="muted">上面读到钥匙以后才能选。</p>':'<p class="hdy-wait" role="status">正在读取…</p>');
  const shown={...ui,cards:view.providers,models:box.models,busy:box.busy,keyed:view.providers.some(card=>card.keys.length)};
  return `${top}<p class="ai-tip">${shown.keyed?'先用第一家；额度用完、钥匙失效或到了上限，自动换下一家，好了再换回来。':
    '还没有钥匙，下面这些都用不了。先在上面加一把。'}</p>
    <ul class="ai-features">${view.features.filter(item=>item.live).map(item=>featureRow(item,shown)).join('')}
    ${view.info.map(item=>`<li class="ai-feature is-info">
      <header><h3>${e(item.name)}</h3></header><p class="ai-tip">${e(item.text)}。</p></li>`).join('')}</ul>`;
}
