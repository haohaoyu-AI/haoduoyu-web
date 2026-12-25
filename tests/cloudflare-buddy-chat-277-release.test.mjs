// #518 / 网站 277 的手动发布登记：只认这一个提交、这一份字节、从 #527 发布的 276 切过去。不碰网络和生产。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buddyChatRelease as pin,receipt314,repository,requireReceipt314,validateRequest,verifyEligibility,verifyWorker} from '../.github/scripts/release-policy.mjs';

const env=(more={})=>({GITHUB_REPOSITORY:repository,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
  TARGET_COMMIT:pin.commit,LOCAL_UPLOAD_STOPPED:'true',EXPECTED_CURRENT_VERSION:pin.baseline,UPLOADED_VERSION:'',...more});
const workflow=readFileSync('.github/workflows/cloudflare-manual-release.yml','utf8');

test('277 只能从登记的 276、在主线上手动发，不收别的版本号、别的树和别的字节',async()=>{
  assert.equal(validateRequest(env()),pin);
  for(const more of [{EXPECTED_CURRENT_VERSION:'75e6b3c1-37d0-42a0-9fce-5dc2a1c12762'},{EXPECTED_CURRENT_VERSION:''},{UPLOADED_VERSION:pin.baseline},
    {LOCAL_UPLOAD_STOPPED:'false'},{GITHUB_REF:'refs/heads/other'},{GITHUB_EVENT_NAME:'push'},{TARGET_COMMIT:'a'.repeat(40)}])
    assert.throws(()=>validateRequest(env(more)));
  const source={sha:pin.commit,tree:{sha:pin.tree}};
  assert.equal(await verifyEligibility(pin.commit,{request:async()=>Response.json(source)}),pin);
  await assert.rejects(verifyEligibility(pin.commit,{request:async()=>Response.json({...source,tree:{sha:'0'.repeat(40)}})}));
  assert.throws(()=>verifyWorker(Buffer.alloc(pin.bytes),pin.commit));
  assert.doesNotThrow(()=>requireReceipt314(env()));assert.throws(()=>receipt314(env()));   // 314 那张单次回执和这次无关
});

test('发布前必须先过隔离的真浏览器验证，验证环境没有生产凭据',t=>{
  const [preview,release]=workflow.split('\n  preview:\n')[1].split('\n  release:\n');
  assert.match(release,/needs: preview/);assert.doesNotMatch(preview.split('Check preview configuration')[0],/secrets\.|environment:|continue-on-error/);
  const script=preview.split('      - name: Identify the accepted candidate\n')[1].split('        run: |\n')[1].split('\n      - ')[0].replace(/^ {10}/gm,'');
  const dir=mkdtempSync(join(tmpdir(),'release-277-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const pick=(more={})=>{
    const out=join(dir,'out');writeFileSync(out,'');
    const run=spawnSync('bash',['-eo','pipefail','-c',script],{encoding:'utf8',env:{...process.env,HOME:dir,GITHUB_WORKSPACE:process.cwd(),GITHUB_OUTPUT:out,
      GITHUB_REF:'refs/heads/main',TARGET_COMMIT:pin.commit,EXPECTED_BASE:pin.baseline,CANDIDATE:'',...more}});
    return [run.status,readFileSync(out,'utf8')];
  };
  assert.deepEqual(pick(),[0,'required=false\nisolated=true\n']);
  for(const more of [{EXPECTED_BASE:'75e6b3c1-37d0-42a0-9fce-5dc2a1c12762'},{CANDIDATE:pin.baseline},{GITHUB_REF:'refs/heads/other'}]) {
    const [status,out]=pick(more);assert.notEqual(status,0);assert.equal(out,'');
  }
  assert.ok(workflow.split('        options:\n')[1].split('      run_regression_tests:')[0].includes('          - '+pin.commit+'\n'));
});
