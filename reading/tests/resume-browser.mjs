// node build.mjs && node tests/resume-browser.mjs。合成书、独立浏览器和本机测试云盘。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {sha} from './server-drive-fixture.mjs';
import {longText} from './sample-shelf.mjs';

const {origin,drive,close}=await startPreview(),browser=await chromium.launch();
const body=Array.from({length:80},(_,i)=>['第'+(i+1)+'章 潮声',...longText.split('\n').slice(3,12)].join('\n')).join('\n');
drive.file('resume','海边日记 - 小舟.txt',body);
const id='local-'+sha(Buffer.from(body)),jan=Date.parse('2027-01-01T13:36+08:00'),dec=Date.parse('2026-12-28T18:19+08:00');
try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(10000);
  await page.clock.install({time:new Date(jan+60000)});
  await page.route('**/api/reading/sync',r=>r.abort());
  await page.goto(origin+'/reading/');
  const book=page.locator('#books').getByRole('button',{name:'阅读《海边日记》',exact:true});
  await book.waitFor();
  await page.evaluate(async row=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-reading-'));
    const db=await new Promise(resolve=>{indexedDB.open(name).onsuccess=e=>resolve(e.target.result);});
    const tx=db.transaction('progress','readwrite');
    tx.objectStore('progress').put(row,row.id);
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=reject;});
    db.close();
  },{id,saved:true,chapter:78,offset:0,progress:98,updatedAt:jan,other:{chapter:70,offset:0,progress:88,at:dec,stamp:'stamp-71'}});
  await book.click();
  await page.locator('#text h1,#panel[open]').first().waitFor();
  await page.waitForTimeout(600);
  if(process.env.RESUME_PREVIEW)await page.screenshot({path:process.env.RESUME_PREVIEW});
  assert.equal(await page.locator('#panel[open]').count(),0);
  assert.equal((await page.locator('#text h1').first().innerText()).replace(/\s+/g,' '),'第79章 潮声');
  console.log('✓ /reading/ 离线进度跨年，直接进入第 79 节');
}finally{await browser.close();close();}
