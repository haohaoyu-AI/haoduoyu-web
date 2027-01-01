import {openGuide} from './open-guide.mjs';
// 合成书、合成回答，正文、选区、字号和位置都从浏览器里核对。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const lines=Array.from({length:50},(_,i)=>'暮色苍茫，渔舟归浦。客问渡者，第'+(i+1)+'日可行乎？');
const answer=(_,body)=>body.question.startsWith('逐句翻译')?body.quote.replaceAll('暮色苍茫，渔舟归浦。','天色渐暗，渔船回到岸边。').replaceAll(/客问渡者，第(\d+)日可行乎？/g,'客人问船夫，第$1天能过河吗？'):
  '译文：\n暮色苍茫，渔舟归浦。\n天色渐暗，渔船回到岸边。\n客问渡者，第1日可行乎？\n客人问船夫，第一天能过河吗？\n说明：\n浦是水边。';
const browser=await chromium.launch(),errors=[];
try{
  // 每台设备从独立的合成书架开始，避免先跑的那台把进度同步给下一台。含 360 窄屏触屏。
  for(const [width,hasTouch] of [[1440,false],[360,true]]){
    const {drive,tutor,origin,close}=await startPreview(0,{answer});
    tutor.models=['cli-sonnet','cli-astra'];
    drive.file('river','江畔小记 - 小舟.txt',['书名：江畔小记','作者：小舟','第一章 渡口',...lines,'第二章 江风',...lines.slice(1)].join('\n'));
    try{
    const context=await browser.newContext({viewport:{width,height:hasTouch?780:860},hasTouch,isMobile:hasTouch});
    let page=await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',err=>errors.push(err.message));
    const open=page.getByRole('button',{name:'阅读《江畔小记》',exact:true}),toggle=page.locator('#translate');
    let first=page.locator('#text p').first();
    await page.goto(origin+'/reading/');
    await open.click();
    await first.waitFor();
    await page.waitForTimeout(300);
    const before=await first.textContent();
    assert.equal(before,lines[0]);
    assert.equal(await toggle.isVisible(),true,'窄屏与桌面都露出一键「伴」');
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    assert.equal(await toggle.getAttribute('aria-keyshortcuts'),'T');
    assert.match(await toggle.getAttribute('title')||'',/T/);
    await openGuide(page);
    for(const name of ['自选内容','逐句翻译','段落讲解','知识拓展'])await page.getByRole('button',{name,exact:true}).click();
    await page.keyboard.press('Escape');
    await toggle.click();
    let viewport=page.locator('#viewport');
    await first.locator('[data-gloss]').first().waitFor();
    if(hasTouch){
      await page.mouse.move(166,400);
      for(let i=0;i<7;i++){await page.mouse.wheel(0,530);await page.waitForTimeout(95);}
      await page.waitForTimeout(3500);
      await page.mouse.wheel(0,240);
    }else await viewport.evaluate(v=>v.scrollTop=v.scrollHeight*.42);
    await page.waitForTimeout(2100);
    const position=()=>page.locator('#text p').evaluateAll(ps=>ps.findIndex(p=>p.getBoundingClientRect().bottom>90));
    const saved=await position(),calls=tutor.asked.length;
    assert.ok(saved>4);
    const top=()=>page.locator('#text p').nth(saved).evaluate(p=>p.getBoundingClientRect().top);
    const beforeY=await top();
    await page.close();
    page=await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',err=>errors.push(err.message));
    viewport=page.locator('#viewport');
    first=page.locator('#text p').first();
    await page.goto(origin+'/reading/');
    await page.getByRole('button',{name:'阅读《江畔小记》',exact:true}).click();
    await page.locator('#translate[aria-pressed=true]').waitFor();
    await page.locator('[data-gloss]').first().waitFor();
    await page.waitForTimeout(800);
    console.log(width,saved,beforeY,await top());
    const restored=await page.evaluate(()=>[...CSS.highlights.get('hdy-pin')||[]].map(r=>({text:String(r),top:r.getBoundingClientRect().top})));
    assert.ok(restored.some(r=>r.top>=0&&r.top<230&&lines.slice(saved,saved+3).some(line=>line.includes(r.text))),'原文第一句可见 '+JSON.stringify(restored));
    assert.equal(await page.locator('#translate[data-paused]').count(),0);
    assert.equal(tutor.asked.length,calls,'重开只读缓存');
    if(process.env.GUIDE_SCREEN)await page.screenshot({path:process.env.GUIDE_SCREEN+'/'+width+'.png'});
    await viewport.hover();
    await page.mouse.wheel(0,1450);
    await page.waitForFunction(()=>!document.querySelector('#translate').hasAttribute('data-paused'));
    await page.waitForTimeout(1800);
    await page.waitForFunction(()=>[...document.querySelectorAll('#text .sentence[data-gloss]')].some(s=>{const y=s.getBoundingClientRect().top;return y>220&&y<520;}));
    const chosen=await page.locator('#text .sentence').evaluateAll(rows=>{
      const node=rows.find(s=>s.getBoundingClientRect().top>220&&s.getBoundingClientRect().top<520&&s.dataset.gloss)?.firstChild;
      if(!node)throw Error('没有可选的已译原文');
      getSelection().setBaseAndExtent(node,0,node,node.length);
      return node.data;
    });
    await page.locator('.pick-menu:not([hidden])').waitFor();
    await page.locator('.pick-menu').getByText('续读',{exact:true}).click();
    await page.getByText(/^已记住这句话/).waitFor();
    await page.reload();
    await page.waitForFunction(()=>CSS.highlights.get('hdy-pin')?.size);
    await page.locator('[data-gloss]').first().waitFor();
    const pin=()=>page.evaluate(()=>[...CSS.highlights.get('hdy-pin')||[]].map(range=>range.toString()).join(''));
    assert.equal(await pin(),chosen);
    await viewport.evaluate(v=>v.scrollTop=0);
    await page.waitForTimeout(1100);
    await page.reload();
    await first.waitFor();
    assert.ok(await position()<2);
    await page.click('#mark-spot');
    await page.click('.resume-section summary');
    await page.locator('.resume-section details button').filter({hasText:chosen}).first().click();
    await page.waitForFunction(()=>CSS.highlights.get('hdy-pin')?.size);
    assert.equal(await pin(),chosen);
    console.log('✓',width,'缓存、主动跟译、读到这里和最新进度独立');
    await context.close();
    }finally{close();}
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
