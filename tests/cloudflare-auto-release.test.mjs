import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkContext,manualOnlyChanges,receipt361,confirm361} from '../.github/scripts/cloudflare-auto-publish.mjs';
import {activeProduction} from '../.github/scripts/cloudflare-publish.mjs';

const yaml=readFileSync(new URL('../.github/workflows/cloudflare-auto-release.yml',import.meta.url),'utf8');

test('auto release runs on a push to main, only for a merged PR whose Foundation CI passed, under the production lock',()=>{
  assert.match(yaml,/on:\n {2}push:\n {4}branches: \[main\]/);
  assert.match(yaml,/commits\/\$TARGET_COMMIT\/pulls/);
  assert.match(yaml,/event=pull_request/);assert.match(yaml,/select\(\.name=="Foundation CI"\)/);
  assert.match(yaml,/group: haoduoyu-cloudflare-production\n {2}cancel-in-progress: false/);
  assert.match(yaml,/environment: cloudflare-production/);
  assert.match(yaml,/uses: \.\/\.github\/actions\/gitleaks/);
  assert.doesNotMatch(yaml,/wrangler (?:deploy|d1)|migrations apply/);
  const ok={GITHUB_REPOSITORY:'haohaoyu-AI/haoduoyu-web',GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/main',TARGET_COMMIT:'a'.repeat(40)};
  assert.doesNotThrow(()=>checkContext(ok));
  for(const change of [{GITHUB_REF:'refs/heads/feature'},{GITHUB_REPOSITORY:'fork/web'},{GITHUB_EVENT_NAME:'workflow_dispatch'},{TARGET_COMMIT:'main'}])
    assert.throws(()=>checkContext({...ok,...change}));
});

test('schema migrations and Worker configuration are left to the manual release',()=>{
  assert.deepEqual(manualOnlyChanges(['src/worker.mjs','public/app.js','drizzle/0042_new.sql','wrangler.toml','docs/x.md']),
    ['drizzle/0042_new.sql','wrangler.toml']);
  assert.deepEqual(manualOnlyChanges(['web/pages/todos.mjs']),[]);
});

test('reading the live version is read-only and returns the annotated commit',async()=>{
  const id='11111111-2222-4333-8444-555555555555',methods=[];
  const request=async(url,init={})=>{
    methods.push(init.method||'GET');
    const path=new URL(url).pathname;
    const result=path.endsWith('/deployments')?{deployments:[{id:'99999999-2222-4333-8444-555555555555',strategy:'percentage',versions:[{version_id:id,percentage:100}]}]}
      :path.endsWith('/versions')?{items:[{id}]}:{id,resources:{bindings:[{name:'AI_KEYS_ENCRYPTION_SECRET',type:'secret_text'}]},annotations:{'workers/commit_sha':'b'.repeat(40)}};
    return new Response(JSON.stringify({success:true,result}),{headers:{'Content-Type':'application/json'}});
  };
  const live=await activeProduction({accountId:'a'.repeat(32),workerName:'haoduoyu-prod',token:'synthetic-placeholder'},{request});
  assert.deepEqual(live,{versionId:id,latest:id,hasEncryptionSecret:true,commit:'b'.repeat(40)});
  assert.deepEqual([...new Set(methods)],['GET']);
});

test('361 只接续 #604 已上传的原件，要求基线、文件、版本、产物和只读核验全部一致',async()=>{
  const p=receipt361,live={versionId:p.current,latest:p.uploaded,commit:p.base};
  const request={target:{workerName:'haoduoyu-prod'},live,parent:p.commit,bytes:p.bytes,digest:p.digest,
    files:['.github/scripts/cloudflare-auto-publish.mjs','tests/cloudflare-auto-release.test.mjs']};
  const proof={status:'diagnosed',code:'CANDIDATE_VERIFIED',current:{active_version_id:p.current,latest_version_id:p.uploaded},
    candidate:{version_id:p.uploaded,commit:p.commit}};
  let reads=0;
  const inspect=async opts=>{
    assert.deepEqual(opts,{workerName:'haoduoyu-prod',expectedCurrentVersion:p.current,
      sourceReferenceVersion:p.uploaded,expectedSourceCommit:p.commit});
    reads++;return proof;
  };
  for(const change of [{parent:'other'},{live:{...live,versionId:'other'}},{live:{...live,commit:'other'}},
    {live:{...live,latest:'other'}},{files:[...request.files,'src/worker.mjs']},{files:['other',request.files[1]]},
    {bytes:p.bytes+1},{digest:'0'.repeat(64)}])await assert.rejects(confirm361({...request,...change},inspect));
  assert.equal(reads,0);
  for(const change of [{status:'blocked'},{code:'API_HTTP_404'},{candidate:null},{candidate:{...proof.candidate,commit:'other'}},
    {candidate:{...proof.candidate,version_id:'other'}},{current:{...proof.current,active_version_id:'other'}},
    {current:{...proof.current,latest_version_id:'other'}}])
    await assert.rejects(confirm361(request,async()=>({...proof,...change})),/Could not verify/);
  assert.deepEqual(await confirm361(request,inspect),{expectedCurrentVersion:p.current,uploadedVersionId:p.uploaded,
    targetCommit:p.commit,expectedWorkerSha256:p.digest,expectedWorkerBytes:p.bytes});
  assert.equal(reads,1);
});
