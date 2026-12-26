import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const browser=await chromium.launch();
const {origin,close}=await startPreview();
const page=await browser.newPage({viewport:{width:412,height:830}});
const errors=[];
page.setDefaultTimeout(5000);
page.on('pageerror',e=>errors.push(e.message));
let available=true;
const sample={title:'合成云盘文集',id:'drive-'+'8'.repeat(64),author:'演示',format:'txt'};
const wake=()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
try{
  // This preview uses a synthetic drive. Advertise its availability before listing it.
  await page.route('**/api/reading/session',async route=>{
    const response=await route.fetch();
    return route.fulfill({response,json:{...await response.json(),drive:true}});
  });
  await page.route('**/api/reading/drive',route=>route.fulfill({json:{enabled:true,books:available?[sample]:[]}}));
  await page.route('**/api/reading/drive/*',route=>route.fulfill({body:'第一章 云中\n这是模拟书的正文。\n'.repeat(3)}));
  await page.goto(origin+'/reading/');
  await page.getByRole('button',{name:'阅读《合成云盘文集》'}).click();
  await page.getByText('这是模拟书的正文。').first().waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  assert.equal(await page.locator('#text').isVisible(),false);
  available=false;
  await wake();
  await page.waitForSelector('#library:visible');
  assert.equal(await page.locator('#text').textContent(),'');
  assert.equal(await page.locator('body').innerText().then(s=>s.includes(sample.title)),false);
  await page.route('**/api/reading/public/*',route=>route.fulfill({body:'第一章 测试书\n正文\n第二章 切换章节\n保密文本。'}));
  await page.locator('.open').first().click();
  await page.waitForSelector('#text h1');
  await page.click('#next');
  await page.getByText('保密文本。').waitFor();
  await page.route('**/api/reading/session',route=>route.fulfill({status:404}));
  await wake();
  await page.waitForSelector('#library.locked');
  assert.equal(await page.locator('#text').textContent(),'');
  assert.equal(await page.locator('#current').textContent(),'');
  assert.equal(await page.locator('.book').count(),0);
  assert.ok(!(await page.content()).includes('保密文本'));
  assert.deepEqual(errors,[]);
  console.log('✓ 失去云盘访问时关闭书籍；切回前台发现入口已关闭时清空阅读器、书架和目录');
}finally{
  await browser.close();
  close();
}
