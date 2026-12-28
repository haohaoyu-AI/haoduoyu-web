// node --test tests/companion-browser.mjs  只允许合成页面和各用例显式提供的响应。
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright';

const base=new URL('../ui/',import.meta.url);
const css=await readFile(new URL('style.css',base),'utf8');
const script=(await build({stdin:{resolveDir:fileURLToPath(base),contents:`
  import {createUI} from './common.mjs';
  import {createCompanion} from './companion.mjs';
  import {createNotebook} from './notebook.mjs';
  const root=document.body.attachShadow({mode:'open'});
  root.innerHTML='<style>'+window.css+'</style><main id="reading-app"><dialog id="panel"><button id="close"></button></dialog></main>';
  const ui=createUI(root,new AbortController().signal);
  ui.readingCsrf=()=>"synthetic";
  window.mount=(scope='test')=>{
    window.panelApi?.close();
    const notebook=window.book=createNotebook({scope,signal:ui.signal});
    window.panelApi=createCompanion({ui,scope,notebook,locate:s=>{window.target=s;return true;},
      check:async()=>{window.checks++;return window.allowed;}});
  };
  window.checks=0;window.allowed=true;mount();
`},bundle:true,write:false,target:'chrome113'})).outputFiles[0].text;
let browser;
before(async()=>{browser=await chromium.launch();});
after(()=>browser.close());
const sample={bookId:'local-a',title:'春日',author:'甲',chapter:1,chapterTitle:'第二章',offset:.4,paragraph:3,quote:'春風又綠'};
async function setup(t,respond,width=320,height=640,mobile=false){
  const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block',isMobile:mobile,hasTouch:mobile});
  page.setDefaultTimeout(3000);
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const url=route.request().url();
    if(url==='https://reader.test/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><body></body>'});
    if(respond&&url.startsWith('https://reader.test/api/'))return respond(route);
    errors.push(url);return route.abort();
  });
  await page.goto('https://reader.test/');
  await page.evaluate(value=>{window.css=value;},css);
  await page.addScriptTag({content:script});
  const box=page.locator('.companion[open]');
  const click=name=>box.getByRole('button',{name,exact:true}).click();
  const ready=()=>box.locator('div[inert]').waitFor({state:'detached'});
  // 选了原文就是写想法，没选就看全部笔记。
  const open=async source=>{
    await page.evaluate(source=>panelApi.open(source?{view:'write',source}:{}),source);
    await ready();
  };
  const list=async bookId=>{
    await page.evaluate(id=>panelApi.open({view:'book',source:{bookId:id},books:[id]}),bookId);
    await ready();
  };
  const save=async (s,value)=>{
    await open(s);
    await box.getByLabel('我的想法').fill(value);
    await click('保存');
    await box.waitFor({state:'detached'});
  };
  return {page,box,open,list,click,save};
}
test('写想法、编辑、返回、来源、分账号与删除',async t=>{
  const {page,box,open,list,click,save}=await setup(t);
  await save(sample,'<b>草稿</b>');
  await list('local-a');
  assert.equal(await box.locator('article b').count(),0);
  assert.equal(await box.locator('.companion-kind').textContent(),'想法');
  assert.ok(await box.evaluate(node=>node.scrollWidth<=node.clientWidth));
  await click('编辑');
  assert.ok(await box.getByLabel('书中原文').evaluate(n=>n.readOnly));
  await box.getByLabel('我的想法').fill('新想法');
  await page.evaluate(()=>panelApi.back());
  await click('取消');
  assert.equal(await box.getByLabel('我的想法').inputValue(),'新想法');
  await click('保存');
  await box.locator('article').getByText(/新想法/).waitFor();
  await box.locator('.companion-source').click();
  assert.deepEqual(await page.evaluate(()=>target),sample);
  await save({...sample,bookId:'local-b',quote:''},'另一篇');
  await list('local-b');
  assert.equal(await box.locator('article').count(),1);
  await click('全部笔记');
  assert.equal(await box.locator('article').count(),2);
  await page.evaluate(()=>mount('other'));
  await open(null);
  assert.equal(await box.locator('article').count(),0);
  await page.evaluate(()=>mount());
  await open(null);
  await box.getByRole('button',{name:'删除'}).first().click();
  await click('确认删除');
  await box.getByText('已删除',{exact:true}).waitFor();
  await open(null);
  assert.equal(await box.locator('article').count(),1);
  await page.evaluate(()=>panelApi.close());
  assert.equal(await page.locator('.companion').allTextContents().then(a=>a.join('')),'');
});
test('划线、想法、摘抄和旧版笔记都能看，撤下的站内经典上的笔记也在',async t=>{
  const {page,box,open}=await setup(t);
  await page.evaluate(async source=>{
    await book.save({source,kind:'mark'});
    await book.save({source,kind:'excerpt',question:'什么意思',ai:'模型 · 时间\n白话'});
    await book.save({source:{...source,bookId:'lib-24264',title:'旧经典'},thought:'从前写的'});
    await book.save({source:{...source,bookId:'lib-24264',title:'旧经典'},ai:'从前的回答'});
  },sample);
  await open(null);
  const text=await box.locator('article').allInnerTexts();
  assert.equal(text.length,4);
  for(const words of [/^划线/,/^摘抄[^]*AI 写的 · 模型/,/^想法[^]*旧经典[^]*从前写的/,/^摘抄[^]*旧经典[^]*AI 写的 · 从前的回答/])assert.ok(text.some(t=>words.test(t)),String(words));
});
test('关联只读本机，排除自身，关闭后记住选择',async t=>{
  const {page,box,open,list,click,save}=await setup(t);
  await save(sample,'旧想法');
  await list('local-a');
  await click('编辑');
  assert.equal(await box.locator('aside summary').count(),0);
  await open({...sample,bookId:'local-b',quote:'又見春風'});
  await box.locator('aside summary').click();
  assert.match(await box.locator('aside details').innerText(),/旧想法/);
  await click('关闭关联提示');
  await page.evaluate(()=>mount());
  await open(sample);
  assert.equal(await box.locator('aside summary').count(),0);
  await click('开启关联提示');
  assert.equal(await box.locator('aside summary').count(),1);
});
test('存进碎碎念要再确认一次并核对登录，结果不明时只查原回执',async t=>{
  const requests=[];
  const {page,box,open,click,save}=await setup(t,route=>{
    const req=route.request();
    requests.push({method:req.method(),url:req.url(),headers:req.headers(),body:req.postDataJSON()});
    if(req.method()==='PUT')return route.abort();
    return route.fulfill({json:{data:{found:true,id:requests[0].body.save_id,version:1}}});
  });
  await save(sample,'笔记文字');
  await open(null);
  await click('存进碎碎念');
  await box.getByText('确认入库').waitFor();
  assert.equal(requests.length,0);
  await page.evaluate(()=>{window.allowed=false;});
  await click('确认入库');
  await box.getByText(/无法确认当前登录/).waitFor();
  assert.equal(requests.length,0);
  await page.evaluate(()=>{window.allowed=true;});
  await click('存进碎碎念');
  await click('确认入库');
  await box.getByText(/结果还不确定/).waitFor();
  assert.equal(requests.length,1);
  const {url,headers,body}=requests[0];
  assert.equal(headers['x-csrf-token'],'synthetic');
  assert.equal(headers['x-note-labels-version'],'3');
  assert.equal(url,'https://reader.test/api/v1/note-entries/'+body.save_id);
  assert.equal(body.version,0);
  assert.equal(body.category,'life');
  assert.match(body.text,/^《春日》 · 甲 · 第二章\n\n书中原文\n春風又綠\n\n[^\n]+\n笔记文字$/);
  await open(null);
  assert.ok(await box.getByText('编辑').isDisabled());
  await click('核对入库结果');
  await box.getByText(/已存进生活碎碎念/).waitFor();
  assert.deepEqual(requests.map(r=>r.method),['PUT','GET']);
  assert.equal(requests[1].url,'https://reader.test/api/v1/note-entries/operations/'+body.save_id);
  assert.equal(await box.getByRole('button',{name:'存进碎碎念'}).count(),0);
});
test('明确拒绝入库时保留原笔记并提示删减',async t=>{
  const {box,open,save,click}=await setup(t,route=>route.fulfill({status:413,body:''}));
  await save(sample,'不删除');
  await open(null);
  await click('存进碎碎念');await click('确认入库');
  await box.getByText(/太长，未入库/).waitFor();
  assert.equal(await box.getByText('核对入库结果').count(),0);
  assert.ok(await box.getByText('编辑').isEnabled());
});
test('没存的草稿跨面板、连按 Esc、换账号、关页面都能找回，主动放弃才删',async t=>{
  const {page,open,box,click}=await setup(t);
  await open(sample);
  await box.getByLabel('我的想法').fill('留存文字');
  for(let i=0;i<3;i++)await page.keyboard.press('Escape');
  await page.evaluate(()=>mount('other'));
  await open(null);
  assert.doesNotMatch(await box.innerText(),/留存文字|春日/);
  await page.reload();
  await page.evaluate(value=>{window.css=value;},css);
  await page.addScriptTag({content:script});
  await open(null);
  await box.getByRole('button',{name:/^继续草稿/}).click();
  assert.equal(await box.getByLabel('我的想法').inputValue(),'留存文字');
  assert.equal(await box.getByLabel('书中原文').inputValue(),sample.quote);
  await page.evaluate(()=>panelApi.close());
  // 再选同一句，直接接着写。
  await open(sample);
  assert.equal(await box.getByLabel('我的想法').inputValue(),'留存文字');
  await click('关闭');
  await click('放弃修改');
  await open(null);
  assert.equal(await box.getByRole('button',{name:/^继续草稿/}).count(),0);
});
test('只选原文看一眼、写了又清空都不留草稿',async t=>{
  const {box,open,click,page}=await setup(t);
  const drafts=()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hdy-reader-draft:')).length);
  for(const paragraph of [3,4,5]){
    await open({...sample,paragraph});
    await click('关闭');
    assert.equal(await box.count(),0);
  }
  assert.equal(await drafts(),0);
  await open(sample);
  await box.getByLabel('我的想法').fill('写了又删');
  assert.equal(await drafts(),1);
  await box.getByLabel('我的想法').fill(' ');
  assert.equal(await drafts(),0);
  await click('关闭');
  assert.equal(await box.count(),0);
});
test('草稿写入失败有明确提示，编辑框中的文字保留',async t=>{
  const {box,page,open}=await setup(t);
  await open(sample);
  await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new DOMException('满','QuotaExceededError');};});
  await box.getByLabel('我的想法').fill('保留文字');
  await box.getByText(/本机草稿存储不可用/).waitFor();
  assert.equal(await box.getByLabel('我的想法').inputValue(),'保留文字');
});

const settle=page=>page.waitForTimeout(450);
async function resize(page,height,width=360){
  await page.setViewportSize({width,height});
  await page.waitForFunction(h=>innerHeight===h,height);
  await settle(page);
}
const cut=(box,...nodes)=>Promise.all(nodes.map(n=>n.evaluate(n=>{
  const a=n.getBoundingClientRect(),d=n.closest('dialog').getBoundingClientRect();
  return Math.round(Math.max(0,d.top-a.top,a.bottom-Math.min(d.bottom,innerHeight)));
})));
const long={...sample,quote:'霁，是雨停以后天色转晴。山路还湿着，林间的雾慢慢散开，溪水清亮起来，远处传来一声鸟鸣，山谷又安静下来。'.repeat(3)};
test('键盘弹出后想法框和保存按钮都完整可见，本人滑动后不抢',async t=>{
  const {page,box,open}=await setup(t,null,360,710,true);
  await open(long);
  const thought=box.getByLabel('我的想法'),save=box.getByRole('button',{name:'保存'});
  await thought.tap();
  await resize(page,447);
  assert.deepEqual(await cut(box,thought,save),[0,0]);
  await resize(page,710);
  await thought.tap();
  await box.dispatchEvent('wheel');
  await box.evaluate(n=>{n.scrollTop=0;});
  await resize(page,430);
  assert.equal(await box.evaluate(n=>n.scrollTop),0);
});
test('面板自己滚动后的一小会儿，保存按钮不接点按，免得双击选字误存',async t=>{
  const {page,box,open}=await setup(t,null,360,710,true);
  await open(long);
  const thought=box.getByLabel('我的想法'),save=box.getByRole('button',{name:'保存'});
  await thought.fill('写到一半');
  await thought.evaluate(n=>n.blur());
  await page.setViewportSize({width:360,height:447});
  await settle(page);
  await box.evaluate(n=>{n.scrollTop=0;});
  await page.evaluate(()=>{
    const root=document.body.shadowRoot,box=root.querySelector('.companion'),save=[...box.querySelectorAll('button')].find(b=>b.textContent==='保存');
    window.states=[];
    new MutationObserver(()=>states.push(save.inert)).observe(save,{attributes:true});
  });
  await thought.evaluate(n=>{n.closest('dialog').dispatchEvent(new PointerEvent('pointerdown',{pointerType:'touch'}));window.dispatchEvent(new Event('pointerup'));n.focus({preventScroll:true});});
  await page.waitForFunction(()=>states.length===2);
  assert.deepEqual(await page.evaluate(()=>states),[true,false]);
  assert.equal(await box.count(),1);
  assert.deepEqual(await cut(box,thought,save),[0,0]);
});

const settled=page=>page.waitForTimeout(120);
test('回看、返回、从这里继续读和独立页失焦快捷键',async t=>{
  const page=await browser.newPage({viewport:{width:320,height:640}});
  t.after(()=>page.close());
  const html=await readFile(new URL('index.html',base),'utf8');
  await page.setContent(html.replace(/<link[^>]+>|<script.*?<\/script>/g,''));
  await page.addStyleTag({content:css});
  const code=await build({stdin:{resolveDir:fileURLToPath(base),contents:`
    import {createReader} from './reader.mjs';
    import {createUI} from './common.mjs';
    const ui=createUI(document,new AbortController().signal);
    ui.$('library').hidden=true;
    ui.$('reader').hidden=false;
    const progress=window.progress={chapter:1,offset:.6,saved:true};
    const doc={chapters:['甲','乙'].map(title=>({title,paragraphs:Array(80).fill('山中问答')}))};
    const reader=window.reader=createReader({ui,sync:{reading(){},read:()=>progress,change:(_,row)=>Object.assign(progress,row)},
      saveSettings(){},companion:{active:false},tutor:{close(){}},notebook:{of:async()=>[],watch(){}},bookIds:b=>[b.id],openNotes(){},returnTo:s=>reader.locate({...s,returning:true}),back:()=>window.left=true});
    window.ready=reader.open({id:'test',title:'山'},doc,new AbortController());
    window.jump=()=>reader.locate({bookId:'test',chapter:0,paragraph:3,offset:0});
  `},bundle:true,write:false,target:'chrome113'});
  await page.addScriptTag({content:code.outputFiles[0].text});
  await page.evaluate(()=>window.ready);
  await page.evaluate(()=>window.jump());
  // 顶栏底栏浮在正文上面：章首的章名、滚到底的最后一个按钮，都不能被它们或「回到刚才」盖住。
  assert.deepEqual(await page.locator('#viewport').evaluate(n=>{
    const box=s=>document.querySelector(s).getBoundingClientRect(),at=n.scrollTop;
    n.scrollTop=0;
    const first=box('#text h1').top>=box('#reader>.reader-bar').bottom&&box('#text h1').bottom<=box('#review-location').top;
    n.scrollTop=n.scrollHeight;
    const last=box('#text .end').bottom<=box('.pager').top&&box('#text .end').bottom<=box('#review-location').top;
    n.scrollTop=at;
    return [first,last,box('#review-location').bottom<=box('.pager').top];
  }),[true,true,true]);
  await page.locator('#viewport').evaluate(n=>{n.scrollTop=800;window.dispatchEvent(new Event('pagehide'));});
  await page.click('#return-position');
  await settled(page);
  assert.equal(await page.locator('#text h1').textContent(),'乙');
  assert.equal(await page.evaluate(()=>progress.offset),.6);
  await page.evaluate(()=>window.jump());
  await page.click('#continue-here');
  assert.equal(await page.evaluate(()=>progress.chapter),0);
  assert.doesNotMatch(await page.locator('.kicker').textContent(),/选中文字/);
  await page.evaluate(()=>document.activeElement.blur());
  await page.keyboard.press('ArrowRight');
  await settled(page);
  assert.equal(await page.locator('#text h1').textContent(),'乙');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>window.left),true);
});
