// Exercise actual released shells and their unmodified service workers on one isolated origin.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createServer} = require('node:http');
const {readFileSync} = require('node:fs');
const {chromium, devices} = require('playwright-core');
function shell(ref) {
  const read = name => ref ? execFileSync('git',['show',ref+':public/'+name],{maxBuffer:4*1024*1024}) : readFileSync('public/'+name);
  const worker = read('sw.js');
  const config = JSON.parse(/HAODUOYU_SHELL_START \*\/ (.*?) \/\* HAODUOYU_SHELL_END/.exec(worker.toString())[1]);
  const assets = new Map(config.assets.map(({url}) => [url,read(url==='/'?'index.html':url.slice(1))]));
  assets.set('/sw.js',worker);
  return {config,assets};
}
const mime = {js:'application/javascript',css:'text/css',svg:'image/svg+xml',webmanifest:'application/manifest+json'};
async function waitForWorker(page, observe, arg) {
  const deadline = Date.now()+30000;
  while (!await page.evaluate(observe,arg)) {
    if (Date.now()>deadline) throw new Error('Timed out waiting for shell activation');
    await page.waitForTimeout(100);
  }
}
const {appendFileSync}=require('node:fs');
const {response}=require('./browser-pwa-outbox.cjs');
const old = shell('62db84b66f4d9af6e857c3c3e484c4904a1ce7c0');
const base = shell('a19b3fb6cca98fb368271b95500eac9652245069');
const installed = readFileSync('Settings.cs','utf8').split('const string SettingsScript="""')[1].split('""";')[0];
let current=old,chat=true;
const server = createServer((req,res)=>{
  res.setHeader('Cache-Control','no-store');
  const path=new URL(req.url,'http://localhost').pathname;
  if(req.method!=='GET')return res.writeHead(405).end();
  if(current.assets.has(path)){
    res.setHeader('Content-Type',path==='/'?'text/html':mime[path.split('.').pop()]);
    return res.end(current.assets.get(path));
  }
  if(/^\/buddy-[a-z-]+1.webp$/.test(path))return res.writeHead(200,{'Content-Type':'image/webp'}).end(readFileSync('public'+path));
  if(!path.startsWith('/api/v1/'))return res.writeHead(404).end();
  let data=response(path,req);
  if(path.endsWith('/auth/me'))data.publicBusiness=true;
  if(path.endsWith('/buddy'))data={chat,tasks:[],now:new Date().toISOString()};
  if(path.endsWith('/auth/ayah-devices'))data={state:'none',devices:[]};
  if(path.endsWith('/auth/buddy-chat-devices'))data={state:'allowed',grant:'demo',devices:[{id:'self',allowed_at:'2026-12-20T04:00:00Z',label:'合成设备',current:true}]};
  if(path.endsWith('/buddy/chat')){
    const history=who=>({epoch:0,messages:Array.from({length:34},(_,n)=>({id:who+n,role:n%2?'buddy':'me',state:'done',
      text:n===33?'最新一条合成回复 · 34':(n%2?'示例回复 · ':'测试消息 · ')+(n+1),at:new Date(Date.now()-(33-n)*10000).toISOString()}))});
    data={device:'allowed',grant:'demo',chats:{aya:history('aya'),erha:history('erha')},desk:{on:{aya:'all',erha:'all'}},can:{aya:'',erha:''}};
  }
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({data}));
});
const errors=[];
async function readStaticRelease() {
  const live=process.env.PUBLISHED==='yes';
  const {releaseHtml}=await import('../scripts/check-release-page.mjs');
  const digest=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
  const read=async path=>{
    const response=await fetch('https://haoduoyu.xyz'+path,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(20000),headers:{'Cache-Control':'no-cache'}});
    assert.equal(response.status,200,path);
    return Buffer.from(await response.arrayBuffer());
  };
  const report={live,source:'89ace75152534afc90ca2b3658c7256178cd6932',version:candidate.config.version,assets:{}};
  if(live){
    const tree=ref=>execFileSync('git',['rev-parse',ref+'^{tree}'],{encoding:'utf8'}).trim();
    assert.equal(tree('origin/main'),tree(report.source));
    const health=JSON.parse(await read('/health'));
    assert.equal(health.data?.status,'ok');assert.equal(health.data?.application,'haoduoyu-matrix');
    report.healthy=true;
  }
  for(const path of ['/','/app.js','/workbench.css','/mobile.css','/sw.js']){
    const url=path==='/'?'/?page=buddy':path==='/sw.js'?path:path+'?__shell='+candidate.config.version;
    const expected=candidate.assets.get(path);
    const bytes=live?await read(url):expected;
    const actual=path==='/'?releaseHtml(bytes):bytes;
    assert.equal(digest(actual),digest(expected),path+' differs from reviewed static asset');
    candidate.assets.set(path,actual);
    report.assets[path]=digest(actual);
  }
  console.log('Static release',JSON.stringify(report));
  appendFileSync('evidence/static-release.json',JSON.stringify(report,null,2));
}
async function init(browser,origin){
  const ctx=await browser.newContext({viewport:{width:1445,height:908},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  await ctx.addInitScript({content:[
    "window.chrome ??= {}; window.messages=[]; chrome.webview=Object.assign(new EventTarget(),{postMessage(m){messages.push(m);if(m==='desktop-settings/update-read')queueMicrotask(()=>setUpdate({phase:'latest'}))}});",
    "window.setUpdate=s=>chrome.webview.dispatchEvent(new MessageEvent('message',{data:{kind:'desktop-update',current:'3.11.7',checkedAt:'12月26日 13:46',...s}}));",
    installed.replace('https://haoduoyu.xyz',origin),
    "window.misplaced=0;new MutationObserver(()=>{if(document.querySelector('#fish-buddy')&&document.querySelector('#desktop-update-settings'))misplaced++}).observe(document,{subtree:true,childList:true})"
  ].join('\n')});
  const page=await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>{errors.push(e.message);console.error(e)});
  page.on('request',req=>{if(!req.url().startsWith(origin+'/')&&!req.url().startsWith('data:'))errors.push(req.url())});
  return page;
}
async function measure(page,label,shot=false){
  await page.locator('#buddy-chat-form:not([hidden])').waitFor();
  await page.locator('#buddy-chat-log [data-id=aya33]').waitFor();
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
  const data=await page.evaluate(()=>{
    const box=s=>{const e=document.querySelector(s);if(!e)return null;const {top,bottom,height}=e.getBoundingClientRect();return [top,bottom,height].map(Math.round)};
    const log=document.querySelector('#buddy-chat-log');
    return {build:document.querySelector('[name=haoduoyu-web-build]').content,view:[innerWidth,innerHeight],scrollY,
      outerMax:document.scrollingElement.scrollHeight-innerHeight,header:box('#page-header'),card:box('#desktop-update-settings'),
      status:document.querySelector('#desktop-update-line')?.textContent,chat:box('#buddy-chat'),log:box('#buddy-chat-log'),
      gap:log.scrollHeight-log.clientHeight-log.scrollTop,latest:box('[data-id=aya33]'),input:box('.buddy-chat-text'),send:box('.buddy-chat-send')};
  });
  console.log(label,JSON.stringify(data));
  appendFileSync('evidence/measurements.jsonl',JSON.stringify({label,...data})+'\n');
  if(shot)await page.screenshot({path:'evidence/'+label+'.png'});
  return data;
}
const candidate=shell('89ace75152534afc90ca2b3658c7256178cd6932');
const rollback=shell('1718bfba39e57647e4b1c21afb4edb4fc36391fc');
const updateStates=[
  {phase:'latest'},{phase:'checking'},{phase:'downloading',percent:46,found:'3.11.8'},
  {phase:'ready',version:'3.11.8'},{phase:'failed',detail:'合成检查失败'}, {phase:'note',detail:'合成通知'}
];
async function verified(page,label,shot=false,strict=true) {
  const m=await measure(page,label,shot);
  assert.equal(m.build,'305');
  assert.equal(m.card,null);
  assert.ok(Math.abs(m.gap)<2);
  const visible=m.latest[0]>=m.log[0]&&m.latest[1]<=m.log[1]&&m.input[1]<=m.view[1]&&m.send[1]<=m.view[1];
  if(strict)assert.ok(visible,label);
  else if(!visible)console.log('Short viewport clipped:',label);
  if(m.view[0]>=768)assert.equal(m.chat[0]-m.header[1],10);
}
async function checkSizes(browser,origin){
  current=candidate;
  const page=await init(browser,origin);
  await page.goto(origin+'/?page=buddy');
  await verified(page,'305-cold',true);
  for(const [width,height] of [[1445,908],[1366,768],[1280,720],[1445,876],[1920,1080]]){
    for(const percent of [75,85,100,110,125,150,175,200]){
      const w=Math.round(width*100/percent),h=Math.round(height*100/percent);
      await page.setViewportSize({width:w,height:h});
      await page.waitForTimeout(120);
      await verified(page,'305-'+width+'x'+height+'-zoom'+percent,width===1445&&height===908&&percent>=125,true);
    }
  }
  await page.setViewportSize({width:1445,height:908});
  await page.waitForTimeout(200);
  await page.mouse.move(760,500);
  await page.mouse.wheel(0,-550);await page.waitForTimeout(240);
  const up=await measure(page,'305-reading');
  assert.ok(up.gap>=500&&up.scrollY===0);
  await page.evaluate(()=>setUpdate({phase:'failed'}));
  await page.waitForTimeout(200);
  assert.equal((await measure(page,'305-reading-updates')).gap,up.gap);
  await page.mouse.wheel(0,3200);await page.waitForTimeout(200);
  await verified(page,'305-bottom');
  await page.fill('.buddy-chat-text','草稿一\n草稿二\n草稿三\n草稿四');
  await page.waitForTimeout(150);
  await verified(page,'305-draft',true);
  await page.click('#buddy-chat-tab-erha');await page.locator('[data-id=erha33]').waitFor();
  await page.click('#buddy-chat-tab-aya');
  await verified(page,'305-aya-again');
  assert.equal(await page.evaluate(()=>misplaced),0);
  await page.context().close();
}
async function checkNavigation(browser,origin){
  current=candidate;chat=true;
  const page=await init(browser,origin);
  await page.goto(origin+'/?page=buddy');
  await verified(page,'305-before-updates');
  const absent=async()=>assert.equal(await page.locator('#desktop-update-settings').count(),0);
  for(const state of updateStates){
    await page.evaluate(s=>setUpdate(s),state);
    await verified(page,'305-'+state.phase);
  }
  assert.equal(await page.evaluate(()=>messages.includes('desktop-settings/update-read')),false);
  await page.click('#buddy-chat-more');
  await page.getByRole('menuitem',{name:/聊天设备管理/}).click();
  await page.locator('#page-header[data-settings-tab=security]').waitFor();
  await page.locator('#buddy-devices').waitFor();
  await absent();
  await page.screenshot({path:'evidence/305-security.png'});
  await page.click('[data-action=settings-tab][data-tab=about]');
  await page.locator('[data-client-slot=about] > #desktop-update-settings').waitFor();
  assert.equal(await page.locator('#desktop-update-settings').count(),1);
  await page.click('#desktop-update');
  assert.ok(await page.evaluate(()=>messages.includes('desktop-settings/check-update')));
  assert.ok(await page.isDisabled('#desktop-update'));
  for(const state of updateStates){
    await page.evaluate(s=>setUpdate(s),state);
    const line=await page.textContent('#desktop-update-line');
    console.log('Settings',state.phase,line);
    if(state.phase==='ready'){
      assert.ok(await page.isVisible('#desktop-update-install'));
      await page.screenshot({path:'evidence/305-about-available.png'});
    }
    if(state.phase==='failed'){
      assert.ok(await page.isVisible('#desktop-update-retry'));
      await page.click('#desktop-update-retry');
      assert.equal(await page.evaluate(()=>messages.filter(m=>m==='desktop-settings/check-update').length),2);
    }
  }
  await page.goBack();
  await verified(page,'305-back-from-about',true);
  await page.click('#site-nav [data-nav=settings]');
  await page.locator('#page-header[data-settings-tab]').waitFor();
  await page.click('[data-action=settings-tab][data-tab=about]');
  await page.locator('#desktop-update').waitFor();
  await page.click('#page-header .buddy-entry');
  await verified(page,'305-from-about');
  await page.click('#buddy-chat-more');
  await page.click('[data-action=buddy-chat-tasks]');
  await page.click('#buddy-tasks-modal summary');
  await page.locator('#buddy-tasks-modal [data-action=buddy-security]').waitFor();
  await absent();
  await page.click('#buddy-tasks-modal [data-action=buddy-security]');
  await page.locator('#page-header[data-settings-tab=security]').waitFor();
  await page.locator('#ayah-device').waitFor();
  await absent();
  assert.equal(await page.evaluate(()=>misplaced),0);
  await page.context().close();
  chat=false;
  const oldForm=await init(browser,origin);
  await oldForm.goto(origin+'/?page=buddy');
  await oldForm.locator('#fish-buddy[data-chat=false] [data-action=buddy-security]').waitFor();
  assert.equal(await oldForm.locator('#desktop-update-settings').count(),0);
  await oldForm.screenshot({path:'evidence/305-legacy-ask.png'});
  await oldForm.getByRole('button',{name:/去「账号安全」开通/}).click();
  await oldForm.locator('#page-header[data-settings-tab=security]').waitFor();
  await oldForm.locator('#ayah-device').waitFor();
  assert.equal(await oldForm.evaluate(()=>misplaced),0);
  chat=true;
  await oldForm.context().close();
}
async function upgrade(page,build){
  current=build;
  await page.evaluate(async () => {const registration=await navigator.serviceWorker.ready;await registration.update();});
  await waitForWorker(page,async target=>{
    const pins=await caches.open('haoduoyu-shell-clients-v1');
    const active=await pins.match('/__haoduoyu_sw_internal__/active');
    return active&&(await active.json()).version===target;
  },build.config.version);
  const asset=page.waitForResponse(r=>new URL(r.url()).pathname==='/app.js');
  await page.reload();
  const js=await asset;
  assert.equal(js.fromServiceWorker(),true);
  assert.deepEqual(await js.body(),build.assets.get('/app.js'));
  assert.equal(await page.locator('meta[name=haoduoyu-shell-version]').getAttribute('content'),build.config.version);
}
async function checkUpgrade(browser,origin){
  chat=true;
  for(const [name,build] of [['301',old],['303',base]]){
    current=build;
    const page=await init(browser,origin);
    await page.goto(origin+'/?page=buddy');
    const before=await measure(page,name+'-cold',true);
    assert.ok(before.card&&before.scrollY===0&&before.input[1]>before.view[1]);
    await page.mouse.move(825,550);await page.mouse.wheel(0,420);await page.waitForTimeout(250);
    assert.equal((await measure(page,name+'-wheel-log')).scrollY,0);
    await page.mouse.move(330,400);await page.mouse.wheel(0,420);await page.waitForTimeout(250);
    const scrolled=await measure(page,name+'-wheel-outside',true);
    assert.ok(scrolled.scrollY>0&&scrolled.input[1]<=scrolled.view[1]);
    await page.evaluate(()=>window.scrollTo(0,0));
    await waitForWorker(page,async () => (await navigator.serviceWorker.getRegistration())?.active?.state==='activated');
    await upgrade(page,candidate);
    await verified(page,name+'-to-305',true);
    await page.reload();
    await verified(page,name+'-to-305-reload');
    if(name==='303'){
      await upgrade(page,rollback);
      const back=await measure(page,'305-to-306',true);
      assert.equal(back.build,'306');assert.ok(back.card);
      assert.deepEqual(rollback.assets.get('/app.js'),base.assets.get('/app.js'));
    }
    await page.context().close();
  }
}
async function checkReading(browser,origin) {
  current=candidate;chat=true;
  const page=await init(browser,origin);
  await page.goto(origin+'/?page=buddy');
  await verified(page,'reading-start');
  await page.mouse.move(760,500);await page.mouse.wheel(0,-880);await page.waitForTimeout(240);
  assert.ok((await measure(page,'reading-manual')).gap>750);
  await page.setViewportSize({width:702,height:460});await page.waitForTimeout(230);
  const small=await measure(page,'reading-narrow',true);
  assert.ok(!small.card&&small.gap>300&&small.input[1]<=460&&small.scrollY===0);
  await page.setViewportSize({width:1445,height:908});await page.waitForTimeout(230);
  const wide=await measure(page,'reading-wide');
  assert.ok(!wide.card&&wide.gap>300&&wide.input[1]<=908&&wide.scrollY===0);
  await page.mouse.move(760,500);await page.mouse.wheel(0,3300);await page.waitForTimeout(240);
  await verified(page,'reading-bottom-again');
  for(const name of ['todos','notes','diary','ideas','ai-reports','review']){
    await page.goto(origin+'/?page='+name);
    await page.locator('#page-header h1').waitFor();
    await page.waitForTimeout(120);
    assert.equal(await page.locator('[data-action=settings-tab],#desktop-update-settings').count(),0);
    console.log('Non-settings page',name,await page.locator('#page-header h1').textContent());
  }
  await page.context().close();
}
async function run(){
  await readStaticRelease();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  try{
    for(const check of [checkSizes,checkNavigation,checkReading,checkUpgrade]){
      try{await check(browser,origin);console.log(check.name,'passed')}
      catch(e){console.error(check.name,e);process.exitCode=1;
        for(const ctx of browser.contexts()) for(const page of ctx.pages())await page.screenshot({path:'evidence/failure-'+check.name+'.png'}).catch(()=>{})}
      finally{for(const ctx of browser.contexts())await ctx.close()}
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();server.closeAllConnections();server.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
