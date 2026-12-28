// node tests/live-browser.mjs  真浏览器里看书房怎么报到、怎么停：书架上不报到，开着书才报；关掉小书童再问别的，旧的停掉、新的马上能问。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const browser=await chromium.launch(),{origin,tutor,close}=await startPreview();
const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage(),errors=[];
page.setDefaultTimeout(9000);
page.on('pageerror',e=>errors.push(e.message));
const box=page.locator('.tutor:not([hidden])');
const ask=async word=>{
  await page.evaluate(word=>{
    const node=[...document.querySelectorAll('#text p')].map(p=>p.firstChild).find(n=>n?.data?.includes(word));
    const range=document.createRange(),from=node.data.indexOf(word);
    range.setStart(node,from);range.setEnd(node,from+word.length);
    node.parentElement.scrollIntoView({block:'center'});
    getSelection().removeAllRanges();getSelection().addRange(range);
  },word);
  await page.locator('.pick-menu:not([hidden]) [data-act=ask]').click();
};
try{
  await page.goto(origin+'/reading/');
  await page.locator('.book').first().waitFor();
  await page.waitForTimeout(3500);
  assert.equal(tutor.warmed.length,0,'在书架上不报到');
  await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await page.getByRole('button',{name:'从头看'}).click();
  await page.waitForFunction(()=>CSS.highlights.size>0);
  await page.waitForTimeout(6500);
  assert.deepEqual(tutor.warmed.map(w=>w.model),['cli-sonnet'],'开着书报一次，半分钟内不重复');
  assert.equal(tutor.asked.length,0,'报到不等于提问');
  tutor.wait=30000;
  await ask('潮平两岸阔');
  while(!tutor.asked.length)await page.waitForTimeout(50);
  await page.waitForTimeout(500);
  await box.getByRole('button',{name:'关闭小书童'}).click();
  tutor.wait=30000;
  await ask('风正一帆悬');
  while(tutor.asked.length<2)await page.waitForTimeout(50);
  assert.deepEqual(tutor.stopped,[tutor.asked[0].body.id],'没人看的那句先停掉');
  tutor.wait=300;
  await box.getByRole('button',{name:'存进摘抄'}).waitFor();
  assert.equal(tutor.asked.length,2,'没有多问');
  // 回到书架，不再报到。
  await box.getByRole('button',{name:'关闭小书童'}).click();
  await page.goBack();
  await page.locator('.book').first().waitFor();
  const before=tutor.warmed.length;
  await page.waitForTimeout(32000);
  assert.equal(tutor.warmed.length,before,'合上书就不再报');
  assert.deepEqual(errors,[]);
  console.log('通过：报到、停下、换一句');
}finally{await browser.close();close();}
