// node build.mjs && node tests/quotes-browser.mjs [截图目录]  每日金句：横卡、每天换、喜欢、去读、问小书童、没有就不显示。全是现编的书和句子。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const dir=process.argv[2]||'artifacts/quotes';
await mkdir(dir,{recursive:true});
const {origin,drive,tutor,close}=await startPreview(0,{answer:()=>'这句说的是等潮水退了再走，不急。'});
const browser=await chromium.launch();
const sha=text=>createHash('sha256').update(text).digest('hex');
const story=['第一章 江畔',...Array.from({length:30},(_,i)=>'第'+(i+1)+'封信，窗外细雨，好友来信。')].join('\n');
drive.file('letters','江畔来信 - 阿岸.txt',story);
drive.file('books','books.json',JSON.stringify([{id:'9001',title:'山中旧事',author:'陈松',last:'2026-12-20',state:'在读',progress:30,minutes:50,days:3,marks:[],thoughts:[]}]),'away');
const texts=[['a','潮水什么时候退，海比人清楚。',130211,'weread'],['b','走得慢的人，看见的花也多。',860,'weread'],['c','把灯留着，是给晚归的人说一声还有人醒着。',0,'tutor'],
  ['a','一封信写到一半，才知道自己想说的是什么，也才知道该寄给谁，于是把前面的都划掉，重新从天气写起，一直写到窗外的雨停下来。',12999,'weread'],['c','山路没有尽头，只有歇脚的地方。',0,'tutor'],['b','船到了，话还没有说完。',4300,'weread']];
const rows=texts.map(([book,text,count,from])=>({id:sha(book+'\n'+text).slice(0,16),book,text,...(count?{count}:{}),from}));
const put=(quotes=rows,more={})=>drive.file('q','quotes.json',JSON.stringify({kind:'haoduoyu-reading-quotes',version:1,updated:'2026-12-30T00:00:00Z',
  books:{a:{title:'江畔来信',author:'阿岸',local:'local-'+sha(story)},b:{title:'山中旧事',author:'陈松',read:'9001'},c:{title:'借来的岛',author:'林夏',read:'7777'}},quotes,...more}),'away',{version:String(Math.random())});
const widths=[[1440,900],[390,844],[320,568]].filter(([w])=>!process.env.ONLY||+process.env.ONLY===w);
for(const [width,height] of widths){
  const mobile=width<600,context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile}),page=await context.newPage(),errors=[],asked=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.url().includes('/api/reading/'))asked.push(new URL(r.url()).pathname.slice(13));if(!r.url().startsWith(origin)&&!/^(data|blob):/.test(r.url()))errors.push('站外 '+r.url());});
  const card=page.locator('#quote'),words=()=>card.locator('q').innerText(),press=name=>card.getByRole('button',{name,exact:true});
  const open=async()=>{await page.goto(origin+'/reading/');await page.locator('#organize:enabled').waitFor();await page.locator('#books .open').first().waitFor();await page.waitForTimeout(400);};
  const shot=async name=>{await page.waitForTimeout(200);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'横向溢出 '+name);await page.screenshot({path:dir+'/'+width+'-'+name+'.png'});};
  // 没有文件：整张不显示，也不去取。
  drive.nodes.delete('q');
  await open();
  assert.equal(await card.isVisible(),false);
  assert.equal(asked.filter(p=>p==='quotes').length,0);
  put();
  await open();
  await card.locator('q').waitFor();
  const today=await words();
  await shot('金句');
  await open();
  assert.equal(await words(),today,'同一天不变');
  assert.equal(asked.filter(p=>p==='quotes').length,1,'没换版本就不再取');
  // 换一句：六句轮完前不重复；键盘还停在按钮上。
  const seen=[today],look={};
  for(let i=0;i<5;i++){
    const text=seen.at(-1);
    look[text]=await card.innerText();
    await press('换一句').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(old=>document.querySelector('#quote q').innerText!==old,text);
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'换一句');
    seen.push(await words());
  }
  look[seen.at(-1)]=await card.innerText();
  assert.equal(new Set(seen).size,6);
  assert.match(look[texts[0][1]],/13 万人划过这句/);assert.match(look[texts[1][1]],/860 人划过这句/);assert.match(look[texts[3][1]],/1\.2 万人划过这句/);
  assert.match(look[texts[2][1]],/小书童选/);assert.doesNotMatch(look[texts[2][1]],/人划过/);
  assert.match(look[texts[0][1]],/《江畔来信》\s*阿岸/);
  const goTo=async n=>{for(let i=0;i<14&&await words()!==texts[n][1];i++){const old=await words();await press('换一句').click();await page.waitForFunction(old=>document.querySelector('#quote q').innerText!==old,old);}assert.equal(await words(),texts[n][1]);};
  await goTo(3);
  await shot('长句');
  // 喜欢：收进全部笔记，刷新还在；再点收回。
  await press('♡ 喜欢').click();
  await press('♥ 已喜欢').waitFor();
  await open();
  await press('♥ 已喜欢').waitFor();
  await page.click('#shelf-companion');
  await page.locator('dialog.companion article',{hasText:texts[3][1].slice(0,20)}).waitFor();
  await page.locator('dialog.companion').getByRole('button',{name:'关闭',exact:true}).click();
  await press('♥ 已喜欢').click();
  await press('♡ 喜欢').waitFor();
  // 点句子问小书童：只在点了以后问一次。
  const before=tutor.asked.length;
  await card.locator('.quote-words').click();
  await page.locator('.tutor:not([hidden])').getByText('等潮水退了再走').waitFor();
  assert.equal(tutor.asked.length,before+1);
  assert.ok(JSON.stringify(tutor.asked.at(-1)).includes(texts[3][1].slice(0,20)));
  await shot('问小书童');
  await page.locator('.tutor:not([hidden])').getByRole('button',{name:'关闭小书童'}).click();
  // 开着金句的小书童去点书、点整理：面板跟着收起，不盖在后面那页上。点「喜欢」不收。
  const chat=page.locator('.tutor:not([hidden])'),ask=async()=>{await card.locator('.quote-words').click();await chat.waitFor();};
  // 手机上面板盖满一屏，点不到后面的书，用键盘按下去。
  const tap=node=>node.focus().then(()=>page.keyboard.press('Enter'));
  await ask();
  await tap(press('♡ 喜欢'));
  await press('♥ 已喜欢').waitFor();
  assert.equal(await chat.count(),1,'点喜欢时对话还在');
  await tap(press('♥ 已喜欢'));
  await press('♡ 喜欢').waitFor();
  await tap(page.locator('.open:not([aria-label^=看])').first());
  await page.locator('#text p').first().waitFor();
  assert.equal(await chat.count(),0,'打开书以后，金句的对话不盖在书上');
  await page.goBack();
  await page.locator('#library').waitFor();
  assert.equal(await chat.count(),0);
  await ask();
  await tap(press('去读这本'));
  await page.locator('#text p').first().waitFor();
  assert.equal(await chat.count(),0,'从金句去读也一样');
  await page.goBack();
  await page.locator('#library').waitFor();
  // 搜书、筛选时不占地方。
  await page.fill('#query','江畔');
  assert.equal(await card.isVisible(),false);
  await page.fill('#query','');
  await card.waitFor();
  // 去读：有正文的打开书，微信读书的看划线那页，书架上没有的去找。
  await press('去读这本').click();
  await page.locator('#text p').first().waitFor();
  await page.goBack();
  await page.locator('#library').waitFor();
  await goTo(1);
  await press('去读这本').click();
  await page.locator('#record').waitFor();
  await page.goBack();
  await goTo(2);
  await press('找这本书').click();
  await page.locator('#panel').getByText('借来的岛').first().waitFor().catch(async()=>assert.match(await page.locator('#panel input').first().inputValue(),/借来的岛/));
  await shot('找这本书');
  await page.click('#close');
  // 明天自己换；坏文件接着用上次的；云盘里撤掉就收起来。
  const last=await words();
  await page.clock.install({time:Date.now()+86400000});
  await open();
  assert.notEqual(await words(),last);
  put(rows,{version:9});
  await open();
  assert.equal(await card.isVisible(),true);
  drive.nodes.delete('q');
  await open();
  await card.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('✓ '+width+' 金句');
}
await browser.close();
close();
process.exit(0);
