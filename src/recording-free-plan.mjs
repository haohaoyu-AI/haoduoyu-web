import {createHash} from 'node:crypto';

// 只在归档签名已经通过的独立任务中使用。授权由管理员核实套餐后作为独立 Worker 密文放入，
// 限定具体账户、脚本、签名身份和订阅快照，最长一天。美服不能提供、续期或替换授权。
const SIGNED=Symbol('recording.signed');
export const signedWork=env=>Boolean(env?.[SIGNED]);
const MAX_APPROVAL_MS=86400000;
export function authorizationCurrent(env,now=Date.now()) {
  const approval=env?.[SIGNED];
  return Boolean(approval&&env.RECORDING_SIGNED_TRANSCRIBE==='1'&&env.RECORDING_AI_HARD_FREE==='1'&&
    approval.allow===true&&approval.plan==='Workers Free'&&approval.account===env.RECORDING_CF_ACCOUNT&&
    approval.script===env.RECORDING_CF_SCRIPT&&approval.keyid===env.RECORDING_TRANSCRIBE_KEY_ID&&
    /^[a-f0-9]{64}$/.test(approval.subscriptions||'')&&Number.isSafeInteger(approval.verifiedAt)&&
    Number.isSafeInteger(approval.expiresAt)&&approval.verifiedAt<=now&&approval.expiresAt>now&&
    approval.expiresAt-approval.verifiedAt<=MAX_APPROVAL_MS);
}
export function signedEnvironment(env,keyid) {
  if(!keyid||keyid!==env.RECORDING_TRANSCRIBE_KEY_ID||typeof env.RECORDING_FREE_AI?.run!=='function'||
    typeof env.RECORDING_FREE_APPROVAL!=='string')return null;
  let approval;
  try {approval=JSON.parse(env.RECORDING_FREE_APPROVAL);} catch {return null;}
  const signed=Object.assign(Object.create(env),{[SIGNED]:approval});
  return authorizationCurrent(signed)?signed:null;
}

function canonical(value) {
  if(Array.isArray(value))return value.map(canonical);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
}
// 订阅接口只用来发现变动，不推断免费资格。允许明确核验时就是空表或有其他产品的账户。
// 只接受完整清单，任何字段变化都须重新核实。即使误登记了付费 Workers 也不能通过。
export function subscriptionDigest(page) {
  const rows=page?.result,info=page?.result_info;
  if(page?.success!==true||page.errors?.length||!Array.isArray(rows)||info?.page!==1||
    info.count!==rows.length||info.total_count!==rows.length)return null;
  for(const item of rows) {
    const plan=item?.rate_plan;
    if(![item?.id,item?.state,plan?.id,plan?.public_name].every(x=>typeof x==='string'&&x.trim())||
      !Number.isFinite(item.price)||item.price<0)return null;
    if(/workers?|ai gateway/i.test(plan.id+' '+plan.public_name)&&
      (plan.public_name!=='Workers Free'||item.price!==0||plan.scope!=='account'||item.state!=='Provisioned'))return null;
  }
  const data=rows.map(row=>JSON.stringify(canonical(row))).sort();
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export async function verifiedWorkersFree(env) {
  if(!authorizationCurrent(env))return false;
  const {RECORDING_CF_ACCOUNT:account,RECORDING_CF_SCRIPT:script,RECORDING_CF_READ_TOKEN:token,CF_VERSION_METADATA:version}=env;
  if(!/^[a-f0-9]{32}$/.test(account||'')||!/^[a-z0-9_-]{1,63}$/.test(script||'')||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(version?.id||'')||!token)return false;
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
      !bindings.some(b=>b.name==='RECORDING_FREE_AI'&&b.type==='ai')||
      !bindings.some(b=>b.name==='RECORDING_FREE_APPROVAL'&&b.type==='secret_text')||
      !bindings.some(b=>b.name==='RECORDING_CF_READ_TOKEN'&&b.type==='secret_text'))return false;
    const digest=subscriptionDigest(await read('/subscriptions'));
    return digest===env[SIGNED].subscriptions&&authorizationCurrent(env);
  } catch {return false;}
}
