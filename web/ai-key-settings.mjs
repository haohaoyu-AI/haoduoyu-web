// 设置 → API 管理 →「我的钥匙」：加、换、删、测钥匙，填额度和上限。只收集操作，数据在 ai-providers-store.mjs。
import {forgetProviderModels,loadProviders,providerBox,repaintBox,sendProviders} from './ai-providers-store.mjs';
import {renderProviderCards} from './pages/ai-provider-cards.mjs';

let keysChanged=()=>{};
const freshKeyUi=()=>({form:null,tested:{},accounts:{},messages:{},folds:{}});
let keyUi=freshKeyUi(),keyEpoch;
// 正在填的钥匙只留在这里，不写进网页源码；存好、取消、离开这一页就清掉。
let typedKey='';
const keyPanel=()=>document.querySelector('#ai-key-settings');
const showKey=node=>{const field=node?.querySelector?.('input[name=key]');if(field&&field.value!==typedKey)field.value=typedKey;};
function keyContents() {
  const box=providerBox();
  if(keyEpoch!==box.epoch){keyUi=freshKeyUi();typedKey='';keyEpoch=box.epoch;}
  return renderProviderCards(box,keyUi);
}
export function paintKeys() {
  const node=keyPanel();
  if(node)repaintBox(node,keyContents(),showKey);
}
/** 画这一块的外壳。换过登录就全清；重新进这一页时，没存的钥匙和测试结果不留，额度那些没存的改动留着。 */
export function aiKeyPanel() {
  if(!keyPanel()){keyUi={...keyUi,form:null,tested:{},messages:{}};typedKey='';}
  setTimeout(()=>{const node=keyPanel();if(node){node.__painted=undefined;paintKeys();}},0);
  return `<section class="card panel ai-settings" id="ai-key-settings">${keyContents()}</section>`;
}
const providerCardOf=id=>providerBox().view?.providers.find(card=>card.id===id);
function sayKey(key,text,error=false){keyUi.messages={...keyUi.messages,[key]:text?{text,error}:null};paintKeys();}
/** 办一件事：做完说一句，没成把原因写在原处，填的内容都留着。 */
async function keyAct(name,path,body,{key,done='',method}={}) {
  sayKey(key,'');
  try {
    const data=await sendProviders(name,path,body,method);
    if(done)sayKey(key,done);
    return data;
  }catch(error){if(!error.stale)sayKey(key,error.message||'没有保存，请重试',true);return null;}
}
async function saveKey(id) {
  const {form}=keyUi,replacing=form?.kind==='replace',type=id.split(':')[0],key=typedKey.trim();
  if(!form)return;
  if(!key)return sayKey('form:'+id,'请先粘贴钥匙',true);
  const text=name=>(form[name]||'').trim();
  const body=replacing?{id:form.id,key}:{provider:type,key,note:text('note'),...(type==='compatible'?{baseUrl:text('baseUrl'),model:text('model')}:{})};
  const data=await keyAct(`save-key:${id}:`,'/keys/'+(replacing?'replace':'add'),body,{key:'form:'+id});
  if(!data)return;
  if(keyUi.form===form){keyUi.form=null;typedKey='';}
  if(type==='compatible')keyUi.folds={...keyUi.folds,others:true};
  const idle=type==='claude'&&!data.features.some(item=>item.providers.some(one=>one.provider==='claude'));
  sayKey('form:'+id,idle?'已保存。到下面「每个功能用哪家」里选上 Claude 才会用它。':'已保存');
  forgetProviderModels(type);keysChanged();
}
async function testKey(id,provider) {
  const mark=id||'builtin:'+provider,tested=(text,tone)=>{keyUi.tested={...keyUi.tested,[mark]:{text,tone}};paintKeys();};
  if(providerBox().busy)return sayKey('form:'+provider,'上一步还没做完，稍等一下再点');
  tested('正在测试…','');
  try {
    const {test}=await sendProviders(`test:${provider}:${id}`,'/keys/test',id?{id}:{provider});
    const good=test.state==='ok',tone=['invalid','quota','denied'].includes(test.state)?'bad':'warn';
    tested('测试：'+(good?'能用（看不出余额）':test.message),good?'good':tone);
  }catch(error){if(!error.stale)tested(error.message||'没测成，请重试','bad');}
}
async function dropKey(id,provider) {
  const {view}=providerBox(),card=providerCardOf(provider),key=card?.keys.find(item=>item.id===id);
  if(!key)return;
  const rest=view.providers.filter(item=>item.provider!=='claude').flatMap(item=>item.keys.filter(one=>!one.builtin));
  const back=card.provider!=='claude'&&rest.length===1&&view.providers.some(item=>item.builtin?.configured);
  if(!confirm(`删除 ${card.name} 钥匙 •••• ${key.last4}？${back?'删完会改用服务器内置的钥匙。':''}`))return;
  if(!await keyAct(`delete:${provider}:${id}`,'/keys/delete',{id},{key:'form:'+provider,done:'已删除'}))return;
  if(keyUi.form?.id===id){keyUi.form=null;typedKey='';paintKeys();}
  forgetProviderModels(card.provider);keysChanged();
}
const dollarsOf=value=>value===''||value===null||value===undefined?null:Number(value);
const ACCOUNT_FIELDS={gift_usd:'每月赠额参考',quota_usd:'每月额度',reset_day:'重新算的日子',cap_usd:'每月上限'};
const accountTexts=account=>Object.fromEntries(Object.keys(ACCOUNT_FIELDS).map(name=>[name,account?.[name]==null?'':String(account[name])]));
const editedFields=draft=>Object.keys(ACCOUNT_FIELDS).filter(name=>draft[name]!==draft.base[name]);
/** 表单开着时别处改过：没动过的格子换成最新的；动过的留着，返回一句话说清别处改成了什么。 */
function catchUpAccount(id) {
  const draft=keyUi.accounts[id],now=accountTexts(providerCardOf(id)?.account),edited=editedFields(draft);
  const clash=edited.filter(name=>now[name]!==draft.base[name]&&now[name]!==draft[name]);
  const kept=Object.fromEntries(edited.map(name=>[name,draft[name]]));
  if(Object.keys(now).some(name=>now[name]!==draft.base[name]))keyUi.accounts={...keyUi.accounts,[id]:{...draft,...now,...kept,base:now}};
  return clash.length?`别处刚改过：${clash.map(name=>ACCOUNT_FIELDS[name]+(now[name]===''?'清空了':'改成了 '+now[name])).join('，')}。要用你填的就再点一次保存。`:'';
}
async function saveAccount(id) {
  if(!keyUi.accounts[id])return;
  const clash=catchUpAccount(id),draft=keyUi.accounts[id];
  if(clash)return sayKey('account:'+id,clash,true);
  // 只交改过的格子，别的由网站照旧留着。
  const mine=providerBox();
  const body=Object.fromEntries(editedFields(draft).map(name=>[name,dollarsOf(draft[name])]));
  if(Object.values(body).some(Number.isNaN))return sayKey('account:'+id,'请填数字',true);
  if(!Object.keys(body).length)return sayKey('account:'+id,'没有改动');
  const data=await keyAct(`save-account:${id}:`,'/settings',{expected_version:providerBox().view.version,accounts:{[id]:body}},
    {key:'account:'+id,method:'PUT'});
  if(mine!==providerBox()||!keyUi.accounts[id])return;
  if(!data){const said=catchUpAccount(id);if(said)sayKey('account:'+id,said,true);return;}
  // 保存的时候又改了：接着留着。
  if(keyUi.accounts[id]===draft)keyUi.accounts={...keyUi.accounts,[id]:null};
  sayKey('account:'+id,'已保存');
}
async function calibrate(id,balance) {
  const key='calibrate:'+id;
  if(balance!==null&&(!Number.isFinite(balance)||balance<0))return sayKey(key,'请填官网上看到的余额',true);
  const data=await keyAct(`${balance===null?'uncalibrate':'calibrate'}:${id}:`,'/calibrate',{expected_version:providerBox().view.version,account:id,
    balance_usd:balance},{key,done:balance===null?'已取消':'已校准，往后的估算从这个数往下减'});
  if(data&&keyUi.accounts[id]){keyUi.accounts={...keyUi.accounts,[id]:{...keyUi.accounts[id],balance_usd:''}};paintKeys();}
}
function openKeyForm(kind,provider,id='') {
  keyUi.form={kind,provider,id};typedKey='';
  if(provider==='compatible')keyUi.folds={...keyUi.folds,others:true};
  sayKey('form:'+provider,'');
  keyPanel()?.querySelector('[data-ai-form=key] input')?.focus();
}
function openAccount(id) {
  const {account}=providerCardOf(id)||{};
  if(!account)return;
  const base=accountTexts(account);
  keyUi.accounts={...keyUi.accounts,[id]:keyUi.accounts[id]?null:{...base,base,balance_usd:''}};
  keyUi.messages={...keyUi.messages,['calibrate:'+id]:null};
  sayKey('account:'+id,'');
}
const keyActions={
  reload:()=>{const box=providerBox();if(!box.loading&&!box.busy)void loadProviders();},
  add:({provider})=>openKeyForm('add',provider),
  replace:({provider,id})=>openKeyForm('replace',provider,id),
  'cancel-key':({provider})=>{keyUi.form=null;typedKey='';sayKey('form:'+provider,'');},
  test:({provider,id})=>void testKey(id,provider),
  up:({provider,id})=>void keyAct(`up:${provider}:${id}`,'/keys/move',{id,direction:-1},{key:'form:'+provider}).then(data=>data&&keysChanged()),
  delete:({provider,id})=>void dropKey(id,provider),
  account:({provider})=>openAccount(provider),
  uncalibrate:({provider})=>void calibrate(provider,null),
  seen:()=>{const ids=(providerBox().view?.notices||[]).filter(item=>!item.seen).map(item=>item.id);
    void keyAct('seen::','/notices/seen',{ids},{key:'seen'});},
};
export function registerKeySettings(onChanged) {
  keysChanged=onChanged;
  const own=target=>target?.closest?.('#ai-key-settings');
  document.addEventListener('click',event=>{
    const target=event.target.closest?.('#ai-key-settings [data-ai-do]');
    if(target&&keyEpoch===providerBox().epoch)keyActions[target.dataset.aiDo]?.(target.dataset);
  });
  // 边填边记：同步、保存、别的卡片重画时，填的内容不丢。
  document.addEventListener('input',event=>{
    const {target}=event,form=target.closest?.('#ai-key-settings [data-ai-form]');
    if(!form||keyEpoch!==providerBox().epoch)return;
    if(form.dataset.aiForm!=='key'){const id=form.dataset.provider;keyUi.accounts={...keyUi.accounts,[id]:{...keyUi.accounts[id],[target.name]:target.value}};}
    else if(target.name==='key')typedKey=target.value;
    else if(keyUi.form)keyUi.form={...keyUi.form,[target.name]:target.value};
  });
  document.addEventListener('submit',event=>{
    if(!own(event.target))return;
    event.preventDefault();
    if(keyEpoch!==providerBox().epoch)return;
    const {aiForm:kind,provider}=event.target.dataset;
    // 数字框里打了别的字，浏览器只给空值：不能当成「没填」存上去。
    if([...event.target.elements||[]].some(field=>field.validity?.badInput))
      return sayKey((kind==='calibrate'?'calibrate:':'account:')+provider,'请填数字',true);
    if(kind==='key')void saveKey(provider);
    else if(kind==='account')void saveAccount(provider);
    else {const raw=keyUi.accounts[provider]?.balance_usd??'';void calibrate(provider,raw===''?NaN:Number(raw));}
  });
  document.addEventListener('toggle',event=>{
    const {target}=event;
    if(target.dataset?.aiFold&&own(target))keyUi.folds={...keyUi.folds,[target.dataset.aiFold]:target.open};
  },true);
}
