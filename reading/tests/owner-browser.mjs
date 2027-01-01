import {addSpot,removeSpot} from './bookmark-actions.mjs';
// node tests/owner-browser.mjs [截图目录]  一百来本书的书架，从头到尾用一遍。站内弹层和独立页都走。先 node build.mjs。书和划线全是现编的。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {bigTxt,fillBig,longBook} from './big-shelf.mjs';
import {openWorkbench} from './workbench-page.mjs';

const dir=process.argv[2]||'artifacts/owner';
await mkdir(dir,{recursive:true});
const browser=await chromium.launch();

async function walk(name,width,height,{mobile=false,inside=false}={}){
  const preview=await startPreview(),{origin,drive}=preview;
  await fillBig(drive);
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?2:1});
  const errors=[],start=async(on=context)=>{
    const page=await on.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error'&&/Content Security|Uncaught/.test(m.text()))errors.push(m.text());});
    if(inside)await openWorkbench(page,origin);else await page.goto(origin+'/reading/');
    await page.locator('#import:enabled').waitFor();
    return page;
  };
  const page=await start(),panel=page.locator('#panel'),query=page.locator('#query');
  let n=0;
  const shot=async what=>{await page.waitForTimeout(200);await page.screenshot({path:dir+'/'+name+'-'+String(++n).padStart(2,'0')+'-'+what+'.png'});};
  // 站内时东西都在影子树里，两种页面用同一段代码量。
  const measure=(fn,arg,on=page)=>on.evaluate(`(arg=>{const root=document.querySelector('.reading-host')?.shadowRoot||document;return (${fn})(arg,{root,$:s=>root.querySelector(s),$$:s=>[...root.querySelectorAll(s)]});})(${JSON.stringify(arg)??'null'})`);
  const focused=()=>measure((_,{root})=>{const e=root.activeElement;return e?.dataset?.book&&e.getAttribute('aria-label')||e?.id||e?.textContent.trim().slice(0,20)||'';});
  const shelf=on=>on.locator('#books'),card=(book,on=page)=>shelf(on).getByRole('button',{name:'阅读《'+book+'》',exact:true});
  const read=async book=>{
    await card(book).click();
    await page.locator('#text h1, #text canvas').first().waitFor();
    await page.getByRole('button',{name:'从头看'}).click({timeout:700}).catch(()=>{});
  };
  const title=()=>page.locator('#text h1').textContent();
  const back=async()=>{if(inside)await page.evaluate(()=>window.__haoduoyuBack());else await page.goBack();await page.waitForTimeout(300);};
  const goTo=async(typed,there)=>{
    await page.click('#toc');
    await panel.locator('input').fill(typed);
    await panel.locator('input').press('Enter');
    await page.locator('#text h1',{hasText:there}).waitFor();
  };
  // 正文露出来的第一个字。
  const firstWord=()=>measure((_,{$,$$})=>{
    const edge=$('#reader>.reader-bar').getBoundingClientRect().bottom,line=$$('#text p').find(p=>p.getBoundingClientRect().bottom>edge+4),range=document.createRange();
    for(let i=0;i<line.textContent.length;i++){
      range.setStart(line.firstChild,i);range.setEnd(line.firstChild,i+1);
      const top=range.getBoundingClientRect().top;
      if(top>=edge-3)return {line:line.textContent.slice(0,12),at:i,top:Math.round(top-edge)};
    }
    return {line:line.textContent.slice(0,12),at:line.textContent.length,top:0};
  });

  // Windows 阅读小窗按这些名字认页面、打开书、加自己的样式。改名要和桌面端一起改。
  const known=async names=>assert.deepEqual(await measure((names,{$})=>names.filter(name=>!$(name)),names),[],'桌面端要用的都在');
  await known(['#return-home','#library:not([hidden])','#query','#busy[hidden] #busy-label','#books .open[aria-label^="阅读《"]','#reader[hidden]']);

  // 书架：一百多本都在；同一套的漫画看得见是第几卷。
  await page.locator('#heading small',{hasText:/^115 本$/}).waitFor();
  await shot('书架');
  await query.fill('海岛');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#books .open').count(),15);
  assert.deepEqual(await measure((_,{$$})=>$$('#books .open').flatMap(card=>{
    const spot=document.createTreeWalker(card,NodeFilter.SHOW_TEXT);
    for(let node;node=spot.nextNode();){
      const at=node.data.search(/卷\d\d$/);
      if(at<0||!node.parentElement.getClientRects().length)continue;
      const range=document.createRange(),box=node.parentElement.getBoundingClientRect();
      range.setStart(node,at);range.setEnd(node,at+3);
      const word=range.getBoundingClientRect();
      if(word.height&&word.bottom<=box.bottom+3&&word.right<=box.right+1)return [node.data.slice(at)];
    }
    return [];
  }).sort()),Array.from({length:14},(_,i)=>'卷'+String(i+1).padStart(2,'0')),'十四卷的卷号都露在外面');
  await shot('同一套');
  await query.fill('');

  // 打开慢时按取消：回到书架，键盘还在那本书上。
  if(!mobile){
    await page.route('**/api/reading/drive/**',async route=>{await new Promise(done=>setTimeout(done,1500));await route.continue().catch(()=>{});});
    await card('没有分章的随笔').focus();
    await page.keyboard.press('Enter');
    await page.locator('#cancel').click();
    await page.locator('#busy').waitFor({state:'hidden'});
    assert.equal(await focused(),'阅读《没有分章的随笔》');
    await page.unroute('**/api/reading/drive/**');
  }

  // 长书：打 99 去的是第九十九章，它在书里排第一百多节。
  await read(longBook);
  await goTo('99','第九十九章');
  await known(['#library[hidden]','#reader:not([hidden])>.reader-bar:first-child .controls','#reader>.reader-bar.pager','#toc','#viewport','#text:not(.pdf)','#record-view']);
  assert.equal(await page.locator('#current').textContent(),longBook);
  const strip=page.getByRole('button',{name:'不用回去'});
  await strip.click();
  if(!mobile){
    assert.equal(await focused(),'viewport','收起小条，键盘回到正文');
    await page.keyboard.press('ArrowRight');
    await page.locator('#text h1',{hasText:'第一百章'}).waitFor();
    await page.click('#reader-tutor');
    await page.locator('.tutor:not([hidden])').waitFor();
    await page.getByRole('button',{name:'关闭小书童'}).click();
    assert.equal(await focused(),'viewport','关掉小书童，键盘回到正文');
    await page.keyboard.press('ArrowLeft');
    await page.locator('#text h1',{hasText:'第九十九章'}).waitFor();
  }
  // 换字号、行距、字体：最上面还是那个字。一行的宽度变了，它在行里会前后挪一点，不会跑到别处。
  await measure((_,{$})=>{$('#viewport').scrollTop=1100;});
  await page.waitForTimeout(300);
  const before=await firstWord();
  await page.click('#tune');
  for(const choice of ['28','宽松','宋体'])await panel.getByRole('button',{name:choice,exact:true}).click();
  await page.click('#close');
  await page.waitForTimeout(200);
  const after=await firstWord();
  assert.equal(after.line,before.line);
  assert.ok(Math.abs(after.at-before.at)<=30,'换字号后还在同一处 '+JSON.stringify([before,after]));
  await shot('大字');
  // 选字菜单、小书童、笔记面板开着时，桌面端的 Esc 要让给它们。
  await measure((_,{root,$$})=>{
    const line=$$('#text p').find(p=>p.getBoundingClientRect().top>200).firstChild;
    (root.getSelection?.()||getSelection()).setBaseAndExtent(line,0,line,4);
  });
  await page.locator('.pick-menu:not([hidden]) [data-act=ask]').click();
  await page.locator('.tutor:not([hidden]) header .control').click();
  await page.locator('#reader-notes').click();
  await page.locator('dialog.companion[open]').getByRole('button',{name:'关闭',exact:true}).click();
  await addSpot(page);
  assert.equal(await page.locator('#mark-spot').getAttribute('aria-pressed'),'true');
  const place=await title(),line=(await firstWord()).line;
  await page.waitForTimeout(1200);
  await back();
  assert.ok(await page.locator('#library').isVisible());
  await known(['#resume button']);
  if(!mobile)assert.equal(await focused(),'阅读《'+longBook+'》');

  // 键盘按了筛选，书架重画以后还停在这个筛选上。
  if(!mobile){
    const filter=page.locator('#filters button',{hasText:'有笔记'});
    await filter.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    assert.match(await focused(),/有笔记/);
    await page.locator('#filters button',{hasText:'全部'}).click();
  }

  // PDF 有一层透明的字盖在图上，浮着的小按钮要在它上面。
  await query.fill('航海图集');
  await read('航海图集');
  await page.click('#toc');
  await panel.locator('.contents-go').filter({hasText:'第二部分'}).click();
  await page.getByRole('button',{name:'回到刚才的位置'}).click({timeout:3000});
  await page.waitForTimeout(300);
  await shot('PDF');
  await back();

  // 三千多章：目录只画眼前这些，打章号直接到。
  await query.fill(bigTxt.title);
  await read(bigTxt.title);
  await page.click('#toc');
  await panel.locator('.contents-go').first().waitFor();
  assert.ok(await panel.evaluate(box=>box.querySelectorAll('*').length)<800,'没有把几千条都画出来');
  await page.click('#close');
  await goTo('2999','第2999章');
  await page.waitForTimeout(1200);
  await back();
  await query.fill('');

  // 刷新后接着读，读到哪、书签都在。
  await page.close();
  const again=await start();
  await card(longBook,again).click();
  await again.locator('#text h1',{hasText:place}).waitFor();
  await again.waitForTimeout(300);
  assert.equal((await measure((_,{$,$$})=>$$('#text p').find(p=>p.getBoundingClientRect().bottom>$('#reader>.reader-bar').getBoundingClientRect().bottom+4).textContent.slice(0,12),null,again)),line);
  assert.equal(await again.locator('#mark-spot').getAttribute('aria-pressed'),'true');
  await again.waitForTimeout(2500);
  // 另一台设备第一次打开，也在这里，书签也在。
  const other=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile}),there=await start(other);
  await card(longBook,there).filter({hasText:/\d%/}).waitFor();
  await card(longBook,there).click();
  await there.locator('#text h1',{hasText:place}).waitFor();
  await there.click('#mark-spot');
  await there.locator('#panel .contents-off').waitFor();
  await there.screenshot({path:dir+'/'+name+'-另一台.png'});
  assert.deepEqual(errors,[]);
  await other.close();
  await context.close();
  preview.close();
  console.log(name,'走完');
}
try{
  const only=process.argv[3];
  for(const [name,...rest] of [['电脑站内',1360,900,{inside:true}],['手机站内',390,844,{mobile:true,inside:true}],['小窗',420,700]])
    if(!only||only===name)await walk(name,...rest);
}finally{await browser.close();}
