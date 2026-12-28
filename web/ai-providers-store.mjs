// 「API 管理」页共用的数据：几家服务、每个功能用哪家、额度、换了哪家的提醒。只在内存里，换登录就清空。
import {apiNetwork} from './core/api.mjs';
import {runtime} from './core/state.mjs';

const freshBox=()=>({epoch:runtime.sessionEpoch,view:null,loading:false,error:'',busy:'',models:{}});
let providersBox=freshBox(),providerTurn=0;
const providerListeners=new Set();
const emitProviders=()=>{for(const listener of providerListeners)listener();};
export function providerBox() {
  if(providersBox.epoch!==runtime.sessionEpoch){providersBox=freshBox();providerTurn++;}
  return providersBox;
}
export const watchProviders=listener=>{providerListeners.add(listener);};
export async function loadProviders() {
  const mine=providerBox(),turn=++providerTurn;
  mine.loading=true;mine.error='';emitProviders();
  try {
    const view=await apiNetwork('/ai-providers');
    if(mine!==providerBox()||turn!==providerTurn)return;
    mine.view=view;
  }catch(error) {
    if(mine!==providerBox()||turn!==providerTurn)return;
    mine.error=error.message||'读取失败';
  }
  mine.loading=false;emitProviders();
}
/** 一次只办一件。返回新的整页数据；别处先改过的，重新读一遍再把原因抛出去，填好的内容由各自的表单留着。 */
export async function sendProviders(name,path,body,method='POST') {
  const mine=providerBox();
  if(mine.busy)throw Object.assign(new Error('上一步还没做完，稍等一下再点'),{waiting:true});
  const current=()=>{if(mine!==providerBox())throw Object.assign(new Error('登录已切换'),{stale:true});};
  mine.busy=name;emitProviders();
  try {
    const data=await apiNetwork('/ai-providers'+path,{method,body});
    current();
    providerTurn++; // 正在路上的旧读取作废
    if(data.providers){mine.view=data;mine.loading=false;mine.error='';}
    else if(data.notices&&mine.view)mine.view={...mine.view,notices:mine.view.notices.map(item=>
      data.notices.some(left=>left.id===item.id)?item:{...item,seen:true})};
    return data;
  }catch(error) {
    current();
    if(error.status===409&&['VERSION_CONFLICT','KEY_CHANGED'].includes(error.code)) {
      const view=await apiNetwork('/ai-providers').catch(()=>null);
      current();
      if(view){providerTurn++;mine.view=view;mine.loading=false;}
      throw Object.assign(new Error('别处刚改过，已读到最新的。核对后再点一次。'),{conflict:true});
    }
    throw error;
  }finally{mine.busy='';if(mine===providerBox())emitProviders();}
}
/** 模型列表：打开选单时才读，每家每次登录读一次；换了钥匙重读。 */
export async function loadProviderModels(provider) {
  const mine=providerBox(),before=mine.models[provider];
  if(before&&!before.error||provider==='compatible')return;
  const entry=mine.models[provider]={loading:true,text:[],audio:[],error:''};
  emitProviders();
  try{Object.assign(entry,await apiNetwork('/ai-providers/models?provider='+provider));}
  catch(error){entry.error=error.message||'模型列表没读到';}
  entry.loading=false;
  if(mine===providerBox()&&mine.models[provider]===entry)emitProviders();
}
export function forgetProviderModels(provider){delete providerBox().models[provider];}

/** 只在内容真变了时重画，正在操作的那一格和光标留在原处。 */
export function repaintBox(node,html,after) {
  if(!node||node.__painted===html)return;
  const active=document.activeElement,key=node.contains?.(active)?active.dataset.f:'';
  const caret=key&&/^(?:text|password|url|textarea)$/.test(active.type)?[active.selectionStart,active.selectionEnd]:null;
  node.innerHTML=html;node.__painted=html;
  after?.(node);
  if(!key)return;
  const field=[...node.querySelectorAll('[data-f]')].find(item=>item.dataset.f===key);
  field?.focus({preventScroll:true});
  if(caret&&field)field.setSelectionRange(...caret);
}
