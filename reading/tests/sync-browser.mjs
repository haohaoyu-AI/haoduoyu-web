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
  page.setDefaultTimeout(9000);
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
  const sent=()=>page.waitForResponse(r=>r.url().endsWith('/api/reading/sync')&&r.request().method()==='PUT'&&r.status()===200);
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
  assert.deepEqual(errors,[]);
}catch(error){if(process.env.SHOT)for(const [i,c] of browser.contexts().entries())for(const p of c.pages())await p.screenshot({path:process.env.SHOT+i+'.png'}).catch(()=>{});throw error;}
finally{await browser.close();close();}
