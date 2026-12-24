// Additional gates for two exact sources only. The standard manual publisher still
// verifies the remote tree, rebuilds, previews and compares the uploaded version.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {appendFileSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const repo='haohaoyu-AI/haoduoyu-web';
const manual='.github/workflows/cloudflare-manual-release.yml';
const migration='.github/workflows/once-0036.yml';
const registration='migrations/0036-site.json';
const sha=/^[0-9a-f]{40}$/,uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const forward='1722d53cce8e3f5929944e95ed2e1709450d867e';
export const rollback='139d5edff2da8c0c2b04402a1a67a01983703466';
const sources={
  [forward]:{tree:'24884bcd5f19571f85a99bd17c32e0c6f7b4343c',bytes:5803780,label:'0036-277',
    sha256:'fe66f8a8527b7bfe0ef44bcbc69de55fbf950f3693aae4a9e6d7d2bb49a44092'},
  [rollback]:{tree:'82902f0031ed8138f8b6b94e9531e232c36cebda',bytes:5669452,label:'0036-279',
    sha256:'52757607e063f4b396052791b693b54720dd2d2c16f2eebfb50382ca19482c41'}
};
export const scoped=commit=>commit===forward||commit===rollback;
function read(name){return JSON.parse(readFileSync(new URL('../../../migrations/'+name,import.meta.url),'utf8'));}
export function verifyBytes(commit,bytes){
  assert.ok(scoped(commit));
  assert.equal(bytes.length,sources[commit].bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),sources[commit].sha256);
}
export function registered(commit,site=read('0036-site.json'),pin=read('0036-release.json')){
  assert.ok(scoped(commit)&&site&&pin);
  const {baseline,migrated,controls,run,headCI,rollbackCI,pair}=site;
  assert.deepEqual(site,{baseline,migrated,controls,run,headCI,rollbackCI,pair});
  for(const id of [run,headCI,rollbackCI,migrated])assert.ok(Number.isSafeInteger(id)&&id>0);
  assert.match(controls,sha);
  assert.match(baseline,uuid);
  assert.equal(baseline,pin.version);
  const undo=commit===rollback;
  if(pair!==null){
    const {origin,candidate,reserve,identity,upload,uploadedAt}=pair;
    assert.deepEqual(pair,{origin,candidate,reserve,identity,upload,uploadedAt});
    assert.match(origin,uuid);
    for(const value of [candidate,reserve]){
      assert.match(value,uuid);
      assert.ok(!value.startsWith('1918ef86'));
    }
    assert.equal(new Set([candidate,reserve,baseline]).size,3);
    assert.match(identity,/^[a-f0-9]{64}$/);
    assert.match(uploadedAt,sha);
    assert.ok(Number.isSafeInteger(upload)&&upload>0);
  }else assert.ok(!undo);
  return {...sources[commit],commit,baseline:undo?pair.candidate:baseline,
    uploadedVersion:undo?pair.reserve:(pair?.candidate??''),site};
}
export function previewReceipt(env,release){
  assert.match(env.GITHUB_RUN_ID,/^[1-9][0-9]{0,15}$/);
  assert.ok(['true','false'].includes(env.RUN_REGRESSION_TESTS));
  return createHash('sha256').update(JSON.stringify([manual,env.GITHUB_SHA,env.GITHUB_RUN_ID,
    env.GITHUB_RUN_ATTEMPT,env.RUN_REGRESSION_TESTS,env.RECOVERY_REASON,release,sources])).digest('hex');
}
export function dispatch(env,release){
  const {site}=release;
  assert.equal(env.GITHUB_REPOSITORY,repo);
  assert.equal(env.GITHUB_REF,'refs/heads/main');
  assert.equal(env.GITHUB_EVENT_NAME,'workflow_dispatch');
  assert.equal(env.GITHUB_WORKFLOW_REF,repo+'/'+manual+'@refs/heads/main');
  assert.match(env.GITHUB_SHA,sha);
  assert.equal(env.GITHUB_WORKFLOW_SHA,env.GITHUB_SHA);
  assert.equal(env.GITHUB_RUN_ATTEMPT,'1');
  const undo=release.commit===rollback;
  assert.equal(env.GITHUB_RUN_NUMBER,String(site.run+Number(undo)));
  if(undo)assert.ok(['login','diary','recordings','notes','assignment','status','widespread-5xx'].includes(env.RECOVERY_REASON));
  else assert.equal(env.RECOVERY_REASON,'none');
  assert.equal(env.GITHUB_ACTOR,'haohaoyu-AI');
  assert.equal(env.GITHUB_TRIGGERING_ACTOR,env.GITHUB_ACTOR);
  assert.equal(env.TARGET_COMMIT,release.commit);
  assert.equal(env.EXPECTED_CURRENT_VERSION,release.baseline);
  assert.equal(env.UPLOADED_VERSION,release.uploadedVersion);
  assert.equal(env.LOCAL_UPLOAD_STOPPED,'true');
  const proof=previewReceipt(env,release);
  if(env.GITHUB_JOB!=='preview'){
    assert.equal(env.GITHUB_JOB,'release');
    assert.equal(env.PREVIEW_REQUIRED,'true');
    assert.equal(env.PREVIEW_0036_RECEIPT,proof);
  }
}

const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','ignore'],env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME}}).trim();
export async function evidence(main,site,get,local=git,approvedRun=1,commit=forward){
  assert.equal((await get('git/ref/heads/main')).object.sha,main);
  const {controls,headCI,rollbackCI,migrated,pair}=site;
  async function successful(id,path,event,rev){
    const run=await get('actions/runs/'+id);
    assert.equal(run.repository.full_name,repo);
    assert.equal(run.id,id);
    assert.equal(run.path,path);
    assert.equal(run.event,event);
    assert.equal(run.conclusion,'success');
    assert.equal(run.status,'completed');
    assert.equal(run.head_sha,rev);
    if(event==='workflow_dispatch'){
      assert.equal(run.run_attempt,1);
      assert.equal(run.head_branch,'main');
      assert.equal(run.actor.login,'haohaoyu-AI');
    }
    return run;
  }
  const ci='.github/workflows/ci.yml';
  await successful(headCI,ci,'pull_request',forward);
  await successful(rollbackCI,ci,'pull_request',rollback);
  const latest=(await get('actions/workflows/ci.yml/runs?event=push&head_sha='+main+'&per_page=1')).workflow_runs[0];
  assert.equal(latest.repository.full_name,repo);
  assert.equal(latest.head_sha,main);
  assert.equal(latest.path,ci);
  assert.equal(latest.head_branch,'main');
  assert.equal(latest.event,'push');
  assert.equal(latest.status,'completed');
  assert.equal(latest.conclusion,'success');
  assert.equal(latest.run_attempt,1);
  const age=Date.now()-Date.parse(latest.updated_at);
  // Leave the second hour for closed-chat acceptance and emergency rollback.
  assert.ok(age>=0&&age<=(pair&&commit===forward?3600000:7200000));
  const applied=await successful(migrated,migration,'workflow_dispatch',controls);
  assert.ok([1,2].includes(approvedRun));
  assert.equal(applied.run_number,approvedRun);
  // A skipped job can also conclude successfully.
  const jobs=(await get('actions/runs/'+migrated+'/jobs')).jobs;
  assert.ok(jobs.length===1&&jobs[0].name==='migrate'&&jobs[0].conclusion==='success');
  local('merge-base','--is-ancestor',controls,main);
  local('merge-base','--is-ancestor',forward,main);
  assert.equal(local('show','-s','--format=%P',rollback),forward);
  for(const commit of [forward,rollback])assert.equal(local('rev-parse',commit+'^{tree}'),sources[commit].tree);
  // Controls are immutable across registration-only follow-ups, even on rollback.
  const allowed=['.github/releases/0036',migration,manual,'.github/scripts/release-policy.mjs',
    '.github/scripts/cloudflare-publish.mjs','migrations/0036-release.json','docs/once-0036.md','tests/cloudflare-once-0036.test.mjs'];
  local('diff','--quiet',controls,main,'--',...allowed);
  local('diff','--quiet',forward,main,'--','.',...[...allowed,registration].map(p=>':(exclude)'+p));
  assert.equal(local('rev-parse',main+'^1'),pair?.uploadedAt??controls);
  if(pair){
    const {upload,uploadedAt}=pair;
    assert.equal(local('rev-parse',uploadedAt+'^1'),controls);
    const prior=await successful(upload,manual,'workflow_dispatch',uploadedAt);
    local('merge-base','--is-ancestor',uploadedAt,main);
    assert.equal(local('diff','--name-only',uploadedAt,main),registration);
    const old=JSON.parse(local('show',uploadedAt+':'+registration));
    assert.ok(old.run+1===site.run&&prior.run_number===old.run);
    assert.deepEqual(old,{...site,run:old.run,pair:null});
  }
}

export async function verifySite(env,release){
  dispatch(env,release);
  const get=async path=>{
    const response=await fetch('https://api.github.com/repos/'+repo+'/'+path,{redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+env.GITHUB_TOKEN}});
    assert.ok(response.ok);
    return response.json();
  };
  await evidence(env.GITHUB_SHA,release.site,get,git,read('0036-release.json').run,release.commit);
  if(release.commit===forward){
    const reserve=await get('git/commits/'+rollback);
    assert.equal(reserve.sha,rollback);
    assert.equal(reserve.tree.sha,sources[rollback].tree);
  }
  const current=await get('actions/runs/'+env.GITHUB_RUN_ID);
  assert.equal(current.path,manual);
  assert.equal(current.head_sha,env.GITHUB_SHA);
  assert.equal(String(current.run_number),env.GITHUB_RUN_NUMBER);
  assert.equal(current.run_attempt,1);
  assert.equal(current.event,'workflow_dispatch');
  const age=Date.now()-Date.parse(current.created_at);
  assert.ok(age>=0&&age<=1800000);
}
export function beforePublish(env,release){
  dispatch(env,release);
  assert.equal(env.GITHUB_JOB,'release');
  assert.equal(env.PREPARE_PREVIEW_ONLY,release.uploadedVersion?'false':'true');
  execFileSync('python3',['-IB','.github/releases/0036/post.py'],{env,stdio:'ignore',timeout:120000});
}
export async function preview(env){
  assert.equal(env.GITHUB_JOB,'preview');
  const release=registered(env.TARGET_COMMIT);
  dispatch(env,release);
  const {verifyShell}=await import('../../scripts/preview-314.mjs');
  const root=process.cwd();
  for(const commit of release.commit===rollback?[rollback]:[forward,rollback]){
    process.chdir(commit===release.commit?root:resolve(root,'../reserve'));
    assert.equal(git('rev-parse','HEAD'),commit);
    assert.equal(git('rev-parse','HEAD^{tree}'),sources[commit].tree);
    const entry=resolve('dist/server/index.js');
    verifyBytes(commit,readFileSync(entry));
    await verifyShell(entry);
    verifyBytes(commit,readFileSync(entry));
  }
  process.chdir(root);
  appendFileSync(env.GITHUB_OUTPUT,'receipt0036='+previewReceipt(env,release)+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  preview(process.env).catch(()=>{console.error('0036 isolated verification failed');process.exitCode=1;});
}
