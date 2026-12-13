// 一次性操作（2026-12-13）：打开或关掉日记页。这个文件和整个临时分支用完就删。
// 一共三个变量，一起加、一起去：DIARY_PAGE=1、DRIVE_ARCHIVE_PUBLIC_READ=1、DRIVE_ARCHIVE_SYNC_TOKEN。
// 归档读取要有同步密钥才会应答（否则一律 404，日记页会一直提示没读出来）。这里的密钥当场随机生成，
// 不打印、不保存，没有任何人知道，所以同步和写入口对谁都是 401。归档表是空的，不导入任何东西。
// 做法和 12-12 开 RECORDING_LIBRARY 一样：取回线上同一份代码原样重传，其余绑定全部按名继承，
// 只多（或只少）这三个变量，核对通过才切到 100%。代码字节、运行设置、提交标记都不变。
// 公开日志只打印状态码、版本号和固定代码；不打印令牌、绑定名单或别的绑定值。
import {createHash,randomBytes} from 'node:crypto';
import {versionSnapshot} from '../scripts/cloudflare-publish.mjs';

const API='https://api.cloudflare.com/client/v4';
const env=process.env;
const account=env.CLOUDFLARE_ACCOUNT_ID||'';
const token=env.CLOUDFLARE_API_TOKEN||'';
const worker=env.CLOUDFLARE_WORKER_NAME||'';
const mode=env.ONE_OFF_MODE||'';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SWITCHES=Object.freeze([{name:'DIARY_PAGE',type:'plain_text',text:'1'},{name:'DRIVE_ARCHIVE_PUBLIC_READ',type:'plain_text',text:'1'},
  {name:'DRIVE_ARCHIVE_SYNC_TOKEN',type:'secret_text'}]);
const OURS=new Set(SWITCHES.map(item=>item.name));
const PLAIN=['PUBLIC_BUSINESS_MODE','RECORDING_LIBRARY','DIARY_PAGE','DRIVE_ARCHIVE_PUBLIC_READ','DRIVE_ARCHIVE_INCLUDE_REFLECTIONS'];
// 只报告这几个开关的有无和取值，别的绑定一概不看。
const WATCHED=[...PLAIN,'DRIVE_ARCHIVE_SYNC_TOKEN','DRIVE_ARCHIVE_AUDIO'];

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
// 只读核对用的查询写死在这里，只放行 SELECT，只打印数量。
const COUNT_SQL=["SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
  "SELECT mode,count(*) AS n FROM matrix_recordings WHERE deleted_at IS NULL GROUP BY mode ORDER BY mode",
  "SELECT count(*) AS n FROM matrix_recordings WHERE deleted_at IS NOT NULL",
  "SELECT count(*) AS n FROM idempotency WHERE actor LIKE 'diary-input:%'"];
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
  return Object.fromEntries(WATCHED.map(name=>{
    const found=bindings.find(item=>item.name===name);
    if(!found)return [name,'unset'];
    return [name,found.type==='plain_text'&&PLAIN.includes(name)?found.text:'set:'+found.type];
  }));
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

// 只读：线上是哪一版、哪份代码、这几个开关各是什么。
async function status() {
  const pub={step:'status'};
  const now=await scriptState();
  pub.deployment_id=now.deploymentId;pub.active=now.active;pub.latest_is_active=now.latest===now.active;
  if(!UUID.test(now.active||''))throw new Stop('ACTIVE_DEPLOYMENT_SHAPE');
  const version=must(await call(base()+'/versions/'+now.active),'ACTIVE_VERSION');
  const snap=versionSnapshot(version,now.active);
  pub.number=version.number;pub.commit=version.annotations?.['workers/commit_sha']||null;
  pub.binding_count=snap.bindings.length;pub.switches=watched(snap.bindings);
  const content=await liveContent(now.active);
  pub.worker_bytes=content.bytes.length;pub.worker_sha256=content.sha256;
  pub.sha_as_expected=content.sha256===(env.EXPECTED_WORKER_SHA256||'');
  log(pub);
}

// 只读：归档相关的表各有几行，录音和打字日记各有几条。只打印数量，不读任何内容。
async function counts() {
  const pub={step:'counts'};
  const now=await scriptState();
  if(!UUID.test(now.active||''))throw new Stop('ACTIVE_DEPLOYMENT_SHAPE');
  const version=must(await call(base()+'/versions/'+now.active),'ACTIVE_VERSION');
  const db=versionSnapshot(version,now.active).bindings.find(item=>item.type==='d1'&&item.name==='DB');
  if(!UUID.test(db?.id||''))throw new Stop('DB_BINDING');
  pub.active=now.active;
  const path=`/accounts/${account}/d1/database/${db.id}/query`;
  let asked=0;
  const select=async sql=>{
    pub.query=++asked;
    if(!/^SELECT [^;]+$/.test(sql))throw new Stop('SELECT_ONLY');
    const body=JSON.stringify({sql});
    allowWrite=(p,method,sent)=>p===path&&method==='POST'&&sent===body;
    try {return must(await call(path,{method:'POST',body}),'D1_QUERY_'+asked)?.[0]?.results??[];} finally {allowWrite=()=>false;}
  };
  const names=(await select(COUNT_SQL[0])).map(row=>row.name);
  const tables=names.filter(name=>name.includes('drive_archive'));
  const receipts=names.filter(name=>/(^|_)idempotency$/.test(name));
  if(!tables.every(name=>/^[a-z_][a-z0-9_]*$/.test(name)))throw new Stop('TABLE_NAMES');
  pub.archive_tables={};
  for(const name of tables)pub.archive_tables[name]=(await select(`SELECT count(*) AS n FROM "${name}"`))[0]?.n;
  pub.recordings_live_by_mode=Object.fromEntries((await select(COUNT_SQL[1])).map(row=>[row.mode,row.n]));
  pub.recordings_in_recently_deleted=(await select(COUNT_SQL[2]))[0]?.n;
  pub.receipt_tables=receipts.length;
  log(pub);
  // 第一次数之后新进来的录音：只看来自哪个端、什么状态、是在打开开关之前还是之后建的、是不是刚录的。不读内容和具体时间。
  log({step:'counts-new-recordings',rows:await select("SELECT source,mode,status,created_at>=1797188000000 AS created_after_switch,started_at>=1797187560000 AS started_after_first_count,note_entry_id IS NOT NULL AS saved_to_notes,audio_store,count(*) AS n FROM matrix_recordings WHERE deleted_at IS NULL AND created_at>=1797187560000 GROUP BY 1,2,3,4,5,6,7")});
  if(receipts.length===1&&/^[a-z_]+$/.test(receipts[0]))
    log({step:'counts-typed-diary',rows:(await select(COUNT_SQL[3].replace('FROM idempotency','FROM "'+receipts[0]+'"')))[0]?.n});
}

async function republish(turnOn) {
  const pub={step:turnOn?'switch-on':'switch-off'};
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
    const present=snap0.bindings.filter(item=>OURS.has(item.name));
    // 打开：三个都还没有才动。关掉：三个都在、类型都对才动。半开半关的状态一律停下让人看。
    if(turnOn&&present.length)throw new Stop('SWITCH_ALREADY_PRESENT',{present:present.length});
    if(!turnOn&&!(present.length===SWITCHES.length&&SWITCHES.every(want=>present.some(item=>item.name===want.name&&item.type===want.type))))
      throw new Stop('SWITCH_NOT_PRESENT',{present:present.length});
    // 日记页要靠这两个已经开着的开关才显示；真归档的取声配置这次不该在。
    if(turnOn&&(pub.switches_before.PUBLIC_BUSINESS_MODE!=='1'||pub.switches_before.RECORDING_LIBRARY!=='1'))throw new Stop('PREREQUISITE_SWITCH_OFF');
    if(turnOn&&(pub.switches_before.DRIVE_ARCHIVE_AUDIO!=='unset'||pub.switches_before.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS!=='unset'))throw new Stop('ARCHIVE_CONFIG_UNEXPECTED');
    const commit=v0.annotations?.['workers/commit_sha'];
    if(commit!==expectedCommit)throw new Stop('V0_COMMIT_MISMATCH');
    const combinedBefore=must(await call(base()+'/settings'),'SETTINGS_BEFORE');
    const scriptSettingsBefore=must(await call(base()+'/script-settings'),'SCRIPT_SETTINGS_BEFORE');
    const content=await liveContent(expectedActive);
    pub.content={bytes:content.bytes.length,sha256:content.sha256};
    if(content.sha256!==expectedSha)throw new Stop('CONTENT_SHA_MISMATCH');
    const kept=snap0.bindings.filter(item=>!OURS.has(item.name));
    // 密钥只在这一处出现：随机 32 字节，直接进上传表单，不进日志、不进产物、不落盘。
    const added=turnOn?SWITCHES.map(item=>item.type==='secret_text'?{...item,text:randomBytes(32).toString('hex')}:{...item}):[];
    const metadata={main_module:'worker.mjs',
      bindings:[...kept.map(({name})=>({name,type:'inherit'})),...added],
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
    const expectedBindings=[...kept,...(turnOn?SWITCHES.map(item=>({...item})):[])].sort((a,b)=>a.name.localeCompare(b.name));
    pub.checks={
      bindings_as_expected:canonical(snap1.bindings)===canonical(expectedBindings),
      binding_count:snap1.bindings.length===snap0.bindings.length+(turnOn?1:-1)*SWITCHES.length,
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
    pub.after_checks={
      active_is_new:after.active===v1Id&&after.latest===v1Id&&after.deploymentId===pub.deployment_id,
      settings_bindings_as_expected:canonical(versionSnapshot({...v1,resources:{...v1.resources,bindings:combinedAfter.bindings}},v1Id).bindings)===canonical(expectedBindings),
      script_settings_same:canonical(scriptSettingsAfter)===canonical(scriptSettingsBefore),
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
  if(mode==='counts')return counts();
  if(mode==='switch-on')return republish(true);
  if(mode==='switch-off')return republish(false);
  throw new Stop('MODE');
}
main().catch(error=>{
  log({status:'failed',code:error instanceof Stop?error.code:error?.code||'UNEXPECTED',
    ...(error instanceof Stop?error.extra:{check:error?.location||null})});
  process.exitCode=1;
});
