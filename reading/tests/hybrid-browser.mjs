import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {openGuide} from './open-guide.mjs';

const notes=['傍晚，他才回到水边。','浦（pǔ），水边。','“乃”表示直到此时才回来。','古人常用江浦写送别。'];
const answer=(_,body)=>body.question.startsWith('随文陪读。')?body.quote.split('\n').flatMap(line=>{
  const id=line.match(/【\d+】/)?.[0];
  return id?[id+(line.includes('归浦')?notes.map((s,i)=>'译音解拓'[i]+' '+s).join('｜'):'译 天晴了。')]:[];
}).join('\n'):'已解答。';
const browser=await chromium.launch();
try{
  for(const width of [320,360,1440]){
    const {origin,drive,tutor,close}=await startPreview(0,{answer});
    try{
      tutor.models=['cli-astra'];
      drive.file('river','江畔小记 - 小舟.txt',['书名：江畔小记','作者：小舟','第一章 渡口','日暮，乃归浦。',...Array(60).fill('天晴。')].join('\n'));
      const mobile=width<500;
      const page=await browser.newPage({viewport:{width,height:mobile?780:860},isMobile:mobile,hasTouch:mobile});
      page.setDefaultTimeout(9000);
      await page.goto(origin+'/reading/');
      await page.getByRole('button',{name:'阅读《江畔小记》'}).click();
      await page.locator('#text p').first().waitFor();
      await page.waitForTimeout(400);
      await openGuide(page);
      const option=name=>page.getByRole('button',{name,exact:true});
      for(const name of ['自选＋智能补充','逐句翻译'])assert.equal(await option(name).getAttribute('aria-pressed'),'true');
      assert.ok(await page.locator('#panel').evaluate(d=>d.scrollWidth<=d.clientWidth));
      const shot=async name=>{if(process.argv[2])await page.screenshot({path:process.argv[2]+'/'+width+'-'+name+'.png'});};
      await shot('settings');
      await option('完成').click();
      await page.click('#translate');
      const first=page.locator('#text p').first();
      await first.locator('.guide-note').nth(3).waitFor();
      await page.locator('#toast').waitFor({state:'hidden'});
      assert.deepEqual(await first.locator('.guide-note').evaluateAll(ns=>ns.map(n=>n.dataset.note)),notes);
      assert.equal(tutor.asked.filter(r=>/【\d+】[^\n]*归浦/u.test(r.body.quote)).length,1,'首句只生成一次');
      await shot('notes');
      await first.locator('[data-label=音]').click();
      const box=page.locator('.tutor:not([hidden])');
      const field=box.getByLabel('接着问');
      await field.fill('再讲一下');
      const request=page.waitForRequest(r=>r.url().endsWith('/api/v1/buddy/chat/reader')&&r.method()==='POST');
      await field.press('Enter');
      const {quote}=(await request).postDataJSON();
      assert.ok(quote.includes(notes[1])&&notes.every((s,i)=>i===1||!quote.includes(s)));
      await page.close();
      console.log(width,'混合陪读、追问通过');
    }finally{close();}
  }
}finally{await browser.close();}
