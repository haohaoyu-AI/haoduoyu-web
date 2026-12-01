import test from 'node:test';
import assert from 'node:assert/strict';
import {checkReleasePage, readReleaseNavigation, releaseHtml} from '../scripts/check-release-page.mjs';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';

const sha = data => createHash('sha256').update(data).digest('hex');
const expected = {html:sha('html'),css:sha('css'),js:sha('js'),marker:sha('marker')};
const url='https://example.test/';
function run(sequence, inspect) {
  const visits = [];
  const check = () => checkReleasePage({url,expected,cutoverAt:new Date().toISOString(),sleep:async()=>{},
    navigate:async visit=>{
      visit.marker=expected.marker;
      for (const key of ['html','css','js']) visit.assets[key]={sha256:expected[key],shell:expected.marker};
      if (!sequence.shift()) visit.assets.js.sha256=sha('old');
    },inspect,record:visit=>{visits[visit.attempt-1]=structuredClone(visit);}});
  return {check,visits};
}
test('checks baseline on mixed bytes, then retries on a fresh matching navigation',async()=>{
  let checks=0;const {check,visits}=run([false,true],async visit=>{checks++;return visit.matched?[]:['segment'];});
  assert.equal(await check(),'passed');assert.equal(checks,2);
  assert.deepEqual(visits.map(v=>v.verdict),['version-pending','passed']);
});
test('mixed bytes alone never order a rollback even after all three retries',async()=>{
  const {check,visits}=run([],async()=>['transition']);assert.equal(await check(),'unconfirmed');assert.equal(visits.length,4);
});
test('a transient missing effect can recover on verified bytes',async()=>{
  const {check,visits}=run([true,true],async visit=>visit.attempt===1?['segment']:[]);
  assert.equal(await check(),'passed');assert.equal(visits.length,2);
});
test('persistent failure on matching bytes is reported with final digests',async()=>{
  const {check,visits}=run([true,true,true,true],async()=>['segment']);
  await assert.rejects(check(),/verified release/);assert.equal(visits.length,4);
  assert.equal(visits.at(-1).assets.js.sha256,expected.js);
});
test('functional regressions stop immediately even with mixed assets',async()=>{
  const {check,visits}=run([false,true],async()=>{throw new Error('Navigation broken');});
  await assert.rejects(check(),/Navigation broken/);assert.equal(visits.length,1);assert.equal(visits[0].verdict,'regression');
});
test('digests come from the three actual main-frame responses, also for an HTTP error',async()=>{
  const page=new EventEmitter(), frame={};page.mainFrame=()=>frame;
  page.evaluate=async()=>expected.marker;
  page.goto=async()=>{
    let doc;
    for(const [key,path] of [['html',''],['js','app.js'],['css','mobile.css']]){
      const response={url:()=>url+path,status:()=>key==='css'?404:200,fromServiceWorker:()=>false,
        request:()=>({frame:()=>frame,isNavigationRequest:()=>key==='html'}),body:async()=>Buffer.from(key)};
      if(key==='html')doc=response;page.emit('response',response);
    }return doc;
  };
  const report={assets:{}};await assert.rejects(readReleaseNavigation(page,url,report,1000),/css/);
  for(const key of ['html','js','css'])assert.equal(report.assets[key].sha256,expected[key]);
});
test('the HTML digest ignores only the Cloudflare analytics tag injected at the edge',async()=>{
  const source='<!doctype html><body><main></main>\r  </body>\r</html>\r';
  const served=source.replace('</body>','<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/v8c78df7c" integrity="sha512-x" data-cf-beacon=\'{"token":"t"}\' crossorigin="anonymous"></script>\n</body>');
  assert.equal(releaseHtml(Buffer.from(served)).toString(),source);
  const other=source.replace('</body>','<script src="/other.js"></script></body>');
  assert.equal(releaseHtml(Buffer.from(other)).toString(),other);
  const page=new EventEmitter(), frame={};page.mainFrame=()=>frame;page.evaluate=async()=>expected.marker;
  page.goto=async()=>{let doc;
    for(const [key,path,body] of [['html','',served],['js','app.js','js'],['css','mobile.css','css']]){
      const response={url:()=>url+path,status:()=>200,fromServiceWorker:()=>false,
        request:()=>({frame:()=>frame,isNavigationRequest:()=>key==='html'}),body:async()=>Buffer.from(body)};
      if(key==='html')doc=response;page.emit('response',response);
    }return doc;};
  const report={assets:{}};await readReleaseNavigation(page,url,report,1000);
  assert.equal(report.assets.html.sha256,sha(source));assert.equal(report.assets.html.rawSha256,sha(served));
  assert.equal(report.assets.js.sha256,expected.js);assert.equal(report.assets.js.rawSha256,expected.js);
});
