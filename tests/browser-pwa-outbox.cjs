// Real 211 and current bundles, same origin, separate service-worker client pins.
// No external accounts, microphones or speech services.
const assert = require('node:assert/strict');
const {createHash}=require('node:crypto');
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
exports.response = response;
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
  const released=shell(previous);
  let current=released, offline=false, refuseAudio=false;
  const fixed=shell(), attempts=[], errors=[];
  const server=createServer((req,res)=>{
    const path = new URL(req.url,'http://localhost').pathname;
    res.setHeader('Cache-Control','no-store');
    if (path.startsWith('/api/')) {
      if (offline) {req.socket.destroy();return;}
      res.setHeader('Content-Type','application/json');
      if (req.method!=='GET' && /\/(speech|recordings|note-entries)(\/|$)/.test(path)) {
        attempts.push(req.method+' '+path);
        // 登记成功后才会发音频。让错误版本走到上传请求，以免假服务提前挡住误传。
        if (path.startsWith('/api/v1/recordings') && !(refuseAudio && path.includes('/segments/'))) {
          res.end(JSON.stringify({data:{status:'done'}}));return;
        }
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
  try {
    await context.addInitScript(()=>{
      if (location.protocol==='about:') return;
      if (location.search.includes('retained')) Object.defineProperty(navigator,'standalone',{value:true});
      window.SpeechRecognition=class {
        static async available(){return 'available'}
        get processLocally(){return true}
        set processLocally(value){}
        start(){}
        abort(){}
      };
      navigator.mediaDevices.getUserMedia=async()=>{
        const ac=new AudioContext(), oscillator=ac.createOscillator(), out=ac.createMediaStreamDestination();
        oscillator.connect(out);oscillator.start();await ac.resume();return out.stream;
      };
    });
    const old=await context.newPage();
    old.on('pageerror',e=>errors.push(e.message));
    await old.goto(origin+'/?page=todos&retained=1');
    await old.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await checkLoaded(old,released,()=>old.reload());await old.locator('.mobile-nav .library-link').waitFor();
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
    const page=await context.newPage();
    page.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
    // 这页模拟手机主屏独立版，录一条待归类原声，再验证升级后的本机队列。
    await page.goto(origin+'/?page=diary&retained=1');
    await checkLoaded(page,fixed,()=>page.reload());
    await page.locator('.nav-record').waitFor();
    assert.notEqual(await build(page),'211');
    assert.equal(await page.locator('meta[name=haoduoyu-shell-version]').getAttribute('content'),fixed.config.version);
    await page.waitForTimeout(900);
    await page.bringToFront();
    await page.locator('.mobile-nav [data-nav=notes]').click();
    await page.locator('#app-voice-button').waitFor();
    await page.locator('.mobile-nav [data-nav=diary]').click();
    await page.locator('.nav-record').click();
    await page.locator('.rl-full').waitFor();
    offline=true;await context.setOffline(true);await page.waitForTimeout(1800);
    await page.locator('.rl-full-done').click();
    await page.locator('[data-rl-action=kind-done]').click();
    await page.locator('.rl-after').waitFor({state:'detached'});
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
    await old.evaluate(()=>window.addEventListener('online',()=>{window.onlineProbe=true}));
    offline=false;await context.setOffline(false);
    await old.bringToFront();
    await old.waitForFunction(()=>window.onlineProbe);
    await old.locator('.mobile-nav .library-link').evaluate(node=>node.click());
    await old.waitForTimeout(2500);
    assert.equal(await build(old),'211');
    assert.equal(await old.evaluate(()=>window.keptDatabase.version),1);
    console.log('Reconnect attempts',attempts);
    assert.ok(attempts.includes('POST /api/v1/speech/transcribe'),'联网后新版重试转文字');
    assert.deepEqual(attempts.filter(path=>path.includes('/recordings')||path.includes('/note-entries')),[]);
    assert.deepEqual(await old.evaluate(readQueue,legacy),[]);
    assert.deepEqual(await old.evaluate(readQueue,modern),before);
    await recoverOld(page,old,context,attempts,async(legacyBefore,writes)=>{
      const checkRestart=async label=>{
        await old.evaluate(()=>window.dispatchEvent(new Event('online')));
        await old.waitForTimeout(900);
        const rows=await old.evaluate(readQueue,legacy);
        console.log(label,await build(old),rows.filter(row=>row.size).map(row=>row.id),writes());
        assert.deepEqual(rows,legacyBefore);
        assert.deepEqual(await old.evaluate(readQueue,modern),before);
        assert.deepEqual(writes(),[]);
      };
      // 原 211 标签页自然刷新后进入当前活动版本。
      await checkLoaded(old,fixed,()=>old.reload());
      await old.locator('.mobile-nav .library-link').waitFor();
      assert.equal(await build(old),await build(page));
      await checkRestart('Natural update');

      // 旧宿主彻底重载 211，仍用同一浏览器的真实本地库。
      // 普通重载会跟随活动的 212 外壳。模拟旧宿主重新打开 211 时只注销此隔离源的 worker，保留 IndexedDB。
      await old.evaluate(async()=>{for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();});
      await old.goto('about:blank');
      // 旧页还会在 online 时检查更新。让服务端继续提供 211，避免后台升级和负对照并发。
      current=released;
      await checkLoaded(old,released,()=>old.goto(origin+'/?page=todos&retained=1'));
      assert.equal(await build(old),'211');
      await old.locator('.mobile-nav .library-link').click();
      assert.equal(await build(old),'211');
      await checkRestart('Restart release');
    });
    refuseAudio=true;
    await quotaRestart(page,old,attempts);
    assert.deepEqual(errors,[]);
  } finally {
    await context.close(); server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
  }
};

// 从本次合成录音复制可解码的完整片段，按 211 的格式预置两条各两段的中断录音。
async function seedOld({modern,legacy,ids,askOnly}) {
  const open=name=>new Promise((resolve,reject)=>{
    const r=indexedDB.open(name,1);
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  const db=await open(modern);
  const sample=await new Promise(resolve=>{
    const get=db.transaction('pending').objectStore('pending').getAll();
    get.onsuccess=()=>resolve(get.result.find(row=>row.pick==='hold'));
  });
  db.close();
  const old=await open(legacy);
  await new Promise((resolve,reject)=>{
    const tx=old.transaction('pending','readwrite'), store=tx.objectStore('pending');
    for (const [i,id] of ids.entries()) {
      for (const seq of [1,2]) store.put({...sample,id:id+':'+seq,recordingId:id,seq,pick:i||askOnly?'ask':'rec',
        mode:'pick',localOnly:true,title:'合成分段'+i,startMs:(seq-1)*sample.durationMs});
      store.put({id:id+':finish',recordingId:id,owner:sample.owner,finish:true,localOnly:false});
    }
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
  old.close();
}
async function recoverOld(page,old,context,attempts,restartOld) {
  const ids=await page.evaluate(()=>[crypto.randomUUID(),crypto.randomUUID()]);
  await context.setOffline(true);
  await page.bringToFront();
  await page.evaluate(seedOld,{modern,legacy,ids});
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.locator('.rl-after').waitFor();
  await page.locator('[data-rl-action=kind-done]').click();
  await page.locator('.rl-after').waitFor({state:'detached'});
  await page.waitForTimeout(600);
  const before=await page.evaluate(readQueue,legacy);
  console.log('Recovered 211 multi-segment rec and ask',before);
  assert.equal(before.filter(row=>row.size>0).length,4);
  attempts.length=0;
  await context.setOffline(false);
  await old.bringToFront();
  await old.evaluate(()=>window.dispatchEvent(new Event('online')));
  await old.waitForTimeout(1700);
  console.log('211 after new page parked recovered audio',attempts);
  const writes=()=>attempts.filter(path=>path.includes('/recordings')||path.includes('/note-entries'));
  assert.deepEqual(writes(),[]);
  await page.bringToFront();
  await page.reload();
  await page.locator('.mobile-nav .library-link').click();
  const card=id=>page.locator('.rl-item[data-id="'+id+'"]');
  const recovery=page.locator('.rl-recovery');
  await recovery.locator('summary').waitFor();
  assert.deepEqual(await page.locator('.rl-kind-tabs button').allTextContents(),['全部','长录音','日记']);
  for(const id of ids) {
    await card(id).waitFor({state:'attached'});
    assert.equal(await card(id).isVisible(),false);
  }
  await recovery.locator('summary').click();
  for(const id of ids) await card(id).waitFor();
  await restartOld(before,writes);
  await page.bringToFront();
  await card(ids[0]).locator('.rl-title').click();
  await page.locator('[data-rl-action=listen-local]').click();
  for (const seq of [1,2]) await page.getByText('暂停回听 · 第 '+seq+' 段').waitFor();
  await old.evaluate(()=>window.dispatchEvent(new Event('online')));
  assert.deepEqual(await page.evaluate(readQueue,legacy),before);
  assert.deepEqual(writes(),[]);
  await page.locator('[data-rl-action=classify][data-id="'+ids[0]+'"][data-mode=long]:visible').last().click();
  for(let i=0;i<60 && !writes().some(path=>path.endsWith('/finish'));i++) await page.waitForTimeout(150);
  await old.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(800);
  console.log('Explicit long classification',writes());
  const base='/api/v1/recordings/'+ids[0];
  assert.deepEqual(writes(),['POST /api/v1/recordings','PUT '+base+'/segments/1','PUT '+base+'/segments/2','POST '+base+'/finish']);
  assert.deepEqual(await page.evaluate(readQueue,legacy),before.filter(row=>row.id.startsWith(ids[1]+':')));
}

async function checkLoaded(tab,expected,navigate) {
  const [html,js]=await Promise.all([navigate(),tab.waitForResponse(r=>new URL(r.url()).pathname==='/app.js')]);
  assert.equal(new URL(js.url()).searchParams.get('__shell'),expected.config.version);
  assert.equal(await tab.locator('meta[name=haoduoyu-shell-version]').getAttribute('content'),expected.config.version);
  for (const [path,response] of [['/',html],['/app.js',js]]) {
    const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
    const digest=hash(await response.body());
    assert.equal(digest,hash(expected.assets.get(path)),path);
    console.log('Verified actual response',await tab.locator('meta[name=haoduoyu-web-build]').getAttribute('content'),path,digest);
  }
}

// 两条旧 ask 第一次恢复，尚未写过任何保护。模拟浏览器中止首次保护事务和拒绝所有写入两种情况。
async function quotaRestart(page,old,attempts) {
  const [compact,blocked]=await page.evaluate(()=>[crypto.randomUUID(),crypto.randomUUID()]);
  const ids=[compact,blocked];
  await page.evaluate(seedOld,{modern,legacy,ids,askOnly:true});
  const before=await page.evaluate(readQueue,legacy);
  attempts.length=0;
  await page.evaluate(({compact,blocked})=>{
    window.failedGuards=[];
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(row,...args) {
      if (this.name==='pending' && (row.recordingId===blocked || (row.recordingId===compact && row.guard212))) {
        window.failedGuards.push([row.recordingId,Boolean(row.guard212)]);
        this.transaction.abort();return;
      }
      if (this.name==='pending' && row.recordingId===compact && row.finish) {
        this.transaction.addEventListener('complete',()=>{window.compactCommitted=true;});
      }
      return put.call(this,row,...args);
    };
    window.dispatchEvent(new Event('online'));
  },{compact,blocked});
  await page.locator('#rl-held-notice').filter({hasText:'尚未安全隔离'}).waitFor();
  await page.waitForFunction(id=>window.failedGuards.some(([key])=>key===id),compact);
  const warnings=await page.locator('#rl-held-notice').innerText();
  assert.match(warnings,/关闭旧版/);
  assert.match(warnings,/自动上传/);
  const rejected=await page.evaluate(()=>window.failedGuards);
  for (const id of ids) assert.ok(rejected.some(([key,full])=>key===id && full));
  assert.ok(rejected.some(([key,full])=>key===blocked && !full));
  await page.waitForFunction(()=>window.compactCommitted);
  const shielded=await page.evaluate(({compact,legacy})=>new Promise((resolve,reject)=>{
    const open=indexedDB.open(legacy);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result,get=db.transaction('pending').objectStore('pending').get(compact+':finish');
      get.onerror=()=>reject(get.error);
      get.onsuccess=()=>resolve(get.result?.owner?.startsWith('!'));db.close();
    };
  }),{compact,legacy});
  assert.equal(shielded,true);
  assert.equal(await page.locator('[data-rl-action=classify][data-id="'+blocked+'"]').count(),0);
  assert.deepEqual(await page.evaluate(readQueue,legacy),before);
  console.log('First protection failed, still open',warnings);
  await checkOldQueue(old,page,blocked,compact,attempts);
}

// 不改 211 脚本。观察旧页实际发起的 pending 读取和提交，区别没扫描、跳过和已归类。
function observeQueue({legacy,blocked,compact}) {
  const probe=window.queueProbe={online:0,reads:0,committed:[],rows:[]};
  window.addEventListener('online',()=>probe.online++);
  const {getAll,put}=IDBObjectStore.prototype;
  const isPending=store=>store.transaction.db.name===legacy && store.name==='pending';
  const relevant=row=>[blocked,compact].includes(row.recordingId);
  IDBObjectStore.prototype.getAll=function(...args) {
    const request=getAll.apply(this,args);
    if (isPending(this)) request.addEventListener('success',()=>{
      const rows=request.result.filter(relevant);
      probe.rows=rows.map(row=>[row.id,row.pick||row.mode||'finish',row.blob?.size]);
      if (rows.some(row=>row.recordingId===blocked && row.pick==='ask')) probe.reads++;
    });
    return request;
  };
  IDBObjectStore.prototype.put=function(row,...args) {
    const request=put.call(this,row,...args);
    if (isPending(this) && relevant(row)) {
      this.transaction.addEventListener('complete',()=>probe.committed.push([row.id,row.mode||'finish']));
    }
    return request;
  };
}
async function queueState() {
  const {held}=await navigator.locks.query();
  const root=document.getElementById('notes-recordings');
  return {build:document.querySelector('meta[name=haoduoyu-web-build]')?.content,
    visibility:document.visibilityState,connected:navigator.onLine,ready:root?.dataset.rlReady,verified:root?.dataset.rlDiary,
    locks:held.map(lock=>lock.name).filter(name=>name.startsWith('haoduoyu-recording:')),...window.queueProbe};
}
async function checkOldQueue(old,page,blocked,compact,attempts) {
  const writes=()=>attempts.filter(path=>path.includes('/recordings')||path.includes('/note-entries'));
  const base='/api/v1/recordings', lock='haoduoyu-recording:'+blocked;
  const pathOf=r=>new URL(r.url()).pathname;
  const log=async phase=>{
    const state=await old.evaluate(queueState);
    console.log(phase,JSON.stringify(state),writes());
    return state;
  };
  try {
    await old.bringToFront();
    await old.locator('#notes-recordings[data-rl-ready="1"][data-rl-diary="true"]').waitFor();
    await old.waitForFunction(()=>document.visibilityState==='visible' && navigator.onLine);
    assert.ok((await old.evaluate(queueState)).locks.includes(lock));
    await old.evaluate(observeQueue,{legacy,blocked,compact});
    // 211 收到 online 后先处理待传再读录音列表。必须看到实际读到未选的段，不能只断言暂时没有写入。
    await Promise.all([
      old.waitForResponse(r=>pathOf(r)===base && r.request().method()==='GET' && r.ok()),
      old.waitForFunction(()=>window.queueProbe.online>0 && window.queueProbe.reads>0),
      old.evaluate(()=>window.dispatchEvent(new Event('online')))
    ]);
    const guarded=await log('Locked 211 queue');
    assert.equal(guarded.build,'211');
    assert.ok(guarded.locks.includes(lock));
    assert.deepEqual(guarded.committed,[]);
    assert.deepEqual(writes(),[]);
    // 此处在新版中读库，避免把测试自身的读取当成 211 处理队列的证据。
    const before=await page.evaluate(readQueue,legacy);
    assert.equal(before.filter(row=>row.pick==='ask' && row.size && [compact,blocked].includes(row.id.split(':')[0])).length,4);
    await page.close({runBeforeUnload:false});
    // query() 只是瞬时快照。实际排队拿到同一把锁再立即归还，确认浏览器已清理被关页的持锁者。
    await old.evaluate(name=>navigator.locks.request(name,{signal:AbortSignal.timeout(10000)},()=>{}),lock);
    await old.waitForFunction(()=>document.visibilityState==='visible' && navigator.onLine);
    const released=await log('After forced close');
    assert.equal(released.build,'211');
    assert.ok(!released.locks.includes(lock));
    assert.deepEqual(writes(),[]);
    // 211 每次写入前都会复核登录。直接在旧页读取响应副本，保留原响应给应用。
    // 等两次上传结束再让 Chromium 用请求编号找正文时，正文可能已被释放。
    await old.evaluate(expected=>{
      const fetch=window.fetch;
      const accounts=window.queueProbe.accounts=[];
      window.fetch=async function(...args) {
        const response=await fetch.apply(this,args);
        if (new URL(response.url).pathname==='/api/v1/auth/me') {
          response.clone().json().then(({data})=>{
            accounts.push(response.ok && data?.login===true && data.recordingScope===expected);
          }).catch(()=>accounts.push(false));
        }
        return response;
      };
    },scope);
    // 旧页按默认归类，真正走过账号复核、登记和分段。服务拒收分段，避免销毁本机原声。
    const [registration,first,second]=await Promise.all([
      old.waitForRequest(r=>pathOf(r)===base && r.method()==='POST'),
      ...[1,2].map(seq=>old.waitForResponse(r=>pathOf(r)===base+'/'+blocked+'/segments/'+seq && r.request().method()==='PUT')),
      old.waitForResponse(r=>pathOf(r)==='/api/v1/auth/me' && r.request().method()==='GET' && r.ok()),
      old.waitForFunction(()=>window.queueProbe.accounts.length>=3),
      old.waitForFunction(({online,reads,id})=>window.queueProbe.online>online && window.queueProbe.reads>reads &&
        [1,2].every(seq=>window.queueProbe.committed.some(([key,mode])=>key===id+':'+seq && mode==='diary')),
        {online:released.online,reads:released.reads,id:blocked}),
      old.evaluate(()=>window.dispatchEvent(new Event('online')))
    ]);
    for (const request of [registration,first.request(),second.request()]) {
      assert.equal(request.headers()['x-recording-owner'],scope);
    }
    assert.equal(registration.postDataJSON().id,blocked);
    assert.equal(registration.postDataJSON().mode,'diary');
    assert.deepEqual([first.status(),second.status()],[503,503]);
    console.log('Verified 211 account, registration and both rejected segment responses',registration.postDataJSON().mode,first.status(),second.status());
    const processed=await log('Old page processed unprotected recording '+blocked+' only, protected '+compact);
    assert.equal(processed.build,'211');
    assert.ok(processed.accounts.length>=3 && processed.accounts.every(Boolean));
    assert.ok(!processed.committed.some(([key])=>key.startsWith(compact+':')));
    assert.deepEqual(writes(),['POST '+base,'PUT '+base+'/'+blocked+'/segments/1','PUT '+base+'/'+blocked+'/segments/2']);
    const audio=rows=>rows.filter(row=>row.size).map(({id,size})=>({id,size}));
    assert.deepEqual(audio(await old.evaluate(readQueue,legacy)),audio(before));
  } catch(error) {
    await log('Old-page queue failure');
    throw error;
  }
}
