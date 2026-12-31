// 合成登录态，点工作台的放大镜和键盘快捷键。所有请求仅取本机打包文件。
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {frontendSource} from './frontend-client.mjs';

const html=(await readFile('public/index.html','utf8')).replace(/<script[^>]*><\/script>/g,'');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
try{
  const source=await frontendSource();
  for(const width of [320,390,768,844,980,1199,1200,1440]){
    const page=await browser.newPage({viewport:{width,height:860},serviceWorkers:'block'});
    page.setDefaultTimeout(4000);
    await page.route('**/*',route=>{
      const {pathname}=new URL(route.request().url());
      if(pathname==='/')return route.fulfill({contentType:'text/html',body:html});
      if(/^\/[\w-]+\.(css|webp|svg)$/.test(pathname))return route.fulfill({path:'public'+pathname});
      return route.abort();
    });
    await page.goto('https://shell.invalid/');
    await page.addScriptTag({content:source});
    await page.evaluate(()=>{
      renderPage=()=>{};
      state.me={id:'synthetic',login:true};
      state.recordingLibrary=true;
      state.page='todos';
      renderShell();
    });
    const trigger=page.locator(width<768?'.mobile-search-trigger':'.sidebar-search');
    const box=await trigger.boundingBox();
    assert.ok(box&&box.x>=0&&box.x+box.width<=width&&box.width<=48&&box.height>=32,width+' '+JSON.stringify(box));
    if(width>=768){
      assert.equal(await trigger.getAttribute('aria-keyshortcuts'),'Control+K');
      assert.equal(await trigger.innerText(),'');
      if(width>=1200)assert.ok(await page.locator('.sidebar-brand .brand-title').evaluate(n=>n.scrollWidth<=n.clientWidth+1),'站名要完整');
      assert.equal(await trigger.evaluate(n=>n.closest('.sidebar').getBoundingClientRect().right>=n.getBoundingClientRect().right),true);
    }
    if(process.env.SHOTS&&width===1440)await page.locator('.sidebar').screenshot({path:process.env.SHOTS+'/search.png'});
    const input=page.locator('#overlay #gs-input');
    await trigger.click();
    await input.waitFor();
    await page.keyboard.press('Escape');
    await input.waitFor({state:'hidden'});
    await page.keyboard.press('Control+k');
    await input.waitFor();
    await page.close();
    console.log('✓ '+width+' 搜索入口和 Ctrl+K');
  }
}finally{await browser.close();}
