// node tests/walk.mjs [截图目录]  按普通人的用法走一遍：书架、云盘里的书、选字、查词、问书童、摘抄、回原文。
// 云盘、书、划线和回答都是现编的，不连真实账号。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {sampleEpub} from './formats-fixtures.mjs';

const dir=process.argv[2]||'artifacts/walk';
await mkdir(dir,{recursive:true});
const browser=await chromium.launch();
const pick=(page,word,at=0)=>page.evaluate(({word,at})=>{
  const node=[...document.querySelectorAll('#text p')].map(p=>p.firstChild).filter(n=>n?.data?.includes(word))[at];
  const range=document.createRange(),from=node.data.indexOf(word);
  range.setStart(node,from);range.setEnd(node,from+word.length);
  node.parentElement.scrollIntoView({block:'center'});
  getSelection().removeAllRanges();getSelection().addRange(range);
},{word,at});
async function walk(width,height,mobile){
  const {origin,drive,tutor,close}=await startPreview();
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?2:1});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&/Content Security|Uncaught/.test(m.text()))errors.push(m.text());});
  page.on('request',r=>{if(!r.url().startsWith(origin)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))errors.push('站外请求 '+r.url());});
  let n=0;
  const shot=async name=>{
    await page.waitForTimeout(180);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'横向溢出 '+name);
    await page.screenshot({path:dir+'/'+width+'-'+String(++n).padStart(2,'0')+'-'+name+'.png'});
  };
  const act=name=>page.locator('.pick-menu:not([hidden]) [data-act='+name+']').click();
  const first=()=>page.locator('.pick-menu:not([hidden]) button').first().innerText();
  const tutorBox=page.locator('.tutor:not([hidden])');
  const read=name=>page.locator('#books').getByRole('button',{name:'阅读《'+name+'》',exact:true}).click();
  const toast=text=>page.locator('#toast').getByText(text).waitFor();
  // 收起小书童，正文留在原处：屏幕最上面那一段前后差不到一像素。
  const shut=async()=>{
    const spot=()=>page.evaluate(()=>{
      const edge=document.querySelector('#viewport').getBoundingClientRect().top,line=[...document.querySelectorAll('#text p')].find(p=>p.getBoundingClientRect().bottom>edge+4);
      return [line.textContent,line.getBoundingClientRect().top];
    });
    const [words,top]=await spot();
    await tutorBox.getByRole('button',{name:'关闭小书童'}).click();
    await page.waitForTimeout(350);
    const [after,now]=await spot();
    assert.equal(after,words,'收起后正文换了地方');
    assert.ok(Math.abs(now-top)<=1,'收起后挪了 '+(now-top));
  };

  await page.goto(origin+'/reading/');
  await page.getByText('海风 (阿岸) (旧书摊).mobi').waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.jacket img').length>=3);
  assert.equal(await page.locator('.book').count(),6);
  await shot('书架');
  const downloads=()=>drive.calls.filter(c=>c.url.searchParams.get('alt')==='media').length,quiet=downloads();
  await page.fill('#query','没有这本');
  await page.getByText('书架里没有这本').waitFor();
  await page.fill('#query','小舟');
  assert.equal(await page.locator('.book').count(),1);
  await page.fill('#query','');
  assert.equal(downloads(),quiet,'找书不下载正文');

  await read('潮汐笔记');
  await page.getByText('接着上次读？').waitFor();
  await page.getByRole('button',{name:'从头看'}).click();
  await page.waitForFunction(()=>CSS.highlights.size>0);
  await pick(page,'霁');
  await page.locator('.pick-menu:not([hidden])').waitFor();
  assert.equal(await first(),'查词');
  await shot('选一个字');
  await act('word');
  await tutorBox.getByRole('button',{name:'存笔记'}).waitFor();
  await shot('查词');
  await shut();
  await pick(page,'潮平两岸阔，风正一帆悬');
  await page.locator('.pick-menu:not([hidden])').waitFor();
  assert.equal(await first(),'问书童');
  await shot('选一句');
  await act('ask');
  await tutorBox.getByRole('button',{name:'存笔记'}).waitFor();
  assert.equal(tutor.asked.length,2);
  await shot('问书童');
  await tutorBox.getByRole('button',{name:'本章概括'}).click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.tutor .answer-tools button')].filter(b=>b.textContent==='存笔记').length>=2);
  assert.match(tutor.asked[2].body.quote,/老周把船拴好/);
  await tutorBox.getByRole('button',{name:'存笔记'}).first().click();
  await tutorBox.getByText('已存，标明是 AI 写的').waitFor();
  await shut();
  // 再打开同一句，刚才的都在，不再提问；没发出去的话也在。
  await pick(page,'潮平两岸阔，风正一帆悬');
  await act('ask');
  await page.waitForFunction(()=>document.querySelectorAll('.tutor .answer').length===2);
  await tutorBox.getByLabel('接着问').fill('写到一半的话');
  await shut();
  await pick(page,'潮平两岸阔，风正一帆悬');
  await act('ask');
  await page.waitForFunction(()=>document.querySelectorAll('.tutor .answer').length===2);
  assert.equal(await tutorBox.getByLabel('接着问').inputValue(),'写到一半的话');
  assert.equal(tutor.asked.length,3);
  await shot('再打开同一句');
  await tutorBox.getByLabel('接着问').fill('');
  await shut();
  await pick(page,'The sea does not reward those who are too anxious.');
  await act('keep');await toast('已摘抄');
  await pick(page,'最适合把旧网拿出来补一补');
  await act('mark');await toast('已划线');
  await pick(page,'他自己先笑了');
  await act('think');
  await page.getByLabel('我的想法').fill('这里写得真好。');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await toast('已记下');
  await shot('划线和想法');
  await page.click('#next');
  await page.getByRole('heading',{name:'第二章 灯塔'}).waitFor();
  await page.click('#reader-notes');
  await page.locator('.companion article:not(.record-item)').nth(3).waitFor();
  assert.equal(await page.locator('.companion article:not(.record-item)').count(),4);
  await page.getByText('微信读书里的划线和想法').waitFor();
  await shot('这本书的笔记');
  await page.locator('.companion article',{hasText:'The sea does not'}).locator('.companion-source').click();
  await page.getByRole('heading',{name:'第一章 退潮'}).waitFor();
  await page.locator('[data-located]').getByText(/The sea does not/).waitFor();
  await shot('回到原文');
  await page.getByRole('button',{name:'从这里继续读'}).click();

  // 换页、关掉再开，从原处接着读；断网也能读刚才那本。
  await page.click('#next');
  await page.getByRole('heading',{name:'第二章 灯塔'}).waitFor();
  await page.waitForTimeout(950);
  await page.click('#back');
  await page.locator('#library').waitFor();
  await page.reload();
  await page.locator('#resume').getByText('潮汐笔记').waitFor();
  await page.route('**/api/reading/drive**',route=>route.abort());
  await page.locator('#resume button').click();
  await page.getByRole('heading',{name:'第二章 灯塔'}).waitFor();
  await page.unroute('**/api/reading/drive**');
  await page.click('#tune');
  await page.getByRole('button',{name:'夜间',exact:true}).click();
  await page.click('#close');
  await shot('夜间');
  await page.click('#back');

  // 只在微信读书里的书：先看划线，再去微信读书接着读。
  await page.getByRole('button',{name:'看《山居四季》的划线'}).click();
  await page.getByText('想起老家的院子。').waitFor();
  assert.equal(await page.getByRole('link',{name:/继续读/}).getAttribute('href'),'https://weread.qq.com/web/reader/fake2');
  await shot('没有正文的书');
  await page.locator('#record-view').getByText('人不必急着给每一天都找到用处。').click();
  await act('ask');
  await tutorBox.getByText(/只根据你的划线回答/).waitFor();
  await tutorBox.getByRole('button',{name:'存笔记'}).waitFor();
  assert.equal(await tutorBox.getByRole('button',{name:'本章概括'}).count(),0);
  await shot('划线问书童');
  await tutorBox.getByRole('button',{name:'关闭小书童'}).click();
  await page.click('#record-back');

  // 拿不准的问一下，选过就合并。
  await page.getByRole('button',{name:'和微信读书里的是同一本？'}).click();
  await shot('是不是同一本');
  await page.getByRole('button',{name:/^是《北方来信/}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.book').length===5);

  // PDF 能选字；扫描版先说明白。
  await read('渔港地图册');
  await page.waitForFunction(()=>document.querySelector('.textLayer span')?.textContent);
  await page.evaluate(()=>{
    const node=[...document.querySelectorAll('.textLayer span')].map(s=>s.firstChild).find(n=>n?.data?.length>=6),range=document.createRange();
    range.setStart(node,0);range.setEnd(node,6);
    getSelection().removeAllRanges();getSelection().addRange(range);
  });
  await page.locator('.pick-menu:not([hidden])').waitFor();
  await shot('PDF选字');
  await act('copy');
  await page.click('#back');
  await read('旧相册扫描');
  await page.getByText('这本是扫描版').waitFor();
  await shot('扫描版');
  await page.getByRole('button',{name:'只看图'}).click();
  await page.waitForFunction(()=>document.querySelector('canvas')?.height>200);
  await page.click('#back');

  // 导入本机文件，重开还在。撤下的站内经典上的旧笔记也还能看。
  await page.click('#import');
  await shot('加书');
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'选本机文件'}).click();
  await (await chooser).setFiles({name:'小舟来信.epub',mimeType:'application/epub+zip',
    buffer:Buffer.from(sampleEpub({'书/正文/晚.xhtml':'<html><body><p>本机导入的一章。</p></body></html>'}))});
  await page.locator('#text').getByText('天刚亮').waitFor();
  await page.click('#back');
  await page.reload();
  await page.locator('.book').nth(5).waitFor();
  await page.evaluate(async()=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'));
    const db=await new Promise(r=>{indexedDB.open(name,1).onsuccess=e=>r(e.target.result);});
    const old={id:crypto.randomUUID(),revision:1,updated:1,created:1,thought:'从前写的',ai:'',
      source:{bookId:'lib-24264',title:'旧经典',author:'某人',chapter:0,chapterTitle:'第一回',offset:0,paragraph:1,quote:'从前选的'}};
    await new Promise(r=>{const tx=db.transaction('notes','readwrite');tx.objectStore('notes').put(old);tx.oncomplete=r;});
    db.close();
  });
  await page.click('#shelf-companion');
  await page.getByText('从前写的').waitFor();
  await page.locator('.companion article',{hasText:'旧经典'}).locator('.companion-source').click();
  await toast('这本站内经典已经撤下，笔记还在');

  // 认错了能分开，也能重新比对。
  await page.locator('#library').waitFor();
  const letters=page.locator('.book',{has:page.locator('strong',{hasText:/^北方来信$/})}),away=page.getByRole('button',{name:'看《北方来信（增订版）》的划线'});
  await read('北方来信');
  await page.getByRole('button',{name:'从头看'}).click();
  await page.locator('#text p').first().waitFor();
  await page.click('#reader-notes');
  await page.getByRole('button',{name:'微信读书里的不是同一本，分开'}).click();
  await toast('已分开');
  await page.click('#back');
  await away.waitFor();
  assert.equal(await letters.locator('.same').count(),0);
  await read('北方来信');
  await page.click('#reader-notes');
  await page.getByRole('button',{name:'重新认一次微信读书里的同一本'}).click();
  await toast('已重新比对');
  await page.click('#back');
  await letters.locator('.same').waitFor();

  // 切到后台再回来，登录还在就照常；登录没了就清屏。
  await read('潮汐笔记');
  await page.getByRole('heading',{name:'第二章 灯塔'}).waitFor();
  await page.route('**/api/reading/session',route=>route.abort());
  const wake=()=>page.evaluate(()=>{window.dispatchEvent(new Event('pagehide'));document.dispatchEvent(new Event('visibilitychange'));});
  await wake();
  await toast('网络不通');
  assert.ok(await page.locator('#text').isVisible());
  await page.unroute('**/api/reading/session');
  await page.route('**/api/reading/session',route=>route.fulfill({status:401}));
  await wake();
  await page.locator('#library.locked').waitFor();
  assert.equal(await page.locator('#text').textContent(),'');
  assert.ok(!(await page.content()).includes('潮汐笔记'));
  assert.deepEqual(errors,[]);
  assert.ok(drive.tokens.every(t=>JSON.parse(Buffer.from(t.get('assertion').split('.')[1],'base64url')).scope.endsWith('drive.readonly')));
  await context.close();
  close();
  console.log('✓ '+width+' × '+height+' 全程走通，'+n+' 张截图');
}
try{for(const size of [[1360,900,false],[390,844,true],[320,560,true]])if(!process.env.ONLY||process.env.ONLY===String(size[0]))await walk(...size);}
finally{await browser.close();}
process.exit(0);
