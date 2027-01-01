// 合成书双端（桌面 1440 + 手机 360 触屏）验证书童讲书开启、自动续讲、暂停、追问、出处跳回及与逐句翻译并用。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const paragraphs=Array.from({length:24},(_,i)=>`第${i+1}段：暮色苍茫，渔舟归浦。客问渡者，第${i+1}日可行乎？江风渐起，灯火微明。`);
const answer=(_,body)=>{
  if(body.question.startsWith('逐句翻译')){
    return body.quote.replaceAll(/第(\d+)段：暮色苍茫，渔舟归浦。/g,'第$1段：天色渐暗，渔船回到岸边。')
      .replaceAll(/客问渡者，第(\d+)日可行乎？/g,'客人问船夫，第$1天能过河吗？')
      .replaceAll('江风渐起，灯火微明。','江风吹起，远处灯火微亮。');
  }
  const m=/第(\d+)段/.exec(body.quote);
  if(body.question.includes('怎么理解'))return `追问回答：针对第${m?m[1]:'?'}段的补充说明。\n\n这里点出了渡口夜晚的安静氛围。`;
  return `讲书核心：这一段写第${m?m[1]:'?'}段的渡口暮色。\n· 渔船归岸，气氛安静。\n\n说明：这是自动续讲的展开细节。`;
};

const browser=await chromium.launch(),errors=[];
try{
  for(const [width,hasTouch] of [[1440,false],[360,true]]){
    const {drive,tutor,origin,close}=await startPreview(0,{answer});
    tutor.models=['cli-sonnet','cli-astra'];
    drive.file('river','江畔小记 - 小舟.txt',['书名：江畔小记','作者：小舟','第一章 渡口',...paragraphs].join('\n'));
    try{
      const page=await browser.newPage({viewport:{width,height:hasTouch?780:860},hasTouch,isMobile:hasTouch});
      page.setDefaultTimeout(8000);
      page.on('pageerror',err=>errors.push(err.message));
      await page.goto(origin+'/reading/');
      await page.getByRole('button',{name:'阅读《江畔小记》',exact:true}).click();
      await page.locator('#text p').first().waitFor();
      await page.waitForTimeout(300);

      // 与逐句翻译并用
      await page.locator('#guide-options').click();
      for(const name of ['自选内容','逐句翻译','段落讲解','知识拓展'])await page.getByRole('button',{name,exact:true}).click();
      await page.keyboard.press('Escape');
      await page.locator('#translate').click();
      await page.locator('#text p').first().locator('[data-gloss]').first().waitFor();

      // 打开小书童并开启讲书
      await page.locator('#guide-options').click();
      await page.getByRole('button',{name:'跟段详讲'}).click();
      const box=page.locator('.tutor:not([hidden])');
      await box.waitFor();
      const lectureBtn=box.locator('.lecture-toggle');
      await box.locator('.lecture-toggle[aria-pressed=true]').waitFor();
      assert.equal(await lectureBtn.textContent(),'暂停讲书');
      assert.equal(await lectureBtn.getAttribute('aria-pressed'),'true');
      await box.locator('.lecture .answer-core').waitFor();
      await box.locator('.lecture').getByText('这是自动续讲的展开细节。').waitFor();
      assert.equal(await box.locator('.lecture .answer-origin').isVisible(),true,'讲书保留回原文出处');
      await box.locator('.lecture .answer-tools button[aria-expanded]').click();
      assert.equal(await box.locator('.lecture').getByRole('button',{name:'存笔记'}).isVisible(),true);
      assert.equal(await box.locator('.lecture').getByRole('button',{name:'复制'}).isVisible(),true);
      assert.equal(await box.locator('.lecture').getByRole('button',{name:'重新回答'}).isVisible(),true);
      await box.locator('.lecture .answer-tools button[aria-expanded]').click();

      // 滚动到新段落停稳后自动续讲
      const beforeCount=tutor.asked.length;
      await page.locator('#viewport').evaluate(el=>el.scrollTop=el.scrollHeight*0.45);
      await page.waitForTimeout(1400);
      await box.locator('.lecture .answer-tools button[aria-expanded]').waitFor();
      assert.ok(tutor.asked.length>beforeCount,'滚动到新段停稳后自动续讲');
      const lecturedText=await box.locator('.lecture .answer-core').textContent();

      if(process.env.READING_SHOTS)await page.screenshot({path:process.env.READING_SHOTS+'/lecture-'+width+'.png'});

      // 暂停讲书：滚动新段落不再自动发问，且可针对当前讲书段落追问
      await lectureBtn.click();
      assert.equal(await lectureBtn.textContent(),'继续讲书');
      assert.equal(await lectureBtn.getAttribute('aria-pressed'),'false');
      const pausedCount=tutor.asked.length;
      await page.locator('#viewport').evaluate(el=>el.scrollTop=el.scrollHeight*0.8);
      await page.waitForTimeout(1200);
      assert.equal(await box.locator('.lecture .answer-core').textContent(),lecturedText,'暂停后不自动切讲新段');

      await box.getByLabel('接着问').fill('这段怎么理解？');
      await box.getByLabel('接着问').press('Enter');
      await box.locator('.answers').getByText(/追问回答/).waitFor();
      await box.locator('.answers .answer-origin').first().waitFor();
      assert.equal(await box.locator('.answers .answer-origin').first().isVisible(),true,'追问保留回原文出处');
      assert.ok(tutor.asked.length>pausedCount);

      // 点击回原文跳回对应段落并收起书童
      await box.locator('.answers .answer-origin').first().click();
      await page.locator('[data-located]').waitFor();

      await page.close();
    }finally{close();}
    console.log('✓ '+width+' 书童讲书、自动续讲、暂停追问与回原文');
  }

  // 生成中关窗：按讲解任务编号发送一次取消，不误停独立翻译，关闭后无迟到回填。
  for(const [width,hasTouch] of [[1440,false],[360,true]]){
    const cancelled=[];
    const {drive,tutor,origin,close}=await startPreview(0,{answer});
    tutor.models=['cli-sonnet','cli-astra'];
    drive.file('river','江畔小记 - 小舟.txt',['书名：江畔小记','作者：小舟','第一章 渡口',...paragraphs].join('\n'));
    try{
      const page=await browser.newPage({viewport:{width,height:hasTouch?780:860},hasTouch,isMobile:hasTouch});
      page.setDefaultTimeout(8000);
      page.on('pageerror',err=>errors.push(err.message));
      await page.route('**/api/v1/buddy/chat/reader/cancel',async route=>{
        cancelled.push(route.request().postDataJSON()?.id||'');
        await route.continue();
      });
      let holdLecture=true;
      await page.route('**/api/v1/buddy/chat/reader?*',async route=>{
        if(holdLecture)await new Promise(r=>setTimeout(r,1500));
        await route.continue();
      });
      await page.goto(origin+'/reading/');
      await page.getByRole('button',{name:'阅读《江畔小记》',exact:true}).click();
      await page.locator('#text p').first().waitFor();
      await page.waitForTimeout(300);

      const startLen=tutor.asked.length;
      await page.locator('#guide-options').click();
      await page.getByRole('button',{name:'跟段详讲'}).click();
      const box=page.locator('.tutor:not([hidden])');
      await box.waitFor();
      for(let i=0;i<30&&tutor.asked.length===startLen;i++)await page.waitForTimeout(50);
      const lectureId=tutor.asked.at(-1).body.id;
      await page.waitForTimeout(250);
      await box.getByRole('button',{name:'关闭小书童'}).click();
      await page.waitForTimeout(600);
      assert.deepEqual(cancelled,[lectureId],'生成中关窗只按讲解任务编号发送一次取消');
      assert.equal(await box.count(),0,'关窗后无讲解卡回填');

      // 关窗取消不影响独立逐句翻译照常工作
      holdLecture=false;
      await page.locator('#guide-options').click();
      for(const name of ['自选内容','逐句翻译','段落讲解','知识拓展'])await page.getByRole('button',{name,exact:true}).click();
      await page.keyboard.press('Escape');
      await page.locator('#translate').click();
      await page.locator('#text p').first().locator('[data-gloss]').first().waitFor();
      assert.deepEqual(cancelled,[lectureId],'独立逐句翻译未被误停');

      await page.close();
    }finally{close();}
    console.log('✓ '+width+' 生成中关窗取消讲书且不误停独立翻译');
  }

  // 独立场景：快速重开同段且取消延迟，同一旧编号只发一次取消，新编号不被取消且不复用旧回执。
  for(const [width,hasTouch] of [[1440,false],[360,true]]){
    const rapidCancelled=[];
    const {drive,tutor,origin,close}=await startPreview(0,{answer});
    tutor.models=['cli-sonnet','cli-astra'];
    drive.file('river','江畔小记 - 小舟.txt',['书名：江畔小记','作者：小舟','第一章 渡口',...paragraphs].join('\n'));
    try{
      const page=await browser.newPage({viewport:{width,height:hasTouch?780:860},hasTouch,isMobile:hasTouch});
      page.setDefaultTimeout(8000);
      page.on('pageerror',err=>errors.push(err.message));
      let holdLecture=true;
      await page.route('**/api/v1/buddy/chat/reader?*',async route=>{
        if(holdLecture)await new Promise(r=>setTimeout(r,1500));
        await route.continue();
      });
      await page.route('**/api/v1/buddy/chat/reader/cancel',async route=>{
        rapidCancelled.push(route.request().postDataJSON()?.id||'');
        await new Promise(r=>setTimeout(r,900));
        await route.continue();
      });
      await page.goto(origin+'/reading/');
      await page.getByRole('button',{name:'阅读《江畔小记》',exact:true}).click();
      await page.locator('#text p').first().waitFor();
      await page.waitForTimeout(300);

      const beforeRapid=tutor.asked.length;
      await page.locator('#guide-options').click();
      await page.getByRole('button',{name:'跟段详讲'}).click();
      const box=page.locator('.tutor:not([hidden])');
      await box.waitFor();
      for(let i=0;i<60&&tutor.asked.length===beforeRapid;i++)await page.waitForTimeout(50);
      assert.equal(tutor.asked.length,beforeRapid+1,'首次开讲只发出一条讲书请求');
      const oldId=tutor.asked.at(-1).body.id;
      await page.waitForTimeout(150);
      await box.getByRole('button',{name:'关闭小书童'}).click();

      // 立即重开同段并开讲（此时上一次取消仍在 900ms 延迟中）
      holdLecture=false;
      const beforeReopen=tutor.asked.length;
      await page.locator('#guide-options').click();
      await page.getByRole('button',{name:'跟段详讲'}).click();
      await box.waitFor();
      for(let i=0;i<60&&tutor.asked.length===beforeReopen;i++)await page.waitForTimeout(50);
      await box.locator('.lecture .answer-tools button[aria-expanded]').waitFor();
      await page.waitForTimeout(1100);
      assert.equal(tutor.asked.length,beforeReopen+1,'重开同段只发出一条新讲书请求');
      const newId=tutor.asked.at(-1).body.id;
      assert.notEqual(newId,oldId,'重开同段生成新编号，不复用已取消回执');
      assert.deepEqual(rapidCancelled,[oldId],'快速重开合并并发取消，同一旧编号只发一次');

      await page.close();
    }finally{close();}
    console.log('✓ '+width+' 快速重开合并并发取消且不复用旧回执');
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
