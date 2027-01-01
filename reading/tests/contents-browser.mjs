import {addSpot,removeSpot} from './bookmark-actions.mjs';
// node tests/contents-browser.mjs [截图目录]  目录、书签、划线、笔记面板，跳走再回来。先 node build.mjs。书、划线和云盘全是现编的。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {nestedEpub,outlinePdf} from './formats-fixtures.mjs';
import {comicEpub} from './pictures-fixtures.mjs';
import {readBooks} from './sample-shelf.mjs';

const dir=process.argv[2]||'artifacts/contents';
await mkdir(dir,{recursive:true});
const outline=[{title:'封面',page:1},...Array.from({length:4},(_,i)=>({title:'第'+'一二三四'[i]+'部分 '+['港口','航線','灯塔','归途'][i],page:3+i*20,
  kids:Array.from({length:5},(_,k)=>({title:'图 '+(i*5+k+1)+' '+['东岸','西岸','外海','浅湾','河口'][k],page:4+i*20+k*3}))}))];
// 图片书的目录：两卷，每卷三话。够大，翻到哪页才去云盘取哪页，目录也是点开才取。
const nav='<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>'+[0,1].map(v=>`<li><span>第${'上下'[v]}卷</span><ol>`+
  [0,1,2].map(k=>`<li><a href="html/${String(1+v*15+k*5).padStart(4,'0')}.xhtml">第 ${v*3+k+1} 话</a></li>`).join('')+'</ol></li>').join('')+'</ol></nav></body></html>';
const comic=comicEpub({pages:30,title:'海岛漫游',padding:260000,linked:true,extra:{'OPS/nav.xhtml':new TextEncoder().encode(nav)}});
const browser=await chromium.launch();

async function walk(width,height,mobile){
  const {origin,drive,close}=await startPreview();
  drive.file('nested','海上長卷.epub',nestedEpub({lines:26}));
  drive.file('outline','航海图集.pdf',outlinePdf({pages:90,outline}));
  drive.file('comic','海岛漫游.epub',comic);
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?2:1});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&/Content Security|Uncaught/.test(m.text()))errors.push(m.text());});
  let n=0;
  const shot=async name=>{
    await page.waitForTimeout(200);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'横向溢出 '+name);
    await page.screenshot({path:dir+'/'+width+'-'+String(++n).padStart(2,'0')+'-'+name+'.png'});
  };
  const panel=page.locator('#panel'),list=panel.locator('.contents-list'),tab=name=>panel.getByRole('tab',{name:new RegExp('^'+name)});
  const read=async name=>{
    await page.locator('#books').getByRole('button',{name:'阅读《'+name+'》',exact:true}).click();
    await page.locator('#text h1, #text canvas').first().waitFor();
    await page.getByRole('button',{name:'从头看'}).click({timeout:900}).catch(()=>{});
  };
  const title=name=>page.locator('#text').getByRole('heading',{name,exact:true}).waitFor();
  const toc=async()=>{await page.click('#toc');await panel.locator('.contents-row').first().waitFor();};
  const row=name=>list.locator('.contents-go').filter({hasText:name}).first();
  // 屏幕最上面那一段是哪段、露出来的位置。
  const top=()=>page.evaluate(()=>{
    const view=document.querySelector('#viewport'),edge=view.getBoundingClientRect().top;
    const p=[...document.querySelectorAll('#text p')].find(p=>p.getBoundingClientRect().bottom>edge+4);
    return {title:document.querySelector('#text h1')?.textContent,text:p?.textContent.slice(0,20),at:Math.round(p?.getBoundingClientRect().top-edge)};
  });
  const scroll=async screens=>{await page.evaluate(n=>{const v=document.querySelector('#viewport');v.scrollTop+=v.clientHeight*n;},screens);await page.waitForTimeout(150);};
  const back=page.getByRole('button',{name:'回到刚才的位置'}),mark=page.locator('#mark-spot'),lit=()=>mark.getAttribute('aria-pressed');
  const stored=name=>page.evaluate(async name=>{
    const found=(await indexedDB.databases()).find(d=>d.name.startsWith(name==='notes'?'hdy-companion-':'hdy-reading-'));
    const db=await new Promise(r=>{indexedDB.open(found.name).onsuccess=e=>r(e.target.result);});
    const all=await new Promise(r=>{db.transaction(name).objectStore(name).getAll().onsuccess=e=>r(e.target.result);});
    db.close();
    return all;
  },name);
  const pick=async(words,act)=>{
    await page.evaluate(words=>{
      const p=[...document.querySelectorAll('#text p')].find(p=>p.textContent.includes(words)),node=p.firstChild,at=node.data.indexOf(words);
      p.scrollIntoView({block:'center'});
      getSelection().setBaseAndExtent(node,at,node,at+words.length);
    },words);
    await page.locator('.pick-menu:not([hidden]) [data-act='+act+']').click();
  };

  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await read('海上長卷');

  // 目录分层：第一次打开停在版权页，长目录只露卷名。
  await toc();
  assert.deepEqual(await list.locator('.contents-row[data-level="0"] .contents-go').allTextContents(),['海上長卷','第一卷 風起','第二卷 長信','第三卷 舊網','第四卷 遠行','第五卷 歸港']);
  assert.equal(await list.locator('.contents-go').count(),6,'别的卷都收着');
  await shot('目录');
  // 卷名没有正文，点了去它下面第一章。
  await row('第四卷 遠行').click();
  await title('第三十七章 補網');
  assert.ok(await back.isVisible());
  // 小按钮浮在正文下沿：不碰章节标题，不压底栏，也不横跨整行。
  const strip=await page.evaluate(()=>{
    const box=n=>document.querySelector(n).getBoundingClientRect(),a=box('.contents-return'),view=box('#viewport'),foot=box('.pager'),head=box('#text h1');
    return {low:a.top>view.top+view.height/2,clear:a.top>head.bottom,foot:foot.height&&getComputedStyle(document.querySelector('.pager')).visibility!=='hidden'?a.bottom<=foot.top+.5:true,narrow:a.width<view.width*.95&&a.height<70};
  });
  assert.deepEqual(strip,{low:true,clear:true,foot:true,narrow:true},'小按钮待在正文下沿，不挡标题和底栏');
  await shot('跳走以后');
  // 小按钮只挡中间一小块。它两边、电脑上还有它下面那一行，看得见的字都选得到，浮条照样出来。
  const bar=page.locator('.pick-menu:not([hidden])');
  for(const side of mobile?['左边','右边']:['左边','右边','下面']){
    await page.mouse.move(width/2,height/3);
    // 刚跳过来时进度条亮几秒，自己收了才露出最下面那行。
    if(side==='下面')await page.waitForFunction(()=>getComputedStyle(document.querySelector('.pager')).opacity==='0');
    const spot=await page.evaluate(side=>{
      const wide=innerWidth<360?24:40,float=document.querySelector('.contents-return').getBoundingClientRect(),view=document.querySelector('#viewport'),range=document.createRange();
      const lines=()=>[...document.querySelectorAll('#text p')].flatMap(p=>{range.selectNodeContents(p);return [...range.getClientRects()].filter(r=>r.width>p.clientWidth*.9);});
      // 让一行字的正中间落在要试的那个高度上。
      const y=side==='下面'?float.bottom+24:float.top+float.height/2,near=lines().map(r=>r.top+r.height/2-y).filter(d=>d>=0).sort((a,b)=>a-b)[0];
      view.scrollTop+=near;
      const line=lines().find(r=>Math.abs(r.top+r.height/2-y)<3),x=side==='右边'?line.right-wide-6:side==='左边'?line.left+4:float.left+30;
      return {x,y,to:x+wide,shown:y<view.getBoundingClientRect().bottom,clear:side==='下面'||x+wide<float.left||x>float.right};
    },side);
    assert.ok(spot.shown&&spot.clear,side+JSON.stringify(spot));
    if(mobile)await page.evaluate(({x,y,to})=>{const [a,b]=[x,to].map(x=>document.caretRangeFromPoint(x,y));getSelection().setBaseAndExtent(a.startContainer,a.startOffset,b.startContainer,b.startOffset);},spot);
    else{await page.mouse.move(spot.x,spot.y);await page.mouse.down();await page.mouse.move(spot.to,spot.y,{steps:4});await page.mouse.up();}
    await bar.waitFor();
    assert.ok(await page.evaluate(()=>getSelection().toString().length>0),side+'选到了字');
    assert.ok(await bar.locator('[data-act=copy]').evaluate(n=>{const r=n.getBoundingClientRect();return n.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));}),side+'浮条点得到');
    if(side==='下面')await shot('小按钮下面选字');
    await page.evaluate(()=>getSelection().removeAllRanges());
    await bar.waitFor({state:'detached'});
  }
  await page.getByRole('button',{name:'不用回去'}).click();
  assert.equal(await back.isVisible(),false);
  // 往下读一点，再从目录跳走，回来还是那一屏。
  await scroll(.6);
  const was=await top();
  await toc();
  assert.equal(await list.locator('[aria-current=true]').innerText(),'第三十七章 補網');
  assert.equal(await list.getByRole('button',{name:'收起第四卷 遠行'}).getAttribute('aria-expanded'),'true');
  await shot('目录停在这一章');
  await list.getByRole('button',{name:'收起第四卷 遠行'}).click();
  assert.equal(await list.locator('.contents-go').filter({hasText:'第三十七章'}).count(),0);
  await list.getByRole('button',{name:'展开第二卷 長信'}).click();
  await list.getByRole('button',{name:'展开第十五章'}).click();
  await shot('展开卷和章');
  await row('下篇').click();
  await title(/^下篇/);
  await back.click();
  await title('第三十七章 補網');
  assert.deepEqual(await top(),was,'回到跳走前那一屏');
  assert.equal(await back.isVisible(),false);

  // 搜索：打简体找得到繁体的，也显示在哪一卷；序号、章名里的数都行。
  await toc();
  const search=panel.getByPlaceholder('输入标题或序号');
  await search.fill('灯塔');
  await row('燈塔').waitFor();
  assert.ok((await list.locator('.contents-go').allInnerTexts()).every(t=>/燈塔/.test(t)));
  assert.match(await row('第三十六章 燈塔').innerText(),/第三卷 舊網/);
  await shot('搜索');
  await search.fill('歸港');
  await row('第五卷 歸港').waitFor();
  await search.fill('45');
  assert.match(await row('第四十五章').innerText(),/第四卷 遠行/);
  await search.fill('没有这一章');
  await panel.getByText('没有找到相符的章节').waitFor();
  await search.fill('4');
  await search.press('Enter');
  await title('第四章 大霧');
  // 跳走以后接着读上几屏，按钮自己收起，眼前的字不挪。
  assert.ok(await back.isVisible());
  await toc();await row('第三卷 舊網').click();await title('第三卷 舊網');
  await page.click('#next');await title('第二十五章 大霧');
  await page.click('#next');await page.click('#next');
  await title('第二十七章 夜航');
  const before=await top();
  await back.waitFor({state:'hidden'});
  assert.ok(Math.abs((await top()).at-before.at)<=2||(await page.evaluate(()=>document.querySelector('#viewport').scrollTop))===0,'收起时字不跳');

  // 书签：一按加上，翻走就不亮，翻回来又亮，再按取消。
  await scroll(.5);
  await addSpot(page);
  assert.equal(await lit(),'true');
  await page.locator('#toast').getByText('已加书签').waitFor();
  await shot('加了书签');
  const spot=await top();
  await scroll(1.2);
  assert.equal(await lit(),'false');
  await scroll(-1.2);
  await page.waitForFunction(()=>document.querySelector('#mark-spot').getAttribute('aria-pressed')==='true');
  await removeSpot(page);
  assert.equal((await stored('notes')).length,0);
  await addSpot(page);
  await page.locator('#toast').getByText('已加书签').waitFor();
  const [saved]=await stored('notes');
  assert.deepEqual([saved.kind,saved.spot,saved.thought,saved.ai],['mark',true,'','']);
  assert.ok(saved.source.quote.length>=8&&saved.source.quote.length<=40,saved.source.quote);
  assert.equal(await page.evaluate(()=>CSS.highlights.get('hdy-mark')?.size||0),0,'书签不画线');
  await page.click('#prev');await title('第二十六章 聽雨');
  await addSpot(page);
  await page.locator('#toast').getByText('已加书签').waitFor();
  await pick('海不会跑','mark');
  await page.locator('#toast').getByText('已划线').waitFor();
  await pick('读书也要看月亮','keep');
  await page.locator('#toast').getByText('已摘抄').waitFor();
  await page.waitForFunction(()=>CSS.highlights.get('hdy-mark')?.size===2);
  await mark.click();
  await list.locator('.contents-off').nth(1).waitFor();
  assert.deepEqual((await list.locator('.contents-go b').allTextContents()),['第二十六章 聽雨','第二十七章 夜航'],'按书里的先后');
  await shot('书签');
  // 列表里取消，点错了能放回去。
  await list.getByRole('button',{name:'取消书签'}).first().click();
  await list.getByRole('button',{name:'放回书签'}).waitFor();
  assert.equal((await stored('notes')).filter(n=>n.spot).length,1);
  assert.equal(await list.locator('.contents-off[aria-pressed=true]').count(),1);
  await list.getByRole('button',{name:'放回书签'}).click();
  await page.waitForFunction(()=>document.querySelectorAll('#panel .contents-off[aria-pressed=true]').length===2);
  assert.equal((await stored('notes')).filter(n=>n.spot).length,2);
  await list.locator('.contents-go').nth(1).click();
  await title('第二十七章 夜航');
  await page.waitForFunction(()=>document.querySelector('#mark-spot').getAttribute('aria-pressed')==='true');
  assert.deepEqual(await top(),spot,'书签回到加的那一屏');
  assert.ok(await back.isVisible());
  // 换字号会带着位置跳，不能当成又读了几屏。
  const size=async n=>{await page.click('#tune');await panel.getByRole('button',{name:String(n),exact:true}).click();await page.click('#close');await page.waitForTimeout(450);};
  await scroll(2);
  await size(28);
  assert.ok(await back.isVisible(),'换字号后按钮还在');
  await size(20);
  // 划线和摘抄都在，点了回原文。
  await toc();
  await tab('划线').click();
  assert.equal(await list.locator('.contents-note').count(),1);
  await tab('笔记').click();
  assert.match(await list.locator('.contents-note').innerText(),/读书也要看月亮[^]*摘抄/);
  await shot('笔记');
  await tab('划线').click();
  await list.locator('.contents-note').click();
  await page.locator('#text [data-located]').getByText(/海不会跑/).waitFor();
  await title('第二十六章 聽雨');
  await toc();await tab('笔记').click();
  await panel.getByRole('button',{name:'要改、要删，去笔记面板'}).click();
  const notes=page.locator('dialog.companion');
  await notes.getByText('读书也要看月亮').waitFor();
  assert.equal(await notes.locator('article').count(),2,'书签不混进笔记面板');
  await notes.getByRole('button',{name:'关闭',exact:true}).click();
  // 搜索后临时跳章不覆盖阅读进度，明确留在这里才记。
  const beforeJump=(await stored('progress')).find(p=>p.saved);
  await toc();await panel.getByPlaceholder('输入标题或序号').fill('70');await panel.getByPlaceholder('输入标题或序号').press('Enter');
  await page.waitForTimeout(150);
  await page.click('#prev');
  await page.waitForTimeout(1000);
  assert.equal((await stored('progress')).find(p=>p.saved)?.readAt,beforeJump?.readAt);
  await page.getByRole('button',{name:'不用回去'}).click();
  await page.waitForTimeout(1000);
  const place=(await stored('progress')).find(p=>p.chapter===68);
  assert.ok(place,'跳到的地方记成进度');
  assert.doesNotMatch(place.seen||'',/(^|;)69:/,'一晃而过的不算读过');
  await page.click('#back');
  await page.locator('#library').waitFor();
  assert.match(await page.locator('.book',{hasText:'海上長卷'}).locator('.hint').innerText(),/笔记 2$/,'书签不算笔记条数');

  // 微信读书带过来的划线也在，点了到原文。
  await read('潮汐笔记');
  await toc();
  assert.equal(await panel.locator('.contents-fold').count(),0,'没有层级的书照旧平铺');
  assert.equal(await panel.locator('.chapters button').count(),8);
  await tab('划线').click();
  await list.getByText('慢一点，海不会跑').waitFor();
  assert.deepEqual(await list.locator('h3').allTextContents(),['第一章 退潮','第二章 灯塔']);
  await shot('微信读书的划线');
  await tab('笔记').click();
  await list.getByText('这个比喻好。').waitFor();
  await list.locator('.contents-note').click();
  await page.locator('#text [data-located]').getByText(/像一封没有写完的信/).waitFor();
  await page.click('#back');

  // 图片书：目录按话分，页码直达，书签写页码。
  await read('海岛漫游');
  const at=n=>page.waitForFunction(n=>document.querySelector('#text .kicker')?.textContent.startsWith(n+' / '),n);
  await at(1);
  // 目录头一次没取到，先给页码；再点开就是真目录，不用关书重开。
  await page.waitForTimeout(400);
  await page.route('**/api/reading/drive/local-*',route=>route.abort());
  await toc();
  assert.equal(await list.locator('.contents-go').first().innerText(),'第 1 页');
  await page.click('#close');
  await page.unroute('**/api/reading/drive/local-*');
  await toc();
  await row('第 5 话').waitFor();
  assert.deepEqual(await list.locator('.contents-row[data-level="0"] .contents-go').allTextContents(),['第上卷','第下卷']);
  await row('第 5 话').click();
  await at(21);
  await addSpot(page);
  await page.waitForFunction(()=>document.querySelector('#mark-spot').getAttribute('aria-pressed')==='true');
  await page.locator('#toast').getByText('已加书签').waitFor();
  await page.click('#next');await at(22);
  await page.waitForFunction(()=>document.querySelector('#mark-spot').getAttribute('aria-pressed')==='false');
  await toc();
  await panel.getByPlaceholder('输入页码').fill('9');
  await panel.getByPlaceholder('输入页码').press('Enter');
  await at(9);
  await mark.click();
  assert.equal(await list.locator('.contents-go').innerText(),'第 21 页');
  await shot('图片书的书签');
  await list.locator('.contents-go').click();
  await at(21);
  assert.equal(await lit(),'true');
  await back.click();
  await at(1);
  await page.click('#back');

  // PDF：有大纲就分层，三种写法的跳转都认；也能输页码。
  await read('航海图集');
  await at(1);
  await toc();
  await row('第三部分').waitFor();
  assert.equal(await list.locator('.contents-row').count(),25);
  await shot('PDF的目录');
  for(const [name,to] of [['第一部分',3],['图 6 ',24],['图 7 ',27],['图 8 ',30]]){await row(name).click();await at(to);await toc();}
  await panel.getByPlaceholder('输入页码').fill('88');
  await shot('PDF输页码');
  await row('第 88 页').click();
  await at(88);
  await page.waitForFunction(()=>document.querySelector('.textLayer span')?.textContent);
  await addSpot(page);
  await page.locator('#toast').getByText('已加书签').waitFor();
  await mark.click();
  assert.match(await list.locator('.contents-go').innerText(),/^第 88 页\nHarbour atlas, page 88 Boats/);
  await page.click('#close');
  await page.click('#tune');await page.getByRole('button',{name:'夜间',exact:true}).click();await page.click('#close');
  await page.click('#back');
  await read('海上長卷');
  await mark.click();await list.locator('.contents-go').first().waitFor();
  await shot('夜间');
  assert.deepEqual(errors,[]);
  await context.close();
  close();
  console.log('✓ '+width+' × '+height+' 目录、书签、划线、笔记走通，'+n+' 张截图');
}
// 第一页还没取来就退出去、换了一本：「接着上次读？」不能弹在别的书上，也不能弹在书架上。
async function late(){
  const {origin,drive,close}=await startPreview();
  drive.file('comic','海岛漫游.epub',comic);
  drive.file('books','books.json',JSON.stringify([...readBooks,{...readBooks[1],id:'3001',title:'海岛漫游',author:'小舟',state:'在读',progress:70,marks:[],thoughts:[]}]),'away');
  const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage(),held=[];
  page.setDefaultTimeout(9000);
  const read=name=>page.locator('#books').getByRole('button',{name:'阅读《'+name+'》',exact:true}).click(),shut=async why=>assert.equal(await page.locator('#panel[open]').count(),0,why);
  await page.route('**/api/reading/drive/local-*',route=>{
    const [from,to]=route.request().headers().range?.match(/\d+/g)||[];
    if(to-from>200000)held.push(route);else return route.continue();
  });
  await page.goto(origin+'/reading/');
  await page.locator('.book').filter({hasText:'70%'}).waitFor();
  await read('海岛漫游');
  await page.locator('#reader:not([hidden])').waitFor();
  while(!held.length)await page.waitForTimeout(50);
  await page.click('#back');
  await page.locator('#library:not([hidden])').waitFor();
  await page.waitForTimeout(400);
  await shut('退回书架了还在问');
  await read('潮汐笔记');
  await page.locator('#text h1').waitFor();
  await page.getByRole('button',{name:'从头看'}).click();
  for(const route of held)await route.continue().catch(()=>{});
  await page.waitForTimeout(900);
  await shut('问在别的书上了');
  await context.close();
  close();
  console.log('✓ 第一页没到就走开，不再问要不要跳');
}
// 三千章：打开、收放、搜索都不卡。
async function long(){
  const {origin,drive,close}=await startPreview();
  drive.file('huge','長河.epub',nestedEpub({volumes:30,each:100,lines:3,title:'長河'}));
  const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(origin+'/reading/');
  await page.locator('#books').getByRole('button',{name:'阅读《長河》',exact:true}).click();
  await page.locator('#text h1').waitFor();
  const time=work=>page.evaluate(async work=>{
    const list=()=>document.querySelector('#panel .contents-list'),paint=()=>new Promise(r=>requestAnimationFrame(()=>setTimeout(r)));
    const from=performance.now();
    if(work==='open')document.querySelector('#toc').click();
    if(work==='unfold')for(const b of [...document.querySelectorAll('#panel .contents-fold')].slice(0,1))b.click();
    if(work==='end')list().scrollTop=list().scrollHeight;
    if(work==='search'){const i=document.querySelector('#panel input');i.value='灯塔';i.dispatchEvent(new Event('input',{bubbles:true}));}
    await paint();
    return [Math.round(performance.now()-from),list().querySelectorAll('.contents-row').length,list().scrollHeight];
  },work);
  const out={};
  for(const work of ['open','unfold','end','search','search']){out[work]=(await time(work));await page.waitForTimeout(500);}
  await page.locator('#panel input').fill('2222');
  await page.locator('#panel input').press('Enter');
  await page.waitForFunction(()=>document.querySelector('#text small')?.textContent.startsWith('第 2222 / '));
  out.again=await time('open');
  const [middle,inside]=await page.evaluate(()=>{
    const list=document.querySelector('#panel .contents-list').getBoundingClientRect(),now=document.querySelector('#panel [aria-current=true]').getBoundingClientRect();
    return [Math.abs((now.top+now.bottom)/2-(list.top+list.bottom)/2),now.top>=list.top&&now.bottom<=list.bottom];
  });
  assert.ok(inside&&middle<30,'正读着的这章在中间 '+middle);
  assert.ok(Object.values(out).every(([ms])=>ms<400),JSON.stringify(out));
  await context.close();
  close();
  console.log('✓ 三千章的目录（毫秒、画出的行数、总高）',JSON.stringify(out));
}
try{
  for(const size of [[1360,900,false],[390,844,true],[320,560,true]])if(!process.env.ONLY||process.env.ONLY===String(size[0]))await walk(...size);
  if(!process.env.ONLY||process.env.ONLY==='late')await late();
  if(!process.env.ONLY||process.env.ONLY==='long')await long();
}finally{await browser.close();}
process.exit(0);
