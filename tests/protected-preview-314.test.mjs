import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {authorization} from './protected-preview-314.cjs';
import {validateRequest,repository} from '../.github/scripts/release-policy.mjs';

const origin='https://1918ef86-haoduoyu-prod.synthetic-only.workers.dev';
const digest=value=>createHash('sha256').update(value).digest('hex');
const now=Math.floor(Date.now()/1000);
const env={GITHUB_REPOSITORY:repository,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_JOB:'preview314',GITHUB_RUN_ATTEMPT:'1',
  GITHUB_WORKFLOW_REF:repository+'/.github/workflows/cloudflare-manual-release.yml@refs/heads/main',
  PWA_314_ORIGIN:origin,PWA_314_ORIGIN_SHA256:digest(origin),
  PWA_314_ID:'synthetic-only-id.access',PWA_314_SECRET:'synthetic-only-value',
  PWA_314_ISSUED:String(now-10),PWA_314_EXPIRES:String(now+600)};
const url=origin+'/?page=todos';
const request={url:()=>url,method:()=>'GET',postDataBuffer:()=>null,redirectedFrom:()=>null};
const response={status:()=>200,url:()=>url,headers:()=>({'content-type':'text/html','set-cookie':'discard','x-test':'discard'}),
  body:async()=>readFileSync('public/index.html'),dispose:async()=>{}};

test('only the exact trusted job, approved origin digest and short validity window are accepted',()=>{
  for (const field of Object.keys(env)) assert.throws(()=>authorization({...env,[field]:''}));
  for (const [key,value] of Object.entries({GITHUB_EVENT_NAME:'pull_request',GITHUB_REF:'refs/heads/topic',
    GITHUB_REPOSITORY:'fork/web',GITHUB_WORKFLOW_REF:'other',GITHUB_JOB:'release',GITHUB_RUN_ATTEMPT:'2',
    NODE_TLS_REJECT_UNAUTHORIZED:'0',RUNNER_DEBUG:'1',DEBUG:'pw:*',PWA_314_ORIGIN:origin.replace('synthetic-only','another'),PWA_314_ID:'a'.repeat(20)+'\r\n',
    PWA_314_SECRET:'x'.repeat(257),PWA_314_ISSUED:String(now+40),PWA_314_EXPIRES:String(now-1)}))
    assert.throws(()=>authorization({...env,[key]:value}));
  assert.throws(()=>authorization({...env,PWA_314_ISSUED:String(now-3500)}));
  for (const value of [origin+'/',origin+'?q',origin+':443',origin+'.invalid',origin+'@evil.invalid',
    origin.replace('1918ef86','75e6b3c1'),origin.replace('https','http'),origin.replace('synthetic-only','a.b')])
    assert.throws(()=>authorization({...env,PWA_314_ORIGIN:value,PWA_314_ORIGIN_SHA256:digest(value)}));
});

test('fixed static GETs only, exact request and response, no forwarded headers, replays or dynamic URLs',async()=>{
  const auth=authorization(env);
  let count=0, options;
  const route={request:()=>request,fetch:async input=>{count++;options=input;return response;}};
  for (const target of [url+'&x=1',url+'#x',origin+'/api/v1/auth/me',origin+'/app.js',origin+'/app.js?__shell=wrong',
    origin+'/a/../?page=todos',origin+'/%2f',origin+'/sw.js','https://example.invalid/?page=todos']) {
    const other={...route,request:()=>({...request,url:()=>target})};
    await assert.rejects(auth.fetchOnce(other,target));
    await assert.rejects(auth.fetchOnce(other,url));
  }
  for (const override of [{method:()=>'POST'},{postDataBuffer:()=>Buffer.from('x')},{redirectedFrom:()=>request}])
    await assert.rejects(auth.fetchOnce({...route,request:()=>({...request,...override})},url));
  assert.equal(count,0);
  const asset=await auth.fetchOnce(route,url);
  assert.deepEqual(asset,{contentType:'text/html; charset=utf-8',body:await response.body()});
  assert.deepEqual(options,{url,method:'GET',maxRedirects:0,maxRetries:0,timeout:10000,
    headers:{'CF-Access-Client-Id':env.PWA_314_ID,'CF-Access-Client-Secret':env.PWA_314_SECRET,cookie:''}});
  await assert.rejects(auth.fetchOnce(route,url));
  assert.equal(count,1);
});

test('redirects, errors, reflected secrets, login pages and changed bytes fail without leaking diagnostics',async()=>{
  for (const change of [{status:()=>301},{status:()=>307},{status:()=>401},{status:()=>502},
    {url:()=>origin+'/'},{headers:()=>({'content-type':'text/plain'})},{body:async()=>Buffer.from('login')},
    {body:async()=>{throw new Error(env.PWA_314_SECRET);}}]) {
    let calls=0;
    const auth=authorization(env);
    const route={request:()=>request,fetch:async()=>{calls++;return {...response,...change};}};
    await assert.rejects(auth.fetchOnce(route,url),{message:'Protected preview rejected.'});
    await assert.rejects(auth.fetchOnce(route,url));
    assert.equal(calls,1);
  }
});

test('314 remains restricted to the exact source, tree, baseline, uploaded version, size and digest',()=>{
  const input={...env,TARGET_COMMIT:'0a2e60a0f73be1ad6729390d4c63667a5efe67eb',LOCAL_UPLOAD_STOPPED:'true',
    EXPECTED_CURRENT_VERSION:'75e6b3c1-37d0-42a0-9fce-5dc2a1c12762',UPLOADED_VERSION:'1918ef86-02df-47e0-a91b-1432d09f58fd'};
  const release=validateRequest(input);
  assert.equal(release.commit,input.TARGET_COMMIT);
  assert.equal(release.tree,'9fef78394bad8759f931402f5a509548a352ff67');
  assert.equal(release.baseline,input.EXPECTED_CURRENT_VERSION);
  assert.equal(release.uploadedVersion,input.UPLOADED_VERSION);
  assert.equal(release.bytes,4585173);
  assert.equal(release.sha256,'10e2ce694f97ff42b2c5b80cc6c50e605273d5b42b4d7e92a7e4abe2e9e8b6f6');
  for(const key of ['UPLOADED_VERSION','EXPECTED_CURRENT_VERSION','LOCAL_UPLOAD_STOPPED','TARGET_COMMIT'])
    assert.throws(()=>validateRequest({...input,[key]:''}));
});
