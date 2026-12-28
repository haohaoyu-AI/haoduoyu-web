// node tests/helpers-browser.mjs [截图目录]  小书童第二批：上次读到哪、人物和地名、旧划线、按住说话。全是现编的数据。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {readThrough} from './known-browser.mjs';

const dir=process.argv[2]||'artifacts/helpers';
await mkdir(dir,{recursive:true});
const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
async function walk(width,height,mobile){
  const {origin,tutor,speech,close}=await startPreview();
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,permissions:['microphone']});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>errors.push(e.message));
  let n=0;
  const shot=async name=>{
    await page.waitForTimeout(180);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'横向溢出 '+name);
    await page.screenshot({path:dir+'/'+width+'-'+String(++n).padStart(2,'0')+'-'+name+'.png'});
  };
  const box=page.locator('.tutor:not([hidden])'),memory=page.locator('#memory');
  const pick=(word,at=0)=>page.evaluate(({word,at})=>{
    const node=[...document.querySelectorAll('#text p')].map(p=>p.firstChild).filter(n=>n?.data?.includes(word))[at],range=document.createRange(),from=node.data.indexOf(word);
    range.setStart(node,from);range.setEnd(node,from+word.length);
    node.parentElement.scrollIntoView({block:'center'});
    getSelection().removeAllRanges();getSelection().addRange(range);
  },{word,at});
  const act=name=>page.locator('.pick-menu:not([hidden]) [data-act='+name+']').click();
  const answered=()=>box.getByRole('button',{name:'存进摘抄'}).last().waitFor();

  // 旧划线：打开就有一条，不问 AI；能换、能关、能再打开，重开页面还记得。
  await page.goto(origin+'/reading/');
  await memory.locator('q').waitFor();
  const seen=new Set([await memory.locator('q').innerText()]);
  await shot('旧划线');
  for(let i=0;i<4;i++){await memory.getByRole('button',{name:'换一条'}).click();seen.add(await memory.locator('q').innerText());}
  assert.equal(seen.size,5,'五条划线都轮到');
  const kept=await memory.locator('q').innerText();
  await page.reload();
  await memory.locator('q').waitFor();
  assert.equal(await memory.locator('q').innerText(),kept,'同一天不变');
  await memory.getByRole('button',{name:'关掉'}).click();
  await memory.waitFor({state:'hidden'});
  await page.reload();
  await page.locator('#memory-on').waitFor();
  assert.ok(!await memory.isVisible());
  await page.locator('#memory-on').click();
  await memory.locator('q').waitFor();
  for(let i=0;i<5&&!/慢一点/.test(await memory.locator('q').innerText());i++)await memory.getByRole('button',{name:'换一条'}).click();
  await memory.locator('.memory-line').click();
  await page.locator('[data-located]').getByText(/慢一点，海不会跑/).waitFor();
  assert.equal(tutor.asked.length,0,'到这里没有问过 AI');
  await page.getByRole('button',{name:'从这里继续读'}).click();

  // 人物和地名：只列读过的部分，能点回去；读过的部分没有就直说。
  await page.click('#toc');
  await page.locator('#panel').getByText('第一章 退潮').click();
  await page.getByRole('heading',{name:'第一章 退潮'}).waitFor();
  await readThrough(page);
  await page.click('#toc');
  await page.locator('#panel').getByText('第三章 旧网').click();
  await page.getByRole('heading',{name:'第三章 旧网'}).waitFor();
  await pick('老周');
  await act('word');
  await answered();
  await box.getByRole('button',{name:'这是谁 / 哪里'}).click();
  await box.locator('.spot').first().waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.tutor .answer-tools button').length>=6);
  const who=tutor.asked.at(-1).body;
  assert.match(who.question,/「老周」/);
  assert.match(who.question,/不剧透/);
  assert.ok(who.quote.length<2500);
  assert.doesNotMatch(who.quote,/第四章|第五章|第六章/,'后面的章节不发出去');
  assert.ok(await box.locator('.spot').count()<=8);
  await shot('这是谁');
  await box.locator('.spot').first().click();
  await page.getByRole('heading',{name:'第一章 退潮'}).waitFor();
  await page.locator('[data-located]').getByText(/老周/).waitFor();
  await page.getByRole('button',{name:'回到刚才读到的地方'}).click();
  await page.getByRole('heading',{name:'第三章 旧网'}).waitFor();
  if(await box.count())await box.getByRole('button',{name:'关闭小书童'}).click();
  if(await page.getByRole('button',{name:'从这里继续读'}).isVisible())await page.getByRole('button',{name:'从这里继续读'}).click();

  // 书里的「小书童」：不自动问，点了才说上次读到哪，只带读过的。
  const before=tutor.asked.length;
  await page.click('#reader-tutor');
  await box.getByRole('button',{name:'上次读到哪'}).waitFor();
  await page.waitForTimeout(300);
  assert.equal(tutor.asked.length,before,'打开不自动提问');
  await shot('书里的小书童');
  await box.getByRole('button',{name:'上次读到哪'}).click();
  await answered();
  const recap=tutor.asked.at(-1).body;
  assert.ok(recap.quote.length<=6200&&recap.quote.length>200);
  assert.doesNotMatch(recap.quote,/第四章|第五章/);
  await shot('上次读到哪');
  await page.click('#reader-tutor');
  await box.waitFor({state:'hidden'});

  // 按住说话：松开才转，原话接在已写的后面；没转成能再试，不用重说。
  await pick('孩子们在堤上');
  await act('think');
  const thought=page.getByLabel('我的想法'),hold=page.locator('.speak-hold');
  await thought.fill('先打了几个字。');
  const press=async ms=>{
    await hold.scrollIntoViewIfNeeded();
    const b=await hold.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();
    await page.locator('.speak-hold[data-on]').waitFor();
    if(ms>1000)await shot('正在听');
    await page.waitForTimeout(ms);await page.mouse.up();
  };
  await press(200);
  await page.getByText('按住不放，说完再松开').waitFor();
  assert.equal(speech.heard.length,0,'碰一下不上传');
  speech.fail=1;
  await press(1300);
  await page.getByText('转写服务暂时忙').waitFor();
  assert.equal(await thought.inputValue(),'先打了几个字。');
  await page.locator('.speak').getByRole('button',{name:'再试一次'}).click();
  await page.waitForFunction(()=>document.querySelector('.companion textarea, dialog.companion textarea')&&[...document.querySelectorAll('dialog.companion textarea')].some(t=>t.value.includes('嘴上说的')));
  assert.equal(await thought.inputValue(),'先打了几个字。\n这是嘴上说的一句。');
  assert.equal(speech.heard.length,2);
  assert.ok(speech.heard.every(h=>h.size>500&&h.csrf&&/^audio\//.test(h.type)&&h.length>1000&&h.length<=55000));
  assert.equal(speech.heard[0].size,speech.heard[1].size,'再试用的是同一段');
  await shot('说完的想法');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await page.locator('#toast').getByText('已记下').waitFor();

  // 隔两天再打开，有一行小字；点了才问，翻页就收起。
  await page.waitForTimeout(950);
  await page.click('#back');
  await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+3*86400000;});
  await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await page.locator('#recall').waitFor();
  const asked=tutor.asked.length;
  await shot('隔两天再打开');
  assert.equal(tutor.asked.length,asked);
  await page.click('#recall');
  await answered();
  assert.ok(!await page.locator('#recall').isVisible());
  assert.deepEqual(errors,[]);
  await context.close();
  close();
  console.log('✓ '+width+' × '+height+' 第二批走通，'+n+' 张截图');
}
try{for(const size of [[1360,900,false],[390,844,true],[320,560,true]])if(!process.env.ONLY||process.env.ONLY===String(size[0]))await walk(...size);}
finally{await browser.close();}
process.exit(0);
