// 合成书，独立本机书房。持续滚动，切后台，换屏重开。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {sha} from './server-drive-fixture.mjs';
const {origin,drive,close}=await startPreview(),browser=await chromium.launch();
const body=['第一章 潮声',...Array.from({length:120},(_,i)=>'第'+i+'段。'+'落日照着河边的白杨，水鸟飞向山那边。'.repeat(i%6+1))].join('\n');
drive.file('anchor','海边日记 - 小舟.txt',body);
const id='local-'+sha(Buffer.from(body));
const progress=(page,id,whole=false)=>page.evaluate(async([id,whole])=>{
  for(const {name} of await indexedDB.databases()){
    if(!name.startsWith('hdy-reading-'))continue;
    const db=await new Promise(done=>{indexedDB.open(name).onsuccess=e=>done(e.target.result);});
    try{const rows=await new Promise(done=>{db.transaction('progress').objectStore('progress').getAll().onsuccess=e=>done(e.target.result);});
      const row=rows.find(r=>r.saved&&r.id===id);if(row)return whole?row:{chapter:row.chapter,offset:row.offset,reach:row.reach?.offset};}finally{db.close();}
  }
},[id,whole]);
try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(8000);
  const open=async()=>{
    await page.goto(origin+'/reading/');
    await page.locator('#books').getByRole('button',{name:'阅读《海边日记》',exact:true}).click();
    await page.locator('#text p').first().waitFor();
    await page.waitForTimeout(300);
  };
  await open();
  await page.evaluate(async()=>{
    for(let i=1;i<=20;i++){
      document.querySelector('#viewport').scrollTop=300*i;
      await new Promise(done=>setTimeout(done,100));
    }
  });
  const moving=await progress(page,id,true);
  assert.ok(moving?.anchor?.paragraph>0,'滚动中应已保存原文位置');
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await page.waitForTimeout(250);
  const saved=await progress(page,id,true);
  assert.ok(saved.offset>moving.offset);
  await page.goto('about:blank');
  await page.setViewportSize({width:1360,height:850});
  await open();
  const y=await page.locator('#text p').nth(saved.anchor.paragraph).evaluate(p=>p.getBoundingClientRect().top);
  assert.ok(y>-180&&y<180,'原文段落应在首屏顶部 '+y);
  console.log('✓ 连续滚动、关闭和跨屏恢复',moving.anchor,saved.anchor,y);
}finally{await browser.close();close();}
