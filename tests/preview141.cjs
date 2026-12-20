// GitHub Actions, synthetic local server only. Current build and clean Chromium profile, then 211 -> current Service Worker.
const {chromium,devices}=require('playwright-core');
const {createServer}=require('node:http');
const {readFileSync,mkdirSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
let old=false,session=null;
const writes=[];
const head='bb189642a7103fdff94592a5c7be6cefcbe925df';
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
 const sel='.mobile-nav-item[data-nav=notes]';
 const failures=[];
 for(const test of ['scope','flag','early','ready','veiled']){
  const ctx=await browser.newContext({...devices['Pixel 7'],viewport:{width:480,height:760},deviceScaleFactor:2.25,serviceWorkers:'block'});
  const gates={me:Promise.withResolvers(),scope:Promise.withResolvers(),flag:Promise.withResolvers()};
  const calls=[];
  let cold=false,page;
  try {
   await ctx.addInitScript(()=>{
    window.HaoduoyuApp={nativeRecord:true,nativeLecture:true,nativeTextOnly:true,version:'fixture'};
    window.__haoduoyuTextPending=[];
    window.HaoduoyuVoicePort={postMessage(){}};
    window.logs=[];
    const id=window.identifyNode=node=>node?.closest?.('[data-nav],[data-rl-action]')?.dataset?.nav||node?.closest?.('[data-rl-action]')?.dataset.rlAction||node?.id||node?.tagName;
    for(const ev of ['pointerdown','pointerup','touchstart','touchend','click','haoduoyu:native-record'])document.addEventListener(ev,e=>{
      window.logs.push([ev,id(e.target),e.isTrusted,window.original?.isConnected,Math.round(performance.now())]);
    },true);
   });
   await ctx.route('**/api/v1/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(cold){
      if(path.endsWith('/auth/me')) await gates.me.promise;
      if(path.endsWith('/workbench-snapshot/scope'))await gates.scope.promise;
      if(path.endsWith('/recordings/enabled'))await gates.flag.promise;
      if(path.includes('note-entries')||path.includes('daily-notes')||path.includes('recordings/enabled')||path.includes('auth/me')||path.endsWith('/scope'))calls.push(path.slice(7));
    }
    await route.fulfill({json:{data:data(path,{url:req.url(),headers:req.headers()})}});
   });
   page=await ctx.newPage();page.setDefaultTimeout(6500);
   await page.goto(origin+'/?page=todos');
   await page.locator('.mobile-nav [data-nav=diary]').waitFor();
   await page.waitForFunction(()=>JSON.parse(localStorage.getItem('haoduoyu.session.v1')).diaryPage);
   await page.close();
   cold=true;
   page=await ctx.newPage();page.setDefaultTimeout(6500);
   const cdp=await ctx.newCDPSession(page);
   await page.goto(origin+'/?page=todos');
   await page.locator('#todo-text').waitFor({state:'attached'});
   if(test!=='veiled')gates.me.resolve();
   if(['ready','flag'].includes(test))gates.scope.resolve();
   if(test==='ready')gates.flag.resolve();
   if(test==='ready')await page.locator('.mobile-nav [data-nav=diary]').waitFor();
   if(test==='flag')await page.locator('.mobile-nav .nav-record').waitFor();
   if(test!=='veiled')await page.locator(sel).waitFor();
   const point=await page.locator(sel).evaluate(el=>{
     window.original=el;
     const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
     window.inspectNav=()=>({connected:el.isConnected,hit:window.identifyNode(document.elementFromPoint(x,y)),vis:getComputedStyle(el).visibility,
       nav:[...document.querySelectorAll('.mobile-nav-item')].map(window.identifyNode),route:location.search,time:Math.round(performance.now())});
     return {x,y,ready:document.readyState,before:window.inspectNav()};
   });
   if(test!=='veiled')assert.equal(point.before.hit,'notes');
   const {x,y}=point;
   await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
   await page.waitForFunction(()=>window.logs.some(e=>e[0]==='pointerdown'));
   if(test==='scope'){gates.scope.resolve();await page.locator('.mobile-nav .nav-record').waitFor();}
   if(test==='flag'){gates.flag.resolve();await page.locator('.mobile-nav [data-nav=diary]').waitFor();}
   const middle=await page.evaluate(()=>window.inspectNav());
   await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   await page.waitForFunction(()=>window.logs.some(e=>e[0]==='pointerup'));
   for(const gate of Object.values(gates))gate.resolve();
   await page.locator('.mobile-nav [data-nav=diary]').waitFor();
   const visible=await page.locator('#app-voice-button').waitFor({state:'visible',timeout:1500}).then(()=>true,()=>false);
   const after=await page.evaluate(()=>({...window.inspectNav(),events:window.logs}));
   console.log('Cold navigation',JSON.stringify({test,point,middle,after,visible,calls}));
   if((test!=='veiled')&&(!visible||!after.route.includes('page=notes')||after.events.filter(e=>e[0]==='click'&&e[1]==='notes'&&e[2]).length!==1))failures.push(test);
   await page.screenshot({path:'shots/'+test+'.png'});
  }catch(e){console.log('Cold error',test,e.message.slice(0,220),calls);failures.push(test);}
  finally{for(const gate of Object.values(gates))gate.resolve();await page.close();await ctx.unrouteAll({behavior:'wait'});await ctx.close();}
 }
 await browser.close();server.close();assert.deepEqual(failures,[]);
})().catch(e=>{console.error(e);process.exit(1)});
