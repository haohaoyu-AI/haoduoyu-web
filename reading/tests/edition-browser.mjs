// node tests/edition-browser.mjs [截图目录]  同卷不同版不混：单行本和完全版卷号一样，自己传进微信读书的那几卷完全版漏写了版本。先 node build.mjs。
// 走没有核对表、核对表晚到、核对过三种情形，两台设备同步；再走本人手动选、以前自动并着的书分开、封面不跟着进度走。书全是现编的。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {sha} from './server-drive-fixture.mjs';
import {coverBook,photo} from './covers-fixtures.mjs';

const dir=process.argv[2]||'artifacts/edition';
await mkdir(dir,{recursive:true});
const browser=await chromium.launch(),errors=[];
const base=[[31,78,95],[140,59,46],[61,90,60],[74,63,107],[176,118,42],[35,48,63]];
const pic=n=>'https://cdn.weread.qq.com/fake/'+n+'.png';
const read=(id,title,progress,cover='')=>({id,title,author:'小舟',cover,state:progress===100?'读完':'在读',progress,minutes:9,days:1,last:'2026-12-20',
  marks:[{ch:[1,'第一章'],text:title+' '+id+' 里划过的一句',date:'2026-12-19',range:'1-9'}],thoughts:[]});
// books：短名 → [文件名,书里写的书名,第几张封面]。rows：短名 → covers.json 里的那一条。
async function world({books,reads,rows}){
  const app=await startPreview(),{drive}=app,ids={};
  for(const id of ['long','epub','pdf','scan','mobi','books'])drive.nodes.delete(id);
  for(const [i,[key,[name,title,n=0]]] of Object.entries(books).entries()){
    const bytes=coverBook({title,author:'小舟',art:photo(n),pages:10,words:name});
    drive.file('v'+i,name,bytes);
    ids[key]='local-'+sha(Buffer.from(bytes));
  }
  drive.file('books','books.json',JSON.stringify(reads),'away');
  const table=rows=>drive.file('map','covers.json',JSON.stringify({kind:'haoduoyu-reading-covers',version:1,reads:{},books:Object.fromEntries(Object.entries(rows).map(([k,row])=>[ids[k],row]))}),'away',{version:String(Math.random())});
  if(rows)table(rows);
  drive.other=request=>{const n=/fake\/(\d)\.png/.exec(request.url)?.[1];return n===undefined?new Response(null,{status:404}):new Response(photo(Number(n),250,357));};
  return {...app,ids,table};
}
async function device(origin,ids,name,width=900){
  const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(name+' '+e.message));
  const db=async(store,key)=>page.evaluate(async([store,key])=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-reading-')),db=await new Promise(done=>{indexedDB.open(name).onsuccess=e=>done(e.target.result);});
    const found=await new Promise(done=>{db.transaction(store).objectStore(store).get(key).onsuccess=e=>done(e.target.result);});
    db.close();
    return found;
  },[store,key]);
  const card=key=>page.locator('.book',{has:page.locator('.open[data-book="'+(ids[key]||key)+'"]')});
  const d={page,context,card,db,
    async home(){
      await page.goto('about:blank');
      await page.goto(origin+'/reading/');
      await page.waitForFunction(n=>document.querySelectorAll('.book').length>=n,Object.keys(ids).length);
      await page.waitForTimeout(500);
    },
    async card1(key){return {title:await card(key).locator('strong').textContent(),hint:await card(key).locator('.hint').textContent(),ask:!!await card(key).locator('.same').count()};},
    // 打开、有没有问要不要跳过去、站内记下多少。
    async open(key,turn=false){
      await card(key).locator('.open').click();
      await page.locator('#text h1').waitFor();
      const jump=page.getByRole('button',{name:/^跳到/}),asked=await jump.waitFor({timeout:700}).then(()=>true,()=>false);
      if(asked)await jump.click();
      if(turn){await page.click('#next');await page.waitForTimeout(300);await page.click('#next');}
      await page.waitForTimeout(900);
      await page.click('#back');
      await page.locator('#library').waitFor();
      return asked;
    },
    async place(key){return Math.round((await db('progress',ids[key]))?.progress||0);},
    async pick(key,name){
      await card(key).locator('.same').click();
      const said=await page.locator('#panel-body').innerText();
      await page.screenshot({path:dir+'/问是不是同一本-'+width+'-'+key+'.png'});
      await page.locator('#panel').getByRole('button',{name}).click();
      await page.waitForTimeout(150);
      return said;
    },
    async cover(key){
      const see=()=>card(key).locator('.jacket').evaluate((jacket,base)=>{
        jacket.scrollIntoView({block:'center'});
        const image=jacket.querySelector('.cover');
        if(!jacket.classList.contains('real')||!image?.naturalWidth)return -1;
        const canvas=document.createElement('canvas');canvas.width=canvas.height=100;
        const pen=canvas.getContext('2d');pen.drawImage(image,0,0,100,100);
        const [r,g,b]=pen.getImageData(10,8,1,1).data;
        return base.findIndex(c=>Math.abs(c[0]-r)+Math.abs(c[1]-g)+Math.abs(c[2]-b)<40);
      },base).catch(()=>-1);
      let n=-1;
      for(let i=0;i<50&&n<0;i++){n=await see();if(n<0)await page.waitForTimeout(100);}
      return n;
    },
    sent:()=>page.waitForResponse(r=>r.url().endsWith('/api/reading/sync')&&r.request().method()==='PUT'&&r.ok(),{timeout:60000})
  };
  return d;
}
const comics={
  完01:['[Ann][海岛(完全版)]卷01.epub','海岛 - 卷01',1],单01:['[Ann][海岛]卷01.epub','海岛 - 卷01',0],单03:['[Ann][海岛]卷03.epub','海岛 - 卷03',2],
  完09:['[Ann][海岛(完全版)]卷09.epub','海岛 - 卷09',3],完04:['[Ann][海岛(完全版)]卷04.epub','海岛 - 卷04',4]
};
const uploads=[read('CB_p01','海岛 - 卷01',30),read('CB_f01','[Ann][海岛(完全版)]卷01',60),read('CB_q03','海岛 - 卷03',80),read('CB_f09','海岛完全版 - 卷09',10)];
const proof={完01:{url:pic(1),from:'weread',read:'CB_f01'},单01:{url:pic(0),from:'weread',read:'CB_p01'},完09:{url:pic(3),from:'weread',read:'CB_f09'},单03:{skip:'CB_q03'}};
const own=async(d,id)=>assert.ok(await d.card('weread-'+id).count(),id+' 那条记录自己还在书架上');

// 没有核对表：打开过也只问，不弹、不跳，另一台也没有错的进度；文件名写了完全版的看得出来。
async function bare(){
  const {origin,ids,close}=await world({books:comics,reads:uploads}),a=await device(origin,ids,'甲');
  await a.home();
  const sent=a.sent();
  for(const key of ['单03','完01','单01','完09','完04']){
    // 单03 自己往后翻了两页，其余只打开看一眼。
    assert.equal(await a.open(key,key==='单03'),false,key+' 没确认过就不问要不要跳');
    const now=await a.card1(key);
    assert.equal(now.ask,key!=='完04',key);
    assert.match(now.hint,key==='单03'?/^20%$/:/^EPUB$/,key+' 不带微信读书那边的进度和划线');
  }
  assert.deepEqual([await a.place('单03'),await a.place('完01')],[20,0]);
  for(const id of ['CB_p01','CB_f01','CB_q03','CB_f09'])await own(a,id);
  assert.match((await a.card1('完09')).title,/完全版/);
  assert.match((await a.card1('完01')).title,/完全版/);
  assert.notEqual((await a.card1('完01')).title,(await a.card1('单01')).title);
  await a.page.screenshot({path:dir+'/没有核对表.png',fullPage:true});
  await sent;
  await a.page.reload();
  await a.page.waitForTimeout(900);
  assert.equal((await a.card1('单03')).ask,true,'刷新后还是只问');
  const b=await device(origin,ids,'乙',390);
  await b.home();
  await b.page.waitForTimeout(1500);
  assert.equal(await b.open('单03'),false);
  assert.deepEqual([await b.place('单03'),(await b.card1('单03')).ask],[20,true],'另一台收到的是自己翻到的地方');
  // 主人自己看清了，照样能选「是」，选过以后也能分开。
  assert.match(await b.pick('单03',/^是《海岛 - 卷03》/),/微信读书里可能漏写了版本，看清是不是同一版/);
  assert.match((await b.card1('单03')).hint,/20% · 笔记 1/,'站内刚翻过，仍显示站内的');
  assert.equal(await b.card('weread-CB_q03').count(),0);
  await b.card('单03').locator('.open').click();
  await b.page.locator('#text h1').waitFor();
  await b.page.click('#reader-notes');
  await b.page.getByRole('button',{name:'微信读书里的不是同一本，分开'}).click();
  await b.page.waitForTimeout(900);
  await b.page.click('#back');
  await b.page.locator('#library').waitFor();
  assert.equal((await b.card1('单03')).ask,false);
  await own(b,'CB_q03');
  await a.context.close();await b.context.close();close();
  console.log('✓ 没有核对表：两台都只问，不弹不跳；手动选了是能并、能分开');
}
// 核对表比书单晚到：到之前先分开，到了再并，中间不闪；看着是另一版的始终分开。
async function late(){
  const {origin,ids,close}=await world({books:comics,reads:uploads}),a=await device(origin,ids,'甲');
  await a.home();
  for(const key of ['单03','完01','单01'])assert.equal(await a.open(key),false);
  assert.equal(await a.place('完01'),0);
  await a.context.close();close();
  const w=await world({books:comics,reads:uploads,rows:proof}),b=await device(w.origin,w.ids,'乙');
  let release;
  const hold=new Promise(done=>{release=done;});
  await b.page.route('**/api/reading/covers',async route=>{await hold;await route.continue();});
  await b.page.addInitScript(()=>{
    window.told=[];
    new MutationObserver(()=>{
      const now=Object.fromEntries([...document.querySelectorAll('.book')].map(b=>[b.querySelector('.open').dataset.book,b.querySelector('.hint').textContent.includes('笔记')]));
      if(Object.keys(now).length)window.told.push(now);
    }).observe(document,{subtree:true,childList:true});
  });
  await b.home();
  // 表还没到：打开也不弹。
  assert.equal(await b.open('单03'),false);
  assert.equal(await b.open('完01'),false,'核对结果没到，先不问');
  assert.equal((await b.card1('完01')).ask,true);
  release();
  await b.page.waitForFunction(id=>document.querySelector('.open[data-book="'+id+'"] .hint').textContent.includes('笔记'),w.ids.完01);
  assert.match((await b.card1('完01')).hint,/60%/);
  assert.equal((await b.card1('单03')).ask,true);
  const told=await b.page.evaluate(()=>window.told),of=key=>told.map(now=>now[w.ids[key]]);
  assert.ok(of('单03').every(merged=>!merged),'看着是另一版的一次也没并过');
  assert.deepEqual([...new Set(of('完01'))],[false,true],'先分开，到了才并，不来回闪');
  // 第二次打开，核对结果本机就有，一上来就是并好的。
  await b.page.reload();
  await b.page.locator('.book').first().waitFor();
  assert.match((await b.card1('完01')).hint,/60%/);
  await b.context.close();w.close();
  console.log('✓ 核对表晚到：先分开、到了再并，不先并后分');
}
// 有核对表：同一版的打开就并、可以跳；另一版的不并不跳，另一台也不错。
async function proved(){
  const {origin,ids,table,close}=await world({books:comics,reads:uploads,rows:proof}),a=await device(origin,ids,'甲');
  await a.home();
  const sent=a.sent();
  for(const [key,jump,place] of [['单03',false,0],['完01',true,60],['单01',true,30],['完09',true,10],['完04',false,0]]){
    assert.equal(await a.open(key),jump,key+' 问不问要不要跳');
    assert.equal(await a.place(key),place,key);
    assert.deepEqual((await a.card1(key)).ask,key==='单03',key);
  }
  await own(a,'CB_q03');
  for(const id of ['CB_p01','CB_f01','CB_f09'])assert.equal(await a.card('weread-'+id).count(),0,id+' 并进去了');
  await a.page.screenshot({path:dir+'/核对过.png',fullPage:true});
  await sent;
  const b=await device(origin,ids,'乙',390);
  await b.home();
  await b.page.waitForTimeout(1500);
  assert.equal(await b.open('单03'),false);
  assert.deepEqual([await b.place('单03'),await b.place('完01'),await b.place('单01')],[0,60,30],'两版的 01 各归各的');
  assert.match(await b.pick('单03',/^是《海岛 - 卷03》/),/封面看着是另一版/);
  assert.match((await b.card1('单03')).hint,/80%/,'封面看着不同，主人说是就是');
  // 主人选过以后，核对表再变也不动。
  table({...proof,单03:{skip:'CB_q03'},完01:{skip:'CB_f01'}});
  await b.home();
  await b.page.waitForTimeout(900);
  assert.match((await b.card1('单03')).hint,/80%/);
  assert.equal((await b.db('prefs','links'))[ids.单03],'CB_q03');
  await a.context.close();await b.context.close();close();
  console.log('✓ 有核对表：同一版的并、能跳；另一版的分开；主人选的不变');
}
// 以前自动并着、按错的进度跳过、写过笔记的书：更新后分开显示，站内进度、笔记和微信读书的划线都还在。
async function before(){
  const {origin,ids,close}=await world({books:comics,reads:uploads}),a=await device(origin,ids,'甲');
  await a.home();
  await a.open('单03');
  await a.page.evaluate(async id=>{
    const list=await indexedDB.databases(),put=async(prefix,store,value,key)=>{
      const db=await new Promise(done=>{indexedDB.open(list.find(d=>d.name.startsWith(prefix)).name).onsuccess=e=>done(e.target.result);}),tx=db.transaction(store,'readwrite');
      tx.objectStore(store).put(value,key);
      await new Promise(done=>{tx.oncomplete=done;});
      db.close();
    };
    // 旧版并着时留下的：错的 80%，一条正文里的笔记，一条在微信读书划线上写的想法。
    await put('hdy-reading-','progress',{id,chapter:8,offset:0,progress:80,updatedAt:Date.now(),revision:0,saved:true,pending:false},id);
    const note=(id,source,thought)=>({id,revision:1,created:1,updated:1,thought,ai:'',question:'',source:{title:'海岛 - 卷03',author:'小舟',chapter:0,chapterTitle:'',offset:0,paragraph:null,...source}});
    await put('hdy-companion-','notes',note('kept-note-1',{bookId:id,paragraph:1,quote:'潮水退到很远的地方'},'正文里的想法'));
    await put('hdy-companion-','notes',note('kept-note-2',{bookId:'weread-CB_q03',quote:'海岛 - 卷03 CB_q03 里划过的一句',from:'weread'},'微信划线上的想法'));
  },ids.单03);
  await a.home();
  assert.deepEqual(await a.card1('单03'),{title:'海岛 - 卷03',hint:'80% · 笔记 1',ask:true},'站内进度和正文里的笔记留在这本');
  assert.match(await a.card('weread-CB_q03').locator('.hint').textContent(),/80% · 笔记 2/,'微信读书的划线和写在上面的想法留在那条');
  await a.page.locator('#shelf-companion').click();
  await a.page.locator('.companion article',{hasText:'微信划线上的想法'}).locator('.companion-source').click();
  await a.page.locator('.record-quote',{hasText:'里划过的一句'}).waitFor();
  assert.equal(await a.place('单03'),80,'存下的进度不改');
  await a.context.close();close();
  console.log('✓ 以前自动并着的：分开显示，进度、笔记、划线都没丢');
}
// 封面不跟着进度走：文件是插图版，微信读书里读的是普通版，主人为了接进度点了「是」。
async function jackets(){
  const books={插图:['潮声集（插图版）-小舟.epub','潮声集（插图版）',4],山谣:['山谣集（插图版）-小舟.epub','山谣集（插图版）',2],渔歌:['渔歌集 - 小舟.epub','渔歌集',3]};
  const reads=[read('9001','潮声集',20,pic(5)),read('9003','山谣集',20,pic(5)),read('9004','渔歌集',20,pic(5))];
  const {origin,ids,close}=await world({books,reads,rows:{插图:{url:pic(1),from:'store',read:'9002'},渔歌:{skip:'9004',only:'cover'}}}),a=await device(origin,ids,'甲');
  await a.home();
  assert.deepEqual([await a.cover('插图'),await a.cover('山谣'),await a.cover('渔歌')],[1,2,3]);
  assert.match((await a.card1('渔歌')).hint,/20% · 笔记 1/,'只说封面不用，书照样合');
  for(const [key,title] of [['插图','潮声集'],['山谣','山谣集']]){
    assert.match(await a.pick(key,new RegExp('^是《'+title)),/微信读书里可能漏写了版本/);
    assert.match((await a.card1(key)).hint,/20%/);
  }
  assert.deepEqual([await a.cover('插图'),await a.cover('山谣')],[1,2],'接上了进度，封面还是原来那张');
  await a.home();
  assert.deepEqual([await a.cover('插图'),await a.cover('山谣'),await a.cover('渔歌')],[1,2,3],'重开也一样');
  await a.context.close();close();
  console.log('✓ 封面不跟着进度走');
}
try{
  for(const walk of [bare,late,proved,before,jackets])await walk();
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
process.exit(0);
