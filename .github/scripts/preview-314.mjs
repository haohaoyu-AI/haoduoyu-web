// Loaded from the reviewed workflow checkout. The cwd is the pinned source tree.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFile,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {buddyChatRelease,privateReadsRelease,receipt314,validateRequest,verifyWorker} from './release-policy.mjs';

// inspectPreview deliberately blocks service workers. Check installation and
// handoff on a loopback CSS document with no application scripts or API calls.
async function checkServiceWorker(browser,origin,shell) {
  const context=await browser.newContext({serviceWorkers:'allow'});
  try {
    const page=await context.newPage();
    await page.goto(origin+'/mobile.css');
    await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js');});
    await page.evaluate(async()=>{
      const worker=(await navigator.serviceWorker.ready).active;
      if(worker.state!=='activated')await new Promise((resolve,reject)=>worker.addEventListener('statechange',()=>{
        if(worker.state==='activated')resolve();
        if(worker.state==='redundant')reject(new Error('Service worker installation failed'));
      }));
    });
    await page.goto(origin+'/mobile.css?__shell='+shell.version);
    assert.equal(await page.evaluate(()=>navigator.serviceWorker.controller?.scriptURL),origin+'/sw.js');
    for(const path of ['/app.js','/mobile.css']) {
      const url=origin+path+'?__shell='+shell.version;
      const [response]=await Promise.all([page.waitForResponse(url),page.evaluate(async url=>{
        const response=await fetch(url);await response.arrayBuffer();
      },url)]);
      assert.equal(response.status(),200);
      assert.ok(response.fromServiceWorker());
      assert.ok((await response.body()).equals(await readFile('public'+path)));
    }
  } finally {await context.close();}
}

export async function verifyShell(entry) {
  const require=createRequire(resolve('package.json'));
  const {Miniflare}=require('miniflare');
  const {chromium}=require('playwright-core');
  const {inspectPreview}=require('./tests/browser-pwa-preview.cjs');
  const runtime=require('./runtime.json');
  const mf=new Miniflare({modules:true,cf:false,scriptPath:entry,modulesRoot:resolve('dist/server'),
    compatibilityDate:runtime.compatibility_date,compatibilityFlags:runtime.compatibility_flags,
    host:'127.0.0.1',port:0,outboundService:()=>new Response(null,{status:403})});
  try {
    const {origin,hostname,protocol}=await mf.ready;
    assert.equal(hostname,'127.0.0.1');
    assert.equal(protocol,'http:');
    const sw=await readFile('public/sw.js','utf8');
    const shell=JSON.parse(/HAODUOYU_SHELL_START \*\/ (.*?) \/\* HAODUOYU_SHELL_END/.exec(sw)[1]);
    for(const {url,sha256} of [...shell.assets,{url:'/sw.js'}]) {
      assert.match(url,/^\/(?:[a-z0-9._-]+)?$/);
      const expected=await readFile(url==='/'?'public/index.html':'public'+url);
      if(url!=='/sw.js')assert.equal(createHash('sha256').update(expected).digest('hex'),sha256);
      const response=await fetch(origin+url,{redirect:'error',signal:AbortSignal.timeout(10000)});
      assert.equal(response.status,200);
      assert.ok(expected.equals(Buffer.from(await response.arrayBuffer())),'Static bytes differ');
    }
    const browser=await chromium.launch({args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    try {
      await inspectPreview(browser,origin);
      await checkServiceWorker(browser,origin,shell);
    } finally {await browser.close();}
  } finally {await mf.dispose();}
}

// #518 / 网站 277：同一套隔离验证。单次上传并切换，没有「已上传版本」，也就没有 314 那张回执；这里不过，发布作业不会开始。
async function verify277(env) {
  validateRequest(env);
  assert.equal(env.GITHUB_JOB,'preview');
  const git=ref=>execFileSync('git',['rev-parse',ref],{encoding:'utf8'}).trim();
  assert.equal(git('HEAD'),buddyChatRelease.commit);
  assert.equal(git('HEAD^{tree}'),buddyChatRelease.tree);
  const entry=resolve('dist/server/index.js');
  verifyWorker(await readFile(entry),env.TARGET_COMMIT);
  await verifyShell(entry);
  verifyWorker(await readFile(entry),env.TARGET_COMMIT);
}

async function verify() {
  if(process.env.TARGET_COMMIT===buddyChatRelease.commit)return verify277(process.env);
  const env=process.env,receipt=receipt314(env);
  assert.equal(env.GITHUB_JOB,'preview');
  const git=ref=>execFileSync('git',['rev-parse',ref],{encoding:'utf8'}).trim();
  assert.equal(git('HEAD'),privateReadsRelease.commit);
  assert.equal(git('HEAD^{tree}'),privateReadsRelease.tree);
  const entry=resolve('dist/server/index.js');
  verifyWorker(await readFile(entry),env.TARGET_COMMIT);
  await verifyShell(entry);
  verifyWorker(await readFile(entry),env.TARGET_COMMIT);
  await appendFile(env.GITHUB_OUTPUT,'receipt314='+receipt+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  verify().catch(()=>{console.error('Isolated preview failed.');process.exitCode=1;});
