// node tests/sync-browser.mjs  两台设备同步。先 node build.mjs。云盘、收件程序、书和笔记全是合成的。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {excerpts,mergeRecords,recordsText} from '../desk.mjs';
import {sha} from './server-drive-fixture.mjs';

const {origin,close,drive,env}=await startPreview(),browser=await chromium.launch();
const vault=new Map(),errors=[];
// 假的东京收件程序：取走、合并、写进假云盘、销账。和真脚本用同一份计算。
async function desk(){
  const call=async body=>{
    const r=await fetch(origin+'/api/reading/desk',{method:'POST',body:JSON.stringify(body),
      headers:{'content-type':'application/json','x-reading-desk':'1',authorization:'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN}});
    assert.equal(r.status,200);
    return r.json();
  };
  const {events}=await call({action:'pull'}),node=drive.nodes.get('records');
  const merged=mergeRecords(node?node.body.toString():null,events),{out,file}=await excerpts(merged.file,async n=>vault.get(n)??null,origin);
  for(const [name,{text}] of out)vault.set(name,text);
  const body=Buffer.from(recordsText(file));
  if(!node){drive.folder('kept','阅读记录','shelf');drive.file('records','records.json',body,'kept');}
  else Object.assign(node,{body,size:String(body.length),sha256Checksum:sha(body)});
  if(merged.keys.length)await call({action:'ack',keys:merged.keys});
  return {taken:events.length,file};
}
async function device(width,height,hash=''){
  const context=await browser.newContext({viewport:{width,height}}),page=await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror',e=>errors.push(e.message));
  const home=async(at='')=>{await page.goto('about:blank');await page.goto(origin+'/reading/'+at);await page.locator('#import:enabled').waitFor();};
  await home(hash);
  const pick=async(quote,act)=>{
    const item=page.locator('.pick-menu:not([hidden]) [data-act='+act+']');
    // 正文刚换上时选字还不弹菜单，隔一下再选一次。
    for(let i=0;i<5&&!await item.isVisible();i++){
      await page.evaluate(quote=>{
        const p=[...document.querySelectorAll('#text p')].find(p=>p.textContent.includes(quote)),n=p.firstChild,at=n.data.indexOf(quote);
        getSelection().removeAllRanges();
        getSelection().setBaseAndExtent(n,at,n,at+quote.length);
      },quote);
      await page.waitForTimeout(500);
    }
    await item.click();
  };
  const notes=()=>page.evaluate(async()=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'))||{};
    if(!name)return [];
    const db=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);});
    const all=await new Promise(r=>{db.transaction('notes').objectStore('notes').getAll().onsuccess=e=>r(e.target.result);});
    db.close();
    return all.map(n=>n.kind+':'+(n.thought||n.source.quote)).sort();
  });
  const until=async(want,why)=>{
    for(let i=0;i<60;i++){if(JSON.stringify(await notes())===JSON.stringify([...want].sort()))return;await page.waitForTimeout(150);}
    assert.deepEqual(await notes(),[...want].sort(),why);
  };
  const read=async()=>{
    await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
    await page.locator('#text h1').waitFor();
    // 微信读书读过一半的书，第一次打开会问从哪里开始，稍晚才弹出来。
    await page.getByRole('button',{name:'从头看'}).click({timeout:1500}).catch(()=>{});
  };
  const sent=()=>page.waitForResponse(r=>r.url().endsWith('/api/reading/sync')&&r.request().method()==='PUT'&&r.status()===200,{timeout:25000});
  // 在笔记面板里改某一条想法。
  const edit=async(old,next)=>{
    await page.click('#shelf-companion');
    await page.locator('.companion article',{hasText:old}).getByRole('button',{name:'编辑'}).click();
    await page.getByLabel('我的想法').fill(next);
    await page.getByRole('button',{name:'保存',exact:true}).click();
    await page.getByText(/^已(保存|记下)/).first().waitFor();
  };
  const shut=async()=>{const x=page.locator('dialog.companion[open]').getByRole('button',{name:'关闭',exact:true});if(await x.count())await x.click();};
  return {page,context,home,pick,notes,until,read,sent,edit,shut};
}
try{
  const a=await device(1100,800);
  await a.read();
  let up=a.sent();
  await a.pick('潮平两岸阔','mark');
  await a.pick('最适合把旧网拿出来补一补','keep');
  await a.pick('他自己先笑了','think');
  await a.page.getByLabel('我的想法').fill('写得真好');
  await a.page.getByRole('button',{name:'保存',exact:true}).click();
  await up;
  // 还没写进云盘时，另一台就能看到。
  const three=['mark:潮平两岸阔','excerpt:最适合把旧网拿出来补一补','thought:写得真好'];
  await a.page.waitForTimeout(3200);
  const b=await device(390,844);
  await b.until(three,'手机看到电脑记的');
  // 东京取走、写进云盘、销账；第三台只靠云盘也看得到。
  let run=await desk();
  assert.ok(run.taken>=3);
  assert.equal((await desk()).taken,0,'取过的不再有');
  assert.match(vault.get('潮汐笔记.md'),/> 最适合把旧网拿出来补一补/);
  const c=await device(800,700);
  await c.until(three,'新设备从云盘拿到全部');
  await c.context.close();
  // 从 Obsidian 的链接回到原文。
  const link=/#note=[\w-]+/.exec(vault.get('潮汐笔记.md'))[0];
  const d=await device(900,700,link);
  await d.page.locator('[data-located]').getByText(/最适合把旧网/).waitFor();
  await d.context.close();
  console.log('✓ 三台设备都看得到，云盘和摘抄都写好，链接能回原文');

  // 两台都断网，各改同一条，再各自联网。
  await a.shut();
  await a.home();
  for(const x of [a,b])await x.context.setOffline(true);
  await a.edit('写得真好','电脑上改的');await a.shut();
  await b.edit('写得真好','手机上改的');await b.shut();
  assert.ok((await a.notes()).includes('thought:电脑上改的'),'断网时先存在本机');
  up=a.sent();await a.context.setOffline(false);await up;
  up=b.sent();await b.context.setOffline(false);await up;
  await b.page.waitForTimeout(400);
  const four=['mark:潮平两岸阔','excerpt:最适合把旧网拿出来补一补','thought:手机上改的','thought:电脑上改的'];
  await b.until(four,'两份都在');
  await a.home();await a.until(four,'另一台也是两份');
  await desk();
  await a.home();await b.home();
  await a.until(four);await b.until(four);
  console.log('✓ 同一条两边都改：两份都留下，再合并几次也不多出来');

  // 一台删掉，另一台跟着没有。
  await a.page.click('#shelf-companion');
  await a.page.getByText('两台设备同时改过同一条').waitFor();
  up=a.sent();
  await a.page.locator('.companion article',{hasText:'两台设备同时改过'}).getByRole('button',{name:'删除',exact:true}).click();
  await a.page.getByRole('button',{name:'确认删除'}).click();
  await up;
  await a.shut();
  await desk();
  await b.home();
  await b.until(four.filter(x=>x!==(four.find(y=>y.includes('电脑上改的')))),'删掉的一起没有');
  console.log('✓ 删除也同步');

  // 进度：接着读；两边各读各的，打开时问一次。
  await a.read();
  await a.page.click('#next');await a.page.getByRole('heading',{name:'第二章 灯塔'}).waitFor();
  await a.page.waitForTimeout(1000);
  up=a.sent();await a.page.click('#back');await up;
  await b.home();
  await b.page.waitForTimeout(500);
  await b.page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await b.page.getByRole('heading',{name:'第二章 灯塔'}).waitFor();
  await b.page.click('#back');
  await b.page.waitForTimeout(1500);
  await a.home();await a.page.waitForTimeout(500);
  for(const x of [a,b])await x.context.route('**/api/reading/sync',r=>r.abort());
  for(const [x,to] of [[a,'#prev'],[b,'#next']]){
    await x.page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
    await x.page.locator('#text h1').waitFor();
    await x.page.click(to);await x.page.waitForTimeout(1200);await x.page.click('#back');await x.page.waitForTimeout(300);
  }
  up=a.sent();await a.context.unroute('**/api/reading/sync');await a.home();await up;
  up=b.sent();await b.context.unroute('**/api/reading/sync');await b.home();await up;
  await desk();
  await a.home();await a.page.waitForTimeout(600);
  await a.page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await a.page.getByText('两台设备都读过这本，位置不一样。').waitFor();
  await a.page.locator('#panel-body').getByRole('button',{name:/^第 1 节/}).click();
  await a.page.getByRole('heading',{name:'第一章 退潮'}).waitFor();
  up=a.sent();await a.page.click('#back');await up;
  await b.home();await b.page.waitForTimeout(600);
  await b.page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await b.page.getByRole('heading',{name:'第一章 退潮'}).waitFor();
  console.log('✓ 进度接着读；两边都读过时问一次，选过就不再问');
  await a.context.close();await b.context.close();

  // 书一直开着没退出，另一台接着读到更后面，东京也合并过了：再翻几页，那一处和最远处都还在，打开时会问。
  const e=await device(390,844),f=await device(1100,800);
  const pass=async x=>{await x.page.evaluate(()=>dispatchEvent(new Event('online')));await x.page.waitForTimeout(1900);};
  const turn=async(x,to,id='#next')=>{
    if(id==='#next')await x.page.click(id);else{await x.page.click('#toc');await x.page.locator('#panel').getByText(to).click();}
    await x.page.getByRole('heading',{name:to}).waitFor();await x.page.waitForTimeout(1000);
  };
  await e.read();await turn(e,'第二章 灯塔','#toc');await pass(e);
  await f.home();await f.read();await turn(f,'第六章 归港','#toc');
  up=f.sent();await f.page.click('#back');await up;
  await turn(e,'第三章 旧网');
  up=e.sent();await pass(e);await up;
  await desk();
  await turn(e,'第四章 来信');await pass(e);await desk();
  await turn(e,'第五章 远行');await pass(e);
  up=e.sent();await e.page.click('#back');await e.page.waitForTimeout(300);await pass(e);await up.catch(()=>{});
  const place=JSON.parse(drive.nodes.get('records').body.toString()).records.find(r=>r.id.startsWith('p:')).data;
  assert.deepEqual([place.other?.chapter,place.reach?.chapter],[5,5],'另一台读到的第六章还记着');
  await f.home();await f.page.waitForTimeout(600);
  await f.page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await f.page.getByText('两台设备都读过这本，位置不一样。').waitFor();
  await f.page.locator('#panel-body').getByRole('button',{name:/^第 6 节/}).click();
  await f.page.getByRole('heading',{name:'第六章 归港'}).waitFor();
  up=f.sent();await f.page.click('#back');await up;await desk();
  await e.home();await e.page.waitForTimeout(600);await e.read();
  await e.page.getByRole('heading',{name:'第六章 归港'}).waitFor();
  assert.equal(await e.page.getByText('两台设备都读过这本').isVisible(),false,'选过就不再问');
  console.log('✓ 书一直开着，也盖不掉另一台读到的地方');

  // 正在上传时删掉划线：不会自己回来。
  await e.page.click('#back');await f.home();await f.read();
  await turn(f,'第八章 天亮','#toc');
  let started;const uploading=new Promise(r=>{started=r;});
  await f.context.route('**/api/reading/sync',async r=>{if(r.request().method()==='PUT'){started();await new Promise(k=>setTimeout(k,1500));}await r.continue();});
  await f.pick('山雨初霁','mark');await uploading;
  const drawn=()=>f.notes().then(all=>all.includes('mark:山雨初霁'));
  assert.ok(await drawn());
  const spot=await f.page.evaluate(q=>{
    const n=[...document.querySelectorAll('#text p')].find(p=>p.textContent.includes(q)).firstChild,i=n.data.indexOf(q),r=document.createRange();
    getSelection().removeAllRanges();r.setStart(n,i+1);r.setEnd(n,i+2);const b=r.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2];
  },'山雨初霁');
  await f.page.mouse.click(...spot);
  await f.page.locator('.pick-menu:not([hidden]) [data-act=unmark]').click();
  await f.page.waitForTimeout(6000);
  assert.ok(!await drawn(),'删掉的不回来');
  await f.context.unroute('**/api/reading/sync');
  await pass(f);await desk();await f.home();await e.home();
  assert.ok(!await drawn()&&!(await e.notes()).includes('mark:山雨初霁'),'重开、换一台也没有');
  console.log('✓ 上传途中删掉的不会回来');

  // 网站 334 及以前写的笔记没有建立时间和类别，手打的原文带着 manual：升级后另一台一条不少，原来那条原样不动。
  const old=[{id:'old-334-note-1',revision:1,updated:1700000000000,thought:'334 上写的感悟',ai:'',question:'',source:{bookId:'local-x',title:'旧书',author:'',chapter:0,chapterTitle:'',offset:0,paragraph:null,quote:'旧书里的一句'},later:{以后:'才有的字段'},review:true},
    {id:'old-334-note-2',revision:3,updated:1700000000001,thought:'手打的那条',ai:'',question:'',manual:true,source:{bookId:'local-x',title:'旧书',author:'',chapter:0,chapterTitle:'',offset:0,paragraph:null,quote:'手打的原文'}}];
  const raw=(x,add=[])=>x.page.evaluate(async add=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'));
    const db=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);}),store=db.transaction('notes','readwrite').objectStore('notes');
    for(const note of add)store.put(note);
    const all=await new Promise(r=>{store.getAll().onsuccess=e=>r(e.target.result);});
    db.close();
    return all.filter(n=>n.id.startsWith('old-334')).sort((a,b)=>a.id<b.id?-1:1);
  },add);
  await raw(e,old);
  up=e.sent();await e.home();await up;await desk();
  await f.home();
  for(let i=0;i<40&&(await raw(f)).length<2;i++)await f.page.waitForTimeout(150);
  const fields=n=>[n.thought,n.source.quote,n.manual,n.later,n.review];
  assert.deepEqual((await raw(f)).map(fields),old.map(fields),'不认得的字段也带过来');
  assert.deepEqual(await raw(e),old,'原来那台上的一个字段都没变');
  await f.edit('手打的那条','接着旧的写');await f.shut();await f.edit('334 上写的感悟','334 上写的感悟，另一台补');await f.shut();
  await f.page.waitForTimeout(3500);await e.home();
  for(let i=0;i<40&&!(await raw(e)).some(n=>n.thought==='接着旧的写');i++)await e.page.waitForTimeout(150);
  for(let i=0;i<40&&!(await raw(e))[0].thought.includes('补');i++)await e.page.waitForTimeout(150);
  assert.deepEqual((await raw(e)).map(fields).map(([,q,...more],i)=>[q,...more]),old.map(fields).map(([,q,...more])=>[q,...more]),'在另一台改完再回来，字段都在');
  assert.deepEqual((await raw(e)).map(n=>n.thought),['334 上写的感悟，另一台补','接着旧的写']);
  console.log('✓ 334 写的旧笔记，另一台也有');

  // 上传不成：别的设备的改动照样收，过一会儿自己再传，不用断网重连。
  await e.context.route('**/api/reading/sync',r=>r.request().method()==='PUT'?r.fulfill({status:507,contentType:'application/json',body:'{"error":"SYNC_FULL"}'}):r.continue());
  await e.page.clock.install();
  await e.edit('334 上写的感悟，另一台补','没传上去的改动');await e.shut();
  await f.edit('接着旧的写','另一台新改的');await f.shut();
  await f.page.waitForTimeout(3200);
  await e.page.evaluate(()=>dispatchEvent(new Event('online')));await e.page.clock.runFor(1000);
  for(let i=0;i<40&&!(await raw(e)).some(n=>n.thought==='另一台新改的');i++)await e.page.waitForTimeout(100);
  assert.deepEqual((await raw(e)).map(n=>n.thought),['没传上去的改动','另一台新改的'],'没传上去的不动，别人的照收');
  await e.context.unroute('**/api/reading/sync');
  up=e.sent();await e.page.clock.runFor(700000);await up;
  await f.home();
  for(let i=0;i<40&&!(await raw(f)).some(n=>n.thought==='没传上去的改动');i++)await f.page.waitForTimeout(100);
  assert.ok((await raw(f)).some(n=>n.thought==='没传上去的改动'));
  console.log('✓ 上传不成时照样收，过一会儿自己再传');

  // 云盘读不出来：不说已经同步，本机的照样传、照样在；恢复后不用重开，自己补上。
  await desk();
  const real=drive.reply,line=async d=>{await d.page.click('#shelf-companion');const text=await d.page.locator('.sync-line').innerText();await d.shut();return text;};
  drive.reply=async()=>new Response(null,{status:500});
  const j=await device(1000,800);
  await j.page.clock.install();
  await j.home();
  assert.match(await line(j),/云盘暂时读不出来，还没有同步好/);
  assert.equal((await raw(j)).length,0);
  await f.edit('没传上去的改动','云盘坏着时写的');await f.shut();
  await f.home();
  assert.match(await line(f),/云盘暂时读不出来/);
  assert.deepEqual((await raw(f)).map(n=>n.thought).sort(),['云盘坏着时写的','另一台新改的'],'本机的还在，没有被上次存的旧版盖掉');
  const count=(await f.notes()).length;
  drive.reply=real;
  await j.page.clock.runFor(45000);
  for(let i=0;i<60&&!(await raw(j)).some(n=>n.thought==='云盘坏着时写的');i++)await j.page.waitForTimeout(150);
  assert.deepEqual((await raw(j)).map(n=>n.thought).sort(),(await raw(f)).map(n=>n.thought).sort(),'自己补齐');
  assert.equal(await line(j),'手机和电脑已同步。');
  await desk();await f.home();await f.page.waitForTimeout(1500);
  assert.equal((await f.notes()).length,count,'没有多出旧的那份');
  console.log('✓ 云盘读不出来时照实说，恢复后自己补上');

  // 书童问的、送过素材的：甲写，乙改，再回到甲，都还在。没有这两样的旧数据传回来，本机的也不会被抹掉。
  const talk={source:{bookId:'weread-1001',title:'潮汐笔记',author:'小舟',chapter:0,chapterTitle:'第一章 退潮',offset:0,paragraph:null,quote:''},
    thought:'甲说的原话',ai:'',kind:'thought',question:'老周为什么不急？',review:true,material:'saved',delivery:'saved'};
  const id='old-334-'+crypto.randomUUID(),mine=async d=>(await raw(d)).find(n=>n.id===id);
  const settled=async(d,ok,why)=>{for(let i=0;i<60&&!ok(await mine(d));i++)await d.page.waitForTimeout(150);const n=await mine(d);assert.ok(ok(n),why+' '+JSON.stringify(n));return n;};
  const g=await device(1000,800),h=await device(390,844);
  await g.page.evaluate(async({talk,id})=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'));
    const db=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);}),tx=db.transaction('notes','readwrite');
    tx.objectStore('notes').put({...talk,id,revision:1,created:Date.now(),updated:Date.now()});
    await new Promise(r=>{tx.oncomplete=r;});db.close();
  },{talk,id});
  up=g.sent();await g.home();await up;
  await desk();
  await h.home();
  await settled(h,n=>n?.review===true&&n.material==='saved','乙收到时标记都在');
  up=h.sent();await h.edit('甲说的原话','乙补了一句');await up;
  await h.page.locator('.companion article',{hasText:'乙补了一句'}).getByText('小书童问 · 老周为什么不急？').waitFor();
  assert.equal(await h.page.getByText('我的问题 · 老周为什么不急？').count(),0);
  await h.shut();await desk();
  await g.home();
  await settled(g,n=>n?.thought==='乙补了一句'&&n.review===true&&n.material==='saved'&&n.question===talk.question,'回到甲');
  await g.page.click('#shelf-companion');
  const shown=g.page.locator('.companion article',{hasText:'乙补了一句'});
  await shown.getByText('小书童问 · 老周为什么不急？').waitFor();
  await shown.getByText('已送进素材').waitFor();
  await g.shut();
  const cloudCopy=JSON.parse(drive.nodes.get('records').body.toString()).records.find(r=>r.id==='n:'+id);
  assert.deepEqual([cloudCopy.data.review,cloudCopy.data.material],[true,'saved'],'云盘里也有');
  // 有一台把两样都弄丢了又传上来：甲收下改动，标记还在，并把它补回云盘。
  const {review:_r,material:_m,...bare}=cloudCopy.data;
  const node=drive.nodes.get('records'),file=JSON.parse(node.body.toString()),row=file.records.find(r=>r.id==='n:'+id);
  Object.assign(row,{past:[...row.past,row.stamp],stamp:'old-client-'+Date.now(),at:Date.now(),data:{...bare,thought:'旧端改的'}});
  const body=Buffer.from(recordsText(file));
  Object.assign(node,{body,size:String(body.length),sha256Checksum:sha(body),version:String(Date.now()),modifiedTime:new Date().toISOString()});
  up=g.sent();
  await g.home();
  await settled(g,n=>n?.thought==='旧端改的'&&n.review===true&&n.material==='saved','旧端缺字段');
  await g.page.waitForTimeout(3200);await g.page.evaluate(()=>dispatchEvent(new Event('online')));
  await up;await desk();
  const healed=JSON.parse(drive.nodes.get('records').body.toString()).records.find(r=>r.id==='n:'+id).data;
  assert.deepEqual([healed.thought,healed.review,healed.material],['旧端改的',true,'saved'],'云盘那份补回来了');
  console.log('✓ 书童问的、送过素材的：甲到乙再回甲都不变');

  // 两台都存着第一版；改成第二版已收走，另一台还没看到；这时云盘坏了，又改成第三版。早就改掉的第一版不能重新冒出来。
  const versions=async d=>(await d.notes()).filter(n=>/第[一二三]稿/.test(n)).map(n=>n.slice(-3));
  up=f.sent();await f.edit('云盘坏着时写的','第一稿');await f.shut();await up;await desk();await f.home();await j.home();
  for(let i=0;i<60&&!(await versions(j)).length;i++)await j.page.waitForTimeout(150);
  assert.deepEqual(await versions(j),['第一稿']);
  up=f.sent();await f.edit('第一稿','第二稿');await f.shut();await up;await desk();
  drive.reply=async()=>new Response(null,{status:500});
  up=f.sent();await f.edit('第二稿','第三稿');await f.shut();await up;
  await j.home();await j.page.waitForTimeout(2000);
  assert.equal((await versions(j)).length,1,'坏着时另一台不会同时有两版');
  assert.deepEqual(await versions(f),['第三稿']);
  drive.reply=real;
  await j.home();
  for(let i=0;i<60&&(await versions(j))[0]!=='第三稿';i++)await j.page.waitForTimeout(150);
  await desk();await f.home();await j.home();await j.page.waitForTimeout(1500);
  assert.deepEqual([await versions(f),await versions(j)],[['第三稿'],['第三稿']]);
  assert.ok(!JSON.parse(drive.nodes.get('records').body.toString()).records.some(r=>/第[一二]稿/.test(r.data?.thought)),'云盘里也没有旧稿');
  console.log('✓ 云盘坏着时，早就改掉的旧稿不会在另一台冒出来');

  // 还开着没关的旧页面（请求里没有新标记）：收不到也传不出，改动留在它本机；重新打开成新页面就自己补传。
  await j.context.route('**/api/reading/sync',r=>{const {'x-reading-sync':_,...headers}=r.request().headers();return r.continue({headers});});
  up=f.sent();await f.edit('第三稿','新页面写的');await f.shut();await up;
  await j.home();await j.edit('第三稿','旧页面写的');await j.shut();
  await j.page.waitForTimeout(3500);
  const texts=async d=>(await d.notes()).filter(n=>/页面写的|第三稿/.test(n)).map(n=>n.split(':').at(-1)).sort();
  assert.deepEqual(await texts(j),['旧页面写的'],'旧页面没有收');
  await f.home();await f.page.waitForTimeout(800);
  assert.deepEqual(await texts(f),['新页面写的'],'旧页面没有传出来');
  up=j.sent();await j.context.unroute('**/api/reading/sync');await j.home();await up;await f.home();
  for(let i=0;i<60&&(await texts(f)).length<2;i++)await f.page.waitForTimeout(150);
  assert.deepEqual([await texts(f),await texts(j)],[['新页面写的','旧页面写的'].sort(),['新页面写的','旧页面写的'].sort()],'换成新页面后两份都在');
  console.log('✓ 没关的旧页面不收不发，重新打开后自己补传');
  assert.deepEqual(errors,[]);
}catch(error){if(process.env.SHOT)for(const [i,c] of browser.contexts().entries())for(const p of c.pages())await p.screenshot({path:process.env.SHOT+i+'.png'}).catch(()=>{});throw error;}
finally{await browser.close();close();}
