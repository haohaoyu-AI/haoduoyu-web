// This workflow has one source, one upload and one reviewed registration.
// Never use the dispatch input as a checkout ref before authorize() succeeds.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFile,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {repository,privateReadsRelease} from './release-policy.mjs';
import {PublishFailure} from './cloudflare-publish.mjs';
import {verifyShell} from './preview-314.mjs';

const workflow='.github/workflows/cloudflare-login-diary.yml';
const registration='.github/releases/login-diary-422.json';
const sha=/^[0-9a-f]{40}$/,runId=/^[1-9][0-9]{0,15}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest=value=>createHash('sha256').update(value).digest('hex');
// Independent rehearsal on the approved head. The merge build must reproduce it.
export const approved=Object.freeze({
  head:'445ff43aca6a1f6f8a688f967406e286593d5a65',ci:'50134872440',
  baseline:privateReadsRelease.uploadedVersion,deployment:'75d3582a-4a4d-4388-a71d-4b3675d43278',
  number:315,bytes:4648542,
  sha256:'e2d2943556531c9ac5e327b070efbc50d261dae032a6c89d6751a6f43240733f'
});

export function plan422(env,tree,lock) {
  const {OPERATION:operation,SOURCE_COMMIT:commit,DEPLOYMENT_314:deployment,
    GITHUB_SHA:controls,GITHUB_RUN_ID:run,VERIFIED_RUN:verified,MIGRATION_PROOF:proof}=env;
  assert.equal(env.GITHUB_REPOSITORY,repository);
  assert.equal(env.GITHUB_EVENT_NAME,'workflow_dispatch');
  assert.equal(env.GITHUB_REF,'refs/heads/main');
  assert.equal(env.GITHUB_WORKFLOW_REF,repository+'/'+workflow+'@refs/heads/main');
  assert.equal(env.GITHUB_WORKFLOW_SHA,controls);
  assert.equal(env.GITHUB_RUN_ATTEMPT,'1');
  assert.equal(env.LOCAL_UPLOAD_STOPPED,'true');
  assert.match(run,runId);
  for(const value of [commit,tree,controls])assert.match(value,sha);
  assert.equal(deployment,approved.deployment);
  assert.ok(['upload','verify','promote'].includes(operation));
  if(operation==='promote') {
    assert.match(verified,runId);
    assert.notEqual(verified,run);
    // The D1 operator supplies the digest of the reviewed, redacted migration
    // report. This is an explicit attestation, not access to the database.
    assert.match(proof,/^[0-9a-f]{64}$/);
    assert.ok(new Set(proof).size>1);
  } else {assert.equal(verified,'');assert.equal(proof,'');}
  const pin={...approved,commit,tree};
  if(operation==='upload')assert.equal(lock,null);
  else {
    const {uploadedVersion,uploadRun,uploadControls}=lock;
    assert.match(uploadedVersion,uuid);
    assert.notEqual(uploadedVersion,approved.baseline);
    assert.match(uploadRun,runId);
    assert.match(uploadControls,sha);
    assert.notEqual(uploadControls,controls);
    assert.deepEqual(lock,{...pin,uploadedVersion,uploadRun,uploadControls});
    Object.assign(pin,{uploadedVersion,uploadRun,uploadControls});
  }
  const receipt=digest(JSON.stringify({workflow,controls,run,operation,pin,verified,proof}));
  return {operation,pin,receipt};
}

export function checkReceipt(env,plan) {
  assert.equal(env.GITHUB_JOB,'release');
  assert.equal(env.PREVIEW_REQUIRED,'true');
  assert.equal(env.PREVIEW_RECEIPT,plan.receipt);
}
export function checkBytes(bytes) {
  assert.equal(bytes.length,approved.bytes);
  assert.equal(digest(bytes),approved.sha256);
}

const git=(...args)=>execFileSync('git',args,{cwd:process.env.GITHUB_WORKSPACE,encoding:'utf8'}).trim();
export async function authorize(env,plan,get,repoGit=git) {
  const {operation,pin}=plan;
  const main=await get('git/ref/heads/main');
  assert.equal(main.object.sha,env.GITHUB_SHA);
  const pr=await get('pulls/422');
  assert.equal(pr.merged,true);
  assert.equal(pr.head.repo.full_name,repository);
  assert.equal(pr.head.sha,approved.head);
  assert.equal(pr.base.ref,'main');
  assert.equal(pr.merge_commit_sha,pin.commit);
  assert.equal(repoGit('rev-parse',pin.commit+'^2'),approved.head);
  repoGit('merge-base','--is-ancestor',pin.commit,env.GITHUB_SHA);
  // Merging the preview controls must not change any app or build source.
  repoGit('diff','--exit-code','--quiet',approved.head,pin.commit,'--','.',
    ':(exclude).github',':(exclude)docs',':(exclude)tests/cloudflare-*.test.mjs');
  async function successful(id,revision,path,event) {
    const run=await get('actions/runs/'+id);
    assert.equal(String(run.id),id);
    assert.equal(run.repository.full_name,repository);
    assert.equal(run.path,path);
    assert.equal(run.event,event);
    assert.equal(run.head_sha,revision);
    assert.equal(run.run_attempt,1);
    assert.equal(run.status,'completed');
    assert.equal(run.conclusion,'success');
    return run;
  }
  await successful(approved.ci,approved.head,'.github/workflows/ci.yml','pull_request');
  async function dispatch(id,revision,stage) {
    const run=await successful(id,revision,workflow,'workflow_dispatch');
    assert.equal(run.head_branch,'main');
    assert.equal(run.display_title,['diary',stage,pin.commit,pin.deployment].join('-'));
    const jobs=await get('actions/runs/'+id+'/attempts/1/jobs');
    for(const name of ['preview','release']) {
      const matches=jobs.jobs.filter(job=>job.name===name);
      assert.equal(matches.length,1);
      assert.equal(matches[0].conclusion,'success');
    }
  }
  if(operation!=='upload') {
    await dispatch(pin.uploadRun,pin.uploadControls,'upload');
    // Exactly one registration merge after upload, without a controls change.
    assert.equal(repoGit('rev-parse',env.GITHUB_SHA+'^1'),pin.uploadControls);
    assert.equal(repoGit('show',pin.uploadControls+':'+registration),'null');
    assert.equal(repoGit('diff','--name-only',pin.uploadControls,env.GITHUB_SHA),registration);
  }
  if(operation==='promote')await dispatch(env.VERIFIED_RUN,env.GITHUB_SHA,'verify');
}

async function main(env,action) {
  assert.match(env.SOURCE_COMMIT,sha);
  assert.equal(git('rev-parse','HEAD'),env.GITHUB_SHA);
  const tree=git('rev-parse',env.SOURCE_COMMIT+'^{tree}');
  const plan=plan422(env,tree,JSON.parse(await readFile(resolve(env.GITHUB_WORKSPACE,registration),'utf8')));
  if(env.GITHUB_JOB==='release')checkReceipt(env,plan);
  else assert.equal(env.GITHUB_JOB,'preview');
  if(action==='authorize') {
    assert.ok(env.GITHUB_TOKEN);
    return authorize(env,plan,async path=>{
      const response=await fetch('https://api.github.com/repos/'+repository+'/'+path,{
        redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+env.GITHUB_TOKEN}});
      assert.ok(response.ok);
      return response.json();
    });
  }
  assert.equal(git('-C',process.cwd(),'rev-parse','HEAD'),plan.pin.commit);
  const entry=resolve('dist/server/index.js'),bytes=await readFile(entry);
  checkBytes(bytes);
  if(action==='preview') {
    assert.equal(env.GITHUB_JOB,'preview');
    await verifyShell(entry);
    checkBytes(await readFile(entry));
    return appendFile(env.GITHUB_OUTPUT,'required=true\nreceipt='+plan.receipt+'\n');
  }
  checkReceipt(env,plan);
  assert.equal(action,'release');
  const {releaseDiary}=await import('./cloudflare-publish.mjs');
  const report=await releaseDiary(env,plan,bytes);
  console.log(JSON.stringify(report));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main(process.env,process.argv[2]).catch(error=>{
    console.error(error instanceof PublishFailure?error.code:error instanceof assert.AssertionError?'GATE_ASSERTION':'GATE_FAILED');
    console.error('Login and diary gate failed. Reconcile any attempted write read-only. Never retry blindly.');
    process.exitCode=1;
  });
