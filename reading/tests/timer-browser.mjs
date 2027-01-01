import {openGuide} from './open-guide.mjs';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const dir=process.argv[2];
if(dir)await mkdir(dir,{recursive:true});
const browser=await chromium.launch(),errors=[];
const preview=await startPreview(),{origin,drive,focus}=preview;
const story=['第一章 江边的清晨',...Array.from({length:50},(_,i)=>'潮水退去，渔船靠岸。小舟沿着石阶走向灯塔，回头望见远处的海面上，晨雾正慢慢散开。'.repeat(i%2+1)),'第二章 归航','风停了。'].join('\n');
drive.file('clock','潮汐观察（豆瓣评分9.9，畅销推荐） - 小舟.txt',story);
drive.file('other','雨中的山 - 林青.txt',story);
async function open(context){
  const page=await context.newPage();
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>{errors.push(e.message);console.error(e);});
  await page.goto(origin+'/reading/');
  const book=page.locator('#books .open').filter({hasText:'潮汐观察'}).first(),line=page.locator('#text p').first();
  await book.or(line).first().waitFor();
  if(await book.isVisible())await book.click();
  await line.waitFor();
  await page.waitForTimeout(250);
  return page;
}
const start=async page=>{await page.click('#timer');await page.waitForSelector('#timer[data-state=running]');};
const close=page=>page.evaluate(()=>{window.dispatchEvent(new Event('reading-close'));return window.readingClose();});
const ends=()=>focus.log.filter(l=>l.path.endsWith('/finish'));
try{
  for(const width of [1440,390,768]){
    const context=await browser.newContext({viewport:{width,height:900},isMobile:width<800,hasTouch:width<800});
    const page=await open(context);
    const shot=async name=>dir&&page.screenshot({path:dir+'/'+width+'-'+name+'.png'});
    if(width<800){
      assert.ok(await page.locator('#timer .icon').isVisible());
      assert.ok(await page.locator('#timer .timer-label').isHidden());
    }
    await shot('read');
    assert.equal(await page.title(),'《潮汐观察》');
    await page.click('#tune');
    await page.waitForSelector('.room-preview');
    await page.click('[aria-label="增加字号"]');
    assert.equal(await page.locator('.room-step output').first().textContent(),width===390?'20':'22');
    for(let i=0;i<5;i++){
      await page.locator('.room-options nav button').nth(i).click();
      await shot('settings'+i);
      assert.ok(await page.locator('.room-options section').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    }
    await page.click('#close');
    if(width===1440){
      await page.click('#tune');
      await page.getByRole('button',{name:'外观与布局'}).click();
      await page.getByRole('switch',{name:'阅读时自动隐藏工具栏'}).click();
      await page.click('#close');
      await page.mouse.move(700,450);
      await page.waitForFunction(()=>getComputedStyle(document.querySelector('.pager')).opacity==='0');
      await page.mouse.move(700,895);
      await page.waitForFunction(()=>getComputedStyle(document.querySelector('.pager')).opacity==='1');
      await page.click('#tune');
      await page.getByRole('button',{name:'外观与布局'}).click();
      await page.getByRole('switch',{name:'阅读时自动隐藏工具栏'}).click();
      await page.click('#close');
      console.log('desktop automatic hide and restore passed');
    }
    await openGuide(page);
    await page.getByRole('button',{name:'自选内容'}).click();
    await shot('guide');
    await page.click('#close');
    await start(page);
    assert.ok(await page.locator('#timer .timer-label').isVisible());
    await page.click('#timer');
    await page.waitForSelector('#timer[data-state=idle]');
    assert.equal(focus.active(),undefined);
    console.log(width,'title, five settings, manual stop passed');
    await context.close();
  }
  const context=await browser.newContext({viewport:{width:1400,height:900}});
  const a=await open(context);
  await start(a);
  const b=await open(context);
  const count=ends().length;
  assert.equal(await close(b),'idle');
  assert.ok(focus.active());
  await a.waitForTimeout(1100);
  await a.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,value:true}));
  focus.wait=900;
  const result=await close(a);
  assert.equal(result,'finished');
  const segment=focus.all.at(-1).parts[0];
  assert.equal(segment[1],Date.parse(ends().at(-1).body.end_at));
  assert.ok(segment[1]-segment[0]>=1000);
  console.log('hidden closing duration (ms)',segment[1]-segment[0]);
  assert.equal(ends().length,count+1);
  assert.equal(focus.active(),undefined);
  focus.wait=0;
  await a.reload();
  await a.waitForSelector('#text p');
  assert.equal(await close(a),'idle');
  assert.equal(ends().length,count+1);
  console.log('900ms dual window close + reload once',result);
  await start(a);
  focus.status=503;
  assert.equal(await close(a),'pending');
  const first=ends().at(-1);
  focus.status=0;
  await a.waitForTimeout(1200);
  await a.reload();
  await a.waitForSelector('#timer[data-state=idle]');
  assert.equal(focus.all.at(-1).parts[0][1],Date.parse(first.body.end_at));
  assert.deepEqual(ends().at(-1).body,first.body);
  console.log('503 + reload same end_at',first.body.end_at);
  await start(a);
  await context.setOffline(true);
  assert.equal(await close(a),'pending');
  focus.act('pause');
  await context.setOffline(false);
  await a.waitForSelector('#timer[data-state=paused]');
  assert.equal(await close(a),'idle');
  await a.click('#timer');
  await a.waitForSelector('#timer[data-state=idle]');
  console.log('offline + remote pause + manual end passed');
  await start(a);
  const before=ends().length;
  await a.route('**/focus/sessions/*/finish',async route=>{
    await route.fetch();
    await new Promise(resolve=>setTimeout(resolve,8500));
    await route.abort().catch(()=>{});
  });
  assert.equal(await close(a),'pending');
  assert.equal(focus.active(),undefined);
  await a.reload();
  await a.waitForSelector('#timer[data-state=idle]');
  assert.equal(ends().length,before+1);
  console.log('lost acknowledgement timeout + reopen verified once');
  await a.unrouteAll({behavior:'wait'});
  await start(a);
  await a.click('#back');
  await a.waitForSelector('#books .open');
  await a.waitForTimeout(250);
  assert.equal(focus.active(),undefined);
  console.log('return to shelf stopped');
  const external=focus.start({planned_minutes:25,todo_text:'仅供工作台核验的标题'});
  const countBefore=focus.all.length,requestsBefore=ends().length;
  const desk=await open(context);
  await desk.waitForSelector('#timer[data-state=running]');
  assert.equal(await desk.evaluate(()=>JSON.stringify(localStorage).includes('仅供工作台核验的标题')),false);
  assert.equal(await close(desk),'idle');
  await desk.click('#back');
  await desk.waitForSelector('#books .open');
  assert.equal(focus.active().id,external.id);
  assert.equal(focus.all.length,countBefore);
  assert.equal(ends().length,requestsBefore);
  console.log('existing 25-minute workbench timer preserved, no todo stored');
  focus.act('finish');
  for(const status of [403,404]){
    focus.status=status;
    const denied=await open(context);
    await denied.waitForSelector('#timer',{state:'hidden'});
    assert.equal(await close(denied),'idle');
    await denied.close();
    console.log(status,'timer hidden');
  }
  focus.status=0;
  assert.deepEqual(errors,[]);
  await context.close();
}finally{await browser.close();preview.close();}
