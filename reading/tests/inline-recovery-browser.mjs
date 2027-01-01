import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const bundle=await build({entryPoints:[fileURLToPath(new URL('../ui/inline-translation.mjs',import.meta.url))],
  write:false,bundle:true,format:'iife',globalName:'guide'});
const browser=await chromium.launch();
try{
  for(const width of [1280,360]){
    const context=await browser.newContext({viewport:{width,height:640},isMobile:width===360,hasTouch:width===360});
    async function open(restore=false,hybrid=false){
      const page=await context.newPage();
      page.setDefaultTimeout(4000);
      await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>p{height:800px;margin:0}</style><button></button><article><p>甲。</p><p>乙。丙。丁。</p><p>戊。</p><p>己。</p></article>'}));
      await page.goto('https://synthetic.invalid/');
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      await page.evaluate(({restore,hybrid})=>{
        const text=document.querySelector('article'),button=document.querySelector('button');
        window.calls=[];
        window.account='one';
        window.ui=guide.inlineTranslation({text,button,attend(){},notify(){},layout:f=>f(),
          cacheScope:()=>account&&({scope:account,bookId:'book',chapter:0}),
          enrich:fields=>({fields,consent:{valid:()=>true}}),
          chat:{model:()=>window.privateMode?'cli-sol':'mock',ask:(fields,options)=>new Promise((resolve,reject)=>calls.push({fields,options,resolve,reject}))},
          context:()=>({}),settings:()=>window.smart?{mode:'智能'}:({mode:hybrid?'混合':'自选',chosen:['逐句翻译']}),
          screen:()=>({lines:text.children,first:0,top:0,bottom:innerHeight})});
        window.move=i=>{text.children[i].scrollIntoView();ui.schedule(0);};
        if(restore){ui.restore();ui.reset();ui.prepare();move(1);}
        else ui.toggle();
      },{restore,hybrid});
      return page;
    }
    const page=await open();
    const wait=n=>page.waitForFunction(n=>calls.length>=n,n);
    await wait(1);
    await page.evaluate(()=>move(1));
    await wait(2);
    assert.ok(await page.evaluate(()=>calls[0].options.stop.aborted));
    await page.evaluate(()=>calls[1].options.grow('【1】二\n【2】半'));
    assert.equal(await page.locator('.guide-note').getAttribute('data-note'),'二');
    await page.evaluate(()=>{
      calls[0].resolve({text:'【1】过期'});
      calls[1].resolve({text:'【1】二\n【3】四'});
    });
    await wait(3);
    assert.equal(await page.evaluate(()=>calls[2].fields.quote),'【1】丙。');
    await page.evaluate(()=>calls[2].resolve({text:'【1】三'}));
    const gloss=()=>page.locator('[data-gloss]').evaluateAll(nodes=>nodes.map(n=>n.dataset.gloss));
    await page.waitForFunction(()=>document.querySelectorAll('[data-gloss]').length===3);
    assert.deepEqual(await gloss(),['二','三','四']);
    await page.evaluate(()=>{ui.toggle();ui.toggle();});
    await page.waitForFunction(()=>document.querySelectorAll('[data-gloss]').length===3);
    assert.equal(await page.evaluate(()=>calls.length),3);
    await page.evaluate(()=>move(2));
    await wait(4);
    await page.evaluate(()=>calls[3].reject(Error('offline')));
    await wait(5);
    await page.evaluate(()=>calls[4].reject(Error('offline')));
    await page.waitForTimeout(1300);
    assert.equal(await page.evaluate(()=>calls.length),5);
    await page.evaluate(()=>move(3));
    await wait(6);
    assert.match(await page.evaluate(()=>calls[5].fields.quote),/己/);
    await page.evaluate(()=>{account='two';ui.refresh();move(1);});
    await wait(7);
    assert.match(await page.evaluate(()=>calls[6].fields.quote),/乙/);
    await page.evaluate(()=>{
      const timer=window.setTimeout;
      window.setTimeout=(f,ms,...args)=>timer(f,ms===45000?100:ms,...args);
      move(0);
    });
    await wait(9);
    assert.ok(await page.evaluate(()=>calls[7].options.stop.aborted&&calls[7].options.cancelOnAbort));
    await page.evaluate(()=>{
      account=null;
      calls[8].resolve({text:'【1】不可见'});
      ui.schedule(0);
    });
    await page.waitForTimeout(600);
    assert.deepEqual(await gloss(),[]);
    assert.equal(await page.evaluate(()=>calls.length),9);
    await page.close();
    const next=await open(true);
    await next.waitForFunction(()=>document.querySelectorAll('[data-gloss]').length===3);
    await next.evaluate(()=>move(3));
    await next.waitForTimeout(500);
    assert.equal(await next.evaluate(()=>calls.length),0);
    await next.evaluate(()=>{window.smart=true;ui.refresh();ui.resumeOnScroll();});
    await next.waitForFunction(()=>calls.length===1);
    await next.evaluate(()=>calls[0].resolve({text:'【1】略'}));
    await next.waitForFunction(()=>document.querySelector('p:last-child [data-covered]'));
    await next.waitForTimeout(900);
    assert.equal(await next.evaluate(()=>calls.length),1);
    await next.evaluate(()=>{ui.pause();ui.resumeOnScroll();});
    assert.ok(await next.evaluate(()=>ui.paused()));
    await next.evaluate(()=>ui.pause());
    await next.evaluate(()=>{window.privateMode=true;ui.refresh();});
    await next.waitForFunction(()=>calls.length===2);
    await next.evaluate(()=>calls[1].resolve({text:'【1】引 私密样例'}));
    await next.locator('.guide-note').waitFor();
    assert.equal(await next.evaluate(()=>JSON.stringify(localStorage).includes('私密样例')),false);
    await next.evaluate(()=>{account=null;ui.schedule(0);});
    await next.locator('.guide-note').waitFor({state:'detached'});
    const mix=await open(false,true);
    await mix.waitForFunction(()=>calls.length===1);
    await mix.evaluate(()=>move(1));
    await mix.waitForFunction(()=>calls.length===2);
    assert.ok(await mix.evaluate(()=>calls[0].options.stop.aborted));
    await mix.evaluate(()=>calls[1].resolve({text:'【1】译 二｜解 段中误解｜拓 新知\n【2】译 三｜拓 新知\n【3】音 缺译'}));
    await mix.waitForFunction(()=>calls.length===3);
    assert.equal(await mix.evaluate(()=>calls[2].fields.quote.split('【')[1]),'1】丁。 （段末）');
    await mix.evaluate(()=>calls[2].resolve({text:'【1】译 四'}));
    await mix.waitForFunction(()=>document.querySelectorAll('[data-gloss]').length===3);
    assert.deepEqual(await mix.locator('.guide-note').evaluateAll(ns=>ns.map(n=>n.dataset.note)),['二','新知','三','四']);
    await mix.close();
    const reopened=await open(true,true);
    await reopened.waitForFunction(()=>document.querySelectorAll('[data-gloss]').length===3);
    assert.equal(await reopened.evaluate(()=>calls.length),0);
    await reopened.evaluate(()=>{move(2);ui.resumeOnScroll();});
    await reopened.waitForFunction(()=>calls.length===1);
    assert.match(await reopened.evaluate(()=>calls[0].fields.quote),/【1】戊/);
    await context.close();
    console.log(width,'滚动取消、补漏、重开、失败跳过、账号隔离通过');
  }
}finally{await browser.close();}
