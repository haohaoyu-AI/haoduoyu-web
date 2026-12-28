// node tests/place-browser.mjs  小书童把正文往上推的时候，进度照本人停的地方算；换字号、转屏幕、自己翻动都不乱。先 node build.mjs。全是合成的。
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {tallPdf} from './formats-fixtures.mjs';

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
// 要整行就连记的时间一起给，看有没有多记一次。
const progress=(page,id,whole=false)=>page.evaluate(async([id,whole])=>{
  for(const {name} of await indexedDB.databases()){
    if(!name.startsWith('hdy-reading-'))continue;
    const db=await new Promise(done=>{indexedDB.open(name).onsuccess=e=>done(e.target.result);});
    try{const rows=await new Promise(done=>{db.transaction('progress').objectStore('progress').getAll().onsuccess=e=>done(e.target.result);});
      const row=rows.find(r=>r.saved&&r.id===id);if(row)return whole?row:{chapter:row.chapter,offset:row.offset,reach:row.reach?.offset};}finally{db.close();}
  }
},[id,whole]);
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
  const page=await open(name,width,height,phone),saved=()=>progress(page,'local-'+createHash('sha256').update(bookFor(name)).digest('hex'));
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
// 这几样各用各的书。一段话长短不一，换行不同时按比例算就对不上原处。
const long=(name,n=70)=>['第一回　潮水',...Array.from({length:n},(_,i)=>`第${i+1}段，`+'老周把船系在码头边的木桩上，抬头看见云从西山那边压过来，镇上的人都在收晾着的鱼干。'.repeat(1+(i*7+3)%5)),name].join('\n');
async function begin(name,body,width,height,{phone,file='合成的书.txt',mimeType='text/plain'}={}){
  const page=await browser.newPage({viewport:{width,height},...(phone?{isMobile:true,hasTouch:true}:{})}),buffer=Buffer.from(body);
  page.setDefaultTimeout(15000);
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.setInputFiles('#file',{name:file,mimeType,buffer});
  await page.locator('#reader:not([hidden]) #text > *').first().waitFor();
  await page.waitForTimeout(500);
  page.book='local-'+createHash('sha256').update(buffer).digest('hex');
  return {page,saved:()=>progress(page,page.book)};
}
const rows=page=>page.evaluate(()=>{const area=document.querySelector('.tutor:not([hidden])'),low=area&&area.offsetWidth>=innerWidth?area.getBoundingClientRect().top:innerHeight;
  const s=[...document.querySelectorAll('.textLayer span')].find(s=>s.textContent===window.mine),b=s.getBoundingClientRect();return {scroll:document.querySelector('#viewport').scrollTop,seen:b.top>=0&&b.bottom<=low};});
// 选「老周」查词，再点第一条出处，跳到同一章前面。
const who=async page=>{
  await page.evaluate(()=>{for(const p of document.querySelectorAll('#text p')){const k=p.textContent.indexOf('老周');if(k<0)continue;const r=document.createRange();r.setStart(p.firstChild,k);r.setEnd(p.firstChild,k+2);
    if(r.getBoundingClientRect().top<120)continue;const s=getSelection();s.removeAllRanges();s.addRange(r);p.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));return;}});
  await page.locator('.pick-menu:not([hidden]) [data-act=word]').click();await page.locator('.tutor:not([hidden])').waitFor();await page.waitForTimeout(500);
};
const source=async page=>{await page.locator('.tutor').getByRole('button',{name:'这是谁 / 哪里'}).click();await page.locator('.tutor .spots .spot').first().click();await page.waitForTimeout(900);};
const part=(page,share)=>page.locator('#viewport').evaluate((v,share)=>Math.round((v.scrollHeight-v.clientHeight)*share),share);
// 键盘弹出再收起。
const keyboard=async(page,width,height)=>{for(const h of [Math.round(height*.6),height]){await page.setViewportSize({width,height:h});await page.waitForTimeout(700);}};
const spots=page=>page.evaluate(async id=>{
  const out=[];for(const {name} of await indexedDB.databases()){const db=await new Promise(done=>{indexedDB.open(name).onsuccess=e=>done(e.target.result);});
    for(const s of db.objectStoreNames)for(const r of await new Promise(done=>{db.transaction(s).objectStore(s).getAll().onsuccess=e=>done(e.target.result);}))if(r?.spot&&!r.deleted&&r.source.bookId===id)out.push([r.source.paragraph,r.source.start,+r.source.offset.toFixed(4)]);db.close();}
  return out;},page.book);
const hit=async page=>{await page.locator('#mark-spot').click();await page.waitForTimeout(500);},lit=page=>page.locator('#mark-spot').getAttribute('aria-pressed');
cases.push(
  async is=>{
    // 末章很短，一屏放得下，开着小书童点读完、拖进度条都要记下来。
    const {page,saved}=await begin('短尾',long('短尾',30)+'\n第二回　尾声\n船靠了岸，灯一盏一盏地亮了。\n人都散了。',1270,760);
    await page.click('#next');await page.waitForTimeout(1300);
    await page.click('#reader-tutor');await page.locator('.tutor:not([hidden])').waitFor();await page.waitForTimeout(400);
    await page.locator('#seek').evaluate(s=>{s.value=9000;s.dispatchEvent(new Event('input'));s.dispatchEvent(new Event('change'));});await page.waitForTimeout(1300);
    is(Math.abs((await saved()).offset-.8)<.01&&await page.locator('#percent').textContent()==='90%',`末章一屏放得下：开着小书童拖到 90% 记得下 ${JSON.stringify(await saved())}`);
    await page.getByRole('button',{name:'读完本书'}).click();await page.waitForTimeout(1300);
    is((await saved()).offset===1&&await page.locator('#percent').textContent()==='100%',`末章一屏放得下：开着小书童点读完本书记得下 ${JSON.stringify(await saved())}`);
    await shut(page);await page.waitForTimeout(1200);
    is((await saved()).offset===1,'末章一屏放得下：关上以后还是读完了');
    await page.close();
  },
  async is=>{
    // 宽窗口开着小书童，正文变窄。跳去别处再回来、换成简体，眼前还是那几行。
    const {page,saved}=await begin('变窄',long('变窄'),940,760);
    await go(page,await page.locator('#viewport').evaluate(v=>Math.round((v.scrollHeight-v.clientHeight)*.6)));
    const start=await at(page),spot=await top(page),before=await saved();
    await who(page);
    const seen=await top(page),held=await at(page);
    await source(page);
    is(Math.abs(await at(page)-held)>60,`宽网页 940：点出处跳走了 ${held} → ${await at(page)}`);
    await page.click('#return-position');await page.waitForTimeout(900);
    is(near(await top(page),seen),`宽网页 940：回到刚才读到的地方，眼前还是那几行 ${JSON.stringify([seen,await top(page)])}`);
    await page.locator('#tune').click();await page.locator('#panel .option-row',{hasText:'文字'}).getByRole('button',{name:'简体'}).click();
    await page.locator('#panel').getByRole('button',{name:'关闭',exact:true}).click();await page.waitForTimeout(1200);
    const turned=await top(page);
    is(near(turned,seen),`宽网页 940：开着小书童换成简体，眼前没有跳 ${JSON.stringify([seen,turned])}`);
    is(Math.abs((await saved()).offset-before.offset)<.02,`宽网页 940：换成简体以后的进度 ${before.offset} → ${(await saved()).offset}`);
    await shut(page);await page.waitForTimeout(1200);
    const rest=await top(page);
    is(rest.line===spot.line&&Math.abs(await at(page)-start)<60,`宽网页 940：关上以后还在那一段 ${JSON.stringify([spot,rest])}`);
    await page.close();
  },
  async is=>{
    // PDF 开着小书童：手机收放键盘、换纸张都不跳，关上回到原处。
    const {page,saved}=await begin('合成 PDF',tallPdf(3,1200,60),390,760,{phone:true,file:'合成的书.pdf',mimeType:'application/pdf'});
    await page.waitForFunction(()=>document.querySelectorAll('.textLayer span').length>20);
    await page.locator('#tune').click();await page.locator('#panel .option-row',{hasText:'缩放'}).getByRole('button',{name:'200%'}).click();
    await page.locator('#panel').getByRole('button',{name:'关闭',exact:true}).click();await page.waitForTimeout(900);
    await go(page,300);
    const start=await at(page),before=await saved();
    await page.evaluate(()=>{
      const all=[...document.querySelectorAll('.textLayer span')].filter(s=>{const b=s.getBoundingClientRect();return s.textContent.startsWith('Row')&&b.top>80&&b.bottom<innerHeight-120;}),s=all.at(-1),r=document.createRange();
      window.mine=s.textContent;r.setStart(s.firstChild,0);r.setEnd(s.firstChild,5);const g=getSelection();g.removeAllRanges();g.addRange(r);s.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    });
    await page.locator('.pick-menu:not([hidden]) [data-act=ask]').click();await page.locator('.tutor:not([hidden])').waitFor();await page.waitForTimeout(600);
    const pushed=await rows(page);
    is(pushed.scroll!==start&&pushed.seen,`PDF 手机：选靠下的一句，正文让开了 ${start} → ${pushed.scroll}`);
    await page.setViewportSize({width:390,height:480});await page.waitForTimeout(1100);
    await page.setViewportSize({width:390,height:760});await page.waitForTimeout(1100);
    const back=await rows(page);
    is(Math.abs(back.scroll-pushed.scroll)<4&&back.seen,`PDF 手机：键盘弹出又收起，眼前没有跳 ${pushed.scroll} → ${back.scroll}`);
    await page.locator('#tune').click();await page.locator('#panel .option-row',{hasText:'纸张'}).getByRole('button',{name:'夜间'}).click();
    await page.locator('#panel').getByRole('button',{name:'关闭',exact:true}).click();await page.waitForTimeout(600);
    is(Math.abs((await rows(page)).scroll-back.scroll)<4,`PDF 手机：换纸张，眼前没有跳 ${back.scroll} → ${(await rows(page)).scroll}`);
    is(Math.abs((await saved()).offset-before.offset)<1e-4,'PDF 手机：进度一直是让开以前的');
    await shut(page);await page.waitForTimeout(600);
    is(Math.abs(await at(page)-start)<4,`PDF 手机：关上回到原处 ${start} → ${await at(page)}`);
    await page.close();
  },
  async is=>{
    // 章节后半截，开着小书童转成横的：正文变短，会被夹到章末。关上还要是原来那几个字。
    const {page,saved}=await begin('后半截',long('后半截'),390,760,{phone:true});
    await go(page,await page.locator('#viewport').evaluate(v=>Math.round((v.scrollHeight-v.clientHeight)*.8)));
    const spot=await top(page),before=await saved();
    await ask(page);
    await page.setViewportSize({width:760,height:390});await page.waitForTimeout(1300);
    is(Math.abs((await saved()).offset-before.offset)<1e-4,`手机 390 章节后半截：开着转成横的，进度没有跑到章末 ${JSON.stringify([before,await saved()])}`);
    await shut(page);await page.waitForTimeout(1200);
    const rest=await top(page),later=await saved();
    is(rest.line===spot.line&&spot.word>=rest.word&&spot.word-rest.word<60,`手机 390 章节后半截：关上最上面还是那几个字 ${JSON.stringify([spot,rest])}`);
    is(Math.abs(later.offset-before.offset)<.05,`手机 390 章节后半截：关上以后的进度 ${before.offset} → ${later.offset}`);
    await page.close();
  },
  async is=>{
    // 开着小书童按顶栏书签：记的是打开前最上面那一行。
    const {page}=await begin('书签',long('书签'),390,760,{phone:true}),marks=()=>spots(page);
    await go(page,900);
    await hit(page);const plain=await marks();is(plain.length===1&&await lit(page)==='true','书签：没开小书童时加上了');
    await hit(page);is(!(await marks()).length,'书签：再按一次就取消');
    const start=await at(page);
    await ask(page);is(await at(page)!==start,'书签：开着小书童，正文让开了');
    await hit(page);
    is(same(await marks(),plain)&&await lit(page)==='true',`书签：开着小书童加的也是那一行 ${JSON.stringify([plain,await marks()])}`);
    await hit(page);is(!(await marks()).length&&await lit(page)==='false','书签：开着再按一次取消得掉');
    await hit(page);await shut(page);
    is(same(await marks(),plain)&&await lit(page)==='true','书签：关上以后按钮还亮着');
        // 书签在这一屏中间：开着小书童把它推出去了，按钮还亮着，按一下是取消它，不多加一条。
    await hit(page);await go(page,1200);await hit(page);await go(page,940);
    is(await lit(page)==='true'&&(await marks()).length===1,'书签：往回翻一点，那条还在这一屏');
    await ask(page);
    is(await lit(page)==='true','书签：开着小书童被推出屏幕，按钮还亮着');
    await hit(page);is(!(await marks()).length&&await lit(page)==='false','书签：这时按一下是取消那一条');
    await page.close();
  },
  async is=>{
    // 横过来的平板：点出处跳走以后算翻动过。键盘弹一下再关，也不拉回原处。
    for(const [name,after] of [['出处后收放键盘',false],['出处后从这里继续读',true]]){
      const {page,saved}=await begin(name,long(name),1024,768,{phone:true});
      await page.waitForTimeout(1200);                                  // 停够了，章首才算读过，出处里有它
      await go(page,await part(page,.6));
      const start=await at(page);
      await who(page);await source(page);
      if(after){await page.click('#continue-here');await page.waitForTimeout(1000);}
      const there=await at(page);
      await keyboard(page,1024,768);
      await shut(page);await page.waitForTimeout(1000);
      is(there<400&&Math.abs(await at(page)-there)<100,`平板 1024 ${name}：关上还在跳到的地方 ${JSON.stringify([start,there,await at(page)])}`);
      if(after)is((await saved()).offset<.05,`平板 1024 ${name}：进度记在这里 ${JSON.stringify(await saved())}`);
      await page.close();
    }
  },
  // 开着小书童换字号，关上时滚动数可能刚好没变，也要照新的排法记；连按两下返回、来不及等的也一样。只开关的不多记。
  ...[[1270,760,false],[390,760,true]].flatMap(([width,height,phone])=>['关上再退','连按返回','翻过再关','只开关'].map(way=>async is=>{
    const name=`${phone?'手机':'宽网页'} ${width} 换字号${way}`,body=['第一回　潮水','第二回　山门'].map((h,c)=>[h,...Array.from({length:70},(_,i)=>`第${c+1}之${i+1}段，`+'老周把船系在码头边的木桩上，抬头看见云从西山那边压过来，镇上的人都在收晾着的鱼干。'.repeat(1+(i*7+c*3+3)%6))].join('\n')).join('\n')+'\n'+name;
    const {page}=await begin(name,body,width,height,{phone}),row=()=>progress(page,page.book,true);
    // 某个字现在离屏幕顶多高。
    const high=({line,word})=>page.evaluate(([line,word])=>{const r=document.createRange(),node=document.querySelectorAll('#text p')[line].firstChild;r.setStart(node,word);r.setEnd(node,word+1);return Math.round(r.getClientRects()[0].top);},[line,word]);
    await go(page,await part(page,.4));
    const before=await row();
    let spot=await top(page);
    await page.locator('#reader-tutor').evaluate(b=>b.click());await page.locator('.tutor:not([hidden])').waitFor();await page.waitForTimeout(400);
    if(way!=='只开关'){
      await page.locator('#tune').evaluate(b=>b.click());await page.locator('#panel .option-row',{hasText:'字号'}).getByRole('button').nth(5).click();
      await page.locator('#panel').getByRole('button',{name:'关闭',exact:true}).click();await page.waitForTimeout(1000);
    }
    if(way==='翻过再关')await go(page,await at(page)+1500);
    if(way!=='连按返回'){await shut(page);await page.waitForTimeout(1200);}
    if(way==='翻过再关')spot=await top(page);
    if(way==='连按返回')await page.locator('#back').evaluate(b=>b.click());
    await page.locator('#back').evaluate(b=>b.click());await page.locator('#library:not([hidden])').waitFor();await page.waitForTimeout(500);
    const after=await row();
    if(way==='只开关')is(same(before,after),`${name}：进度没有多记一次 ${before.updatedAt} ${after.updatedAt}`);
    else {
      // 开着小书童翻的，按那时的宽窄算，跟关上以后的差一点点。
      const far=after.reach.offset,want=Math.max(before.reach.offset,after.offset);
      is(way==='翻过再关'?far>=want&&far-want<.01:far===want,`${name}：最远处不往回，也不多跑 ${JSON.stringify([before.reach.offset,after.offset,far])}`);
    }
    await page.getByRole('button',{name:/^阅读《/}).first().click();await page.locator('#reader:not([hidden]) #text h1').waitFor();await page.waitForTimeout(800);
    const now=await high(spot);
    is(Math.abs(now-spot.at)<40,`${name}：退出再打开，最上面那几个字还在原处 ${spot.at} → ${now}`);
    await page.close();
  })),
  async is=>{
    // 前半长段、后半短句，正文宽窄一变比例就差得远。先关再回、先回再关，都是原处。
    const said='老周把船系在码头边的木桩上，抬头看见云从西山那边压过来，镇上的人都在收晾着的鱼干，孩子们光脚跑过石板路。';
    for(const first of ['先关','先回']){
      const {page}=await begin(first+'后',['第一回　潮水',...Array.from({length:45},(_,i)=>`第${i+1}段，`+said.repeat(3+i%3)),...Array.from({length:150},(_,i)=>`「${i+1}，老周，${['来了','不急','再等等','灯还亮着'][i%4]}。」`),first].join('\n'),1000,760);
      await go(page,await part(page,.66));
      const start=await at(page);
      await who(page);await source(page);
      const back=async()=>{await page.click('#return-position');await page.waitForTimeout(900);};
      if(first==='先关'){await shut(page);await back();}else{await back();await shut(page);}
      await page.waitForTimeout(600);
      is(Math.abs(await at(page)-start)<4,`宽网页 1000：${first}小书童、点回到刚才，都在原处 ${start} → ${await at(page)}`);
      await page.close();
    }
  },
  async is=>{
    // PDF 开着小书童按书签，记的是让开以前的地方；重画的工夫关上，也回原处。
    const {page}=await begin('PDF 书签',tallPdf(2,1200,60),390,760,{phone:true,file:'合成的书签.pdf',mimeType:'application/pdf'});
    await page.waitForFunction(()=>document.querySelectorAll('.textLayer span').length>20);
    await page.locator('#tune').click();await page.locator('#panel .option-row',{hasText:'缩放'}).getByRole('button',{name:'200%'}).click();
    await page.locator('#panel').getByRole('button',{name:'关闭',exact:true}).click();await page.waitForTimeout(900);
    await go(page,300);
    const start=await at(page),low=async()=>{
      await page.evaluate(()=>{const s=[...document.querySelectorAll('.textLayer span')].filter(s=>{const b=s.getBoundingClientRect();return s.textContent.startsWith('Row')&&b.top>80&&b.bottom<innerHeight-120;}).at(-1),r=document.createRange();
        r.setStart(s.firstChild,0);r.setEnd(s.firstChild,5);const g=getSelection();g.removeAllRanges();g.addRange(r);s.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));});
      await page.locator('.pick-menu:not([hidden]) [data-act=ask]').click();await page.locator('.tutor:not([hidden])').waitFor();await page.waitForTimeout(600);
    };
    await hit(page);const plain=await spots(page);await hit(page);
    await low();is(await at(page)!==start,'PDF 书签：正文让开了');
    await hit(page);is(same(await spots(page),plain),`PDF 书签：记的是让开以前的地方 ${JSON.stringify([plain,await spots(page)])}`);
    await shut(page);
    for(const gap of [100,150,165,180,240]){
      await go(page,300);await low();
      await page.setViewportSize({width:390,height:480});await page.waitForTimeout(700);
      await page.setViewportSize({width:390,height:760});await page.waitForTimeout(gap);
      await page.evaluate(()=>document.querySelector('.tutor [aria-label="关闭小书童"]').click());await page.waitForTimeout(900);
      is(Math.abs(await at(page)-start)<4,`PDF：收起键盘 ${gap} 毫秒就关上，也回原处 ${await at(page)}`);
    }
    await page.close();
  },
  async is=>{
    // 开着往下读一段再问一句，关上后顶栏变高，最上面那行让出来，不盖住半行。
    const {page}=await begin('顶栏',long('顶栏',120),1100,760);
    for(const by of [640,665,690,700,715,740]){
      await go(page,await part(page,.3));
      await ask(page);await go(page,await at(page)+by);await ask(page);
      const word=await top(page);await shut(page);
      const seen=await page.evaluate(({line,word})=>{const r=document.createRange(),node=document.querySelectorAll('#text p')[line].firstChild;r.setStart(node,word);r.setEnd(node,word+1);
        const bar=document.querySelector('#reader>.reader-bar:first-child');return r.getClientRects()[0].top-(getComputedStyle(bar).opacity!=='0'?bar.getBoundingClientRect().bottom:0);},word);
      is(seen>-4,`宽网页 1100：往下读 ${by} 再问一句，关上后最上面那行没被盖住 ${Math.round(seen)}`);
    }
    await page.close();
  });
try{
  // 三个一起走，各说各的。
  const turns=cases.values();
  await Promise.all([0,1,2].map(async()=>{for(const run of turns){const said=[];try{await run((ok,what)=>said.push([ok,what]));}catch(error){said.push([false,String(error.message).split('\n').slice(0,3).join(' ')]);}said.forEach(([ok,what])=>show(ok,what));}}));
}finally{await browser.close();close();}
if(wrong.length){console.error(wrong.length+' 处没做到');process.exit(1);}
