// 在仓库根目录 npm run build 之后运行：node reading/tests/installed.mjs [截图目录]
// 用真正要发布的 Worker 走一遍：工作台里点「书房」、打开云盘里的书、选字、问书童、摘抄、关掉再开接着读。
// 临时账号、临时数据库，所有出站请求由假云盘接收，不连真实服务。
import {fixture, USERNAME, PASSWORD} from '../../tests/harness.mjs';
import {chromium} from 'playwright';
import {fillShelf} from './sample-shelf.mjs';
import {secret,simulatedDrive} from './server-drive-fixture.mjs';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import assert from 'node:assert/strict';

const tmp=await mkdtemp(join(tmpdir(),'hdy-reading-'));
const dir=process.argv[2]?process.argv[2]+'/':fileURLToPath(new URL('../artifacts/installed/',import.meta.url));
const worker=fileURLToPath(new URL('../../dist/server/index.js',import.meta.url));
const runtime=JSON.parse(await readFile(new URL('../../runtime.json',import.meta.url)));
const reserve=createServer();
await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));
const port=reserve.address().port;
const origin='http://127.0.0.1:'+port;
await new Promise(resolve=>reserve.close(resolve));
const app=await fixture(null,{port,origin,persist:tmp});
const drive=simulatedDrive(),errors=[];
await fillShelf(drive);
let browser;
try{
  await mkdir(dir,{recursive:true});
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  await app.mf.setOptions({modules:true,cf:false,scriptPath:worker,modulesRoot:dirname(worker),
    compatibilityDate:runtime.compatibility_date,compatibilityFlags:runtime.compatibility_flags,
    d1Databases:['DB'],d1Persist:tmp,host:'127.0.0.1',port,bindings:{
      SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,
      PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_AUDIO:secret
    },
    outboundService(req){
      if(req.headers.has('cookie')||req.headers.has('x-reading-owner'))errors.push('带着登录信息出站');
      if(!/(?:googleapis\.com|weread\.qq\.com)$/.test(new URL(req.url).hostname))return new Response(null,{status:502});
      return drive.reply(req);
    }
  });
  await app.mf.ready;
  browser=await chromium.launch();
  for(const width of [1360,390]){
    const mobile=width<500;
    const p=await browser.newPage({viewport:{width,height:mobile?844:940},isMobile:mobile,hasTouch:mobile});
    const shot=name=>p.screenshot({path:dir+'installed-'+width+'-'+name+'.png',animations:'disabled'});
    // 旧安卓 WebView 没有这两个接口。
    if(mobile)await p.addInitScript(()=>{delete AbortSignal.any; delete AbortSignal.timeout;});
    p.setDefaultTimeout(15000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('request',req=>{
      const url=new URL(req.url());
      if(url.origin!==origin&&!['data:','blob:'].includes(url.protocol))errors.push('站外请求 '+url.origin);
    });
    p.on('console',msg=>{if(msg.type()==='error'&&/Content Security Policy/.test(msg.text()))errors.push(msg.text().slice(0,160));});
    for(const path of ['session','drive','weread'])assert.equal((await p.request.get(origin+'/api/reading/'+path)).status(),401);
    const login=await p.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:USERNAME,password:PASSWORD}});
    assert.equal(login.status(),200);
    await p.goto(origin);
    const entry=p.locator('.reading-entry:visible').first();
    await entry.waitFor();
    await p.waitForFunction(()=>!document.body.innerText.includes('正在读取完整数据'));
    const workbenchURL=p.url();
    await entry.click();
    const room=p.locator('dialog.reading-room');
    const book=name=>room.locator('#books').getByRole('button',{name:'阅读《'+name+'》',exact:true});
    await book('潮汐笔记').waitFor();
    await room.locator('.jacket img').nth(1).waitFor();
    assert.equal(await room.locator('.book').count(),6);
    await shot('书架');
    await book('潮汐笔记').click();
    await room.getByRole('button',{name:'从头看'}).click();
    await room.locator('#text p').first().evaluate(line=>{
      const node=line.firstChild,from=node.data.indexOf('潮平'),range=document.createRange();
      range.setStart(node,from);range.setEnd(node,from+11);
      const selection=line.getRootNode().getSelection?.()||getSelection();
      selection.removeAllRanges();selection.addRange(range);
    });
    const menu=room.locator('.pick-menu:not([hidden])');
    await menu.waitFor();
    assert.equal(await menu.locator('button').first().innerText(),'问书童');
    await shot('选字');
    await menu.locator('[data-act=keep]').click();
    await room.locator('#toast').getByText('已摘抄').waitFor();
    await room.locator('#next').click();
    await room.locator('#text h1',{hasText:'第二章'}).waitFor();
    await p.waitForTimeout(950);
    await room.locator('#back').click();
    await room.locator('#return-home').click();
    await room.waitFor({state:'detached'});
    assert.equal(p.url(),workbenchURL);
    await p.reload();
    await entry.click();
    await room.locator('#resume button').click();
    await room.locator('#text h1',{hasText:'第二章'}).waitFor();
    await room.locator('#reader-notes').click();
    await room.locator('.companion article',{hasText:'潮平两岸阔'}).first().waitFor();
    await shot('笔记');
    await room.locator('.companion').getByRole('button',{name:'关闭',exact:true}).click();
    await room.locator('#back').click();
    await room.locator('#return-home').click();
    await room.waitFor({state:'detached'});
    // 独立入口给桌面小窗用。
    await p.goto(origin+'/reading/');
    await p.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).waitFor();
    await p.close();
    console.log('✓ '+width+' 发布版走通');
  }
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
