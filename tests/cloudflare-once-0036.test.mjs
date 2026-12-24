import {manualOnlyChanges} from '../.github/scripts/cloudflare-auto-publish.mjs';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('0036 stays manual, scoped and separate from publishing',()=>{
  const workflow=readFileSync('.github/workflows/once-0036.yml','utf8');
  assert.match(workflow,/^on:\n  workflow_dispatch:\n    inputs:/m);
  assert.match(workflow,/default: false/);
  assert.match(workflow,/environment: cloudflare-production/);
  assert.match(workflow,/group: haoduoyu-cloudflare-production\n  cancel-in-progress: false/);
  assert.doesNotMatch(workflow,/upload-artifact|cache:|: write|publish\.mjs|workflow_call|pull_request|push:|schedule:/);
  const lock='migrations/0036-release.json';
  assert.deepEqual(manualOnlyChanges([lock]),[lock]);
  const registration=JSON.parse(readFileSync(lock));
  if(registration!==null)assert.equal(registration.run,1);
  execFileSync('python3',['-IB','.github/releases/0036/test.py'],{env:{PATH:process.env.PATH},stdio:'inherit'});
});

import {registered,dispatch,forward,rollback,evidence,beforePublish} from '../.github/releases/0036/site.mjs';
import {validateRequest} from '../.github/scripts/release-policy.mjs';
const repo='haohaoyu-AI/haoduoyu-web',manual='.github/workflows/cloudflare-manual-release.yml';
const owner='haohaoyu-AI',main='c'.repeat(40);
const id=n=>'00000000-0000-4000-8000-00000000000'+n;
const pin={version:id(1)};
const lock={commit:forward,baseline:pin.version,candidate:'',upload:null,uploadedAt:null,run:31,
  expires:2000,controls:'a'.repeat(40),migrated:5,headCI:6};
const second={...lock,candidate:id(3),run:32,upload:7,uploadedAt:'b'.repeat(40)};
const env={GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_WORKFLOW_REF:repo+'/'+manual+'@refs/heads/main',GITHUB_SHA:main,GITHUB_WORKFLOW_SHA:main,GITHUB_RUN_ATTEMPT:'1',
  GITHUB_ACTOR:owner,GITHUB_TRIGGERING_ACTOR:owner,GITHUB_RUN_NUMBER:'31',GITHUB_JOB:'release',PREVIEW_REQUIRED:'true',
  LOCAL_UPLOAD_STOPPED:'true',TARGET_COMMIT:forward,EXPECTED_CURRENT_VERSION:pin.version,UPLOADED_VERSION:''};

test('only the exact reviewed build and next approved stage can be selected',()=>{
  const workflow=readFileSync(manual,'utf8');
  const release=registered(forward,lock,pin,1000);
  assert.equal(release.bytes,5803780);
  for(const commit of [forward,rollback]){
    assert.throws(()=>registered(commit,null,pin));
    assert.throws(()=>validateRequest({...env,TARGET_COMMIT:commit}));
    assert.ok(workflow.includes('          - '+commit+'\n'));
    assert.ok(workflow.includes('if [[ "$TARGET_COMMIT" == '+forward+' || "$TARGET_COMMIT" == '+rollback));
    for(const name of ['Verify committed data trends frontend before regeneration','Verify restored source artifacts'])
      assert.ok(workflow.split('- name: '+name+'\n')[1].split('\n')[0].includes(commit));
  }
  dispatch(env,release);
  dispatch({...env,GITHUB_JOB:'preview',PREVIEW_REQUIRED:''},release);
  assert.throws(()=>beforePublish({...env,PREPARE_PREVIEW_ONLY:'false'},release));
  for(const change of [{baseline:id(2)},{candidate:id(3)},{expires:999},{commit:rollback},{extra:true}]){
    assert.throws(()=>registered(forward,{...lock,...change},pin,1000));
  }
  for(const change of [{GITHUB_RUN_NUMBER:'32'},{GITHUB_RUN_ATTEMPT:'2'},{PREVIEW_REQUIRED:'false'},
    {UPLOADED_VERSION:id(3)},{GITHUB_JOB:'other'},{GITHUB_REF:'refs/heads/fork'},{LOCAL_UPLOAD_STOPPED:'false'}])
    assert.throws(()=>dispatch({...env,...change},release));
  const promote=registered(forward,second,pin,1000);
  dispatch({...env,GITHUB_RUN_NUMBER:'32',UPLOADED_VERSION:id(3)},promote);
  assert.throws(()=>dispatch(env,promote));
  const restore=registered(rollback,{...lock,commit:rollback,baseline:id(3)},pin,1000);
  assert.equal(restore.bytes,5669452);
  dispatch({...env,TARGET_COMMIT:rollback,EXPECTED_CURRENT_VERSION:id(3)},restore);
  assert.throws(()=>registered(rollback,{...lock,commit:rollback},pin,1000));
});

test('successful migration, exact source, immutable controls and prior upload required',async()=>{
  const good={repository:{full_name:repo},head_branch:'main',status:'completed',conclusion:'success',
    actor:{login:owner},run_attempt:1,event:'workflow_dispatch'};
  const ci={...good,path:'.github/workflows/ci.yml',event:'push',head_sha:main};
  const responses={
    'git/ref/heads/main':{object:{sha:main}},
    ['actions/workflows/ci.yml/runs?event=push&head_sha='+main+'&per_page=1']:{workflow_runs:[ci]},
    'actions/runs/5':{...good,id:5,head_sha:lock.controls,path:'.github/workflows/once-0036.yml',run_number:1},
    'actions/runs/6':{...ci,id:6,event:'pull_request',head_sha:forward},
    'actions/runs/7':{...good,id:7,head_sha:second.uploadedAt,path:manual,run_number:31},
    'actions/runs/5/jobs':{jobs:[{name:'migrate',conclusion:'success'}]}
  };
  const git=(cmd,arg)=>cmd==='show'?JSON.stringify(lock):cmd==='rev-parse'?registered(forward,lock,pin,1000).tree:
    arg==='--name-only'?'migrations/0036-site.json':'';
  const check=(patch={},local=git)=>evidence(main,second,key=>({...responses,...patch})[key],local);
  await check();
  for(const patch of [{'git/ref/heads/main':{object:{sha:lock.controls}}},
    {'actions/runs/5/jobs':{jobs:[{name:'migrate',conclusion:'skipped'}]}},
    {'actions/runs/7':{...responses['actions/runs/7'],run_attempt:2}},
    {'actions/runs/6':{...responses['actions/runs/6'],conclusion:'failure'}}])await assert.rejects(check(patch));
  await assert.rejects(check({},(cmd,arg)=>arg==='--name-only'?'src/worker.mjs':git(cmd,arg)));
  await assert.rejects(check({},(cmd,arg)=>cmd==='rev-parse'?main:git(cmd,arg)));
});
