// Dedicated one-off controls. On the temporary branch only, expose the existing
// checked publisher helpers without changing any of their implementations.
import {client,state,same,versionSnapshot,uploadForm,readDiary,PublishFailure} from '../scripts/cloudflare-publish.mjs';
import {approved,checkBytes} from '../scripts/login-diary.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

export const digest=b=>createHash('sha256').update(b).digest('hex');
export const read=p=>readFileSync(p,'utf8');
const repo='haohaoyu-AI/haoduoyu-web';
const sha=/^[0-9a-f]{40}$/;
export const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const base='fd5fbf6916b6e2863aaa3aa8fae055dfc05f5d6e';
const tree='99b2439664e4036f3580f4214caca9a9203a74c3';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const textFile=file=>read('.github/one-off/'+file);
const target='https://api.cloudflare.com/client/v4/accounts/';
export function dbOf(version) {
  const binding=version.bindings.find(b=>b.type==='d1'&&b.name==='DB');
  assert.match(binding.id,uuid);
  assert.equal(digest(binding.id),'03c21f9b65dcdea905a8b82ebf21edd882f80d443907ed134952021ab5e48a81');
  return binding.id;
}
export function ownerOf(version) {
  const values=['DAILY_NOTES_OWNER_ID','MEMOS_OWNER_ID','PUBLIC_BUSINESS_USER_ID'].map(
    name=>version.bindings.find(b=>b.name===name&&b.type==='plain_text')?.text);
  assert.match(values[0],uuid);
  assert.ok(values.every(id=>id===values[0]));
  return values[0];
}
export async function setup(stage,env=process.env) {
  const fixed=JSON.parse(textFile('authorization.json'));
  const {registration,lockHash,purpose,deployment,verifiedRun,approval}=fixed;
  assert.equal(env.GITHUB_EVENT_NAME,'push');
  assert.equal(env.GITHUB_REPOSITORY,repo);
  assert.equal(env.GITHUB_RUN_ATTEMPT,'1');
  assert.equal(env.GITHUB_REF,'refs/heads/ops/one-off-422-'+purpose);
  assert.match(registration,sha);
  assert.match(verifiedRun,/^[1-9][0-9]{0,15}$/);
  assert.equal(git('rev-parse','HEAD'),env.GITHUB_SHA);
  assert.equal(git('rev-parse','HEAD^'),registration);
  assert.equal(git('rev-parse',base+'^{tree}'),tree);
  assert.equal(git('status','--porcelain'),'');
  assert.equal(git('rev-parse',base+'^2'),approved.head);
  assert.equal(git('diff','--name-only',registration+'^1',registration),'.github/releases/login-diary-422.json');
  const lockText=read('.github/releases/login-diary-422.json');
  assert.equal(digest(lockText),lockHash);
  const pin=JSON.parse(lockText);
  assert.equal(pin.uploadControls,git('rev-parse',registration+'^1'));
  assert.match(pin.uploadedVersion,uuid);
  assert.notEqual(pin.uploadedVersion,approved.baseline);
  assert.match(pin.uploadRun,/^[1-9][0-9]{0,15}$/);
  assert.deepEqual(pin,{...approved,commit:base,tree,uploadedVersion:pin.uploadedVersion,uploadRun:pin.uploadRun,
    uploadControls:git('rev-parse',registration+'^1')});
  assert.equal(git('show',pin.uploadControls+':.github/releases/login-diary-422.json').trim(),'null');
  if(purpose==='index') {
    assert.ok(['bookmark','index'].includes(stage));assert.equal(deployment,approved.deployment);
  } else {
    assert.ok(['switch','rollback314'].includes(purpose)&&stage===purpose);
    assert.match(deployment,uuid);
    assert.notEqual(deployment,approved.deployment);
    assert.match(approval,/^[a-f0-9]{64}$/);
  }
  const {CF_TOKEN:token,CF_ACCOUNT:accountId,CF_WORKER:workerName}=env;
  assert.match(accountId,/^[a-f0-9]{32}$/);
  assert.equal(workerName,'haoduoyu-prod');assert.ok(token);
  const access=client({token,accountId,workerName},fetch,30000,purpose==='index');
  const api=(path)=>access(path);
  let used=false;
  const deploy=async id=>{
    assert.ok(!used&&purpose!=='index');
    assert.match(id,uuid);
    if(purpose==='rollback314')assert.equal(id,pin.baseline);
    else assert.ok(id!==pin.baseline&&id!==pin.uploadedVersion);
    used=true;
    const result=await access('/deployments',{method:'POST',body:JSON.stringify({strategy:'percentage',
      versions:[{version_id:id,percentage:100}]})});
    assert.match(result.id,uuid);assert.notEqual(result.id,deployment);
    return result.id;
  };
  let sent=false;
  const upload=async form=>{
    assert.ok(!sent&&!used&&purpose==='switch');sent=true;
    const result=await access('/versions?bindings_inherit=strict',{method:'POST',body:form});
    assert.match(result.id,uuid);assert.ok(result.id!==pin.baseline&&result.id!==pin.uploadedVersion);
    console.log('Binding version created '+result.id);
    return result.id;
  };
  const getBytes=async()=>{
    assert.equal(purpose,'switch');
    const url=target+accountId+'/workers/scripts/haoduoyu-prod/content/v2?version='+pin.uploadedVersion;
    const response=await fetch(url,{method:'GET',redirect:'error',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(60000)});
    assert.equal(response.status,200);
    const entry=response.headers.get('cf-entrypoint');
    assert.ok(!entry||entry==='worker.mjs');
    let bytes;
    if(response.headers.get('content-type')?.startsWith('multipart/form-data')){
      const files=[...(await response.formData()).entries()].filter(([,data])=>typeof data!=='string');
      assert.equal(files.length,1);assert.equal(files[0][0],'worker.mjs');
      bytes=Buffer.from(await files[0][1].arrayBuffer());
    } else bytes=Buffer.from(await response.arrayBuffer());
    checkBytes(bytes);
    return bytes;
  };
  return {api,upload,deploy,getBytes,pin,fixed,accountId,token};
}
const switches=['LOGIN_REQUIRED','DIARY_PAGE','RECORDING_LIBRARY'];
export async function switchOrRollback(ctx,checkIdentity) {
  const {api,pin,fixed,getBytes,upload,deploy}=ctx;
  const before=await readDiary(api,pin,fixed.deployment);
  dbOf(before.version);ownerOf(before.version);
  if(fixed.purpose==='rollback314') {
    same(await readDiary(api,pin,fixed.deployment),before);
    const id=await deploy(pin.baseline);
    const restored=await readDiary(api,{...pin,deployment:id});
    same(restored,{...before,active:{id,versionId:pin.baseline}});
    return {stage:'restored_314',id};
  }
  assert.equal(fixed.purpose,'switch');
  await checkIdentity(ctx,before.version);
  const bytes=await getBytes();checkBytes(bytes);
  const remaining=before.version.bindings.filter(b=>!switches.includes(b.name));
  assert.ok(before.version.bindings.every(b=>!switches.includes(b.name)||b.type==='plain_text'&&['0','1'].includes(b.text)));
  const flags=switches.map(name=>({name,type:'plain_text',text:'1'}));
  const bindings=[...remaining,...flags].sort((a,b)=>a.name.localeCompare(b.name));
  const form=uploadForm(bytes,before.version,before.combined,pin.commit);
  const metadata=JSON.parse(form.get('metadata'));
  metadata.bindings=[...remaining.map(b=>({name:b.name,type:'inherit'})),...flags];
  assert.equal(metadata.annotations['workers/commit_sha'],pin.commit);
  form.set('metadata',JSON.stringify(metadata));
  same(await readDiary(api,pin,fixed.deployment),before);
  const candidate=await upload(form);
  const expected={...before.version,bindings};
  async function validate(id) {
    const version=await api('/versions/'+id);
    same(versionSnapshot(version,id),expected);
    assert.equal(version.number,316);
    assert.equal(version.resources.script.etag,before.nextTag);
    assert.equal(version.annotations?.['workers/commit_sha'],pin.commit);
    assert.equal((await api('/subdomain')).previews_enabled,false);
  }
  // /settings reports the latest upload, even when 315 still serves 100%.
  const {oldTag,nextTag,...baseState}=before;
  const pending={...baseState,latest:candidate,version:expected,combined:{...before.combined,bindings}};
  async function recheck() {
    const serving=await api('/versions/'+pin.uploadedVersion);
    assert.equal(serving.resources.script.etag,nextTag);
    assert.equal(serving.annotations?.['workers/commit_sha'],pin.commit);
    assert.equal(serving.number,315);
    same(versionSnapshot(serving,pin.uploadedVersion),before.version);
    await validate(candidate);
    same(await state(api,candidate),pending);
  }
  await recheck();
  await recheck();
  const id=await deploy(candidate);
  await validate(candidate);
  same(await state(api,candidate),{...baseState,latest:candidate,active:{id,versionId:candidate},
    version:expected,combined:{...before.combined,bindings}});
  return {stage:'verified_316',id,candidate};
}
export function stopped(e){
  console.error(e instanceof PublishFailure?e.code:e instanceof assert.AssertionError?'ASSERTION_REJECTED':'CHECK_OR_TRANSPORT_FAILED');
  process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  (async()=>{
    const ctx=await setup(process.argv[2]);
    const {checkIdentity}=await import('./index.mjs');
    console.log(JSON.stringify(await switchOrRollback(ctx,checkIdentity)));
  })().catch(stopped);
}
