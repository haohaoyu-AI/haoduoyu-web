// 合成书，独立本机书房。持续滚动，切后台，换屏重开。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {sha} from './server-drive-fixture.mjs';
const {origin,drive,close}=await startPreview(),browser=await chromium.launch();
const body=['第一章 潮声',...Array.from({length:120},(_,i)=>'第'+i+'段。'+'落日照着河边的白杨，水鸟飞向山那边。'.repeat(i%6+1))].join('\n');
drive.file('anchor','海边日记 - 小舟.txt',body);
const id='local-'+sha(Buffer.from(body));
const progress=(page,id,whole=false)=>page.evaluate(async([id,whole])=>{
  for(const {name} of await indexedDB.databases()){
    if(!name.startsWith('hdy-reading-'))continue;
    const db=await new Promise(done=>{indexedDB.open(name).onsuccess=e=>done(e.target.result);});
    try{const rows=await new Promise(done=>{db.transaction('progress').objectStore('progress').getAll().onsuccess=e=>done(e.target.result);});
      const row=rows.find(r=>r.saved&&r.id===id);if(row)return whole?row:{chapter:row.chapter,offset:row.offset,reach:row.reach?.offset};}finally{db.close();}
  }
},[id,whole]);
try{
  const open=async(width,height)=>{
    const page=await browser.newPage({viewport:{width,height}});
    page.on('pageerror',e=>console.error(e));
    page.setDefaultTimeout(8000);
    await page.goto(origin+'/reading/');
    await page.locator('#books').getByRole('button',{name:'阅读《海边日记》',exact:true}).click();
    await page.locator('#text p').first().waitFor();
    await page.waitForTimeout(400);
    return page;
  };
  const a=await open(390,844);
  await a.click('#mark-spot');
  await a.getByText('＋ 收藏此处').click();
  await a.locator('#mark-spot[aria-pressed=true]').waitFor();
  await a.waitForTimeout(2900);
  await a.mouse.move(180,420);
  await a.mouse.wheel(0,5100);
  await a.waitForTimeout(1100);
  const saved=await progress(a,id,true);
  assert.ok(saved.anchor.paragraph>0);
  await a.mouse.move(170,2);
  await a.click('#mark-spot');
  const quote=await a.locator('.resume-entry span').first().textContent();
  if(process.env.RESUME_SCREEN)await a.screenshot({path:process.env.RESUME_SCREEN+'/phone.png'});
  await a.click('#close');
  await a.waitForTimeout(2800);
  await a.close();
  const b=await open(1280,800);
  assert.notEqual(a.context(),b.context());
  const pin=()=>b.evaluate(()=>[...CSS.highlights.get('hdy-pin')||[]].map(String).join(''));
  assert.equal(await pin(),quote);
  const y=await b.locator('#text p').nth(saved.anchor.paragraph).evaluate(p=>p.getBoundingClientRect().top);
  assert.ok(y>=-160&&y<185,'电脑首屏原句位置 '+y);
  const snapshot=await progress(b,id,true);
  await b.waitForTimeout(3100);
  assert.equal(await pin(),'');
  await b.click('#mark-spot');
  await b.locator('.contents-off').waitFor();
  assert.match(await b.locator('.resume-entry').first().innerText(),/手机/);
  if(process.env.RESUME_SCREEN)await b.screenshot({path:process.env.RESUME_SCREEN+'/desktop.png'});
  await b.locator('.contents-go').first().click();
  await b.getByRole('button',{name:'回到刚才的位置'}).waitFor();
  await b.setViewportSize({width:900,height:670});
  await b.waitForTimeout(1400);
  await b.click('#back');
  assert.equal((await progress(b,id,true)).readAt,snapshot.readAt);
  console.log('✓ 手机 → 独立电脑存储',saved.anchor.paragraph,saved.anchor.start,quote,'收藏同步、3秒淡出、重排不改写');
}finally{await browser.close();close();}
