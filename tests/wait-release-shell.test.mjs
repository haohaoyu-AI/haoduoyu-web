import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForReleaseShell} from '../scripts/wait-release-shell.mjs';

const expected='a'.repeat(64), previous='b'.repeat(64), url='https://example.test/';
function fixture(t, markers, response={}) {
  const start=Date.now(); let clock=start;
  t.mock.method(Date,'now',()=>clock);
  const network={status:()=>200,fromServiceWorker:()=>false,url:()=>url,...response};
  const page={goto:async()=>network,evaluate:async()=>markers.shift(),waitForTimeout:async ms=>{clock+=ms;}};
  const samples=[];
  return {samples,run:(timeoutMs=180_000)=>waitForReleaseShell(page,url,{expected,previous,cutoverAt:new Date(start).toISOString(),timeoutMs,onSample:s=>samples.push(s)})};
}
test('uses the matching navigation after old shell samples',async t=>{
  const f=fixture(t,[previous,previous,expected]);assert.equal((await f.run()).status(),200);
  assert.deepEqual(f.samples.map(s=>s.marker),[previous,previous,expected]);
});
test('only waits up to the configured deployment deadline',async t=>{
  const f=fixture(t,[previous,previous,expected]);await assert.rejects(f.run(5500),/deadline/);
  assert.deepEqual(f.samples.map(s=>s.marker),[previous,previous]);
});
test('fails immediately on an unknown shell',async t=>{
  const f=fixture(t,['c'.repeat(64),expected]);await assert.rejects(f.run(),/Unknown/);assert.equal(f.samples.length,1);
});
test('rejects offline responses',async t=>{
  const f=fixture(t,[expected],{fromServiceWorker:()=>true});await assert.rejects(f.run(),/network/);assert.equal(f.samples.length,0);
});
