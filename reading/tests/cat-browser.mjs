// node build.mjs && node tests/cat-browser.mjs  小书童的动作：打盹、抬头、坐正、翻页、点头、哈欠，和该停的时候全停。书是现编的，时间由测试拨。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const {origin,drive,tutor,close}=await startPreview();
drive.file('cat','看猫 - 小舟.txt',['书名：看猫','作者：小舟','第一章 打盹',...Array.from({length:30},(_,i)=>'第'+(i+1)+'段说猫趴在书上睡着了。')].join('\n'));
const browser=await chromium.launch(),errors=[];
async function enter(options={},clock=true){
  const context=await browser.newContext({viewport:{width:1440,height:900},...options}),page=await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(error.message));
  if(clock)await page.clock.install();
  await page.goto(origin+'/reading/');
  await page.getByRole('button',{name:'阅读《看猫》',exact:true}).click();
  await page.locator('#text p').first().waitFor();
  // 记下每只猫做过的动作。
  await page.evaluate(()=>{
    window.did=[];
    new MutationObserver(all=>{for(const m of all)if(m.attributeName==='data-pose')did.push(m.target.dataset.pose);}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-pose']});
  });
  const cat=page.locator('#reader-tutor .book-cat'),pose=()=>cat.getAttribute('data-pose');
  return {page,context,cat,pose,did:()=>page.evaluate(()=>did.splice(0))};
}
async function moves(){
  const {page,context,cat,pose,did}=await enter();
  const box=await cat.boundingBox();
  assert.ok(Math.abs(box.width-64)<1&&Math.abs(box.height-64)<1,'电脑上约 64 像素 '+JSON.stringify(box));
  await page.mouse.move(720,300);
  await page.clock.runFor(1500);
  assert.equal(await pose(),'nap');
  await did();
  await page.clock.runFor(56000);
  const light=await did();
  assert.ok(light.length>=2&&light.length<=6,'几十秒里只轻轻动一两下 '+light);
  assert.ok(light.every(name=>['flick','wake','nap'].includes(name)),String(light));
  assert.equal(light.at(-1),'nap');
  // 鼠标靠近抬头，走开又睡。
  await page.mouse.move(box.x-40,box.y+30);
  await page.clock.runFor(400);
  assert.equal(await pose(),'sit');
  await page.mouse.move(720,300);
  await page.clock.runFor(1600);
  assert.equal(await pose(),'nap');
  // 很久没动过，打一个哈欠，只打一次。
  await did();
  await page.clock.runFor(420000);
  assert.equal((await did()).filter(name=>name==='yawn').length,1);
  // 切到后台一动不动，回来再继续。
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  await did();
  await page.clock.runFor(200000);
  assert.deepEqual(await did(),[],'后台不动');
  await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await page.clock.runFor(60000);
  assert.ok((await did()).length);
  await context.close();
  console.log('✓ 打盹、抬头、哈欠、后台停');
}
async function asks(){
  tutor.wait=2600;tutor.first=2000;
  const {page,context,did}=await enter({},false);
  await page.click('#reader-tutor');
  const cat=page.locator('.awake-cat .book-cat');
  assert.equal(await cat.getAttribute('data-pose'),'sit');
  await page.getByLabel('接着问').fill('猫醒了吗');
  await did();
  await page.getByLabel('接着问').press('Enter');
  await page.waitForFunction(()=>did.includes('lift')&&did.includes('turn'));
  await page.locator('.tutor').getByRole('button',{name:'回答操作'}).last().click();
  await page.locator('.tutor').getByRole('button',{name:'存笔记'}).last().waitFor();
  await page.waitForFunction(()=>did.includes('nod')&&did.at(-1)==='sit');
  await context.close();
  tutor.wait=300;tutor.first=60;
  console.log('✓ 提问坐正、翻页，答完点头');
}
async function still(){
  const {page,context,cat,did}=await enter({reducedMotion:'reduce'});
  const box=await cat.boundingBox();
  await page.clock.runFor(120000);
  await page.mouse.move(box.x+30,box.y+30);
  await page.clock.runFor(500);
  await page.mouse.move(720,300);
  await page.clock.runFor(120000);
  assert.ok((await did()).every(name=>['nap','sit'].includes(name)),'减少动态时没有动作');
  assert.equal(await cat.evaluate(node=>getComputedStyle(node).animationName),'none');
  await context.close();
  const phone=await enter({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const small=await phone.cat.boundingBox();
  assert.ok(small.width>=40&&small.width<=48,'手机上大小没变 '+small.width);
  await phone.context.close();
  console.log('✓ 减少动态时不动，手机大小不变');
}
try{
  await moves();
  await still();
  await asks();
  const {page,context,pose,did}=await enter();
  await page.mouse.move(720,300);
  await page.locator('#viewport').focus();
  await page.keyboard.press('t');
  assert.equal(await pose(),'sit');
  await did();
  await page.clock.runFor(420000);
  assert.equal(await pose(),'sit');
  assert.deepEqual(await did(),[]);
  await page.keyboard.press('t');
  assert.equal(await pose(),'nap');
  await context.close();
  console.log('✓ T 开启陪读后空闲七分钟仍睁眼，关闭可打盹');
  assert.deepEqual(errors,[]);
}finally{await browser.close();close();}
