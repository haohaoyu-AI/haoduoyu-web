// Only the trusted manual job calls main. Never pass Access credentials to Chromium.
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const repository = 'haohaoyu-AI/haoduoyu-web';
const workflow = repository+'/.github/workflows/cloudflare-manual-release.yml@refs/heads/main';
const reject = () => new Error('Protected preview rejected.');
function check(ok) { if (!ok) throw reject(); }

function authorization(env) {
  check(env.GITHUB_REPOSITORY===repository && env.GITHUB_WORKFLOW_REF===workflow &&
    env.GITHUB_REF==='refs/heads/main' && env.GITHUB_EVENT_NAME==='workflow_dispatch' &&
    env.GITHUB_RUN_ATTEMPT==='1' && env.GITHUB_JOB==='preview314' && env.RUNNER_DEBUG!=='1' &&
    env.NODE_TLS_REJECT_UNAUTHORIZED!=='0' && !env.DEBUG && !env.PWDEBUG && !env.NODE_DEBUG);
  const {PWA_314_ORIGIN:origin,PWA_314_ID:id,PWA_314_SECRET:secret}=env;
  check(/^https:\/\/1918ef86-haoduoyu-prod\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(origin) &&
    createHash('sha256').update(origin).digest('hex')===env.PWA_314_ORIGIN_SHA256);
  check([id,secret].every(value=>typeof value==='string' && /^[a-zA-Z0-9._-]{16,256}$/.test(value)));
  check([env.PWA_314_ISSUED,env.PWA_314_EXPIRES].every(value=>/^\d{10}$/.test(value)));
  const start=Number(env.PWA_314_ISSUED), end=Number(env.PWA_314_EXPIRES);
  function valid() {
    const now=Date.now()/1000;
    check(start<=now && now+10<end && end-start<=3600);
  }
  valid();
  // Only canonical, fixed requests from the reviewed checkout. Never derive a URL from page input.
  const html=readFileSync('public/index.html','utf8');
  const shell=/name="haoduoyu-shell-version" content="([a-f0-9]{64})"/.exec(html)[1];
  const pending=new Map([[origin+'/?page=todos','index.html']]);
  for (const name of ['skin-init.js','tokens.css','style.css','memos.css','glass.css','workbench.css',
    'mobile.css','sw-update.css','offline.css','review.css','app.js','manifest.webmanifest','favicon.svg']) {
    const query=name==='favicon.svg'?'?v=sketch1-20261217&':'?';
    pending.set(origin+'/'+name+query+'__shell='+shell,name);
  }
  const types={html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml',webmanifest:'application/manifest+json'};
  async function fetchOnce(route,expected) {
    const req=route.request(), name=pending.get(expected);
    check(name && req.url()===expected && req.method()==='GET' && !req.postDataBuffer() && !req.redirectedFrom());
    pending.delete(expected);
    valid();
    let response;
    try {
      // No copied request headers, cookies, redirect handling, retries, tracing or response passthrough.
      response=await route.fetch({url:expected,method:'GET',maxRedirects:0,maxRetries:0,timeout:10000,
        headers:{'CF-Access-Client-Id':id,'CF-Access-Client-Secret':secret,cookie:''}});
      check(response.status()===200 && response.url()===expected);
      const type=types[name.split('.').pop()];
      check(response.headers()['content-type']?.split(';')[0]===type);
      const body=await response.body();
      check(body.equals(readFileSync('public/'+name)));
      return {body,contentType:type+'; charset=utf-8'};
    } catch { throw reject(); }
    finally { if (response) await response.dispose().catch(()=>{}); }
  }
  return {origin,urls:[...pending.keys()],fetchOnce};
}

// route.fetch shares its context's cookie jar. Never execute candidate code here or reuse this jar.
async function collect(browser,auth) {
  const context=await browser.newContext({javaScriptEnabled:false,serviceWorkers:'block',acceptDownloads:false});
  const assets=new Map();
  try {
    const page=await context.newPage();
    let expected;
    await context.route('**/*',async route=>{
      try {
        const asset=await auth.fetchOnce(route,expected);
        await context.clearCookies();
        assets.set(expected,asset);
        await route.fulfill({contentType:'text/plain',body:''});
      } catch { await route.abort().catch(()=>{}); }
    });
    for (expected of auth.urls) {
      await page.goto(expected,{timeout:15000});
      check(assets.has(expected));
    }
    return assets;
  } finally { await context.close(); }
}

async function main() {
  const auth=authorization(process.env);
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('PWA_314_') || /^(DEBUG|PWDEBUG|NODE_DEBUG|PW_.*)$/.test(key)) delete process.env[key];
  }
  const {chromium}=require('playwright-core');
  const {inspectPreview}=require('./browser-pwa-preview.cjs');
  // Chromium only handles intercepted routes. The runner-side fetch uses the approved HTTPS origin.
  const browser=await chromium.launch({env:{PATH:process.env.PATH,HOME:process.env.HOME},
    args:['--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const assets=await collect(browser,auth);
    await inspectPreview(browser,auth.origin,assets);
  } finally { await browser.close(); }
}
module.exports={authorization,collect};
if (require.main===module) main().catch(()=>{console.error('Protected preview failed.');process.exitCode=1;});
