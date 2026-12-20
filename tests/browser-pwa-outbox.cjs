// Real 211 and current bundles, same origin, separate service-worker client pins.
// No external accounts, microphones or speech services.
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {devices} = require('playwright-core');
const previous = '0cba31e1b2ea282c4e0f3aa16eca27962091b43b';
const modern = 'haoduoyu-recording-outbox-212', legacy = 'haoduoyu-recording-outbox';
const scope = 'a'.repeat(64);
function response(path,req) {
  const params = new URL(req.url,'http://localhost').searchParams;
  const date = params.get('date'), category = params.get('category') || 'life';
  if (path.endsWith('/auth/me')) return {id:'fixture',username:'合成测试',login:true,csrfToken:'test',recordingScope:scope};
  if (path.endsWith('/recordings/enabled')) return {enabled:true,diaryPage:true,diaryScope:scope,diaryArchive:true};
  if (path.endsWith('/accounts')) return [];
  if (path.includes('/workbench-snapshot/')) return {scope_id:scope,complete:true,projection:'current'};
  if (path.endsWith('/daily-notes')) return {date,category,version:0,text:'',deleted:false,can_edit:false};
  if (path.endsWith('/note-entries')) return {date,category,entries:[],can_edit:true,labels_version:Number(req.headers['x-note-labels-version'])||3};
  if (path.endsWith('/note-entries/labels')) return {labels:[],labels_version:3,archived_labels:[]};
  if (path.endsWith('/focus/current')) return {session:null,today:{total_seconds:0}};
  return {items:[],days:[],entries:[],has_more:false};
}
async function readQueue(name) {
  if (!(await indexedDB.databases()).some(db=>db.name===name)) return [];
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(name);
    request.onsuccess=()=>{
      const db=request.result, get=db.transaction('pending').objectStore('pending').getAll();
      get.onsuccess=()=>resolve(get.result.map(({id,pick,textOnly,blob})=>({id,pick,textOnly,size:blob?.size})));
      get.onerror=()=>reject(get.error);db.close();
    };
    request.onerror=()=>reject(request.error);
  });
}
exports.checkOutbox = async (browser,shell,waitForWorker,mime) => {
  let current=shell(previous);
  const fixed=shell(), attempts=[], errors=[];
  const server=createServer((req,res)=>{
    const path = new URL(req.url,'http://localhost').pathname;
    res.setHeader('Cache-Control','no-store');
    if (path.startsWith('/api/')) {
      res.setHeader('Content-Type','application/json');
      if (req.method!=='GET' && /\/(speech|recordings|note-entries)(\/|$)/.test(path)) {
        attempts.push(req.method+' '+path);
        res.writeHead(503).end(JSON.stringify({error:{code:'NETWORK_UNAVAILABLE',message:'合成断网'}}));return;
      }
      res.end(JSON.stringify({data:response(path,req)}));return;
    }
    if (!current.assets.has(path)) {res.writeHead(404).end();return;}
    res.setHeader('Content-Type',path==='/'?'text/html':mime[path.split('.').pop()]||'image/png');
    res.end(current.assets.get(path));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({...devices['Pixel 7'],permissions:['microphone']});
  context.setDefaultTimeout(12000);
  const timeout=setTimeout(()=>{console.error('Timed out testing concurrent recording queues',attempts.slice(-10),errors.slice(-5));process.exit(1)},60000);
  try {
    await context.addInitScript(()=>{
      if (location.search.includes("retained")) Object.defineProperty(navigator,"standalone",{value:true});
      navigator.mediaDevices.getUserMedia=async()=>{
        const ac=new AudioContext(), oscillator=ac.createOscillator(), out=ac.createMediaStreamDestination();
        oscillator.connect(out);oscillator.start();await ac.resume();return out.stream;
      };
    });
    const old=await context.newPage();
    old.on('pageerror',e=>errors.push(e.message));
    await old.goto(origin+'/?page=todos&retained=1');
    await old.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await old.reload();await old.locator('.mobile-nav .library-link').waitFor();
    const build=page=>page.locator('meta[name=haoduoyu-web-build]').getAttribute('content');
    assert.equal(await build(old),'211');
    await old.evaluate(name=>new Promise((resolve,reject)=>{
      const r=indexedDB.open(name,1);
      r.onupgradeneeded=()=>r.result.createObjectStore('pending',{keyPath:'id'});
      r.onsuccess=()=>{window.keptDatabase=r.result;resolve();};
      r.onerror=()=>reject(r.error);
    }),legacy);
    current=fixed;
    await old.evaluate(async()=>{const registration=await navigator.serviceWorker.ready;await registration.update();});
    await waitForWorker(old,async version=>{
      const pins=await caches.open('haoduoyu-shell-clients-v1');
      const active=await pins.match('/__haoduoyu_sw_internal__/active');
      return active && (await active.json()).version===version;
    },fixed.config.version);
    // 旧标签页留在后台，持有 211 的连接，恢复时再处理联网事件。
    const oldSession=await context.newCDPSession(old);
    await oldSession.send('Page.setWebLifecycleState',{state:'frozen'});
    const page=await context.newPage();
    page.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
    page.on('console',msg=>{if(msg.type()==='warning'||msg.type()==='error')console.log(msg.text().slice(0,120))});
    await page.goto(origin+'/?page=diary');
    await page.reload();
    await page.locator('.nav-record').waitFor();
    assert.equal(await page.locator('meta[name=haoduoyu-shell-version]').getAttribute('content'),fixed.config.version);
    await page.waitForTimeout(900);
    await page.bringToFront();
    console.log('Start recording');
    const inspectSession=await context.newCDPSession(page);
    await inspectSession.send('Debugger.enable');
    inspectSession.on('Debugger.paused', e=>{
      console.log('paused stack',e.callFrames.slice(0,12).map(f=>f.functionName+' '+f.location.lineNumber));
      void inspectSession.send('Debugger.resume');
    });
    const debugTimer=setInterval(()=>{void inspectSession.send('Debugger.pause').catch(()=>{});},2500);
    try { await page.locator('.nav-record').click(); } finally { clearInterval(debugTimer); }
    await page.locator('.rl-full').waitFor();
    await context.setOffline(true);await page.waitForTimeout(1800);
    console.log('Recording offline');
    await page.locator('.rl-full-done').evaluate(node=>node.click());
    await page.locator('[data-rl-action=kind-done]').evaluate(node=>node.click());
    await page.locator('.rl-after').waitFor({state:'detached'});
    console.log('Parked offline');
    await page.locator('.mobile-nav [data-nav=notes]').click();
    await page.locator('#app-voice-button').waitFor();
    const press=type=>page.locator('#app-voice-button').evaluate((node,type)=>node.dispatchEvent(new PointerEvent(type,
      {pointerId:1,isPrimary:true,pointerType:'touch',bubbles:true,clientY:250})),type);
    await press('pointerdown');await page.waitForTimeout(2300);await press('pointerup');
    const inspect=async()=>[...await page.evaluate(readQueue,legacy),...await page.evaluate(readQueue,modern)];
    for (let i=0;i<60;i++) {
      if ((await inspect()).some(row=>row.textOnly)) break;
      await page.waitForTimeout(150);
    }
    const before=await inspect();
    console.log('Offline before reconnect',before);
    assert.ok(before.some(row=>row.pick==='hold'&&row.size>0));
    assert.ok(before.some(row=>row.textOnly&&row.size>0));
    await oldSession.send('Page.setWebLifecycleState',{state:'active'});
    await context.setOffline(false);
    await old.bringToFront();
    await old.locator('.mobile-nav .library-link').evaluate(node=>node.click());
    await old.waitForTimeout(2500);
    assert.equal(await build(old),'211');
    assert.equal(await old.evaluate(()=>window.keptDatabase.version),1);
    console.log('Reconnect attempts',attempts);
    assert.deepEqual(attempts.filter(path=>path.includes('/recordings')||path.includes('/note-entries')),[]);
    assert.deepEqual(await old.evaluate(readQueue,legacy),[]);
    assert.deepEqual(await old.evaluate(readQueue,modern),before);
    assert.deepEqual(errors,[]);
  } finally {
    clearTimeout(timeout);await context.close(); server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
  }
};
