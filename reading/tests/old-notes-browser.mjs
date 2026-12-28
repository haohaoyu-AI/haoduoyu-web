// node tests/old-notes-browser.mjs  升级后旧笔记的回归：先 node build.mjs。全是合成数据。
// 旧版笔记没有类别，也没有建立时间。只写了问题、回答还没取回、入库结果待核对的，都不能被正文里的「删划线」绕过确认删掉。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const {origin,close}=await startPreview(),browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
page.setDefaultTimeout(8000);
const errors=[];page.on('pageerror',e=>errors.push(e.message));
try{
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  const book=await page.evaluate(()=>[...document.querySelectorAll('.open')].find(b=>b.innerText.includes('潮汐')).dataset.book);
  await page.locator('#shelf-companion').click();
  await page.locator('dialog.companion').getByRole('button',{name:'关闭',exact:true}).click();
  // 直接按旧版的样子写进笔记库：没有 kind。读出时原样返回，用来核对一个字段都没丢。
  const stored=(add=[])=>page.evaluate(async add=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'));
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    const tx=db.transaction('notes','readwrite'),store=tx.objectStore('notes');
    for(const note of add)store.put(note);
    const all=await new Promise(resolve=>{store.getAll().onsuccess=e=>resolve(e.target.result);});
    db.close();
    return all;
  },add);
  const old=(id,paragraph,quote,more)=>({id,revision:1,updated:1,thought:'',ai:'',question:'',
    source:{bookId:book,title:'潮汐笔记',author:'小舟',chapter:0,chapterTitle:'第一章 退潮',offset:0,paragraph,quote},...more});
  await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).tap();
  const fresh=page.getByRole('button',{name:'从头看'}),title=page.getByRole('heading',{name:'第一章 退潮'});
  await fresh.or(title).first().waitFor();
  if(await fresh.count())await fresh.tap();
  await title.waitFor();
  const lines=await page.locator('#text p').evaluateAll(all=>all.slice(0,5).map(p=>p.textContent.slice(0,6)));
  assert.equal(new Set(lines).size,5);
  const three=[
    old('question',0,lines[0],{question:'只写了问题，还没得到回答'}),
    old('pending-chat',1,lines[1],{question:'问到一半',pendingChat:{id:'11111111-1111-4111-8111-111111111111',model:'cli-sonnet',start:1,grant:'g1'}}),
    old('pending-delivery',2,lines[2],{delivery:'pending',deliveryId:'22222222-2222-4222-8222-222222222222'})
  ];
  await stored(three);
  const menu=page.locator('.pick-menu:not([hidden])');
  const pick=i=>page.evaluate(i=>{const n=document.querySelectorAll('#text p')[i].firstChild;getSelection().setBaseAndExtent(n,0,n,6);},i);
  const tap=async i=>{
    const at=await page.evaluate(i=>{
      const p=document.querySelectorAll('#text p')[i],r=document.createRange();
      p.scrollIntoView({block:'center'});r.setStart(p.firstChild,2);r.setEnd(p.firstChild,4);
      const b=r.getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2];
    },i);
    await page.touchscreen.tap(...at);
    await menu.waitFor();
  };
  // 新版划线：划上，能一键删。顺便让正文重画一次，三条旧笔记也上线。
  await pick(3);await menu.waitFor();
  await menu.locator('[data-act=mark]').tap();
  await page.locator('#toast',{hasText:'已划线'}).waitFor();
  assert.equal((await stored()).length,4);
  for(const [i,note] of three.entries()){
    await tap(i);
    assert.equal(await menu.locator('[data-act=unmark]').count(),0,note.id+' 不该能一键删');
    await page.locator('#text h1').evaluate(()=>getSelection().removeAllRanges());
    // 点正文左边的空白。顶栏浮在正文上面，要点在它下面。
    await page.touchscreen.tap(3,Math.round((await page.locator('#reader>.reader-bar').first().evaluate(n=>Math.max(0,n.getBoundingClientRect().bottom)))+8));
    await menu.waitFor({state:'detached'}).catch(()=>{});
  }
  await tap(3);
  await menu.locator('[data-act=unmark]').tap();
  await page.locator('#toast',{hasText:'已删掉这条划线'}).waitFor();
  const left=(await stored()).sort((a,b)=>a.source.paragraph-b.source.paragraph);
  assert.deepEqual(left,three,'三条旧笔记原样都在，编号也没丢');
  assert.deepEqual(errors,[]);
  console.log('✓ 三种旧笔记都保留，普通划线仍能删');
}finally{await browser.close();close();}
