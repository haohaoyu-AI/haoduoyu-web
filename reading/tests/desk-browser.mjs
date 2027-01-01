import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
const dir=process.argv[2]||'artifacts/desk';
await mkdir(dir,{recursive:true});
const {origin,drive,close}=await startPreview();
const browser=await chromium.launch({args:['--disable-gpu','--renderer-process-limit=1']});
try{
  drive.file('fixture','归舟 - 林月.txt','书名：归舟\n作者：林月\n第一章 海湾\n'+'归来的小船靠岸了。\n'.repeat(100));
  const actions=[],errors=[];
  let state='idle';
  for(const width of [1280,390]){
    const p=await browser.newPage({viewport:{width,height:844},isMobile:width<500,hasTouch:width<500});
    p.setDefaultTimeout(8000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('dialog',d=>d.accept());
    let id;
    const date=new Date(Date.now()+28800000).toISOString().slice(0,8)+'01';
    await p.route('**/buddy/chat/reader**',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.pathname.endsWith('/desk')){
        const cmd=req.postDataJSON();actions.push(cmd);
        if(cmd.action==='pause')state='paused';
        return route.fulfill({json:{data:{state:'pending',id:cmd.id}}});
      }
      if(!url.searchParams.has('desk'))return route.continue();
      const last=actions.at(-1);
      const snapshot={at:date,state,current:id,actions:'refresh pause resume read priority pauseBook reread settings forbid backfill update'.split(' '),
        diary:['organized','pending','unread','forbidden','read'].map((state,i)=>({id:'a'.repeat(32),date:date.slice(0,9)+(i+1),state})),
        notes:[{date,state:'organized',memory:['已整理 1 条']}],books:{[id]:{notes:['小船归港。']}},
        journal:[{date,read:['第一章 · 海湾'],ideas:['潮水决定了小船回港的时间。'],questions:['你更喜欢哪一段？']}],
        settings:{books:true,diary:false,notes:false,time:'08:30',amount:24000,model:'cli-astra'}};
      return route.fulfill({json:{data:{available:true,base:last?.id||'',grant:'fixture',study:{[id]:{state:'partial',read:1,total:3}},
        ...(last?{receipt:{at:date,state:'done',action:last.action},snapshot}:{})}}});
    });
    await p.goto(origin+'/reading/');
    id=await p.getByRole('button',{name:'阅读《归舟》',exact:true}).getAttribute('data-book');
    assert.match(id,/^local-/);
    const btn=name=>p.locator('#panel').getByRole('button',{name,exact:true});
    await p.click('#shelf-cat');
    await btn(width===1280?'暂停':'恢复').waitFor();
    const shot=async name=>{
      assert.equal(await p.locator('#panel').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
      await p.screenshot({path:dir+'/'+width+'-'+name+'.png'});
    };
    await shot('desk');
    if(width===1280){await btn('暂停').click();await btn('恢复').waitFor();}
    await btn('书籍').click();await p.locator('.reader-desk summary').filter({hasText:'归舟'}).click();
    await p.getByText(/1\/3 章/).first().waitFor();await shot('books');
    await btn('日记').click();await p.locator('.desk-days button').first().click();await shot('calendar');
    await btn('碎碎念').click();await p.locator('.reader-desk summary').click();await p.getByText('已整理 1 条').waitFor();
    await btn('学习日记').click();await p.locator('.reader-desk summary').click();await shot('journal');
    await btn('安排').click();await shot('settings');
    await btn('性格与记忆').click();await p.getByLabel('相处方式').waitFor();
    await p.click('#close');await p.close();
  }
  assert.deepEqual(errors,[]);assert.deepEqual(actions.map(x=>x.action),['refresh','pause','refresh']);
}finally{await browser.close();await close();}

