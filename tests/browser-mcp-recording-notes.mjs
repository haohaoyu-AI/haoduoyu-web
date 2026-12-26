// 仅本机合成数据。先 npm ci --prefix tests/pwa-browser，构建后运行本文件。
import {chromium} from './pwa-browser/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {fixture,ORIGIN} from './harness.mjs';
import {privateDiary} from './private-diary.mjs';
import {savedRecordingNote} from './mcp-recording-client.mjs';
import worker from '../dist/server/index.js';

const {db,mf}=await fixture(),browser=await chromium.launch();
try {
  const {bindings,cookie}=await privateDiary(db);
  const env={...bindings,DB:db,SITE_ORIGIN:ORIGIN,RECORDING_LIBRARY:'1',DIARY_PAGE:'1',
    DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
  const id=randomUUID().toUpperCase();
  const note=await savedRecordingNote(env,cookie,id);
  const quiet=await savedRecordingNote(env,cookie,randomUUID(),'回来以后整理照片。');
  await mkdir('artifacts/recording-notes',{recursive:true});
  for(const width of [390,1366]){
    const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block',locale:'zh-CN',timezoneId:'Asia/Shanghai'});
    await context.addCookies([{name:'matrix_session',value:cookie.split('=')[1],url:ORIGIN}]);
    const page=await context.newPage(),failures=[];
    page.on('pageerror',error=>failures.push(error.name));
    page.setDefaultTimeout(16000);
    let details=0;
    await page.route('**/*',async route=>{
      const req=route.request(),address=new URL(req.url());
      if(address.origin!==ORIGIN)return route.abort();
      if(address.pathname==='/api/v1/recordings/'+id)details++;
      const method=req.method();
      const response=await worker.fetch(new Request(req.url(),{method,headers:await req.allHeaders(),
        ...(!['GET','HEAD'].includes(method)?{body:req.postDataBuffer()}:{} )}),env);
      await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    });
    const card=page.locator('[data-note-entry="'+note.note_entry_id+'"].note-entry-saved');
    const open=async(first,transcript,summary)=>{
      const saved=await note.save('edit',transcript);
      const last=await note.save('summary',summary);
      assert.equal(last.revision,saved.revision+1);
      if(first)await page.goto(ORIGIN+'/?page=notes');
      else await page.reload();
      await card.locator('.note-recording-copies > details > summary').waitFor();
      assert.equal(await page.locator('[data-note-entry="'+quiet.note_entry_id+'"] .note-recording-copies').count(),0);
      const verify=async panel=>{
        const copy=panel.locator('.recording-copy');
        await copy.getByText(summary,{exact:true}).waitFor();
        await copy.locator('details summary').click();
        await copy.getByText(transcript,{exact:true}).waitFor();
        assert.ok((await copy.innerText()).includes('第 '+last.revision+' 版'));
      };
      const previous=details;
      await card.locator('.note-recording-copies > details > summary').click();
      await verify(card);
      assert.equal(details,previous+1);
      assert.equal(await card.locator(':scope > .note-entry-reader').textContent(),'明早九点去公园南门集合。');
      if(!first)await page.screenshot({path:'artifacts/recording-notes/notes-'+width+'.png'});
      await page.locator('.library-link:visible, [data-notes-view="recordings"]:visible').first().click();
      const library=page.locator('#notes-recordings');
      const row=library.locator('.rl-list .rl-item[data-id="'+id+'"]');
      await row.waitFor();
      assert.equal(await library.locator('.rl-recovery .rl-item').count(),0);
      assert.equal(await library.locator('.rl-list .rl-item[data-id="'+quiet.target.id+'"]').count(),0);
      assert.equal(await library.locator('.rl-list .rl-item').count(),1);
      await row.click();
      await verify(library.locator('.rl-detail'));
      if(!first)await page.screenshot({path:'artifacts/recording-notes/library-'+width+'.png'});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    };
    await open(true,'明天九点在公园集合。','明早骑行。');
    await open(false,'明早九点在公园南门集合，沿河骑到白桥。','九点出发，白桥折返。');
    assert.deepEqual(failures,[]);
    assert.equal((await db.prepare('SELECT count(*) AS n FROM matrix_note_entries').first()).n,2);
    console.log(width,'碎碎念展开与录音库全部入口、刷新、原文与最新稿均通过');
    await context.close();
  }
} finally {await browser.close();await mf.dispose();}
