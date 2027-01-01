import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const {origin,drive,close}=await startPreview();
const browser=await chromium.launch({args:['--disable-gpu','--renderer-process-limit=1']});
try{
  const title='岸边的灯塔',story=['第一章 退潮','第二章 归港','第三章 远行'].map(h=>h+'\n'+
    '傍晚，海水渐渐退出了石阶。小舟把船系在木桩上，坐下来等灯塔亮起。\n'.repeat(40)).join('\n');
  drive.file('fixture',title+' - 林舟.txt','书名：'+title+'\n作者：林舟\n'+story);
  for(const [width,state,read,expected] of [[390,'complete',3,'小书童已读完整本书'],[1280,'complete',3,'小书童已读完整本书'],[320,'partial',1,'小书童已预读 1/3 章'],[375,'waiting',0,'小书童尚未开始预读'],[900,'unknown',0,'小书童预读状态未知']]){
    const page=await browser.newPage({viewport:{width,height:780}});
    let calls=0;
    await page.route('**/reader?study=*',route=>{
      calls++;
      return route.fulfill({json:{data:{study:{state,read,total:3}}}});
    });
    await page.goto(origin+'/reading/');
    await page.getByRole('button',{name:'阅读《'+title+'》',exact:true}).click({timeout:7000});
    await page.locator('#text p').first().waitFor({timeout:5000});
    await page.waitForTimeout(350);
    const status=page.locator('#study-status');
    if(process.argv[2])await page.screenshot({path:process.argv[2]+'/study-'+width+'.png'});
    assert.equal(calls,1);
    assert.equal(await status.textContent(),expected);
    assert.ok(await status.evaluate(n=>n.getBoundingClientRect().right<=innerWidth));
    await page.close();
  }
}finally{await browser.close();await close();}
