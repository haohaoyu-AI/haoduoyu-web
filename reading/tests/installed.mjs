// Opt in to a real mirror test of the installed workbench bundle.
// Run from the root after npm run build. Uses a disposable local user and DB.
import {fixture, USERNAME, PASSWORD} from '../../tests/harness.mjs';
import {chromium} from 'playwright';
import {sampleEpub,samplePdf} from './formats-fixtures.mjs';
import {catalog} from '../library/index.mjs';
import {mirrors} from '../library/source.mjs';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import assert from 'node:assert/strict';

const allowed=new Set(catalog.flatMap(b=>mirrors(b.id.slice(4))));
const tmp=await mkdtemp(join(tmpdir(),'hdy-reading-'));
const dir=fileURLToPath(new URL('../artifacts/installed/',import.meta.url));
const worker=fileURLToPath(new URL('../../dist/server/index.js',import.meta.url));
const runtime=JSON.parse(await readFile(new URL('../../runtime.json',import.meta.url)));
const reserve=createServer();
await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));
const port=reserve.address().port;
const origin='http://127.0.0.1:'+port;
await new Promise(resolve=>reserve.close(resolve));
const app=await fixture(null,{port,origin,persist:tmp});
const errors=[];
const requests=[];
let browser;
let mirrorCount=0;
try{
  await mkdir(dir,{recursive:true});
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  await app.mf.setOptions({modules:true,cf:false,scriptPath:worker,modulesRoot:dirname(worker),
    compatibilityDate:runtime.compatibility_date,compatibilityFlags:runtime.compatibility_flags,
    d1Databases:['DB'],d1Persist:tmp,host:'127.0.0.1',port,bindings:{
      SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,
      PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',RECORDING_LIBRARY:'1',DIARY_PAGE:'1'
    },
    async outboundService(req){
      if(!allowed.has(req.url))return new Response(null,{status:502});
      assert.ok(!req.headers.has('cookie')&&!req.headers.has('authorization')&&!req.headers.has('referer'));
      mirrorCount++;
      const resp=await fetch(req.url,{redirect:'manual',signal:AbortSignal.timeout(9000)});
      return new Response(resp.body,{status:resp.status,headers:{'Content-Type':resp.headers.get('Content-Type')||''}});
    }
  });
  await app.mf.ready;
  browser=await chromium.launch();
  for(const width of [1360,390]){
    const mobile=width<500;
    const p=await browser.newPage({viewport:{width,height:mobile?844:940},isMobile:mobile,hasTouch:mobile});
    const shot=name=>p.screenshot({path:dir+width+'-'+name+'.png',animations:'disabled'});
    // Emulate the API surface of older Android WebViews, including the standalone entry.
    if(mobile)await p.addInitScript(()=>{delete AbortSignal.any; delete AbortSignal.timeout;});
    p.setDefaultTimeout(26000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('request',req=>{
      const url=new URL(req.url());
      if(url.origin!==origin&&url.protocol!=='data:')errors.push('Off-site browser request');
      if(url.pathname.startsWith('/api/reading/'))requests.push(url.pathname);
    });
    p.on('console',msg=>{if(msg.type()==='error'&&/Content Security Policy/.test(msg.text()))errors.push(msg.text().slice(0,120));});
    p.on('response',r=>{if(r.status()>=400&&r.url().includes('/reading/'))console.log('reading status',r.status(),new URL(r.url()).pathname);});
    assert.equal((await p.request.get(origin+'/api/reading/session')).status(),401);
    const login=await p.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:USERNAME,password:PASSWORD}});
    assert.equal(login.status(),200);
    await p.goto(origin);
    const start=mirrorCount;
    const entry=p.locator('.reading-entry:visible').first();
    await entry.waitFor();
    await p.waitForFunction(()=>!document.body.innerText.includes("正在读取完整数据"));
    await shot('workbench');
    const workbenchURL=p.url();
    await entry.click();
    const room=p.locator('dialog.reading-room');
    const query=room.locator('#query');
    await room.locator('.open').first().waitFor();
    assert.equal(await room.locator('.book').count(),catalog.length);
    await shot('library');
    for(const [q,want] of [['不存在的测试书号XYZ',null],['羅貫中','三国演义'],['西游记','西游记'],['石頭記','红楼梦']]){
      await query.fill(q);
      await query.press('Enter');
      if(want)assert.equal(await room.locator('.open strong').first().textContent(),want);
      else assert.equal(await room.locator('.book').count(),0);
    }
    await shot('search');
    assert.equal(start,mirrorCount);
    const read=async text=>room.locator('#text').filter({hasText:text}).waitFor();
    await room.locator('.star').first().click();
    await room.locator('.open').first().click();
    await read('1 / 120');
    await room.locator('#tune').click();
    await room.getByRole('button',{name:'简体',exact:true}).click();
    await read('甄士隐');
    await room.locator('#close').click();
    await shot('first');
    async function jump(n){
      await room.locator('#toc').click();
      const field=room.locator('#panel input');
      await field.fill(String(n));
      await field.press('Enter');
      await read(n+' / 120');
    }
    await jump(120);
    await shot('last');
    await jump(9);
    await room.locator('#viewport').evaluate(v=>{v.scrollTop=(v.scrollHeight-v.clientHeight)*.42;});
    await p.waitForTimeout(250);
    await room.locator('#back').click();
    await room.locator('#return-home').click();
    await room.waitFor({state:'detached'});
    await p.reload();
    await entry.click();
    await room.locator('#shelf').click();
    await room.locator('#local-status').waitFor();
    await room.locator('.open').first().click();
    await read('9 / 120');
    await p.waitForTimeout(350);
    const offset=await room.locator('#viewport').evaluate(v=>v.scrollTop/(v.scrollHeight-v.clientHeight));
    assert.ok(Math.abs(offset-.42)<.025,'Wrong position '+offset);
    await shot('resume');
    await room.locator('#back').click();
    for(const [name,bytes,phrase] of [['合成.txt','第一章 测试\n合成的第一句。','合成的第一句'],['合成.epub',sampleEpub(),'清晨'],['合成.pdf',samplePdf(),'1 / 2']]){
      await room.locator('#import').click();
      const file=p.waitForEvent('filechooser');
      await room.locator('#panel-body button').first().click();
      await (await file).setFiles({name,mimeType:'application/octet-stream',buffer:Buffer.from(bytes)});
      await read(phrase);
      if(name.endsWith('pdf')){
        await room.locator('canvas').first().waitFor();
        await room.locator('#next').click();
        await read('2 / 2');
      }
      await room.locator('#back').click();
    }
    await room.locator('#return-home').click();
    await room.waitFor({state:'detached'});
    assert.equal(p.url(),workbenchURL);
    await p.goto(origin+'/reading/');
    await p.locator('#books .open').first().waitFor();
    await p.close();
    console.log(width,'OK',catalog.length,'books, search, open, 120/120, resume',offset,'TXT EPUB PDF');
  }
  assert.ok(!requests.some(q=>q.includes('/state')));
  assert.deepEqual(errors,[]);
}catch(e){
  const p=browser?.contexts().at(-1)?.pages().at(-1);
  if(p)await p.screenshot({path:dir+'failure.png'}).catch(()=>{});
  console.error(errors.slice(0,3));
  throw e;
}finally{
  await browser?.close();
  await app.mf.dispose();
  await rm(tmp,{recursive:true,force:true});
}
