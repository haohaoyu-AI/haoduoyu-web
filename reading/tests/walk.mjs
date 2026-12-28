import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {catalog} from '../library/index.mjs';
import {sampleEpub,samplePdf} from './formats-fixtures.mjs';

const browser=await chromium.launch();
const {origin,close}=await startPreview();
const errors=[];
const live=process.argv.includes('--public');
const writes=[];
const requests=[];
const book='lib-24264';
const sample=Array.from({length:120},(_,i)=>'第'+(i+1)+'回 第'+(i+1)+'段合成场景\n'+
  '公版书籍离线走查，第一行。\n'.repeat(45)+'本章末句。').join('\n');
const shot=(p,name)=>p.screenshot({path:'artifacts/'+name+'.png',animations:'disabled'});
async function windowAt(width,height){
  const p=await browser.newPage({viewport:{width,height},hasTouch:width<500,deviceScaleFactor:1});
  p.setDefaultTimeout(26000);
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{
    assert.equal(new URL(r.url()).origin,origin);
    requests.push(new URL(r.url()).pathname);
    if(r.method()==='PUT')writes.push(JSON.parse(r.postData()));
  });
  p.on('console',msg=>{if(msg.type()==='error'&&msg.text().includes('Content Security Policy'))errors.push(msg.text());});
  if(!live)await p.route('**/api/reading/public/'+book,r=>r.fulfill({contentType:'text/plain; charset=utf-8',body:sample}));
  await p.goto(origin+'/reading/');
  await p.locator('.open').first().waitFor();
  return p;
}
const back=async p=>{
  await p.click('#back');
  await p.waitForSelector('#library:visible');
};
async function add(p,name,bytes){
  await p.click('#import');
  const chooser=p.waitForEvent('filechooser');
  await p.click('#panel-body button');
  await (await chooser).setFiles({name,mimeType:'application/octet-stream',buffer:Buffer.from(bytes)});
}
async function select(p,pattern){
  await p.waitForSelector('#reader:visible');
  await p.waitForFunction(re=>new RegExp(re).test(document.querySelector('#text')?.textContent),pattern);
}
async function seek(p,number){
  await p.click('#toc');
  const input=p.locator('dialog input');
  await input.fill(String(number));
  await input.press('Enter');
}
try{
  await mkdir('artifacts',{recursive:true});
  const p=await windowAt(1360,930);
  assert.equal(await p.locator('.book').count(),catalog.length);
  for (const width of [1360,1024,820,768,620,430,390,360,320]){
    await p.setViewportSize({width,height:width>700?930:844});
    const ok=await p.evaluate(()=>{
      const title=document.querySelector('h1').getBoundingClientRect();
      const search=document.querySelector('#search').getBoundingClientRect();
      return document.documentElement.scrollWidth===innerWidth&&title.bottom<search.top&&search.right<=innerWidth&&
        [...document.querySelectorAll('.jacket>span')].every(n=>n.scrollWidth<=n.clientWidth+2&&n.scrollHeight<=n.clientHeight+2);
    });
    assert.ok(ok,'书房布局 '+width);
    if([1360,390,320].includes(width))await shot(p,'home-'+width);
  }
  const noText=()=>requests.every(x=>!x.includes('/public/')&&!x.includes('/drive/')&&!x.includes('/pdfjs/'));
  await p.getByRole('button',{name:'诗词',exact:true}).click();
  assert.ok(await p.locator('.open').count()<catalog.length);
  await p.fill('#query','无结果12345');
  assert.equal(await p.locator('.open').count(),0);
  await p.fill('#query','石頭記');
  await p.click('#search button');
  assert.equal(await p.locator('.open').count(),1);
  assert.ok(noText());
  await p.click('.star');
  await p.click('#shelf');
  assert.equal(await p.locator('.book').count(),1);
  await p.setViewportSize({width:390,height:844});
  await p.click('.open');
  await select(p,'1 / 120');
  await p.click('#tune');
  await p.getByRole('button',{name:'简体',exact:true}).click();
  if(live)await p.waitForFunction(()=>document.querySelector('#text h1')?.textContent.includes('甄士隐'));
  await p.click('#close');
  await shot(p,'reading-phone');
  await p.click('#toc');
  await shot(p,'directory-phone');
  await p.click('#close');
  await seek(p,120);
  await select(p,'120 / 120');
  await p.click('#prev');
  await select(p,'119 / 120');
  await p.click('#next');
  await select(p,'120 / 120');
  await seek(p,9);
  await select(p,'9 / 120');
  await p.waitForTimeout(100);
  await p.locator('#viewport').evaluate(n=>{n.scrollTop=(n.scrollHeight-n.clientHeight)*.42;});
  await p.waitForTimeout(100);
  await back(p);
  await p.waitForTimeout(250);
  assert.equal(requests.filter(x=>x.includes('/public/')).length,1);
  const last=writes.at(-1);
  assert.equal(last.chapter,8);
  assert.ok(Math.abs(last.offset-.42)<.01);
  assert.equal(last.saved,true);
  const desktop=await windowAt(1360,920);
  await desktop.click('.resume');
  await select(desktop,'9 / 120');
  await desktop.waitForTimeout(200);
  const offset=await desktop.locator('#viewport').evaluate(n=>n.scrollTop/(n.scrollHeight-n.clientHeight));
  assert.ok(Math.abs(offset-.42)<.01,'不同宽度从相同章节和相对位置续读');
  await shot(desktop,'reading-desktop');
  await desktop.close();
  console.log('✓ 9 种宽度，书源筛选、别名搜书、空结果、无预取、书架、目录、首末章和两端续读');
  const txt='书名：本机测试\n作者：测试作者\n第一章 潮声\n'+'没有上传原文。\n'.repeat(100)+'第二章 夜航\n星海 <img src="x">。';
  await add(p,'潮声.txt',txt);
  await select(p,'没有上传原文');
  await p.click('#tune');
  await p.getByRole('button',{name:'夜间',exact:true}).click();
  await p.getByRole('button',{name:'24',exact:true}).click();
  await p.click('#close');
  assert.equal(await p.locator('#text').evaluate(n=>getComputedStyle(n).fontSize),'24px');
  await p.click('#next');
  await select(p,'星海');
  assert.equal(await p.locator('#text img').count(),0);
  await p.click('.end');
  await back(p);
  await p.reload();
  await p.waitForSelector('.open');
  await p.fill('#query','测试作者');
  await p.click('.open');
  await select(p,'星海');
  assert.equal(await p.locator('body').getAttribute('data-theme'),'night');
  await back(p);
  await add(p,'小舟.epub',sampleEpub());
  await select(p,'清晨');
  await p.click('#next');
  await select(p,'2 / 2');
  await back(p);
  await add(p,'小舟.pdf',samplePdf());
  await p.waitForSelector('canvas');
  await p.waitForFunction(()=>document.querySelector('canvas')?.height>200);
  await p.click('#next');
  await select(p,'2 / 2');
  await p.click('#tune');
  await p.getByRole('button',{name:'150%'}).click();
  await p.click('#close');
  await p.waitForFunction(()=>document.querySelector('canvas')?.clientWidth>innerWidth);
  await back(p);
  await add(p,'损坏.epub','this is not an ebook');
  await p.waitForSelector('#panel[open]');
  await p.click('#close');
  assert.ok(writes.every(w=>Object.keys(w).sort().join(',')==='chapter,offset,progress,revision,saved'));
  assert.deepEqual(errors,[]);
  assert.equal(p.context().pages().length,1);
  console.log('✓ TXT / EPUB / PDF，本机导入、重开、纸张与字号、缩放、错误提示、无跳转、同步不带书名和正文');
} finally {
  await browser.close();
  close();
}
