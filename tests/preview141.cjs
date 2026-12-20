// GitHub Actions, synthetic local server only. Current build and clean Chromium profile, then 211 -> current Service Worker.
const {chromium,devices}=require('playwright-core');
const {createServer}=require('node:http');
const {readFileSync,mkdirSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
let old=false,session=null;
const writes=[];
const head='bf47b06d17f3f38d65dd622322804c5c169064ab';
for(const folder of ['public','web']){
 const tree=rev=>execFileSync('git',['rev-parse',rev+':'+folder]).toString().trim();
 assert.equal(tree('HEAD'),tree(head));
 console.log('verified tree',head,folder,tree(head));
}
const scope='a'.repeat(64);
function data(path,req){
 const params = new URL(req.url,'http://localhost').searchParams;
 const date=params.get('date'),category=params.get('category')||'life';
 if(path.endsWith('/daily-notes'))return {date,category,version:0,text:'',deleted:false,can_edit:false};
 if(path.endsWith('/note-entries'))return {date,category,entries:[],can_edit:true,labels_version:Number(req.headers['x-note-labels-version'])||3};
 if(path.endsWith('/note-entries/labels'))return {labels:[],labels_version:3,archived_labels:[]};
 if(path.endsWith('/auth/me')) return {id:'fixture',username:'合成测试',login:true,csrfToken:'fixture',recordingScope:scope};
 if(path.endsWith('/accounts'))return [];
 if(path.endsWith('/recordings/enabled'))return {enabled:true,diaryPage:true,diaryScope:scope,diaryArchive:true};
 if(path.includes('/workbench-snapshot/'))return {scope_id:scope,complete:true,projection:'current'};
 if(path.endsWith('/diaries/catalog'))return {version:'1',items:[['a','2026-09-16','秋天的第一阵桂花香',9,'1'],['b','2026-09-15','把书搬到了窗边',8,'1']]};
 if(path.endsWith('/diaries/texts'))return {items:[{id:'a',mark:'1',body:'早上绕着小区走了一圈。'},{id:'b',mark:'1',body:'把桌面整理干净。'}]};
 if(path.endsWith('/focus/summary'))return {total_seconds:70,days:[{date:'2026-12-20',seconds:70}]};
 if(path.endsWith('/focus/current')) return {session,today:{total_seconds:0}};
 return {items:[],days:[],entries:[],has_more:false};
}
const server=createServer((req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
 res.setHeader('Cache-Control','no-store');
 if(req.method==='POST'&&path.includes('/focus/sessions')){
 let raw='';req.on('data',ch=>raw+=ch);req.on('end',()=>{
 const body=JSON.parse(raw), action=path.split('/').at(-1);writes.push(action);
 if(action==='sessions'){
 assert.equal(session,null);session={id:body.id,started_at:new Date().toISOString(),planned_seconds:body.planned_minutes*60,
 status:'running',focused_seconds:0,version:1,device:body.device};
 }else{
 assert.equal(body.version,session.version);assert.equal(session.id,path.split('/').at(-2));
 session={...session,version:session.version+1,device:body.device,status:action==='pause'?'paused':action==='resume'?'running':'finished'};
 }
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:session}));
 if(action==='finish')session=null;
 });return;
 }
 if(path.startsWith('/api/')) {res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({data:data(path,req)}));return;}
 const name='public/'+(path==='/'?'index.html':path.slice(1));
 try{ const buf=old?execFileSync('git',['show','0cba31e1:'+name],{maxBuffer:5000000}):readFileSync(name);
 res.setHeader('Content-Type',({'js':'application/javascript','css':'text/css','html':'text/html','webmanifest':'application/manifest+json','svg':'image/svg+xml'})[name.split('.').pop()]||'image/png');res.end(buf);}
 catch { res.writeHead(404).end(); }
});
(async()=>{
 mkdirSync('shots',{recursive:true});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
 try {for(const upgrade of [false,true]){
 old=upgrade;
 const ctx=await browser.newContext({...devices['Pixel 7'],deviceScaleFactor:1,permissions:['microphone']});
 await ctx.addInitScript(()=>{
  class Captions {static async available(){return 'available'} get processLocally(){return true} set processLocally(v){} abort(){}
    start(){setTimeout(()=>this.onresult?.({results:[[{transcript:'今天早上我又去河边走了。冬天的风吹过来，河面上的雾才刚刚散开。'}]]}),300)}
  }
  window.SpeechRecognition=Captions;
  navigator.mediaDevices.getUserMedia=async()=>{const ac=new AudioContext(),osc=ac.createOscillator(),out=ac.createMediaStreamDestination();
   osc.connect(out);osc.start();await ac.resume();return out.stream;}
 });
 const page=await ctx.newPage();page.on('pageerror',e=>console.log(e.message));
 const shot=key=>console.log(upgrade,key)||page.screenshot({path:'shots/'+(upgrade?'upgrade':'new')+'-'+key+'.png'});
 page.setDefaultTimeout(9000);
 try{
 await page.goto(origin+'/?page=todos');
 await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
 if(upgrade){
 await shot('211'); await page.reload(); old=false;
 await page.evaluate(async()=>{const reg=await navigator.serviceWorker.ready;await reg.update()});
 const deadline=Date.now()+15000;
 while(!await page.evaluate(async()=>{const c=await caches.open('haoduoyu-shell-clients-v1'),r=await c.match('/__haoduoyu_sw_internal__/active');
 return r && (await r.json()).version!==document.querySelector('meta[name=haoduoyu-shell-version]').content})) {
   if(Date.now()>deadline) throw Error('SW upgrade failed');await page.waitForTimeout(100);
 }
 }
 await page.reload(); if(upgrade && await page.locator('meta[name=haoduoyu-web-build]').getAttribute('content') === '211') await page.locator('[aria-label="有新版本，点此更新"]').click();await page.locator('.nav-record').waitFor();
 assert.equal(await page.locator('meta[name=haoduoyu-web-build]').getAttribute('content'),'215');
 await page.locator('.mobile-nav [data-nav=notes]').click();await page.waitForTimeout(650);
 await page.locator('#app-voice-button').waitFor();await shot('notes');
 await page.locator('#app-voice-button').click();await page.waitForTimeout(320);await shot('type');
 await page.locator('.mobile-nav [data-nav=diary]').click();
 await page.locator('[aria-label=打开日历]').click();
 await page.locator('[data-value=year]').click();
 await page.waitForTimeout(800);await shot('year');
 await page.locator('[data-dj=calendar][data-value="9"]').click();await shot('month');
 await page.locator('[data-value="2026-09-16"]').click();
 await page.locator('.dj-picked').waitFor();await shot('jump');
 await page.setViewportSize({width:1300,height:860});await page.locator('[aria-label=打开日历]').click();await shot('desktop');
 await page.locator('.dj-calendar [data-dj=unpick]').click();
 await page.setViewportSize({width:412,height:839});
 await page.waitForTimeout(400);
 await page.locator('.nav-record').click();
 await page.locator('.rl-full').waitFor();
 await page.waitForTimeout(3200);await shot('record');
 await page.locator('.rl-full-fold').click();await shot('folded');
 await page.locator('.nav-record').click();
 await page.locator('.rl-full-done').click();
 await page.locator('.rl-after').waitFor();await shot('choice');
 await page.locator('[data-rl-action=kind-done]').click();
 await page.locator('.mobile-nav .library-link').click();
 await page.locator('.rl-classify').first().waitFor();await page.waitForTimeout(4800);await shot('pending');
 await page.locator('.rl-item').first().click();
 await page.locator('[data-rl-action=listen-local]').click();
 await page.getByText('暂停回听').waitFor();await shot('listen');
 await page.getByText('暂停回听').click();await page.getByText('继续回听').click();
 await page.getByText('暂停回听').waitFor();
 await page.locator('.mobile-nav [data-nav=diary]').click();
 await page.waitForTimeout(550);
 await ctx.setOffline(true);await page.locator('[data-action=focus-open]:visible').first().click();
 await page.locator('[data-action=focus-start]').click();await page.waitForTimeout(1200);await shot('local-focus');
 await page.locator('[data-action=focus-pause]').click();await page.locator('[data-action=focus-resume]').click();
 await ctx.setOffline(false);await page.locator('[data-action=focus-finish]').click();await page.locator('[data-action=focus-start]').waitFor();
 }catch(e){console.log(e.message);await shot('error').catch(()=>{});process.exitCode=1}
 await ctx.close();
 }
 const desktop=await browser.newPage({viewport:{width:1300,height:860}});
 desktop.setDefaultTimeout(7500);
 await desktop.goto(origin+'/?page=todos');
 await desktop.locator('.sidebar [data-nav=diary]').first().click();
 await desktop.locator('[aria-label=打开日历]').click();
 await desktop.locator('.sidebar-record').waitFor();
 await desktop.locator('[data-value=year]').click();
 await desktop.locator('[data-dj=calendar][data-value="9"]').click();
 await desktop.waitForTimeout(500);
 await desktop.screenshot({path:'shots/desktop-mouse.png'});
 await desktop.locator('.dj-calendar [data-dj=unpick]').click();
 const phone=await browser.newPage({...devices['Pixel 7'],deviceScaleFactor:1});
 phone.setDefaultTimeout(8000);
 await phone.goto(origin+'/?page=todos');
 const action=(p,key)=>p.locator('[data-action=focus-'+key+']:visible').first();
 const wake=async(p,key)=>{
 await p.waitForTimeout(1150);await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await action(p,key).waitFor();
 };
 await action(phone,'open').click();await action(phone,'start').click();await action(phone,'pause').waitFor();
 await action(desktop,'open').click();await action(desktop,'pause').click();await action(desktop,'resume').waitFor();
 await wake(phone,'resume');await phone.screenshot({path:'shots/relay-paused-phone.png'});
 await action(phone,'resume').click();await action(phone,'pause').waitFor();
 await wake(desktop,'pause');await desktop.screenshot({path:'shots/relay-resumed-desktop.png'});
 await action(desktop,'finish').click();await action(desktop,'start').waitFor();
 await wake(phone,'start');assert.deepEqual(writes,['sessions','pause','resume','finish']);
 console.log('focus writes',writes);
 await require('./browser-pwa-focus.cjs').checkFocusResume(browser,origin);
 await require('./browser-pwa-public.cjs').checkPublicWorkbench(browser,origin);
 await require('./browser-pwa-navigation.cjs').checkNavigation(browser,origin);
 }finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exit(1)});
