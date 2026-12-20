const assert=require('node:assert/strict'),{chromium,devices}=require('playwright-core'),{createServer}=require('node:http');
const {shell,waitForWorker,mime}=require('./browser-pwa-press.cjs');
const {response,checkLoaded,scope,legacy,modern}=require('./browser-pwa-outbox.cjs');
const ids=Array.from({length:6},(_,i)=>'00123456-aaaa-4000-9111-00000000000'+i);
const native=ids[4],tables=[legacy,modern,'haoduoyu-native-recordings','haoduoyu-native-recordings-212'];
const inputs={ids,scope,tables};
async function snapshot({ids,scope,tables,create}) {
 const [full,compact,hold,text,native,other]=ids;
 const owner=JSON.stringify(['login',scope]);
 const wav=new ArrayBuffer(16044),v=new DataView(wav), str=(at,s)=>Array.from(s,(c,i)=>v.setUint8(at+i,c.charCodeAt(0)));
 str(0,'RIFF');v.setUint32(4,16036,true);str(8,'WAVEfmt ');v.setUint32(16,16,true);
 v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,8000,true);v.setUint32(28,16000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,16000,true);
 for (let i=0;i<8000;i++) v.setInt16(44+i*2,3000*Math.sin(i*0.34),true);
 const tone=(id,n)=>{
  for(let i=0;i<8000;i++)v.setInt16(44+i*2,3000*Math.sin(i*(.21+.066*Number(id.at(-1))+.025*n)),true);
  return new Blob([wav],{type:'audio/wav'});
 };
 const blob=new Blob([wav],{type:'audio/wav'}),slice=(recordingId,seq,pick)=>({id:recordingId+':'+seq,recordingId,seq,owner,pick,blob:tone(recordingId,seq),mode:'pick',localOnly:true,title:'合成片段'+recordingId.at(-1),startedAt:new Date().toISOString(),durationMs:1000,startMs:(seq-1)*1000});
 const group=(id,stage,extra)=>[slice(id,1,stage),slice(id,2,stage),{id:id+':finish',finish:true,recordingId:id,...extra}];
 const seed=[
 [...group(full,'ask',{guard212:{owner,stage:'hold',sizes:'16044,16044'}}),...group(compact,'ask',{owner:'!'+owner}),{...slice(other,1,'ask'),owner:JSON.stringify(['login','b'.repeat(64)])}],
 [...group(hold,'hold',{owner}),{...slice(text,1,undefined),mode:'note',textOnly:true,noSpeech:true}],
 [{id:'old-native-receipt',owner,saved:true}],
 [{id:native,owner,textOnly:true,remote:true,blob,duration:1000}]];
 const results=[];
 for (const [n,name] of tables.entries()) {
  const storeName=n<2?'pending':'recordings';
  const db=await new Promise((res,rej)=>{const req=indexedDB.open(name,1);req.onupgradeneeded=()=>{const store=req.result.createObjectStore(storeName,{keyPath:'id'});if(n>=2)store.createIndex('owner','owner')};req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)});
  if(create) await new Promise((res,rej)=>{const tx=db.transaction(storeName,'readwrite');for (const row of seed[n])tx.objectStore(storeName).add(row);tx.oncomplete=res;tx.onabort=()=>rej(tx.error)});
  const rows=await new Promise((res,rej)=>{const r=db.transaction(storeName).objectStore(storeName).getAll();r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
  db.close();
  for(const row of rows)if(row.blob)row.blob=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await row.blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
  results.push(rows);
 }
 return results;
}
(async()=>{
 const fixed=shell('bb189642a7103fdff94592a5c7be6cefcbe925df'),back=shell('1a9066128c7873472c015eec9caf043554856ff4');
 assert.deepEqual(back.assets.get('/app.js'),shell('09d922a1').assets.get('/app.js'));
 const {buildStampedShell}=await import('../scripts/service-worker-build.mjs');
 const next=buildStampedShell({indexHtml:back.assets.get('/').toString(),swSource:back.assets.get('/sw.js').toString(),
  assets:Object.fromEntries([...fixed.assets].filter(([path])=>!['/','/sw.js'].includes(path)))});
 const restored={config:next.config,assets:new Map(fixed.assets)};
 restored.assets.set('/',Buffer.from(next.indexHtml));restored.assets.set('/sw.js',Buffer.from(next.swSource));
 let current=fixed;
 const writes=[],saved=[],events=[],receipt=Promise.withResolvers();
 const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  res.setHeader('Cache-Control','no-store');
  if (path.startsWith('/api/')){
   res.setHeader('Content-Type','application/json');
   let data=response(path,req);
   if (path==='/api/v1/speech/realtime'){
    let raw='';for await(const ch of req)raw+=ch;
    assert.equal(req.method,'POST');assert.equal(req.headers['content-type'],'application/sdp');assert.match(raw,/^v=0\r?\n/);
    assert.ok(!ids.some(id=>raw.includes(id)));console.log('Verified SDP offer only, no queued ID; mock refused WebRTC.');
    return res.writeHead(503).end(JSON.stringify({error:{code:'NETWORK_UNAVAILABLE'}}));
   }
   if(req.method!=='GET'&&/\/(recordings|speech|note-entries)(\/|$)/.test(path)){
    writes.push(req.method+' '+path);
    const body=[];for await (const chunk of req)body.push(chunk);
    if (path.endsWith('/speech/transcribe'))data={text:'本机合成测试'};
    if (req.method==='PUT'&&path.includes('/note-entries/')){
     const note=JSON.parse(Buffer.concat(body)); saved.push([path,note.save_id,note.text]);
     if(note.save_id===native) await receipt.promise; data={...note,id:note.save_id,version:1};
    }
   }
   return res.end(JSON.stringify({data}));
  }
  if(!current.assets.has(path))return res.writeHead(404).end();
  res.setHeader('Content-Type',path==='/'?'text/html':mime[path.split('.').pop()]||'image/png');
  res.end(current.assets.get(path));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch();
 const context=await browser.newContext({...devices['Pixel 7'],deviceScaleFactor:1});const page=await context.newPage();page.setDefaultTimeout(9000);
 page.on('pageerror',e=>console.log('page error',e.message));
 await page.exposeFunction('traceNative',data=>events.push(data));
 await page.addInitScript(id=>{
   window.HaoduoyuApp={nativeRecord:true,version:'fixture'};
   window.__haoduoyuTextPending=[];
   window.signals=[];
   window.addEventListener('haoduoyu:native-record',e=>{
    const d=e.detail;window.signals.push([d.action,d.id]);window.traceNative([d.action,d.id]);
    if(d.action==='ack')window.__haoduoyuTextPending=[];
   });
   const read=IDBObjectStore.prototype.getAll;
   window.scans=0;
   IDBObjectStore.prototype.getAll=function(...args){
    const req=read.apply(this,args);
    if(this.name==='pending')req.addEventListener('success',()=>{if(req.result.length>=6)window.scans++});
    return req;
   }
 },native);
 const loaded=async build=>{
  await checkLoaded(page,current,()=>page.reload());
  assert.equal(await page.locator('meta[name=haoduoyu-web-build]').getAttribute('content'),String(build));
  await page.locator('.mobile-nav .library-link').waitFor();
 };
 const update=async release=>{
  current=release;
  await page.evaluate(async()=>{const reg=await navigator.serviceWorker.ready;await reg.update()});
  await waitForWorker(page,async version=>{const pins=await caches.open('haoduoyu-shell-clients-v1');const r=await pins.match('/__haoduoyu_sw_internal__/active');return r&&(await r.json()).version===version},current.config.version);
 };
 const pending=()=>page.evaluate(id=>{window.__haoduoyuTextPending=[id];window.dispatchEvent(new Event('haoduoyu:text-pending'));},native);
 const list=async()=>{
   await page.locator('.mobile-nav .library-link').click();
   await page.locator('#notes-recordings[data-rl-ready="1"][data-rl-diary="true"]').waitFor();
 };
 const card=id=>page.locator('.rl-item[data-id="'+id+'"]');
 try {
  await page.goto(origin+'/?page=todos');await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));await loaded(214);
  await update(back);
  const initial=await page.evaluate(snapshot,{...inputs,create:true});
  console.log('214 IDB',initial.map(db=>db.map(r=>[r.id,r.blob?.slice(0,8)])));
  await loaded(215);await pending();await list();
  await page.waitForFunction(()=>typeof window.__haoduoyuNativeRecord==='function');
  await page.evaluate(id=>window.__haoduoyuNativeRecord({event:'finished',id,base64:'AQID',durationMs:1000}),native);
  const scans=await page.evaluate(()=>window.scans);
  await context.setOffline(true);
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/recordings'&&r.ok()),page.waitForFunction(before=>window.scans>before,scans),context.setOffline(false)]);
  const visible=await page.locator('.rl-item').evaluateAll(rows=>rows.map(r=>r.dataset.id));
  console.log('215 after reconnect',JSON.stringify({visible,writes,events,scans:await page.evaluate(()=>window.scans)}));
  assert.deepEqual(visible,[]);assert.equal(await page.locator('.rl-notes-toggle').count(),0);assert.equal(await page.locator('.app-voice-retry:visible').count(),0);
  assert.deepEqual(events,[]);assert.deepEqual(writes,[]);assert.deepEqual(await page.evaluate(snapshot,inputs),initial);
  await loaded(215);await pending();await list();
  const prior=await page.evaluate(()=>window.scans);
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/recordings'&&r.ok()),page.waitForFunction(before=>window.scans>before,prior),page.evaluate(()=>window.dispatchEvent(new Event('online')))]);
  await page.waitForFunction(()=>navigator.onLine && document.visibilityState==='visible'&&!document.body.innerText.includes('离线，会自动重试'));
  assert.equal(await page.locator('.rl-item, .rl-notes-toggle, .app-voice-retry:visible').count(),0);
  assert.deepEqual(events,[]);assert.deepEqual(writes,[]);assert.deepEqual(await page.evaluate(snapshot,inputs),initial);
  console.log('215 restarted online, no native receipt, no writes, all records and per-segment digests unchanged');
  await page.screenshot({path:'shots/215.png'});
  await update(restored);await loaded(216);await pending();
  await page.locator('.app-voice-retry').waitFor();await page.screenshot({path:'shots/216-retry.png'});
  await page.locator('.app-voice-retry').click();
  await page.waitForFunction(()=>window.signals.some(([a])=>a==='retry'));
  assert.deepEqual(await page.evaluate(()=>window.signals),[['retry',native]]);
  assert.deepEqual(writes,[]);
  const noteRequest=page.waitForRequest(r=>r.method()==='PUT'&&r.url().endsWith('/note-entries/'+native));
  const nativeDone=page.evaluate(id=>window.__haoduoyuNativeRecord({event:'finished',id,base64:'AQID',durationMs:1000}),native);
  await noteRequest;
  assert.deepEqual(await page.evaluate(()=>window.signals),[['retry',native]]);
  console.log('216 receipt deliberately held, no early ack');
  receipt.resolve();await nativeDone;
  await page.waitForFunction(()=>window.signals.some(([a])=>a==='ack'));
  assert.deepEqual(await page.evaluate(()=>window.signals),[['retry',native],['ack',native]]);
  assert.deepEqual(saved,[['/api/v1/note-entries/'+native,native,'本机合成测试']]);
  console.log('216 native retry',events,saved);
  await list();
  await page.locator('.rl-notes-toggle[aria-expanded=false]').click();
  for(const id of ids.slice(0,4))await card(id).waitFor();
  assert.equal(await card(ids[5]).count(),0);
  await page.screenshot({path:'shots/216.png'});
  for(const id of ids.slice(0,3)){
   await card(id).locator('.rl-title').click();await page.locator('[data-rl-action=listen-local]').click();
   for(const seq of [1,2])await page.getByText('暂停回听 · 第 '+seq+' 段').waitFor();
   console.log('216 decoded segments 1,2 original ID',id);
   await page.screenshot({path:'shots/216-listen-'+id.at(-1)+'.png'});
   await page.locator('.rl-back').click();
  }
  const web=ids[3];
  if(!await card(web).count())await page.locator('.rl-notes-toggle[aria-expanded=false]').click();
  await card(web).locator('[data-rl-action=retry]').click();
  await card(web).waitFor({state:'detached'});
  assert.deepEqual(saved,[native,web].map(id=>['/api/v1/note-entries/'+id,id,'本机合成测试']));
  const end=await page.evaluate(snapshot,inputs);
  const blobs=rows=>rows.filter(r=>r.blob).map(r=>[r.id,r.blob]);
  assert.deepEqual(blobs(end[0]),blobs(initial[0]));
  assert.deepEqual(blobs(end[1]),blobs(initial[1]).filter(([id])=>!id.startsWith(web)));
  assert.deepEqual(end[2],initial[2]);assert.ok(end[3].find(r=>r.id===native&&r.saved&&!r.blob));
  assert.ok(!writes.some(s=>s.includes('/recordings')));
  console.log('216 verified original IDs, text-only saves and protected audio digests',writes);
 }catch(error){
  console.log('diagnostics',events,writes,await page.evaluate(()=>({signals:window.signals,reads:window.scans,ui:document.body.innerText.slice(-390)})));
  throw error;
 }finally{receipt.resolve();await browser.close();server.closeAllConnections();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
