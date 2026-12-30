// node tests/widget-browser.mjs  Windows 阅读小窗里的样子：两条栏叫出来要整条，没叫就不能闪；关掉小书童回到原处。先 node build.mjs。全是合成的。PART=1/2 只跑一半。
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

// 照抄 3.12.0 的 ReadingWidget.js：这份样式排在网站样式后面。data-reading-settled 准备好后一直在，data-reading-tools 只在工具露面时有。
const shell=`
#reader>.reader-bar{position:absolute!important;grid-area:auto!important;left:0;right:0;z-index:2;
  background:var(--bg);opacity:0;pointer-events:none;transition:opacity .14s}
#reader>.reader-bar:first-child{top:0}
#reader>.pager{bottom:0}
html[data-reading-tools] #reader>.reader-bar,#reader>.reader-bar:has(:focus-visible){opacity:1;pointer-events:auto}
#viewport,.tutor-body,#record-view{scrollbar-width:thin;scrollbar-color:#80808066 transparent}
#current{visibility:hidden!important}
#busy-label{display:none!important}
#text:not(.pdf)>.kicker{display:none!important}
@media(prefers-reduced-motion:reduce){#reader>.reader-bar{transition:none}}`;
const {origin,close}=await startPreview(),browser=await chromium.launch(),wrong=[];
const is=(ok,what)=>{console.log((ok?'✓ ':'✗ ')+what);if(!ok)wrong.push(what);};
const chapter=name=>[name,...Array.from({length:30},(_,i)=>`合成段落 ${i+1}。山路绕过竹林，溪水在石头间慢慢流过，远处有人推着小车往桥边走去。`)].join('\n');
const buffer=Buffer.from(['第一回　纸船出发','第二回　雨后小院','第三回　灯下'].map(chapter).join('\n'));
async function open(width,height,{widget=false,phone=false}={}){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:'no-preference',...(phone?{isMobile:true,hasTouch:true}:{})});
  page.setDefaultTimeout(15000);
  await page.goto(origin+'/reading/');
  await page.locator('#import:enabled').waitFor();
  await page.setInputFiles('#file',{name:'合成的书.txt',mimeType:'text/plain',buffer});
  await page.locator('#reader:not([hidden]) #text h1').waitFor();
  if(widget)await page.evaluate(css=>{
    const sheet=new CSSStyleSheet();sheet.replaceSync(css);document.adoptedStyleSheets.push(sheet);
    document.documentElement.setAttribute('data-reading-settled','');
  },shell);
  await page.evaluate(()=>{window.bar=n=>{
    const s=getComputedStyle(n),b=n.getBoundingClientRect(),clip=/^inset\(calc\(100% - ([\d.]+)px\)/.exec(s.clipPath);
    return {opacity:+s.opacity,shown:Math.max(0,Math.min(innerHeight,b.bottom)-Math.max(0,b.top,clip?b.bottom-clip[1]:0)),full:b.height};
  };});
  await page.waitForTimeout(4200); // 刚打开时进度条会多留几秒
  return page;
}
const bars=page=>page.evaluate(()=>['.reader-bar','.pager'].map(q=>bar(document.querySelector('#reader>'+q))));
const whole=b=>b.opacity>.98&&b.shown>=b.full-1,gone=b=>b.opacity<.02||b.shown<1;
const at=page=>page.locator('#viewport').evaluate(v=>v.scrollTop);
const wheel=async(page,by,times)=>{for(let i=0;i<times;i++){await page.mouse.wheel(0,by);await page.waitForTimeout(80);}await page.waitForTimeout(450);};
const folded=page=>page.waitForFunction(()=>document.querySelector('#reader').dataset.bars==='off');
const tools=(page,on)=>page.evaluate(on=>{document.documentElement.toggleAttribute('data-reading-tools',on);},on).then(()=>page.waitForTimeout(450));

async function pick(page){
  await page.evaluate(()=>{
    const p=[...document.querySelectorAll('#text p')].filter(p=>p.getClientRects()[0].top>90&&p.getBoundingClientRect().bottom<innerHeight-70).at(-1);
    const r=document.createRange(),s=getSelection();
    r.setStart(p.firstChild,8);r.setEnd(p.firstChild,10);s.removeAllRanges();s.addRange(r);
    p.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.locator('.pick-menu:not([hidden]) [data-act=ask]').click();
  await page.locator('.tutor:not([hidden])').waitFor();
  await page.waitForTimeout(400);
}
const shut=async page=>{await page.locator('.tutor').getByRole('button',{name:'关闭小书童'}).click();await page.waitForTimeout(400);};
async function ask(page,during=async()=>{}){
  await page.locator('#viewport').evaluate(v=>{v.scrollTop=600;});
  await page.waitForTimeout(500);
  const before=await at(page);
  await pick(page);
  await during();
  await page.waitForTimeout(200);
  const beside=await at(page);
  await shut(page);
  return {before,beside,after:await at(page)};
}
const cases=[];
for(const [width,height] of [[410,560],[990,660]])cases.push(async is=>{
  const page=await open(width,height,{widget:true});
  await page.mouse.move(width/2,height/2);
  await wheel(page,100,3);await folded(page);
  is((await bars(page)).every(gone),`小窗 ${width}：平时两条栏都看不见`);
  await tools(page,true);
  const now=await bars(page);
  is(now.every(whole),`小窗 ${width}：叫出来时两条栏都是整条 ${JSON.stringify(now)}`);
  await tools(page,false);
  await page.evaluate(()=>{
    window.flashes=[];window.frames=0;
    (function look(){if(!window.flashes)return;frames++;for(const n of document.querySelectorAll('#reader>.reader-bar')){const b=bar(n);if(b.opacity>.02&&b.shown>1)flashes.push([n.className,+b.opacity.toFixed(2),Math.round(b.shown)]);}requestAnimationFrame(look);})();
  });
  await wheel(page,-60,2);
  const seen=await page.evaluate(()=>{const f=flashes;window.flashes=null;return {frames,flashes:f};});
  is(seen.frames>15&&!seen.flashes.length,`小窗 ${width}：往上滑时一帧也没有闪出来 ${JSON.stringify(seen).slice(0,160)}`);
  await page.close();
});
for(const [name,width,height,how] of [['小窗 410',410,560,{widget:true}],['窄网页 410',410,560,{}],['手机 390',390,760,{phone:true}],['宽网页 1270',1270,660,{}]])cases.push(async is=>{
  const page=await open(width,height,how);
  const calm=await ask(page);
  is(calm.beside>calm.before&&calm.after===calm.before,`${name}：没翻动，关掉小书童回到提问前 ${JSON.stringify(calm)}`);
  const twice=await ask(page,()=>pick(page));
  is(twice.beside>twice.before&&twice.after===twice.before,`${name}：开着又问了一句、没翻动，关掉回到第一次提问前 ${JSON.stringify(twice)}`);
  // 章末最容易这样：往上翻几行，再翻到底，数值和刚打开时一样。宽网页按字对位，翻回来本来就是原处，不考。
  if(width<=860){
    const round=await ask(page,()=>page.locator('#viewport').evaluate(async v=>{
      const at=v.scrollTop,frame=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      v.scrollTop-=60;await frame();v.scrollTop=at;await frame();
    }));
    is(round.after===round.beside,`${name}：翻走又翻回来，也留在翻到的地方 ${JSON.stringify(round)}`);
  }
  // 宽网页关掉后按最上面那个字对位，数值会跟着换行变，这里只看没被拉回提问前。
  const moved=await ask(page,()=>page.locator('#viewport').evaluate(v=>{v.scrollTop+=40;}));
  is(width>860?moved.after!==moved.before:moved.after===moved.beside,`${name}：自己翻动过，留在翻到的地方 ${JSON.stringify(moved)}`);
  await page.close();
});
cases.push(async is=>{
  const page=await open(410,560);
  await page.mouse.move(205,280);
  is((await bars(page)).every(whole),'窄网页：刚打开两条栏都在');
  await wheel(page,100,3);await folded(page);
  is((await bars(page)).every(gone),'窄网页：往下读收起');
  await wheel(page,-60,2);
  is((await bars(page)).every(whole),'窄网页：往上滑照旧出来');
  await page.close();
});
// 夜航皮肤的字是浅的。小窗照纸的颜色画底，配浅色纸时栏、小书童、面板和摘抄页都要换成看得清的深字。
const faint=(page,within)=>page.evaluate(within=>{
  const pen=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
  const paint=(...colors)=>{pen.clearRect(0,0,1,1);for(const c of colors){pen.fillStyle=c;pen.fillRect(0,0,1,1);}return [...pen.getImageData(0,0,1,1).data];};
  const light=rgb=>{const [r,g,b]=rgb.map(v=>(v/=255)<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b;};
  const out=[];
  for(const box of document.querySelectorAll(within))for(const n of box.querySelectorAll('*')){
    const words=[...n.childNodes].filter(c=>c.nodeType===3).map(c=>c.data.trim()).join(''),icon=n.matches('svg');
    if(!words&&!icon||!n.checkVisibility({visibilityProperty:true})||n.closest('.sr-only,.book-cat,:disabled,option'))continue;
    const layers=[];
    for(let at=n;at;at=at.parentElement){const c=getComputedStyle(at).backgroundColor;layers.unshift(c);if(paint(c)[3]===255)break;}
    const back=paint('#fff',...layers),front=paint('#fff',...layers,getComputedStyle(n).color),[hi,lo]=[light(back.slice(0,3)),light(front.slice(0,3))].sort((a,b)=>b-a),ratio=(hi+.05)/(lo+.05);
    if(ratio<(icon?3:4.3))out.push([words.slice(0,8)||n.closest('button')?.id||'图标',+ratio.toFixed(2)]);
  }
  return {out,count:document.querySelectorAll(within).length};
},within);
cases.push(async is=>{
  const page=await open(990,660,{widget:true});
  await page.evaluate(()=>{document.documentElement.dataset.skin='night';});
  await tools(page,true);
  for(const paper of ['白','暖白','浅绿','夜间']){
    await page.click('#tune');
    await page.locator('#panel').getByRole('button',{name:paper,exact:true}).click();
    const sheet=await faint(page,'#panel');
    await page.click('#close');
    const top=await faint(page,'#reader>.reader-bar');
    await pick(page);
    const tutor=await faint(page,'.tutor');
    await shut(page);
    const wrong=[sheet,top,tutor].flatMap(x=>x.out);
    is(sheet.count===1&&top.count===2&&tutor.count===1&&!wrong.length,`小窗 夜航配${paper}：栏、小书童和设置的字都看得清 ${JSON.stringify(wrong)}`);
  }
  await page.close();
});
cases.push(async is=>{
  const page=await open(410,560,{widget:true});
  await page.mouse.move(205,280);
  await wheel(page,100,3);await folded(page);
  await tools(page,true);
  const [bar,cat]=await page.evaluate(()=>['#reader>.reader-bar','#reader-tutor'].map(q=>{const b=document.querySelector(q).getBoundingClientRect();return [Math.round(b.top),Math.round(b.bottom)];}));
  is(cat[0]>=bar[0]&&cat[1]<=bar[1],`小窗 410：叫出栏时小书童在栏里，不盖正文 ${JSON.stringify({bar,cat})}`);
  await page.close();
});
try{
  // 三个一起走，各说各的，按顺序印出来。
  const [part,of]=(process.env.PART||'1/1').split('/').map(Number),turns=cases.filter((_,i)=>i%of===part-1).values();
  await Promise.all([0,1,2].map(async()=>{for(const run of turns){const said=[];await run((ok,what)=>said.push([ok,what]));said.forEach(([ok,what])=>is(ok,what));}}));
}finally{await browser.close();close();}
if(wrong.length){console.error(wrong.length+' 处没做到');process.exit(1);}
