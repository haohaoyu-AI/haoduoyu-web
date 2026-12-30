// 先在根目录构建网站。书房和工作台各开各的：电脑两个标签页、手机同页切换、新旧 Windows 程序。合成账号和小书，不访问站外。
// node tests/browser-own-tab.mjs [电脑|两页|手机|程序] [截图目录]
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {chromium}=createRequire(new URL('../reading/package.json',import.meta.url))('playwright');
import {USERNAME,PASSWORD} from './harness.mjs';
const [only='',shots='']=process.argv.slice(2);
const example=['第一章 江畔',...Array.from({length:60},(_,i)=>'第'+(i+1)+'封信，窗外细雨，好友来信和我讨论书里的一段话。')].join('\n');
const child=spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs'],{cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit']});
const {origin}=JSON.parse(String((await once(child.stdout,'data'))[0]));
assert.equal(new URL(origin).hostname,'127.0.0.1');
const browser=await chromium.launch().catch(error=>{child.kill('SIGTERM');throw error;});
async function start({width,height=900,mobile=false,init}){
  const errors=[],outside=[];
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width,height},isMobile:mobile,hasTouch:mobile,locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  context.setDefaultTimeout(8500);context.setDefaultNavigationTimeout(20000);
  if(init)await context.addInitScript(init);
  await context.route('**/*',route=>{
    const {origin:host,pathname}=new URL(route.request().url());
    if(host!==origin){outside.push(pathname);return route.abort();}
    if(pathname.startsWith('/api/v1/buddy/chat/reader'))return route.fulfill({json:{data:{device:'denied'}}});
    return route.continue();
  });
  context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
  const page=await context.newPage();
  await page.goto(origin+'/?page=notes');
  await page.fill('#username',USERNAME);await page.fill('#password',PASSWORD);
  await page.click('#login-form button[type=submit]');
  await page.locator('.shell[data-user]').waitFor();
  await page.goto(origin+'/?page=notes');
  await page.locator('.shell[data-user]').waitFor();
  return {context,page,entry:page.locator('button[data-action="open-reading"]:visible').first(),
    async end(){assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);await context.close();}};
}
async function load(page,name='江畔来信'){
  await page.locator('#organize:enabled').waitFor();
  await page.setInputFiles('#file',{name:name+'.txt',mimeType:'text/plain',buffer:Buffer.from(example)});
  await page.locator('#text p').first().waitFor();
  await page.locator('#viewport').evaluate(el=>{el.scrollTop=600;});
  await page.waitForTimeout(500);
  return place(page);
}
// 眼前第一行是哪一段。
const place=page=>page.locator('#viewport').evaluate(view=>{
  const top=view.getBoundingClientRect().top+4;
  return Array.from(view.querySelectorAll('#text p')).find(p=>p.getBoundingClientRect().bottom>top)?.textContent.slice(0,8);
});
const again=async(page,at)=>{
  await page.locator('#text p').first().waitFor();
  await page.waitForFunction(()=>(document.querySelector('.reading-host')?.shadowRoot||document).querySelector('#viewport').scrollTop>50);
  await page.waitForTimeout(300);
  assert.equal(await place(page),at,'还在原处');
};
const shot=async(page,name)=>{if(shots)await page.screenshot({path:shots+'/'+name+'.png'});};
const parts={
  async 电脑(){
    const {context,page,entry,end}=await start({width:1440}),pages=()=>context.pages().length;
    // 连点三下也只开一页。
    const opened=context.waitForEvent('page');
    await entry.evaluate(el=>{el.click();});
    await entry.click({clickCount:3,delay:20});
    const room=await opened;
    await room.waitForURL('**/reading/');
    assert.equal(pages(),2);
    assert.equal(await page.locator('dialog.reading-room').count(),0,'工作台里不再弹一层');
    const at=await load(room);
    await page.evaluate(()=>{window.kept=1;});
    await room.locator('#reader .to-desk').click();
    await room.waitForTimeout(300);
    assert.equal(pages(),2,'回到已有的工作台');
    assert.equal(await page.evaluate(()=>window.kept),1,'工作台没有重新载入');
    await entry.click();
    await room.waitForTimeout(300);
    assert.equal(pages(),2,'回到已有的书房');
    assert.equal(await place(room),at);
    // 刷新、后退、前进。刚翻过去、还没来得及存就刷新，也在原处。
    await room.reload();
    await again(room,at);
    await room.locator('#viewport').evaluate(el=>{el.scrollTop=1100;});
    await room.waitForTimeout(60);
    const further=await place(room);
    assert.notEqual(further,at);
    await room.reload();
    await again(room,further);
    await room.locator('#viewport').evaluate(el=>{el.scrollTop=600;});
    await room.waitForTimeout(1200);
    assert.match(await room.title(),/江畔来信/);
    await room.goBack();
    await room.locator('#library').waitFor();
    assert.equal(await room.locator('#reader').isVisible(),false);
    assert.equal(new URL(room.url()).pathname,'/reading/');
    await room.reload();
    await room.locator('#organize:enabled').waitFor();
    await room.waitForTimeout(500);
    assert.equal(await room.locator('#reader').isVisible(),false,'停在书架上的，刷新还是书架');
    // 书架上的「工作台」也是叫回，不换掉书房。
    await room.locator('#return-home').click();
    await room.waitForTimeout(300);
    assert.equal(pages(),2);
    assert.equal(new URL(room.url()).pathname,'/reading/');
    // 工作台关掉了，才新开一页；从新的那页还能回到书房。
    await room.locator('.open').first().click();
    await again(room,at);
    await page.close();
    const [desk]=await Promise.all([context.waitForEvent('page'),room.locator('#reader .to-desk').click()]);
    await desk.locator('.shell[data-user]').waitFor();
    await desk.locator('button[data-action="open-reading"]:visible').first().click();
    await desk.waitForTimeout(400);
    assert.equal(pages(),2);
    assert.equal(await place(room),at);
    // 在工作台退出登录，书房马上锁上。
    await desk.evaluate(()=>new BroadcastChannel('haoduoyu-site-login').postMessage('signed-out'));
    await room.getByText('请先登录好多鱼').waitFor();
    await end();
    // 标签页被浏览器拦下：在这一页里打开，照样能切换。
    const blocked=await start({width:1440,init:()=>{window.open=()=>null;}});
    await blocked.entry.click();
    const kept=await load(blocked.page);
    await blocked.page.locator('#reader .to-desk').click();
    await blocked.entry.waitFor();
    assert.equal(await blocked.entry.getAttribute('aria-label'),'回到《江畔来信》');
    await shot(blocked.page,'电脑-拦下后');
    await blocked.entry.click();
    assert.equal(await place(blocked.page),kept);
    await blocked.end();
  },
  // 两页同时读同一本：停着没动的那页，不把另一页刚读到的盖掉；两边画的线都在。
  async 两页(){
    const {context,page,entry,end}=await start({width:1440});
    await page.close();
    const a=await context.newPage();
    await a.goto(origin+'/reading/');
    const at=await load(a);
    await a.waitForTimeout(900);
    const b=await context.newPage();
    await b.goto(origin+'/reading/');
    await b.locator('.open').first().click();
    await again(b,at);
    const mark=async(tab,n)=>{
      await tab.locator('#text p').nth(n).evaluate(p=>{const range=document.createRange();range.selectNodeContents(p);const pick=getSelection();pick.removeAllRanges();pick.addRange(range);});
      await tab.locator('.pick-menu:not([hidden]) [data-act=mark]').click();
      await tab.waitForTimeout(300);
    };
    await mark(a,8);
    await mark(b,9);
    // 乙页关得太快：关之前那一下，本机数据库没写完。
    await b.evaluate(()=>{const make=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(names,mode,...rest){if(mode==='readwrite'&&[names].flat().includes('progress'))throw new DOMException('合成：没写完');return make.call(this,names,mode,...rest);};});
    await b.locator('#viewport').evaluate(el=>{el.scrollTop=1100;});
    await b.waitForTimeout(60);
    const further=await place(b);
    await b.close({runBeforeUnload:false});
    await a.waitForTimeout(400);
    // 甲页没再翻，关掉，不能退回旧位置。
    await a.close();
    const c=await context.newPage();
    await c.goto(origin+'/reading/');
    await c.locator('.open').first().click();
    await again(c,further);
    await c.click('#reader-notes');
    const cards=c.locator('dialog.companion article:not(.record-item) blockquote');
    await cards.nth(1).waitFor();
    assert.deepEqual((await cards.allInnerTexts()).map(words=>words.slice(0,4)).sort(),['第10封','第9封信'],'两页画的线都在');
    await end();
  },
  async 手机(){
    for(const width of [390,320]){
      const {context,page,entry,end}=await start({width,height:width===390?844:568,mobile:true}),back=()=>page.evaluate(()=>window.__haoduoyuBack());
      assert.equal(await entry.innerText(),'书房');
      await entry.tap();
      const at=await load(page),read=page.locator('#viewport'),switcher=page.locator('#reader .to-desk');
      const away=async()=>{
        if(await switcher.evaluate(el=>el.getBoundingClientRect().bottom<1))await read.click({position:{x:90,y:240}});
        await switcher.click();
        await entry.waitFor();
        await page.waitForTimeout(200);
      };
      assert.equal(context.pages().length,1);
      await away();
      assert.equal(await entry.getAttribute('aria-label'),'回到《江畔来信》');
      assert.match(await entry.innerText(),/回到\s*《江畔来信》/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'顶栏不撑宽');
      const box=await entry.boundingBox();
      assert.ok(box.height>=36&&box.x>=0&&box.x+box.width<=width);
      await shot(page,'手机-'+width);
      await entry.tap();
      await again(page,at);
      // 在书里刷新：还在这本书的原处。
      await page.reload();
      await again(page,at);
      // 切到工作台以后刷新：按钮还写着书名，点回去还在原处。
      await away();
      await page.reload();
      await page.locator('.shell[data-user]').waitFor();
      await page.waitForTimeout(300);
      assert.equal(await page.locator('dialog.reading-room').count(),0);
      assert.equal(await entry.getAttribute('aria-label'),'回到《江畔来信》');
      await entry.tap();
      await again(page,at);
      // 浏览器的后退先回书架、再回工作台，按钮改回「书房」；再前进又打开书房。
      await page.goBack();
      await page.locator('#library').waitFor();
      await page.goBack();
      await page.locator('dialog.reading-room').waitFor({state:'detached'});
      assert.equal(await entry.innerText(),'书房');
      await page.goForward();
      await page.locator('#organize:enabled').waitFor();
      await back();
      await page.locator('dialog.reading-room').waitFor({state:'detached'});
      // 从书里切走，再退出登录：书名不留。
      await entry.tap();
      await page.locator('.open').first().tap();
      await again(page,at);
      await away();
      assert.ok(await page.evaluate(()=>sessionStorage.getItem('haoduoyu.reading')));
      await page.evaluate(()=>new BroadcastChannel('haoduoyu-site-login').postMessage('signed-out'));
      await page.waitForFunction(()=>!sessionStorage.getItem('haoduoyu.reading'));
      await end();
    }
  },
  async 程序(){
    const shell=kind=>`window.sent=[];window.chrome={...window.chrome,webview:{postMessage:m=>window.sent.push(m),addEventListener(){},removeEventListener(){}}};`+
      (kind?`window.__haoduoyuWindows={version:1,kind:location.pathname.startsWith('/reading')?'room':'desk'};`:'');
    // 新程序：网页只说要开哪个窗口。
    const {context,page,entry,end}=await start({width:1280,init:shell(true)});
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.readingWindows),'1');
    await entry.click();await entry.click();
    assert.deepEqual((await page.evaluate(()=>window.sent)).filter(m=>/^open-/.test(m)),['open-reading-room','open-reading-room']);
    assert.equal(await page.locator('dialog.reading-room').count(),0);
    assert.equal(context.pages().length,1);
    const room=await context.newPage();
    await room.goto(origin+'/reading/');
    const at=await load(room);
    await room.locator('#reader .to-desk').click();
    await room.reload();
    await again(room,at);
    await room.goBack();
    await room.locator('#return-home').click();
    assert.equal(new URL(room.url()).pathname,'/reading/');
    assert.deepEqual((await room.evaluate(()=>window.sent)).filter(m=>/^open-/.test(m)),['open-workbench']);
    assert.equal(context.pages().length,2);
    await end();
    // 旧程序：照旧在这一页里切换。
    const old=await start({width:1280,init:shell(false)});
    await old.entry.click();
    const kept=await load(old.page);
    await old.page.locator('#reader .to-desk').click();
    await old.entry.click();
    assert.equal(await place(old.page),kept);
    assert.equal((await old.page.evaluate(()=>window.sent)).filter(m=>/^open-/.test(m)).length,0);
    assert.equal(old.context.pages().length,1);
    // 旧程序最多按三十次返回来离开书房。
    await old.page.evaluate(()=>window.__haoduoyuBack());
    await old.page.waitForTimeout(200);
    await old.page.evaluate(()=>window.__haoduoyuBack());
    await old.page.locator('dialog.reading-room').waitFor({state:'detached'});
    await old.end();
  }
};
try{
  for(const [name,run] of Object.entries(parts))if(!only||only===name){await run();console.log('✓ '+name);}
}finally{await browser.close();child.kill('SIGTERM');}
