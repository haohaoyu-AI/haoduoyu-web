import {setLocalTranscriptionFirst} from './local-transcription-pref.mjs';
// 设置 → API 管理 →「每个功能用哪家」：一次改一个功能，点「保存」才算数。数据在 ai-providers-store.mjs。
import {loadProviderModels,providerBox,repaintBox,sendProviders} from './ai-providers-store.mjs';
import {renderFeatureRows} from './pages/ai-feature-rows.mjs';

// bases：打开修改时网站上存的是什么，保存前拿来比，别处改过的不会被悄悄盖掉。
const freshFeatureUi=()=>({drafts:{},messages:{},bases:{},folds:{}});
let featureUi=freshFeatureUi(),featureEpoch;
const featurePanel=()=>document.querySelector('#ai-feature-settings');
const featureOf=id=>providerBox().view?.features.find(item=>item.id===id);
/** 现在的选择。没有钥匙的那家照样列着，免得一改就把它丢了；一家都没有时先空着。 */
const featureDraft=feature=>({providers:feature.providers.map(({provider,model})=>({provider,model})),
  effort:feature.effort,off:Boolean(feature.off),automatic:Boolean(feature.automatic?.enabled)});
const sameJson=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const routeOf=({providers,effort})=>({providers,effort});
const featureDirty=id=>{const feature=featureOf(id);return Boolean(feature&&featureUi.drafts[id]&&!sameJson(featureUi.drafts[id],featureDraft(feature)));};
function featureContents() {
  const box=providerBox();
  if(featureEpoch!==box.epoch){featureUi=freshFeatureUi();featureEpoch=box.epoch;}
  return renderFeatureRows(box,{...featureUi,dirty:featureDirty});
}
/** 主人存过的选择。没排过顺序的，顺序跟着钥匙走，加删钥匙不算别处改过。 */
const savedChoice=feature=>JSON.stringify([feature.custom?routeOf(featureDraft(feature)):feature.effort,Boolean(feature.off),
  Boolean(feature.automatic?.enabled)]);
const rebaseFeature=id=>{featureUi.bases={...featureUi.bases,[id]:savedChoice(featureOf(id))};};
export function paintFeatures(){const node=featurePanel();if(node)repaintBox(node,featureContents());}
export function aiFeaturePanel() {
  if(!featurePanel())featureUi={...featureUi,messages:{}};
  return `<section class="card panel ai-settings" id="ai-feature-settings">${featureContents()}</section>`;
}
function sayFeature(id,text,error=false){featureUi.messages={...featureUi.messages,[id]:text?{text,error}:null};paintFeatures();}
function readModels(draft) {
  if(draft?.automatic)return;
  for(const item of draft?.providers||[])if(item.provider!=='compatible')void loadProviderModels(item.provider);
}
function openFeature(id) {
  const feature=featureOf(id);
  if(!feature)return;
  featureUi.drafts={...featureUi.drafts,[id]:featureDraft(feature)};rebaseFeature(id);
  sayFeature(id,'');readModels(featureUi.drafts[id]);
  featurePanel()?.querySelector(`[data-ai-feature-row="${id}"] select`)?.focus({preventScroll:true});
}
/** 首选换一家：原来的往后排，接着当备用；换成备用里已有的，两家对调。备用选「不用」就去掉它。 */
export function pickProvider(providers,index,provider) {
  const next=providers.map(item=>({...item})),at=next.findIndex(item=>item.provider===provider);
  if(!provider)next.splice(index,1);
  else if(at>=0)[next[at],next[index]]=[next[index],next[at]];
  else if(!index)next.unshift({provider,model:''});
  else next[index]={provider,model:''};
  return next.filter(Boolean);
}
function pickFeature(target) {
  const {feature:id,aiPick:kind,index}=target.dataset,draft=featureUi.drafts[id];
  if(!draft)return;
  const next={...draft};
  if(kind==='provider')next.providers=pickProvider(draft.providers,Number(index),target.value);
  else if(kind==='model')next.providers=draft.providers.map((item,at)=>at===Number(index)?{...item,model:target.value}:item);
  else if(kind==='effort')next.effort=target.value;
  else if(kind==='mode')next.automatic=target.value==='auto';
  else next.off=target.checked;
  featureUi.drafts={...featureUi.drafts,[id]:next};
  sayFeature(id,'');readModels(next);
}
/** 修改的时候别处改过这个功能：说清现在是什么，填好的留着；没变过返回空。 */
function featureClash(id) {
  const feature=featureOf(id);
  if(featureUi.bases[id]===savedChoice(feature))return '';
  rebaseFeature(id);
  const now=feature.off?'全部关闭':feature.automatic?.enabled?'自动选用':feature.providers.map(item=>item.name).join('、再用 ')||'还没选';
  return `别处刚改过，现在是：${now}。要用你选的就再点一次保存。`;
}
async function sendFeature(id,name,body,done) {
  sayFeature(id,'');
  const draft=featureUi.drafts[id];
  try {
    await sendProviders(name,'/settings',{expected_version:providerBox().view.version,...body},'PUT');
    if(featureUi.drafts[id]===draft){featureUi.drafts={...featureUi.drafts};delete featureUi.drafts[id];}
    sayFeature(id,done);
  }catch(error){
    if(error.stale)return;
    if(error.conflict&&featureOf(id)&&featureUi.drafts[id])return sayFeature(id,featureClash(id)||error.message,true);
    sayFeature(id,error.message||'没有保存，请重试',true);
  }
}
function saveFeature(id) {
  const feature=featureOf(id),draft=featureUi.drafts[id];
  if(!feature||!draft||!featureDirty(id))return;
  const clash=featureClash(id);
  if(clash)return sayFeature(id,clash,true);
  const was=featureDraft(feature),moved=!sameJson(routeOf(draft),routeOf(was));
  if(moved&&!draft.providers.length)return sayFeature(id,'请先选一家',true);
  return sendFeature(id,'save-feature::'+id,{...(moved?{routes:{[id]:routeOf(draft)}}:{}),...(draft.off===was.off?{}:{todo_off:draft.off}),
    ...(draft.automatic===was.automatic?{}:{automatic:{[id]:draft.automatic}})},'已保存');
}
/** 正在录的那一段马上照新的来（cloud-captions.mjs）。 */
const captionsChanged=name=>{if(name.startsWith('cloud_captions'))window.dispatchEvent(new Event('haoduoyu:cloud-captions'));};
/** 每月最多几小时：填完离开就存。 */
async function saveHours(target) {
  const {feature:id,aiHours:name}=target.dataset,hours=Number(target.value),node=featurePanel();
  sayFeature(id,'');
  try {
    if(!(hours>=1&&hours<=300))throw new Error('请填 1 到 300 小时');
    await sendProviders('hours::'+name,'/settings',{expected_version:providerBox().view.version,[name]:hours},'PUT');
    sayFeature(id,'已保存');captionsChanged(name);
  }catch(error){
    if(error.stale)return;
    if(node)node.__painted='';
    sayFeature(id,error.message||'没有保存，请重试',true);
  }
}
/** 拨一下就存。没存成就画回原来的样子。 */
async function flipSwitch(target) {
  const {feature:id,aiSwitch:name}=target.dataset,on=target.checked;
  sayFeature(id,'');
  try {
    await sendProviders('switch::'+name,'/settings',{expected_version:providerBox().view.version,[name]:on},'PUT');
    sayFeature(id,on?'已打开':'已关掉');
    captionsChanged(name);
  }catch(error){
    if(error.stale)return;
    const node=featurePanel();
    if(node)node.__painted='';
    sayFeature(id,error.message||'没有保存，请重试',true);
  }
}
export function registerFeatureSettings() {
  document.addEventListener('toggle',({target})=>{
    const id=target.dataset?.aiFeatureFold;
    if(id&&featureEpoch===providerBox().epoch&&featurePanel()?.contains(target))featureUi.folds[id]=target.open;
  },true);
  document.addEventListener('click',event=>{
    const target=event.target.closest?.('#ai-feature-settings [data-ai-do]');
    if(!target||featureEpoch!==providerBox().epoch)return;
    const {aiDo:action,id}=target.dataset;
    if(action==='edit-feature')openFeature(id);
    else if(action==='cancel-feature'){featureUi.drafts={...featureUi.drafts};delete featureUi.drafts[id];sayFeature(id,'');}
    else if(action==='reset-feature')void sendFeature(id,'reset-feature::'+id,{routes:{[id]:null}},'已恢复原来的顺序');
  });
  document.addEventListener('change',event=>{
    const local=event.target.dataset?.localAsrPreference!==undefined &&
      event.target.closest?.('#ai-feature-settings [data-local-asr-preference]');
    if(local){
      const ok=setLocalTranscriptionFirst(local.value==='local');
      if(ok)paintFeatures();
      const tip=featurePanel()?.querySelector('[data-local-asr-feedback]');
      if(tip)tip.textContent=ok?'已保存本机首选方式。':'本机无法保存设置，请重试。';
      return;
    }
    if(featureEpoch!==providerBox().epoch)return;
    if(event.target.closest?.('#ai-feature-settings [data-ai-pick]'))pickFeature(event.target);
    else if(event.target.closest?.('#ai-feature-settings [data-ai-switch]'))void flipSwitch(event.target);
    else if(event.target.closest?.('#ai-feature-settings [data-ai-hours]'))void saveHours(event.target);
  });
  document.addEventListener('submit',event=>{
    if(!event.target.closest?.('#ai-feature-settings'))return;
    event.preventDefault();if(featureEpoch===providerBox().epoch)void saveFeature(event.target.dataset.feature);
  });
}
