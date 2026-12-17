// 只在归档签名已经通过的独立领取及交片请求中使用。网页、普通绑定和配置字符串不能单独授权。
const SIGNED=Symbol('recording.signed');
export const signedWork=env=>env?.[SIGNED]===true;
export function signedEnvironment(env,keyid) {
  if(!keyid||keyid!==env.RECORDING_TRANSCRIBE_KEY_ID||env.RECORDING_SIGNED_TRANSCRIBE!=='1'||
    env.RECORDING_AI_HARD_FREE!=='1'||typeof env.RECORDING_FREE_AI?.run!=='function')return null;
  return Object.assign(Object.create(env),{[SIGNED]:true});
}

// 只向官方固定地址发只读请求。版本归属和套餐必须分别有正面证明，不能用「没找到付费项」代替。
// 不依赖美服上报的套餐。若实际账户不提供明确的 Workers Free 记录，这条路就保持关闭。
export async function verifiedWorkersFree(env) {
  if(!signedWork(env))return false;
  const {RECORDING_CF_ACCOUNT:account,RECORDING_CF_SCRIPT:script,RECORDING_CF_READ_TOKEN:token,
    RECORDING_FREE_RATE_ID:rate,CF_VERSION_METADATA:version}=env;
  if(!/^[a-f0-9]{32}$/.test(account||'')||!/^[a-z0-9_-]{1,63}$/.test(script||'')||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(version?.id||'')||!token||!rate)return false;
  const read=async path=>{
    const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{
      headers:{Authorization:'Bearer '+token,'Cache-Control':'no-store'},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4000)});
    if(!response.ok)return null;
    const data=await response.json();
    return data?.success===true&&!data.errors?.length?data:null;
  };
  try {
    const current=(await read('/workers/scripts/'+script+'/versions/'+version.id))?.result;
    const bindings=current?.resources?.bindings;
    if(current?.id!==version.id||!Array.isArray(bindings)||
      !bindings.some(b=>b.name==='CF_VERSION_METADATA'&&b.type==='version_metadata')||
      !bindings.some(b=>b.name==='RECORDING_FREE_AI'&&b.type==='ai'))return false;
    const page=await read('/subscriptions');
    if(page?.result_info?.page!==1||page.result_info.count!==1||page.result_info.total_count!==1||page.result?.length!==1)return false;
    const [item]=page.result,plan=item.rate_plan,now=Date.now();
    return plan?.id===rate&&plan.public_name==='Workers Free'&&plan.scope==='account'&&
      item.price===0&&item.state==='Provisioned'&&Date.parse(item.current_period_start)<=now&&Date.parse(item.current_period_end)>now+60000;
  } catch {return false;}
}
