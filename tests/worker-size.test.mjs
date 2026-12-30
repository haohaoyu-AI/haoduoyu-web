import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {checkWorkerSize,gzipLimit,lowRoom,rawLimit,sizeReport} from '../scripts/check-worker-size.mjs';
import {workerBuildOptions} from '../scripts/worker-build.mjs';
import {assets} from '../src/assets.generated.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const built=join(root,'dist/server/index.js');

test('the pull request check uses the same byte limit as both release paths',async()=>{
  assert.equal(rawLimit,10485760);
  for(const [file,name] of [['.github/scripts/cloudflare-publish.mjs','config.workerBytes'],['scripts/deploy-review.mjs','bytes']]) {
    const source=await readFile(join(root,file),'utf8');
    assert.ok(source.includes(name+'.length<=10*1024*1024'),file+' limit changed; update the pull request check too');
  }
  const workflow=await readFile(join(root,'.github/workflows/ci.yml'),'utf8');
  assert.match(workflow,/npm run build\n\s+- name: [^\n]+\n\s+if: matrix\.part == 1\n\s+run: npm run check:worker-size\n/);
});

test('the limits are inclusive, either one fails the check, and little room only warns',()=>{
  assert.equal(sizeReport(rawLimit,gzipLimit).ok,true);
  assert.equal(sizeReport(rawLimit+1,1).ok,false);
  assert.equal(sizeReport(1,gzipLimit+1).ok,false);
  assert.equal(sizeReport(0,0).ok,false);
  assert.equal(sizeReport(rawLimit-lowRoom,1).low,false);
  assert.equal(sizeReport(rawLimit-lowRoom+1,1).low,true);
  assert.match(sizeReport(10489915,1).lines[0],/10,489,915.*超出 4,155/);
});

test('the command prints both sizes and exits non-zero for an oversized Worker',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'worker-size-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const big=join(dir,'index.js');await writeFile(big,Buffer.alloc(rawLimit+1,32));
  const run=file=>spawnSync(process.execPath,[join(root,'scripts/check-worker-size.mjs'),file],
    {encoding:'utf8',env:{...process.env,GITHUB_STEP_SUMMARY:''}});
  const bad=run(big),good=run(built);
  assert.equal(bad.status,1);assert.match(bad.stdout,/超出 1/);assert.match(bad.stderr,/::error::/);
  assert.equal(good.status,0,good.stdout+good.stderr);
  assert.match(good.stdout,/未压缩：[\d,]+ 字节/);assert.match(good.stdout,/gzip）：[\d,]+ 字节/);
  assert.equal((await checkWorkerSize(built)).ok,true);
});

test('the built Worker is exactly the shared bundle and compacting it keeps every served byte',async()=>{
  const result=await build({...workerBuildOptions(root,built),write:false,logLevel:'silent'});
  assert.deepEqual(Buffer.from(result.outputFiles[0].contents),await readFile(built));
  const worker=(await import('../dist/server/index.js')).default;
  const packed=JSON.parse(await readFile(join(root,'reading/site-assets.json'),'utf8')).files;
  for(const [name,asset] of Object.entries(assets)) {
    const response=await worker.fetch(new Request('http://localhost'+(name==='index.html'?'/':'/'+name)),{});
    assert.equal(response.status,200,name);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(asset.content,asset.encoding||'utf8'),name);
  }
  for(const [name,[source]] of Object.entries(packed)) {
    const response=await worker.fetch(new Request('http://localhost/reading/'+name),{});
    assert.equal(response.status,200,name);
    const encoding=/\.(?:bcmap|ttf|pfb|icc|jpg|png|webp)$/i.test(name)?'base64':'utf8';
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(source,encoding),'reading/'+name);
  }
});
