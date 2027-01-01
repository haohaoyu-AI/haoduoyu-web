import {openGuide} from './open-guide.mjs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const lines=['初令州试，及诏下，乃改由礼部会试。','雪塞道，行者止。'];
const notes=['起初由各州考试，诏令下达后改由礼部主持会试。','“乃改”点出转折，主持考试的机构变了。','会试是各地举人参加的中央考试。','雪堵住了道路，行人停了下来。'];
const answer=(_,body)=>!body.question.startsWith('随文陪读。')?'解释完毕。':body.quote.split('\n').map(line=>{
  const id=line.match(/【\d+】/)?.[0];
  if(!id)return '';
  return id+(line.includes('州试')?'译 '+notes[0]+'｜解 '+notes[1]+'｜拓 '+notes[2]:line.includes('雪塞')?'译 '+notes[3]:'译 天晴了。');
}).join('\n');
const browser=await chromium.launch();
try{
  // 故意让旧模型无视取消指令，并在新结果之后才返回。
  const probe=await browser.newPage();
  const bundle=await build({entryPoints:[fileURLToPath(new URL('../ui/inline-translation.mjs',import.meta.url))],
    write:false,bundle:true,format:'iife',globalName:'guide'});
  await probe.addScriptTag({content:bundle.outputFiles[0].text});
  await probe.setContent('<article><p>雪阻道。</p></article><button></button>');
  await probe.evaluate(()=>{
    const pending=[],text=document.querySelector('article'),button=document.querySelector('button');
    let level='适中';
    const guideUI=guide.inlineTranslation({text,button,attend(){},notify(){},layout:change=>change(),
      chat:{model:()=>'mock',ask:(fields,options)=>new Promise(resolve=>pending.push({fields,options,resolve}))},
      context:()=>({}),settings:()=>({mode:'自选',level,chosen:['逐句翻译','段落讲解']}),
      screen:()=>({lines:text.children,first:0,top:0,bottom:500})});
    window.requests=pending;
    window.change=value=>{level=value;guideUI.refresh();};
    guideUI.toggle();
  });
  await probe.waitForFunction(()=>requests.length===1);
  await probe.evaluate(()=>change('深入'));
  await probe.waitForFunction(()=>requests.length===2);
  assert.ok(await probe.evaluate(()=>requests[0].options.stop.aborted));
  await probe.evaluate(()=>requests[1].resolve({text:'【1】译 新讲解'}));
  await probe.locator('.guide-note').waitFor();
  await probe.evaluate(()=>requests[0].resolve({text:'【1】译 旧讲解'}));
  assert.equal(await probe.locator('.guide-note').getAttribute('data-note'),'新讲解');
  await probe.evaluate(()=>change('清淡'));
  await probe.waitForFunction(()=>requests.length===3);
  await probe.evaluate(()=>requests[2].resolve({text:'【1】译 半行｜拓 越界'}));
  await probe.waitForFunction(()=>!document.querySelector('button').hasAttribute('aria-busy'));
  assert.equal(await probe.locator('.guide-note').count(),0);
  await probe.evaluate(()=>change('清淡'));
  await probe.waitForFunction(()=>requests.length===4);
  assert.ok(await probe.evaluate(()=>requests[3].options.fresh));
  await probe.close();
  console.log('✓ 迟到回答、坏格式与同偏好重试');
  for(const [width,zoom,dark] of [[1440,1,false],[1063,1,false],[1360,1.25,true],[360,1,true]]){
    const {drive,tutor,origin,close}=await startPreview(0,{answer});
    try{
      tutor.models=['cli-astra'];
      drive.file('exam','试录 - 小舟.txt',['书名：试录','作者：小舟','第一章 雪中',...lines,...Array(35).fill('天晴。')].join('\n'));
      const page=await browser.newPage({viewport:{width,height:860},hasTouch:width===360,isMobile:width===360,colorScheme:dark?'dark':'light'});
      page.setDefaultTimeout(6000);
      await page.goto(origin+'/reading/');
      await page.getByRole('button',{name:'阅读《试录》'}).click();
      await page.locator('#text p').first().waitFor();
      await page.evaluate(z=>document.body.style.zoom=z,zoom);
      await page.waitForTimeout(400);
      if(dark){
        await page.click('#tune');
        await page.locator('#panel .option-row',{hasText:'纸张'}).getByRole('button',{name:'夜间',exact:true}).click();
        await page.click('#close');
        await page.locator('[data-theme=night]').first().waitFor({state:'attached'});
      }
      const original=await page.locator('#text').textContent();
      await openGuide(page);
      for(const name of ['自选内容','逐句翻译','完成'])await page.getByRole('button',{name,exact:true}).click();
      await page.locator('#translate').click();
      await page.mouse.move(1,1);
      await page.locator('.guide-note').first().waitFor();
      await page.locator('#toast').waitFor({state:'hidden'});
      assert.equal(await page.locator('#text').textContent(),original);
      const geometry=await page.evaluate(()=>{
        const rect=id=>document.getElementById(id).getBoundingClientRect();
        const edge=rect('text').right,end=rect('reader').right,cat=rect('reader-tutor'),a=rect('translate'),b=rect('guide-options');
        return {edge,end,cat:cat.x+cat.width/2,left:a.left,right:b.right,pose:document.querySelector('#reader-tutor .book-cat').dataset.pose};
      });
      const rows=await page.locator('#text p:nth-of-type(-n+2) .guide-note').evaluateAll(ns=>ns.map(n=>n.dataset.note));
      console.log(width,geometry,rows);
      if(process.env.READING_SHOTS)await page.screenshot({path:process.env.READING_SHOTS+'/multi-'+width+'.png'});
      if(width>860){
        const {edge,end,cat,left,right}=geometry;
        assert.ok(left>=edge&&right<=end&&Math.abs(cat-(edge+end)/2)<2&&Math.abs(cat-(left+right)/2)<2);
      }
      assert.equal(geometry.pose,'sit');
      assert.deepEqual(rows,notes);
      assert.equal(tutor.asked.filter(r=>/【\d+】[^\n]*州试/u.test(r.body.quote)).length,1,'首句只生成一次');
      if(width===1440){
        for(let i=0;i<3;i++){
          await page.locator('.guide-note').nth(i).click();
          const box=page.locator('.tutor:not([hidden])');
          const field=box.getByLabel('接着问');
          await field.fill('再解释一下'+i);
          const request=page.waitForRequest(r=>r.url().endsWith('/api/v1/buddy/chat/reader')&&r.method()==='POST');
          await field.press('Enter');
          const {quote}= (await request).postDataJSON();
          assert.ok(quote.includes(lines[0])&&quote.includes(notes[i]));
          for(const other of notes.filter(n=>n!==notes[i]))assert.ok(!quote.includes(other));
          await box.getByText('解释完毕。',{exact:true}).last().waitFor();
          await box.getByRole('button',{name:'关闭小书童'}).click();
        }
        await page.locator('#viewport').focus();
        await page.keyboard.press('t');
        await page.locator('#translate[aria-pressed=false]').waitFor();
        await page.mouse.move(2,2);
        await page.locator('#reader-tutor [data-pose=nap]').waitFor();
        assert.equal(await page.locator('.guide-note').count(),0);
      }
      await page.close();
    }finally{close();}
  }
}finally{await browser.close();}
