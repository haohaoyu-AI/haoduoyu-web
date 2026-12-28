// node tests/old-books-browser.mjs  旧内核开 PDF、有字的绘本接着旧笔记。先 node build.mjs。全是合成数据。
// 默认在新内核里把旧版没有的函数删掉来模拟；CHROME_OLD=某个旧版 Chrome 的路径 时，再用真的旧内核走一遍。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {comicEpub} from './pictures-fixtures.mjs';

const gone='for(const [o,k] of [[ArrayBuffer.prototype,"transferToFixedLength"],[ArrayBuffer.prototype,"transfer"],[Promise,"withResolvers"],[AbortSignal,"any"]])delete o[k];\n';
const now=await chromium.launch();
// 印一份真的内嵌字体的 PDF：六页，每页有大字和正文。
const press=await now.newPage();
await press.setContent('<style>body{font:20px serif}div{page-break-after:always}</style>'+Array.from({length:6},(_,i)=>
  `<div><h1>Page ${i+1}</h1><p>${('傍晚数渔灯 quick brown fox '+(i+1)+'. ').repeat(12)}</p></div>`).join(''));
const printed=await press.pdf({format:'A5'});
await press.close();
assert.match(printed.toString('latin1'),/FontFile2|FontFile3/,'字体真的嵌在里面');
const ink=page=>page.evaluate(()=>{
  const c=document.querySelector('#text canvas');
  if(!c?.width)return 0;
  const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
  let n=0;
  for(let i=0;i<d.length;i+=4)if(d[i+3]&&d[i]<120)n++;
  return n;
});
async function pdf(browser,name,simulate){
  const {origin,close}=await startPreview(),context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  if(simulate){
    await page.addInitScript(gone);
    await context.route(/pdf[\w.-]*worker[\w.-]*$/,async route=>{const r=await route.fetch();await route.fulfill({response:r,body:gone+await r.text()});});
  }
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.setInputFiles('#file',{name:'渔灯.pdf',mimeType:'application/pdf',buffer:printed});
  const shown=async n=>{
    await page.waitForFunction(n=>document.querySelector('.kicker')?.textContent.startsWith(n+' / 6')&&document.querySelector('.textLayer span')?.textContent,n);
    const dark=await ink(page);
    assert.ok(dark>2000,name+' 第 '+n+' 页真的画出了字，深色点 '+dark);
    assert.match(await page.locator('.textLayer').innerText(),new RegExp('Page '+n));
  };
  await shown(1);
  for(let n=2;n<=6;n++){await page.click('#next');await shown(n);}
  await page.click('#prev');await shown(5);
  await page.waitForTimeout(950);
  await page.click('#back');
  await page.reload();
  await page.locator('#books').getByRole('button',{name:/^阅读《渔灯/}).click();
  await shown(5);
  assert.deepEqual(errors,[]);
  await context.close();close();
  console.log('✓ '+name+'：六页都有字，翻页、往回翻、续读都对');
}
// 旧版按文字书读过、写过笔记的绘本：升级后字、画线都在，从笔记能回到原文。
async function pictureBook(){
  const {origin,close}=await startPreview(),context=await now.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  // 24 页，每页字数参差，有几页没有字：平均每图 40 来个字，抽几页看不准。
  const lens=[48,62,0,52,55,60,41,0,58,49,45,66,0,45,0,61,50,57,0,46,63,54,0,59];
  const line=n=>lens[n-1]?(`第${n}页。小熊提着灯走过木桥，桥下的水亮晶晶的，它停下来听了一会儿风声，又往山那边的小屋走去，奶奶正煮着一锅热热的南瓜汤等它回来吃饭。`).slice(0,lens[n-1]):'';
  const written=lens.map((_,i)=>i+1).filter(line);
  const buffer=Buffer.from(comicEpub({pages:24,title:'小熊提灯',author:'阿舟',w:300,h:420,html:n=>
    `<html><body><img src="../images/${String(n).padStart(4,'0')}.png"/><p>${line(n)}</p></body></html>`}));
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.setInputFiles('#file',{name:'小熊提灯.epub',mimeType:'application/epub+zip',buffer});
  await page.locator('#text p').getByText(line(1)).waitFor();
  assert.equal(await page.locator('#text canvas').count(),0);
  for(const n of written.slice(1,9)){await page.click('#next');await page.locator('#text p').getByText(line(n)).waitFor();}
  await page.waitForTimeout(950);
  await page.click('#back');
  const book=await page.evaluate(()=>[...document.querySelectorAll('.open')].find(b=>b.innerText.includes('小熊提灯')).dataset.book);
  await page.evaluate(async({book})=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'))||{};
    const db=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);});
    const tx=db.transaction('notes','readwrite');
    // 旧版的样子：没有 kind。
    tx.objectStore('notes').put({id:'old-note-1',revision:1,created:1,updated:1,thought:'旧感悟',ai:'',question:'',
      source:{bookId:book,title:'小熊提灯',author:'阿舟',chapter:8,chapterTitle:'',offset:0,paragraph:0,quote:'小熊提着灯走过木桥'}});
    await new Promise(r=>{tx.oncomplete=r;});db.close();
  },{book});
  await page.locator('#shelf-companion').click();
  await page.locator('.companion article',{hasText:'旧感悟'}).locator('.companion-source').click();
  await page.locator('[data-located]').getByText(line(written[8])).waitFor();
  await page.waitForFunction(()=>CSS.highlights.size>0);
  assert.deepEqual(errors,[]);
  await context.close();close();
  console.log('✓ 有字的绘本：字、画线、从旧笔记回原文都在');
}
try{
  await pictureBook();
  await pdf(now,'缺函数的内核',true);
  if(process.env.CHROME_OLD){
    const old=await chromium.launch({executablePath:process.env.CHROME_OLD,args:['--no-sandbox']});
    console.log('旧内核 '+old.version());
    try{await pdf(old,'真的旧内核',false);}finally{await old.close();}
  }
}finally{await now.close();}
process.exit(0);
