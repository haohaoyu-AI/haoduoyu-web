// Additional gates for two exact sources only. The standard manual publisher still
// verifies the remote tree, rebuilds, previews and compares the uploaded version.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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
export function registered(commit,site=read('0036-site.json'),pin=read('0036-release.json'),now=Date.now()/1000){
  assert.ok(scoped(commit)&&site&&pin&&site.commit===commit);
  const {baseline,candidate,migrated,controls,run,expires,headCI,upload,uploadedAt}=site;
  assert.deepEqual(site,{commit,baseline,candidate,migrated,controls,run,expires,headCI,upload,uploadedAt});
  for(const id of [run,headCI,migrated,expires])assert.ok(Number.isSafeInteger(id)&&id>0);
  assert.ok(expires>now&&expires<=now+7200);
  assert.match(controls,sha);
  assert.match(baseline,uuid);
  assert.equal(commit===forward,baseline===pin.version);
  if(candidate){
    assert.match(candidate,uuid);
    assert.notEqual(candidate,baseline);
    assert.notEqual(candidate,pin.version);
    assert.match(uploadedAt,sha);
    assert.ok(Number.isSafeInteger(upload)&&upload>0);
  }else assert.deepEqual([candidate,upload,uploadedAt],['',null,null]);
  return {...sources[commit],commit,baseline,uploadedVersion:candidate,site};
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
  assert.equal(env.GITHUB_RUN_NUMBER,String(site.run));
  assert.equal(env.GITHUB_ACTOR,'haohaoyu-AI');
  assert.equal(env.GITHUB_TRIGGERING_ACTOR,env.GITHUB_ACTOR);
  assert.equal(env.TARGET_COMMIT,site.commit);
  assert.equal(env.EXPECTED_CURRENT_VERSION,site.baseline);
  assert.equal(env.UPLOADED_VERSION,site.candidate);
  assert.equal(env.LOCAL_UPLOAD_STOPPED,'true');
  if(env.GITHUB_JOB!=='preview'){
    assert.equal(env.GITHUB_JOB,'release');
    assert.equal(env.PREVIEW_REQUIRED,'true');
  }
}

const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','ignore'],env:{PATH:'/usr/bin:/bin'}}).trim();
export async function evidence(main,site,get,local=git){
  assert.equal((await get('git/ref/heads/main')).object.sha,main);
  const {controls,commit,headCI,migrated,upload,uploadedAt}=site;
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
  await successful(headCI,ci,'pull_request',commit);
  const latest=(await get('actions/workflows/ci.yml/runs?event=push&head_sha='+main+'&per_page=1')).workflow_runs[0];
  assert.equal(latest.head_sha,main);
  assert.equal(latest.path,ci);
  assert.equal(latest.head_branch,'main');
  assert.equal(latest.event,'push');
  assert.equal(latest.status,'completed');
  assert.equal(latest.conclusion,'success');
  const applied=await successful(migrated,migration,'workflow_dispatch',controls);
  assert.equal(applied.run_number,1);
  // A skipped job can also conclude successfully.
  const jobs=(await get('actions/runs/'+migrated+'/jobs')).jobs;
  assert.ok(jobs.length===1&&jobs[0].name==='migrate'&&jobs[0].conclusion==='success');
  local('merge-base','--is-ancestor',controls,main);
  local('merge-base','--is-ancestor',commit,main);
  assert.equal(local('rev-parse',commit+'^{tree}'),sources[commit].tree);
  // Controls are immutable across registration-only follow-ups, even on rollback.
  const allowed=['.github/releases/0036',migration,manual,'.github/scripts/release-policy.mjs',
    '.github/scripts/cloudflare-publish.mjs','migrations/0036-release.json','docs/once-0036.md','tests/cloudflare-once-0036.test.mjs'];
  local('diff','--quiet',controls,main,'--',...allowed);
  local('diff','--quiet',commit,main,'--','.',...[...allowed,registration].map(p=>':(exclude)'+p));
  if(upload){
    const prior=await successful(upload,manual,'workflow_dispatch',uploadedAt);
    local('merge-base','--is-ancestor',uploadedAt,main);
    assert.equal(local('diff','--name-only',uploadedAt,main),registration);
    const old=JSON.parse(local('show',uploadedAt+':'+registration));
    assert.ok(old.run<site.run&&prior.run_number===old.run);
    assert.deepEqual(old,{...site,run:old.run,expires:old.expires,candidate:'',upload:null,uploadedAt:null});
  }
}

export async function verifySite(env,release){
  dispatch(env,release);
  await evidence(env.GITHUB_SHA,release.site,async path=>{
    const response=await fetch('https://api.github.com/repos/'+repo+'/'+path,{redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+env.GITHUB_TOKEN}});
    assert.ok(response.ok);
    return response.json();
  });
}
export function beforePublish(env,release){
  dispatch(env,release);
  assert.equal(env.GITHUB_JOB,'release');
  assert.equal(env.PREPARE_PREVIEW_ONLY,release.uploadedVersion?'false':'true');
  execFileSync('python3',['-IB','.github/releases/0036/post.py'],{env,stdio:'ignore',timeout:120000});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{dispatch(process.env,registered(process.env.TARGET_COMMIT));}
  catch{console.error('0036 registration rejected');process.exitCode=1;}
}
