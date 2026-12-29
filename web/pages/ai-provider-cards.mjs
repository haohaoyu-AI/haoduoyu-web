// 设置 → API 管理 →「我的钥匙」：OpenAI、Claude、Gemini 三张卡，别的兼容服务收在下面；每张卡里是钥匙、用量、额度和上限。
import {e} from '../core/dom.mjs';

const CHIPS={none:['没有钥匙',''],ok:['可用','good'],quota:['额度用完','bad'],invalid:['钥匙无效','bad'],denied:['没有权限','bad'],
  busy:['暂时限流','warn'],cap:['到了上限','warn']};
export const KEY_PAGES={openai:['OpenAI','https://platform.openai.com/api-keys'],claude:['Claude','https://platform.claude.com/settings/keys'],
  gemini:['Google AI Studio','https://aistudio.google.com/api-keys']};
const USES={openai:'文字、录音转文字、实时字幕',claude:'只处理文字，没有语音',gemini:'文字、录音转文字',compatible:'只处理文字'};
export const usd=value=>value>0&&value<.01?'不到 $0.01':'$'+(Math.round(value*100)/100).toFixed(2).replace(/\.00$/,'');
const roughly=value=>value>=10000?(value/10000).toFixed(1).replace(/\.0$/,'')+' 万':String(value);
export const cardDay=day=>`${Number(day.slice(5,7))}月${Number(day.slice(8,10))}日`;
const bjDay=at=>cardDay(new Date(Date.parse(at)+8*3600000).toISOString());
const flagAttr=(name,on)=>on?` ${name}`:'';
/** 价目里没有的写「未计价」，不写成 $0。 */
export function costText(usage) {
  if(!usage.calls)return '还没用过';
  if(usage.estimated_usd===null)return `${roughly(usage.calls)} 次 · 未计价`;
  const cost=usage.estimated_usd>=.01?'约 '+usd(usage.estimated_usd):'不到 $0.01';
  return `${roughly(usage.calls)} 次 · ${cost}${usage.unpriced_calls?` · 另有 ${roughly(usage.unpriced_calls)} 次未计价`:''}`;
}
const sizeText=usage=>[usage.input_tokens||usage.output_tokens?`输入 ${roughly(usage.input_tokens)} / 输出 ${roughly(usage.output_tokens)} token`:'',
  usage.minutes?`${usage.minutes} 分钟录音`:''].filter(Boolean).join(' · ');

export function aiButton(label,action,{id='',provider='',busy='',kind='btn small',more=''}={}) {
  const key=[action,provider,id].join(':'),mine=busy===key;
  return `<button type="button" class="${kind}" data-ai-do="${action}" data-id="${e(id)}" data-provider="${e(provider)}" data-f="${e(key)}"${
    flagAttr('aria-disabled="true"',busy)}${more}>${mine?'正在处理…':label}</button>`;
}
export const aiMessage=message=>`<p class="ai-say${message?.error?' is-bad':''}" role="${message?.error?'alert':'status'}">${e(message?.text||'')}</p>`;
const stateChip=(state,exhausted)=>{const [text,tone]=exhausted?['已用完','bad']:CHIPS[state]||CHIPS.busy;
  return `<span class="ai-chip${tone?' is-'+tone:''}">${text}</span>`;};

function keyRow(key,card,index,ui) {
  const {id}=card,mark=key.builtin?'builtin:'+id:key.id,tested=ui.tested[mark],options={id:key.id||'',provider:id,busy:ui.busy};
  const said=tested||(key.state==='ok'?card.keys.length>1?{text:'可用',tone:'good'}:null:{text:key.state_text,tone:key.state==='busy'?'warn':'bad'});
  const name=key.builtin?'<b>服务器内置</b>':`<b class="ai-key-tail">•••• ${e(key.last4)}</b>${key.note?`<span>${e(key.note)}</span>`:''}`;
  const used=card.keys.length>1&&key.usage.calls?`<span class="ai-key-used">${costText(key.usage)}</span>`:'';
  const actions=[aiButton('测试','test',options),
    ...(key.builtin?[]:[index?aiButton('上移','up',options):'',aiButton('替换','replace',options),aiButton('删除','delete',options)])].join('');
  return `<li class="ai-key"><div class="ai-key-name">${name}${key.model?`<span>${e(key.model)}</span>`:''}${used}</div>
    <p class="ai-key-state${said?.tone?' is-'+said.tone:''}" role="status">${e(said?.text||'')}</p><div class="ai-key-actions">${actions}</div>
    ${ui.form?.kind==='replace'&&ui.form.id===key.id?keyForm(card,ui):''}</li>`;
}
/** 添加和替换共用。钥匙那一格的内容不写进网页源码，由控制器重画后放回去。 */
function keyForm({provider,id,builtin},ui) {
  const {form}=ui,replacing=form.kind==='replace',key=`save-key:${id}:`,[site,url]=KEY_PAGES[provider]||[];
  const field=(name,label,more)=>`<label>${label}<input class="input" name="${name}" data-f="key-form:${name}"
    value="${e(form[name]||'')}" ${more}></label>`;
  // 内置钥匙只在一把都没加时用；Claude 的钥匙单独放，不影响它。
  const warn=!replacing&&provider!=='claude'&&(builtin?.active||ui.builtinActive)?
    '<p class="ai-tip is-warn">加了自己的钥匙以后，服务器内置的 OpenAI、Gemini 钥匙会停用。</p>':'';
  return `<form class="ai-form" data-ai-form="key" data-provider="${e(id)}" autocomplete="off">
    ${provider==='compatible'&&!replacing?field('baseUrl','接口地址','type="url" placeholder="https://api.deepseek.com/v1" required')+
      field('model','模型名','type="text" maxlength="100" placeholder="deepseek-chat" required'):''}
    <label>${replacing?'新钥匙':'钥匙'}<input class="input" type="password" name="key" data-f="key-form:key" autocomplete="new-password"
      autocapitalize="off" spellcheck="false" placeholder="粘贴在这里" required></label>
    ${url?`<p class="ai-tip">还没有？<a href="${url}" target="_blank" rel="noopener noreferrer">去 ${site} 新建一把</a>，复制过来。</p>`:''}
    ${replacing?'':field('note','备注（可不填）','type="text" maxlength="80" placeholder="例如：录音备用"')}${warn}
    <div class="form-actions"><button class="btn primary" type="submit" data-f="${e(key)}"${flagAttr('aria-disabled="true"',ui.busy)}>${
      ui.busy===key?'正在保存…':replacing?'保存替换':'保存'}</button>${aiButton('取消','cancel-key',{provider:id,kind:'btn'})}</div>
    ${aiMessage(ui.messages['form:'+id])}</form>`;
}
function remainingHtml(card) {
  const {account}=card;
  if(account.remaining_usd===null)return '';
  // 用掉的全都没有价目时没有百分比，也不画进度条。
  const known=card.exhausted||account.remaining_percent!==null,percent=card.exhausted?0:Math.max(0,Math.min(100,account.remaining_percent??0));
  const low=card.exhausted||account.low,missing=card.exhausted?0:account.remaining_excludes;
  const from=account.calibration?.in_use?`${bjDay(account.calibration.at)}校准过`:`每月 ${usd(account.quota_usd)}`;
  const text=card.exhausted?'已用完':account.remaining_usd>0?`${usd(account.remaining_usd)}${known?`（${percent}%）`:''}`:'算下来用完了';
  return `<div class="ai-left${low?' is-low':''}"><p><span>估算剩余</span><b>${text}</b><small>${from}</small></p>
    ${known?`<progress max="100" value="${percent}" aria-label="估算剩余 ${percent}%"></progress>`:''}
    ${missing?`<p class="ai-tip is-warn">没算上 ${roughly(missing)} 次未计价的，实际会更少。</p>`:''}
    ${low&&!card.exhausted?'<p class="ai-tip is-warn">不到 20% 了，请核对官网余额。</p>':''}</div>`;
}
function capLine({account}) {
  if(account.cap_usd===null)return '';
  if(account.cap_usd===0)return '<p class="ai-tip is-warn">上限填的是 0，这家不会用。</p>';
  return account.over_cap?`<p class="ai-tip is-warn">到了你设的上限 ${usd(account.cap_usd)}，${cardDay(account.period.resets_on)}起再用。</p>`:
    `<p class="ai-tip">上限 ${usd(account.cap_usd)}，到了就不再用这家。</p>`;
}
const atTime=stamp=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hour12:false}).format(stamp);
function resourceBlock({resources,account}) {
  if(!resources)return '';
  const reference=account.gift_usd==null?'未填':usd(account.gift_usd);
  const kindRows=kind=>{
    const list=resources.filter(item=>item.kind===kind&&!item.reported);
    const direct=kind==='cli'&&resources.some(item=>item.kind==='cli'&&item.reported)?
      '<span class="ai-tip">直聊已连接 · 自动使用待核实</span>':'';
    if(!list.length)return direct||'<span class="ai-tip">待核实 · 余额和有效期未知</span>';
    return direct+list.map(item=>{
      const left=kind==='api'?usd(item.remaining):item.remaining+' 单位';
      const status=item.verified?`已核实余额 · ${e(left)}`:'待核实';
      return `<div class="ai-tip"><b>${status}</b> · ${e(item.model)}
        ${item.verified?`<p>有效至 ${atTime(item.expires_at)} · ${atTime(item.checked_at)} 核对</p>`:''}
        ${item.verified&&item.features.length?`<p>适用 · ${e(item.features.join('、'))}</p>`:''}
        ${item.reason?`<p class="ai-tip is-warn">${e(item.reason)}</p>`:'<p>已确认不会额外扣款</p>'}</div>`;
    }).join('');
  };
  return `<div class="ai-resources"><div><b>API 赠额</b> <span class="ai-tip">每月参考 ${reference}</span>${kindRows('api')}</div>
    <div><b>CLI 订阅</b>${kindRows('cli')}</div></div>`;
}
function usageBlock(card,ui) {
  const {account,id}=card,{usage,period}=account;
  if(account.id&&account.id!==id)return `<div class="ai-usage"><p class="ai-tip">和 ${KEY_PAGES[account.id]?.[0]||e(account.id)} 是同一个账号，用量和上限看那张卡。</p></div>`;
  if(!card.resources&&!card.keys.length&&!usage.calls&&account.quota_usd===null&&account.cap_usd===null&&!account.calibration)return '';
  const open=ui.accounts[id],models=usage.models.map(item=>`<li><b>${e(item.model||'未知模型')}</b><span>${costText(item)}</span>
    ${sizeText(item)?`<small>${sizeText(item)}</small>`:''}</li>`).join('');
  return `<div class="ai-usage">${resourceBlock(card)}${remainingHtml(card)}
    <p class="ai-usage-line"><span>网站估算 · ${cardDay(period.start)}起</span><b>${costText(usage)}</b></p>${capLine(card)}
    ${account.remaining_usd!==null||usage.estimated_usd!==null?`<p class="ai-tip">${e(account.note)}。</p>`:''}
    ${models?`<details class="ai-models" data-ai-fold="models:${e(id)}"${flagAttr('open',ui.folds['models:'+id])}><summary>按模型看</summary>
      <ul>${models}</ul></details>`:''}
    <div class="ai-usage-actions">${aiButton(open?'收起':card.resources?'设置赠额和上限':'设置额度和上限','account',
      {provider:id,more:` aria-expanded="${Boolean(open)}"`})}${card.billing_url?
      `<a class="btn small" href="${e(card.billing_url)}" target="_blank" rel="noopener noreferrer">官网看余额</a>`:''}</div>
    ${open?accountForms(card,open,ui):aiMessage(ui.messages['account:'+id])}</div>`;
}
function accountForms(card,draft,ui) {
  const {id,account}=card,save=`save-account:${id}:`,balance=`calibrate:${id}:`;
  const field=(name,label,more)=>`<label>${label}<input class="input" type="number" name="${name}" data-f="account:${e(id)}:${name}"
    value="${e(draft[name]??'')}" ${more}></label>`;
  return `<form class="ai-form ai-account" data-ai-form="account" data-provider="${e(id)}" novalidate>
    ${card.resources?field('gift_usd','每月赠额参考（美元）','inputmode="decimal" min="0" step="0.01" placeholder="可不填"'):''}
    ${field('quota_usd','每月估算额度（美元）','inputmode="decimal" min="0.01" step="0.01" placeholder="可不填"')}
    ${field('reset_day','每月几号重新算','inputmode="numeric" min="1" max="31" step="1" placeholder="1"')}
    ${field('cap_usd','网站每月上限（美元）','inputmode="decimal" min="0" step="0.01" placeholder="不限"')}
    <p class="ai-tip">${card.resources?'参考赠额不计入估算，不能证明到账。':''}手动校准只影响估算。网站上限不拦截已开始的调用，也不含未计价用量和实时字幕。</p>
    <div class="form-actions"><button class="btn primary" type="submit" data-f="${e(save)}"${flagAttr('aria-disabled="true"',ui.busy)}>${
      ui.busy===save?'正在保存…':'保存'}</button>${aiButton('取消','account',{provider:id,kind:'btn'})}</div>
    ${aiMessage(ui.messages['account:'+id])}</form>
    <form class="ai-form ai-account" data-ai-form="calibrate" data-provider="${e(id)}" novalidate>
    ${field('balance_usd',`校准：${card.billing_url?'官网':'对方后台'}现在显示的余额（美元）`,'inputmode="decimal" min="0" step="0.01" placeholder="例如 8.35"')}
    <div class="form-actions"><button class="btn" type="submit" data-f="${e(balance)}"${flagAttr('aria-disabled="true"',ui.busy)}>${
      ui.busy===balance?'正在保存…':'校准'}</button>${account.calibration?aiButton('取消校准','uncalibrate',{provider:id,busy:ui.busy,kind:'btn'}):''}</div>
    ${aiMessage(ui.messages['calibrate:'+id])}</form>`;
}
function providerCard(card,ui) {
  const adding=ui.form?.kind==='add'&&ui.form.provider===card.id,off=card.builtin?.configured&&!card.builtin.active,own=card.keys.some(key=>!key.builtin);
  const add=adding||card.provider==='compatible'?'':aiButton(own?'再加一把':'添加钥匙','add',{provider:card.id,kind:own?'btn small':'btn primary'});
  const {account,id}=card,fold='provider:'+id;
  const open=ui.folds[fold]||ui.form?.provider===id||ui.accounts[id];
  const shared=account.id&&account.id!==id;
  const cost=shared?'费用计入 '+(KEY_PAGES[account.id]?.[0]||account.id):costText(account.usage);
  const keyProblems=card.keys.filter(key=>key.state!=='ok').length;
  const warning=account.over_cap&&card.state!=='cap'?'已到费用上限':account.low&&!card.exhausted?'估算余额偏低':
    keyProblems&&card.state==='ok'?keyProblems+' 把钥匙异常':'';
  return `<details class="ai-provider" data-ai-provider="${e(id)}" data-ai-fold="${e(fold)}"${flagAttr('open',open)}>
    <summary class="ai-settings-line"><strong>${e(card.name)}</strong>${stateChip(card.state,card.exhausted)}
      <span class="ai-service-cost">${e(cost)}${warning?` <b class="is-warn">${e(warning)}</b>`:''}</span>
      <span class="ai-settings-edit">修改</span></summary>
    <div class="ai-provider-body"><div class="ai-keys">
    <p class="ai-tip">${USES[card.provider]} · 钥匙只显示末 4 位</p>${add}
    ${card.keys.length?`<ul>${card.keys.map((key,index)=>keyRow(key,card,index,ui)).join('')}</ul>`:''}
    ${card.keys.filter(key=>!key.builtin).length>1?'<p class="ai-tip">从上往下用，用不了自动换下一把。</p>':''}
    ${off?'<p class="ai-tip">服务器内置的钥匙停用中，删光自己加的才会再用。</p>':''}
    ${adding?keyForm(card,ui):''}
    ${ui.form?.provider===card.id?'':aiMessage(ui.messages['form:'+card.id])}</div>${usageBlock(card,ui)}</div></details>`;
}
export function noticeStrip(notices) {
  const fresh=(notices||[]).filter(item=>!item.seen).slice(0,3);
  return fresh.length?`<div class="ai-notices" role="status"><ul>${fresh.map(item=>`<li>${e(item.text)} <small>${bjDay(item.at)}</small></li>`).join('')}</ul>
    ${aiButton('知道了','seen')}</div>`:'';
}
/** ui：正在填的表单、测试结果、展开了哪些。都由 ai-key-settings.mjs 管，重画多少次都不丢。 */
export function renderProviderCards(box,ui) {
  const top='<h2>服务与费用</h2>',{view}=box;
  if(!view)return top+(box.error?`<p role="alert">${e(box.error)}</p>${aiButton('重试','reload')}`:'<p class="hdy-wait" role="status">正在读取…</p>');
  const shown={...ui,busy:box.busy,builtinActive:view.providers.some(card=>card.builtin?.active)};
  const main=view.providers.filter(card=>card.provider!=='compatible'),others=view.providers.filter(card=>card.provider==='compatible');
  const adding=ui.form?.kind==='add'&&ui.form.provider==='compatible';
  const refresh=aiButton(box.loading?'正在刷新…':'刷新状态','reload',{busy:box.busy||box.loading});
  return `<div class="ai-resource-head">${top}${refresh}</div>${box.error?`<p class="ai-tip is-warn" role="alert">刷新失败，仍显示上次结果</p>`:''}
    ${noticeStrip(view.notices)}<p class="ai-tip">本期费用按网站调用估算，未计价的另列。</p>
    ${[...main,...others].map(card=>providerCard(card,shown)).join('')}
    <details class="ai-others" data-ai-fold="others"${flagAttr('open',ui.folds.others||adding)}><summary><b>其他服务</b><span>添加兼容 OpenAI 的服务</span></summary>
    ${adding?keyForm({provider:'compatible',id:'compatible'},shown):aiButton('添加其他服务','add',{provider:'compatible',kind:'btn'})}
    ${adding?'':aiMessage(ui.messages['form:compatible'])}</details>`;
}
