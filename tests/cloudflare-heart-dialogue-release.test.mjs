import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {heartDialogueRelease as release,repository,validateRequest,verifyEligibility,
  verifyWorker,requireHeartDialoguePreview} from '../.github/scripts/release-policy.mjs';

const allow={GITHUB_REPOSITORY:repository,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
  TARGET_COMMIT:release.commit,EXPECTED_CURRENT_VERSION:release.baseline,LOCAL_UPLOAD_STOPPED:'true'};
const validRun={id:release.ci,head_sha:release.commit,status:'completed',conclusion:'success',
  path:'.github/workflows/ci.yml',event:'pull_request',repository:{full_name:repository},
  pull_requests:[{number:460,head:{sha:release.commit},base:{ref:'main'}}]};
const readRemote=(changes={},tree=release.tree)=>async url=>Response.json(url.includes('/actions/runs/')?
  {...validRun,...changes}:{sha:release.commit,tree:{sha:tree}});

test('manual heart-dialogue registration retains baseline, approval, upload-once and preview fences',()=>{
  assert.equal(validateRequest(allow),release);
  assert.throws(()=>validateRequest({...allow,GITHUB_REF:'refs/heads/feature'}));
  assert.throws(()=>validateRequest({...allow,LOCAL_UPLOAD_STOPPED:'false'}));
  assert.throws(()=>validateRequest({...allow,EXPECTED_CURRENT_VERSION:'12345678-1234-1234-1234-123456789abc'}));
  assert.throws(()=>validateRequest({...allow,UPLOADED_VERSION:'12345678-1234-1234-1234-123456789abc'}));
  assert.doesNotThrow(()=>requireHeartDialoguePreview({...allow,GITHUB_JOB:'release',PREVIEW_REQUIRED:'true'}));
  assert.throws(()=>requireHeartDialoguePreview({...allow,GITHUB_JOB:'release',PREVIEW_REQUIRED:'false'}));
  assert.throws(()=>requireHeartDialoguePreview({...allow,GITHUB_JOB:'preview',PREVIEW_REQUIRED:'true'}));
  assert.throws(()=>verifyWorker(Buffer.from('not the exact Worker'),release.commit));
});

test('heart-dialogue requires the exact successful PR Foundation CI, source tree and PR binding',async()=>{
  assert.equal(await verifyEligibility(release.commit,{request:readRemote()}),release);
  await assert.rejects(verifyEligibility(release.commit,{request:readRemote({},'0'.repeat(40))}),/source commit and tree/);
  for(const changes of [{status:'in_progress'},{conclusion:'failure'},{id:999},
    {head_sha:'0'.repeat(40)},{event:'push'},{pull_requests:[]},{path:'other.yml'},
    {repository:{full_name:'another/repo'}}])
    await assert.rejects(verifyEligibility(release.commit,{request:readRemote(changes)}),/exact Foundation CI/);
});

test('manual workflow requires accepted main ancestry, candidate preview and verified artifact before production',async()=>{
  const text=await readFile(new URL('../.github/workflows/cloudflare-manual-release.yml',import.meta.url),'utf8');
  const mark=text.indexOf('# PR #460 must already be accepted into main');
  const gate=text.slice(mark,text.indexOf('# Reject an unregistered #427 pair'));
  assert.match(gate,/git merge-base --is-ancestor "\$TARGET_COMMIT" "\$GITHUB_SHA"/);
  assert.match(gate,/required=true/);
  assert.match(text,/PREPARE_PREVIEW_ONLY:.*inputs.uploaded_version == ''/);
  assert.match(text,/node \.github\/scripts\/release-policy\.mjs artifact/);
  assert.match(text,/environment: cloudflare-production/);
});
