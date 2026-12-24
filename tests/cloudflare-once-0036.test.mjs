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
  if(registration!==null)assert.ok([1,2].includes(registration.run));
  execFileSync('python3',['-IB','.github/releases/0036/test.py'],{env:{PATH:process.env.PATH},stdio:'inherit'});
});

import {registered,dispatch,forward,rollback,evidence,beforePublish,previewReceipt} from '../.github/releases/0036/site.mjs';
import {pairStage} from '../.github/scripts/cloudflare-publish.mjs';
import {validateRequest} from '../.github/scripts/release-policy.mjs';
const repo='haohaoyu-AI/haoduoyu-web',manual='.github/workflows/cloudflare-manual-release.yml';
const owner='haohaoyu-AI',main='c'.repeat(40);
const id=n=>'00000000-0000-4000-8000-00000000000'+n;
const pin={version:id(1)};
const lock={baseline:pin.version,run:31,controls:'a'.repeat(40),migrated:5,headCI:6,rollbackCI:8,pair:null};
const pair={identity:'1'.repeat(64),candidate:id(3),reserve:id(2),origin:id(9),upload:7,uploadedAt:'b'.repeat(40)};
const second={...lock,pair,run:32};
const env={GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_WORKFLOW_REF:repo+'/'+manual+'@refs/heads/main',GITHUB_SHA:main,GITHUB_WORKFLOW_SHA:main,GITHUB_RUN_ATTEMPT:'1',
  GITHUB_ACTOR:owner,GITHUB_TRIGGERING_ACTOR:owner,GITHUB_RUN_NUMBER:'31',GITHUB_JOB:'release',PREVIEW_REQUIRED:'true',
  GITHUB_RUN_ID:'555',RECOVERY_REASON:'none',RUN_REGRESSION_TESTS:'false',LOCAL_UPLOAD_STOPPED:'true',TARGET_COMMIT:forward,EXPECTED_CURRENT_VERSION:pin.version,UPLOADED_VERSION:''};

test('only the exact reviewed build and next approved stage can be selected',()=>{
  const workflow=readFileSync(manual,'utf8');
  const release=registered(forward,lock,pin);
  assert.equal(release.bytes,5803780);
  for(const commit of [forward,rollback]){
    assert.throws(()=>registered(commit,null,pin));
    assert.throws(()=>validateRequest({...env,TARGET_COMMIT:commit}));
    assert.ok(workflow.includes('          - '+commit+'\n'));
    assert.ok(workflow.includes('if [[ "$TARGET_COMMIT" == '+forward+' || "$TARGET_COMMIT" == '+rollback));
    for(const name of ['Verify committed data trends frontend before regeneration','Verify restored source artifacts'])
      assert.ok(workflow.split('- name: '+name+'\n')[1].split('\n')[0].includes(commit));
  }
  env.PREVIEW_0036_RECEIPT=previewReceipt(env,release);
  dispatch(env,release);
  for(const patch of [{PREVIEW_0036_RECEIPT:''},{GITHUB_RUN_ID:'556'},{RUN_REGRESSION_TESTS:'true'},
    {GITHUB_SHA:'d'.repeat(40),GITHUB_WORKFLOW_SHA:'d'.repeat(40)}])assert.throws(()=>dispatch({...env,...patch},release));
  assert.match(workflow,/receipt0036: .*steps.isolated.outputs.receipt0036/);
  assert.match(workflow,/PREVIEW_0036_RECEIPT: .*needs.preview.outputs.receipt0036/);
  const block=workflow.split('if [[ "$TARGET_COMMIT" == '+forward)[1].split('exit 0')[0];
  assert.ok(block.includes('isolated=true')&&block.includes('once=true')&&block.includes('required=true'));
  assert.doesNotMatch(block,/required=false|secrets/);
  dispatch({...env,GITHUB_JOB:'preview',PREVIEW_REQUIRED:''},release);
  assert.throws(()=>beforePublish({...env,PREPARE_PREVIEW_ONLY:'false'},release));
  for(const change of [{baseline:id(2)},{candidate:id(3)},{expires:999},{commit:rollback},{extra:true}]){
    assert.throws(()=>registered(forward,{...lock,...change},pin));
  }
  for(const change of [{GITHUB_RUN_NUMBER:'32'},{GITHUB_RUN_ATTEMPT:'2'},{PREVIEW_REQUIRED:'false'},
    {UPLOADED_VERSION:id(3)},{GITHUB_JOB:'other'},{GITHUB_REF:'refs/heads/fork'},{LOCAL_UPLOAD_STOPPED:'false'}])
    assert.throws(()=>dispatch({...env,...change},release));
  const promote=registered(forward,second,pin);
  const promoteEnv={...env,GITHUB_RUN_NUMBER:'32',UPLOADED_VERSION:id(3)};
  assert.throws(()=>dispatch(promoteEnv,promote));
  dispatch({...promoteEnv,PREVIEW_0036_RECEIPT:previewReceipt(promoteEnv,promote)},promote);
  assert.throws(()=>dispatch(env,promote));
  const restore=registered(rollback,second,pin);
  assert.equal(restore.bytes,5669452);
  const undo={...env,GITHUB_RUN_NUMBER:'33',TARGET_COMMIT:rollback,EXPECTED_CURRENT_VERSION:id(3),UPLOADED_VERSION:id(2)};
  for(const reason of ['login','diary','recordings','notes','assignment','status','widespread-5xx']){
    const run={...undo,RECOVERY_REASON:reason};
    dispatch({...run,PREVIEW_0036_RECEIPT:previewReceipt(run,restore)},restore);
  }
  for(const patch of [{RECOVERY_REASON:'none'},{RECOVERY_REASON:'other'},{GITHUB_RUN_NUMBER:'32'},
    {EXPECTED_CURRENT_VERSION:id(1)},{UPLOADED_VERSION:id(3)}]){
    const run={...undo,RECOVERY_REASON:'login',...patch};
    assert.throws(()=>dispatch({...run,PREVIEW_0036_RECEIPT:previewReceipt(run,restore)},restore));
  }
  assert.throws(()=>registered(rollback,lock,pin));
  for(const change of [{reserve:id(3)},{origin:null},{identity:'invalid'},{upload:0},{extra:true}])
    assert.throws(()=>registered(rollback,{...second,pair:{...pair,...change}},pin));
});

test('successful migration, exact source, immutable controls and prior upload required',async()=>{
  const good={repository:{full_name:repo},head_branch:'main',status:'completed',conclusion:'success',
    actor:{login:owner},run_attempt:1,event:'workflow_dispatch'};
  const ci={...good,updated_at:new Date().toISOString(),path:'.github/workflows/ci.yml',event:'push',head_sha:main};
  const responses={
    'git/ref/heads/main':{object:{sha:main}},
    ['actions/workflows/ci.yml/runs?event=push&head_sha='+main+'&per_page=1']:{workflow_runs:[ci]},
    'actions/runs/5':{...good,id:5,head_sha:lock.controls,path:'.github/workflows/once-0036.yml',run_number:1},
    'actions/runs/6':{...ci,id:6,event:'pull_request',head_sha:forward},
    'actions/runs/7':{...good,id:7,head_sha:pair.uploadedAt,path:manual,run_number:31},
    'actions/runs/8':{...ci,id:8,event:'pull_request',head_sha:rollback},
    'actions/runs/5/jobs':{jobs:[{name:'migrate',conclusion:'success'}]}
  };
  const git=(cmd,arg)=>cmd==='show'?(arg==='-s'?forward:JSON.stringify(lock)):
    arg===main+'^1'?pair.uploadedAt:arg===pair.uploadedAt+'^1'?lock.controls:
    cmd==='rev-parse'?registered(arg.slice(0,40),second,pin).tree:
    arg==='--name-only'?'migrations/0036-site.json':'';
  const check=(patch={},local=git)=>evidence(main,second,key=>({...responses,...patch})[key],local);
  await check();
  const path='actions/workflows/ci.yml/runs?event=push&head_sha='+main+'&per_page=1';
  await assert.rejects(check({[path]:{workflow_runs:[{...ci,updated_at:'2000-01-01T00:00:00Z'}]}}));
  const late={[path]:{workflow_runs:[{...ci,updated_at:new Date(Date.now()-4200000).toISOString()}]}};
  await assert.rejects(check(late));
  await evidence(main,second,key=>({...responses,...late})[key],git,1,rollback);
  for(const patch of [{'git/ref/heads/main':{object:{sha:lock.controls}}},
    {'actions/runs/5/jobs':{jobs:[{name:'migrate',conclusion:'skipped'}]}},
    {'actions/runs/7':{...responses['actions/runs/7'],run_attempt:2}},
    {'actions/runs/8':{...responses['actions/runs/8'],head_sha:forward}},
    {'actions/runs/6':{...responses['actions/runs/6'],conclusion:'failure'}}])await assert.rejects(check(patch));
  await assert.rejects(check({},(cmd,arg)=>arg==='--name-only'?'src/worker.mjs':git(cmd,arg)));
  await assert.rejects(check({},(cmd,arg)=>cmd==='rev-parse'?main:git(cmd,arg)));
});

function fixture(){
  const runtime={compatibility_date:'2026-07-30',compatibility_flags:['nodejs_compat']};
  const version=(n,commit)=>({id:id(n),number:n,annotations:{'workers/commit_sha':commit},resources:{
    bindings:[{type:'d1',name:'DB',id:id(7)}],script_runtime:runtime,script:{handlers:['fetch'],etag:'tag'+n}}});
  const f={versions:[version(1,'c371d1f74b3a30dd709beb8cce331794aa52124c')],writes:[],active:id(1),
    settings:{},preview:false,deployment:id(9),percentage:100};
  async function api(path,options={}){
    if(options.method==='POST'){
      const {body}=options;
      if(path==='/versions?bindings_inherit=strict'){
        const meta=JSON.parse(body.get('metadata'));
        const source=meta.annotations['workers/commit_sha'];
        assert.equal(await body.get('worker.mjs').text(),source);
        assert.deepEqual(meta.bindings,[{name:'DB',type:'inherit'}]);
        f.writes.push(source);
        f.versions.push(version(f.versions.length+1,source));
        if(f.lost)throw Error('private-marker');
        return {id:f.versions.at(-1).id};
      }
      assert.equal(path,'/deployments');
      const deployment=JSON.parse(body);
      assert.equal(deployment.strategy,'percentage');
      assert.equal(deployment.versions.length,1);
      assert.equal(deployment.versions[0].percentage,100);
      f.active=deployment.versions[0].version_id;
      f.writes.push(f.active);
      if(f.lost)throw Error('private-marker');
      f.deployment=id(10-f.writes.length);
      return {id:f.deployment};
    }
    if(path==='/deployments?per_page=1')return {deployments:[{id:f.deployment,strategy:'percentage',
      versions:[{percentage:f.percentage,version_id:f.active}]}]};
    if(path==='/versions?page=1&per_page=1')return {items:[f.versions.at(-1)]};
    if(path.startsWith('/versions/'))return structuredClone(f.versions.find(v=>v.id===path.split('/')[2]));
    if(path==='/script-settings')return structuredClone(f.settings);
    if(path==='/settings')return {...runtime,bindings:f.versions[0].resources.bindings};
    if(path==='/subdomain')return {previews_enabled:f.preview};
    assert.equal(path,'');
    return [{id:'haoduoyu-prod',has_assets:false}];
  }
  f.run=(source,site=lock)=>pairStage(api,registered(source,site,pin),{[forward]:forward,[rollback]:rollback},env);
  return f;
}

test('reserve first, no activation on upload, single promotion and single emergency switch without re-upload',async()=>{
  const f=fixture();
  const upload=await f.run(forward);
  assert.equal(upload.status,'awaiting_preview');
  assert.deepEqual(f.writes,[rollback,forward]);
  assert.equal(f.active,pin.version);
  const site={...second,pair:upload.pair};
  assert.equal((await f.run(rollback,site)).status,'blocked');
  assert.equal((await f.run(forward)).status,'blocked');
  assert.equal((await f.run(forward,site)).status,'deployed');
  assert.equal(f.active,id(3));
  assert.equal((await f.run(forward,site)).status,'blocked');
  assert.equal((await f.run(rollback,site)).status,'deployed');
  assert.equal(f.active,id(2));
  assert.equal((await f.run(rollback,site)).status,'blocked');
  assert.deepEqual(f.writes,[rollback,forward,id(3),id(2)]);
  assert.equal(f.versions.at(-1).id,id(3));
});
test('closed previews and exact bytes, immutable peers, settings and deployment are required',async()=>{
  for(const change of [f=>f.preview=true,f=>f.percentage=90,f=>f.settings.tags=['drift'],f=>f.deployment=id(5),
    f=>f.versions[1].resources.script.etag='drift',f=>f.versions[2].resources.bindings[0].id=id(4),
    f=>f.versions[1].number++,f=>f.versions[2].annotations['workers/commit_sha']=rollback,
    f=>f.versions[0].resources.bindings.push({name:'BUDDY_CHAT_DESK_PUBLIC',type:'secret_text'}),
    (f,p)=>p.upload++,(f,p)=>p.identity='1'.repeat(64)]){
    const f=fixture(),{pair}=await f.run(forward);
    change(f,pair);
    assert.equal((await f.run(forward,{...second,pair})).status,'blocked');
    assert.deepEqual(f.writes,[rollback,forward]);
  }
  const f=fixture();
  f.preview=true;
  assert.equal((await f.run(forward)).status,'blocked');
  assert.deepEqual(f.writes,[]);
});
test('uncertain provider replies stop without retry or logging provider diagnostics',async()=>{
  for(const phase of ['upload','deploy']){
    const f=fixture();
    const site=phase==='upload'?lock:{...second,pair:(await f.run(forward)).pair};
    f.lost=true;
    const report=await f.run(forward,site);
    assert.equal(report.status,'uncertain');
    assert.equal(report.write_stage,phase);
    assert.doesNotMatch(JSON.stringify(report),/private-marker/);
    assert.deepEqual(f.writes,phase==='upload'?[rollback]:[rollback,forward,id(3)]);
  }
});
