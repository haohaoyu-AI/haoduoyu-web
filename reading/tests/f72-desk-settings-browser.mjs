// node build.mjs && node tests/f72-desk-settings-browser.mjs [截图目录]
// 合成数据验收第 7 项（小书童的书桌）与第 8 项（书房设置）在 1120 电脑与 390 手机上的表现。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const dir=process.argv[2]||'artifacts/f72-c';
await mkdir(dir,{recursive:true});

const {origin,drive,close}=await startPreview(0,{answer:()=>'合成回答'});
drive.file('books','books.json',JSON.stringify([
  {id:'9101',title:'合成在读书',author:'林舟',last:'2026-12-28',state:'在读',progress:62,minutes:80,days:4,marks:[],thoughts:[]},
  {id:'9102',title:'合成已读完一',author:'陈松',last:'2026-12-20',state:'读完',progress:100,minutes:120,days:6,marks:[],thoughts:[]},
  {id:'9103',title:'合成已读完二',author:'苏木',last:'2026-12-18',state:'读完',progress:100,minutes:95,days:5,marks:[],thoughts:[]},
  {id:'9104',title:'合成队列甲',author:'周岚',last:'2026-12-10',state:'未读',progress:0,minutes:0,days:0,marks:[],thoughts:[]},
  {id:'9105',title:'合成队列乙',author:'陆原',last:'2026-12-09',state:'未读',progress:0,minutes:0,days:0,marks:[],thoughts:[]}
]),'away');

const browser=await chromium.launch();
const errors=[];
try{
  for(const [width,height,mobile] of [[1120,820,false],[390,844,true]]){
    const ctx=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile});
    const page=await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push(`${width}: ${e.message}`));
    await page.goto(origin+'/reading/');
    await page.locator('#shelf-cat:enabled').waitFor();
    await page.waitForTimeout(400);

    // 第 7 项：小书童的书桌
    await page.click('#shelf-cat');
    await page.locator('#panel[open] .reader-desk').waitFor();
    await page.waitForTimeout(300);
    const deskText=await page.locator('#panel').innerText();
    assert.match(deskText,/正在读/);
    assert.doesNotMatch(deskText,/再核对|等待书童回执|重新查看|操作未确认/);
    // 已读完默认折叠，点开可展开
    const doneEl=page.locator('#panel .desk-finished');
    assert.equal(await doneEl.evaluate(el=>el.open),false,'已读完默认折叠');
    await doneEl.locator('summary').click();
    assert.equal(await doneEl.evaluate(el=>el.open),true,'点开已读完');
    await doneEl.locator('summary').click();
    // 队列排序：点下移改变顺序
    const firstBefore=await page.locator('#panel .desk-queue-item b').first().innerText();
    await page.locator('#panel .desk-move',{hasText:'↓ 下移'}).first().click();
    const firstAfter=await page.locator('#panel .desk-queue-item b').first().innerText();
    assert.notEqual(firstBefore,firstAfter,'阅读队列下移生效');
    await page.screenshot({path:`${dir}/${width}-desk.png`});
    // 切换到阅读安排
    await page.locator('#panel .desk-link-row',{hasText:'阅读安排'}).click();
    assert.match(await page.locator('#panel').innerText(),/22:00/);
    await page.click('#close');

    // 第 8 项：书房设置（三组）
    await page.click('#room-settings');
    await page.locator('#panel[open] .room-options').waitFor();
    const tabs=await page.locator('#panel .room-options nav button').allInnerTexts();
    assert.deepEqual(tabs,['阅读设置','书架设置','小书童']);
    await page.screenshot({path:`${dir}/${width}-settings.png`});
    await page.locator('#panel .room-options nav button',{hasText:'书架设置'}).click();
    assert.match(await page.locator('#panel').innerText(),/书架视图/);
    await page.locator('#panel .room-options nav button',{hasText:'小书童'}).click();
    assert.match(await page.locator('#panel').innerText(),/小书童的书桌/);
    await page.click('#close');

    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`${width} 无横向溢出`);
    await ctx.close();
  }
  assert.deepEqual(errors,[]);
  console.log('✓ 第 7、8 项小书童书桌与书房设置宽窄屏回归全部通过');
}finally{
  await browser.close();
  close();
}
