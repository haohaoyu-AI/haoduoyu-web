// node tests/live-browser.mjs  真浏览器里看书房怎么报到、怎么停：看书架只叫醒，书一点开马上报模型，从链接直接打开也是；藏起来、离开、没开通、十分钟没动静都不报；关掉小书童再问别的，旧的停掉、新的马上能问。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const browser=await chromium.launch(),{origin,tutor,close}=await startPreview();
const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage(),errors=[];
page.setDefaultTimeout(9000);
page.on('pageerror',e=>errors.push(e.message));
const box=page.locator('.tutor:not([hidden])');
const pick=async(word,act)=>{
  await page.evaluate(word=>{
    const node=[...document.querySelectorAll('#text p')].map(p=>p.firstChild).find(n=>n?.data?.includes(word));
    const range=document.createRange(),from=node.data.indexOf(word);
    range.setStart(node,from);range.setEnd(node,from+word.length);
    node.parentElement.scrollIntoView({block:'center'});
    getSelection().removeAllRanges();getSelection().addRange(range);
  },word);
  await page.locator('.pick-menu:not([hidden]) [data-act='+act+']').click();
};
const ask=word=>pick(word,'ask');
const slow=async route=>{await page.waitForTimeout(1500);await route.continue().catch(()=>{});};
try{
  await page.goto(origin+'/reading/');
  await page.locator('.book').first().waitFor();
  await page.waitForTimeout(3500);
  assert.deepEqual([tutor.woken.length,tutor.warmed.length],[1,0],'看书架只叫醒，不报模型，半分钟内不重复');
  // 取书慢一点，看得出报到不等书打开。
  await page.route('**/api/reading/drive/**',slow);
  const tapped=Date.now();
  await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await page.locator('#busy:not([hidden])').waitFor();
  while(!tutor.warmed.length)await page.waitForTimeout(20);
  assert.ok(tutor.warmed[0].at-tapped<1200&&await page.locator('#reader').isHidden(),'书还没打开就已经报了');
  await page.unroute('**/api/reading/drive/**');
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
  await box.getByRole('button',{name:'存笔记'}).waitFor();
  assert.equal(tutor.asked.length,2,'没有多问');
  await box.getByRole('button',{name:'关闭小书童'}).click();
  // 画一条线，后面从它的链接回来。
  await pick('最适合把旧网','mark');
  const link=await page.waitForFunction(async()=>{
    const {name}=(await indexedDB.databases()).find(db=>db.name.startsWith('hdy-companion-'))||{};
    if(!name)return;
    const db=await new Promise(done=>{const req=indexedDB.open(name);req.onsuccess=()=>done(req.result);});
    const all=await new Promise(done=>{const req=db.transaction('notes').objectStore('notes').getAll();req.onsuccess=()=>done(req.result);});
    db.close();
    return all[0]?.id;
  }).then(handle=>handle.jsonValue());
  // 藏起来不报；回来接着报。
  const total=()=>tutor.woken.length+tutor.warmed.length,hide=on=>page.evaluate(on=>{
    Object.defineProperty(document,'hidden',{value:on,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
  },on);
  // 走查不真等：把页面的钟往前拨。
  const skip=ms=>page.evaluate(ms=>{const real=Date.now;Date.now=()=>real()+ms;},ms);
  await hide(true);
  let before=total();
  await skip(40000);await page.waitForTimeout(3500);
  assert.equal(total(),before,'藏着的时候不报');
  await hide(false);await page.waitForTimeout(1000);
  assert.equal(tutor.warmed.length,2,'回来马上报，还开着书');
  // 回到书架：只叫醒，不再报模型。
  await page.goBack();
  await page.locator('.book').first().waitFor();
  const woken=tutor.woken.length;
  await skip(40000);await page.waitForTimeout(3500);
  assert.deepEqual([tutor.woken.length,tutor.warmed.length],[woken+1,2],'合上书就不再报模型');
  // 十分钟没动静就停，一碰马上再报。
  await skip(601000);before=total();
  await page.waitForTimeout(6500);
  assert.equal(total(),before,'十分钟没动静就不报');
  await page.mouse.move(5,5);await page.mouse.down();await page.mouse.up();await page.waitForTimeout(500);
  assert.equal(total(),before+1,'一碰就接着报');
  // 离开书房，什么都不再说。
  await page.goto('about:blank');before=total();
  await page.waitForTimeout(3500);
  assert.equal(total(),before,'离开以后不报');
  // 从笔记的链接直接打开一本书：不经过书架，一进来就报模型，不等书打开。
  const seen=[tutor.woken.length,tutor.warmed.length],arrived=Date.now();
  await page.route('**/api/reading/drive/**',slow);
  await page.goto(origin+'/reading/#note='+link);
  while(tutor.warmed.length===seen[1])await page.waitForTimeout(20);
  assert.ok(await page.locator('#reader').isHidden(),'书还没打开就已经报了');
  await page.locator('#reader').waitFor();await page.waitForTimeout(3500);
  assert.deepEqual([tutor.woken.length,tutor.warmed.length],[seen[0],seen[1]+1]);
  assert.ok(tutor.warmed.at(-1).at-arrived<5000);
  await page.unroute('**/api/reading/drive/**');
  before=total();
  // 没开通鱼搭子聊天的设备：只核对一次，不报到。
  const reply=tutor.reply;let looked=0;
  tutor.reply=async()=>{looked++;return {status:403,data:{error:{code:'CHAT_DEVICE'}}};};
  await page.goto(origin+'/reading/');
  await page.locator('.book').first().waitFor();await page.waitForTimeout(3500);
  await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await page.waitForTimeout(3500);
  assert.deepEqual([looked,total()],[1,before]);
  // 没登录：一个请求都不发。
  await page.route('**/api/reading/session',route=>route.fulfill({status:401,contentType:'application/json',body:'{}'}));
  looked=0;await page.goto(origin+'/reading/');
  await page.getByText('请先登录好多鱼').waitFor();await page.waitForTimeout(3500);
  assert.equal(looked,0,'没登录不问也不报');
  tutor.reply=reply;
  assert.deepEqual(errors,[]);
  console.log('通过：叫醒、报到、停下、换一句、不该报时不报');
}finally{await browser.close();close();}
