// node tests/place-browser.mjs  小书童把正文往上推的时候，进度照本人停的地方算；换字号、转屏幕、自己翻动都不乱。先 node build.mjs。全是合成的。
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const {origin,close}=await startPreview(),browser=await chromium.launch(),wrong=[];
const show=(ok,what)=>{console.log((ok?'✓ ':'✗ ')+what);if(!ok)wrong.push(what);};
const chapter=name=>[name,...Array.from({length:30},(_,i)=>`合成段落 ${i+1}。山路绕过竹林，溪水在石头间慢慢流过，远处有人推着小车往桥边走去。天色一点点暗下来，灯一盏一盏地亮了。`)].join('\n');
// 几种屏幕一起走，各看各的书，不然会当成几台设备在读同一本。
const bookFor=name=>Buffer.from(['第一回　纸船出发','第二回　雨后小院','第三回　灯下'].map(chapter).join('\n')+'\n'+name);
async function open(name,width,height,phone){
  const page=await browser.newPage({viewport:{width,height},...(phone?{isMobile:true,hasTouch:true}:{})});
  page.setDefaultTimeout(15000);
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.setInputFiles('#file',{name:'合成的书.txt',mimeType:'text/plain',buffer:bookFor(name)});
  await page.locator('#reader:not([hidden]) #text h1').waitFor();
  return page;
}
// 屏幕最上面那个字：第几段、第几个字、离正文框顶多高。
const top=page=>page.evaluate(()=>{
  const bar=document.querySelector('#reader>.reader-bar:first-child'),shown=getComputedStyle(bar).opacity!=='0'?bar.getBoundingClientRect().bottom:0;
  const box=document.querySelector('#viewport').getBoundingClientRect(),edge=Math.max(box.top,shown),lines=[...document.querySelectorAll('#text p')],i=lines.findIndex(p=>p.getBoundingClientRect().bottom>edge+4),node=lines[i]?.firstChild;
  if(!node)throw Error('屏幕上没有段落 '+JSON.stringify([edge,lines.length,document.querySelector('#viewport').scrollTop,document.querySelector('#reader').hidden]));
  for(let k=0;k<node.length;k++){const r=document.createRange();r.setStart(node,k);r.setEnd(node,k+1);const b=r.getClientRects()[0];if(b&&b.top>=edge-3)return {line:i,word:k,at:Math.round(b.top)};}
  return {line:i+1,word:0,at:0};
});
const at=page=>page.locator('#viewport').evaluate(v=>v.scrollTop);
// 本机记着的进度，网站收到的也从这里来。
const progress=(page,name)=>page.evaluate(async id=>{
  for(const {name} of await indexedDB.databases()){
    if(!name.startsWith('hdy-reading-'))continue;
    const db=await new Promise(done=>{indexedDB.open(name).onsuccess=e=>done(e.target.result);});
    try{const rows=await new Promise(done=>{db.transaction('progress').objectStore('progress').getAll().onsuccess=e=>done(e.target.result);});
      const row=rows.find(r=>r.saved&&r.id===id);if(row)return {chapter:row.chapter,offset:row.offset,reach:row.reach?.offset};}finally{db.close();}
  }
},'local-'+createHash('sha256').update(bookFor(name)).digest('hex'));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),near=(a,b)=>a.line===b.line&&Math.abs(a.word-b.word)<=1;
async function ask(page){
  // 选屏幕靠下、露得全的一行里的两个字。
  await page.evaluate(()=>{
    let found;
    for(const p of document.querySelectorAll('#text p'))for(let k=0;k+2<p.firstChild.length;k+=6){
      const r=document.createRange();r.setStart(p.firstChild,k);r.setEnd(p.firstChild,k+2);
      const b=r.getBoundingClientRect();if(b.top>70&&b.bottom<innerHeight-70)found=[p,r];
    }
    const s=getSelection();s.removeAllRanges();s.addRange(found[1]);
    found[0].dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.locator('.pick-menu:not([hidden]) [data-act=ask]').click();
  await page.locator('.tutor:not([hidden])').waitFor();
  await page.waitForTimeout(400);
}
const shut=async page=>{await page.locator('.tutor').getByRole('button',{name:'关闭小书童'}).click();await page.waitForTimeout(400);};
const go=async(page,to)=>{await page.locator('#viewport').evaluate((v,to)=>{v.scrollTop=to;},to);await page.waitForTimeout(1300);};
const size=async(page,name)=>{
  await page.click('#tune');
  await page.locator('#panel .option-row',{hasText:'字号'}).getByRole('button',{name}).click();
  await page.locator('#panel').getByRole('button',{name:'关闭',exact:true}).click();
  await page.waitForTimeout(1200);
};
const cases=[['手机 390',390,760,true],['窄手机 320',320,640,true],['横过来的手机 760',760,390,true],['窄网页 410',410,560,false],['宽网页 1270',1270,760,false]].map(([name,width,height,phone])=>async is=>{
  const page=await open(name,width,height,phone),saved=()=>progress(page,name);
  await go(page,700);
  const before=await saved(),spot=await top(page),still=await at(page),percent=await page.locator('#seek').inputValue();
  await ask(page);
  const pushed=await at(page);
  await page.waitForTimeout(1300);
  if(width<=860)is(pushed!==still,`${name}：选靠下的一句，正文让开了 ${still} → ${pushed}`);
  is(same(await saved(),before),`${name}：让开以后进度没有动 ${JSON.stringify([before,await saved()])}`);
  is(await page.locator('#seek').inputValue()===percent,`${name}：进度条也没有动`);
  // 开着小书童就把页面关了重开，还在原来的地方。
  await page.reload();
  await page.locator('#import:enabled').waitFor();
  is(same(await saved(),before),`${name}：开着小书童关掉页面，存的还是原来的地方`);
  await page.getByRole('button',{name:/^阅读《合成的书/}).first().click();
  await page.locator('#reader:not([hidden]) #text h1').waitFor();
  await page.waitForTimeout(600);
  is(Math.abs(await at(page)-still)<=2,`${name}：再打开停在 ${await at(page)}`);
  await go(page,700);
  // 没翻动就关上：位置、进度都是原来的。
  await ask(page);await page.waitForTimeout(1200);await shut(page);await page.waitForTimeout(1200);
  is(Math.abs(await at(page)-still)<=1&&Math.abs((await saved()).offset-before.offset)<1e-4,`${name}：关上以后位置和进度都没变`);
  // 返回键先关小书童，也回到原处；再按一次才退回书架。
  await ask(page);
  await page.locator('#back').evaluate(b=>b.click());await page.waitForTimeout(600);
  is(!await page.locator('.tutor:not([hidden])').count()&&Math.abs(await at(page)-still)<=1,`${name}：按返回先关小书童，回到原处`);
  // 开着换字号，再关上：最上面还是那个字。
  await ask(page);
  await size(page,/^2[2-4]/);
  is(Math.abs((await saved()).offset-before.offset)<1e-4,`${name}：开着换字号，进度没有按让开以后的算`);
  await shut(page);await page.waitForTimeout(1200);
  const big=await top(page),later=await saved();
  is(near(big,spot),`${name}：换过字号关上，最上面还是那个字 ${JSON.stringify([spot,big])}`);
  is(Math.abs(later.offset-before.offset)<.04,`${name}：换过字号以后的进度 ${before.offset} → ${later.offset}`);
  // 自己翻动过：留在翻到的地方，进度跟着走。
  await ask(page);
  await page.locator('#viewport').evaluate(v=>{v.scrollTop+=260;});
  await page.waitForTimeout(1300);
  const moved=await at(page),read=await saved();
  is(read.offset>later.offset+.01,`${name}：自己往下翻，进度跟着走 ${later.offset} → ${read.offset}`);
  const words=await top(page);
  await shut(page);await page.waitForTimeout(1200);
  // 宽网页关掉后变宽、重新换行，那个字还在最上面那一行里。
  const rest=await top(page);
  is(width>860?rest.line===words.line&&words.word-rest.word<60&&words.word>=rest.word:await at(page)===moved,`${name}：翻动过就不拉回 ${JSON.stringify([words,rest])}`);
  is(Math.abs((await saved()).offset-read.offset)<.02,`${name}：关上以后进度还在翻到的地方`);
  if(phone&&width===390){
    // 开着转一圈再转回来，关上还是原来那个字。
    const here=await top(page);
    await ask(page);
    await page.setViewportSize({width:760,height:390});await page.waitForTimeout(900);
    await shut(page);
    is(near(await top(page),here)||(await top(page)).line===here.line,`${name}：开着转成横的再关上，最上面还是那一段 ${JSON.stringify([here,await top(page)])}`);
  }
  await page.close();
});
try{
  // 三个一起走，各说各的。
  const turns=cases.values();
  await Promise.all([0,1,2].map(async()=>{for(const run of turns){const said=[];try{await run((ok,what)=>said.push([ok,what]));}catch(error){said.push([false,String(error.message).split('\n').slice(0,3).join(' ')]);}said.forEach(([ok,what])=>show(ok,what));}}));
}finally{await browser.close();close();}
if(wrong.length){console.error(wrong.length+' 处没做到');process.exit(1);}
