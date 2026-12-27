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
  const root=document.body.attachShadow({mode:'open'});
  root.innerHTML='<style>'+window.css+'</style><main id="reading-app"><dialog id="panel"><button id="close"></button></dialog></main>';
  const ui=createUI(root,new AbortController().signal);
  window.mount=(scope='test')=>{
    window.panelApi?.close();
    window.panelApi=createCompanion({ui,scope,locate:s=>{window.target=s;return true;},
      check:async()=>{window.checks++;return window.allowed;}});
  };
  window.checks=0;window.allowed=true;mount();
`},bundle:true,write:false,target:'chrome113'})).outputFiles[0].text;
let browser;
before(async()=>{browser=await chromium.launch();});
after(()=>browser.close());
const sample={bookId:'local-a',title:'春日',author:'甲',chapter:1,chapterTitle:'第二章',offset:.4,paragraph:3,quote:'春風又綠'};
async function setup(t,respond,width=320){
  const page=await browser.newPage({viewport:{width,height:640},serviceWorkers:'block'});
  page.setDefaultTimeout(3000);
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const url=route.request().url();
    if(url==='https://reader.test/')return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
    if(respond&&url.startsWith('https://reader.test/api/'))return respond(route);
    errors.push(url);return route.abort();
  });
  await page.goto('https://reader.test/');
  await page.evaluate(value=>{window.css=value;},css);
  await page.addScriptTag({content:script});
  const box=page.locator('.companion[open]');
  const click=name=>box.getByRole('button',{name,exact:true}).click();
  const open=async s=>{
    await page.evaluate(source=>panelApi.open(source),s);
    await box.locator('div[inert]').waitFor({state:'detached'});
  };
  const save=async (s,value)=>{
    await open(s);
    await box.getByLabel('我的感悟').fill(value);
    await click('保存到本机');
    await box.locator('article').first().waitFor();
  };
  return {page,box,open,click,save};
}
test('本机摘录、感悟、编辑、返回、来源、分账号与删除',async t=>{
  const {page,box,open,click,save}=await setup(t);
  await save(sample,'<b>草稿</b>');
  assert.equal(await box.locator('article b').count(),0);
  assert.ok(await box.evaluate(node=>node.scrollWidth<=node.clientWidth));
  await click('编辑');
  assert.ok(await box.getByLabel('书中原文').evaluate(n=>n.readOnly));
  await box.getByLabel('我的感悟').fill('新感悟');
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.evaluate(()=>panelApi.back());
  await click('取消');
  assert.equal(await box.getByLabel('我的感悟').inputValue(),'新感悟');
  await click('保存到本机');
  await box.locator('article').getByText(/新感悟/).waitFor();
  await box.locator('.companion-source').click();
  assert.deepEqual(await page.evaluate(()=>target),sample);
  await save({...sample,bookId:'local-b',quote:''},'另一篇');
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
  await box.getByText('已删除本机笔记').waitFor();
  await open(null);
  assert.equal(await box.locator('article').count(),1);
  await page.evaluate(()=>panelApi.close());
  assert.equal(await page.locator('.companion').allTextContents().then(a=>a.join('')),'');
});
test('关联只读本机，排除自身，关闭后记住选择',async t=>{
  const {page,box,open,click,save}=await setup(t);
  await save(sample,'旧感悟');
  await click('编辑');
  assert.equal(await box.locator('summary').count(),0);
  await open({...sample,bookId:'local-b',quote:'又見春風'});
  await box.locator('summary').click();
  assert.match(await box.locator('details').innerText(),/旧感悟/);
  await click('关闭关联提示');
  await page.evaluate(()=>mount());
  await open(sample);
  assert.equal(await box.locator('summary').count(),0);
  await click('开启关联提示');
  assert.equal(await box.locator('summary').count(),1);
});
