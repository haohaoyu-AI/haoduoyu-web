// node tests/helpers-browser.mjs [截图目录]  小书童的九样：上次读到哪、人物和地名、旧划线、按住说话、开书导读、章末聊两句、一页总结、别处划过的、送进素材。全是现编的数据。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {readThrough} from './known-browser.mjs';

const dir=process.argv[2]||'artifacts/helpers';
await mkdir(dir,{recursive:true});
const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
async function walk(width,height,mobile){
  const {origin,tutor,speech,entries,close}=await startPreview();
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
  const answered=()=>box.getByRole('button',{name:'存笔记'}).last().waitFor();

  // 旧划线：打开就有一条，不问 AI；能换、能关、能再打开，重开页面还记得。
  await page.goto(origin+'/reading/');
  await memory.locator('q').waitFor();
  const seen=new Set([await memory.locator('q').innerText()]);
  await shot('旧划线');
  const another=async()=>{
    const previous=await memory.locator('q').innerText();
    await memory.getByRole('button',{name:'换一条'}).click();
    await page.waitForFunction(text=>document.querySelector('#memory q')?.innerText!==text,previous);
  };
  for(let i=0;i<4;i++){await another();seen.add(await memory.locator('q').innerText());}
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
  for(let i=0;i<5&&!/慢一点/.test(await memory.locator('q').innerText());i++)await another();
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
  await page.waitForFunction(()=>[...document.querySelectorAll('.tutor .answer-tools button')].filter(b=>b.textContent==='存笔记').length>=2);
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
  await box.getByRole('button',{name:'关闭小书童'}).click();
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
  await box.getByRole('button',{name:'关闭小书童'}).click();

  // 章末聊两句：先问，再由本人说；原话先存好，整理出来的分开放回同一条。
  await page.click('#toc');
  await page.locator('#panel').getByText('第四章 来信').click();
  await page.getByRole('heading',{name:'第四章 来信'}).waitFor();
  await readThrough(page);
  await page.click('#reader-tutor');
  await box.getByRole('button',{name:'读完聊两句'}).click();
  await box.getByRole('button',{name:'说说我的想法'}).waitFor();
  const talk=tutor.asked.at(-1).body;
  assert.doesNotMatch(talk.quote,/第五章/);
  await shot('读完聊两句');
  await box.getByRole('button',{name:'说说我的想法'}).click();
  await page.getByText(/^小书童问 · /).waitFor();
  await thought.fill('嗯就是觉得老周那个慢，其实是稳。');
  await shot('回答');
  await page.getByRole('button',{name:'保存，再整理成读后感'}).click();
  await box.getByText('已放进这条笔记，标明是 AI 写的').waitFor();
  assert.match(tutor.asked.at(-1).body.quote,/嗯就是觉得老周那个慢，其实是稳。/);
  await box.locator('.own-words').getByText('嗯就是觉得老周那个慢，其实是稳。').waitFor();
  await shot('读后感');
  await box.getByRole('button',{name:'关闭小书童'}).click();
  await page.click('#reader-notes');
  const told=page.locator('.companion article',{hasText:'其实是稳'});
  await told.getByText('我的想法 · 嗯就是觉得老周那个慢，其实是稳。').waitFor();
  await told.getByText(/^AI 写的 · /).waitFor();
  await told.getByText(/^小书童问 · /).waitFor();

  // 送进素材：勾选才送，只有勾的那条。
  await page.getByRole('button',{name:'选几条送进素材'}).click();
  assert.ok(await page.getByRole('button',{name:'勾选要送的'}).isDisabled());
  await page.locator('.companion article',{hasText:'嘴上说的'}).getByLabel('送这条').check();
  assert.ok(await page.getByRole('button',{name:'不送了'}).evaluate(b=>{const r=b.getBoundingClientRect(),d=b.closest('dialog').getBoundingClientRect();return r.right<=d.right&&r.width>40;}),'按钮在框里');
  await shot('勾选素材');
  // 勾两条，先送的那条存不进去：说明原因，后一条照样送；再点一次只补没送成的。
  await page.locator('.companion article',{hasText:'其实是稳'}).getByLabel('送这条').check();
  await page.getByRole('button',{name:'送进素材（2）'}).click();
  await page.getByText(/AI 写的部分也会存进那条碎碎念/).waitFor();
  assert.equal(entries.saved.size,0,'确认前不送');
  entries.refuse=text=>text.includes('嘴上说的')?413:0;
  await page.getByRole('button',{name:'送去',exact:true}).click();
  await page.getByText(/^已送进素材 1 条。1 条没送成/).waitFor();
  assert.deepEqual([entries.saved.size,entries.refs.length],[1,1]);
  assert.match([...entries.saved.values()][0].text,/其实是稳/);
  await page.locator('.companion article',{hasText:'嘴上说的'}).getByText('没送成：这一条太长，存不进碎碎念').waitFor();
  assert.ok(await page.locator('.companion article',{hasText:'嘴上说的'}).getByLabel('送这条').isChecked());
  await shot('一条没送成');
  entries.refuse=()=>0;
  await page.getByRole('button',{name:'送进素材（1）'}).click();
  await page.getByRole('button',{name:'送去',exact:true}).click();
  await page.getByText('已送进素材 1 条。',{exact:true}).waitFor();
  assert.deepEqual([entries.saved.size,entries.refs.length],[2,2],'送过的没有再送');
  assert.equal(entries.refs[0].choices[0].kind,'writing');
  await page.locator('.companion article',{hasText:'嘴上说的'}).getByText('已送进素材').waitFor();
  await page.locator('dialog.companion').getByRole('button',{name:'关闭',exact:true}).click();

  // 一页总结：只带划线和想法，本人的原话另列。
  await page.click('#reader-tutor');
  await box.getByRole('button',{name:'一页总结'}).click();
  await box.locator('.own-words').getByText(/这个比喻好/).waitFor();
  await answered();
  const whole=tutor.asked.at(-1).body;
  assert.match(whole.quote,/划线：慢一点，海不会跑/);
  assert.match(whole.quote,/我的想法：这个比喻好/);
  assert.doesNotMatch(whole.quote,/AI|假回答|山雨初霁/,'不带正文，也不带 AI 写的');
  await shot('一页总结');
  await box.getByRole('button',{name:'关闭小书童'}).click();

  // 别处划过的：只列别的书里真有的划线，点一下能去看。
  await page.click('#prev');
  await page.getByRole('heading',{name:'第三章 旧网'}).waitFor();
  await pick('镇上的人都说');
  await act('ask');
  await answered();
  let count=tutor.asked.length;
  await box.getByRole('button',{name:'更多话题'}).click();
  await box.getByRole('button',{name:'别处划过的'}).click();
  await box.getByText('没有找到相近的划线。').waitFor();
  assert.equal(tutor.asked.length,count,'本机找，不问 AI');
  await box.getByRole('button',{name:'关闭小书童'}).click();
  await page.evaluate(async()=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('hdy-companion-'));
    const db=await new Promise(r=>{indexedDB.open(name,1).onsuccess=e=>r(e.target.result);});
    const tx=db.transaction('notes','readwrite');
    tx.objectStore('notes').put({id:crypto.randomUUID(),revision:1,updated:1,created:1,kind:'thought',thought:'和海边那本像。',ai:'',
      source:{bookId:'weread-1002',title:'山居四季',author:'林间客',chapter:1,chapterTitle:'春',offset:0,paragraph:null,quote:'山里人说，赶海的日子要看月亮，上山的日子要看云。',from:'weread'}});
    await new Promise(r=>{tx.oncomplete=r;});db.close();
  });
  await pick('镇上的人都说，赶海要看月亮');
  await act('ask');
  await answered();
  count=tutor.asked.length;
  await box.getByRole('button',{name:'更多话题'}).click();
  await box.getByRole('button',{name:'别处划过的'}).click();
  await box.locator('.spot').getByText(/《山居四季》/).waitFor();
  assert.equal(tutor.asked.length,count);
  await shot('别处划过的');
  await box.getByRole('button',{name:'书童说说有什么关系'}).click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.tutor .answer h3')].some(h=>h.textContent==='有什么关系'&&h.parentElement.querySelector('.answer-tools button')));
  assert.match(tutor.asked.at(-1).body.quote,/《山居四季》山里人说/);
  await box.locator('.spot').first().click();
  await page.locator('#record-title').getByText('山居四季').waitFor();
  assert.ok(!await page.locator('#reader').isVisible(),'原来那本收起，不盖住');
  if(await box.count())await box.getByRole('button',{name:'关闭小书童'}).click();
  await page.click('#record-back');
  await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await page.getByRole('heading',{name:'第三章 旧网'}).waitFor();
  await page.click('#back');

  // 没有正文的书：只有总结和导读，说明没有正文。
  await page.getByRole('button',{name:'看《山居四季》的划线'}).click();
  await page.click('#record-tutor');
  await box.getByText(/没有正文，只根据你的划线回答/).waitFor();
  assert.equal(await box.locator('.tutor-chips button').count(),2);
  await box.getByRole('button',{name:'一页总结'}).click();
  await answered();
  assert.match(tutor.asked.at(-1).body.quote,/种子不问土地是谁的/);
  await shot('没有正文也能总结');
  await box.getByRole('button',{name:'关闭小书童'}).click();
  await page.click('#record-back');

  // 第一次打开的书：一行小字，点了才导读。
  await page.locator('#books').getByRole('button',{name:'阅读《北方来信》',exact:true}).click();
  await page.locator('#recall').getByText('先看看这本书讲什么').waitFor();
  count=tutor.asked.length;
  await shot('第一次打开');
  assert.equal(tutor.asked.length,count);
  await page.click('#recall');
  await answered();
  assert.match(tutor.asked.at(-1).body.question,/不透露情节/);
  assert.ok(tutor.asked.at(-1).body.quote.length<3600);
  await shot('开书导读');
  assert.deepEqual(errors,[]);
  await context.close();
  close();
  console.log('✓ '+width+' × '+height+' 九样走通，'+n+' 张截图');
}
try{for(const size of [[1360,900,false],[390,844,true],[320,560,true]])if(!process.env.ONLY||process.env.ONLY===String(size[0]))await walk(...size);}
finally{await browser.close();}
process.exit(0);
