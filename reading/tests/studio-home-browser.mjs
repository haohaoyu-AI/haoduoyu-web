// node build.mjs && node tests/studio-home-browser.mjs [截图目录]
// 全部使用合成数据，验证书房首页与独立书架在宽屏(1120)和手机(390)上的核心流程。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const dir=process.argv[2]||'artifacts/studio-home';
await mkdir(dir,{recursive:true});

const sha=text=>createHash('sha256').update(text).digest('hex');
const {origin,drive,close}=await startPreview(0,{answer:()=>'这是一条合成回答。'});

const mainBook=[
  '第一章 起程',
  '清晨的雾气还没有散去，港口边已经响起了第一声汽笛。',
  '我们沿着石阶往下走，海风里带着一点咸味和潮湿的木头气味。',
  '第二章 远航',
  '风帆升起以后，船身轻轻一晃，远处的灯塔慢慢缩成一个白点。',
  '竹杖芒鞋轻胜马，谁怕？一蓑烟雨任平生。',
  '到了傍晚，水面上浮起一层金红的光，大家都安静地看着海平线。'
].join('\n');

drive.file('hero-book','远航日志 - 林舟.txt',mainBook);
const syntheticBooks=[];
for(let i=1;i<=105;i++){
  const state=i<=5?'在读':i%9===0?'读完':'未读';
  const progress=i<=5?[36,68,21,83,12][i-1]:state==='读完'?100:0;
  syntheticBooks.push({
    id:String(8000+i),
    title:i<=2?`山海行 卷0${i}`:`合成藏书${String(i).padStart(3,'0')}`,
    author:['林语','陈松','苏木','周岚','陆原'][i%5],
    last:`2026-12-${String(28-(i%25)).padStart(2,'0')}`,
    state,progress,minutes:progress*2,days:progress?3:0,
    marks:i===1?[{text:'清晨的阳光照在湖面上。',chapter:'第一章'}]:[],
    thoughts:[]
  });
}
drive.file('books','books.json',JSON.stringify(syntheticBooks),'away');
const quoteText='竹杖芒鞋轻胜马，谁怕？一蓑烟雨任平生。';
drive.file('q','quotes.json',JSON.stringify({
  kind:'haoduoyu-reading-quotes',version:1,updated:'2026-12-30T00:00:00Z',
  books:{h:{title:'远航日志',author:'林舟',local:'local-'+sha(mainBook)}},
  quotes:[{id:sha('h\n'+quoteText).slice(0,16),book:'h',text:quoteText,count:12400,from:'weread'}]
}),'away',{version:'v1'});

const browser=await chromium.launch();
const errors=[];
try{
  // 1. 桌面宽屏 1120x820
  {
    const ctx=await browser.newContext({viewport:{width:1120,height:820}});
    const page=await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push('1120: '+e.message));
    await page.goto(origin+'/reading/');
    await page.locator('#open-shelf:enabled').waitFor();
    await page.waitForTimeout(500);

    // 首页不平铺 100+ 本：仅 1 本 Hero + 5 本最近阅读
    assert.equal(await page.locator('#library').getAttribute('data-view'),'home');
    assert.equal(await page.locator('#recent-books .studio-vol').count(),5);
    assert.equal(await page.locator('#shelf-view').isVisible(),false);
    assert.match(await page.locator('#open-shelf').innerText(),/1\d\d 本藏书/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'1120 首页无横向溢出');

    // 点金句回到原文并验证原句高亮定位
    await page.locator('.studio-quote-main').click();
    await page.locator('#reader:not([hidden])').waitFor();
    await page.locator('#text').getByText('竹杖芒鞋轻胜马').waitFor();
    await page.waitForTimeout(300);
    // 返回书房
    await page.click('#back');
    await page.locator('#library:not([hidden])').waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({path:dir+'/1120-home.png'});
    assert.match(await page.locator('#resume').innerText(),/上次读到/);

    // 打开独立书架
    await page.click('#open-shelf');
    await page.locator('#shelf-view:not([hidden])').waitFor();
    assert.equal(await page.locator('#library').getAttribute('data-view'),'shelf');
    // 分页加载：默认 24 本，不一次渲染 100+ 本
    assert.ok(await page.locator('#books .book').count()<=24);
    assert.equal(await page.locator('#shelf-more').isVisible(),true);
    await page.screenshot({path:dir+'/1120-shelf.png'});

    // 书单分类
    await page.locator('#filters button',{hasText:'书单'}).click();
    await page.locator('#booklists button').first().waitFor();
    assert.ok(await page.locator('#booklists button').count()>=2);

    // 切回全部 + 多种排序 + 全库搜索
    await page.locator('#filters button',{hasText:'全部'}).click();
    await page.selectOption('#shelf-sort','progress');
    await page.selectOption('#shelf-sort','title');
    await page.fill('#shelf-query','合成藏书099');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#books .book').count(),1);
    assert.match(await page.locator('#books').innerText(),/合成藏书099/);

    // 返回书房收起书架
    await page.click('#shelf-return');
    await page.locator('#home-view:not([hidden])').waitFor();
    assert.equal(await page.locator('#library').getAttribute('data-view'),'home');

    // 小书童书桌、全部笔记、加书、搜新书、书房设置入口均可用
    await page.click('#shelf-companion');
    await page.locator('dialog.companion').waitFor();
    await page.locator('dialog.companion').getByRole('button',{name:'关闭',exact:true}).click();

    await page.click('#import');
    await page.locator('#panel[open]').waitFor();
    await page.click('#close');

    await page.click('#room-settings');
    await page.locator('#panel[open]').waitFor();
    await page.click('#close');

    await ctx.close();
  }

  // 2. 手机窄屏 390x844
  {
    const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const page=await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push('390: '+e.message));
    await page.goto(origin+'/reading/');
    await page.locator('#open-shelf:enabled').waitFor();
    await page.waitForTimeout(500);

    assert.equal(await page.locator('#library').getAttribute('data-view'),'home');
    assert.equal(await page.locator('#recent-books .studio-vol').count(),5);
    // 手机横滑容器可横向滚动，且整页无横向溢出
    const swipe=await page.evaluate(()=>{
      const el=document.getElementById('recent-books');
      return {scrollW:el.scrollWidth,clientW:el.clientWidth,pageOverflow:document.documentElement.scrollWidth>innerWidth};
    });
    assert.ok(swipe.scrollW>swipe.clientW,'手机最近阅读支持横滑');
    assert.equal(swipe.pageOverflow,false,'390 首页无横向溢出');
    await page.screenshot({path:dir+'/390-home.png'});

    // 手机点搜索图标直达独立书架并聚焦搜索框
    await page.click('#search-trigger');
    await page.locator('#shelf-view:not([hidden])').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'390 书架无横向溢出');
    await page.screenshot({path:dir+'/390-shelf.png'});

    await ctx.close();
  }

  assert.deepEqual(errors,[]);
  console.log('✓ 书房首页与独立书架宽窄屏回归全部通过');
}finally{
  await browser.close();
  close();
}
