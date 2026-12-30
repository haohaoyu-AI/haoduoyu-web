import {localTranscriptionFirst,localTranscriptionSetting} from '../local-transcription-pref.mjs';
// 设置 → API 管理 →「每个功能用哪家」：每个功能一张小卡，先看现在用谁，点「修改」再选先后、模型和强度。
import {e} from '../core/dom.mjs';
import {aiButton,aiMessage} from './ai-provider-cards.mjs';

const ABOUT={realtime:'边说边出字，只能用 OpenAI。',transcribe:'日记、长录音录完转成文字。',
  todo:'一句话加待办、清单指令、读碎碎念、补标签、整理想法都用它。',recording:'录音转成文字后整理要点。',
  body:'每周把大小便记录整理成一段小结。',diary:'日记里点一下，把这一天写成一句话。',diagnosis:'内容复盘里分析一篇文章。'};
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
const eligible=(card,feature)=>card?.resources?.filter(row=>row.verified&&!row.reason&&!row.reported&&row.features.includes(feature.name))||[];
function providerSelect(feature,draft,index,cards) {
  const mine=draft.providers[index]?.provider||'',label=draft.automatic?`可选服务 ${index+1}`:index?`备用 ${index}`:feature.id==='transcribe'?'API 先用':'先用';
  const options=feature.choices.map(choice=>{
    const keyed=cards.some(card=>card.provider===choice.provider&&card.keys.length),taken=draft.providers.some((item,at)=>at!==index&&
      item.provider===choice.provider);
    // 首选可以直接换成备用里的那家（两家对调）；备用里不重复列。
    const cli=draft.automatic&&eligible(cards.find(card=>card.provider===choice.provider),feature).some(row=>row.kind==='cli');
    const why=choice.reason||(draft.automatic&&choice.provider==='compatible'?'不参与自动选用':'')||
      (keyed||cli||choice.provider===mine?'':'还没有钥匙')||(taken&&index?'已经选了':'');
    return `<option value="${choice.provider}"${pickedAttr(choice.provider===mine)}${why&&choice.provider!==mine?' disabled':''}>${
      e(choice.name)}${why?`（${e(why)}）`:''}</option>`;
  }).join('');
  return `<label>${label}<select class="input" data-ai-pick="provider" data-feature="${feature.id}" data-index="${index}"
    data-f="feature:${feature.id}:provider:${index}">${index?`<option value=""${pickedAttr(!mine)}>不用</option>`:
      mine?'':'<option value="" selected disabled>请选择</option>'}${options}</select></label>`;
}
function modelSelect(feature,draft,index,{models,cards}) {
  const item=draft.providers[index];
  if(!item)return '';
  if(item.provider==='compatible')return `<p class="ai-tip">${draft.automatic?'兼容服务不参与自动选用':'模型跟着钥匙走'}</p>`;
  const list=draft.automatic?null:models[item.provider];
  const rows=draft.automatic?[...new Set(eligible(cards.find(card=>card.provider===item.provider),feature).map(row=>row.model))].map(id=>({id,plain:true})):
    (feature.capability==='audio'?list?.audio:list?.text)||[];
  const usual=feature.providers.find(one=>one.provider===item.provider&&!one.model)?.effective_model||DEFAULT_MODELS[item.provider];
  const normal=draft.automatic?'按核实的模型':`默认${usual?`（${e(usual)}）`:''}`;
  const shown=item.model&&!rows.some(row=>row.id===item.model)?[{id:item.model,plain:true},...rows]:rows;
  const note=list?.loading?'正在读取模型…':list?.error?e(list.error):list&&!list.live&&rows.length?'没读到完整列表，先列几个常用的':'';
  return `<label>模型<select class="input" data-ai-pick="model" data-feature="${feature.id}" data-index="${index}"
    data-f="feature:${feature.id}:model:${index}"><option value="">${normal}</option>${shown.map(row=>
      `<option value="${e(row.id)}"${pickedAttr(row.id===item.model)}>${e(row.plain?row.id:modelLabel(row))}</option>`).join('')}</select>${
      note?`<small>${note}</small>`:''}</label>`;
}
function effortSelect(feature,draft) {
  if(!feature.effort_supported)return '';
  return `<label class="ai-effort">强度<select class="input" data-ai-pick="effort" data-feature="${feature.id}" data-f="feature:${feature.id}:effort">${
    EFFORTS.map(([id,label])=>`<option value="${id}"${pickedAttr(id===draft.effort)}>${label}</option>`).join('')}</select></label>`;
}
function modeSelect(feature,draft) {
  if(!feature.automatic)return '';
  const {id}=feature;
  const note=id==='diary'?'日记可能包含录音原文，只用原有 API。':
    '没有合适的 API 才考虑已授权的 CLI 订阅。'+(id==='todo'?'录音里找待办不转给 CLI。':'');
  return `<label>使用方式<select class="input" data-ai-pick="mode" data-feature="${id}" data-f="feature:${id}:mode">
    <option value="manual"${pickedAttr(!draft.automatic)}>按原顺序（可能扣费）</option>
    <option value="auto"${pickedAttr(draft.automatic)}>自动选用（不额外付费）</option></select></label>
    ${draft.automatic?`<p class="ai-tip">优先用快到期的赠额。${note}不能确认就暂停，发出后不重发。</p>`:''}
    ${draft.automatic&&!feature.off&&feature.automatic.reason?`<p class="ai-tip is-warn">当前无法自动选用 · ${e(feature.automatic.reason)}</p>`:''}`;
}
function currentMode(feature,ui) {
  const {automatic,off,now}=feature;
  if(off)return nowLine(feature,ui.cards);
  if(!automatic?.enabled)return (automatic?'<p class="ai-tip">按原顺序 · 可能扣费</p>':'')+featureText(feature)+(ui.keyed?nowLine(feature,ui.cards):'');
  if(!now)return `<p class="ai-now is-warn">自动选用已暂停 · ${e(automatic.reason)}</p>`;
  const name=feature.choices.find(item=>item.provider===now.provider)?.name;
  return `<p class="ai-order"><b>自动选用 · ${e(name)} ${now.kind==='api'?'API 赠额':'CLI 订阅'}</b><span>${e(now.model)}</span></p>`;
}
function featureEditor(feature,draft,ui) {
  const {cards,busy}=ui,{id}=feature,key='save-feature::'+id,allowed=feature.choices.filter(item=>item.allowed).length;
  const canPick=ui.keyed||draft.automatic&&cards.some(card=>eligible(card,feature).length);
  const rows=Array.from({length:Math.min(allowed,draft.providers.length+1)},(_,index)=>`<div class="ai-pick">${
    providerSelect(feature,draft,index,cards)}${modelSelect(feature,draft,index,ui)}</div>`).join('');
  const tips=[feature.capability==='audio'||draft.automatic?'':'模型后面是每百万 token 的价格：输入 / 输出。',
    draft.automatic?'保存过服务或模型时只在已选范围内找。没指定时在本人授权的来源中选。':'没选的服务，这个功能不会用。',
    id==='todo'&&!draft.automatic?'句子短，便宜的小模型就够。':''].join('');
  const off=id==='todo'?`<label class="ai-off"><input type="checkbox" data-ai-pick="off" data-feature="todo" data-f="feature:todo:off"${
    draft.off?' checked':''}>全部关闭（待办按原文添加）</label>`:'';
  const reset=feature.custom?aiButton('恢复原来的顺序','reset-feature',{id,busy,kind:'btn text'}):'';
  return `<form class="ai-form ai-feature-form" data-ai-form="feature" data-feature="${id}">${off}${
    draft.off?'':modeSelect(feature,draft)+(canPick?rows+effortSelect(feature,draft)+`<p class="ai-tip">${tips}</p>`:'')}
    <div class="form-actions"><button class="btn primary" type="submit" data-f="${key}"${busy?' aria-disabled="true"':''}${
      ui.dirty(id)?'':' disabled'}>${busy===key?'正在保存…':'保存'}</button>${
      aiButton('取消','cancel-feature',{id,kind:'btn'})}${reset}</div>${aiMessage(ui.messages[id])}</form>`;
}
const spoken=minutes=>{const hours=Math.floor(minutes/60),left=minutes%60;return hours?hours+' 小时'+(left?' '+left+' 分':''):left+' 分钟';};
/** 长录音用云端字幕：开关、每月最多几小时、已经用了多少。 */
function captionSwitch(feature,ui) {
  const {on:saved,hours,used_minutes:used,price_per_minute:price}=feature.cloud_captions,on=ui.busy==='switch::cloud_captions'?!saved:saved;
  const left=Math.max(0,Math.round(hours*60-used)),cost=minutes=>'约 $'+(price*minutes).toFixed(2),busy=ui.busy?' disabled':'';
  return `<label class="ai-off ai-switch"><input type="checkbox" data-ai-switch="cloud_captions" data-feature="${feature.id}"
    data-f="switch:cloud_captions"${on?' checked':''}${busy}>长录音用云端字幕</label>
    <p class="ai-tip">${on?'手机上录长录音、录音页开着时，用 OpenAI 边录边出字。锁屏、切走、断网就换回手机自带的。':
    '现在用手机自带的字幕，不花钱。要新版手机 App。'}打开后按 API 价从 OpenAI 账号扣，${cost(60)} 一小时。先确认每月送的额度能用在 API 上。</p>
    ${on||used?`<label class="ai-hours">每月最多<input class="input" type="number" inputmode="decimal" min="1" max="300" step="0.5" value="${hours}"
      data-ai-hours="cloud_captions_hours" data-feature="${feature.id}" data-f="hours:cloud_captions"${busy}>小时</label>
    <p class="ai-tip${left?'':' is-warn'}">本月已用 ${spoken(used)}，${left?`还能用 ${spoken(left)}（${cost(left)}）`:'已用满，先用手机字幕'}</p>`:''}`;
}
/** 直接拨的开关：不用点「修改」，拨了就存。 */
function featureSwitch(feature,ui) {
  if(feature.cloud_captions)return captionSwitch(feature,ui);
  if(typeof feature.auto_organize!=='boolean')return '';
  const on=ui.busy==='switch::auto_organize'?!feature.auto_organize:feature.auto_organize; // 正在存：先画成刚拨的样子
  return `<label class="ai-off ai-switch"><input type="checkbox" data-ai-switch="auto_organize" data-feature="${feature.id}"
    data-f="switch:auto_organize"${on?' checked':''}${ui.busy?' disabled':''}>长录音录完自动整理</label>
    <p class="ai-tip">${on?'以后录完的长录音，转好文字后服务器会自动整理，不用开着网页或 App。很短的不整理。':'现在不会自动整理，要整理就在那条录音里点「AI 整理」。'}${
    '打开后按 API 价扣钱：一小时的课请求 AI 1 到 3 次，也算进每天次数。先确认每月送的额度能用在 API 上。'}</p>`;
}
function featureRow(feature,ui) {
  const draft=ui.drafts[feature.id],open=draft||ui.folds?.[feature.id];
  const service=feature.choices.find(item=>item.provider===feature.now?.provider)?.name;
  const summary=feature.off?'已关闭':feature.automatic?.enabled&&!feature.now?'自动选用已暂停':
    service||(!ui.keyed?'未配置':'暂不可用');
  const fallback=service&&!feature.automatic?.enabled&&feature.now.provider!==feature.providers[0]?.provider;
  const localFirst=feature.id==='transcribe'&&localTranscriptionFirst();
  const modeLabel=localFirst?'TinyASR 本地优先':e(summary);
  const modeSuffix=localFirst?'':fallback?' · 备用':feature.automatic?.enabled&&service?' · 自动':'';
  const apiLabel=feature.id==='transcribe'?'<p class="ai-tip">下方是现有云端 API 路由（独立于本机 TinyASR 设置）。</p>':'';
  return `<li class="ai-feature" data-ai-feature-row="${feature.id}">
    <details data-ai-feature-fold="${feature.id}"${open?' open':''}><summary class="ai-settings-line">
      <strong>${e(feature.name)}</strong><span class="ai-service-cost${!service&&!feature.off&&ui.keyed||fallback?' is-warn':''}">
      ${modeLabel}${modeSuffix}</span>
      <span class="ai-settings-edit">${feature.fixed&&!feature.cloud_captions?'查看':'修改'}</span></summary>
    <header>${feature.fixed||draft||!ui.keyed&&!feature.automatic?'':
    aiButton(feature.automatic?'模式和模型':feature.effort_supported?'选模型和强度':'选模型','edit-feature',
      {id:feature.id,more:` aria-label="${e(feature.name)}：选服务、模型和使用方式"`})}
    ${ABOUT[feature.id]?`<p class="ai-tip">${ABOUT[feature.id]}</p>`:''}</header>
    ${feature.id==='transcribe'?localTranscriptionSetting():''}
    ${draft?featureEditor(feature,draft,ui):`${apiLabel}${currentMode(feature,ui)}${featureSwitch(feature,ui)}${
      ui.messages[feature.id]?aiMessage(ui.messages[feature.id]):''}`}</details></li>`;
}
export function renderFeatureRows(box,ui) {
  const top='<h2>每个功能用哪家</h2>',{view}=box;
  if(!view)return top+(box.error?'<p class="muted">上面读到钥匙以后才能选。</p>':'<p class="hdy-wait" role="status">正在读取…</p>');
  const shown={...ui,cards:view.providers,models:box.models,busy:box.busy,keyed:view.providers.some(card=>card.keys.length)};
  return `${top}${shown.keyed?'':'<p class="ai-tip">还没有钥匙，使用 API 前请先添加。</p>'}
    <ul class="ai-features">${view.features.filter(item=>item.live).map(item=>featureRow(item,shown)).join('')}
    ${view.info.map(item=>`<li class="ai-feature is-info">
      <header><h3>${e(item.name)}</h3></header><p class="ai-tip">${e(item.text)}。</p></li>`).join('')}</ul>`;
}
