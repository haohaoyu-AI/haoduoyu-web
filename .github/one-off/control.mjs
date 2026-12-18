// Dedicated one-off controls. On the temporary branch only, expose the existing
// checked publisher helpers without changing any of their implementations.
import {client,state,same,versionSnapshot,uploadForm,PublishFailure} from '../scripts/cloudflare-publish.mjs';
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
export const serving='75e894c5-5d7c-42e4-8eb1-cb3d51d9dfa2';
export const deployment316='36e377a7-f0a6-4e24-a9ec-485bdfeda339';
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
  assert.equal(registration,'d45d24d61a8ae286472936a41eb15d2a24e28bcf');
  assert.equal(lockHash,'0170c1068adaaeb479801ae292f86cbe3dc6cec2ae0e5d29aeb73ff43714941b');
  assert.equal(verifiedRun,'50158329249');
  assert.equal(fixed.promoteRun,'50163531235');
  assert.equal(approval,'71fb37c3d0a177458f5e7b22484462432dad20acdae097d728a786607a9cef36');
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
  assert.equal(stage,purpose);
  if(purpose==='archive317'){
    assert.equal(deployment,deployment316);
    assert.equal(fixed.candidate,null);
  } else {
    assert.equal(purpose,'rollback316');
    assert.match(deployment,uuid);assert.notEqual(deployment,deployment316);
    assert.match(fixed.candidate,uuid);assert.notEqual(fixed.candidate,serving);
    assert.match(fixed.archiveRun,/^[1-9][0-9]{1,15}$/);
  }
  const {CF_TOKEN:token,CF_ACCOUNT:accountId,CF_WORKER:workerName}=env;
  assert.match(accountId,/^[a-f0-9]{32}$/);
  assert.equal(workerName,'haoduoyu-prod');assert.ok(token);
  const access=client({token,accountId,workerName},fetch,30000,false);
  const api=(path)=>access(path);
  let used=false,sent=false,uploaded=null;
  const deploy=async id=>{
    assert.ok(!used);
    assert.match(id,uuid);
    if(purpose==='rollback316')assert.equal(id,serving);
    else assert.ok(id===uploaded&&id!==serving&&sent);
    used=true;
    const result=await access('/deployments',{method:'POST',body:JSON.stringify({strategy:'percentage',
      versions:[{version_id:id,percentage:100}]})});
    assert.match(result.id,uuid);assert.notEqual(result.id,deployment);
    return result.id;
  };
  const upload=async form=>{
    assert.ok(!sent&&!used&&purpose==='archive317');sent=true;
    const result=await access('/versions?bindings_inherit=strict',{method:'POST',body:form});
    assert.match(result.id,uuid);assert.ok(result.id!==pin.baseline&&result.id!==pin.uploadedVersion);
    assert.notEqual(result.id,serving);uploaded=result.id;
    console.log('Binding version created '+result.id);
    return result.id;
  };
  const getBytes=async()=>{
    assert.equal(purpose,'archive317');
    const url=target+accountId+'/workers/scripts/haoduoyu-prod/content/v2?version='+serving;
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
const privateRead={name:'DRIVE_ARCHIVE_PRIVATE_READ',type:'plain_text',text:'1'};
function require316(snapshot){
  dbOf(snapshot);ownerOf(snapshot);
  const get=name=>snapshot.bindings.find(b=>b.name===name);
  for(const name of ['PUBLIC_BUSINESS_MODE','DRIVE_ARCHIVE_PUBLIC_READ',privateRead.name])assert.equal(get(name),undefined);
  for(const name of ['LOGIN_REQUIRED','DIARY_PAGE','RECORDING_LIBRARY'])same(get(name),{name,type:'plain_text',text:'1'});
  assert.equal(get('DRIVE_ARCHIVE_SYNC_TOKEN')?.type,'secret_text');
}
async function version(api,id,number) {
  const raw=await api('/versions/'+id);
  const snapshot=versionSnapshot(raw,id);
  assert.equal(raw.number,number);
  assert.equal(raw.annotations?.['workers/commit_sha'],base);
  return {snapshot,tag:raw.resources.script.etag};
}
function withPrivate(snapshot) {
  return {...snapshot,bindings:[...snapshot.bindings,privateRead].sort((a,b)=>a.name.localeCompare(b.name))};
}
async function readPair(api,candidate,active,old){
  const servingNow=await version(api,serving,316);
  require316(servingNow.snapshot);
  same(servingNow,old);
  const next=await version(api,candidate,317);
  same(next,{snapshot:withPrivate(old.snapshot),tag:old.tag});
  assert.equal((await api('/subdomain')).previews_enabled,false);
  const current=await state(api,candidate);
  same(current.active,active);
  assert.equal(current.latest,candidate);
  same(current.version,next.snapshot);
  return current;
}
export async function archiveOrRestore(ctx,checkIdentity){
  const {api,fixed,getBytes,upload,deploy}=ctx;
  const old=await version(api,serving,316);
  require316(old.snapshot);
  if(fixed.purpose==='rollback316'){
    const {candidate,deployment}=fixed;
    const active={id:deployment,versionId:candidate};
    const before=await readPair(api,candidate,active,old);
    same(await readPair(api,candidate,active,old),before);
    const id=await deploy(serving);
    const restored={id,versionId:serving};
    same(await readPair(api,candidate,restored,old),{...before,active:restored});
    return {stage:'restored_316',id};
  }
  assert.equal(fixed.purpose,'archive317');
  async function original(){
    same(await version(api,serving,316),old);
    assert.equal((await api('/subdomain')).previews_enabled,false);
    const current=await state(api,serving);
    same(current.active,{id:deployment316,versionId:serving});
    assert.equal(current.latest,serving);
    same(current.version,old.snapshot);
    return current;
  }
  const before=await original();
  await checkIdentity(ctx,old.snapshot);
  const bytes=await getBytes();checkBytes(bytes);
  const form=uploadForm(bytes,old.snapshot,before.combined,base);
  const meta=JSON.parse(form.get('metadata'));
  meta.bindings=[...old.snapshot.bindings.map(b=>({name:b.name,type:'inherit'})),privateRead];
  assert.equal(meta.annotations['workers/commit_sha'],base);
  form.set('metadata',JSON.stringify(meta));
  same(await original(),before);
  const candidate=await upload(form);
  const expected={...before,version:withPrivate(old.snapshot),combined:withPrivate(before.combined),latest:candidate};
  same(await readPair(api,candidate,before.active,old),expected);
  same(await readPair(api,candidate,before.active,old),expected);
  const id=await deploy(candidate);
  const active={id,versionId:candidate};
  same(await readPair(api,candidate,active,old),{...expected,active});
  return {stage:'verified_317',id,candidate};
}
export function stopped(e){
  console.error(e instanceof PublishFailure?e.code:e instanceof assert.AssertionError?'ASSERTION_REJECTED':'CHECK_OR_TRANSPORT_FAILED');
  process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  (async()=>{
    const ctx=await setup(process.argv[2]);
    const {checkIdentity}=await import('./index.mjs');
    console.log(JSON.stringify(await archiveOrRestore(ctx,checkIdentity)));
  })().catch(stopped);
}
