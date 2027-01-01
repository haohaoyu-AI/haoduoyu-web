// 合成书、合成回答，正文、选区、字号和位置都从浏览器里核对。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const lines=Array.from({length:50},(_,i)=>'暮色苍茫，渔舟归浦。客问渡者，第'+(i+1)+'日可行乎？');
const answer=(_,body)=>body.question.startsWith('逐句翻译')?body.quote.replaceAll('暮色苍茫，渔舟归浦。','天色渐暗，渔船回到岸边。').replaceAll(/客问渡者，第(\d+)日可行乎？/g,'客人问船夫，第$1天能过河吗？'):
  '译文：\n暮色苍茫，渔舟归浦。\n天色渐暗，渔船回到岸边。\n客问渡者，第1日可行乎？\n客人问船夫，第一天能过河吗？\n说明：\n浦是水边。';
const browser=await chromium.launch(),errors=[];
try{
  // 每台设备从独立的合成书架开始，避免先跑的那台把进度同步给下一台。
  for(const width of [1440,390]){
    const {drive,tutor,origin,close}=await startPreview(0,{answer});
    tutor.models=['cli-sonnet','cli-astra'];
    drive.file('river','江畔小记 - 小舟.txt',['书名：江畔小记','作者：小舟','第一章 渡口',...lines,'第二章 江风',...lines.slice(1)].join('\n'));
    try{
    const page=await browser.newPage({viewport:{width,height:860}});
    page.setDefaultTimeout(7000);
    page.on('pageerror',err=>errors.push(err.message));
    const open=page.getByRole('button',{name:'阅读《江畔小记》',exact:true}),toggle=page.locator('#translate'),first=page.locator('#text p').first();
    await page.goto(origin+'/reading/');
    await open.click();
    await first.waitFor();
    await page.waitForTimeout(300);
    const before=await first.textContent(),count=tutor.asked.length;
    assert.equal(before,lines[0]);
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    await toggle.click();
    const gloss=first.locator('[data-gloss]');
    await gloss.nth(1).waitFor();
    await page.locator('#translate:not([aria-busy])').waitFor();
    assert.equal(await gloss.first().getAttribute('data-gloss'),'天色渐暗，渔船回到岸边。');
    assert.equal(await gloss.nth(1).getAttribute('data-gloss'),'客人问船夫，第1天能过河吗？');
    assert.equal(await first.textContent(),before);
    assert.equal(tutor.asked[count].body.model,'cli-astra');
    assert.ok(tutor.asked[count].body.quote.split('\n').length<=16);
    const style=()=>gloss.first().evaluate(n=>{
      const css=getComputedStyle(n,'::after');
      return {color:css.color,smaller:parseFloat(css.fontSize)<parseFloat(getComputedStyle(n).fontSize),block:css.display==='block'};
    });
    const old=await style();
    assert.ok(old.smaller&&old.block);
    await page.locator('#tune').click();
    await page.getByRole('button',{name:'靛蓝'}).click();
    await page.keyboard.press('Escape');
    assert.notEqual((await style()).color,old.color);
    await page.waitForTimeout(process.env.READING_SHOTS?3900:450);
    await page.locator('#viewport').focus();
    if(process.env.READING_SHOTS)await page.screenshot({path:process.env.READING_SHOTS+'/inline-'+width+'.png'});
    await first.evaluate(p=>getSelection().setBaseAndExtent(p.firstChild.firstChild,0,p.lastChild.firstChild,p.lastChild.firstChild.length));
    const menu=page.locator('.pick-menu:not([hidden])');
    await menu.waitFor();
    await menu.getByText(/问书童/).first().click();
    const box=page.locator('.tutor:not([hidden])');
    await box.locator('.answer-original').nth(1).waitFor();
    assert.equal(await box.locator('.tutor-quote span').textContent(),before);
    assert.equal((await box.locator('.answer-original').allInnerTexts()).join(''),before);
    assert.equal(await box.locator('.answer-said').count(),2);
    if(process.env.READING_SHOTS)await page.screenshot({path:process.env.READING_SHOTS+'/compare-'+width+'.png'});
    const contrast=await box.evaluate(panel=>{
      // 译文由面板自己的背景和字色决定，在 Shadow DOM 中不依赖外层皮肤选择器。
      const ctx=document.createElement('canvas').getContext('2d');
      function light(color){
        ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
        const rgb=Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).map(c=>c/255);
        const [r,g,b]=rgb.map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      }
      return [['#142228','#ecf4f5'],['#fff','#24302e']].map(([bg,ink])=>{
        panel.style.setProperty('--bg',bg);panel.style.setProperty('--ink',ink);
        const x=light(bg),y=light(getComputedStyle(panel.querySelector('.answer-said')).color);
        panel.style.removeProperty('--bg');panel.style.removeProperty('--ink');
        return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
      });
    });
    assert.ok(contrast.every(n=>n>=4.5),'深浅两种面板译文对比度 '+contrast);
    await box.getByRole('button',{name:'关闭小书童'}).click();
    await toggle.click();
    assert.equal(await first.textContent(),before);
    assert.equal(await first.locator('.sentence').count(),0);
    await page.locator('#viewport').evaluate(el=>el.scrollTop=el.scrollHeight*.55);
    await page.waitForTimeout(500);
    const pos=()=>page.locator('#text p').evaluateAll(rows=>rows.findIndex(p=>p.getBoundingClientRect().bottom>86));
    const at=await pos();
    await toggle.click();
    await page.locator('[data-gloss]').first().waitFor();
    assert.ok(Math.abs(await pos()-at)<=1);
    await toggle.click();
    await page.locator('#back').click();
    await open.click();
    await first.waitFor();
    await page.waitForTimeout(400);
    assert.ok(Math.abs(await pos()-at)<=1);
    assert.equal(await page.locator('.sentence').count(),0);
    // 译文增加高度后，翻到中段，未关闭书童就刷新。重新进入仍要从相同的原文起读。
    await toggle.click();
    await page.locator('[data-gloss]').first().waitFor();
    await page.locator('#viewport').evaluate(el=>el.scrollTop=el.scrollHeight*.37);
    await page.locator('#text p').evaluateAll(rows=>{
      const p=rows.find(p=>p.getBoundingClientRect().top>190&&p.getBoundingClientRect().top<500);
      const n=p.firstChild.firstChild;
      getSelection().setBaseAndExtent(n,0,n,n.length);
    });
    await menu.getByText(/问书童/).first().click();
    await box.waitFor();
    const after=await pos();
    await page.reload();
    await first.waitFor();
    await page.waitForTimeout(400);
    assert.ok(Math.abs(await pos()-after)<=2,'面板开着刷新后仍按原文定位 '+after+' → '+await pos());
    await page.close();
    }finally{close();}
    console.log('✓ '+width+' 逐句开关、颜色、选句对照和阅读位置');
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
