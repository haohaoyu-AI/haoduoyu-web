import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const project='haohaoyu-AI/haoduoyu-web';
async function gh(path){
  const result=await fetch('https://api.github.com/repos/'+project+'/'+path,{redirect:'error',
    headers:{Authorization:'Bearer '+process.env.GH_TOKEN},signal:AbortSignal.timeout(15000)});
  assert.equal(result.status,200);
  return result.json();
}
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
async function verify(){
  const auth=JSON.parse(readFileSync('.github/one-off/authorization.json'));
  const lock=JSON.parse(readFileSync('.github/releases/login-diary-422.json'));
  assert.equal(process.env.GITHUB_REPOSITORY,project);
  assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1');
  assert.equal(process.env.GITHUB_EVENT_NAME,'push');
  assert.equal(git('rev-parse','HEAD^'),auth.registration);
  assert.equal(git('status','--porcelain'),'');
  assert.equal((await gh('git/ref/heads/main')).object.sha,auth.registration);
  assert.equal((await gh('actions/workflows/site-login-keys.yml/runs?per_page=1')).total_count,0);
  const publisher='.github/scripts/cloudflare-publish.mjs';
  const original=execFileSync('git',['show','HEAD^:'+publisher],{encoding:'utf8'});
  assert.equal(createHash('sha256').update(original).digest('hex'),'7014d13a9d4d564a8b8ac36f6db38eeb8f40728aa88a44010a9773b445d9cfbe');
  assert.equal(readFileSync(publisher,'utf8'),original+'\nexport {client,state,same,uploadForm};\n');
  for(const [mode,id] of [['verify',auth.verifiedRun],['promote',auth.promoteRun]]){
    assert.match(id,/^[1-9][0-9]{0,15}$/);
    const run=await gh('actions/runs/'+id);
    assert.equal(run.head_sha,auth.registration);
    assert.equal(run.head_branch,'main');
    assert.equal(run.event,'workflow_dispatch');
    assert.equal(run.path,'.github/workflows/cloudflare-login-diary.yml');
    assert.equal(run.display_title,['diary',mode,lock.commit,lock.deployment].join('-'));
    assert.equal(run.run_attempt,1);
    assert.equal(run.conclusion,'success');
    const {jobs}=await gh('actions/runs/'+id+'/attempts/1/jobs');
    for(const name of ['preview','release'])assert.ok(jobs.some(j=>j.name===name&&j.conclusion==='success'));
  }
  assert.ok(['archive317','rollback316'].includes(auth.purpose));
  assert.equal(process.env.GITHUB_REF,'refs/heads/ops/one-off-422-'+auth.purpose);
  for(const [id,revision,path] of [
    ['50164165605','cc72ec41e1017926133d1ab784ce34c2308dd1c6','switch'],
    ['50189440343','d3246923bb0545d60f259ab1181da738984f3659','archivecheck'],
    ...(auth.purpose==='rollback316'?[[auth.archiveRun,auth.archiveCommit,'archive317']]:[])
  ]){
    assert.match(id,/^[1-9][0-9]{0,15}$/);
    assert.match(revision,/^[a-f0-9]{40}$/);
    const r=await gh('actions/runs/'+id);
    assert.equal(r.head_sha,revision);
    assert.equal(r.path,'.github/workflows/one-off-422-'+path+'.yml');
    assert.equal(r.head_branch,'ops/one-off-422-'+path);
    assert.equal(r.event,'push');
    assert.equal(r.run_attempt,1);
    assert.equal(r.conclusion,'success');
  }
  console.log('Reviewed baseline, login keys and prior run checks passed.');
}
verify().catch(()=>{console.error('AUTHORIZATION_CHECK_FAILED');process.exitCode=1;});
