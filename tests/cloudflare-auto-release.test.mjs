import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkContext,manualOnlyChanges} from '../.github/scripts/cloudflare-auto-publish.mjs';
import {activeProduction} from '../.github/scripts/cloudflare-publish.mjs';

const yaml=readFileSync(new URL('../.github/workflows/cloudflare-auto-release.yml',import.meta.url),'utf8');

test('auto release only follows a green Foundation CI push on main and shares the production lock',()=>{
  assert.match(yaml,/workflow_run:\n {4}workflows: \['Foundation CI'\]\n {4}types: \[completed\]\n {4}branches: \[main\]/);
  assert.match(yaml,/conclusion == 'success' && github\.event\.workflow_run\.event == 'push'/);
  assert.match(yaml,/group: haoduoyu-cloudflare-production\n {2}cancel-in-progress: false/);
  assert.match(yaml,/environment: cloudflare-production/);
  assert.match(yaml,/uses: \.\/\.github\/actions\/gitleaks/);
  assert.doesNotMatch(yaml,/wrangler (?:deploy|d1)|migrations apply/);
  const ok={GITHUB_REPOSITORY:'haohaoyu-AI/haoduoyu-web',GITHUB_EVENT_NAME:'workflow_run',RUN_EVENT:'push',RUN_BRANCH:'main',
    RUN_CONCLUSION:'success',TARGET_COMMIT:'a'.repeat(40)};
  assert.doesNotThrow(()=>checkContext(ok));
  for(const change of [{RUN_EVENT:'pull_request'},{RUN_BRANCH:'feature'},{RUN_CONCLUSION:'failure'},{GITHUB_REPOSITORY:'fork/web'},
    {GITHUB_EVENT_NAME:'workflow_dispatch'},{TARGET_COMMIT:'main'}])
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
      :path.endsWith('/versions')?{items:[{id}]}:{id,annotations:{'workers/commit_sha':'b'.repeat(40)}};
    return new Response(JSON.stringify({success:true,result}),{headers:{'Content-Type':'application/json'}});
  };
  const live=await activeProduction({accountId:'a'.repeat(32),workerName:'haoduoyu-prod',token:'synthetic-placeholder'},{request});
  assert.deepEqual(live,{versionId:id,latest:id,commit:'b'.repeat(40)});
  assert.deepEqual([...new Set(methods)],['GET']);
});
