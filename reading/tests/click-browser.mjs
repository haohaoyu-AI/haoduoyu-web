// node build.mjs && node tests/click-browser.mjs  点一下正文不变色、不影响书签；选中一句才记那一句。鼠标和触屏各走一遍，书是现编的。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const lines=Array.from({length:40},(_,i)=>'第'+(i+1)+'段先说潮水退到了哪里。第'+(i+1)+'段再说船上的灯还亮着，老周坐在石阶上等天亮。');
const {origin,drive,tutor,close}=await startPreview();
for(const name of ['点一下','轻触'])drive.file('click'+name.length,name+' - 小舟.txt',['书名：'+name,'作者：小舟','第一章 退潮',...lines].join('\n'));
tutor.wait=300;tutor.first=60;
const browser=await chromium.launch(),errors=[];
const notes=page=>page.evaluate(async()=>{
  const {name}=(await indexedDB.databases()).find(d=>/notes?|companion/i.test(d.name));
  const base=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);}),out=[];
  for(const table of base.objectStoreNames){
    const req=base.transaction(table).objectStore(table).getAll();
    await new Promise(r=>{req.onsuccess=r;});
    out.push(...req.result.filter(n=>n?.source?.quote!==undefined));
  }
  base.close();
  return out.filter(n=>n.spot).filter(n=>n.source.title===document.querySelector('#current').textContent).map(n=>({quote:n.source.quote,precise:!!n.precise}));
});
async function walk(touch){
  const context=await browser.newContext({viewport:touch?{width:390,height:844}:{width:1440,height:900},isMobile:touch,hasTouch:touch}),page=await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/reading/');
  await page.getByRole('button',{name:touch?'阅读《轻触》':'阅读《点一下》',exact:true}).click();
  await page.locator('#text p').first().waitFor();
  await page.waitForTimeout(400);
  // 每一帧都看一眼，闪一下也算变了色。
  await page.evaluate(()=>{
    window.tinted=[];
    (function look(){for(const [name,layer] of CSS.highlights)if(layer.size)window.tinted.push(name);requestAnimationFrame(look);})();
  });
  const point=index=>page.locator('#text p').nth(index).evaluate(el=>{
    const range=document.createRange();range.setStart(el.firstChild,14);range.setEnd(el.firstChild,15);
    const {x,y,width,height}=range.getBoundingClientRect();return {x:x+width/2,y:y+height/2};
  });
  const tap=async index=>{const {x,y}=await point(index);if(touch)await page.touchscreen.tap(x,y);else await page.mouse.click(x,y);};
  const pressed=()=>page.locator('#mark-spot').getAttribute('aria-pressed');
  await tap(3);
  await page.waitForTimeout(1300);
  assert.deepEqual(await page.evaluate(()=>window.tinted),[],'点一下正文，纸面上没有任何颜色变化');
  assert.equal(await page.evaluate(()=>String(getSelection())),'','也没有选中字');
  assert.equal(await page.locator('.pick-menu:not([hidden])').count(),0);
  if(touch&&await page.locator('#reader').getAttribute('data-bars')==='off')await tap(3);
  // 没选字：记这一屏，不是刚点过的那句。
  await page.click('#mark-spot');
  await page.getByText('已加书签',{exact:true}).waitFor();
  const [screen]=await notes(page);
  assert.equal(screen.precise,false);
  assert.match(screen.quote,/^第1段先说/,'记的是这一屏的开头');
  await page.click('#mark-spot');
  await page.getByText('已取消书签',{exact:true}).waitFor();
  assert.equal(await pressed(),'false');
  // 小书童仍知道刚点的是哪一段。
  await tap(3);
  await page.waitForTimeout(400);
  if(touch&&await page.locator('#reader').getAttribute('data-bars')==='off'){await page.mouse.wheel(0,-1);await page.evaluate(()=>{document.querySelector('#reader').dataset.bars='on';});}
  await page.click('#reader-tutor');
  await page.locator('.tutor-quote').getByText('第一章 退潮').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.tinted),[],"打开小书童也不涂色");
  const requests=tutor.asked.length;
  const input=page.getByLabel('接着问',{exact:true});
  await input.fill('这一段是什么意思？');
  await input.press('Enter');
  for(let i=0;i<60&&tutor.asked.length===requests;i++)await page.waitForTimeout(100);
  assert.ok(tutor.asked.slice(requests).some(r=>r.body.quote?.includes('第4段')));
  console.log('第4段已进入追问请求');
  await page.getByRole('button',{name:'关闭小书童'}).click();
  // 双击选词、选中一句，照旧出菜单。
  if(!touch){
    const {x,y}=await point(5);
    await page.mouse.dblclick(x,y);
    await page.locator('.pick-menu:not([hidden])').waitFor();
    assert.ok(await page.evaluate(()=>String(getSelection()).trim().length)>0);
    await page.keyboard.press('Escape');
    // 真的按住拖一段。
    const box=await page.locator('#text p').nth(5).evaluate(el=>{const r=document.createRange(),at=i=>{r.setStart(el.firstChild,i);r.setEnd(el.firstChild,i+1);const b=r.getBoundingClientRect();return {x:b.x,y:b.y+b.height/2};};return [at(0),at(8)];});
    await page.mouse.move(box[0].x+1,box[0].y);await page.mouse.down();await page.mouse.move(box[1].x,box[1].y,{steps:6});await page.mouse.up();
  }else{
    const sixth=page.locator('#text p').nth(5);
    await sixth.evaluate(p=>p.scrollIntoView({block:'center'}));
    await page.waitForTimeout(700);
    await sixth.evaluate(el=>getSelection().setBaseAndExtent(el.firstChild,0,el.firstChild,8));
  }
  await page.locator('.pick-menu:not([hidden])').waitFor();
  const chosen=await page.evaluate(()=>String(getSelection()));
  assert.match(chosen,/^第6段/);
  await page.locator('.pick-menu').getByText('读到这里',{exact:true}).click();
  await page.getByText(/^已记住这句话/).waitFor();
  const saved=(await notes(page)).find(n=>n.precise);
  assert.equal(saved.quote,chosen,'选中了才记那一句');
  assert.equal(await pressed(),'true');
  const pin=()=>page.evaluate(()=>[...CSS.highlights.get('hdy-pin')||[]].map(range=>range.toString()).join(''));
  await page.waitForTimeout(3100);
  assert.equal(await pin(),chosen,'高亮保留到本人点击');
  await page.locator('#back').click();
  await page.getByRole('button',{name:touch?'阅读《轻触》':'阅读《点一下》',exact:true}).click();
  await page.waitForFunction(()=>CSS.highlights.get('hdy-pin')?.size);
  assert.equal(await pin(),chosen,'再次进书仍有标记');
  await page.locator('#text p').nth(6).click();
  assert.equal(await pin(),'');
  assert.equal((await notes(page)).find(n=>n.precise).quote,chosen,'收起高亮保留书签');
  await page.locator('#toc').click();
  const panel=page.locator('#panel');
  await panel.getByRole('tab',{name:/^书签/}).click();
  await panel.getByText('读到这里',{exact:true}).first().click();
  await page.waitForFunction(()=>CSS.highlights.get('hdy-pin')?.size);
  await page.locator('#toc').click();
  await panel.getByRole('tab',{name:/^书签/}).click();
  await panel.getByRole('button',{name:'取消书签',exact:true}).first().click();
  await page.waitForFunction(()=>!CSS.highlights.get('hdy-pin')?.size);
  assert.equal(await pin(),'','从目录取消书签后高亮也要消失');
  await context.close();
  console.log('✓ '+(touch?'触屏':'鼠标')+'：单击不变色，书签没选字记这一屏、选中才记那句');
}
try{
  await walk(false);
  await walk(true);
  assert.deepEqual(errors,[]);
}finally{await browser.close();close();}
