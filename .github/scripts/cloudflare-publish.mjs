import {scoped,forward,rollback,verifyBytes,beforePublish} from '../releases/0036/site.mjs';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {repository,validateRequest,verifyWorker,privateReadsRelease,deployment313,requireReceipt314} from './release-policy.mjs';

// Stable API, not the beta /workers/workers API. Inherit resolves LATEST, not
// the deployed version. strict makes unresolved inherits fail instead of vanish:
// https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/methods/create/
// Runtime limits/placement below match Cloudflare's official multipart builder:
// https://github.com/cloudflare/workers-sdk/blob/main/packages/deploy-helpers/src/deploy/helpers/create-worker-upload-form.ts
// Version upload does not change non-versioned settings, routes or triggers:
// https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/
const API='https://api.cloudflare.com/client/v4';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_RESPONSE_BYTES=2*1024*1024;
const placementStatuses=['SUCCESS','UNSUPPORTED_APPLICATION','INSUFFICIENT_INVOCATIONS'];
const own=(value,key)=>Object.hasOwn(value,key);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const canonical=value=>JSON.stringify(sort(value));
function sort(value) {
  if(Array.isArray(value))return value.map(sort);
  if(object(value))return Object.fromEntries(Object.keys(value).sort().map(key=>[key,sort(value[key])]));
  return value;
}
function check(condition,code,location) {if(!condition)throw new PublishFailure(code,location);}
function keys(value,allowed,location) {
  check(object(value)&&Object.keys(value).every(key=>allowed.includes(key)),'UNSUPPORTED_CONFIGURATION',location);
}
export class PublishFailure extends Error {
  // Locations below are fixed source literals. Never include API key names,
  // binding values, server error messages or response bodies in public logs.
  constructor(code,location) {super(code);this.code=code;this.location=location;}
}
function identifier(value) {return typeof value==='string'&&UUID.test(value);}
function stringList(value) {return Array.isArray(value)&&value.every(item=>typeof item==='string');}

function bindingsSnapshot(bindings) {
  check(Array.isArray(bindings)&&bindings.length<=256,'UNSUPPORTED_BINDINGS');
  const names=new Set(),normalized=[];
  for(const binding of bindings) {
    check(object(binding)&&typeof binding.name==='string'&&/^[A-Za-z_$][\w$]{0,127}$/.test(binding.name),
      'UNSUPPORTED_BINDINGS');
    check(!names.has(binding.name),'UNSUPPORTED_BINDINGS');names.add(binding.name);
    if(binding.type==='plain_text') {
      keys(binding,['name','type','text'],'binding.plain_text.fields');check(typeof binding.text==='string','UNSUPPORTED_BINDINGS');
    }else if(binding.type==='json') {
      keys(binding,['name','type','json'],'binding.json.fields');check(own(binding,'json'),'UNSUPPORTED_BINDINGS');
    }else if(binding.type==='secret_text') {
      // The API intentionally cannot return secret values. Inherit by name/type;
      // never replace a redacted secret with an empty or dashboard-visible value.
      keys(binding,['name','type'],'binding.secret_text.fields');
    }else if(binding.type==='ai'&&binding.name==='RECORDING_FREE_AI') {
      // Only preserve the existing lecture binding. No provisioning or changes to the billing gate.
      keys(binding,['name','type'],'binding.ai.fields');
    }else if(binding.type==='d1') {
      // Stable API renamed id to database_id; Wrangler still uses id. These
      // are the same existing database, never a request to provision/rebind it.
      // https://github.com/cloudflare/cloudflare-typescript/blob/main/src/resources/workers/scripts/script-and-version-settings.ts
      keys(binding,['name','type','id','database_id'],'binding.d1.fields');
      check((own(binding,'id')||own(binding,'database_id'))&&
        (!own(binding,'id')||identifier(binding.id))&&
        (!own(binding,'database_id')||identifier(binding.database_id))&&
        (!own(binding,'id')||!own(binding,'database_id')||binding.id===binding.database_id),
        'UNSUPPORTED_BINDINGS','binding.d1.identity');
      normalized.push({name:binding.name,type:'d1',id:binding.id??binding.database_id});continue;
    }else throw new PublishFailure('UNSUPPORTED_BINDINGS');
    normalized.push(binding);
  }
  return normalized.sort((a,b)=>a.name.localeCompare(b.name));
}
function runtimeSnapshot(runtime) {
  keys(runtime,['compatibility_date','compatibility_flags','usage_model','limits','exports','migration_tag'],'runtime.fields');
  // GET version also documents midnight UTC ISO, while upload uses a date.
  // Normalize only that exact representation; never infer dates or timezones.
  const date=runtime.compatibility_date;
  check(typeof date==='string'&&/^\d{4}-\d{2}-\d{2}(?:T00:00:00Z)?$/.test(date)&&
    Number.isFinite(Date.parse(date.slice(0,10)))&&new Date(date.slice(0,10)).toISOString().slice(0,10)===date.slice(0,10),
    'UNSUPPORTED_CONFIGURATION','runtime.compatibility_date');
  if(own(runtime,'compatibility_flags'))check(stringList(runtime.compatibility_flags),'UNSUPPORTED_CONFIGURATION','runtime.compatibility_flags');
  if(own(runtime,'usage_model'))check(['bundled','unbound','standard'].includes(runtime.usage_model),
    'UNSUPPORTED_CONFIGURATION','runtime.usage_model');
  if(own(runtime,'limits')) {
    keys(runtime.limits,['cpu_ms'],'runtime.limits.fields');
    if(own(runtime.limits,'cpu_ms'))check(Number.isSafeInteger(runtime.limits.cpu_ms)&&runtime.limits.cpu_ms>0,
      'UNSUPPORTED_CONFIGURATION','runtime.limits.cpu_ms');
  }
  // This release never migrates or provisions Durable Objects/containers/assets.
  if(own(runtime,'migration_tag'))check(runtime.migration_tag==='', 'UNSUPPORTED_CONFIGURATION','runtime.migration_tag');
  if(own(runtime,'exports')) {
    check(object(runtime.exports),'UNSUPPORTED_CONFIGURATION','runtime.exports');
    for(const [name,entry] of Object.entries(runtime.exports)) {
      check(name==='default','UNSUPPORTED_CONFIGURATION','runtime.exports.names');
      keys(entry,['type','state','cache'],'runtime.exports.default.fields');
      check(entry.type==='worker'&&(!own(entry,'state')||entry.state==='created'),'UNSUPPORTED_CONFIGURATION','runtime.exports.default.type_state');
      if(own(entry,'cache')) {
        keys(entry.cache,['enabled'],'runtime.exports.default.cache.fields');
        check(typeof entry.cache.enabled==='boolean','UNSUPPORTED_CONFIGURATION','runtime.exports.default.cache.enabled');
      }
    }
  }
  return {...runtime,compatibility_date:date.slice(0,10)};
}
export function versionSnapshot(version,expectedId) {
  keys(version,['id','number','metadata','resources','annotations','startup_time_ms'],'version.fields');
  check(identifier(version.id)&&version.id===expectedId,'VERSION_MISMATCH');
  keys(version.resources,['bindings','script','script_runtime'],'version.resources.fields');
  const script=version.resources.script;
  keys(script,['etag','handlers','named_handlers','last_deployed_from','placement_mode','placement_status','placement'],'script.fields');
  check(typeof script.etag==='string'&&script.etag.length>0,'UNSUPPORTED_CONFIGURATION','script.etag');
  check(stringList(script.handlers)&&script.handlers.length===1&&script.handlers[0]==='fetch',
    'UNSUPPORTED_CONFIGURATION','script.handlers');
  if(own(script,'named_handlers'))check(Array.isArray(script.named_handlers)&&script.named_handlers.length===0,
    'UNSUPPORTED_CONFIGURATION','script.named_handlers');
  if(own(script,'placement_mode'))check(script.placement_mode==='smart','UNSUPPORTED_CONFIGURATION','script.placement_mode');
  if(own(script,'placement')) {
    // Observed stable API alias; only the exact current smart shape is supported.
    keys(script.placement,['mode'],'script.placement.fields');
    check(script.placement.mode==='smart','UNSUPPORTED_CONFIGURATION','script.placement.mode');
    check(script.placement_mode===script.placement.mode,'CONFIGURATION_CHANGED','script.placement.alias');
  }
  // Read-only Smart Placement analysis status, not an upload/configuration option.
  // https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/list/
  if(own(script,'placement_status'))check(placementStatuses.includes(script.placement_status),
    'UNSUPPORTED_CONFIGURATION','script.placement_status');
  const invariantScript={...script};
  // Content etag and uploader attribution change when the accepted bytes change.
  delete invariantScript.etag;delete invariantScript.last_deployed_from;
  delete invariantScript.placement_status;
  delete invariantScript.placement;
  return {bindings:bindingsSnapshot(version.resources.bindings),script:invariantScript,
    runtime:runtimeSnapshot(version.resources.script_runtime)};
}
function settingsSnapshot(settings) {
  // These settings are non-versioned and are NEVER sent in either write.
  keys(settings,['logpush','observability','tags','tail_consumers','streaming_tail_consumers'],'script_settings.fields');
  return Object.fromEntries(Object.entries(settings).map(([key,value])=>[key,emptySettingList(key,value)]));
}
const emptySettingList=(key,value)=>value===null&&['tags','tail_consumers','streaming_tail_consumers'].includes(key)?[]:value;
function combinedSnapshot(settings,snapshot,nonversioned) {
  // /settings includes additional version options not promised by GET version.
  // https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/script_and_version_settings/methods/get/
  // Reject cache/migrations/targeted placement/new features instead of resetting
  // settings that this narrowly scoped publisher cannot fully verify.
  keys(settings,['annotations','bindings','compatibility_date','compatibility_flags','usage_model','limits','exports',
    'placement','logpush','observability','tags','tail_consumers','streaming_tail_consumers'],'combined_settings.fields');
  same(bindingsSnapshot(settings.bindings),snapshot.bindings);
  const runtimeKeys=['compatibility_date','compatibility_flags','usage_model','limits','exports'];
  const runtime=runtimeSnapshot({...snapshot.runtime,...Object.fromEntries(
    runtimeKeys.filter(key=>own(settings,key)).map(key=>[key,settings[key]]))});
  for(const key of runtimeKeys) {
    if(!own(settings,key))continue;
    if(own(snapshot.runtime,key))same(runtime[key],snapshot.runtime[key]);
  }
  if(own(settings,'placement')) {
    keys(settings.placement,['mode'],'combined_settings.placement.fields');
    if(Object.keys(settings.placement).length===0)check(!snapshot.script.placement_mode,'CONFIGURATION_CHANGED');
    else {
      check(settings.placement.mode==='smart','UNSUPPORTED_CONFIGURATION','combined_settings.placement.mode');
      // A dashboard update can enable per-Worker placement without rewriting
      // this older version's optional placement_mode. Preserve the validated
      // current /settings value in upload metadata and every state comparison.
      // Newly uploaded versions still require an independent explicit match.
      if(!own(snapshot.script,'placement_mode'))snapshot.script.placement_mode='smart';
    }
  }else check(!snapshot.script.placement_mode,'CONFIGURATION_CHANGED');
  for(const key of ['logpush','observability','tags','tail_consumers','streaming_tail_consumers'])
    if(own(settings,key)&&own(nonversioned,key))same(emptySettingList(key,settings[key]),nonversioned[key]);
  const invariant={...settings,...Object.fromEntries(runtimeKeys.filter(key=>own(settings,key))
    .map(key=>[key,runtime[key]])),bindings:bindingsSnapshot(settings.bindings)};
  for(const key of ['tags','tail_consumers','streaming_tail_consumers'])
    if(own(invariant,key))invariant[key]=emptySettingList(key,invariant[key]);
  if(object(invariant.placement)&&Object.keys(invariant.placement).length===0)delete invariant.placement;
  delete invariant.annotations;return invariant;
}
function activeDeployment(result) {
  const deployment=result?.deployments?.[0];
  check(object(deployment)&&identifier(deployment.id)&&deployment.strategy==='percentage'&&
    Array.isArray(deployment.versions)&&deployment.versions.length===1&&
    deployment.versions[0].percentage===100&&identifier(deployment.versions[0].version_id),'ACTIVE_VERSION_MISMATCH');
  return {id:deployment.id,versionId:deployment.versions[0].version_id};
}
function latestVersion(result) {
  const version=result?.items?.[0];
  check(identifier(version?.id),'LATEST_VERSION_MISMATCH');return version.id;
}
async function boundedJSON(response) {
  check(response.body&&typeof response.body.getReader==='function','API_RESPONSE_INVALID');
  const length=response.headers.get('content-length');
  check(length===null||(/^\d+$/.test(length)&&Number(length)<=MAX_RESPONSE_BYTES),'API_RESPONSE_TOO_LARGE');
  const reader=response.body.getReader(),chunks=[];let size=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;check(size<=MAX_RESPONSE_BYTES,'API_RESPONSE_TOO_LARGE');chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch(error) {
    if(error instanceof PublishFailure)throw error;
    throw new PublishFailure('API_RESPONSE_INVALID');
  }finally {await reader.cancel().catch(()=>{});}
}
function client(config,request,timeoutMs,readOnly=false) {
  const scripts=`/accounts/${config.accountId}/workers/scripts`,base=`${scripts}/${config.workerName}`;
  return async function api(path,{method='GET',body}={}) {
    check(!readOnly||(method==='GET'&&body===undefined),'DIAGNOSTIC_WRITE_BLOCKED');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
    try {
      const response=await request(`${API}${path===''?scripts:base+path}`,{method,body,redirect:'error',signal:controller.signal,
        headers:{Authorization:`Bearer ${config.token}`,Accept:'application/json',
          ...(typeof body==='string'?{'Content-Type':'application/json'}:{})}});
      check(response.ok,`API_HTTP_${Number.isInteger(response.status)?response.status:0}`);
      const envelope=await boundedJSON(response);
      check(envelope?.success===true&&own(envelope,'result'),'API_RESPONSE_INVALID');
      return envelope.result;
    }catch(error) {
      if(error instanceof PublishFailure)throw error;
      throw new PublishFailure('API_TRANSPORT_UNCERTAIN');
    }finally {clearTimeout(timer);}
  };
}
async function readState(api,versionId) {
  const [deployments,versions,version,settings,combined,scripts]=await Promise.all([
    api('/deployments?per_page=1'),api('/versions?page=1&per_page=1'),api(`/versions/${versionId}`),
    api('/script-settings'),api('/settings'),api('')
  ]);
  return {deployments,versions,version,settings,combined,scripts};
}
function stateSnapshot({deployments,versions,version,settings,combined,scripts},versionId) {
  // Native assets need not have an ASSETS binding. Without a positive absence
  // proof, a code-only upload could detach them. Do not guess from repo files.
  // https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/list/
  check(Array.isArray(scripts),'ASSETS_ABSENCE_NOT_CONFIRMED');
  const matching=scripts.filter(script=>script?.id==='haoduoyu-prod');
  check(matching.length===1&&matching[0].has_assets===false,'ASSETS_ABSENCE_NOT_CONFIRMED');
  const snapshot=versionSnapshot(version,versionId),nonversioned=settingsSnapshot(settings);
  return {active:activeDeployment(deployments),latest:latestVersion(versions),
    version:snapshot,settings:nonversioned,combined:combinedSnapshot(combined,snapshot,nonversioned)};
}
async function state(api,versionId) {return stateSnapshot(await readState(api,versionId),versionId);}

// Diagnostic schemas are fixed field names only. Do not traverse user JSON,
// binding names, export names, annotations, tags, emails or server error bodies.
const runtimeShape={compatibility_date:true,compatibility_flags:[true],usage_model:true,
  limits:{cpu_ms:true,subrequests:true,memory_mb:true},migration_tag:true,
  exports:{default:{type:true,state:true,cache:{enabled:true}}},containers:true};
const bindingShape={name:true,type:true,id:true,database_id:true,text:true,json:true};
const settingsShape={logpush:true,observability:true,tags:true,tail_consumers:true,streaming_tail_consumers:true};
function fieldShape(value,schema=true) {
  const type=value===undefined?'missing':value===null?'null':Array.isArray(value)?'array':typeof value;
  const result={value_type:type};
  if(Array.isArray(schema)&&Array.isArray(value)) {
    result.items=value.slice(0,256).map(item=>fieldShape(item,schema[0]));
    result.truncated=value.length>256;
  }else if(object(schema)&&object(value)) {
    for(const [key,nested] of Object.entries(schema))result[key]=fieldShape(value[key],nested);
    result.unrecognized_field_count=Object.keys(value).filter(key=>!own(schema,key)).length;
  }
  return result;
}
function diagnosticShapes(raw) {
  return {
    version:fieldShape(raw.version,{id:true,number:true,metadata:true,annotations:true,startup_time_ms:true,
      resources:{bindings:[bindingShape],script:{etag:true,handlers:[true],named_handlers:true,
        last_deployed_from:true,placement_mode:true,placement_status:true,placement:{mode:true}},script_runtime:runtimeShape}}),
    script_settings:fieldShape(raw.settings,settingsShape),
    combined_settings:fieldShape(raw.combined,{annotations:true,bindings:[bindingShape],...runtimeShape,
      placement:{mode:true},...settingsShape})
  };
}
function diagnosticConfiguration(raw) {
  const mode=value=>value===undefined?'missing':value==='smart'?'smart':'unsupported';
  const count=value=>value===null?0:Array.isArray(value)?value.length:null;
  const placement=raw.combined?.placement;
  const settingLists=Object.fromEntries(['tags','tail_consumers','streaming_tail_consumers'].map(key=>{
    const script=raw.settings?.[key],combined=raw.combined?.[key];
    return [key,{script_count:count(script),combined_count:count(combined),
      normalized_equal:canonical(emptySettingList(key,script))===canonical(emptySettingList(key,combined))}];
  }));
  return {placement:{version_mode:mode(raw.version?.resources?.script?.placement_mode),
    version_object_mode:mode(raw.version?.resources?.script?.placement?.mode),
    version_status:placementStatuses.includes(raw.version?.resources?.script?.placement_status)?
      raw.version.resources.script.placement_status:raw.version?.resources?.script?.placement_status===undefined?'missing':'unsupported',
    combined_mode:object(placement)&&Object.keys(placement).length===0?'empty':mode(placement?.mode)},
    setting_lists:settingLists};
}
/** Read-only: the active production version, the newest uploaded version and the commit annotated on the active one. */
export async function activeProduction(config,{request=fetch,timeoutMs=30000}={}) {
  check(/^[0-9a-f]{32}$/i.test(config.accountId??'')&&config.workerName==='haoduoyu-prod','INVALID_TARGET');
  check(typeof config.token==='string'&&/^[\x21-\x7e]{1,1024}$/.test(config.token),'INVALID_TOKEN');
  const api=client(config,request,timeoutMs,true);
  const [deployments,versions]=await Promise.all([api('/deployments?per_page=1'),api('/versions?page=1&per_page=1')]);
  const active=activeDeployment(deployments),latest=latestVersion(versions);
  const version=await api(`/versions/${active.versionId}`);
  const commit=version?.annotations?.['workers/commit_sha'];
  const hasEncryptionSecret=bindingsSnapshot(version.resources.bindings).some(binding=>
    binding.name==='AI_KEYS_ENCRYPTION_SECRET'&&binding.type==='secret_text');
  return {versionId:active.versionId,latest,hasEncryptionSecret,commit:typeof commit==='string'&&/^[0-9a-f]{40}$/.test(commit)?commit:null};
}
export async function diagnoseExistingWorker(config,{request=fetch,timeoutMs=30000}={}) {
  const report={status:'blocked',code:'PREFLIGHT_FAILED'};
  try {
    validateTarget(config);
    if(config.sourceReferenceVersion!==undefined||config.expectedSourceCommit!==undefined)
      check(identifier(config.sourceReferenceVersion)&&/^[0-9a-f]{40}$/.test(config.expectedSourceCommit??''),'INVALID_SOURCE_REFERENCE');
    check(Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=60000,'INVALID_TIMEOUT');
    const api=client(config,request,timeoutMs,true),raw=await readState(api,config.expectedCurrentVersion);
    if(config.inspectPreviewSettings) {
      const settings=await api('/subdomain');
      check(typeof settings?.enabled==='boolean'&&typeof settings.previews_enabled==='boolean','PREVIEW_SETTINGS_UNCONFIRMED');
      report.preview={workers_dev_enabled:settings.enabled,version_urls_enabled:settings.previews_enabled};
    }
    report.shapes=diagnosticShapes(raw);
    // Only fixed mode enums, counts and equality; no setting contents or hashes.
    report.configuration=diagnosticConfiguration(raw);
    // Successful GET inspection is not a successful publish. The publisher is
    // never called in this mode, even when every preflight check passes.
    report.status='diagnosed';
    // Report the live version IDs even when a later consistency check fails (IDs only, no settings).
    try {const active=activeDeployment(raw.deployments);
      report.current={deployment_id:active.id,active_version_id:active.versionId,latest_version_id:latestVersion(raw.versions)};}catch {}
    try {
      const snapshot=stateSnapshot(raw,config.expectedCurrentVersion);
      report.current={deployment_id:snapshot.active.id,active_version_id:snapshot.active.versionId,latest_version_id:snapshot.latest};
      if(snapshot.active.versionId===config.expectedCurrentVersion && snapshot.latest!==snapshot.active.versionId &&
        snapshot.latest===config.sourceReferenceVersion) {
        const candidate=await api(`/versions/${snapshot.latest}`);
        same(versionSnapshot(candidate,snapshot.latest),snapshot.version);
        check(candidate.annotations?.['workers/commit_sha']===config.expectedSourceCommit,'CANDIDATE_COMMIT_MISMATCH');
        check(Number.isSafeInteger(raw.version.number)&&raw.version.number>0&&candidate.number===raw.version.number+1,
          'CANDIDATE_NOT_NEXT_VERSION');
        report.candidate={version_id:snapshot.latest,commit:config.expectedSourceCommit,
          previous_number:raw.version.number,number:candidate.number};
        report.code='CANDIDATE_VERIFIED';return report;
      }
      check(snapshot.active.versionId===config.expectedCurrentVersion&&snapshot.latest===config.expectedCurrentVersion,
        'CURRENT_VERSION_MISMATCH');
      if(config.sourceReferenceVersion!==undefined) {
        const reference=await api(`/versions/${config.sourceReferenceVersion}`);
        versionSnapshot(reference,config.sourceReferenceVersion);
        const commit=reference.annotations?.['workers/commit_sha'];
        check(commit===config.expectedSourceCommit,'SOURCE_REFERENCE_COMMIT_MISMATCH');
        // Official version GET defines etag as hashed script content. Compare
        // directly in memory; never emit either content fingerprint or bindings.
        const equal=reference.resources.script.etag===raw.version.resources.script.etag;
        report.source={reference_version_id:config.sourceReferenceVersion,reference_commit:commit,content_etag_equal:equal};
        check(equal,'SOURCE_CONTENT_MISMATCH');
      }
      report.code='PREFLIGHT_VALID';
    }catch(error) {
      report.code=error instanceof PublishFailure?error.code:'PREFLIGHT_FAILED';
      if(error instanceof PublishFailure&&error.location)report.check=error.location;
    }
  }catch(error) {report.code=error instanceof PublishFailure?error.code:'PREFLIGHT_FAILED';}
  return report;
}
function same(actual,expected,code='CONFIGURATION_CHANGED') {check(canonical(actual)===canonical(expected),code);}
function confirmBeforeWrite(observed,baseline,expectedLatest) {
  same(observed.active,baseline.active,'ACTIVE_VERSION_CHANGED');
  check(observed.latest===expectedLatest,'LATEST_VERSION_CHANGED');
  same(observed.version,baseline.version);same(observed.settings,baseline.settings);same(observed.combined,baseline.combined);
}
function uploadForm(bytes,snapshot,combined,targetCommit) {
  const metadata={main_module:'worker.mjs',bindings:snapshot.bindings.map(({name})=>({name,type:'inherit'})),
    compatibility_date:snapshot.runtime.compatibility_date,
    compatibility_flags:snapshot.runtime.compatibility_flags??combined.compatibility_flags??[],
    annotations:{'workers/commit_sha':targetCommit}};
  for(const key of ['usage_model','limits','exports']) {
    if(own(snapshot.runtime,key))metadata[key]=snapshot.runtime[key];
    else if(own(combined,key))metadata[key]=combined[key];
  }
  if(snapshot.script.placement_mode)metadata.placement={mode:snapshot.script.placement_mode};
  const form=new FormData();form.set('metadata',JSON.stringify(metadata));
  form.set('worker.mjs',new Blob([bytes],{type:'application/javascript+module'}),'worker.mjs');return form;
}
async function reconcile(api,report) {
  // A write may have reached Cloudflare even if its response was lost. Read only;
  // do not retry, delete an orphan, roll back, or infer that a retry would be safe.
  const reads=await Promise.allSettled([api('/versions?page=1&per_page=1'),api('/deployments?per_page=1')]);
  try {if(reads[0].status==='fulfilled')report.observed_latest_version_id=latestVersion(reads[0].value);}catch{}
  try {if(reads[1].status==='fulfilled')report.observed_active_version_id=activeDeployment(reads[1].value).versionId;}catch{}
}
function validateTarget(config) {
  check(/^[0-9a-f]{32}$/i.test(config.accountId??'')&&config.workerName==='haoduoyu-prod','INVALID_TARGET');
  check(identifier(config.expectedCurrentVersion),'INVALID_EXPECTED_VERSION');
  check(typeof config.token==='string'&&/^[\x21-\x7e]{1,1024}$/.test(config.token),'INVALID_TOKEN');
}
function validateConfig(config) {
  validateTarget(config);
  if(config.uploadedVersionId!==undefined)check(identifier(config.uploadedVersionId)&&
    config.uploadedVersionId!==config.expectedCurrentVersion,'INVALID_UPLOADED_VERSION');
  check(/^[0-9a-f]{40}$/.test(config.targetCommit??''),'INVALID_COMMIT');
  check(Buffer.isBuffer(config.workerBytes)&&config.workerBytes.length>0&&config.workerBytes.length<=10*1024*1024,
    'INVALID_WORKER_BYTES');
  check(Number.isSafeInteger(config.expectedWorkerBytes)&&config.workerBytes.length===config.expectedWorkerBytes,
    'WORKER_BYTES_MISMATCH');
  const hash=createHash('sha256').update(config.workerBytes).digest('hex');
  check(/^[0-9a-f]{64}$/.test(config.expectedWorkerSha256??'')&&hash===config.expectedWorkerSha256,'WORKER_HASH_MISMATCH');
}
// Only main() can grant this after validating the workflow receipt and artifact.
const approved314=Symbol('approved314');
// Only the approved 313 -> 314 promotion uses this read path. Re-read both
// immutable versions and the preview toggle at every boundary, including after POST.
export async function read314(api,previousRead,after=false) {
  const {baseline,uploadedVersion,commit}=privateReadsRelease;
  const [raw,peer,subdomain]=await Promise.all([
    readState(api,after?uploadedVersion:baseline),
    api('/versions/'+(after?baseline:uploadedVersion)),api('/subdomain')
  ]);
  const old=after?peer:raw.version,candidate=after?raw.version:peer;
  const snapshot=stateSnapshot(raw,after?uploadedVersion:baseline);
  check(snapshot.active.versionId===(after?uploadedVersion:baseline)&&snapshot.latest===uploadedVersion&&
    (after?snapshot.active.id!==deployment313:snapshot.active.id===deployment313),'PINNED_DEPLOYMENT_CHANGED');
  check(old?.number===313&&candidate?.number===314&&candidate.annotations?.['workers/commit_sha']===commit,
    'PINNED_CANDIDATE_CHANGED');
  check(subdomain?.previews_enabled===false,'VERSION_URLS_NOT_DISABLED');
  const previous=versionSnapshot(old,baseline),next=versionSnapshot(candidate,uploadedVersion);
  for(const version of [previous,next])check(!version.bindings.some(binding=>
    binding.name==='PUBLIC_BUSINESS_MODE'||binding.name==='DRIVE_ARCHIVE_PUBLIC_READ'),'PUBLIC_BINDING_PRESENT');
  same(previous,next);
  const result={...snapshot,content:[old.resources.script.etag,candidate.resources.script.etag]};
  if(previousRead) {
    same(result.content,previousRead.content);
    if(!after)confirmBeforeWrite(result,previousRead,uploadedVersion);
  }
  return result;
}

// Only the checked 0036 entry point supplies a client. Keep 276 active during
// both uploads. The newest upload stays 277 even after an emergency switch.
export async function pairStage(api,release,workers,{GITHUB_RUN_ID,GITHUB_SHA}) {
  const {site,commit,baseline,uploadedVersion}=release;
  const {pair}=site;
  const upload=pair?.upload??Number(GITHUB_RUN_ID);
  const ids=[site.baseline],commits=['c371d1f74b3a30dd709beb8cce331794aa52124c',rollback,forward];
  if(pair)ids.push(pair.reserve,pair.candidate);
  check(scoped(commit)&&baseline===(commit===forward?site.baseline:pair?.candidate)&&
    uploadedVersion===(pair?(commit===forward?pair.candidate:pair.reserve):''),'ONCE_STAGE_MISMATCH');

  async function inspect(active) {
    const [raw,peers,subdomain]=await Promise.all([readState(api,site.baseline),
      Promise.all(ids.slice(1).map(id=>api('/versions/'+id))),api('/subdomain')]);
    const snapshot=stateSnapshot(raw,site.baseline);
    check(subdomain?.previews_enabled===false,'VERSION_URLS_NOT_DISABLED');
    check(snapshot.active.versionId===active&&snapshot.latest===ids.at(-1),'ONCE_VERSION_CHANGED');
    check(!snapshot.version.bindings.some(b=>['BUDDY_CHAT_DESK_PUBLIC','BUDDY_CHAT_APPROVER_PUBLIC'].includes(b.name)),
      'ONCE_CHAT_NOT_CLOSED');
    const versions=[raw.version,...peers].map((v,i)=>{
      check(Number.isSafeInteger(v.number)&&v.number>0&&v.number===raw.version.number+i&&
        v.annotations?.['workers/commit_sha']===commits[i],'ONCE_VERSION_CHANGED');
      if(i)same(versionSnapshot(v,ids[i]),snapshot.version);
      return [ids[i],v.number,commits[i],v.resources.script.etag];
    });
    return {...snapshot,versions};
  }
  function identity({version,combined,settings,versions},origin){
    return createHash('sha256').update(canonical([upload,origin,version,combined,settings,versions])).digest('hex');
  }
  let stage;
  try {
    const before=await inspect(baseline);
    if(!pair){
      check(commit===forward,'ONCE_UPLOAD_FORBIDDEN');
      let state=before;
      for(const source of [rollback,forward]){
        const form=uploadForm(workers[source],before.version,before.combined,source);
        same(await inspect(baseline),state);
        stage='upload';
        const result=await api('/versions?bindings_inherit=strict',{method:'POST',body:form});
        check(identifier(result?.id)&&!ids.includes(result.id),'API_RESPONSE_INVALID');
        ids.push(result.id);
        const next=await inspect(baseline);
        confirmBeforeWrite(next,before,result.id);
        same(next.versions.slice(0,-1),state.versions);
        state=next;
      }
      const origin=before.active.id;
      return {status:'awaiting_preview',code:'UPLOAD_VERIFIED',pair:{origin,reserve:ids[1],candidate:ids[2],
        upload,uploadedAt:GITHUB_SHA,identity:identity(state,origin)}};
    }
    if(commit===forward)check(before.active.id===pair.origin,'ACTIVE_VERSION_CHANGED');
    check(identity(before,pair.origin)===pair.identity,'ONCE_UPLOAD_CHANGED');
    same(await inspect(baseline),before);
    stage='deploy';
    const deployed=await api('/deployments',{method:'POST',body:JSON.stringify({strategy:'percentage',
      versions:[{version_id:uploadedVersion,percentage:100}]})});
    check(identifier(deployed?.id)&&deployed.id!==before.active.id,'DEPLOYMENT_RESPONSE_MISMATCH');
    same(await inspect(uploadedVersion),{...before,active:{id:deployed.id,versionId:uploadedVersion}});
    return {status:'deployed',code:'DEPLOYMENT_CONFIRMED',deployment_id:deployed.id};
  }catch(error){
    const report={status:stage?'uncertain':'blocked',code:error instanceof PublishFailure?error.code:'ONCE_FAILED'};
    if(stage){report.write_stage=stage;await reconcile(api,report);}
    return report;
  }
}

export async function publishExistingWorker(config,{request=fetch,timeoutMs=30000}={}) {
  const report={status:'blocked',code:'PREFLIGHT_FAILED'};let api,stage='preflight';
  try {
    validateConfig(config);
    check(!scoped(config.targetCommit),'ONCE_RECEIPT_REQUIRED');
    check(Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=60000,'INVALID_TIMEOUT');
    Object.assign(report,{worker_sha256:config.expectedWorkerSha256,target_commit:config.targetCommit,
      expected_version_id:config.expectedCurrentVersion});
    api=client(config,request,timeoutMs);
    const pinned=config.targetCommit===privateReadsRelease.commit||config.uploadedVersionId===privateReadsRelease.uploadedVersion;
    if(pinned) {
      check(config.targetCommit===privateReadsRelease.commit&&config.expectedCurrentVersion===privateReadsRelease.baseline&&
        config.uploadedVersionId===privateReadsRelease.uploadedVersion&&!config.preparePreviewOnly&&
        config.approval===approved314,'INVALID_PINNED_RELEASE');
      verifyWorker(config.workerBytes,config.targetCommit);
    }
    const baseline=pinned?await read314(api):await state(api,config.expectedCurrentVersion);
    const expectedLatest=config.uploadedVersionId??config.expectedCurrentVersion;
    check(baseline.active.versionId===config.expectedCurrentVersion&&baseline.latest===expectedLatest,
      'CURRENT_VERSION_MISMATCH');
    // No CAS exists across Cloudflare's two APIs. Require stopped external
    // uploads, workflow concurrency, and another full read immediately before POST.
    let uploadedId=config.uploadedVersionId;
    if(!uploadedId) {
      check(!pinned,'UPLOAD_FORBIDDEN');
      const form=uploadForm(config.workerBytes,baseline.version,baseline.combined,config.targetCommit);
      confirmBeforeWrite(await state(api,config.expectedCurrentVersion),baseline,config.expectedCurrentVersion);
      stage='upload';
      const uploaded=await api('/versions?bindings_inherit=strict',{method:'POST',body:form});
      check(identifier(uploaded?.id)&&uploaded.id!==config.expectedCurrentVersion,'API_RESPONSE_INVALID');
      uploadedId=uploaded.id;
    }
    report.uploaded_version_id=uploadedId;stage='verify_upload';
    if(pinned)await read314(api,baseline);
    else {
      const candidate=await api(`/versions/${uploadedId}`);
      if(config.uploadedVersionId)check(candidate.annotations?.['workers/commit_sha']===config.targetCommit,'CANDIDATE_COMMIT_MISMATCH');
      same(versionSnapshot(candidate,uploadedId),baseline.version);
      confirmBeforeWrite(await state(api,config.expectedCurrentVersion),baseline,uploadedId);
    }
    if(config.preparePreviewOnly) {
      report.status='awaiting_preview';report.code='UPLOAD_VERIFIED';return report;
    }
    stage='deploy';
    const deployed=await api('/deployments',{method:'POST',body:JSON.stringify({strategy:'percentage',
      versions:[{version_id:uploadedId,percentage:100}]})});
    check(identifier(deployed?.id),'DEPLOYMENT_RESPONSE_MISMATCH');
    const deployment={id:deployed.id,versionId:uploadedId};
    report.deployment_id=deployment.id;
    report.deployment_confirmed_at=new Date().toISOString();
    const after=pinned?await read314(api,baseline,true):await state(api,uploadedId);
    same(after.active,deployment,'DEPLOYMENT_NOT_CONFIRMED');check(after.latest===uploadedId,'LATEST_VERSION_CHANGED');
    same(after.version,baseline.version);same(after.settings,baseline.settings);same(after.combined,baseline.combined);
    report.status='deployed';report.code='DEPLOYMENT_CONFIRMED';
  }catch(error) {
    report.code=error instanceof PublishFailure?error.code:'PUBLISH_FAILED';
    if(error instanceof PublishFailure&&error.location)report.check=error.location;
    if(stage==='upload'||stage==='deploy') {
      report.status='uncertain';report.write_stage=stage;await reconcile(api,report);
    }else if(stage==='verify_upload')report.status='uploaded_not_deployed';
  }
  return report;
}
export async function main(env=process.env,{request=fetch,read=readFile,output=console.log}={}) {
  let report;
  try {
    const operation=env.RELEASE_OPERATION??'publish';
    check(operation==='publish'||operation==='inspect','INVALID_OPERATION');
    const target={accountId:env.CLOUDFLARE_ACCOUNT_ID,workerName:env.CLOUDFLARE_WORKER_NAME,
      expectedCurrentVersion:env.EXPECTED_CURRENT_VERSION,token:env.CLOUDFLARE_API_TOKEN};
    if(operation==='inspect') {
      // A read-only diagnosis needs no release artifact or accepted old commit.
      // It remains restricted to the same repository, main and manual workflow.
      check(env.GITHUB_REPOSITORY===repository&&env.GITHUB_REF==='refs/heads/main'&&
        env.GITHUB_EVENT_NAME==='workflow_dispatch','INVALID_DIAGNOSTIC_CONTEXT');
      report=await diagnoseExistingWorker({...target,inspectPreviewSettings:env.INSPECT_PREVIEW_SETTINGS==='true',
        ...(env.SOURCE_REFERENCE_VERSION?{sourceReferenceVersion:env.SOURCE_REFERENCE_VERSION}:{}),
        ...(env.EXPECTED_SOURCE_COMMIT?{expectedSourceCommit:env.EXPECTED_SOURCE_COMMIT}:{})},{request});
    }else {
      // No release gate is relaxed. Inspection cannot enter the write path.
      const release=validateRequest(env);
      requireReceipt314(env);
      check(env.WORKER_PATH==='source/dist/server/index.js','INVALID_WORKER_PATH');
      const workerBytes=await read(env.WORKER_PATH);verifyWorker(workerBytes,env.TARGET_COMMIT);
      if(release.site){
        validateConfig({...target,workerBytes,targetCommit:release.commit,
          expectedWorkerSha256:env.EXPECTED_WORKER_SHA256,expectedWorkerBytes:Number(env.EXPECTED_WORKER_BYTES),
          ...(env.UPLOADED_VERSION?{uploadedVersionId:env.UPLOADED_VERSION}:{})});
        const workers={[release.commit]:workerBytes};
        if(release.commit===forward){
          workers[rollback]=await read(env.RUNNER_TEMP+'/reserve/dist/server/index.js');
          verifyBytes(rollback,workers[rollback]);
        }
        beforePublish(env,release);
        report=await pairStage(client(target,request,30000),release,workers,env);
      }else report=await publishExistingWorker({...target,workerBytes,
        approval:env.TARGET_COMMIT===privateReadsRelease.commit?approved314:undefined,
        preparePreviewOnly:env.PREPARE_PREVIEW_ONLY==='true',
        expectedWorkerSha256:env.EXPECTED_WORKER_SHA256,expectedWorkerBytes:Number(env.EXPECTED_WORKER_BYTES),
        ...(env.UPLOADED_VERSION?{uploadedVersionId:env.UPLOADED_VERSION}:{}),
        targetCommit:env.TARGET_COMMIT},{request});
    }
  }catch {report={status:'blocked',code:'RELEASE_INPUT_REJECTED'};}
  output(JSON.stringify(report));return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().then(report=>{if(report.status!=='deployed'&&report.status!=='awaiting_preview'&&
    !(report.status==='diagnosed'&&['PREFLIGHT_VALID','CANDIDATE_VERIFIED'].includes(report.code)))process.exitCode=1;}).catch(()=>{
    console.error('{"status":"blocked","code":"PUBLISH_FAILED"}');process.exitCode=1;
  });


// A separate single-write path for #422. The general publisher cannot select
// this mode, and verification uses a client incapable of POST.
export async function readDiary(api,pin,afterDeployment) {
  const {baseline,uploadedVersion,commit,deployment}=pin;
  const active=afterDeployment?uploadedVersion:baseline;
  const [raw,peer,subdomain]=await Promise.all([
    readState(api,active),uploadedVersion?api('/versions/'+(afterDeployment?baseline:uploadedVersion)):null,
    api('/subdomain')
  ]);
  const state=stateSnapshot(raw,active);
  same(state.active,{id:afterDeployment??deployment,versionId:active},'DIARY_ACTIVE_MISMATCH');
  check(state.latest===(uploadedVersion??baseline),'DIARY_LATEST_MISMATCH');
  check(subdomain?.previews_enabled===false,'VERSION_URLS_NOT_DISABLED');
  const old=afterDeployment?peer:raw.version,next=afterDeployment?raw.version:peer;
  check(old?.number===314&&old.annotations?.['workers/commit_sha']===privateReadsRelease.commit,'DIARY_BASELINE_MISMATCH');
  function checked(version,id) {
    const snapshot=versionSnapshot(version,id);
    check(!snapshot.bindings.some(binding=>['PUBLIC_BUSINESS_MODE','DRIVE_ARCHIVE_PUBLIC_READ',
      'DRIVE_ARCHIVE_PRIVATE_READ','LOGIN_REQUIRED'].includes(binding.name)),'DIARY_UNEXPECTED_BINDING');
    return snapshot;
  }
  const before=checked(old,baseline);
  if(uploadedVersion) {
    check(next?.number===315&&next.annotations?.['workers/commit_sha']===commit,'DIARY_VERSION_MISMATCH');
    same(checked(next,uploadedVersion),before);
  }
  return {...state,oldTag:old.resources.script.etag,nextTag:next?.resources.script.etag};
}

export async function releaseDiary(env,plan,workerBytes,request=fetch) {
  const {checkReceipt,plan422,approved}=await import('./login-diary.mjs');
  const {operation,pin}=plan;
  const lock=JSON.parse(await readFile(new URL('../releases/login-diary-422.json',import.meta.url),'utf8'));
  same(plan,plan422(env,pin.tree,lock),'DIARY_PLAN_CHANGED');
  checkReceipt(env,plan);
  const config={accountId:env.CLOUDFLARE_ACCOUNT_ID,workerName:env.CLOUDFLARE_WORKER_NAME,token:env.CLOUDFLARE_API_TOKEN,
    expectedCurrentVersion:approved.baseline,uploadedVersionId:pin.uploadedVersion,targetCommit:pin.commit,
    workerBytes,expectedWorkerSha256:approved.sha256,expectedWorkerBytes:approved.bytes};
  validateConfig(config);
  const api=client(config,request,30000,operation==='verify');
  return diaryStage(api,plan,workerBytes,env);
}

// The API is supplied by the checked entrypoint. No credentials or network defaults here.
export async function diaryStage(api,{operation,pin},workerBytes,env=process.env) {
  const before=await readDiary(api,pin);
  const form=operation==='upload'?uploadForm(workerBytes,before.version,before.combined,pin.commit):null;
  same(await readDiary(api,pin),before);
  if(operation==='verify')return {status:'verified',pin};
  if(operation==='upload') {
    const result=await api('/versions?bindings_inherit=strict',{method:'POST',body:form});
    check(identifier(result?.id)&&result.id!==pin.baseline,'API_RESPONSE_INVALID');
    console.log(JSON.stringify({uploaded_version_id:result.id}));
    const registered={...pin,uploadedVersion:result.id,uploadRun:env.GITHUB_RUN_ID,uploadControls:env.GITHUB_SHA};
    const after=await readDiary(api,registered);
    confirmBeforeWrite(after,before,result.id);
    same(after.oldTag,before.oldTag);
    return {status:'uploaded_not_deployed',registration:registered};
  }
  check(operation==='promote'&&identifier(pin.uploadedVersion),'DIARY_PROMOTION_FORBIDDEN');
  const result=await api('/deployments',{method:'POST',body:JSON.stringify({strategy:'percentage',
    versions:[{version_id:pin.uploadedVersion,percentage:100}]})});
  check(identifier(result?.id)&&result.id!==pin.deployment,'DEPLOYMENT_RESPONSE_MISMATCH');
  const after=await readDiary(api,pin,result.id);
  same(after,{...before,active:{id:result.id,versionId:pin.uploadedVersion}});
  return {status:'deployed',deployment:result.id,pin};
}
