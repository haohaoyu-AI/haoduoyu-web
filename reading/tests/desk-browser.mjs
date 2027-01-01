import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
const dir=process.argv[2]||'artifacts/desk';
await mkdir(dir,{recursive:true});
const {origin,drive,close}=await startPreview();
let browser;
try{
  drive.file('fixture','归舟 - 林月.txt','书名：归舟\n作者：林月\n第一章 海湾\n'+'归来的小船靠岸了。\n'.repeat(100));
  const actions=[],errors=[];
  let state='idle',activity=[];
  for(const width of [1280,390]){
    browser=await chromium.launch({args:['--disable-gpu','--single-process','--no-zygote']});
    const p=await browser.newPage({viewport:{width,height:844},isMobile:width<500,hasTouch:width<500});
    p.setDefaultTimeout(8000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('dialog',d=>d.accept());
    let id,reading,revoked=false,journalDate='2026-12-21';
    const entry='12345678-1111-2222-3333-123456789000';
    const date=new Date(Date.now()+28800000).toISOString().slice(0,8)+'01';
    await p.route('**/buddy/chat/reader**',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.pathname.endsWith('/desk')){
        const cmd=req.postDataJSON();
        if(cmd.action==='claim'&&actions.at(-1).action==='noteDetails'){
          assert.equal(cmd.id,actions.at(-1).id);
          if(revoked)return route.fulfill({status:409,json:{error:{code:'DESK_CHANGED'}}});
          return route.fulfill({json:{data:{details:{entry,version:3,preview:'今早在河边看到一群白鸟。',ideas:['你喜欢沿着河岸观鸟。'],questions:['还看到了哪些鸟？']}}}});
        }
        if(cmd.action==='claim')return route.fulfill({json:{data:{details:{date,read:['第一章 · 海湾'],ideas:['潮水决定了小船回港的时间。'],questions:['你更喜欢哪一段？']}}}});
        actions.push(cmd);
        if(['pause','resume'].includes(cmd.action)){
          state=cmd.action==='pause'?'paused':'idle';
          activity.unshift({at:date,action:cmd.action,state:state==='paused'?'paused':'resumed'});
        }
        if(cmd.action==='backfill'){
          const duplicate=activity[0]?.action==='backfill';
          if(duplicate)activity.shift();
          activity.unshift({at:date,action:cmd.action,state:'queued',duplicate});
        }
        return route.fulfill({json:{data:{state:'pending',id:cmd.id,secret:['journalDetails','noteDetails'].includes(cmd.action)?'fixture':undefined}}});
      }
      if(!url.searchParams.has('desk'))return route.continue();
      const last=actions.at(-1);
      const snapshot={at:date,state,current:id,actions:'refresh noteDetails journalDetails pause resume read priority pauseBook reread settings forbid backfill update'.split(' '),
        diary:['organized','pending','unread','forbidden','read'].map((state,i)=>({id:'a'.repeat(32),date:date.slice(0,9)+(i+1),state})),
        notes:state==='paused'||revoked?[]:['read','organized','unknown'].map((state,i)=>({
          id:i?entry.slice(0,-1)+i:entry,date:'2026-12-20',journalDate:i?undefined:journalDate,created_at:'2026-12-20T0'+(3-i)+':24:00Z',state,version:3,category:i===1?'work':'life'})),books:{[id]:{notes:['小船归港。']}},
        journal:[{date,read:['第一章 · 海湾'],ideas:['已整理 1 条'],questions:[]}],
        settings:{books:true,diary:false,notes:true,time:'08:30',amount:24000,model:'cli-astra'}};
      return route.fulfill({json:{data:{activity,available:true,base:last?.id||'',grant:'fixture',study:{[id]:{state:'partial',read:1,total:3},[reading]:{state:'partial',read:5,total:8}},
        ...(last?{receipt:{at:date,state:'done',action:last.action},snapshot}:{})}}});
    });
    await p.goto(origin+'/reading/');
    id=await p.getByRole('button',{name:'阅读《归舟》',exact:true}).getAttribute('data-book');
    assert.match(id,/^local-/);
    reading=await p.getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).getAttribute('data-book');
    assert.notEqual(reading,id);
    const btn=name=>p.locator('#panel').getByRole('button',{name,exact:true});
    await p.screenshot({path:dir+'/'+width+'-entry.png'});await p.click('#shelf-cat');
    await btn(width===390?'恢复':'暂停').waitFor();
    const shot=async name=>{
      assert.equal(await p.locator('#panel').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
      await p.screenshot({path:dir+'/'+width+'-'+name+'.png'});
    };
    const event=text=>p.locator('.reader-desk p').filter({hasText:text}).first().waitFor();
    const refresh=async()=>{
      await btn('重新查看').click();
      await p.getByText('等待书童回执…').waitFor({state:'hidden'});
      await p.locator('.reader-desk [role=status]').waitFor({state:'hidden'});
      assert.equal(await p.getByText(/查看近况 ·/).count(),0);
    };
    if(width===1280){
      await btn('暂停').click();await btn('恢复').waitFor();await event('暂停 · 已暂停');
      await refresh();await event('暂停 · 已暂停');await shot('pause');
      await p.click('#close');await p.click('#shelf-cat');await event('暂停 · 已暂停');
    }else if(width===390){
      await event('暂停 · 已暂停');await btn('恢复').click();await btn('暂停').waitFor();await event('恢复 · 已恢复');await shot('resume');
      for(let i=0;i<2;i++){
        await btn('日记').click();
        for(const input of await p.locator('.reader-desk input[type=date]').all())await input.fill('2026-12-18');
        await btn('补读').click();await p.getByText('等待书童回执…').waitFor({state:'hidden'});await event('补读 · 等待调度');await btn('近况').click();
      }
      await event('沿用原任务');await shot('queued');
      for(const [stage,title] of [['unknown','未确认'],['partial','部分完成'],['failed','执行失败'],['complete','已读完']]){
        activity[0].state=stage;
        await refresh();await event('补读 · '+title);await shot(stage);
      }
    }
    const card=p.locator('.desk-book');
    assert.match(await card.innerText(),/潮汐笔记[\s\S]*小书童预读 · 已读部分 · 5 \/ 8 节[\s\S]*你的阅读位置 · 第 1 节/);
    assert.equal(await card.locator('progress').getAttribute('max'),'8');
    // 验证四个字分别有可见白色笔画，不能只检查 DOM 里的书名。
    async function checkCover(){
      const glyphs=card.locator(':scope > span > b > span');
      assert.deepEqual(await glyphs.allTextContents(),Array.from('潮汐笔记'));
      for(const glyph of await glyphs.all()){
        const png=await glyph.screenshot();
        const painted=await p.evaluate(async encoded=>{
          const image=new Image();
          image.src='data:image/png;base64,'+encoded;
          await image.decode();
          const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
          ctx.drawImage(image,0,0);
          const pixels=ctx.getImageData(0,0,image.width,image.height).data;
          return pixels.filter((v,i)=>i%4===0&&v>185).length;
        },png.toString('base64'));
        assert.ok(painted>10,'书名每字都应有清晰笔画 '+painted);
      }
      for(const count of await card.locator('.desk-count').all())assert.equal(await count.evaluate(n=>n.getClientRects().length),1);
      console.log(p.viewportSize().width,'封面四字均有可见笔画，节数完整');
    }
    await checkCover();
    await shot('desk');
    await btn('书籍').click();await p.locator('.reader-desk summary').filter({hasText:'归舟'}).click();
    await p.getByText(/1\/3 章/).first().waitFor();await shot('books');
    await btn('日记').click();await p.locator('.desk-days button').first().click();await shot('calendar');
    if(width===1280){await btn('近况').click();await btn('恢复').click();await btn('暂停').waitFor();await event('恢复 · 已恢复');}
    await btn('碎碎念').click();
    assert.equal(await p.getByText(/今早在河边/).count(),0);
    await p.getByText(/工作 · 仅整理/).waitFor();await p.getByText(/生活 · 无法确认/).waitFor();
    await p.getByRole('button',{name:/生活 · 已读/}).click();
    await p.getByText('你喜欢沿着河岸观鸟。').waitFor();
    assert.deepEqual([actions.at(-1).entry,actions.at(-1).version],[entry,3]);
    const learning=p.getByText('学习日期 · 2026-12-21',{exact:true});
    await learning.waitFor();await shot('note');
    await p.click('#close');await p.click('#shelf-cat');
    await btn('暂停').waitFor();await btn('碎碎念').click();
    assert.equal(await learning.count(),0);
    await p.getByRole('button',{name:/生活 · 已读/}).click();
    await learning.waitFor();
    await p.getByRole('button',{name:/生活 · 已读/}).click();
    journalDate=undefined;
    await p.getByRole('button',{name:/生活 · 已读/}).click();
    await p.getByText('你喜欢沿着河岸观鸟。').waitFor();
    assert.equal(await p.getByText(/学习日期/).count(),0);
    await p.getByRole('button',{name:/生活 · 已读/}).click();
    assert.equal(await p.getByText(/今早在河边/).count(),0);
    revoked=true;
    await p.getByRole('button',{name:/生活 · 已读/}).click();
    await p.getByText(/未取得有效详情/).waitFor();
    assert.equal(await p.getByText(/今早在河边|你喜欢沿着河岸/).count(),0);
    revoked=false;
    if(width===1280){await btn('近况').click();await btn('暂停').click();await btn('恢复').waitFor();}
    await btn('学习日记').click();await p.locator('.reader-desk summary').click();await btn('查看当天详情').click();await p.getByText('你更喜欢哪一段？').waitFor();await shot('journal');
    await btn('安排').click();await shot('settings');
    const web=p.getByLabel('允许逐次确认后联网'),guide=p.getByLabel('允许随文陪读和逐句翻译');
    await web.waitFor();
    assert.equal(await web.isChecked(),width===1280);
    assert.equal(await guide.isChecked(),width===1280);
    if(width===1280){
      await web.uncheck();await guide.uncheck();await btn('保存开关').click();
      await p.getByText('已同步到账号',{exact:true}).waitFor();
    }
    await btn('保存开关').scrollIntoViewIfNeeded();await shot('controls');
    await btn('性格与记忆').click();await p.getByLabel('相处方式').waitFor();
    await p.click('#close');
    if(width===390){
      await p.setViewportSize({width:320,height:844});
      await p.click('#shelf-cat');await event('补读 · 已读完');
      assert.equal(await p.locator('#panel').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
      assert.equal(await p.getByText(/查看近况 ·/).count(),0);
      await checkCover();
      await p.screenshot({path:dir+'/320-desk.png',animations:'disabled'});
    }
    await browser.close();
  }
  assert.deepEqual(errors,[]);assert.deepEqual(actions.filter(x=>!['refresh','journalDetails','noteDetails'].includes(x.action)).map(x=>x.action),['pause','resume','pause','resume','backfill','backfill']);
}finally{await browser?.close();await close();}

