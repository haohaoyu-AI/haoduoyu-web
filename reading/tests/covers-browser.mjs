// node tests/covers-browser.mjs [截图目录]  封面：四处来源的先后、坏图坏地址、断网、只取看得见的、导入和 PDF、比例不同的画面、装在工作台里。书和图都是现编的。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {sha} from './server-drive-fixture.mjs';
import {readBooks} from './sample-shelf.mjs';
import {coverBook,photo,wide} from './covers-fixtures.mjs';
import {samplePdf} from './formats-fixtures.mjs';

const dir=process.argv[2]||'artifacts/covers';
await mkdir(dir,{recursive:true});
const browser=await chromium.launch();
const at=n=>'https://cdn.weread.qq.com/fake/'+n+'.png',id=bytes=>'local-'+sha(Buffer.from(bytes));
const base=[[31,78,95],[140,59,46],[61,90,60],[74,63,107],[176,118,42],[35,48,63]];
// 第一页是整张彩图的 PDF，和第一页全是字的 PDF。
const colourPdf=Buffer.from(Buffer.from(samplePdf()).toString('latin1').replace('0.98 0.97 0.94 rg 0 0 360 480 re f','0.12 0.31 0.37 rg 0 0 360 480 re f').replace('0.15 0.35 0.35 rg 32 330 296 1 re f','0.95 0.84 0.64 rg 9 90 330 1 re f'),'latin1');

// 几十 KB 就能撑开成一亿多像素的图。
const huge=wide(12000,14000);
assert.ok(huge.length<200000);

async function walk(width,height,mobile){
  const {origin,drive,close}=await startPreview();
  // 每本的封面颜色不同，按颜色认是哪一张。
  const make=(title,options)=>coverBook({title,author:'小舟',...options});
  const books={
    '潮间带':make('潮间带',{how:'property',art:photo(1)}),
    '方方的画册':make('方方的画册',{how:'meta',art:photo(2,420,420)}),
    '细长的折页':make('细长的折页',{how:'svg-page',art:photo(3,260,440)}),
    '远山集':make('远山集',{how:'property',art:photo(5)}),
    '海岛漫游 01':make('海岛漫游 01',{how:'property',art:photo(4)}),
    '海岛漫游 02':make('海岛漫游 02',{how:'property',art:photo(4)}),
    '只有字的书':make('只有字的书',{how:'none'}),
    '坏地址有自带':make('坏地址有自带',{how:'first',art:photo(3)}),
    '坏图没自带':make('坏图没自带',{how:'none'})
  };
  Object.entries(books).forEach(([title,bytes],i)=>drive.file('c'+i,title+' - 小舟.epub',bytes));
  drive.file('txt','灯下随笔这本书的名字特别长一直写到第二行还没有写完 - 小舟.txt','第一章\n'+'灯下写几行字。'.repeat(40));
  drive.file('colour','渔船图样.pdf',colourPdf);
  const read=(id,title,cover)=>({id,title,author:'小舟',cover,state:'在读',progress:9,minutes:9,days:1,last:'2026-12-02',marks:[],thoughts:[]});
  drive.file('books','books.json',JSON.stringify([...readBooks,read('2001','坏地址有自带',at('gone')),read('2002','坏图没自带',at('junk')),read('2004','大得出奇',at('huge')),
    read('CB_31','海岛漫游 01',at(0)),read('CB_32','海岛漫游 02',at(0)),read('2003','没有正文的书',at('old')),
    read('CB_33','通用底图的书','https://weread-1.file.myqcloud.com/app/assets/bookcover/book_cover_default_imported_02.png')]),'away');
  // 01 东京看图核对过，用微信读书那张；02 是另一个版本，写明不用；远山集不在微信读书里，地址是搜来的。
  drive.file('map','covers.json',JSON.stringify({kind:'haoduoyu-reading-covers',version:1,books:{[id(books['远山集'])]:{url:at(2)},[id(books['海岛漫游 01'])]:{url:at(0),read:'CB_31'},[id(books['海岛漫游 02'])]:{skip:'CB_32'}},reads:{2003:at(1)}}),'away');
  const asked=[],plain=drive.other;
  drive.other=request=>{
    const name=/fake\/(\w+)\.png/.exec(request.url)?.[1];
    asked.push(request.url);
    if(name===undefined)return plain(request);
    if(name==='gone'||name==='old')return new Response(null,{status:404});
    if(name==='huge')return new Response(huge);
    if(name==='junk')return new Response(Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(400,7)]));
    return new Response(photo(Number(name),250,357));
  };
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?3:1});
  const page=await context.newPage(),errors=[],sent=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&/Content Security|Uncaught/.test(m.text()))errors.push(m.text());});
  page.on('request',r=>{sent.push(r);if(!r.url().startsWith(origin)&&!r.url().startsWith('data:'))errors.push('站外请求 '+r.url());});
  // 海岛漫游 02 和微信读书里那条是两个版本，两张卡片书名一样，按能不能读分开认。
  const card=title=>page.locator('.book',{has:page.locator('.open[aria-label="'+(['没有正文的书','通用底图的书','大得出奇'].includes(title)?'看《'+title+'》的划线':'阅读《'+title+'》')+'"]')});
  // 这张卡片现在是哪张图：取左侧中间一点的颜色，对上合成封面的底色。没有真封面返回 -1。
  const which=async title=>card(title).locator('.jacket').evaluate((jacket,base)=>{
    const image=jacket.querySelector('.cover');
    if(!jacket.classList.contains('real')||!image?.naturalWidth)return -1;
    const canvas=document.createElement('canvas');canvas.width=canvas.height=100;
    const pen=canvas.getContext('2d');pen.drawImage(image,0,0,100,100);
    const [r,g,b]=pen.getImageData(10,8,1,1).data;
    return base.findIndex(c=>Math.abs(c[0]-r)+Math.abs(c[1]-g)+Math.abs(c[2]-b)<40);
  },base);
  // 书架随时会重画，直接滚过去，不等它停稳。
  const bring=title=>card(title).evaluate(node=>node.scrollIntoView({block:'center'}));
  const wait=async(title,n)=>{
    await bring(title);
    for(let i=0;i<60&&await which(title)!==n;i++){await page.waitForTimeout(100);if(i%10===9)await bring(title);}
    assert.equal(await which(title),n,title);
  };
  const shot=async name=>{
    await page.waitForTimeout(200);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'横向溢出 '+name);
    await page.screenshot({path:dir+'/'+width+'-'+name+'.png'});
  };
  const all=async()=>{
    for(const [title,n] of [['潮间带',1],['方方的画册',2],['细长的折页',3],['远山集',2],['海岛漫游 01',0],['海岛漫游 02',4],['坏地址有自带',3],['没有正文的书',1]])await wait(title,n);
    for(const title of ['只有字的书','坏图没自带','通用底图的书','大得出奇']){
      await bring(title);
      await page.waitForTimeout(150);
      assert.equal(await card(title).locator('.jacket.real').count(),0,title);
      assert.ok(await card(title).locator('.jacket>span').isVisible(),'书皮上有书名 '+title);
    }
  };
  await page.goto(origin+'/reading/');
  await card('潮间带').waitFor();
  await all();
  const once=asked.filter(url=>/gone|junk/.test(url)).length;
  assert.equal(once,2,'坏地址各问一次');
  assert.ok(!asked.some(url=>url.includes('/old.')),'有新地址就不碰旧的');
  // 封面不变形、不裁边：显示出来的形状和图一样；同一行的书名仍然对齐。
  for(const title of ['潮间带','方方的画册','细长的折页']){
    const [shown,real]=await card(title).locator('.jacket').evaluate(j=>{const box=j.getBoundingClientRect(),i=j.querySelector('.cover');return [box.width/box.height,i.naturalWidth/i.naturalHeight];});
    assert.ok(Math.abs(shown/real-1)<.012,title+' 比例 '+shown+' '+real);
  }
  const tops=await page.locator('.book').evaluateAll(nodes=>nodes.map(n=>[Math.round(n.getBoundingClientRect().top),Math.round(n.querySelector('strong').getBoundingClientRect().top)]));
  for(const [top,name] of tops)for(const [other,with_] of tops)if(top===other)assert.ok(Math.abs(name-with_)<=1,'同一行书名没对齐');
  await page.evaluate(()=>scrollTo(0,0));
  await shot('书架');
  await bring('细长的折页');
  await shot('书架-往下');

  // 再打开一次：图都在本机，不再问网站，坏地址也不重试。
  const before=[asked.length,drive.calls.filter(c=>c.url.searchParams.get('alt')==='media').length];
  sent.length=0;
  await page.reload();
  await card('潮间带').waitFor();
  await all();
  assert.deepEqual([asked.length,drive.calls.filter(c=>c.url.searchParams.get('alt')==='media').length],before,'第二次打开不重复取');
  assert.ok(!sent.some(r=>/\/(cover|covers|weread)(\/|$)/.test(new URL(r.url()).pathname)));

  // 断网打开：存过的照样显示。
  await page.route('**/api/reading/drive**',route=>route.abort());
  await page.reload();
  await card('潮间带').waitFor();
  await all();
  await page.unroute('**/api/reading/drive**');

  // 坏地址过了几天再试一次；这回好了就换上。
  await page.evaluate(async()=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-reading-'));
    const db=await new Promise(done=>{const r=indexedDB.open(name);r.onsuccess=()=>done(r.result);});
    const tx=db.transaction('prefs','readwrite'),store=tx.objectStore('prefs'),keys=await new Promise(done=>{const r=store.getAllKeys();r.onsuccess=()=>done(r.result);});
    for(const key of keys)if(String(key).startsWith('cover-bad:'))store.put(Date.now()-4*86400000,key);
    await new Promise(done=>{tx.oncomplete=done;});
    db.close();
  });
  const mended=drive.other;
  drive.other=request=>request.url.includes('gone')?new Response(photo(5)):mended(request);
  await page.reload();
  await card('潮间带').waitFor();
  await wait('坏地址有自带',5);

  // 本机导入：从书里出来，封面就在。
  await page.locator('#file').setInputFiles({name:'新来的书 - 小舟.epub',mimeType:'application/epub+zip',buffer:Buffer.from(make('新来的书',{art:photo(2,300,430)}))});
  await page.getByRole('heading',{name:'第1章'}).waitFor();
  await page.click('#back');
  await wait('新来的书',2);
  // PDF 打开过一次，第一页像封面就留下；像正文的不用。
  await bring('渔船图样');
  assert.equal(await card('渔船图样').locator('.jacket.real').count(),0);
  for(const title of ['渔船图样','渔港地图册']){
    await page.locator('#books').getByRole('button',{name:'阅读《'+title+'》',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#text canvas')?.width>50);
    await page.waitForTimeout(700);
    await page.click('#back');
    await page.locator('#library').waitFor();
  }
  await bring('渔船图样');
  await card('渔船图样').locator('.jacket.real').waitFor();
  await bring('渔港地图册');
  await page.waitForTimeout(400);
  assert.equal(await card('渔港地图册').locator('.jacket.real').count(),0,'第一页是正文，不当封面');
  await page.evaluate(()=>scrollTo(0,0));
  await shot('导入和PDF');
  await page.locator('#books').getByRole('button',{name:/没有正文的书/}).click();
  await page.locator('.record-head .jacket.real').waitFor();
  await shot('没有正文的书');
  assert.deepEqual(errors,[]);
  await context.close();
  close();
}
// 书很多时只取看得见的；第一次就断网时安静地留着书皮，连上了再补。
async function many(){
  const {origin,drive,close}=await startPreview();
  for(let i=0;i<90;i++)drive.file('m'+i,'海岛第'+(100+i)+'本 - 小舟.epub',coverBook({title:'海岛第'+(100+i)+'本',art:photo(i%6)}));
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage(),errors=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  let now=0,peak=0;
  const isPart=r=>/\/drive\/local-/.test(r.url());
  page.on('request',r=>{if(isPart(r))peak=Math.max(peak,++now);});
  for(const name of ['requestfinished','requestfailed'])page.on(name,r=>{if(isPart(r))now--;});
  const got=()=>new Set(drive.calls.filter(c=>c.range).map(c=>c.url.pathname)).size,real=()=>page.locator('.jacket.real').count();
  await page.route('**/api/reading/drive/local-*',route=>route.abort());
  await page.goto(origin+'/reading/');
  await page.locator('.book').nth(80).waitFor({state:'attached'});
  await page.waitForTimeout(900);
  const none=await real();
  assert.ok(await page.locator('.book .jacket').first().isVisible());
  assert.equal(await page.locator('#toast:not([hidden])').count(),0,'封面取不到不打扰');
  await page.unroute('**/api/reading/drive/local-*');
  now=peak=0;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.waitForFunction(n=>document.querySelectorAll('.jacket.real').length>n+3,none);
  await page.waitForTimeout(900);
  const first=got();
  assert.ok(first>=4&&first<=16,'只取看得见的 '+first);
  await page.evaluate(()=>scrollTo(0,document.body.scrollHeight));
  await page.waitForFunction(()=>[...document.querySelectorAll('.book')].slice(-10).some(b=>b.querySelector('.jacket.real')));
  await page.waitForTimeout(900);
  assert.ok(got()<=first+16,'跳过去的中间那些不取 '+got());
  assert.ok(peak<=6,'同时在取的请求 '+peak);
  assert.deepEqual(errors,[]);
  console.log('90 本里第一屏取了',first,'本，滚到底共',got(),'本，同时最多',peak,'个请求');
  await context.close();
  close();
}
// 工作台把书房装在弹层的 shadow DOM 里，滚的是里面那一层。封面照样只取看得见的，也守同一条图片规矩。
async function inside(){
  const {origin,drive,close}=await startPreview();
  for(let i=0;i<40;i++)drive.file('m'+i,'海岛第'+(100+i)+'本 - 小舟.epub',coverBook({title:'海岛第'+(100+i)+'本',art:photo(i%6)}));
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage(),errors=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(/Content Security/.test(m.text()))errors.push(m.text());});
  await page.route(origin+'/host',route=>route.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':"default-src 'self'; style-src 'self'; img-src 'self' data:"},body:'<!doctype html><meta name="viewport" content="width=device-width"><dialog></dialog>'}));
  await page.goto(origin+'/host');
  await page.evaluate(async()=>{
    const dialog=document.querySelector('dialog'),host=document.createElement('div'),root=host.attachShadow({mode:'open'}),link=document.createElement('link');
    Object.assign(dialog.style,{position:'fixed',inset:'0',width:'100%',height:'100%',maxWidth:'none',maxHeight:'none',margin:'0',padding:'0',border:'0'});
    host.style.height='100%';
    dialog.append(host);dialog.showModal();
    link.rel='stylesheet';link.href='/reading/style.css';
    await new Promise(done=>{link.onload=done;root.append(link);});
    const markup=document.createElement('template');
    markup.innerHTML=await (await fetch('/reading/')).text();
    root.append(markup.content.querySelector('#reading-app'));
    window.room=(await import('/reading/app.js')).mountReading(root,()=>{});
  });
  await page.locator('.book .jacket.real').nth(3).waitFor();
  await page.waitForTimeout(900);
  const got=()=>new Set(drive.calls.filter(c=>c.range).map(c=>c.url.pathname)).size,first=got();
  assert.ok(first>=4&&first<=16,'弹层里只取看得见的 '+first);
  await page.screenshot({path:dir+'/390-装在工作台里.png'});
  await page.locator('.book').last().evaluate(node=>node.scrollIntoView({block:'end'}));
  await page.waitForFunction(()=>[...document.querySelector('dialog>div').shadowRoot.querySelectorAll('.book')].slice(-10).some(b=>b.querySelector('.jacket.real')));
  await page.evaluate(()=>window.room.destroy());
  assert.deepEqual(errors,[]);
  console.log('装在工作台里：第一屏取了',first,'本');
  await context.close();
  close();
}
try{
  for(const size of [[390,844,true],[820,1180,true],[1360,900,false]]){await walk(...size);console.log('封面走查通过',size[0]);}
  await many();
  await inside();
}finally{await browser.close();}
