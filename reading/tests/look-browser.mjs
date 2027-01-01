// node tests/look-browser.mjs [截图目录]  阅读页的版式：默认样子、章号方块、短书名、两条栏的收放、右边那列按钮、浮条、设置搬家。全是现编的书。
// CHROME_OLD=某个旧版 Chrome 的路径 时，用那个内核走同一遍。
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {settled,watchEdges} from './edges.mjs';

const dir=process.argv[2];
if(dir)mkdirSync(dir,{recursive:true});
const long='潮汐观察（豆瓣评分9.9，赶海人必读，附赠手绘地图）',number='一二三四五六';
const story=Array.from(number,(n,i)=>['第'+n+'章 '+['退潮','旧网','归港','灯塔','远行','来信'][i],
  ...Array.from({length:30},(_,k)=>'第'+(i+1)+'章第'+(k+1)+'段。老周把船拴好，坐在石阶上等天亮，手里的灯晃了一下，又稳住了。'+'潮水一寸一寸退到远处。'.repeat(k%4))]).flat().join('\n');

const store=(page,db,table,work)=>page.evaluate(async ({db,table,work})=>{
  const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith(db));
  const base=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);});
  const rows=base.transaction(table,work?'readwrite':'readonly').objectStore(table);
  const req=work?rows.put(work.value,work.key):table==='prefs'?rows.get('reader'):rows.getAll();
  const out=await new Promise((done,fail)=>{req.onsuccess=()=>done(req.result);req.onerror=()=>fail(req.error);});
  base.close();
  return out;
},{db,table,work});
/** 用真的触屏滚动：手指往上推 by<0，正文往下走。 */
async function swipe(page,touch,by){
  const {width,height}=page.viewportSize(),x=width/2,from=by<0?height*.75:height*.3,steps=Math.max(4,Math.ceil(Math.abs(by)/25));
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:from}]});
  for(let i=1;i<=steps;i++){await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:from+by*i/steps}]});await page.waitForTimeout(14);}
  await page.waitForTimeout(80);
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await page.waitForTimeout(450);
}
// 屏幕上第一段的位置。收起、展开、开关小书童前后拿来比。
const mark=page=>page.evaluate(()=>{
  const {top}=window.edges(),all=[...document.querySelectorAll('#text p')],line=all.find(p=>p.getBoundingClientRect().bottom>top+4);
  return {at:all.indexOf(line),y:line.getBoundingClientRect().top,scroll:document.querySelector('#viewport').scrollTop};
});
// 露在外面的第一个完整的字：第几段第几个字、离屏幕上边多远。排版宽窄变了，字会换到别的行，比段落准；顶栏会变矮，所以不从顶栏量起。
const word=(page,spot)=>page.evaluate(spot=>{
  const {top}=window.edges(),all=[...document.querySelectorAll('#text p')],range=document.createRange();
  const y=(at,k)=>{const n=all[at].firstChild;range.setStart(n,k);range.setEnd(n,k+1);return range.getClientRects()[0].top;};
  if(spot)return y(spot.at,spot.k);
  for(const [at,p] of all.entries())if(p.getBoundingClientRect().bottom>top)for(let k=0;k<p.textContent.length;k++)if(y(at,k)>=top-1)return {at,k,y:y(at,k)};
},spot);
const place=(page,at)=>page.evaluate(at=>document.querySelectorAll('#text p')[at].getBoundingClientRect().top,at);
const bars=page=>page.evaluate(()=>{
  const head=document.querySelector('#reader>.reader-bar').getBoundingClientRect(),foot=document.querySelector('.pager'),view=document.querySelector('#viewport').getBoundingClientRect();
  return {head:head.bottom>view.top+1,foot:getComputedStyle(foot).opacity!=='0'&&foot.getBoundingClientRect().top<view.bottom-1};
});
const pick=(page,word)=>page.evaluate(word=>{
  const node=[...document.querySelectorAll('#text p')].map(p=>p.firstChild).find(n=>n.data.includes(word)),range=document.createRange(),from=node.data.indexOf(word);
  node.parentElement.scrollIntoView({block:'center'});
  range.setStart(node,from);range.setEnd(node,from+word.length);
  getSelection().removeAllRanges();getSelection().addRange(range);
},word);

async function look(browser,width,height,mobile){
  const {origin,drive,close}=await startPreview();
  drive.file('look',long+' - 小舟.txt','书名：'+long+'\n作者：小舟\n'+story);
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile}),page=await context.newPage(),errors=[];
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(/Content Security Policy/.test(m.text()))errors.push(m.text());});
  await watchEdges(page);
  const touch=mobile&&await context.newCDPSession(page),shot=name=>dir&&page.screenshot({path:dir+'/'+width+'-'+name+'.png'});
  const open=page.locator('#books').getByRole('button',{name:'阅读《'+long+'》',exact:true}),title=name=>page.getByRole('heading',{name,exact:true});
  const settings=async work=>{await page.click('#tune');await work(page.locator('#panel'));await page.click('#close');};
  await page.goto(origin+'/reading/');

  // 书架和顶栏只显示短书名；按钮读出来的、页面里存的仍是完整的。
  assert.equal(await open.locator('strong').textContent(),'潮汐观察');
  await open.click();
  await title('第一章 退潮').waitFor();
  assert.equal(await page.locator('#current').textContent(),long);
  assert.match(await page.locator('#current').evaluate(n=>getComputedStyle(n,'::before').content),/^"潮汐观察"/);

  // 默认样子：白、黑体，电脑 21、手机 19；一行放整数个字；章号在方块里。
  const small=width<=620,wide=width>=1063,narrow=width<=860;
  const look=await page.evaluate(()=>{
    const box=s=>document.querySelector(s).getBoundingClientRect(),style=getComputedStyle(document.querySelector('#text p'));
    const line=box('#text p'),sheet=box('#text'),no=box('.chapter-no'),name=box('.chapter-name');
    return {theme:document.querySelector('.reading-surface').dataset.theme,size:parseFloat(style.fontSize),row:parseFloat(style.lineHeight),font:style.fontFamily,back:getComputedStyle(document.querySelector('#text')).backgroundColor,
      line:line.width,left:line.left-sheet.left,right:sheet.right-line.right,sheet:sheet.width,middle:(sheet.left+sheet.right)/2,no:[no.left-line.left,no.width/no.height,name.left-no.right>0],
      drawn:getComputedStyle(document.querySelector('.chapter-no'),'::before').content,all:document.querySelector('#text h1').textContent,whole:CSS.supports('width','round(down,10px,3px)'),room:document.querySelector('#viewport').scrollWidth<=document.querySelector('#viewport').clientWidth};
  });
  assert.equal(look.theme,'white');
  assert.equal(look.back,'rgb(255, 255, 255)');
  assert.deepEqual([look.size,look.row],small?[19,37]:[21,41]);
  assert.match(look.font,/^"Source Han Sans SC"/);
  assert.ok(look.room&&(!look.whole||look.line%look.size<.6)&&Math.abs(look.left-look.right)<1.1,JSON.stringify(look));
  assert.ok(look.line<=798.1&&look.left>=22&&(!small||look.left<=32),'左右边距 '+look.left);
  assert.ok(Math.abs(look.no[0])<.6&&Math.abs(look.no[1]-51/47)<.03&&look.no[2],'方块在最左，章名在右 '+look.no);
  assert.match(look.drawn,/^"一"/);
  assert.equal(look.all,'第一章 退潮');
  await shot('打开');

  // 左边放得下时按钮是一列圆的，放不下收进顶栏，最窄时「目录」在底栏。每个都在屏幕里，也都有名字。
  const tools=()=>page.evaluate(()=>[...document.querySelectorAll('#toc,#mark-spot,#reader-notes,#reader-tutor,#tune')].map(n=>{
    const r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return {id:n.id,x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),on:n.contains(hit),name:!!(n.getAttribute('aria-label')||n.textContent.trim())};
  }));
  const right=()=>page.locator('#text').evaluate(n=>n.getBoundingClientRect().right);
  const all=await tools();
  assert.ok(all.every(t=>t.on&&t.name&&t.w>=38&&t.h>=42),JSON.stringify(all));
  if(wide){
    const rail=all.filter(t=>t.id!=='reader-tutor'),cat=all.find(t=>t.id==='reader-tutor');
    assert.ok(rail.every(t=>t.x===rail[0].x&&t.x>=0&&t.w===t.h&&t.x+t.w<=look.middle-500),JSON.stringify(all));
    assert.deepEqual(rail.map(t=>t.y),rail.map(t=>t.y).sort((a,b)=>a-b));
    assert.ok(cat.x>=0&&cat.x+cat.w<=look.middle-500&&rail.every(t=>t.y>=cat.y+cat.h||t.y+t.h<=cat.y),JSON.stringify(all));
  }else assert.equal(await page.locator('#toc').evaluate(n=>!!n.closest('.pager')),narrow);

  // 键盘走得到每个按钮，走到时看得见。
  if(!mobile){
    await settled(page);
    await page.locator('#viewport').focus();
    const passed=new Set();
    for(let i=0;i<9;i++){
      await page.keyboard.press('Tab');
      await page.waitForTimeout(220);
      const at=await page.evaluate(()=>{
        const n=document.activeElement,r=n.getBoundingClientRect(),bar=n.closest('.reader-bar');
        return {id:n.id,seen:!bar||getComputedStyle(bar).opacity==='1'&&r.top>=0&&r.bottom<=innerHeight+1};
      });
      if(at.id)passed.add(at.id);
      assert.ok(at.seen,at.id+' 走到了却看不见');
    }
    assert.ok(passed.has('seek')&&passed.has('next'),[...passed].join());
    await page.locator('#viewport').focus();
    await page.keyboard.press('Shift+Tab');
    assert.ok(await page.evaluate(()=>!!document.activeElement.closest('#reader>.reader-bar:first-child,#recall')));
    await page.locator('#viewport').focus();
    // 键盘经过了章末的按钮，正文已经滚到底，回到章首再往下试。
    await page.locator('#viewport').evaluate(n=>{n.scrollTop=0;});
  }

  // 收起和露出时，正文一个像素都不动。
  if(mobile){
    assert.deepEqual(await bars(page),{head:true,foot:true});
    await swipe(page,touch,-420);
    assert.deepEqual(await bars(page),{head:false,foot:false},'往下读就收起');
    await shot('往下读');
    let before=await mark(page);
    await page.touchscreen.tap(width/2,height/2);
    await page.waitForTimeout(350);
    assert.deepEqual(await bars(page),{head:true,foot:true},'点一下中间出来');
    assert.deepEqual([await place(page,before.at),(await mark(page)).scroll],[before.y,before.scroll]);
    await page.touchscreen.tap(width/2,height/2);
    await page.waitForTimeout(350);
    assert.deepEqual(await bars(page),{head:false,foot:false},'再点收起');
    assert.equal(await place(page,before.at),before.y);
    await swipe(page,touch,70);
    assert.deepEqual(await bars(page),{head:true,foot:true},'往上滑一点就出来');
    // 滑动只带着正文走了手指那么远，栏出来没有另外推它。
    before=await mark(page);
    await swipe(page,touch,-200);
    assert.deepEqual(await bars(page),{head:false,foot:false});
    // 没人动手的滚动不收放：打开目录跳到一章，栏是露着的。
    await swipe(page,touch,70);
    await page.click('#toc');
    await page.locator('#panel .chapters button').nth(1).click();
    await title('第二章 旧网').waitFor();
    assert.deepEqual(await bars(page),{head:true,foot:true});
  }else{
    await page.mouse.move(width/2,height/2);
    await page.mouse.wheel(0,600);
    await page.waitForTimeout(700);
    if(narrow){
      assert.deepEqual(await bars(page),{head:false,foot:false},'小窗里往下读也收起');
      const before=await mark(page);
      await page.mouse.click(width/2,height/2);
      await page.waitForTimeout(700);
      assert.deepEqual(await bars(page),{head:true,foot:true});
      assert.deepEqual([await place(page,before.at),(await mark(page)).scroll],[before.y,before.scroll]);
      await page.mouse.dblclick(width/2,height/2);
      await page.waitForTimeout(700);
      assert.deepEqual(await bars(page),{head:true,foot:true},'双击是选词，不收放');
      await page.evaluate(()=>getSelection().removeAllRanges());
    }else{
      await settled(page);
      assert.deepEqual(await bars(page),{head:true,foot:false},'电脑上顶栏一直在，进度条平时隐去');
      const before=await mark(page);
      await page.mouse.move(width/2,height-20);
      await page.waitForTimeout(400);
      assert.deepEqual(await bars(page),{head:true,foot:true},'鼠标到了底部就出来');
      assert.deepEqual([await place(page,before.at),(await mark(page)).scroll],[before.y,before.scroll]);
      await page.mouse.move(width/2,height/2);
      await settled(page);
      if(wide){
        await page.locator('#tune').hover();
        await page.waitForTimeout(400);
        assert.deepEqual(await bars(page),{head:true,foot:false},'去点左边最下面的按钮，不叫出进度条');
        await page.mouse.move(width/2,height/2);
      }
      // 从正文往下拖着选字，拖到底部不冒出来挡着。
      await page.mouse.down();
      await page.mouse.move(width/2+30,height-15,{steps:6});
      await page.waitForTimeout(300);
      assert.deepEqual(await bars(page),{head:true,foot:false},'拖着选字时不出来');
      await page.mouse.up();
      await page.evaluate(()=>getSelection().removeAllRanges());
      await page.mouse.move(width/2,height/2);
    }
    await page.click('#next');
    await title('第二章 旧网').waitFor();
  }

  // 被底栏盖住的那一段不算读过；栏收起、真露出来以后才算。
  const readable=()=>page.evaluate(()=>{
    const {top,bottom}=window.edges(),all=[...document.querySelectorAll('#text p')];
    return {whole:all.findLastIndex(p=>p.getBoundingClientRect().bottom<=bottom+1),behind:all.findLastIndex(p=>p.getBoundingClientRect().bottom<=document.querySelector('#viewport').getBoundingClientRect().bottom+1),top};
  });
  const seen=async()=>{
    const rows=await store(page,'hdy-reading-','progress').catch(()=>null);
    const text=JSON.stringify(rows||[]);
    const last=[...text.matchAll(/"seen":"([^"]*)"/g)].map(m=>m[1]).join(';').split(';').find(p=>p.startsWith('1:'))||'';
    return last.slice(2).split(',').filter(Boolean).flatMap(p=>p.split('-').map(Number)).reduce((a,b)=>Math.max(a,b),-1);
  };
  // 机器忙时记得慢一点，等到记下为止，最多六秒。
  const reached=async to=>{for(let i=0;i<30&&await seen()<to;i++)await page.waitForTimeout(200);};
  if(narrow){
    await page.evaluate(()=>{
      // 让一整段正好躲在底栏后面。
      const view=document.querySelector('#viewport'),{bottom}=window.edges();
      view.scrollTop+=document.querySelectorAll('#text p')[4].getBoundingClientRect().bottom-bottom-24;
    });
    const {whole}=await readable();
    await reached(whole);
    // 记到了再多停一会儿，躲在底栏后面的那段还是不算。
    await page.waitForTimeout(1300);
    assert.equal(await seen(),whole,'底栏后面的不算');
    await page.evaluate(()=>{document.querySelector('#viewport').scrollTop+=1;});
    if(mobile)await page.touchscreen.tap(width/2,height/2);else await page.mouse.click(width/2,height/2);
    await page.waitForTimeout(2200);
    const now=await readable();
    assert.deepEqual(await bars(page),{head:false,foot:false});
    assert.ok(now.whole>whole,'收起后多露出来一段');
    await reached(now.whole);
    assert.equal(await seen(),now.whole,'露出来停够了就算');
    if(mobile)await page.touchscreen.tap(width/2,height/2);else await page.mouse.click(width/2,height/2);
    await page.waitForTimeout(700);
  }

  // 浮条：居中选词时优先放上方。电脑尖角正指选词，手机给系统菜单留地方。
  await pick(page,'第2章第9段');
  const menu=page.locator('.pick-menu:not([hidden])');
  await menu.waitFor();
  const tip=await page.evaluate(()=>{
    const bar=document.querySelector('.pick-menu'),b=bar.getBoundingClientRect(),r=getSelection().getRangeAt(0).getBoundingClientRect(),arrow=getComputedStyle(bar,'::after');
    return {tail:bar.dataset.tail,gap:r.top-b.bottom,below:b.top-r.bottom,off:Math.abs(b.left+parseFloat(arrow.left)-(r.left+r.width/2)),inside:b.left>=0&&b.right<=innerWidth,names:[...bar.children].map(n=>n.textContent),drawn:arrow.content!=='none'};
  });
  assert.deepEqual([...tip.names].sort(),['查词','问书童','复制','划线','写想法','摘抄','读到这里'].sort());
  assert.ok(tip.inside);
  assert.equal(await page.evaluate(()=>{
    return ['toast','recall'].every(id=>{
      const el=document.getElementById(id),was=el.hidden;
      el.hidden=false;
      const hidden=getComputedStyle(el).visibility==='hidden';
      el.hidden=was;
      return hidden;
    });
  }),true,'浮条出来时，上一次的提示和导读按钮都让开');
  if(mobile)assert.ok(tip.gap>=56&&!tip.drawn,JSON.stringify(tip));
  else assert.ok(tip.tail==='down'&&tip.drawn&&tip.gap>=7&&tip.gap<=20&&tip.off<2,JSON.stringify(tip));
  await shot('选字');
  if(mobile){
    // 两倍放大只缩小可视范围。不能压扁按钮，滑到末尾还能命中最后一项。
    const view=page.locator('#viewport'),top=await view.evaluate(v=>v.scrollTop);
    await view.evaluate(v=>{v.scrollTop+=getSelection().getRangeAt(0).getBoundingClientRect().top-135;});
    await touch.send('Emulation.setPageScaleFactor',{pageScaleFactor:2});
    await page.waitForFunction(()=>document.querySelector('.pick-menu:not([hidden])').offsetWidth<=visualViewport.width-15);
    assert.ok(await menu.evaluate(m=>{
      const fits=[...m.querySelectorAll('button')].every(b=>b.scrollWidth<=b.clientWidth);
      m.scrollLeft=m.scrollWidth;
      const last=m.lastElementChild,r=last.getBoundingClientRect();
      return fits&&m.scrollLeft>0&&last.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    }),'按钮文字完整，横滑到末项后能点');
    await touch.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
    await view.evaluate((v,y)=>{v.scrollTop=y;},top);
    await page.waitForFunction(()=>document.querySelector('.pick-menu:not([hidden])').scrollLeft===0);
  }
  // 存进笔记的章名和原来一样，一个字不少。
  await menu.locator('[data-act=mark]').click();
  await page.locator('#toast',{hasText:'已划线'}).waitFor();
  const [note]=await store(page,'hdy-companion-','notes');
  assert.deepEqual([note.source.title,note.source.chapterTitle,note.source.paragraph],[long,'第二章 旧网',8]);

  // 小书童打开时正文让出地方仍居中，眼前这个字不跳；关上回到原处，一个像素不差，右边不留空。
  if(!narrow)for(const part of [.2,.63,1]){
    // 停在章里不同的地方试，屏幕上边多半切在一段中间。
    await page.locator('#viewport').evaluate((v,part)=>{v.scrollTop=(v.scrollHeight-v.clientHeight)*part;},part);
    await page.waitForTimeout(200);
    await settled(page);
    const before=await mark(page),eye=await word(page),edge=await right();
    await page.click('#reader-tutor');
    await page.locator('.tutor:not([hidden])').waitFor();
    await page.waitForTimeout(300);
    const beside=await page.evaluate(()=>{const s=document.querySelector('#text').getBoundingClientRect(),t=document.querySelector('.tutor').getBoundingClientRect(),v=document.querySelector('#viewport').getBoundingClientRect();return {left:s.left-v.left,right:t.left-s.right,wide:s.width};});
    assert.ok(beside.right>=0&&Math.abs(beside.left-beside.right)<=10,'让位后仍居中 '+JSON.stringify(beside));
    const now=await word(page,eye);
    assert.ok(Math.abs(now-eye.y)<=1.5||part===1,'打开小书童，眼前这个字不跳 '+JSON.stringify({width,part,eye,now}));
    assert.ok((await tools()).every(t=>t.id==='reader-tutor'?!t.on:t.on),'书童移入回答栏，其余按钮仍可用');
    await page.locator('.tutor .awake-cat').waitFor();
    await shot('小书童');
    await page.locator('.tutor').getByRole('button',{name:'关闭小书童'}).click();
    await page.waitForTimeout(300);
    assert.equal(await right(),edge);
    assert.deepEqual([(await mark(page)).scroll,await word(page,eye)],[before.scroll,eye.y],'关上回到原处 '+part);
    await shot('电脑往下读');
  }else{
    // 小书童占着下半屏时，提示放在上面，不盖住回答和输入框。
    await page.click('#reader-tutor');
    await page.locator('.tutor:not([hidden])').waitFor();
    await page.evaluate(()=>{const toast=document.querySelector('#toast');toast.hidden=false;toast.textContent='已复制';});
    const [low,top]=await page.evaluate(()=>[document.querySelector('#toast').getBoundingClientRect().bottom,innerHeight-document.querySelector('.tutor').offsetHeight]);
    assert.ok(low<=top,'提示盖住了小书童 '+low+' '+top);
    await page.locator('.tutor').getByRole('button',{name:'关闭小书童'}).click();
    await page.evaluate(()=>{document.querySelector('#toast').hidden=true;});
  }

  // 开着小书童往下翻过再关：最上面那个字还露着，没被重新出来的顶栏压住。
  if(!narrow){
    await page.locator('#viewport').evaluate(v=>{v.scrollTop=(v.scrollHeight-v.clientHeight)*.3;});
    await page.click('#reader-tutor');
    await page.locator('.tutor:not([hidden])').waitFor();
    await page.mouse.move(200,height/2);
    await page.mouse.wheel(0,300);
    await page.waitForTimeout(500);
    const eye=await word(page);
    await page.locator('.tutor').getByRole('button',{name:'关闭小书童'}).click();
    await page.waitForTimeout(400);
    const now=await word(page,eye),top=await page.evaluate(()=>window.edges().top);
    assert.ok(now>=top-1.5&&(now-eye.y<=1.5||now<=top+12),'翻过再关，最上面的字还在 '+JSON.stringify({width,eye,now,top}));
  }

  // 选一句问书童再关上：那句在屏幕上的位置、滚到哪，都和问之前一样。正文变窄的宽度最容易差。
  if(!narrow){
    for(const words of ['第2章第5段','第2章第21段']){
      await pick(page,words);
      await page.waitForTimeout(250);
      await settled(page);
      const eye=await word(page),{scroll}=await mark(page);
      await page.locator('.pick-menu:not([hidden]) [data-act=ask]').click();
      await page.locator('.tutor:not([hidden])').getByRole('button',{name:'存笔记'}).waitFor();
      await page.waitForTimeout(300);
      await page.locator('.tutor').getByRole('button',{name:'关闭小书童'}).click();
      await page.waitForTimeout(300);
      assert.deepEqual([(await mark(page)).scroll,(await word(page,eye))],[scroll,eye.y],width+' 问完关上回到原处');
    }
  }

  // 选回默认就不再单独记；选过的记住，上一版认得的三项同时写成老样子。
  const choose=(name,row)=>settings(panel=>panel.locator('.option-row',{hasText:row}).getByRole('button',{name,exact:true}).click());
  await choose('28','字号');
  const big=await page.evaluate(()=>[parseFloat(getComputedStyle(document.querySelector('#text p')).fontSize),document.querySelector('.chapter-no').getBoundingClientRect().height]);
  assert.equal(big[0],28);
  assert.ok(big[1]>(small?48:60),'章号方块跟着字号变 '+big[1]);
  await choose('夜间','纸张');
  await choose('宋体','字体');
  assert.match(await page.locator('#text p').first().evaluate(n=>getComputedStyle(n).fontFamily),/^"Source Han Serif SC"/);
  await shot('夜间宋体');
  await page.locator('#toc').evaluate(n=>n.click());
  await page.locator('#panel').getByRole('tab',{name:/^划线/}).click();
  assert.match(await page.locator('.contents-quote').first().evaluate(n=>getComputedStyle(n).fontFamily),/^"Source Han Serif SC"/,'摘句跟着正文的字体');
  await page.click('#close');
  const saved=await store(page,'hdy-reading-','prefs');
  assert.deepEqual([saved.theme,saved.size,saved.line,saved.look],['night',28,undefined,{theme:'night',size:28,font:'serif'}]);
  await choose(/^默认/,'字号');
  await choose('白','纸张');
  await choose('黑体','字体');
  assert.deepEqual((await store(page,'hdy-reading-','prefs')).look,{theme:'white'},'点了白就记白，换皮肤也不变');
  await choose(/^自动/,'纸张');
  assert.equal(await page.locator('#text p').first().evaluate(n=>parseFloat(getComputedStyle(n).fontSize)),small?19:21);
  assert.deepEqual((await store(page,'hdy-reading-','prefs')).look,{});

  // 夜航皮肤：没选过底色的自动换夜间，换回来恢复；自己选过的不跟着变，白纸也留得住。
  const theme=()=>page.locator('.reading-surface').getAttribute('data-theme'),skin=async name=>{
    // 另一个标签页里换的皮肤，这边马上跟上。
    await page.evaluate(name=>{localStorage.setItem('haoduoyu.skin',name);dispatchEvent(new StorageEvent('storage',{key:'haoduoyu.skin',newValue:name,storageArea:localStorage}));},name);
    await page.waitForTimeout(80);
  };
  const still=await mark(page);
  await skin('night');
  assert.equal(await theme(),'night');
  assert.equal((await mark(page)).scroll,still.scroll,'换底色不挪位置');
  // 字、章名、小字在夜间纸上都看得清。
  const clear=await page.evaluate(()=>{
    const light=c=>{const [r,g,b]=c.match(/[\d.]+/g).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return .2126*r+.7152*g+.0722*b;};
    const paper=light(getComputedStyle(document.querySelector('#text')).backgroundColor);
    return ['#text p','#text h1','#text .kicker'].map(s=>document.querySelector(s)).filter(Boolean).map(n=>(light(getComputedStyle(n).color)+.05)/(paper+.05));
  });
  assert.ok(clear.every(n=>n>=4.5),'对比度 '+clear);
  await shot('夜航自动夜间');
  await skin('plain');
  assert.equal(await theme(),'white');
  await skin('night');
  await choose('白','纸张');
  assert.equal(await theme(),'white');
  await shot('夜航选白纸');
  await skin('sketch');await skin('night');
  assert.equal(await theme(),'white','自己选的白纸不跟着皮肤变');
  await choose('浅绿','纸张');
  await skin('journal');
  assert.equal(await theme(),'sage');
  await skin('night');
  await choose(/^自动/,'纸张');
  assert.equal(await theme(),'night');
  await skin('sketch');
  assert.equal(await theme(),'white');

  // 上一版留下的设置：没动过的换新默认，改过的留着。
  for(const [old,theme,size] of [[{theme:'paper',size:20,line:1.95},'white',small?19:21],[{theme:'sage',size:20,line:1.95},'sage',small?19:21],[{theme:'paper',size:24,line:1.95},'white',24]]){
    await store(page,'hdy-reading-','prefs',{key:'reader',value:{...old,zoom:100,script:'original',selectionHints:3}});
    await page.goto(origin+'/reading/');
    await open.click();
    await page.locator('#text h1').waitFor();
    assert.deepEqual(await page.evaluate(()=>[document.querySelector('.reading-surface').dataset.theme,parseFloat(getComputedStyle(document.querySelector('#text p')).fontSize)]),[theme,size]);
  }
  assert.deepEqual(errors,[]);
  await context.close();close();
  console.log('✓ '+width+' × '+height+' 版式、收放、浮条、设置都对');
}

const old=process.env.CHROME_OLD,browser=await chromium.launch(old?{executablePath:old,args:['--no-sandbox']}:{});
try{
  for(const size of [[1360,900],[1091,902],[900,800],[420,700],[390,844,true],[320,640,true]])if(!process.env.ONLY||process.env.ONLY.split(',').includes(String(size[0])))await look(browser,...size);
}finally{await browser.close();}
process.exit(0);
