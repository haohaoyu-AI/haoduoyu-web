import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deployment313,privateReadsRelease as pin,receipt314,requireReceipt314,verifyWorker} from '../.github/scripts/release-policy.mjs';
import {main,publishExistingWorker,read314} from '../.github/scripts/cloudflare-publish.mjs';
const repo='haohaoyu-AI/haoduoyu-web',sha='a'.repeat(40);
const env={GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_WORKFLOW_REF:repo+'/.github/workflows/cloudflare-manual-release.yml@refs/heads/main',
  GITHUB_SHA:sha,GITHUB_WORKFLOW_SHA:sha,GITHUB_RUN_ID:'1234',GITHUB_RUN_ATTEMPT:'1',GITHUB_JOB:'release',
  TARGET_COMMIT:pin.commit,EXPECTED_CURRENT_VERSION:pin.baseline,UPLOADED_VERSION:pin.uploadedVersion,
  RUN_REGRESSION_TESTS:'false',LOCAL_UPLOAD_STOPPED:'true',PREVIEW_REQUIRED:'true'};
env.PREVIEW_314_RECEIPT=receipt314(env);

test('only the registered first-run 314 verification can satisfy the mandatory preview',async()=>{
  assert.equal(pin.commit,'0a2e60a0f73be1ad6729390d4c63667a5efe67eb');
  assert.equal(pin.tree,'9fef78394bad8759f931402f5a509548a352ff67');
  assert.equal(pin.baseline,'75e6b3c1-37d0-42a0-9fce-5dc2a1c12762');
  assert.equal(pin.uploadedVersion,'1918ef86-02df-47e0-a91b-1432d09f58fd');
  assert.equal(deployment313,'4f6deaae-968a-4d0f-841b-a999d2f74543');
  assert.equal(pin.bytes,4585173);
  assert.equal(pin.sha256,'10e2ce694f97ff42b2c5b80cc6c50e605273d5b42b4d7e92a7e4abe2e9e8b6f6');
  assert.throws(()=>verifyWorker(Buffer.alloc(pin.bytes),pin.commit));
  assert.throws(()=>verifyWorker(Buffer.alloc(pin.bytes-1),pin.commit));
  assert.doesNotThrow(()=>requireReceipt314(env));
  assert.throws(()=>receipt314({...env,TARGET_COMMIT:'b'.repeat(40)}));
  for(const patch of [{PREVIEW_REQUIRED:'false'},{PREVIEW_314_RECEIPT:undefined},{PREVIEW_314_RECEIPT:'skipped'},
    {GITHUB_RUN_ATTEMPT:'2'},{GITHUB_RUN_ID:'1235'},{GITHUB_WORKFLOW_SHA:'b'.repeat(40)},
    {GITHUB_SHA:'b'.repeat(40),GITHUB_WORKFLOW_SHA:'b'.repeat(40)},{GITHUB_JOB:'preview'},
    {GITHUB_REF:'refs/heads/other'},{GITHUB_REPOSITORY:'other/repo'},{GITHUB_EVENT_NAME:'pull_request'},
    {GITHUB_WORKFLOW_REF:'other'},{EXPECTED_CURRENT_VERSION:pin.uploadedVersion},{UPLOADED_VERSION:''},
    {UPLOADED_VERSION:pin.baseline},{RUN_REGRESSION_TESTS:'true'},{LOCAL_UPLOAD_STOPPED:'false'}]) {
    const modified={...env,...patch};
    assert.throws(()=>requireReceipt314(modified));
    let touched=false;
    const report=await main({...modified,WORKER_PATH:'source/dist/server/index.js'},
      {output(){},read(){touched=true;},request(){touched=true;}});
    assert.equal(report.status,'blocked');assert.equal(touched,false);
  }
});

test('the isolated runner never gets production access and only reports after the real browser succeeds',()=>{
  const workflow=readFileSync('.github/workflows/cloudflare-manual-release.yml','utf8');
  const [preview,release]=workflow.split('\n  preview:\n')[1].split('\n  release:\n');
  for(const value of [pin.commit,pin.tree,pin.baseline,pin.uploadedVersion])assert.ok(preview.includes(value));
  assert.match(preview,/required=true.*\n +echo "isolated=true"/);
  assert.equal(preview.split("steps.touch.outputs.required == 'true' && steps.touch.outputs.isolated != 'true'").length-1,3);
  assert.match(preview,/receipt314: \$\{\{ steps.isolated.outputs.receipt314 }}/);
  assert.doesNotMatch(preview.split('Check preview configuration')[0],/secrets\.|environment:|continue-on-error/);
  assert.match(release,/needs: preview/);
  assert.match(release,/PREVIEW_REQUIRED: \$\{\{ needs.preview.outputs.required }}/);
  assert.match(release,/PREVIEW_314_RECEIPT: \$\{\{ needs.preview.outputs.receipt314 }}/);
  const script=readFileSync('.github/scripts/preview-314.mjs','utf8');
  for(const step of ['verifyWorker(await readFile(entry)','new Miniflare','await inspectPreview(browser,origin)',
    'await mf.dispose()','await appendFile(env.GITHUB_OUTPUT'])assert.ok(script.includes(step));
  assert.ok(script.indexOf('await inspectPreview')<script.indexOf('await appendFile'));
  assert.doesNotMatch(script,/workers\.dev|CLOUDFLARE_|remoteBindings/);
});

const runtime={compatibility_date:'2026-07-30',compatibility_flags:['nodejs_compat']};
function version(id,number) {
  return {id,number,annotations:{'workers/commit_sha':pin.commit},resources:{
    bindings:[{type:'d1',name:'DB',id:'55555555-5555-4555-8555-555555555555'}],
    script_runtime:runtime,script:{handlers:['fetch'],etag:'fixture-'+number}}};
}
function fixture() {
  const old=version(pin.baseline,313),next=version(pin.uploadedVersion,314);
  const deployment={id:deployment313,strategy:'percentage',versions:[{version_id:old.id,percentage:100}]};
  const latest={id:next.id,number:314},subdomain={previews_enabled:false};
  const api=async(path,init)=>{
    assert.equal(init,undefined);
    if(path==='')return [{id:'haoduoyu-prod',has_assets:false}];
    if(path==='/deployments?per_page=1')return {deployments:[deployment]};
    if(path==='/versions?page=1&per_page=1')return {items:[latest]};
    if(path==='/versions/'+pin.baseline)return old;
    if(path==='/versions/'+pin.uploadedVersion)return next;
    if(path==='/subdomain')return subdomain;
    if(path==='/script-settings')return {};
    if(path==='/settings')return {...runtime,bindings:old.resources.bindings};
    assert.fail('Unexpected API operation');
  };
  return {api,old,next,deployment,latest,subdomain};
}
test('exact 313 deployment and consecutive candidate are checked before, immediately before and after promotion',async()=>{
  const f=fixture(),before=await read314(f.api);
  await read314(f.api,before);
  await assert.rejects(read314(f.api,before,true));
  f.deployment.id='44444444-4444-4444-8444-444444444444';
  f.deployment.versions[0].version_id=pin.uploadedVersion;
  await read314(f.api,before,true);
  f.subdomain.previews_enabled=true;
  await assert.rejects(read314(f.api,before,true));
});
test('deployment, traffic, binding, identity, content and version URL drift fail closed',async()=>{
  for(const mutate of [
    f=>f.deployment.id=pin.baseline,f=>f.deployment.versions[0].percentage=99,
    f=>f.deployment.versions.push({version_id:pin.uploadedVersion,percentage:0}),
    f=>f.old.number=312,f=>f.next.number=315,f=>f.next.id=pin.baseline,
    f=>f.next.annotations['workers/commit_sha']=sha,f=>f.latest.id=pin.baseline,
    f=>f.subdomain.previews_enabled=true,f=>delete f.subdomain.previews_enabled,
    f=>f.next.resources.script.etag='changed',f=>f.old.resources.script.etag='changed',
    f=>f.next.resources.bindings[0].id=pin.uploadedVersion]) {
    const f=fixture(),baseline=await read314(f.api);
    mutate(f);await assert.rejects(read314(f.api,baseline));
  }
  for(const name of ['PUBLIC_BUSINESS_MODE','DRIVE_ARCHIVE_PUBLIC_READ'])for(const sides of [['old'],['next'],['old','next']]){
    const f=fixture();
    for(const key of sides)f[key].resources.bindings.push({name,type:'plain_text',text:'0'});
    await assert.rejects(read314(f.api),/PUBLIC_BINDING_PRESENT/);
  }
});
test('no direct publish call can upload 314, even with a missing candidate or forged receipt',async()=>{
  const bytes=Buffer.from('fixture');
  const {createHash}=await import('node:crypto');
  for(const uploadedVersionId of [undefined,pin.uploadedVersion]){
    let touched=false;
    const result=await publishExistingWorker({workerName:'haoduoyu-prod',accountId:'a'.repeat(32),token:'fixture',
      expectedCurrentVersion:pin.baseline,uploadedVersionId,targetCommit:pin.commit,workerBytes:bytes,
      expectedWorkerBytes:bytes.length,expectedWorkerSha256:createHash('sha256').update(bytes).digest('hex'),
      approval:env.PREVIEW_314_RECEIPT},{request(){touched=true;}});
    assert.equal(result.code,'INVALID_PINNED_RELEASE');assert.equal(touched,false);
  }
});
