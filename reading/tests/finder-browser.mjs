// node tests/finder-browser.mjs [截图目录]  小书童找书：点了才找、点了才存、存好出现在书架上。东京那头、云盘和书全是现编的。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {sampleEpub} from './formats-fixtures.mjs';

const dir=process.argv[2]||'artifacts/finder';
await mkdir(dir,{recursive:true});
const browser=await chromium.launch();
async function walk(width,height,mobile){
  const {origin,drive,env,close}=await startPreview();
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile});
  const page=await context.newPage(),errors=[],outside=[],sent=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{const u=new URL(r.url());if(!['blob:','data:'].includes(u.protocol)&&u.origin!==origin)outside.push(r.url());
    if(u.pathname.endsWith('/wishes')&&r.method()==='PUT')sent.push(r.postDataJSON());});
  let n=0;
  const shot=async name=>{
    await page.waitForTimeout(180);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'横向溢出 '+name);
    await page.screenshot({path:dir+'/'+width+'-'+String(++n).padStart(2,'0')+'-'+name+'.png'});
  };
  const desk=async body=>{
    const r=await fetch(origin+'/api/reading/finder',{method:'POST',body:JSON.stringify(body),
      headers:{'content-type':'application/json','x-reading-desk':'1',authorization:'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN}});
    assert.equal(r.status,200);
    return r.json();
  };
  const jobs=async()=>(await desk({action:'take'})).jobs,answer=(job,reply)=>desk({action:'answer',key:job.key,at:job.at,reply});
  // 页面隔几秒才看一次，这里关掉再打开，等于马上看。
  const box=page.locator('#panel'),again=async()=>{await box.getByRole('button',{name:'关闭',exact:true}).click();await open();};
  const open=async()=>{await page.click('#discover');await box.getByLabel('搜新书的书名或作者').fill('');await box.getByRole('button',{name:'查看找书请求'}).click();await box.getByLabel('要找的书').waitFor();};
  const book=title=>box.locator('.found',{hasText:'《'+title+'》'});

  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.getByRole('button',{name:'阅读《北方来信》',exact:true}).waitFor();
  assert.ok(!await page.locator('#find-more').isVisible(),'平时书架上没有这个入口');
  await page.fill('#query','夜航船');
  await page.locator('#find-more').waitFor();
  await shot('书架里没有');
  await page.waitForTimeout(700);
  assert.equal(sent.length,0,'只是在书架里搜，不会去外面找');

  // 点了才找。同一本不重复找。
  await page.click('#find-more');await box.getByRole('button',{name:'交给小书童排队查找'}).click();
  await box.getByText(/^正在找/).waitFor();
  assert.deepEqual(sent.map(s=>s.find?.text),['夜航船']);
  await shot('正在找');
  await box.getByLabel('要找的书').fill('夜航船');
  await box.getByRole('button',{name:'去找'}).click();
  await page.waitForTimeout(400);
  assert.equal(sent.length,1,'正在找的不再送一次');
  const [job]=await jobs();
  assert.equal(job.text,'夜航船');
  const item=(ref,title,more)=>({ref,title,author:'张某',language:'中文',format:'epub',size:412000,source:'wikisource',edition:'刻本整理',have:false,...more});
  await answer(job,{down:['gutenberg'],books:[item('w:1','夜航船'),item('d:aa','夜航船 注',{source:'drive',edition:'我的书/旧书'}),
    item('d:bb','夜航船 旧版',{source:'drive',format:'other'}),item('d:cc','北方来信',{source:'drive',have:true})]});
  await again();
  await book('夜航船').waitFor();
  assert.match(await box.innerText(),/维基文库 · EPUB · 402 KB/);
  assert.match(await box.innerText(),/张某 · 中文 · 刻本整理/);
  assert.match(await box.innerText(),/古登堡计划这次没连上/);
  assert.equal(await book('夜航船 旧版').getByRole('button').count(),0);
  await book('夜航船 旧版').getByText('这种格式书房还打不开').waitFor();
  await book('北方来信').getByText('书房里已经有了').waitFor();
  assert.equal((await jobs()).length,0,'找到了也不自己存');
  await shot('找到几本');

  // 存一本：先没写成，再试一次；关掉面板也会接着做，存好说一声，书架上就有。
  await book('夜航船').first().getByRole('button',{name:'存入书房'}).click();
  await box.getByText('正在存…').waitFor();
  let [save]=await jobs();
  assert.equal(save.key.split(':').slice(2).join(':'),'w:1');
  await answer(save,{done:'failed',reason:'drive'});
  await again();
  await box.getByText('云盘这次没有写进去，再试一次').waitFor();
  await shot('没存成');
  await box.getByRole('button',{name:'再试一次'}).click();
  await box.getByText('正在存…').waitFor();
  await box.getByRole('button',{name:'关闭',exact:true}).click();
  await page.fill('#query','');
  [save]=await jobs();
  drive.file('night','夜航船 - 张某.epub',sampleEpub({'备注.txt':'和别的合成书字节不同'}));
  await answer(save,{done:'saved'});
  await page.getByText('《夜航船》已存进书房').waitFor({timeout:15000});
  const card=page.getByRole('button',{name:/^阅读《夜航船/});
  await card.waitFor({timeout:15000});
  await shot('书架上有了');

  // 另一本加了密：说明原因，不再给「再试」。
  await open();
  await book('夜航船 注').getByRole('button',{name:'存入书房'}).click();
  await box.getByText('正在存…').waitFor();
  await answer((await jobs())[0],{done:'failed',reason:'locked'});
  await again();
  await book('夜航船 注').getByText('这份加了密，打不开，没有存').waitFor();
  assert.equal(await book('夜航船 注').getByRole('button').count(),0);
  await box.getByText('已存进书房，关掉面板就能在书架上看到').waitFor();

  // 没找到；清掉。
  await box.getByLabel('要找的书').fill('世上没有的书');
  await box.getByLabel('要找的书').press('Enter');
  await box.getByText(/^正在找/).waitFor();
  await answer((await jobs())[0],{books:[],down:[]});
  await again();
  await box.getByText('没有找到。换个写法，或者只写书名再试。').waitFor();
  await shot('没有找到');
  await box.getByRole('button',{name:'清掉'}).first().click();
  await box.getByText('世上没有的书').waitFor({state:'detached'});

  // 送不出去时说清楚，要找的字还在。
  await context.setOffline(true);
  await box.getByLabel('要找的书').fill('断网时找的');
  await box.getByRole('button',{name:'去找'}).click();
  await box.getByText('没有送出去，请检查网络再试一次。').waitFor();
  assert.equal(await box.getByLabel('要找的书').inputValue(),'断网时找的');
  await context.setOffline(false);
  await box.getByRole('button',{name:'关闭',exact:true}).click();

  await card.click();
  await page.locator('#reader:not([hidden]) #text p').first().waitFor();
  await shot('打开存好的书');
  assert.deepEqual(errors,[]);
  assert.deepEqual(outside,[],'网页自己不去外面找');
  await context.close();close();
  console.log('✓ '+width+' × '+height+' 找书走通');
}
// 网不好、那边没人接、三处都没连上、缺了几篇：每样都照实说，不多排，不给走不通的路。
async function rough(width,height,mobile){
  const {origin,drive,env,close}=await startPreview();
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile});
  const page=await context.newPage(),errors=[],box=page.locator('#panel'),state=box.locator('p[role=status]'),input=box.getByLabel('要找的书');
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  const desk=async body=>(await fetch(origin+'/api/reading/finder',{method:'POST',body:JSON.stringify(body),
    headers:{'content-type':'application/json','x-reading-desk':'1',authorization:'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN}})).json();
  const jobs=async()=>(await desk({action:'take'})).jobs,answer=(job,reply)=>desk({action:'answer',key:job.key,at:job.at,reply});
  // 时间往回拨。找到的时候记在 got 里，一起拨。
  const age=days=>{const at=new Date(Date.now()-days*86400000).toISOString();
    env.DB.raw.prepare("UPDATE matrix_idempotency SET created_at=?,response_json=CASE WHEN json_extract(response_json,'$.got') IS NULL THEN response_json ELSE json_set(response_json,'$.got',?) END WHERE actor LIKE 'reading-find:%'").run(at,at);};
  const wipe=()=>env.DB.raw.exec("DELETE FROM matrix_idempotency WHERE actor LIKE 'reading-find:%'");
  const open=async()=>{if(await box.evaluate(d=>d.open))await box.getByRole('button',{name:'关闭',exact:true}).click();
    await page.click('#discover');await box.getByLabel('搜新书的书名或作者').fill('');await box.getByRole('button',{name:'查看找书请求'}).click();await input.waitFor();await page.waitForTimeout(300);};
  const go=async text=>{await input.fill(text);await box.getByRole('button',{name:'去找'}).click();};
  const group=text=>box.locator('.answer').filter({has:page.getByRole('heading',{name:text,exact:true})}),row=title=>box.locator('.found',{hasText:'《'+title+'》'});
  const shot=async name=>{assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'横向溢出 '+name);await page.screenshot({path:dir+'/'+width+'-坏网-'+name+'.png'});};
  const item=(ref,title,more)=>({ref,title,author:'张某',language:'中文',format:'epub',size:0,source:'wikisource',edition:'共 12 篇，转成简体',have:false,...more});
  // reply 掐断写的回信（其实送到了），way 连送都没送到，read 连看也看不了，slow 让下一次看列表晚到，late 让下一次写晚走。
  const net={reply:0,way:0,read:0,slow:0,late:0},said=[];
  await page.route('**/api/reading/wishes',async r=>{
    if(r.request().method()==='PUT'){if(net.late){const wait=net.late;net.late=0;await new Promise(done=>setTimeout(done,wait));}if(net.way>0){net.way--;return r.abort();}if(net.reply>0){net.reply--;await r.fetch();return r.abort();}return r.continue();}
    if(net.read>0){net.read--;return r.abort();}
    if(net.slow){const wait=net.slow;net.slow=0;const old=await r.fetch();await new Promise(done=>setTimeout(done,wait));return r.fulfill({response:old});}
    return r.continue();
  });
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.exposeFunction('heard',text=>said.push(text));
  await page.evaluate(()=>{const panel=document.querySelector('#panel');new MutationObserver(()=>window.heard(panel.querySelector('p[role=status]')?.textContent||'')).observe(panel,{childList:true,characterData:true,subtree:true});});

  // 每一步都从空的开始，哪步坏了记下来，后面的照跑。
  const bad=[];
  const step=async(name,run)=>{
    Object.assign(net,{reply:0,way:0,read:0,slow:0,late:0});wipe();said.length=0;
    try{await open();await run();}
    catch(error){bad.push(name);console.log('✗ '+width+' '+name+'：'+String(error.message).split('\n').slice(0,4).join(' '));}
  };
  await step('送到了但回信断了，先核对，再说正在找',async()=>{
    net.reply=1;
    await go('夜航船');
    await page.waitForTimeout(400);
    await group('夜航船').getByText(/^正在找/).waitFor({timeout:5000});
    assert.equal(await input.inputValue(),'','送到了就清空');
    assert.ok(!said.some(text=>/没有送/.test(text)),'明明送到了却说：'+said);
    assert.equal((await jobs()).length,1);
  });
  await step('真的没送到，核对过才说，再点就好',async()=>{
    net.way=1;
    await go('山海经');
    await state.getByText('《山海经》刚才没有送到，再点一次就好。').waitFor();
    assert.equal(await input.inputValue(),'山海经');
    assert.equal((await jobs()).length,0);
    // 关掉再开，要找的字还在，照着说的点一次就行。
    await open();
    assert.equal(await input.inputValue(),'山海经');
    await box.getByRole('button',{name:'去找'}).click();
    await group('山海经').getByText(/^正在找/).waitFor();
    assert.equal((await jobs()).length,1);
  });
  await step('核对也连不上时说不知道，那边已经找好了再点也不多排',async()=>{
    net.reply=1;net.read=2;
    await go('水经注');
    await state.getByText(/^还没连上，不知道刚才送到没有/).waitFor();
    await shot('不知道送到没有');
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注')]});
    await box.getByRole('button',{name:'去找'}).click();
    await row('水经注').waitFor();
    assert.equal((await jobs()).length,0,'同一本没有再排一次');
    assert.equal(await group('水经注').count(),1);
  });
  await step('网一通自己对上，不用再点',async()=>{
    net.reply=1;net.read=2;
    await go('水经注');
    await state.getByText(/^还没连上，不知道刚才送到没有/).waitFor();
    await group('水经注').getByText(/^正在找/).waitFor({timeout:12000});
    assert.equal(await state.innerText(),'','核对上了就不再说没连上');
    assert.equal(await input.inputValue(),'');
    assert.equal((await jobs()).length,1);
  });
  await step('存书的回信断了，核对出来就是正在存',async()=>{
    await go('水经注');await group('水经注').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注'),item('w:4','水经注疏')]});
    await open();
    net.reply=1;
    await row('水经注疏').getByRole('button',{name:'存入书房'}).click();
    await row('水经注疏').getByText('正在存…').waitFor({timeout:5000});
    assert.deepEqual((await jobs()).map(j=>j.key.split(':').slice(2).join(':')),['w:4']);
  });
  await step('存书没送到说不清，那边又没存成：只说原因在下面，不说没送到',async()=>{
    await go('水经注');await group('水经注').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注')]});
    await open();
    net.reply=1;net.read=2;
    await row('水经注').getByRole('button',{name:'存入书房'}).click();
    await state.getByText(/^还没连上，不知道刚才送到没有/).waitFor();
    await answer((await jobs())[0],{done:'failed',reason:'locked'});
    await row('水经注').getByText('这份加了密，打不开，没有存').waitFor({timeout:12000});
    assert.equal(await state.innerText(),'这本还没存成，原因写在它下面。');
  });
  await step('网慢时连着点两本，都送过去',async()=>{
    await go('水经注');await group('水经注').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注甲'),item('w:4','水经注乙'),item('w:5','水经注丙')]});
    await open();
    net.late=900;
    await row('水经注甲').getByRole('button',{name:'存入书房'}).click();
    await row('水经注乙').getByRole('button',{name:'存入书房'}).click();
    await row('水经注乙').getByText('正在送过去…').waitFor();
    await row('水经注乙').getByText('正在存…').waitFor();
    await row('水经注甲').getByText('正在存…').waitFor();
    assert.equal((await jobs()).length,2);
    // 前一本没送到，后一本不硬送，按钮还给本人。
    await answer((await jobs()).find(j=>j.key.endsWith('w:4')),{done:'failed',reason:'busy'});
    await open();
    await row('水经注乙').getByRole('button',{name:'再试一次'}).waitFor();
    net.late=900;net.way=1;net.read=2;
    await row('水经注乙').getByRole('button',{name:'再试一次'}).click();
    await row('水经注丙').getByRole('button',{name:'存入书房'}).click();
    await row('水经注丙').getByRole('button',{name:'存入书房'}).waitFor({timeout:9000});
  });
  await step('连着点两本，第一本没送到：说清是哪一本，第二本送到了也不擦掉',async()=>{
    await go('水经注');await group('水经注').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注甲'),item('w:4','水经注乙')]});
    await open();
    net.late=900;net.way=1;
    await row('水经注甲').getByRole('button',{name:'存入书房'}).click();
    await row('水经注乙').getByRole('button',{name:'存入书房'}).click();
    await row('水经注乙').getByText('正在存…').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await state.innerText(),'《水经注甲》刚才没有送到，再点一次就好。');
    await row('水经注甲').getByRole('button',{name:'存入书房'}).click();
    await row('水经注甲').getByText('正在存…').waitFor();
    assert.equal(await state.innerText(),'');
  });
  await step('连着点三本：前两本都没送到就都说到；照提示再点、送到了的，那句收走',async()=>{
    await go('水经注');await group('水经注').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注甲'),item('w:4','水经注乙'),item('w:5','水经注丙')]});
    await open();
    const save=title=>row(title).getByRole('button',{name:'存入书房'}).click();
    net.late=700;net.way=2;
    for(const title of ['水经注甲','水经注乙','水经注丙'])await save(title);
    await row('水经注丙').getByText('正在存…').waitFor({timeout:15000});
    await page.waitForTimeout(300);
    assert.equal(await state.innerText(),'《水经注甲》刚才没有送到，再点一次就好。《水经注乙》刚才没有送到，再点一次就好。');
    // 乙又没送到，甲还在送的时候照提示再点乙。
    net.way=1;
    await save('水经注乙');await save('水经注甲');
    await state.getByText('没有收到回信').waitFor();
    net.late=6000;
    await state.getByText('《水经注乙》刚才没有送到，再点一次就好。').waitFor();
    await save('水经注乙');
    await row('水经注乙').getByText('正在存…').waitFor({timeout:15000});
    await page.waitForTimeout(300);
    assert.equal(await state.innerText(),'');
  });
  await step('没有等着的书时网站报错一次，那句话也自己收走；存一本等久了，说还在排队',async()=>{
    await go('水经注');await group('水经注').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注')]});
    age(.01);
    net.read=1;
    await open();
    await state.getByText('这会儿连不上，下面是上次看到的样子。').waitFor();
    await page.waitForFunction(()=>!document.querySelector('#panel p[role=status]').textContent,null,{timeout:9000});
    await row('水经注').getByRole('button',{name:'存入书房'}).click();
    await row('水经注').getByText('正在存…').waitFor();
    await page.evaluate(()=>{const now=Date.now;window.unshift=()=>{Date.now=now;};Date.now=()=>now()+360000;});
    await open();
    await row('水经注').getByText('还在排队，那边暂时没有来取，不用重复点').waitFor();
    await page.evaluate(()=>window.unshift());
  });
  await step('从书架搜索框回来看结果，不又找一遍；自己点「去找」照旧',async()=>{
    await go('夜航船');await group('夜航船').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','夜航船')]});
    age(.01);
    await box.getByRole('button',{name:'关闭',exact:true}).click();
    await page.fill('#query','夜航船');
    await page.click('#find-more');await box.getByRole('button',{name:'交给小书童排队查找'}).click();
    await state.getByText('这本找过了，就在下面。').waitFor();
    assert.deepEqual([await group('夜航船').count(),(await jobs()).length],[1,0]);
    await go('夜航船');
    await group('夜航船').getByText(/^正在找/).waitFor();
    assert.equal((await jobs()).length,1);
    await box.getByRole('button',{name:'关闭',exact:true}).click();
    await page.fill('#query','');
  });
  await step('网站一时报错：说明白下面是上次看到的，连上了自己收走；夹着看不见的字也送得到',async()=>{
    await go('夜航\u0002船');
    await group('夜航船').getByText(/^正在找/).waitFor();
    net.read=2;
    await open();
    await state.getByText('这会儿连不上，下面是上次看到的样子。').waitFor();
    await group('夜航船').waitFor();
    await page.waitForFunction(()=>!document.querySelector('#panel p[role=status]').textContent,null,{timeout:16000});
  });
  await step('别的设备存好的，打开这里就去把书架也刷新',async()=>{
    await go('水经注');await group('水经注').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注')]});
    await open();
    await row('水经注').getByRole('button',{name:'存入书房'}).click();
    await row('水经注').getByText('正在存…').waitFor();
    await box.getByRole('button',{name:'关闭',exact:true}).click();
    // 重新打开书房，这一页没见过「正在存」。
    await page.reload();await page.locator('#import:enabled').waitFor();await page.waitForTimeout(500);
    drive.file('water','水经注 - 张某.epub',sampleEpub({'备注.txt':'水经注，和别的合成书字节不同'}));
    await answer((await jobs())[0],{done:'saved'});
    await open();
    await row('水经注').getByText('已存进书房，关掉面板就能在书架上看到').waitFor();
    await box.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByRole('button',{name:/^阅读《水经注/}).waitFor({timeout:4000});
    await page.evaluate(()=>{const panel=document.querySelector('#panel');new MutationObserver(()=>window.heard(panel.querySelector('p[role=status]')?.textContent||'')).observe(panel,{childList:true,characterData:true,subtree:true});});
  });
  await step('刚打开就点，晚到的旧列表不盖掉「正在存」；缺了几篇照实说',async()=>{
    await go('水经注');await group('水经注').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:3','水经注'),item('w:4','水经注疏')]});
    await open();
    net.slow=1500;
    await open();
    await row('水经注').first().getByRole('button',{name:'存入书房'}).click();
    await row('水经注').first().getByText('正在存…').waitFor();
    await page.waitForTimeout(1700);
    assert.equal(await row('水经注').first().getByRole('button').count(),0,'旧列表把「正在存」盖回去了');
    await row('水经注疏').getByRole('button',{name:'存入书房'}).click();
    await row('水经注疏').getByText('正在存…').waitFor();
    for(const job of await jobs())await answer(job,{done:'saved',missing:job.key.endsWith('w:4')?2:undefined});
    await open();
    await row('水经注疏').getByText('已存进书房，缺 2 篇，篇名写在书的最后一页').waitFor({timeout:3000});
    await row('水经注').first().getByText('已存进书房，关掉面板就能在书架上看到').waitFor();
    await shot('缺了几篇');
  });
  await step('前面几本找完了，「还没找完」那句自己收走',async()=>{
    for(const text of ['甲书','乙书','丙书']){await go(text);await group(text).waitFor();}
    await go('丁书');
    await state.getByText('前面几本还没找完，等一等再找下一本。').waitFor();
    for(const job of await jobs())await answer(job,{down:[],books:[item('w:9',job.text)]});
    await group('甲书').locator('.found').waitFor({timeout:9000});
    assert.equal(await state.innerText(),'');
    assert.equal(await input.inputValue(),'丁书');
  });
  await step('三本一直没人接，过几天还能找新的，排着的也还在；刚说的话不被擦掉',async()=>{
    for(const text of ['甲书','乙书','丙书']){await go(text);await group(text).waitFor();}
    await go('丁书');
    await state.getByText('前面几本还没找完，等一等再找下一本。').waitFor();
    await page.waitForTimeout(5500);
    assert.match(await state.innerText(),/前面几本还没找完/);
    age(4);
    await box.getByRole('button',{name:'去找'}).click();
    await group('丁书').getByText(/^正在找/).waitFor({timeout:3000});
    assert.deepEqual((await jobs()).map(j=>j.text).sort(),['甲书','乙书','丙书','丁书'].sort());
  });
  await step('三处都没连上，只说没连上，给再试；再试换掉那一条',async()=>{
    await go('丁书');await group('丁书').waitFor();
    await answer((await jobs())[0],{down:['drive','wikisource','gutenberg'],books:[]});
    await open();
    await group('丁书').getByText('三处这次都没连上，还不知道有没有这本。').waitFor({timeout:3000});
    assert.ok(!/没有找到|换个写法/.test(await group('丁书').innerText()));
    await shot('三处都没连上');
    await group('丁书').getByRole('button',{name:'再试一次'}).click();
    await group('丁书').getByText(/^正在找/).waitFor();
    assert.equal(await group('丁书').count(),1);
    // 只有一处没连上：那处不知道，和别处没有，分开说。
    await answer((await jobs())[0],{down:['wikisource'],books:[]});
    await open();
    await group('丁书').getByText('维基文库这次没连上，那边有没有还不知道。你的云盘、古登堡计划里没有。').waitFor();
    await shot('一处没连上');
    await group('丁书').getByRole('button',{name:'再试一次'}).click();
    await group('丁书').getByText(/^正在找/).waitFor();
  });
  await step('几天前找到的，那边已经不留了，让再找一次',async()=>{
    await go('丁书');await group('丁书').waitFor();
    await answer((await jobs())[0],{down:[],books:[item('w:5','丁书')]});
    age(4);
    await open();
    await group('丁书').getByText('这是几天前找的，要存的话再找一次。').waitFor({timeout:3000});
    assert.equal(await row('丁书').getByRole('button').count(),0);
    await shot('几天前找的');
    await group('丁书').getByRole('button',{name:'再找一次'}).click();
    await group('丁书').getByText(/^正在找/).waitFor();
    assert.equal(await group('丁书').count(),1);
  });
  assert.deepEqual(bad,[],'没走通的步骤');
  assert.deepEqual(errors,[]);
  await context.close();close();
  console.log('✓ '+width+' × '+height+' 断网、过期、没连上都说得清');
}
const sizes=[[1360,900,false],[390,844,true],[320,640,true]];
try{
  for(const size of sizes.filter(s=>!process.env.WIDTH||s[0]===+process.env.WIDTH)){
    if(process.env.PART!=='rough')await walk(...size);
    if(process.env.PART!=='walk'&&size[0]!==320)await rough(...size);
  }
}finally{await browser.close();}
