// 先在根目录构建网站。真的专注接口配真的书房：书里开始、工作台里停、书里继续、另一个标签页里结束，始终是同一条。
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {USERNAME,PASSWORD} from './harness.mjs';
const {chromium}=createRequire(new URL('../reading/package.json',import.meta.url))('playwright');
const story=['第一章 江畔',...Array.from({length:40},(_,i)=>'第'+(i+1)+'封信，窗外细雨，时间过得很慢。')].join('\n');
async function test(browser,origin,width){
  const mobile=width<700,errors=[],sent=[];
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width,height:mobile?844:950},isMobile:mobile,hasTouch:mobile,
    locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  await context.route('**/*',route=>{
    const request=route.request(),{origin:host,pathname}=new URL(request.url());
    if(host!==origin)return route.abort();
    if(pathname.startsWith('/api/v1/buddy/chat/reader'))return route.fulfill({json:{data:{device:'denied'}}});
    if(pathname.startsWith('/api/v1/focus/'))sent.push(request.method()+' '+pathname.slice(14));
    return route.continue();
  });
  const page=await context.newPage(),entry=page.locator('button[data-action="open-reading"]:visible').first();
  page.setDefaultTimeout(9000);
  page.on('pageerror',error=>errors.push(error.message));
  // 走「在这一页里打开」的那条路。
  await page.addInitScript(()=>{window.open=()=>null;});
  const summary=()=>page.evaluate(async()=>(await (await fetch('/api/v1/focus/summary')).json()).data);
  const is=(where,state)=>where.locator('#timer[data-state='+state+']').waitFor();
  try{
    await page.goto(origin+'/?page=notes');
    await page.fill('#username',USERNAME);await page.fill('#password',PASSWORD);
    await page.click('#login-form button[type=submit]');
    await page.locator('.shell[data-user]').waitFor();
    await page.goto(origin+'/?page=notes');
    await page.locator('.shell[data-user]').waitFor();
    await entry.click();
    await page.locator('#organize:enabled').waitFor();
    await page.setInputFiles('#file',{name:'江畔来信.txt',mimeType:'text/plain',buffer:Buffer.from(story)});
    await page.locator('#text p').first().waitFor();
    await is(page,'idle');
    await page.click('#timer');
    await page.locator('.timer-lengths').getByRole('button',{name:'25 分钟',exact:true}).click();
    await is(page,'running');
    assert.equal(await page.locator('#timer').textContent(),'25');
    // 顶栏那块表马上就知道，不用等它下一次去问。
    await page.locator('#reader .to-desk').click();
    const chip=page.locator('.focus-chip.is-running:visible').first();
    await chip.waitFor({timeout:4000});
    await chip.click();
    await page.locator('[data-action="focus-pause"]').click();
    await page.locator('[data-action="focus-resume"]').waitFor();
    await page.keyboard.press('Escape');
    await entry.click();
    await is(page,'paused');
    await page.click('#timer');
    await page.locator('.timer-sheet').getByRole('button',{name:'继续',exact:true}).click();
    await is(page,'running');
    await page.click('#close');
    // 另一个标签页单独打开的书房，看到的是同一个，也能关。
    const tab=await context.newPage();
    tab.setDefaultTimeout(9000);
    await tab.goto(origin+'/reading/');
    await tab.getByRole('button',{name:/^阅读《江畔来信》/}).click();
    await is(tab,'running');
    await tab.click('#timer');
    await tab.locator('.timer-sheet').getByRole('button',{name:'结束',exact:true}).click();
    await is(tab,'idle');
    await tab.close();
    await page.waitForTimeout(1100);
    await page.evaluate(()=>dispatchEvent(new Event('focus')));
    await is(page,'idle');
    const {session_count,sessions}=await summary();
    assert.deepEqual([session_count,sessions[0].status,sessions[0].planned_seconds,sessions[0].segments.length],[1,'finished',1500,2]);
    assert.equal(sent.filter(x=>x==='POST sessions').length,1);
    assert.deepEqual(errors,[]);
    console.log('✓ '+width+' 书房和工作台是同一个计时，只记一条');
  }finally{await context.close();}
}
const browser=await chromium.launch();
try{
  for(const width of [1440,390]){
    if(process.env.WIDTH&&Number(process.env.WIDTH)!==width)continue;
    const child=spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs'],{cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit']});
    try{await test(browser,JSON.parse(String((await once(child.stdout,'data'))[0])).origin,width);}
    finally{child.kill('SIGTERM');}
  }
}finally{await browser.close();}
