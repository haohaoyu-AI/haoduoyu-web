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
  const open=async()=>{await page.click('#import');await box.getByRole('button',{name:'让小书童去找'}).click();await box.getByLabel('要找的书').waitFor();};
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
  await page.click('#find-more');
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
const sizes=[[1360,900,false],[390,844,true],[320,640,true]];
for(const size of sizes.filter(s=>!process.env.WIDTH||s[0]===+process.env.WIDTH))await walk(...size);
await browser.close();
