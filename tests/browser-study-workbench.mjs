// 先在根目录构建网站。用隔离的 Worker、D1、合成账号和本机小书，不访问站外。
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {chromium}=createRequire(new URL('../reading/package.json',import.meta.url))('playwright');
import {USERNAME,PASSWORD} from './harness.mjs';
const browser=await chromium.launch();
const example=['第一章 江畔',...Array.from({length:40},(_,i)=>'第'+(i+1)+'封信，窗外细雨，好友来信和我讨论书里的一段话。')].join('\n');
const test=async({origin},width)=>{
  const mobile=width<700,errors=[],outside=[];
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width,height:mobile?844:950},isMobile:mobile,hasTouch:mobile,
    locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  await context.route('**/*',route=>{
    const request=route.request(),{origin:host,pathname}=new URL(request.url());
    if(host!==origin){outside.push(pathname);return route.abort();}
    if(pathname.startsWith('/api/v1/buddy/chat/reader'))return route.fulfill({json:{data:{device:'denied'}}});
    if(pathname==='/api/v1/note-suggest')return route.fulfill({json:{data:{needs_model:false,off:true}}});
    return route.continue();
  });
  const page=await context.newPage(),entry=page.locator('button[data-action="open-reading"]:visible').first();
  page.setDefaultTimeout(8500);
  page.on('pageerror',error=>errors.push(error.message));
  const draft='看到这段，忽然想起小时候去江边读书。';
  try{
    await page.goto(origin+'/?page=notes');
    await page.fill('#username',USERNAME);await page.fill('#password',PASSWORD);
    await page.click('#login-form button[type=submit]');
    await page.locator('.shell[data-user]').waitFor();
    await page.goto(origin+'/?page=notes');
    await page.locator('.shell[data-user]').waitFor();
    if(!mobile){
      const [tab]=await Promise.all([context.waitForEvent('page'),entry.click({modifiers:['Control']})]);
      await tab.locator('#organize:enabled').waitFor();
      assert.ok(tab.url().endsWith('/reading/'));
      await tab.close();
    }
    await entry.click();
    await page.locator('#organize:enabled').waitFor();
    assert.equal(await page.getByRole('button',{name:'读书心得',exact:true}).count(),0);
    await page.setInputFiles('#file',{name:'江畔来信.txt',mimeType:'text/plain',buffer:Buffer.from(example)});
    await page.locator('#text p').first().waitFor();
    const read=page.locator('#viewport'),switcher=page.locator('#reader .to-desk');
    await read.evaluate(el=>{el.scrollTop=430;});
    await page.waitForTimeout(420);
    const before=await read.evaluate(el=>el.scrollTop);
    assert.ok(before>10);
    if(!mobile){
      // 嵌在工作台里：夜间纸把栏和按钮也带成夜航色；没选过底色的，跟着皮肤换，位置不动。
      const look=()=>page.locator('#reader').evaluate(n=>{
        const surface=n.closest('.reading-surface');
        return {theme:surface.dataset.theme,line:getComputedStyle(surface).getPropertyValue('--skin-page').trim()};
      });
      const paper=async name=>{await page.click('#tune');await page.locator('#panel').getByRole('button',{name}).click();await page.click('#close');};
      await paper(/^夜间$/);
      assert.deepEqual(await look(),{theme:'night',line:'#142228'});
      await paper(/^自动/);
      assert.equal((await look()).theme,'white');
      assert.notEqual((await look()).line,'#142228');
      await page.evaluate(()=>{document.documentElement.dataset.skin='night';});
      await page.waitForTimeout(80);
      assert.deepEqual(await look(),{theme:'night',line:'#142228'});
      await page.evaluate(()=>{document.documentElement.dataset.skin='sketch';});
      await page.waitForTimeout(80);
      assert.equal((await look()).theme,'white');
      assert.equal(await read.evaluate(el=>el.scrollTop),before);
    }
    const wake=async()=>{
      // 手机上的阅读工具栏往下读时会自动收起。
      if(await switcher.evaluate(el=>el.getBoundingClientRect().bottom<1))await read.click({position:{x:90,y:240}});
      await switcher.click();
      await entry.waitFor();
      await page.waitForTimeout(180);
    };
    await wake();
    const write=page.locator('.record-bar-say button:visible,[data-record-bar="write"]:visible,[data-notes-action="new"]:visible').first();
    if(mobile)await write.tap();else await write.click();
    const editor=page.locator('.note-entry-editor:visible').last();
    await editor.fill(draft);
    await entry.click();
    await read.waitFor();
    await page.waitForTimeout(420);
    assert.ok(Math.abs(await read.evaluate(el=>el.scrollTop)-before)<=2);
    await wake();
    assert.equal(await editor.inputValue(),draft);
    await entry.click();
    await read.waitFor();
    const photo=await page.locator('#reader-tutor img').evaluate(async img=>{await img.decode();return img.naturalWidth;});
    assert.ok(photo>100);
    await page.evaluate(()=>window.__haoduoyuBack());
    await page.locator('#library').waitFor();
    await page.evaluate(()=>window.__haoduoyuBack());
    await page.locator('dialog.reading-room').waitFor({state:'detached'});
    assert.deepEqual(outside,[]);
    assert.deepEqual(errors,[]);
    console.log('✓ '+width+' 工作台、阅读位置、碎碎念输入、返回键和正式打包的小猫');
  }catch(e){
    console.error({width,errors,outside});
    throw e;
  }finally{await context.close();}
};
try{
  for(const width of [1440,390]){
    if(process.env.WIDTH&&Number(process.env.WIDTH)!==width)continue;
    const child=spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs'],{cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit']});
    try{
      const fixture=JSON.parse(String((await once(child.stdout,'data'))[0]));
      assert.equal(new URL(fixture.origin).hostname,'127.0.0.1');
      await test(fixture,width);
    }finally{child.kill('SIGTERM');}
  }
}finally{await browser.close();}
