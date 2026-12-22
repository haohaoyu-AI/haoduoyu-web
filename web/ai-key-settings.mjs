import {apiNetwork} from './core/api.mjs';
import {e} from './core/dom.mjs';

const types={openai:'OpenAI',gemini:'Gemini',compatible:'OpenAI 兼容'};
let settingsChanged=()=>{};
let keys=[],defaults=[],loaded=false,message='',busy=false,testing=false,generation=0;
// 每把钥匙最近一次「测试」的结果；内置的按类型记。
let tested={};
const button=(label,action,id,disabled=false)=>
  `<button type="button" class="btn small" data-key-action="${action}" data-id="${e(id)}" ${disabled?'disabled':''}>${label}</button>`;
const wait=k=>k.retry_minutes?`，约 ${k.retry_minutes} 分钟后再试`:'';
const states={invalid:()=>'没通过验证，请替换',denied:()=>'被服务商拒绝',quota:k=>'额度不足'+wait(k),busy:k=>'刚才没用成'+wait(k)};
const condition=(k,id)=>{
  const text=tested[id]||states[k.state]?.(k)||'';
  return `<small role="status" data-key-state>${e(text)}</small>`;
};
function contents(){
  const rows=keys.map((k,i)=>`<li><strong>${e(types[k.type])}</strong> · ${e(k.note)} <small>•••• ${e(k.last4)}</small>${condition(k,k.id)}
    <div>${button('测试','test',k.id)} ${button('上移','up',k.id,i===0)} ${button('下移','down',k.id,i===keys.length-1)}
    ${button('替换','replace',k.id)} ${button('删除','delete',k.id)}</div></li>`).join('');
  const providers=keys.length?keys.map(k=>k.type):defaults;
  const label=loaded?`已配置 ${providers.length} 把 · ${new Set(providers).size} 类接口`:message?'读取失败':'读取中…';
  const builtin=defaults.map(type=>`<li><strong>${e(types[type])}</strong><small>服务器内置</small>${condition({},type)}
    <div>${button('测试','test',type)}</div></li>`).join('');
  const top=`<h2>API 钥匙管理</h2><p class="key-count">${label}</p>`;
  if(!loaded)return top+(message?`<p role="alert">${e(message)}</p>${button('重试','retry','')}`:'');
  return `${top}
    ${rows||builtin?`<ol>${rows||builtin}</ol>`:'<p class="muted">尚未添加钥匙</p>'}
    ${keys.length>1?'<p class="muted">按顺序使用，用不了时自动换下一把。</p>':''}
    <details class="key-add"><summary>添加钥匙</summary>
    ${builtin?'<p>添加后将优先使用自定义列表，内置钥匙暂停使用。</p>':''}
    <form id="ai-key-form" autocomplete="off"><label>类型<select class="input" name="type">
    ${Object.entries(types).map(([id,name])=>`<option value="${id}">${name}</option>`).join('')}</select></label>
    <label>备注<input class="input" name="note" maxlength="80" placeholder="例如：录音备用"></label>
    <div data-compatible hidden><label>接口地址<input class="input" type="url" name="baseUrl" placeholder="https://api.deepseek.com/v1"></label>
    <label>模型名<input class="input" name="model"></label></div>
    <label>钥匙<input class="input" type="password" name="key" autocomplete="new-password" required></label>
    <button class="btn primary">添加钥匙</button> ${button('取消','cancel','')}</form></details><small role="status">${e(message)}</small>`;
}
export function aiKeyPanel(){
  generation++;
  keys=[];defaults=[];loaded=false;message='';busy=testing=false;tested={};
  return `<section class="card panel ai-settings" id="ai-key-settings">${contents()}</section>`;
}
function paint(){const node=document.querySelector('#ai-key-settings');if(node)node.innerHTML=contents();}
function update(data){
  keys=data.keys;defaults=keys.length?[]:data.defaultProviders??(data.serverDefaultOpenAi?['openai']:[]);
  loaded=true;paint();
}
export async function loadKeyList(){
  const token=++generation;
  message='';paint();
  try{const data=await apiNetwork('/ai-keys');if(token===generation)update(data);}
  catch(error){if(token===generation){message=error.message;paint();}}
}
// 表单下面那行字；每把钥匙旁边的状态是另外的。
function say(text){const status=document.querySelector('#ai-key-settings > [role=status]');if(status)status.textContent=text;}
async function saveAiKey(route,body){
  if(testing)say('正在测试钥匙，稍等一下再点');
  if(busy)return;
  const token=generation;
  busy=true;
  try{const data=await apiNetwork('/ai-keys/'+route,{method:'POST',body});
    if(token!==generation)return;
    message='已保存';update(data);void settingsChanged();}
  catch(error){if(token!==generation)return;
    message=error.message;say(message);}
  finally{if(token===generation)busy=false;}
}
async function testKey(target){
  const {id}=target.dataset,builtin=defaults.includes(id),token=generation;
  // 只改这一行的字，正在填的新钥匙不受影响。
  const show=text=>{tested={...tested,[id]:text};const node=target.closest('li')?.querySelector('[data-key-state]');if(node)node.textContent=text;};
  busy=testing=true;show('正在测试…');
  try{
    const data=await apiNetwork('/ai-keys/test',{method:'POST',body:builtin?{type:id}:{id}});
    if(token===generation){keys=data.keys;show(data.test.message);}
  }catch(error){if(token===generation)show(error.message);}
  finally{if(token===generation){busy=testing=false;say(message);}}
}
export function registerKeySettings(onChanged){
  settingsChanged=onChanged;
  document.addEventListener('change',event=>{
    if(event.target.matches('#ai-key-form select'))event.target.form.querySelector('[data-compatible]').hidden=event.target.value!=='compatible';
  });
  document.addEventListener('submit',event=>{
    if(event.target.id!=='ai-key-form')return;
    event.preventDefault();
    const fields=Object.fromEntries(new FormData(event.target));
    if(event.target.dataset.replace)void saveAiKey('replace',{id:event.target.dataset.replace,key:fields.key});
    else void saveAiKey('import',{keys:[fields]});
  });
  document.addEventListener('click',event=>{
    const target=event.target.closest?.('[data-key-action]');
    if(!target)return;
    const {keyAction:action,id}=target.dataset;
    if(testing)say('正在测试钥匙，稍等一下再点');
    if(busy)return;
    if(action==='retry')return void loadKeyList();
    if(action==='test')return void testKey(target);
    if(action==='cancel')return paint();
    if(action==='replace'){
      paint();
      const form=document.querySelector('#ai-key-form');
      form.parentElement.open=true;
      form.parentElement.querySelector('summary').textContent='替换钥匙';
      form.dataset.replace=id;
      for(const name of ['type','note','baseUrl','model'])form.elements[name].disabled=true;
      const row=keys.find(k=>k.id===id);
      form.elements.type.value=row.type;form.elements.note.value=row.note;
      form.querySelector('button').textContent='保存替换';form.elements.key.focus();
    }else if(action==='delete'){
      if(confirm('删除这把 AI 钥匙？'))void saveAiKey('delete',{id});
    }else void saveAiKey('move',{id,direction:action==='up'?-1:1});
  });
}
