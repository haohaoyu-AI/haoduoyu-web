// OLD 指向 414 的 reading/dist，复用同一个隔离的 Chromium 数据库。
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const {origin,drive,tutor,close}=await startPreview();
const browser=await chromium.launch(),errors=[];
const words='渔船刚从上游回来，船夫说，山上的雨一直没有停过，旧渡口那块露出水面的石头，如今已被河水淹没了。';
drive.file('river','渡口记事 - 小舟.txt',['书名：渡口记事','作者：小舟','第一章 雨夜',...Array.from({length:40},(_,i)=>'第'+(i+1)+'天，'+words)].join('\n'));
try{
  const ctx=await browser.newContext();
  await ctx.request.get(origin+"/reading/");
  async function page(width,old=false){
    const p=await ctx.newPage();
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(8500);
    await p.setViewportSize({width,height:800});
    if(old)await p.route(url=>url.pathname.startsWith('/reading/'),async route=>{
      const path=new URL(route.request().url()).pathname;
      const file=path==='/reading/'?'/reading/index.html':path;
      const body=await readFile(process.env.OLD+file).catch(()=>null);
      await route.fulfill({status:body?200:404,body:body||'',contentType:({html:'text/html; charset=utf-8',js:'text/javascript',css:'text/css'})[file.split('.').pop()]||'application/octet-stream'});
    });
    await p.goto(origin+'/reading/');
    const open=p.locator('#books .open').filter({hasText:'渡口记事'}).first();
    await open.or(p.locator('#text p').first()).first().waitFor().catch(async e=>{console.error(errors,(await p.locator('body').innerText()).slice(0,320));throw e;});
    if(await open.isVisible())await open.click();
    await p.locator('#text p').first().waitFor();
    await p.waitForTimeout(450);
    return p;
  }
  if(process.env.OLD){
    const old=await page(1280,true);
    await old.click('#mark-spot');
    await old.locator('#mark-spot[aria-pressed=true]').waitFor();
    await old.close();
    const fresh=await page(1280);
    await fresh.click('#mark-spot');
    await fresh.locator('#panel .contents-off').first().waitFor();
    await fresh.close();
    console.log('414 → 416 旧版书签保留');
  }
  for(const width of [952,390]){
    const p=await page(width);
    const n=tutor.asked.length;
    await p.click('#reader-tutor');
    const box=p.locator('.tutor-opening');
    await box.waitFor();
    await p.waitForTimeout(550);
    const field=await p.locator(".tutor-ask textarea").boundingBox();
    assert.ok(field.y+field.height<=800,"输入框在可见范围");
    assert.equal(await box.locator('.tutor-opening-meta').innerText(),'随读');
    assert.ok(await box.locator('blockquote').evaluate(q=>q.clientHeight<=Math.ceil(parseFloat(getComputedStyle(q).lineHeight)*3)));
    if(process.env.READING_SHOTS)await p.screenshot({path:process.env.READING_SHOTS+'/chat-'+width+'.png'});
    await box.getByRole('button',{name:'联系自己'}).click();
    await p.getByText('没有已授权且相关的记录，未发送提问').waitFor();
    assert.equal(tutor.asked.length,n);
    await p.close();
    console.log(width,'正式样式，章节不重复、引用最多三行、无授权零请求');
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();close();}
