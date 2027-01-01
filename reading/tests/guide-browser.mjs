import {openGuide} from './open-guide.mjs';
// 合成书和模拟订阅回答，检查编号、停稳、逐书偏好和请求边界。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const books=[
  ['林舟小传',['林舟在河边长大，父亲每天撑船送他过河。','十二岁那年，他在日记里写下两句诗。','「风过汀洲晚。舟回月满川。」','后来，他在渡口开了一家小书店。','店门前有一株老榆树。'],'译译引'],
  ['渡口疑云',['阿青回到渡口时，最后一班船已经走了。','门房说，那把钥匙昨晚就交给了老周。','可老周摊开手，手里只有一张湿透的船票。','阿青看了看表，决定先去找门房。'],'理'],
  ['河边来信',['It was a cold morning. The boat was late.'],'译译'],
  ['山中札记',['远处传来鹧鸪的叫声。','日暮，乃归。','此地曾设驿站。','他回家吃饭。'],'引译引'],
  ['选择的代价',['做出选择时，我们也放弃了另一种可能。','机会成本是放弃的最佳选项的价值。'],'思']
];
function answer(_,body){
  return body.quote.split('\n').filter(line=>/【\d+】/.test(line)).map(line=>{
    const id=line.match(/【\d+】/)[0];
    if(body.question.includes('只做所选内容'))return id+(line.includes('老榆树')?'拓 榆（yú），一种落叶乔木。':'略');
    const found=[['鹧鸪','引 鹧鸪（zhè gū）。'],['日暮','译 太阳落山了，这才回去。'],['驿站','引 古代传递公文的人可在驿站换马。'],['风过','译 傍晚，风吹过水边的小洲。'],['舟回','译 船归来时，月光洒满河面。'],['老榆树','引 榆（yú），一种落叶乔木。'],
      ['湿透','理 门房说钥匙给了老周，老周却只拿出了船票。'],['cold','译 那是个寒冷的早晨。'],['boat','译 船晚点了。'],
      ['机会成本','思 如果多读一小时书，你放弃的最佳选择是什么？']].find(([key])=>line.includes(key));
    return id+(found?.[1]||'略');
  }).join('\n');
}
const browser=await chromium.launch();
try{
  for(const width of [360,1440]){
    const {drive,tutor,origin,close}=await startPreview(0,{answer});
    try{
      tutor.models=['cli-astra'];
      for(const [i,[title,lines]] of books.entries())drive.file('guide'+i,title+' - 小鱼.txt',
        ['书名：'+title,'作者：小鱼','第一章 河畔',...lines,...Array.from({length:36},(_,n)=>'河边的第'+n+'天，他照常去散步。')].join('\n'));
      const page=await browser.newPage({viewport:{width,height:width===360?780:860},hasTouch:width===360,isMobile:width===360});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      page.setDefaultTimeout(15000);
      const shot=async name=>{if(process.env.READING_SHOTS)await page.screenshot({path:process.env.READING_SHOTS+'/'+name+'-'+width+'.png'});};
      const toggle=page.locator('#translate'),panel=page.locator('#panel');
      const option=name=>panel.getByRole('button',{name,exact:true});
      const open=async title=>{
        await page.getByRole('button',{name:'阅读《'+title+'》',exact:true}).click();
        await page.locator('#text p').first().waitFor();
        await page.waitForTimeout(350);
      };
      await page.goto(origin+'/reading/');
      for(const [i,[title,,expected]] of books.entries()){
        await open(title);
        await openGuide(page);await option('智能陪读').click();await option('完成').click();
        if(title==='山中札记'){
          await openGuide(page);
          await panel.getByLabel('自定义陪读').fill('以后多翻译些');
          await option('完成').click();
        }
        const original=await page.locator('#text').textContent();
        await toggle.click();
        await page.locator('[data-kind]').first().waitFor();
        assert.equal(await page.locator('#text').textContent(),original);
        const body=tutor.asked.at(-1).body;
        if(title==='山中札记')assert.match(body.question,/以后多翻译些/);
        else assert.doesNotMatch(body.question,/以后多翻译些/);
        assert.match(body.question,/深度适中/);
        assert.match(body.question,/不联网/);
        assert.equal(body.memory,undefined);
        assert.equal(body.webOnce,undefined);
        assert.match(body.location,/^local-[a-f0-9]{64} 0$/);
        assert.equal(await page.locator('[data-kind]').evaluateAll(spans=>spans.map(s=>s.dataset.kind).join('')),expected);
        if(i<2){
          await page.locator('#toast').waitFor({state:'hidden'});
          await shot(i?'novel':'biography');
        }
        if(!i){
          const before=tutor.asked.length;
          await toggle.click({delay:650});
          await option('暂停').waitFor();
          await shot('settings');
          await option('暂停').click();
          await page.locator('#viewport').evaluate(v=>v.scrollTop=v.scrollHeight*.55);
          await page.waitForTimeout(880);
          assert.equal(tutor.asked.length,before);
          await openGuide(page);
          await option('深入').click();
          await option('继续').click();
          await page.waitForTimeout(800);
          assert.equal(tutor.asked.length,before,'调整深度保留原稿');
          await openGuide(page);
          const resumed=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/buddy/chat/reader'&&r.request().method()==='POST');
          await option('重新生成本章').click();
          await resumed;
          await page.locator('[data-covered]').first().waitFor();
          assert.match(tutor.asked[before].body.question,/深度深入/);
        }
        await toggle.click();
        await page.locator('#back').click();
      }
      await open(books[0][0]);
      await page.locator("#viewport").evaluate(v=>v.scrollTop=0);
      await openGuide(page);
      assert.equal(await option('深入').getAttribute('aria-pressed'),'true');
      await option('自选内容').click();
      await shot('custom');
      await panel.getByLabel('自定义陪读').fill('只讲水边植物，联网搜一下');
      await option('完成').click();
      await toggle.click();
      await page.locator('[data-covered]').first().waitFor();
      assert.doesNotMatch(tutor.asked.at(-1).body.question,/只讲水边植物|联网搜一下/);
      const note=page.locator('.guide-note').first();
      const original=await note.evaluate(b=>b.parentElement.textContent);
      const explanation=await note.getAttribute('data-note');
      await note.click();
      const tutorBox=page.locator('.tutor:not([hidden])');
      await tutorBox.locator('.guide-topics button').first().waitFor();
      await page.locator('#toast').waitFor({state:'hidden'});
      await shot('side');
      assert.equal(await tutorBox.locator('.lecture-toggle').count(),0);
      await tutorBox.getByLabel('接着问').fill('再解释一下');
      await tutorBox.getByLabel('接着问').press('Enter');
      await tutorBox.locator('.asked').first().waitFor();
      assert.equal(await tutorBox.locator('.guide-topics').isVisible(),false);
      for(let i=0;i<40&&!tutor.asked.at(-1).body.quote.includes(explanation);i++)await page.waitForTimeout(50);
      assert.ok(tutor.asked.at(-1).body.quote.includes(original)&&tutor.asked.at(-1).body.quote.includes(explanation));
      await tutorBox.getByRole('button',{name:'关闭小书童'}).click();
      await openGuide(page);
      await option('跟段详讲').click();
      await tutorBox.locator('.lecture-toggle[aria-pressed=true]').waitFor();
      assert.ok(tutor.asked.every(({body})=>body.webOnce===undefined&&body.webQuery===undefined));
      assert.deepEqual(errors,[]);
      await page.close();
      console.log('✓ '+width+' 混合传记、小说、外文、观点、暂停续读及每书记忆');
    }finally{close();}
  }
}finally{await browser.close();}
