// node build.mjs && node tests/study-browser.mjs [截图目录]。假云盘、书、账号和问答，覆盖独立页和工作台。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {openWorkbench} from './workbench-page.mjs';

const dir=process.argv[2]||'artifacts/study';
await mkdir(dir,{recursive:true});
const book='东坡行记',story=[
  '窗外雨声渐小，桌上摊着一卷旧书。我们就从苏轼写给朋友的一封信，读起他的黄州岁月。',
  '苏轼和苏辙是兄弟。两个人虽然相隔千里，书信里总有许多说不完的家常话。',
  '元丰二年，苏轼因诗文被指讥讽朝政，遭到拘押审讯。这便是后来人们说的乌台诗案。',
  '到了黄州，苏轼在城东开垦了一片坡地。朋友来信时，他已开始称自己为东坡居士。',
  '江上的风翻动了纸页。苏轼刚把笔搁下，忽然又想起一件小事，于是提起笔来，在信末另添了几行。',
  '天色微明，他推门出去。沿街卖茶的人已摆好桌椅，屋檐上还挂着昨夜的雨滴。',
  '院子里的花开了。小路穿过一片竹林，远处是水面和渡口。船夫正把缆绳收回船舱。',
  '从江边回到住处，几枝桃花正探过墙头。门边有人留了半篮新笋，上面盖着一片带露水的芭蕉叶。',
  '他洗了手，把那封写了一半的信又念了一遍。说起日子来，城东的田里也有许多新鲜事可讲。',
  '前几日，邻人教他认清了地里刚冒头的几种幼苗。他在信纸一角画了两笔，怕朋友也会认错。',
  '远处传来几声木屐响。邮差接过封好的信，沿着湿漉漉的石阶走下去。',
  '纸上没写明的是，日复一日，一位作家如何在陌生的地方，重新安顿了一颗心。'
];
const text=['书名：'+book,'作者：南山','第一章 江上来信',...story,...Array.from({length:16},(_,i)=>'这是供翻页测试的第 '+(i+1)+' 段。山路尽头，一段长堤沿江向东。'),'第二章 山路',story[5]].join('\n');
const titles=['山中旧事','故乡的桥','一卷江南','冬日书简','纸上的河流','梦溪笔谈','海风札记','行路人','春潮','暮色中的岛','林下读书','月下小记'];
const author=['陈松','肖竹','何以舟','梁安','林夏','沈括','白帆','许舟','赵霏','周一宁','陆南','顾北'];
function reply(text,{question}){
  if(question.startsWith('苏轼是谁'))return '苏轼就是苏东坡，北宋文学家。你读到的这封信，写于他人生的一次转折之后。\n人物｜苏轼｜北宋 · 文学家｜字子瞻，号东坡居士。写诗作文，也擅长书画。\n关系｜苏轼｜兄弟｜苏辙';
  if(question.startsWith('乌台诗案'))return '这场风波因诗文而起，改变了苏轼此后的生活。\n事件｜元丰二年｜因诗获罪｜苏轼的诗文遭到弹劾。\n事件｜同年｜御史台审讯｜苏轼被带到京城受审。\n事件｜随后｜贬往黄州｜他来到黄州，开始新的生活。';
  return '这句话写的是苏轼落笔时的迟疑，日常小事里藏着他对亲人的挂念。';
}
const {origin,drive,tutor,env,close}=await startPreview(0,{answer:reply});
const browser=await chromium.launch();
const errors=[],requests=[];
for(const id of ['long','epub','pdf','scan','mobi'])drive.nodes.delete(id);
drive.file('study',book+' - 南山.txt',text);
for(let n=0;n<titles.length;n++)drive.file('b'+n,titles[n]+' - '+author[n]+'.txt',text.replaceAll(book,titles[n]));
const vols=['IS - 卷02（完全版）','IS(完全版) 卷12','IS完全版 - 卷11'];
for(const [n,title] of vols.entries())drive.file('series'+n,title+' - 桂正和.txt',text.replaceAll(book,title));
drive.file('books','books.json',JSON.stringify([book,vols[0],...titles].map((title,i)=>({
  id:String(7000+i),title,author:i===0?'南山':i===1?'桂正和':author[i-2],last:'2026-12-'+String(26-i).padStart(2,'0'),
  state:i>5?'读完':'在读',progress:[28,18,65,30,93,5][i]||100,minutes:50,days:3,marks:[],thoughts:[]
}))),'away');
tutor.models=['cli-astra','cli-sol'];tutor.wait=400;tutor.first=100;
const pageFor=async (width,height,bench=false)=>{
  const mobile=width<=600,ctx=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile});
  const p=await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error'&&/Content Security|Uncaught/.test(m.text()))errors.push(m.text());});
  p.on('request',req=>requests.push(req.url()));
  if(bench)await openWorkbench(p,origin);
  else await p.goto(origin+'/reading/');
  await p.locator('#books .series').first().waitFor();
  await p.waitForTimeout(350);
  return p;
};
const shot=async(p,name)=>{
  await p.waitForTimeout(270);
  await p.screenshot({path:dir+'/'+name+'.png',animations:'disabled'});
};
const btn=(p,name)=>p.getByRole('button',{name,exact:true});
async function read(p){
  await p.locator('#books').getByRole('button',{name:'阅读《'+book+'》',exact:true}).click();
  await p.locator('#text p').first().waitFor();
  await btn(p,'从头看').click({timeout:350}).catch(()=>{});
  await p.waitForTimeout(250);
}
async function ask(p,what,n){
  await p.locator('.tutor textarea').fill(what);
  await btn(p,'问').click();
  await p.locator('.answer-tools button[aria-expanded]').nth(n-1).waitFor();
}
const measure=(p,fn)=>p.evaluate('('+fn+')(document.querySelector(".reading-host")?.shadowRoot||document)');
const waitSync=async p=>{await p.evaluate(()=>dispatchEvent(new Event('online')));await p.waitForTimeout(1900);};
async function clickLine(p,index){
  const line=p.locator('#text p').nth(index);
  await line.scrollIntoViewIfNeeded();
  const point=await line.evaluate(el=>{const range=document.createRange();range.setStart(el.firstChild,5);range.setEnd(el.firstChild,6);const r=range.getBoundingClientRect();return {x:r.x+2,y:r.y+4};});
  await p.mouse.click(point.x,point.y);
}
const selectText=(p,index,from,to)=>p.locator('#text p').nth(index).evaluate((el,[from,to])=>{
  (el.getRootNode().getSelection?.()||getSelection()).setBaseAndExtent(el.firstChild,from,el.firstChild,to);
},[from,to]);
try{
  const p=await pageFor(1548,970,true);
  await shot(p,'01-shelf');
  const local=async q=>{
    await p.click('#shelf-cat');
    await btn(p,'问小书童').click();
    await p.locator('.tutor textarea').fill(q);
    await btn(p,'问').click();
    await p.locator('.tutor').waitFor({state:'hidden'});
  };
  await local('找书 IS');
  assert.equal(await p.locator('#books .open').count(),3);
  assert.equal(tutor.asked.length,0);
  await p.fill('#query','');
  await local('搜新书 西游记');
  assert.equal(await p.locator('#panel input').inputValue(),'西游记');
  assert.ok(!requests.some(x=>x.includes('/catalog')||x.includes('/wishes')));
  await p.click('#close');
  await p.locator('#books .series .open').first().click();
  assert.deepEqual(await p.locator('.volume strong').allTextContents(),['第 02 卷','第 11 卷','第 12 卷']);
  await shot(p,'02-volumes');
  await p.click('#close');
  await p.click('#organize');
  await btn(p,'选择《山中旧事》').click();
  await btn(p,'选择《一卷江南》').click();
  await shot(p,'03-organize');
  await btn(p,'标为读完').click();
  await p.locator('#organize[aria-pressed=false]').waitFor();
  await p.locator('#filters').getByText('读完',{exact:true}).click();
  await p.locator('#books').getByText('山中旧事',{exact:true}).waitFor();
  await p.locator('#filters').getByText('全部',{exact:true}).click();
  await p.click('#organize');
  await btn(p,'选择《山中旧事》').click();
  await btn(p,'选择《一卷江南》').click();
  await btn(p,'系列').click();
  await p.getByLabel('系列名称').fill('江南往事');
  await btn(p,'放入系列').click();
  await btn(p,'选择《江南往事》的分卷，共 2 册').click();
  assert.deepEqual(await p.locator('.volume strong').allTextContents(),['山中旧事','一卷江南'].sort((a,b)=>a.localeCompare(b,'zh',{numeric:true})));
  await btn(p,'单独显示这 2 册').click();
  await btn(p,'阅读《山中旧事》').waitFor();
  await p.fill('#query','西游记');
  await p.click('#discover');
  assert.equal(await p.locator('#panel input').inputValue(),'西游记');
  assert.ok(!requests.some(x=>x.includes('/catalog')||x.includes('/wishes')));
  await p.route('**/api/reading/catalog',route=>route.fulfill({json:{down:[],books:[
    {id:'OL10W',via:'openlibrary',title:'西游记',author:'吴承恩'},
    {id:'22',via:'wikisource',title:'西遊記',author:''}
  ]}}));
  await btn(p,'搜索').click();
  await p.locator('.catalog-list a').first().waitFor();
  assert.equal(await p.locator('.catalog-list a').count(),2);
  await p.locator('#toast').waitFor({state:'hidden'});
  await shot(p,'11-search');
  await p.click('#close');await p.fill('#query','');
  await read(p);
  await p.locator('#viewport').evaluate(v=>v.scrollTop=235);
  await p.waitForTimeout(380);
  const before=await p.locator('#viewport').evaluate(v=>v.scrollTop);
  await p.locator('#reader .to-desk').click();
  await p.locator('#go').waitFor();
  await p.waitForTimeout(400);
  await p.click('#go');
  await p.locator('#reader:not([hidden])').waitFor();
  await p.waitForTimeout(300);
  assert.ok(Math.abs(await p.locator('#viewport').evaluate(v=>v.scrollTop)-before)<2,'从工作台回来保持原位置');
  await p.locator('#viewport').evaluate(v=>v.scrollTop=0);
  await p.waitForTimeout(1200);
  await p.locator('#reader-tutor .book-cat img').evaluate(img=>img.decode());
  await shot(p,'04-reader');
  console.log('✓ 分卷、整理、分开找书、切换工作台');
  await p.click('#reader-tutor');
  await p.locator('.tutor textarea').fill('这段话是什么意思？');
  await btn(p,'问').click();
  await p.locator('.point-options').waitFor();
  assert.equal(tutor.asked.length,0,'没选字且有多个候选时，先确认');
  await shot(p,'12-choose');
  await p.locator('.point-options button').filter({hasText:'苏轼和苏辙'}).click();
  await p.locator('.answer-tools button[aria-expanded]').first().waitFor();
  assert.match(tutor.asked.at(-1).body.quote,/苏轼和苏辙/);
  await btn(p,'关闭小书童').click();
  await clickLine(p,4);
  await selectText(p,4,0,9);
  await p.locator('.pick-menu:not([hidden]) [data-act=pin]').click();
  await selectText(p,4,0,9);
  await p.locator('.pick-menu:not([hidden]) [data-act=star]').click();
  await p.locator('#mark-spot[aria-pressed=true]').waitFor();
  await p.click('#reader-tutor');
  await ask(p,'这段话是什么意思？',1);
  assert.match(tutor.asked.at(-1).body.quote,/江上的风/);
  assert.doesNotMatch(tutor.asked.at(-1).body.quote,/天色微明/);
  await btn(p,'关闭小书童').click();
  await p.locator('#toast').waitFor({state:'hidden'});
  await clickLine(p,1);
  await p.click('#reader-tutor');
  await ask(p,'苏轼是谁？',1);
  await p.locator('.person-page').waitFor();
  await p.locator('.portrait-thumb img').evaluate(image=>image.decode());
  await p.locator('.awake-cat .book-cat img').evaluate(img=>img.decode());
  assert.equal(await p.locator('#reader-tutor').isVisible(),false);
  await shot(p,'05-person');
  await p.click('.portrait-thumb');await p.locator('#panel .portrait-full').waitFor();await p.click('#close');
  await btn(p,'关闭小书童').click();
  await clickLine(p,2);
  await p.click('#reader-tutor');
  await ask(p,'乌台诗案发生了什么？',1);
  await p.locator('.story-line').waitFor();
  await p.locator('.story-line').scrollIntoViewIfNeeded();await shot(p,'06-events');
  const asked=tutor.asked.length;
  await p.locator('.tutor textarea').fill('记住，我喜欢先听白话解释');
  await btn(p,'问').click();
  await p.getByText(/小书童记住了/).waitFor();
  assert.equal(tutor.asked.length,asked);
  await p.locator('.tutor-settings summary').click();await btn(p,'性格与记忆').click();
  await p.locator('.mind-item').getByText('我喜欢先听白话解释').waitFor();
  await p.locator('#toast').waitFor({state:'hidden'});
  assert.equal(await p.getByLabel(/接收小书童留言/).isChecked(),true);
  await p.getByLabel(/参考近七天的碎碎念/).check();
  await p.getByLabel(/也查以上已选来源/).check();
  await shot(p,'07-memory');
  await p.getByLabel(/参考近七天的碎碎念/).uncheck();
  assert.equal(await p.getByLabel(/也查以上已选来源/).isChecked(),false);
  await p.click('#close');await btn(p,'关闭小书童').click();await waitSync(p);
  assert.ok(!requests.some(s=>s.includes('/nearby')));
  console.log('✓ 不选字提问、人物画像、关系、事件、直接记忆、默认不读生活记录');
  const b=await pageFor(390,844);
  await shot(b,'08-mobile-shelf');
  await b.locator('#filters').getByText('读完',{exact:true}).click();
  await b.locator('#books').getByText('山中旧事',{exact:true}).waitFor();
  await b.locator('#filters').getByText('全部',{exact:true}).click();
  assert.ok(!await b.locator('#library').evaluate(e=>e.scrollWidth>innerWidth+1));
  await read(b);
  const marked=await measure(b,root=>[...CSS.highlights.get('hdy-pin')||[]].map(String));
  assert.match(marked.join(''),/江上的风/,'换设备后还在那句话');
  assert.equal(await b.locator('#recall').isVisible(),false);
  await shot(b,'09-mobile-pin');
  await b.click('#mark-spot');
  await b.locator('#panel').getByText(/^江上的风/).first().waitFor();
  await b.click('#close');
  await b.click('#reader-tutor');await ask(b,'苏轼是谁？',1);
  await b.locator('.person-page').waitFor();
  assert.match(tutor.asked.at(-1).body.quote,/我喜欢先听白话解释/);
  await b.locator('.tutor-grip').click();
  await shot(b,'10-mobile-person');
  await b.locator('.tutor-settings summary').click();await btn(b,'性格与记忆').click();
  await b.locator('.mind-item').getByText('我喜欢先听白话解释').waitFor();
  assert.equal(tutor.asked.at(-1).body.model,'cli-astra');
  assert.equal(JSON.parse(tutor.asked.at(-1).body.memory).length,2);
  await shot(b,'13-mobile-memory');
  await btn(b,'忘记').click();await btn(b,'确认忘记').click();
  await b.locator('.mind-item').waitFor({state:'detached'});
  await b.click('#close');await btn(b,'关闭小书童').click();
  await waitSync(b);
  // 电脑上的旧页面没有刷新，仍不得使用另一台已经忘掉的偏好。
  const beforeForget=tutor.asked.length;
  await p.click('#reader-tutor');
  await p.locator('.tutor textarea').fill('说说江边的这封信');
  await btn(p,'问').click();
  await p.getByText(/记忆已更新/).waitFor();
  assert.equal(tutor.asked.length,beforeForget);
  await btn(p,'关闭小书童').click();
  await p.click('#reader-tutor');
  await ask(p,'再讲讲这封信',1);
  assert.doesNotMatch(tutor.asked.at(-1).body.quote,/我喜欢先听白话解释/);
  await btn(p,'关闭小书童').click();
  await measure(b,root=>{
    const text=root.querySelectorAll('#text p')[4].firstChild;
    const r=document.createRange();r.setStart(text,0);r.setEnd(text,9);
    getSelection().removeAllRanges();getSelection().addRange(r);
  });
  await b.locator('.pick-menu:not([hidden]) [data-act=pin]').click();
  await b.getByText(/^已记住这句话/).waitFor();
  assert.ok(!await b.locator('#library').evaluate(e=>e.scrollWidth>innerWidth+1));
  await b.click('#mark-spot');
  const here=b.locator('#panel .contents-off');
  await here.first().waitFor();
  assert.equal(await here.count(),1,'同一句选区和原书签在同一位置');
  await here.first().click();
  await b.locator('#mark-spot[aria-pressed=false]').waitFor();
  console.log('✓ 第二台设备收到读完、精准书签、记忆，可忘记，可选句存书签和按位置取消');
  const tiny=await pageFor(320,640);
  assert.equal(await tiny.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.ok(await tiny.locator('#filters').evaluate(f=>f.lastElementChild.getBoundingClientRect().right<=innerWidth),'窄屏下六项筛选完整显示');
  await tiny.click('#organize');
  await tiny.getByRole('button',{name:'选择《山中旧事》'}).click();
  assert.equal(await tiny.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await tiny.locator('#library').evaluate(el=>{el.scrollTop=0;document.scrollingElement.scrollTop=0;});
  await shot(tiny,'13-small');
  await tiny.click('#organize');
  await read(tiny);
  await tiny.touchscreen.tap(160,320);
  await tiny.locator('#reader[data-bars="off"]').waitFor();
  await tiny.waitForTimeout(380);
  assert.ok(await tiny.evaluate(()=>{
    const cat=document.querySelector('#reader-tutor .book-cat').getBoundingClientRect();
    const para=document.querySelector('#text p').getBoundingClientRect();
    return cat.left>=para.right-1&&cat.top>=0&&cat.right<=innerWidth;
  }),'收起工具栏后，猫留在右边且不遮正文');
  await tiny.tap('#reader-tutor');
  await tiny.locator('.tutor:not([hidden]) .tutor-ask').waitFor();
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(s=>s.startsWith(origin)),'不请求站外内容');
}finally{
  await browser.close();
  close();
}
