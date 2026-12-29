// node tests/edition-browser.mjs [截图目录]  同卷不同版不混：单行本和完全版卷号一样，自己传进微信读书的那几卷完全版漏写了版本。先 node build.mjs。
// 走没有核对表、核对表晚到、核对过三种情形，两台设备同步；再走要不要跳的建议、本机新导入、以前自动并着的书在两台上分开、封面不跟着进度走。书全是现编的。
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
    const bytes=coverBook({title,author:'小舟',...(n===null?{how:'none'}:{art:photo(n)}),pages:10,words:name});
    drive.file('v'+i,name,bytes);
    ids[key]='local-'+sha(Buffer.from(bytes));
  }
  drive.file('books','books.json',JSON.stringify(reads),'away');
  const table=rows=>drive.file('map','covers.json',JSON.stringify({kind:'haoduoyu-reading-covers',version:1,reads:{},books:Object.fromEntries(Object.entries(rows).map(([k,row])=>[ids[k],row]))}),'away',{version:String(Math.random())});
  if(rows)table(rows);
  drive.other=request=>{const n=/fake\/(\d)\.png/.exec(request.url)?.[1];return n===undefined?new Response(null,{status:404}):new Response(photo(Number(n),250,357));};
  const asked=[],other=drive.other;
  drive.other=request=>{asked.push(request.url);return other(request);};
  return {...app,ids,table,asked};
}
async function device(origin,ids,name,width=900){
  const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage();
  page.setDefaultTimeout(25000);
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
      // 搜索结果展开每一卷，逐卷检查封面、笔记归属和是否关联错版本。
      if(ids.完01)await page.locator('#query:enabled').fill('海岛');
      await page.waitForFunction(n=>document.querySelectorAll('.book').length>=n,Object.keys(ids).length);
      await page.waitForTimeout(500);
    },
    async card1(key){return {title:await card(key).locator('strong').textContent(),hint:await card(key).locator('.hint').textContent(),ask:!!await card(key).locator('.same').count()};},
    // 点开一本，返回有没有问要不要跳过去。问了也先不点。
    async start(key){
      await card(key).locator('.open').click();
      return d.asked();
    },
    async asked(){
      await page.locator('#text h1').waitFor();
      return page.getByRole('button',{name:/^跳到/}).waitFor({timeout:1500}).then(()=>true,()=>false);
    },
    async leave(){
      await page.waitForTimeout(900);
      await page.click('#back');
      await page.locator('#library').waitFor();
      await page.waitForTimeout(150);
    },
    // 打开，问了就跳过去，turns 是再往后翻几页，然后回书架。
    async open(key,turns=0){
      const asked=await d.start(key);
      if(asked)await page.getByRole('button',{name:/^跳到/}).click();
      for(let i=0;i<turns;i++){await page.click('#next');await page.waitForTimeout(250);}
      await d.leave();
      return asked;
    },
    async place(key){return Math.round((await db('progress',ids[key]))?.progress||0);},
    // 本机和云端存着的位置，一起拿来比前后有没有变。没存过就是空的。停在页面上会另外记下读过第几段，那不算位置，云端那份的时间会跟着差一毫秒，所以不比。
    async kept(key){
      const row=await db('progress',ids[key])||{};
      const rows=await page.evaluate(async()=>{
        const {scope}=await (await fetch('/api/reading/session')).json();
        return (await (await fetch('/api/reading/sync',{headers:{'X-Reading-Owner':scope,'X-Reading-Sync':'2'}})).json()).events;
      });
      const [last]=rows.filter(e=>e.id==='p:'+ids[key]).sort((a,b)=>b.at-a.at);
      return {here:row.updatedAt?{chapter:row.chapter,offset:row.offset,progress:row.progress,at:row.updatedAt}:null,cloud:last?{chapter:last.data.chapter,offset:last.data.offset,progress:last.data.progress}:null};
    },
    notes:()=>page.evaluate(async()=>{
      const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'))||{};
      if(!name)return [];
      const db=await new Promise(done=>{indexedDB.open(name).onsuccess=e=>done(e.target.result);});
      const all=await new Promise(done=>{db.transaction('notes').objectStore('notes').getAll().onsuccess=e=>done(e.target.result);});
      db.close();
      return all.map(n=>[n.id,n.thought,n.source.bookId,n.source.chapter,n.source.paragraph,n.source.quote].join('｜')).sort();
    }),
    async until(want,why){
      for(let i=0;i<100;i++){if(await want())return;await page.waitForTimeout(200);}
      assert.fail(why);
    },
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
    assert.equal(await a.open(key,key==='单03'?2:0),false,key+' 没确认过就不问要不要跳');
    const now=await a.card1(key);
    assert.equal(now.ask,key!=='完04',key);
    assert.match(now.hint,key==='单03'?/^20%$/:/^$/,key+' 不带微信读书那边的进度和划线');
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
      if(Object.keys(now).length&&document.querySelector('#query')?.value==='海岛')window.told.push(now);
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
  await b.page.locator('#query:enabled').fill('海岛');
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
// 「要不要跳过去」分两步看：只是问的时候、点「从头看」、直接关掉，本机和云端存的进度都不变；点了跳才变。
async function suggest(){
  const {origin,ids,close}=await world({books:comics,reads:uploads,rows:proof}),a=await device(origin,ids,'甲');
  await a.home();
  const none={here:null,cloud:null};
  assert.deepEqual(await a.kept('完01'),none);
  for(const [name,shut] of [['从头看',()=>a.page.getByRole('button',{name:'从头看'}).click()],['右上角关掉',()=>a.page.click('#close')],['按 Esc 关掉',()=>a.page.keyboard.press('Escape')]]){
    assert.equal(await a.start('完01'),true,'问了要不要跳');
    assert.match(await a.page.locator('#panel-body').innerText(),/读到 60%/);
    await a.page.waitForTimeout(1500);
    assert.deepEqual(await a.kept('完01'),none,'只是问着，什么都没存：'+name);
    await shut();
    await a.page.waitForTimeout(700);
    assert.match(await a.page.locator('#text h1').innerText(),/第1章/,name+' 停在开头');
    await a.leave();
    await a.page.waitForTimeout(2600);
    assert.deepEqual(await a.kept('完01'),none,name+' 以后也没存');
  }
  assert.equal(await a.start('完01'),true);
  const sent=a.sent();
  await a.page.getByRole('button',{name:/^跳到 60%/}).click();
  await a.leave();
  await sent;
  await a.until(async()=>(await a.kept('完01')).cloud,'传上去了');
  const now=await a.kept('完01');
  assert.deepEqual([Math.round(now.here.progress),Math.round(now.cloud.progress)],[60,60],'点了才写进本机和云端');
  // 自己读过以后再打开，不再问，也不动存着的位置。
  assert.equal(await a.start('完01'),false);
  await a.leave();
  await a.page.waitForTimeout(2600);
  assert.deepEqual(await a.kept('完01'),now);
  await a.context.close();close();
  console.log('✓ 要不要跳：只是问、从头看、关掉都不改本机和云端，点了跳才改');
}
// 本机选文件导入的完全版，不在云盘里；微信读书里有同卷、没写版本的一条，一本是自己传的，一本是正式出版的。
async function imported(){
  const {origin,ids,close}=await world({books:{单01:comics.单01},reads:[read('CB_q03','海岛 - 卷03',80),read('5002','山岛 - 卷02',45)]}),a=await device(origin,ids,'甲');
  await a.home();
  for(const [key,name,title,other] of [['导入03','[Ann][海岛(完全版)]卷03.epub','海岛 - 卷03','CB_q03'],['导入02','[Ann][山岛(完全版)]卷02.epub','山岛 - 卷02','5002']]){
    const buffer=Buffer.from(coverBook({title,author:'小舟',art:photo(4),pages:10,words:name}));
    ids[key]='local-'+sha(buffer);
    const apart=async when=>{
      const now=await a.card1(key);
      assert.deepEqual([now.title,now.hint,now.ask],[title+'（完全版）','',key==='导入03'],when+' 不带微信读书那边的进度和划线');
      assert.match(await a.card('weread-'+other).locator('.hint').textContent(),/%/,when+' 那条自己还在');
      assert.deepEqual(await a.kept(key),{here:null,cloud:null},when+' 没有存下别人的进度');
    };
    await a.page.setInputFiles('#file',{name,mimeType:'application/epub+zip',buffer});
    assert.equal(await a.asked(),false,'导入后直接打开，不问要不要跳');
    await a.leave();
    await apart('导入后');
    assert.equal(await a.open(key),false);
    await apart('再打开后');
    await a.page.reload();
    await a.page.locator('.book').first().waitFor();
    await a.page.waitForTimeout(700);
    await apart('刷新后');
  }
  assert.equal((await a.db('prefs','links')),undefined,'没有替本人选');
  await a.context.close();close();
  console.log('✓ 本机新导入的完全版：导入后、打开后、刷新后都没有误并');
}
// 以前自动并着、按错的进度跳过、写过笔记的书：更新后两台都分开显示，站内进度、笔记和微信读书的划线一个字不变。
async function before(){
  const reads=uploads.map(r=>r.id==='CB_q03'?{...r,progress:55}:r),{origin,ids,close}=await world({books:comics,reads}),a=await device(origin,ids,'甲');
  await a.home();
  // 旧版并着时留下的：站内位置已经是 80%，正文里有一条笔记，微信读书划线上有一条想法。
  const sent=a.sent();
  await a.open('单03',8);
  await sent;
  await a.page.evaluate(async id=>{
    const list=await indexedDB.databases(),db=await new Promise(done=>{indexedDB.open(list.find(d=>d.name.startsWith('hdy-companion-')).name).onsuccess=e=>done(e.target.result);}),tx=db.transaction('notes','readwrite');
    const note=(id,source,thought)=>tx.objectStore('notes').put({id,revision:1,created:1,updated:Date.now(),kind:'thought',thought,ai:'',question:'',source:{title:'海岛 - 卷03',author:'小舟',chapter:0,chapterTitle:'',offset:0,paragraph:null,...source}});
    note('kept-note-1',{bookId:id,paragraph:1,quote:'潮水退到很远的地方'},'正文里的想法');
    note('kept-note-2',{bookId:'weread-CB_q03',quote:'海岛 - 卷03 CB_q03 里划过的一句',from:'weread'},'微信划线上的想法');
    await new Promise(done=>{tx.oncomplete=done;});
    db.close();
  },ids.单03);
  const more=a.sent();
  await a.home();
  await more;
  const place=await a.kept('单03'),notes=await a.notes();
  assert.deepEqual([Math.round(place.here.progress),Math.round(place.cloud.progress),notes.length],[80,80,2]);
  assert.deepEqual(await a.card1('单03'),{title:'海岛 - 卷03',hint:'80% · 笔记 1',ask:true},'站内进度和正文里的笔记留在这本');
  assert.match(await a.card('weread-CB_q03').locator('.hint').textContent(),/55% · 笔记 2/,'微信读书的划线和写在上面的想法留在那条');
  await a.page.locator('#shelf-companion').click();
  await a.page.locator('.companion article',{hasText:'微信划线上的想法'}).locator('.companion-source').click();
  await a.page.locator('.record-quote',{hasText:'里划过的一句'}).waitFor();
  // 另一台重新打开这本：两台都分开，不把微信读书的 55% 带进来。
  const b=await device(origin,ids,'乙',390);
  await b.home();
  await b.until(async()=>await b.place('单03')===80&&(await b.notes()).length===2,'乙收到站内的进度和笔记');
  const got=await b.kept('单03');
  for(let i=0;i<2;i++){
    assert.equal(await b.start('单03'),false,'乙重新打开，不问要不要跳');
    assert.match(await b.page.locator('#text h1').innerText(),/第9章/,'接着站内的地方读');
    await b.leave();
    await b.page.waitForTimeout(2600);
    assert.deepEqual(await b.kept('单03'),got,'乙本机和云端存的进度没变');
    assert.deepEqual(await b.card1('单03'),{title:'海岛 - 卷03',hint:'80% · 笔记 1',ask:true});
    assert.match(await b.card('weread-CB_q03').locator('.hint').textContent(),/55% · 笔记 2/);
    await b.home();
  }
  assert.deepEqual(await b.notes(),notes,'乙的笔记一个字没变');
  await a.home();
  await a.page.waitForTimeout(1500);
  assert.deepEqual(await a.kept('单03'),place,'甲的也没变');
  assert.deepEqual(await a.notes(),notes);
  assert.equal((await a.card1('单03')).ask,true);
  await a.context.close();await b.context.close();close();
  console.log('✓ 以前自动并着的：两台都分开显示，重新打开也不带进来，进度、笔记、划线都没变');
}
// 封面不跟着进度走：文件是插图版，微信读书里读的是普通版，主人为了接进度点了「是」，还确认跳过去了。
async function jackets(){
  const books={插图:['潮声集（插图版）-小舟.epub','潮声集（插图版）',4],山谣:['山谣集（插图版）-小舟.epub','山谣集（插图版）',2],渔歌:['渔歌集 - 小舟.epub','渔歌集',3],单03:['[Ann][海岛]卷03.epub','海岛 - 卷03',0]};
  const reads=[read('9001','潮声集',20,pic(5)),read('9003','山谣集',20,pic(5)),read('9004','渔歌集',20,pic(5)),read('CB_q03','海岛 - 卷03',20,pic(5))];
  // 插图：核对过的同一版是书城那条。山谣：没有核对记录。渔歌：只是封面不用。单03：看着是另一版。
  const {origin,ids,close}=await world({books,reads,rows:{插图:{url:pic(1),from:'store',read:'9002'},渔歌:{skip:'9004',only:'cover'},单03:{skip:'CB_q03'}}});
  const want={插图:1,山谣:2,渔歌:3,单03:0},titles={插图:'潮声集',山谣:'山谣集',单03:'海岛 - 卷03'};
  const same=async(d,when)=>{for(const [key,n] of Object.entries(want))assert.equal(await d.cover(key),n,when+' '+key);};
  const a=await device(origin,ids,'甲');
  await a.home();
  await same(a,'点以前');
  assert.match((await a.card1('渔歌')).hint,/20% · 笔记 1/,'只说封面不用，书照样合');
  const sent=a.sent();
  for(const [key,title] of Object.entries(titles)){
    assert.match(await a.pick(key,new RegExp('^是《'+title)),key==='单03'?/封面看着是另一版/:/微信读书里可能漏写了版本/);
    assert.match((await a.card1(key)).hint,/20% · 笔记 1/);
    assert.equal(await a.cover(key),want[key],'点了是，封面不换 '+key);
    assert.equal(await a.open(key),true,'本人确认过，才问要不要跳 '+key);
    assert.equal(await a.place(key),20);
  }
  await same(a,'确认进度以后');
  await sent;
  await a.home();
  await same(a,'刷新以后');
  const b=await device(origin,ids,'乙',390);
  await b.home();
  await b.until(async()=>await b.place('插图')===20,'乙收到进度');
  await same(b,'另一台');
  for(const [key,title] of Object.entries(titles))await b.pick(key,new RegExp('^是《'+title));
  await same(b,'另一台也点了是');
  await b.home();
  await same(b,'另一台刷新以后');
  await a.context.close();await b.context.close();close();
  console.log('✓ 封面不跟着进度走：点了是、确认了进度、刷新、换设备都没换成微信读书那张');
}
// 主人看过图，把两条都否了，又手动并到其中一条接进度，文件里还没有封面：哪条都不许拿来垫底，存过的、断网、换设备也一样。
async function denied(){
  const reads=[read('9101','灯塔集',10,pic(1)),read('9102','灯塔集（插图版）',40,pic(2)),read('9103','灯塔集（典藏版）',70,pic('gone'))];
  for(const [linked,art,progress] of [['9102',2,40],['9101',1,10]]){
    const {origin,ids,table,asked,close}=await world({books:{灯塔:['灯塔集 - 小舟.epub','灯塔集',null]},reads,rows:{灯塔:{skip:'9103',only:'cover'}}}),a=await device(origin,ids,'甲');
    const both={skip:'9101',only:'cover',no:['9101','9102']},hint=new RegExp(progress+'% · 笔记 1');
    // 主人点过「是」以后本机记着的那一行。
    const link=d=>d.page.evaluate(async([id,to])=>{
      const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-reading-')),db=await new Promise(done=>{indexedDB.open(name).onsuccess=e=>done(e.target.result);});
      const tx=db.transaction('prefs','readwrite');tx.objectStore('prefs').put({[id]:to},'links');await new Promise(done=>{tx.oncomplete=done;});db.close();
    },[ids.灯塔,linked]);
    const look=async(d,rows,want,why)=>{
      if(rows)table({灯塔:rows});
      await d.home();
      if(want<0)await d.page.waitForTimeout(700);
      assert.equal(await d.cover('灯塔'),want,why);
      assert.match((await d.card1('灯塔')).hint,hint,why+'，进度归属没变');
      assert.equal((await d.db('prefs','links'))[ids.灯塔],linked,why);
    };
    await a.home();
    await link(a);
    await look(a,null,art,'没否之前拿它垫底，图存在本机');
    if(linked==='9102')await look(a,{skip:'9101',only:'cover'},art,'老工具写的表没有 no，照老样子');
    const before=asked.length;
    await look(a,both,-1,'两条都否了，存过的也不用');
    await a.page.route('**/api/reading/drive**',route=>route.abort());
    await look(a,null,-1,'断网再开');
    await a.page.unroute('**/api/reading/drive**');
    await look(a,{...both,skip:'9102',no:['9102','9101']},-1,'次序对调');
    // 换用的那条图取不到，也不退回否掉的；取得到就用它，哪怕和否掉的是同一张图。
    await look(a,{url:pic('gone'),from:'weread',read:'9103',...both},-1,'合法的那张取不到');
    assert.equal(asked.slice(before).filter(url=>!/gone/.test(url)).length,0,'没去取否掉的图');
    await look(a,{url:pic(art),from:'weread',read:'9103',...both},art,'别的记录用同一张图，不受牵连');
    // 收回，再否。
    await look(a,{skip:linked==='9102'?'9101':'9102',only:'cover',no:[linked==='9102'?'9101':'9102']},art,'收回以后回来了');
    await look(a,both,-1,'又否了');
    const b=await device(origin,ids,'乙',390);
    // 核对表比书单晚到：书名对得上的那条自动并着，也不先把它的图取来闪一下。
    const start=asked.length;
    await b.page.route('**/api/reading/covers',async route=>{await new Promise(done=>setTimeout(done,1500));await route.continue();});
    await b.home();
    assert.match((await b.card1('灯塔')).hint,/10%/);
    assert.equal(await b.cover('灯塔'),-1,'表还没到');
    assert.equal(await b.cover('weread-9102'),2,'表到了，别的卡片照常');
    assert.ok(!asked.slice(start).includes(pic(1)),'没去取否掉的图');
    await link(b);
    await look(b,null,-1,'另一台头一次打开');
    await a.context.close();await b.context.close();close();
  }
  console.log('✓ 主人否掉的两条都不当封面：并在哪条上、次序、存过的、断网、收回再否、换设备都对，进度归属没变');
}
try{
  const walks={bare,late,proved,suggest,imported,before,jackets,denied};
  for(const name of process.argv[3]?.split(',')||Object.keys(walks))await walks[name]();
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
process.exit(0);
