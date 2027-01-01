import {addSpot,removeSpot} from './bookmark-actions.mjs';
// node tests/windows-browser.mjs  同一个浏览器开两个窗口看同一本书，另一台读到的位置不能丢。先 node build.mjs。全是合成的。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const {origin,close}=await startPreview(),browser=await chromium.launch(),errors=[];
const book=page=>page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true});
const ask=page=>page.getByText('两台设备都读过这本，位置不一样。');
const chapters=['第一章 退潮','第二章 灯塔','第三章 旧网','第四章 来信','第五章 远行','第六章 归港'];
async function open(context){
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.waitForTimeout(600);
  return page;
}
async function read(page){
  await book(page).click();
  await page.locator('#text h1').waitFor();
  await page.getByRole('button',{name:'从头看'}).click({timeout:1500}).catch(()=>{});
}
async function turn(page,n){
  await page.click('#toc');
  await page.locator('#panel').getByText(chapters[n-1]).click();
  await page.getByRole('heading',{name:chapters[n-1]}).waitFor();
  // 目录打开只算临时跳转，明确留下才代表真的读到这里。
  await page.getByRole('button',{name:'不用回去',exact:true}).click();
  await page.waitForTimeout(1000);
}
// 来回切一下网络，让它马上同步一次。
const pass=async page=>{await page.evaluate(()=>dispatchEvent(new Event('online')));await page.waitForTimeout(2000);};
const leave=async page=>{await page.click('#back');await page.waitForTimeout(300);await pass(page);};
// 旧窗口停在第 2 章；另一台读到第 6 章；同一浏览器的新窗口已经收下。
async function scene(){
  const desktop=await browser.newContext({viewport:{width:1100,height:800}}),phone=await browser.newContext({viewport:{width:390,height:844}});
  const old=await open(desktop);
  await read(old);await turn(old,2);await pass(old);
  const other=await open(phone);
  await read(other);await turn(other,6);await leave(other);
  const fresh=await open(desktop);
  await pass(fresh);
  return {desktop,phone,old,other,fresh,async end(){await desktop.close();await phone.close();}};
}
try{
  {
    const {old,other,phone,end}=await scene();
    await pass(old);await leave(old);
    const again=await open(phone);
    await read(again);
    await again.getByRole('heading',{name:chapters[5]}).waitFor();
    assert.equal(await ask(again).isVisible(),false);
    await book(old).click();
    await old.getByRole('heading',{name:chapters[5]}).waitFor();
    await other.close();await end();
    console.log('✓ 旧窗口没翻页：不把另一台的位置改回去，再打开就接着第 6 章');
  }
  {
    const {desktop,phone,old,end}=await scene();
    // 第一轮走过以后两台都在第 6 章附近，旧窗口往回翻到第 3 章。
    await addSpot(old);
    await old.waitForSelector('#mark-spot[aria-pressed="true"]');
    await turn(old,3);await leave(old);
    const next=await open(desktop);
    await book(next).click();
    assert.equal(await ask(next).isVisible(),false);
    await next.getByRole('heading',{name:chapters[2]}).waitFor();
    if(process.env.RESUME_PREVIEW)await next.screenshot({path:process.env.RESUME_PREVIEW});
    await leave(next);
    const last=await open(phone);
    await pass(last);await book(last).click();
    await last.getByRole('heading',{name:chapters[2]}).waitFor();
    assert.equal(await ask(last).isVisible(),false,'回读不再问');
    // 主动点旧书签仍然跳到书签，不受普通续读的时间判断影响。
    await last.click('#mark-spot');
    await last.locator('#panel .contents-go').filter({hasText:chapters[1]}).first().click();
    await last.getByRole('heading',{name:chapters[1]}).waitFor();
    await end();
    console.log('✓ 旧窗口又翻了页：两端直接回到刚读的第 3 章');
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();close();}
