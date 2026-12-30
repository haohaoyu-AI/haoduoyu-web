// node build.mjs && node tests/timer-browser.mjs [输出目录]  阅读页的定时：开始、停、继续、结束、到点，刷新、断网、休眠、别处动过、两页一起。时间由测试拨。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const out=process.argv[2];
if(out)await mkdir(out,{recursive:true});
const browser=await chromium.launch(),errors=[];
async function room(width,height,mobile){
  const preview=await startPreview(),{origin,drive,focus}=preview;
  drive.file('clock','看表 - 小舟.txt',['书名：看表','作者：小舟','第一章 开始',...Array.from({length:60},(_,i)=>'第'+(i+1)+'段说时间慢慢走，读书的人没有抬头。')].join('\n'));
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce'});
  // 同一个浏览器里的几页共用这一只钟。
  await context.clock.install();
  // 手机上用手指点。鼠标停在底栏上时，栏本来就不收。
  const hit=target=>mobile?target.tap():target.click();
  const enter=async()=>{
    const page=await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/reading/');
    await read(page);
    return page;
  };
  const read=async page=>{
    // 刷新以后可能自己就回到书里，那就不用再点。
    const book=page.getByRole('button',{name:'阅读《看表》',exact:true}),line=page.locator('#text p').first();
    await book.or(line).first().waitFor();
    if(await book.isVisible())await (mobile?book.tap({timeout:1500}):book.click({timeout:1500})).catch(()=>{});
    await line.waitFor();
    await page.clock.runFor(200);
  };
  const pages=[],node=page=>page.locator('#timer'),state=page=>node(page).getAttribute('data-state');
  // 网站和页面一起往前走。jump 是休眠：中间一下没动，醒来才发现过了很久。
  const pass=async(ms,jump)=>{focus.skew+=ms;await context.clock[jump?'fastForward':'runFor'](ms);await pages[0].waitForTimeout(60);};
  const until=async(page,want)=>{for(let n=0;n<60&&await state(page)!==want;n++)await page.waitForTimeout(30);assert.equal(await state(page),want);};
  const pick=async(page,name)=>{await hit(node(page));await hit(page.locator('.timer-lengths').getByRole('button',{name,exact:true}));};
  return {...preview,context,enter,read,pages,node,state,pass,until,pick,hit,shot:async(page,name)=>out&&page.screenshot({path:out+'/'+width+'-'+name+'.png'}),
    async end(){await context.close();preview.close();}};
}
async function whole(width,height,mobile){
  const r=await room(width,height,mobile),{focus,node,state,pass,until,pick,hit}=r,page=await r.enter();
  r.pages.push(page);
  await until(page,'idle');
  // 每个按钮都点得到，互不压着。
  const boxes=await page.locator('#reader .control:visible').evaluateAll(all=>all.map(n=>{const b=n.getBoundingClientRect(),hit=n.getRootNode().elementFromPoint(b.left+b.width/2,b.top+b.height/2);
    return {id:n.id||n.className,l:b.left,r:b.right,t:b.top,b:b.bottom,on:n.contains(hit)};}));
  assert.ok(boxes.some(b=>b.id==='timer'));
  for(const a of boxes){
    assert.ok(a.on&&a.l>=0&&a.r<=width+.5&&a.t>=0&&a.b<=height,JSON.stringify(a));
    for(const b of boxes)if(a!==b)assert.ok(a.r<=b.l+.5||b.r<=a.l+.5||a.b<=b.t+.5||b.b<=a.t+.5,a.id+' 压着 '+b.id);
  }
  await r.shot(page,'没开');
  await page.locator('#viewport').evaluate(v=>{v.scrollTop=300;});
  await page.clock.runFor(1200);
  const top=()=>page.locator('#viewport').evaluate(v=>v.scrollTop),before=await top();
  await hit(node(page));
  assert.deepEqual(await page.locator('.timer-lengths button').allTextContents(),['15 分钟','25 分钟','45 分钟','60 分钟','90 分钟','不限时']);
  await r.shot(page,'选时长');
  await page.locator('.timer-lengths').getByRole('button',{name:'25 分钟',exact:true}).evaluate(b=>{b.click();b.click();});
  await until(page,'running');
  assert.equal(await page.locator('#panel').evaluate(n=>n.open),false,'选好就回到正文');
  assert.equal(focus.all.length,1,'连点两下只开一个');
  assert.deepEqual([focus.all[0].planned_seconds,focus.log.find(x=>x.method==='POST').csrf],[1500,true]);
  assert.equal(await node(page).textContent(),'25');
  assert.equal(await top(),before,'正文没动');
  // 平时不问网站，自己往下走。
  const asked=focus.log.length;
  await pass(61_000);
  assert.equal(await node(page).textContent(),'24');
  await pass(540_000);
  assert.equal(await node(page).textContent(),'15');
  assert.match(await node(page).getAttribute('aria-label'),/还剩 15 分钟/);
  assert.equal(focus.log.length,asked,'读十分钟一次都没问');
  await r.shot(page,'走着');
  // 停、继续。
  await hit(node(page));
  assert.match(await page.locator('.timer-clock').textContent(),/^14:5\d$/);
  await r.shot(page,'面板');
  await hit(page.getByRole('button',{name:'暂停',exact:true}));
  await until(page,'paused');
  const stopped=await page.locator('.timer-clock').textContent();
  await pass(300_000);
  assert.equal(await page.locator('.timer-clock').textContent(),stopped);
  await r.shot(page,'停着');
  await hit(page.getByRole('button',{name:'继续',exact:true}));
  await until(page,'running');
  await hit(page.locator('#close'));
  await pass(60_000);
  assert.equal(await node(page).textContent(),'14');
  // 刷新时网站正好没回应，用本机记着的接着走；刷新花掉的时间也算。
  focus.status=503;
  await page.reload();
  await r.read(page);
  await until(page,'running');
  assert.equal(await node(page).textContent(),'14');
  focus.status=0;
  // 别处停了、又在别处结束了：回到这一页就对上，不出声。
  focus.act('pause');
  await page.clock.runFor(6000);focus.skew+=6000;
  await page.evaluate(()=>dispatchEvent(new Event('focus')));
  await until(page,'paused');
  focus.act('finish');
  await page.clock.runFor(6000);focus.skew+=6000;
  await page.evaluate(()=>dispatchEvent(new Event('focus')));
  await until(page,'idle');
  assert.equal(await page.locator('#toast').isVisible(),false);
  // 到点：手机上收着的栏露出来，按钮写「到点」。正文上不弹东西，也不挪位置。
  await pick(page,'15 分钟');
  await until(page,'running');
  // 机器忙时滚动的消息会晚到，没收起来就再滚一下。
  for(let n=0;n<6;n++){
    await page.locator('#viewport').evaluate(v=>{v.dispatchEvent(new WheelEvent('wheel'));v.scrollTop+=200;});
    await page.waitForTimeout(80);
    if(await page.locator('#reader').getAttribute('data-bars')==='off')break;
  }
  await page.clock.runFor(100);
  if(mobile)assert.equal(await page.locator('#reader').getAttribute('data-bars'),'off');
  const here=await top();
  await pass(900_500);
  await until(page,'over');
  assert.equal(await node(page).textContent(),'到点');
  assert.equal(await top(),here);
  assert.equal(await page.locator('#toast').isVisible(),false);
  assert.equal(await page.locator('#panel').evaluate(n=>n.open),false);
  assert.match(await page.locator('#timer-news').textContent(),/读了 15 分钟/);
  if(mobile)assert.equal(await page.locator('#reader').getAttribute('data-bars'),'on');
  assert.deepEqual([focus.all.length,focus.all[1].status],[2,'finished']);
  assert.equal(focus.log.filter(x=>x.path.endsWith('finish')).length,1);
  await r.shot(page,'到点');
  await hit(node(page));
  assert.match(await page.locator('.timer-said').textContent(),/刚才读了 15 分钟/);
  await until(page,'idle');
  // 不限时：往上数，随时能关。
  await hit(page.locator('.timer-lengths').getByRole('button',{name:'不限时',exact:true}));
  await until(page,'running');
  await pass(180_500);
  assert.equal(await node(page).textContent(),'3');
  await hit(node(page));
  await hit(page.getByRole('button',{name:'结束',exact:true}));
  await until(page,'idle');
  assert.match(await page.locator('.timer-said').textContent(),/这次 3 分钟/);
  await r.end();
  console.log('✓ '+width+' 定时：开始、停、继续、刷新、别处动过、到点、结束');
}
async function odd(){
  const r=await room(1440,900,false),{focus,node,pass,until,pick,context}=r;
  const one=await r.enter();
  r.pages.push(one);
  // 别处先开了一个，这边还不知道就点开始：用那一个，不多开。
  focus.start({planned_minutes:45,todo_text:'写周报'});
  await pick(one,'15 分钟');
  await until(one,'running');
  assert.match(await one.locator('.timer-said').textContent(),/就用它/);
  assert.equal(await one.locator('.timer-todo').textContent(),'写周报');
  assert.equal(await one.evaluate(()=>JSON.stringify(localStorage).includes('写周报')),false,'待办的字不留在本机');
  assert.equal(focus.all.length,1);
  await one.click('#close');
  // 合上电脑两小时。醒来只记四十五分钟，早过了点就不再说「到点」。
  await pass(2*3600_000,true);
  await until(one,'idle');
  assert.deepEqual([focus.all[0].status,await one.locator('#timer-news').textContent()],['finished','']);
  // 两页一起到点：只有一条，两边都说。
  await pick(one,'15 分钟');
  await until(one,'running');
  const two=await r.enter();
  r.pages.push(two);
  await until(two,'running');
  await pass(901_000);
  await until(one,'over');await until(two,'over');
  assert.deepEqual([focus.all.length,focus.all[1].version],[2,2]);
  await two.close();r.pages.pop();
  // 断网时到点：照样说，连上以后补着收尾，只收一次。
  await pick(one,'15 分钟');
  await until(one,'running');
  await context.setOffline(true);
  await pass(601_000);
  assert.equal(await node(one).textContent(),'5');
  await node(one).click();
  await one.getByRole('button',{name:'暂停',exact:true}).click();
  assert.match(await one.locator('.timer-said').textContent(),/没有网/);
  await one.click('#close');
  await pass(301_000);
  await until(one,'over');
  assert.equal(focus.all[2].status,'running');
  await context.setOffline(false);
  await pass(1000);
  for(let n=0;n<40&&focus.all[2].status!=='finished';n++)await one.waitForTimeout(50);
  assert.equal(focus.all[2].status,'finished');
  assert.equal(focus.log.filter(x=>x.path.includes(focus.all[2].id)&&x.path.endsWith('finish')).length,1);
  // 收尾没成：一分钟里不再试，不刷屏。
  await pick(one,'15 分钟');
  await until(one,'running');
  focus.status=503;
  await pass(900_500);
  await pass(30_000);
  const tried=()=>focus.log.filter(x=>x.path.endsWith('finish')&&x.path.includes(focus.all[3].id)).length;
  assert.equal(tried(),1);
  focus.status=0;
  await pass(40_000);
  await until(one,'over');
  assert.deepEqual([tried(),focus.all[3].status],[2,'finished']);
  // 用不了的登录：不摆按钮。
  focus.status=403;
  await one.reload();
  await r.read(one);
  await one.waitForTimeout(150);
  assert.equal(await node(one).isVisible(),false);
  await r.end();
  console.log('✓ 定时：别处先开、休眠、两页一起到点、断网、收尾没成、没权限');
}
const only=process.env.ONLY,sizes=[[1440,900,false],[390,844,true],[320,560,true]];
try{
  await Promise.all(sizes.filter(s=>!only||only===String(s[0])).map(s=>whole(...s)));
  if(!only||only==='odd')await odd();
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
