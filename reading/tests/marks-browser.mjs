import {addSpot,removeSpot} from './bookmark-actions.mjs';
// [OLD=旧版的 dist] node tests/marks-browser.mjs  书签跟着现有的同步走：两台设备加、取消、同时动。先 node build.mjs。书和云盘全是现编的。
// 给了 OLD（例如网站 346 的 reading/dist），再验一遍退回旧版：旧页面打开同一个本机库，书签只当普通划线，不报错。
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {excerpts,mergeRecords,recordsText} from '../desk.mjs';
import {sha} from './server-drive-fixture.mjs';

const {origin,close,drive,env}=await startPreview(),browser=await chromium.launch(),errors=[];
const types={html:'text/html',js:'text/javascript',mjs:'text/javascript',css:'text/css',svg:'image/svg+xml'};
// 假的东京收件程序，和真脚本用同一份计算。
async function desk(){
  const call=async body=>(await fetch(origin+'/api/reading/desk',{method:'POST',body:JSON.stringify(body),
    headers:{'content-type':'application/json','x-reading-desk':'1',authorization:'Bearer '+env.DRIVE_ARCHIVE_SYNC_TOKEN}})).json();
  const {events}=await call({action:'pull'}),node=drive.nodes.get('records'),merged=mergeRecords(node?node.body.toString():null,events);
  const {out,file}=await excerpts(merged.file,async()=>null,origin),body=Buffer.from(recordsText(file));
  assert.equal([...out.values()].some(({text})=>/书签/.test(text)),false);
  if(!node){drive.folder('kept','阅读记录','shelf');drive.file('records','records.json',body,'kept');}
  else Object.assign(node,{body,size:String(body.length),sha256Checksum:sha(body)});
  if(merged.keys.length)await call({action:'ack',keys:merged.keys});
  return {file,out};
}
async function device(width,height,context){
  context||=await browser.newContext({viewport:{width,height}});
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push(e.message));
  const home=async()=>{await page.goto('about:blank');await page.goto(origin+'/reading/');await page.locator('#import:enabled').waitFor();await page.waitForTimeout(700);};
  const read=async()=>{
    await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
    await page.locator('#text h1').waitFor();
    await page.getByRole('button',{name:'从头看'}).click({timeout:900}).catch(()=>{});
    await page.waitForTimeout(200);
  };
  const turn=async name=>{
    await page.click('#toc');
    await page.locator('#panel').getByText(name).click();
    await page.getByRole('heading',{name}).waitFor();
    const stay=page.getByRole('button',{name:'不用回去'});
    if(await stay.isVisible())await stay.click();
    await page.waitForTimeout(200);
  };
  const lit=()=>page.locator('#mark-spot').getAttribute('aria-pressed');
  // 切一下网络，马上同步一次。
  const pass=async()=>{await page.evaluate(()=>dispatchEvent(new Event('online')));await page.waitForTimeout(1900);};
  const notes=()=>page.evaluate(async()=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'))||{};
    if(!name)return [];
    const db=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);});
    const all=await new Promise(r=>{db.transaction('notes').objectStore('notes').getAll().onsuccess=e=>r(e.target.result);});
    db.close();
    return all.map(n=>[n.spot?'签':'线',n.source.chapterTitle,n.thought].filter(Boolean).join(' ')).sort();
  });
  const list=async()=>{
    await page.click('#mark-spot');
    await page.waitForTimeout(300);
    const all=await page.locator('#panel .contents-go b').allTextContents();
    await page.click('#close');
    return all;
  };
  const press=async()=>{const was=await lit();if(was==='true')await removeSpot(page,(await page.locator('#text h1').innerText()).trim().split(/\s+/).at(-1));else await addSpot(page);await page.waitForFunction(was=>document.querySelector('#mark-spot').getAttribute('aria-pressed')!==was,was);await page.waitForTimeout(250);};
  return {page,context,home,read,turn,lit,pass,notes,list,press};
}
// 同一个浏览器换上旧版页面：本机库、登录都不变。
async function older(context,dist){
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push('旧版 '+e.message));
  await page.route(url=>url.pathname.startsWith('/reading/'),async route=>{
    const path=new URL(route.request().url()).pathname,file=path==='/reading/'?'/reading/index.html':path,body=await readFile(dist+file).catch(()=>null);
    return route.fulfill(body?{status:200,body,contentType:types[file.split('.').pop()]||'application/octet-stream'}:{status:404});
  });
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.waitForTimeout(700);
  assert.equal(await page.locator('#mark-spot').count(),0,'确实是旧版页面');
  return page;
}
try{
  const a=await device(1100,800),b=await device(390,844);
  await a.home();await a.read();await a.press();
  await a.turn('第三章 旧网');await a.press();
  await a.pass();
  await b.home();await b.read();
  assert.equal(await b.lit(),'true','另一台打开就是亮的');
  assert.deepEqual(await b.list(),['第一章 退潮','第三章 旧网']);
  await b.turn('第一章 退潮');
  await b.press();
  assert.equal(await b.lit(),'false');
  await b.pass();await desk();await a.pass();
  assert.deepEqual(await a.list(),['第三章 旧网'],'一台取消，另一台跟着没有');
  assert.equal(await a.lit(),'true');
  console.log('✓ 加和取消都到了另一台');

  // 两台都断网，在同一屏各加一次；再各自取消同一条。
  for(const x of [a,b])await x.context.setOffline(true);
  for(const x of [a,b]){await x.turn('第五章 远行');await x.press();}
  await a.context.setOffline(false);await a.pass();
  await b.context.setOffline(false);await b.pass();await a.pass();await desk();await a.pass();await b.pass();
  assert.equal((await a.notes()).length,3,'两份都在，没有互相盖掉');
  for(const x of [a,b])assert.deepEqual(await x.list(),['第三章 旧网','第五章 远行'],'列表里只列一条');
  await a.press();
  assert.equal(await a.lit(),'false','一次取消干净');
  await a.pass();await b.pass();
  assert.deepEqual([await b.lit(),await b.list()],['false',['第三章 旧网']]);
  for(const x of [a,b])await x.context.setOffline(true);
  for(const x of [a,b]){await x.turn('第三章 旧网');await x.press();}
  for(const x of [a,b]){await x.context.setOffline(false);await x.pass();}
  await desk();await a.pass();await b.pass();
  for(const x of [a,b])assert.deepEqual(await x.notes(),[]);
  await a.press();await a.pass();await b.pass();
  assert.equal(await b.lit(),'true','都取消过以后还能再加');
  const {file,out}=await desk();
  assert.equal(out.size,0,'书签不进 Obsidian 的摘抄');
  assert.ok(file.records.some(r=>r.data?.spot===true&&r.data.kind==='mark'));
  console.log('✓ 两台同时加、同时取消都不乱');

  if(process.env.OLD){
    // 退回旧版：书签是一条普通划线，正文里画着线，笔记里看得到。
    const old=await older(b.context,process.env.OLD);
    await old.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
    await old.getByRole('heading',{name:'第三章 旧网'}).waitFor();
    const quote=file.records.find(r=>r.data?.spot).data.source.quote;
    await old.waitForFunction(quote=>[...CSS.highlights.get('hdy-mark')||[]].some(range=>String(range)===quote),quote);
    await old.click('#reader-notes');
    const card=old.locator('dialog.companion article:not(.record-item)');
    await card.first().waitFor();
    assert.equal(await card.count(),1);
    assert.equal(await card.locator('.companion-kind').innerText(),'划线');
    assert.equal(await card.locator('blockquote').innerText(),quote);
    // 旧版里给它写了想法，另一台同时取消了书签：写的字留下，新版里算一条想法。
    await b.page.close();
    await a.context.setOffline(true);await a.press();
    await card.getByRole('button',{name:'编辑'}).click();
    await old.getByLabel('我的想法').fill('在旧版上写的想法');
    await old.getByRole('button',{name:'保存',exact:true}).click();
    await old.getByText('已保存').waitFor();
    await old.waitForTimeout(3500);
    await a.context.setOffline(false);await a.pass();await desk();await a.pass();
    assert.deepEqual(await a.notes(),['签 第三章 旧网 在旧版上写的想法']);
    assert.deepEqual(await a.list(),[],'写了想法就不再当书签');
    await a.page.click('#reader-notes');
    await a.page.locator('dialog.companion').getByText('在旧版上写的想法').waitFor();
    assert.equal(await a.page.locator('dialog.companion article:not(.record-item) .companion-kind').innerText(),'想法');
    // 图片、没有原文的书签，旧版也打得开。
    await a.page.locator('dialog.companion').getByRole('button',{name:'关闭',exact:true}).click();
    await a.page.click('#back');
    await a.page.locator('#books').getByRole('button',{name:'阅读《渔港地图册》',exact:true}).click();
    await a.page.locator('#text canvas').waitFor();
    await a.page.waitForFunction(()=>document.querySelector('.textLayer span')?.textContent);
    await a.press();
    const back=await older(a.context,process.env.OLD);
    await back.click('#shelf-companion');
    await back.locator('dialog.companion article',{hasText:'渔港地图册'}).locator('.companion-source').click();
    await back.locator('#text canvas').waitFor();
    console.log('✓ 退回旧版：书签只当普通划线，写的想法不丢，不报错');
  }else console.log('- 没有给 OLD，跳过旧版页面');
  assert.deepEqual(errors,[]);
}finally{await browser.close();close();}
process.exit(0);
