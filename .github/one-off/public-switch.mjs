// 一次性操作（2026-12-17 主人同意先止血）：关掉正式站的公开模式和归档公开读取。这个文件和整个临时分支用完就删。
// 关 = 去掉 PUBLIC_BUSINESS_MODE、DRIVE_ARCHIVE_PUBLIC_READ；开回去 = 两个都加回 1。工作台归属（PUBLIC_BUSINESS_USER_ID、
// PUBLIC_BUSINESS_ACCOUNT_IDS）、同步密钥和别的绑定一律原样继承。做法和 12-13 开日记页一样：取回线上同一份代码原样重传，
// 只改这两个变量，核对通过才切到 100%。代码字节、运行设置、提交标记都不变；以后自动发布按名继承，不会加回来。
// 公开日志只打印状态码、版本号、固定代码、是/否、数量和分钟数；不打印令牌、编号、绑定名单、别的绑定值或任何正文。
import {createHash} from 'node:crypto';
import {versionSnapshot} from '../scripts/cloudflare-publish.mjs';

const API='https://api.cloudflare.com/client/v4';
const SITE='https://haoduoyu.xyz';
const env=process.env;
const account=env.CLOUDFLARE_ACCOUNT_ID||'';
const token=env.CLOUDFLARE_API_TOKEN||'';
const worker=env.CLOUDFLARE_WORKER_NAME||'';
const mode=env.ONE_OFF_MODE||'';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PUBLIC={name:'PUBLIC_BUSINESS_MODE',type:'plain_text',text:'1'},ARCHIVE={name:'DRIVE_ARCHIVE_PUBLIC_READ',type:'plain_text',text:'1'};
const OURS=new Set([PUBLIC.name,ARCHIVE.name]);
// 只报告这几个开关的取值；归属编号只报有没有、和库里的用户对不对得上。
const PLAIN=['LOGIN_REQUIRED','PUBLIC_BUSINESS_MODE','RECORDING_LIBRARY','DIARY_PAGE','DRIVE_ARCHIVE_PUBLIC_READ','DRIVE_ARCHIVE_INCLUDE_REFLECTIONS',
  'TRUST_CF_CONNECTING_IP'];
const PRESENCE=['PUBLIC_BUSINESS_USER_ID','PUBLIC_BUSINESS_ACCOUNT_IDS','DAILY_NOTES_OWNER_ID','DRIVE_ARCHIVE_SYNC_TOKEN'];
// 线上代码里有登录总闸的标记（src/site-login.mjs、src/worker.mjs 里才有的固定代码）。
const GATE_MARKERS=['LOGIN_NOT_ON','LOGIN_REQUIRED','这把钥匙不能用在这个接口'];
// 关掉以后不带凭证问：这几处该被拒（401/403/404），首页（登录框）该 200。只看状态码，不读、不打印正文。
const BLOCKED=['/api/v1/auth/me','/api/v1/todos','/api/v1/drive-archive/diaries','/api/v1/recordings','/api/v1/ai-reports','/api/v1/review/bundle'];
// 线上第 171 版的老代码里，这四类不登录也能读（只拦写）：只记状态码，告诉主人还公开着，要等 #422 的登录总闸。
const STILL_OPEN=['/api/v1/note-entries?date=2026-12-01','/api/v1/memos','/api/v1/work-reminders?date=2026-12-01','/api/v1/daily-scores?date=2026-12-01'];

class Stop extends Error {constructor(code,extra={}) {super(code);this.code=code;this.extra=extra;}}
const log=value=>console.log(JSON.stringify(value));
const base=()=>`/accounts/${account}/workers/scripts/${worker}`;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const canonical=value=>JSON.stringify(sortDeep(value));
function sortDeep(value) {
  if(Array.isArray(value))return value.map(sortDeep);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,sortDeep(value[key])]));
  return value;
}
function expectEnv(name,pattern) {const value=env[name]||'';if(!pattern.test(value))throw new Stop('EXPECTED_'+name);return value;}

// 每一步只放行这一步需要的那一次写；其余一律拒绝。
let allowWrite=()=>false;
async function call(path,{method='GET',body}={}) {
  if(method!=='GET'&&!allowWrite(path,method,body))throw new Stop('WRITE_GUARD',{method});
  const headers={authorization:'Bearer '+token,accept:'application/json'};
  if(typeof body==='string')headers['content-type']='application/json';
  let response;
  try {response=await fetch(API+path,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(90000)});}
  catch {return {ok:false,http:0};}
  let json;
  try {json=JSON.parse(await response.text());} catch {return {ok:false,http:response.status};}
  if(!json?.success)return {ok:false,http:response.status,code:json?.errors?.[0]?.code??null};
  return {ok:true,http:response.status,result:json.result};
}
function must(result,code) {
  if(!result.ok)throw new Stop(code,{http:result.http,error_code:result.code??null});
  return result.result;
}
async function scriptState() {
  const deployments=must(await call(base()+'/deployments?per_page=1'),'DEPLOYMENTS');
  const versions=must(await call(base()+'/versions?page=1&per_page=1'),'VERSIONS');
  const deployment=deployments?.deployments?.[0];
  const active=deployment?.strategy==='percentage'&&deployment.versions?.length===1&&
    deployment.versions[0].percentage===100?deployment.versions[0].version_id:null;
  return {deploymentId:deployment?.id,active,latest:versions?.items?.[0]?.id};
}
async function readbackActive(expectedId,deploymentId) {
  // 刚部署完立刻读，部署列表可能还是旧的：隔 3 秒重读，最多 10 次。
  let last=null;
  for(let i=1;i<=10;i++) {
    last=await scriptState();
    if(last.active===expectedId&&last.deploymentId===deploymentId)return {...last,reads:i};
    await sleep(3000);
  }
  return {...last,reads:10};
}
function watched(bindings) {
  const found=name=>bindings.find(item=>item.name===name);
  return {...Object.fromEntries(PLAIN.map(name=>[name,!found(name)?'unset':found(name).type==='plain_text'?found(name).text:'set:'+found(name).type])),
    ...Object.fromEntries(PRESENCE.map(name=>[name,found(name)?'set:'+found(name).type:'unset']))};
}
async function liveContent(versionId) {
  let response;
  try {response=await fetch(API+base()+'/content/v2?version='+versionId,{headers:{authorization:'Bearer '+token},
    redirect:'error',signal:AbortSignal.timeout(90000)});}
  catch {throw new Stop('CONTENT_TRANSPORT');}
  if(!response.ok)throw new Stop('CONTENT_HTTP',{http:response.status});
  const entry=response.headers.get('cf-entrypoint'),type=response.headers.get('content-type')||'';
  let bytes;
  if(type.startsWith('multipart/form-data')) {
    const form=await response.formData();
    const files=[...form.entries()].filter(([,value])=>typeof value!=='string');
    if(files.length!==1||files[0][0]!=='worker.mjs')throw new Stop('CONTENT_MODULES',{modules:files.length});
    bytes=Buffer.from(await files[0][1].arrayBuffer());
  }else bytes=Buffer.from(await response.arrayBuffer());
  if(entry&&entry!=='worker.mjs')throw new Stop('CONTENT_ENTRYPOINT');
  return {bytes,sha256:createHash('sha256').update(bytes).digest('hex')};
}
const hasGate=bytes=>{const text=bytes.toString('utf8');return GATE_MARKERS.every(marker=>text.includes(marker));};

// 只读：最近有没有正在传的录音（只打印数量和分钟数），和库里有几个用户、是不是配置的主人。
async function activity(snap) {
  const db=snap.bindings.find(item=>item.type==='d1'&&item.name==='DB');
  if(!UUID.test(db?.id||''))throw new Stop('DB_BINDING');
  const path=`/accounts/${account}/d1/database/${db.id}/query`;
  let asked=0;
  const select=async(sql,params=[])=>{
    asked++;
    if(!/^SELECT [^;]+$/.test(sql))throw new Stop('SELECT_ONLY');
    const body=JSON.stringify({sql,params});
    allowWrite=(p,method,sent)=>p===path&&method==='POST'&&sent===body;
    try {return must(await call(path,{method:'POST',body}),'D1_QUERY_'+asked)?.[0]?.results??[];} finally {allowWrite=()=>false;}
  };
  const now=Date.now(),ago=t=>Number.isFinite(t)&&t>0?Math.round((now-t)/60000):null;
  const users=await select('SELECT id FROM matrix_users');
  const owner=[PRESENCE[2],PRESENCE[0]].map(name=>snap.bindings.find(item=>item.name===name&&item.type==='plain_text')?.text)
    .find(id=>typeof id==='string'&&/^[0-9a-f-]{36}$/i.test(id))||null;
  const rec=await select("SELECT count(*) AS n,max(updated_at) AS t FROM matrix_recordings WHERE status='recording' AND deleted_at IS NULL");
  const recent=await select("SELECT count(*) AS n FROM matrix_recordings WHERE status='recording' AND deleted_at IS NULL AND updated_at>?",[now-30*60000]);
  const seg=await select('SELECT max(updated_at) AS t FROM matrix_recording_segments');
  const any=await select('SELECT max(updated_at) AS t FROM matrix_recordings WHERE deleted_at IS NULL');
  return {users:users.length,owner_is_the_user:users.length===1&&owner!==null&&users[0].id===owner,
    recordings_still_recording:rec[0]?.n??null,recordings_recording_touched_last_30min:recent[0]?.n??null,
    minutes_since_recording_row_change:ago(any[0]?.t),minutes_since_segment_change:ago(seg[0]?.t)};
}
async function current() {
  const now=await scriptState();
  if(!UUID.test(now.active||''))throw new Stop('ACTIVE_DEPLOYMENT_SHAPE');
  const version=must(await call(base()+'/versions/'+now.active),'ACTIVE_VERSION');
  return {now,version,snap:versionSnapshot(version,now.active)};
}

// 只读：线上是哪一版、哪份代码、有没有总闸、这几个开关、库里登录相关的数量。
async function status() {
  const pub={step:'status'};
  const {now,version,snap}=await current();
  pub.deployment_id=now.deploymentId;pub.active=now.active;pub.latest_is_active=now.latest===now.active;
  pub.number=version.number;pub.commit=version.annotations?.['workers/commit_sha']||null;
  pub.binding_count=snap.bindings.length;pub.switches=watched(snap.bindings);
  const content=await liveContent(now.active);
  pub.worker_bytes=content.bytes.length;pub.worker_sha256=content.sha256;pub.gate_in_code=hasGate(content.bytes);
  pub.activity=await activity(snap);
  log(pub);
}

// 不带任何凭证问正式站，只看状态码。关掉后 BLOCKED 都该被拒、首页 200；开回去后 /auth/me 该 200。
async function probe(path) {
  let http=0,code=null,type='';
  try {
    const response=await fetch(SITE+path,{redirect:'manual',headers:{accept:path==='/'?'text/html':'application/json'},signal:AbortSignal.timeout(30000)});
    http=response.status;type=(response.headers.get('content-type')||'').split(';')[0];
    if(path!=='/'&&!response.ok)try {code=(await response.json())?.error?.code??null;} catch {}
    else await response.body?.cancel?.().catch?.(()=>{});
  } catch {}
  return {http,code,type};
}
async function anonymousCheck(turnOff) {
  let results={};
  for(let round=1;round<=10;round++) {
    results={};
    for(const path of turnOff?[...BLOCKED,'/']:['/api/v1/auth/me']) results[path]=await probe(path);
    const ok=turnOff?BLOCKED.every(path=>[401,403,404].includes(results[path].http))&&results['/'].http===200&&results['/'].type==='text/html'
      :results['/api/v1/auth/me'].http===200;
    if(ok) {
      const open={};
      if(turnOff)for(const path of STILL_OPEN)open[path]=(await probe(path)).http;
      return {ok,rounds:round,results,still_open_status:open};
    }
    await sleep(3000);
  }
  return {ok:false,rounds:10,results};
}

async function republish(turnOff) {
  const pub={step:turnOff?'public-off':'public-on'};
  try {
    const expectedActive=expectEnv('EXPECTED_ACTIVE',UUID);
    const expectedSha=expectEnv('EXPECTED_WORKER_SHA256',/^[0-9a-f]{64}$/),expectedCommit=expectEnv('EXPECTED_COMMIT',/^[0-9a-f]{40}$/);
    const before=await scriptState();
    pub.before={deployment_id:before.deploymentId,active:before.active,latest:before.latest};
    if(before.active!==expectedActive||before.latest!==expectedActive)throw new Stop('BASELINE_MISMATCH');
    const scripts=must(await call('/accounts/'+account+'/workers/scripts'),'SCRIPTS');
    const matching=(Array.isArray(scripts)?scripts:[]).filter(item=>item?.id===worker);
    if(matching.length!==1||matching[0].has_assets!==false)throw new Stop('ASSETS_ABSENCE_NOT_CONFIRMED');
    const v0=must(await call(base()+'/versions/'+expectedActive),'V0');
    const snap0=versionSnapshot(v0,expectedActive);
    pub.switches_before=watched(snap0.bindings);
    const find=want=>snap0.bindings.find(item=>item.name===want.name);
    const isOn=want=>find(want)?.type==='plain_text'&&find(want)?.text==='1';
    // 关：两个都开着才动（只开着一个、或是别的取值，一律停下让人看）。开回去：两个都没有才动。
    if(turnOff?!(isOn(PUBLIC)&&isOn(ARCHIVE)):(find(PUBLIC)||find(ARCHIVE)))throw new Stop('SWITCH_STATE_UNEXPECTED');
    if(find({name:'LOGIN_REQUIRED'}))throw new Stop('LOGIN_REQUIRED_PRESENT');
    if(pub.switches_before.PUBLIC_BUSINESS_USER_ID==='unset'||pub.switches_before.PUBLIC_BUSINESS_ACCOUNT_IDS==='unset')
      throw new Stop('OWNERSHIP_VARS_MISSING');
    const commit=v0.annotations?.['workers/commit_sha'];
    if(commit!==expectedCommit)throw new Stop('V0_COMMIT_MISMATCH');
    const combinedBefore=must(await call(base()+'/settings'),'SETTINGS_BEFORE');
    const scriptSettingsBefore=must(await call(base()+'/script-settings'),'SCRIPT_SETTINGS_BEFORE');
    const content=await liveContent(expectedActive);
    pub.content={bytes:content.bytes.length,sha256:content.sha256,gate_in_code:hasGate(content.bytes)};
    if(content.sha256!==expectedSha)throw new Stop('CONTENT_SHA_MISMATCH');
    pub.activity=await activity(snap0);
    if(pub.activity.users!==1||!pub.activity.owner_is_the_user)throw new Stop('OWNER_NOT_CONFIRMED');
    const kept=snap0.bindings.filter(item=>!OURS.has(item.name)),adding=turnOff?[]:[{...PUBLIC},{...ARCHIVE}];
    const metadata={main_module:'worker.mjs',
      bindings:[...kept.map(({name})=>({name,type:'inherit'})),...adding],
      compatibility_date:snap0.runtime.compatibility_date,
      compatibility_flags:snap0.runtime.compatibility_flags??combinedBefore.compatibility_flags??[],
      annotations:{'workers/commit_sha':commit}};
    for(const key of ['usage_model','limits','exports']) {
      if(Object.hasOwn(snap0.runtime,key))metadata[key]=snap0.runtime[key];
      else if(Object.hasOwn(combinedBefore,key))metadata[key]=combinedBefore[key];
    }
    const placement=snap0.script.placement_mode||(combinedBefore.placement?.mode==='smart'?'smart':null);
    if(placement)metadata.placement={mode:placement};
    pub.metadata={binding_count:metadata.bindings.length,compatibility_date:metadata.compatibility_date,placement:placement||null,commit};
    const form=new FormData();
    form.set('metadata',JSON.stringify(metadata));
    form.set('worker.mjs',new Blob([content.bytes],{type:'application/javascript+module'}),'worker.mjs');
    const recheck=await scriptState();
    if(recheck.active!==expectedActive||recheck.latest!==expectedActive)throw new Stop('BASELINE_CHANGED_BEFORE_UPLOAD');
    const uploadPath=base()+'/versions?bindings_inherit=strict';
    allowWrite=(path,method,body)=>path===uploadPath&&method==='POST'&&body===form;
    const uploaded=await call(uploadPath,{method:'POST',body:form});
    allowWrite=()=>false;
    if(!uploaded.ok){pub.upload={http:uploaded.http,error_code:uploaded.code??null};
      pub.observed=await scriptState();throw new Stop('UPLOAD_REJECTED_OR_UNCERTAIN');}
    const v1Id=uploaded.result?.id;
    if(!UUID.test(v1Id||'')||v1Id===expectedActive)throw new Stop('UPLOAD_RESPONSE');
    pub.uploaded_version_id=v1Id;
    const v1=must(await call(base()+'/versions/'+v1Id),'V1');
    const snap1=versionSnapshot(v1,v1Id);
    const expectedBindings=[...kept,...adding].sort((a,b)=>a.name.localeCompare(b.name));
    pub.checks={
      bindings_as_expected:canonical(snap1.bindings)===canonical(expectedBindings),
      binding_count:snap1.bindings.length===snap0.bindings.length+(turnOff?-2:2),
      script_same:canonical(snap1.script)===canonical(snap0.script),
      runtime_same:canonical(snap1.runtime)===canonical(snap0.runtime),
      content_etag_same:v1.resources?.script?.etag===v0.resources?.script?.etag,
      commit_same:v1.annotations?.['workers/commit_sha']===commit,
      next_number:Number.isSafeInteger(v0.number)&&v1.number===v0.number+1,
    };
    pub.v0_number=v0.number;pub.v1_number=v1.number;pub.switches_after=watched(snap1.bindings);
    if(!Object.values(pub.checks).every(Boolean)){pub.status='uploaded_not_deployed';throw new Stop('UPLOAD_VERIFY_FAILED');}
    const ready=await scriptState();
    if(ready.active!==expectedActive||ready.latest!==v1Id){pub.status='uploaded_not_deployed';throw new Stop('STATE_CHANGED_BEFORE_DEPLOY');}
    const deployPath=base()+'/deployments';
    const deployBody=JSON.stringify({strategy:'percentage',versions:[{version_id:v1Id,percentage:100}]});
    allowWrite=(path,method,body)=>path===deployPath&&method==='POST'&&body===deployBody;
    const deployed=await call(deployPath,{method:'POST',body:deployBody});
    allowWrite=()=>false;
    if(!deployed.ok){pub.deploy={http:deployed.http,error_code:deployed.code??null};pub.observed=await scriptState();
      pub.status='deploy_uncertain';throw new Stop('DEPLOY_REJECTED_OR_UNCERTAIN');}
    pub.deployment_id=deployed.result?.id;pub.deployed_at=new Date().toISOString();
    const after=await readbackActive(v1Id,pub.deployment_id);
    pub.after={deployment_id:after.deploymentId,active:after.active,latest:after.latest,reads:after.reads};
    const combinedAfter=must(await call(base()+'/settings'),'SETTINGS_AFTER');
    const scriptSettingsAfter=must(await call(base()+'/script-settings'),'SCRIPT_SETTINGS_AFTER');
    pub.anonymous=await anonymousCheck(turnOff);
    pub.after_checks={
      active_is_new:after.active===v1Id&&after.latest===v1Id&&after.deploymentId===pub.deployment_id,
      settings_bindings_as_expected:canonical(versionSnapshot({...v1,resources:{...v1.resources,bindings:combinedAfter.bindings}},v1Id).bindings)===canonical(expectedBindings),
      script_settings_same:canonical(scriptSettingsAfter)===canonical(scriptSettingsBefore),
      anonymous_as_expected:pub.anonymous.ok,
    };
    pub.status=Object.values(pub.after_checks).every(Boolean)?'deployed':'deployed_check_failed';
    log(pub);
    if(pub.status!=='deployed')process.exitCode=1;
  }catch(error) {
    log(pub);
    throw error;
  }
}

async function main() {
  if(!/^[0-9a-f]{32}$/i.test(account))throw new Stop('ACCOUNT');
  if(worker!=='haoduoyu-prod')throw new Stop('WORKER');
  if(!/^[\x21-\x7e]{20,1024}$/.test(token))throw new Stop('TOKEN_SHAPE');
  if(mode==='status')return status();
  if(mode==='public-off')return republish(true);
  if(mode==='public-on')return republish(false);
  throw new Stop('MODE');
}
try {await main();}
catch(error) {
  log({status:'stopped',code:error instanceof Stop?error.code:'UNEXPECTED',...(error instanceof Stop?error.extra:{})});
  process.exitCode=1;
}
