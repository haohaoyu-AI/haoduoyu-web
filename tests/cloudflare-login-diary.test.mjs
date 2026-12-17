import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {approved,authorize,checkBytes,checkReceipt,plan422} from '../.github/scripts/login-diary.mjs';
import {diaryStage,readDiary,releaseDiary} from '../.github/scripts/cloudflare-publish.mjs';
import {repository,privateReadsRelease} from '../.github/scripts/release-policy.mjs';
import {manualOnlyChanges} from '../.github/scripts/cloudflare-auto-publish.mjs';
const file='.github/workflows/cloudflare-login-diary.yml';
const tree='a'.repeat(40),uploadControls='b'.repeat(40),controls='c'.repeat(40),commit='d'.repeat(40);
const deployment='75d3582a-4a4d-4388-a71d-4b3675d43278',uploadedVersion='22222222-2222-4333-8444-555555555555';
const lock={...approved,commit,tree,deployment,uploadedVersion,uploadRun:'101',uploadControls};
function context(operation) {
  const rev=operation==='upload'?uploadControls:controls;
  return {GITHUB_JOB:'release',GITHUB_REPOSITORY:repository,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
    GITHUB_WORKFLOW_REF:repository+'/'+file+'@refs/heads/main',GITHUB_SHA:rev,GITHUB_WORKFLOW_SHA:rev,
    GITHUB_RUN_ID:{upload:'101',verify:'102',promote:'103'}[operation],GITHUB_RUN_ATTEMPT:'1',OPERATION:operation,
    SOURCE_COMMIT:commit,DEPLOYMENT_314:deployment,LOCAL_UPLOAD_STOPPED:'true',PREVIEW_REQUIRED:'true',
    VERIFIED_RUN:operation==='promote'?'102':'',MIGRATION_PROOF:operation==='promote'?'ab'.repeat(32):''};
}
const plan=op=>plan422(context(op),tree,op==='upload'?null:lock);
test('PR 422 cannot promote before the single registration, fresh preview and 0035 attestation',async()=>{
  assert.equal(approved.baseline,privateReadsRelease.uploadedVersion);
  assert.equal(approved.head,'445ff43aca6a1f6f8a688f967406e286593d5a65');
  assert.equal(approved.ci,'50134872440');
  assert.throws(()=>plan422({...context('upload'),DEPLOYMENT_314:uploadedVersion},tree,null));
  assert.deepEqual(manualOnlyChanges(['drizzle/0035_audit_bootstrap_index.sql']),['drizzle/0035_audit_bootstrap_index.sql']);
  assert.throws(()=>checkBytes(Buffer.alloc(approved.bytes)));
  assert.throws(()=>checkBytes(Buffer.alloc(approved.bytes-1)));
  assert.throws(()=>plan422(context('upload'),tree,lock));
  for(const op of ['verify','promote']) {
    assert.throws(()=>plan422(context(op),tree,null));
    for(const key of Object.keys(lock))assert.throws(()=>plan422(context(op),tree,{...lock,[key]:undefined}));
    assert.throws(()=>plan422(context(op),tree,{...lock,uploadedVersion:approved.baseline}));
  }
  const env={...context('promote'),PREVIEW_RECEIPT:plan('promote').receipt};
  checkReceipt(env,plan('promote'));
  for(const patch of [{GITHUB_RUN_ID:'111'},{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_JOB:'preview'},{GITHUB_REF:'refs/heads/x'},
    {GITHUB_EVENT_NAME:'push'},{GITHUB_WORKFLOW_REF:'other'},{LOCAL_UPLOAD_STOPPED:'false'},{OPERATION:'upload'},
    {SOURCE_COMMIT:approved.head},{DEPLOYMENT_314:uploadedVersion},{VERIFIED_RUN:''},{MIGRATION_PROOF:''},
    {VERIFIED_RUN:'111'},{MIGRATION_PROOF:'ba'.repeat(32)},{PREVIEW_REQUIRED:'false'},{PREVIEW_RECEIPT:''},
    {PREVIEW_RECEIPT:plan('verify').receipt},{GITHUB_SHA:tree,GITHUB_WORKFLOW_SHA:tree}]) {
    const bad={...env,...patch};
    assert.throws(()=>checkReceipt(bad,plan422(bad,tree,lock)));
  }
  let touched=false;
  await assert.rejects(releaseDiary(context('upload'),plan('upload'),Buffer.from('bad'),()=>{touched=true;}));
  assert.equal(touched,false);
});

function history() {
  const run=(id,head_sha,stage)=>({id,head_sha,repository:{full_name:repository},event:stage?'workflow_dispatch':'pull_request',
    path:stage?file:'.github/workflows/ci.yml',head_branch:'main',run_attempt:1,status:'completed',conclusion:'success',
    display_title:['diary',stage,commit,deployment].join('-')});
  return {'git/ref/heads/main':{object:{sha:controls}},'pulls/422':{merged:true,head:{repo:{full_name:repository},sha:approved.head},
    base:{ref:'main'},merge_commit_sha:commit},['actions/runs/'+approved.ci]:run(approved.ci,approved.head),
    'actions/runs/101':run('101',uploadControls,'upload'),'actions/runs/102':run('102',controls,'verify'),
    'actions/runs/101/attempts/1/jobs':{jobs:['preview','release'].map(name=>({name,conclusion:'success'}))},
    'actions/runs/102/attempts/1/jobs':{jobs:['preview','release'].map(name=>({name,conclusion:'success'}))}};
}
const git=(cmd,ref)=>cmd==='rev-parse'?(ref.endsWith('^2')?approved.head:uploadControls):
  cmd==='show'?'null':cmd==='diff'&&ref==='--name-only'?'.github/releases/login-diary-422.json':'';
test('reject stale main, different PR, altered registration controls, failed CI and skipped or replayed jobs',async()=>{
  const check=(h,repo=git)=>authorize(context('promote'),plan('promote'),key=>h[key],repo);
  await check(history());
  for(const mutate of [h=>h['git/ref/heads/main'].object.sha=commit,h=>h['pulls/422'].head.sha=commit,
    h=>h['pulls/422'].merged=false,h=>h['pulls/422'].merge_commit_sha=tree,
    h=>h['actions/runs/'+approved.ci].conclusion='failure',h=>h['actions/runs/101'].display_title='other',
    h=>h['actions/runs/102'].run_attempt=2,h=>h['actions/runs/102'].head_sha=commit,
    h=>h['actions/runs/102/attempts/1/jobs'].jobs[0].conclusion='skipped',
    h=>h['actions/runs/101/attempts/1/jobs'].jobs.pop()]) {
    const h=history();mutate(h);await assert.rejects(check(h));
  }
  await assert.rejects(check(history(),(...args)=>args[1]==='--name-only'?'extra':git(...args)));
});
const runtime={compatibility_date:'2026-07-30',compatibility_flags:['nodejs_compat']};
function fixture(upload=false) {
  function version(id,number,source) {
    return {id,number,annotations:{'workers/commit_sha':source},resources:{
      bindings:[{type:'d1',name:'DB',id:'55555555-5555-4555-8555-555555555555'}],
      script_runtime:runtime,script:{handlers:['fetch'],etag:'fixture-'+number}}};
  }
  const old=version(approved.baseline,314,privateReadsRelease.commit),next=version(uploadedVersion,315,commit);
  const live={id:deployment,strategy:'percentage',versions:[{version_id:old.id,percentage:100}]};
  const latest={id:upload?old.id:next.id},subdomain={previews_enabled:false},writes=[];
  const api=async(path,init)=>{
    if(init) {
      assert.equal(init.method,'POST');
      writes.push(path);
      if(path==='/versions?bindings_inherit=strict') {
        assert.equal(JSON.parse(init.body.get('metadata')).annotations['workers/commit_sha'],commit);
        latest.id=next.id;return next;
      }
      assert.equal(path,'/deployments');
      live.versions=JSON.parse(init.body).versions;
      live.id='33333333-2222-4333-8444-555555555555';
      return live;
    }
    if(path==='')return [{id:'haoduoyu-prod',has_assets:false}];
    if(path==='/deployments?per_page=1')return {deployments:[live]};
    if(path==='/versions?page=1&per_page=1')return {items:[latest]};
    if(path==='/versions/'+old.id)return old;
    if(path==='/versions/'+next.id)return next;
    if(path==='/subdomain')return subdomain;
    if(path==='/script-settings')return {};
    if(path==='/settings')return {...runtime,bindings:old.resources.bindings};
    assert.fail('Unexpected API operation');
  };
  return {api,old,next,live,latest,subdomain,writes};
}
test('one upload, zero writes on verify, only the registered deployment on promote',async()=>{
  const f=fixture(true);
  const result=await diaryStage(f.api,plan('upload'),Buffer.from('fixture'),context('upload'));
  assert.deepEqual(result.registration,lock);
  assert.deepEqual(f.writes,['/versions?bindings_inherit=strict']);
  await assert.rejects(diaryStage(f.api,plan('upload')));
  await diaryStage(f.api,plan('verify'));
  assert.deepEqual(f.writes,['/versions?bindings_inherit=strict']);
  const deployed=await diaryStage(f.api,plan('promote'));
  assert.equal(deployed.status,'deployed');
  await assert.rejects(diaryStage(f.api,plan('promote')));
  assert.deepEqual(f.writes,['/versions?bindings_inherit=strict','/deployments']);
});
test('drift, unexpected flags and uncertain writes stop without a retry',async()=>{
  for(const change of [f=>f.old.number=313,f=>f.next.number=316,f=>f.live.id=uploadedVersion,
    f=>f.live.versions[0].percentage=90,f=>f.next.annotations['workers/commit_sha']=tree,
    f=>f.subdomain.previews_enabled=true,f=>f.latest.id=approved.baseline,f=>f.next.resources.bindings=[]]) {
    const f=fixture();change(f);await assert.rejects(readDiary(f.api,lock));
  }
  for(const name of ['PUBLIC_BUSINESS_MODE','DRIVE_ARCHIVE_PUBLIC_READ','LOGIN_REQUIRED','DRIVE_ARCHIVE_PRIVATE_READ'])
    for(const side of ['old','next']) {
      const f=fixture();f[side].resources.bindings.push({name,type:'plain_text',text:'1'});
      await assert.rejects(readDiary(f.api,lock));
    }
  const f=fixture();let count=0;
  await assert.rejects(diaryStage(async(path,init)=>{
    if(path==='/subdomain'&&++count===2)f.next.resources.script.etag='other';
    return f.api(path,init);
  },plan('promote')));
  assert.deepEqual(f.writes,[]);
  await assert.rejects(diaryStage(async(path,init)=>{
    const value=await f.api(path,init);if(init)throw Error('timeout');return value;
  },plan('promote')));
  assert.deepEqual(f.writes,['/deployments']);
});
test('the dedicated manual workflow never gives production credentials to the preview runner',()=>{
  const yaml=readFileSync(file,'utf8');
  const [preview,release]=yaml.split('\n  release:\n');
  assert.match(preview,/on:\n  workflow_dispatch:/);
  assert.match(preview,/group: haoduoyu-cloudflare-production\n  cancel-in-progress: false/);
  assert.doesNotMatch(preview,/CLOUDFLARE_|secrets\.|environment:/);
  assert.match(release,/needs: preview/);
  assert.match(release,/environment: cloudflare-production/);
  assert.match(release,/needs\.preview\.outputs\.required == 'true'/);
  assert.match(release,/needs\.preview\.outputs\.receipt != ''/);
  assert.ok(release.indexOf('gitleaks')<release.indexOf('secrets.CLOUDFLARE_API_TOKEN'));
  assert.doesNotMatch(yaml,/continue-on-error|wrangler|first-setup|workers\.dev|permissions: write/);
});
