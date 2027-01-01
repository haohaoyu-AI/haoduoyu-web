// node tests/known-browser.mjs  小书童只讲真正读过的部分；按住说话每次各管各的麦克风。全是现编的数据和假麦克风。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {settled,watchEdges} from './edges.mjs';

/** 像人那样一屏一屏往下读，每屏停一停。screens 是最多读几屏。 */
export async function readThrough(page,screens=40){
  for(let i=0;i<screens;i++){
    await page.waitForTimeout(1350);
    const more=await page.evaluate(last=>{
      const view=document.querySelector('#viewport'),end=view.scrollTop+view.clientHeight>=view.scrollHeight-2;
      // 人只会翻过看见的那些：被两条栏和小按钮盖住的要扣掉。
      const {top,bottom}=window.edges?.()||{top:0,bottom:view.clientHeight};
      if(!end&&!last)view.scrollTop+=Math.min(view.clientHeight*.7,(bottom-top)*.9);
      return !end;
    },i+1===screens);
    if(!more)return;
  }
}
const number='一二三四五六七八',plain=Array.from({length:7},(_,i)=>['第'+number[i+1]+'章 行'+(i+2),
  ...Array.from({length:4},(_,k)=>'老周在第'+(i+2)+'站等船，这是标记'+(i+2)+'甲。海上起了雾，他把灯挂高了一点。第'+(k+1)+'盏。')]).flat();
// 第一章前面全是短对话，后面突然一大段：按字数或按位置估都会估过头。
const uneven=['书名：夜航船','作者：阿某','第一章 夜话',...Array.from({length:70},(_,i)=>'「老周，第'+(i+1)+'句。」'),
  '凶手就是管家老周。'+'雨一直下。'.repeat(500),'尾声提前说了：老周没有走。',...plain,
  '第九章 长信','阿满推门进来，看见桌上的信。'+'雨一直下。'.repeat(500)+'信是阿满自己写的。',
  '第十章 听潮',Array.from({length:110},(_,i)=>'第'+(i+1)+'声潮响。').join('')].join('\n');

async function known(browser,width,height,mobile){
  const {origin,tutor,drive,close}=await startPreview();
  drive.file('uneven','夜航船 - 阿某.txt',uneven);
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push(e.message));
  const box=page.locator('.tutor:not([hidden])');
  const chapter=async n=>{
    await page.click('#toc');
    await page.locator('#panel .chapters button').nth(n-1).click();
    await page.waitForFunction(n=>document.querySelector('#text small')?.textContent.startsWith('第 '+n+' / '),n);
  };
  const shut=async()=>{if(await box.count())await box.getByRole('button',{name:'关闭小书童'}).click();};
  // 点一次问一次，返回真正发出去的摘录。
  const ask=async(work,times=1)=>{
    const before=tutor.asked.length;
    await work();
    await box.getByRole('button',{name:'回答操作'}).last().waitFor();
    assert.equal(tutor.asked.length,before+times);
    return tutor.asked.at(-1).body.quote;
  };
  const recap=async(times=1)=>{
    await page.click('#reader-tutor');
    const quote=await ask(async()=>{
      await box.getByLabel('接着问').fill('概括读过的内容');
      await box.getByLabel('接着问').press('Enter');
    },times);
    return quote;
  };
  const follow=()=>ask(async()=>{
    const answers=await box.getByRole('button',{name:'回答操作'}).count();
    await box.getByLabel('接着问').fill('老周后来呢');
    await box.getByRole('button',{name:'问',exact:true}).click();
    await page.waitForFunction(n=>document.querySelectorAll('.tutor .answer').length>n,answers);
    await page.waitForFunction(n=>[...document.querySelectorAll('.tutor .answer-tools button')].filter(b=>b.textContent==='存笔记').length>n,answers);
  });
  const who=async()=>{
    // 选屏幕上最后一个看得见的「老周」。
    await page.evaluate(()=>{
      const edge=window.edges();
      const p=[...document.querySelectorAll('#text p')].filter(p=>{const r=p.getBoundingClientRect();return r.top>=edge.top&&r.bottom<=edge.bottom&&p.textContent.includes('老周');}).at(-1);
      const range=document.createRange(),from=p.firstChild.data.indexOf('老周');
      range.setStart(p.firstChild,from);range.setEnd(p.firstChild,from+2);
      getSelection().removeAllRanges();getSelection().addRange(range);
    });
    await page.locator('.pick-menu:not([hidden]) [data-act=word]').click();
    await box.getByRole('button',{name:'回答操作'}).first().waitFor();
    const sent=await ask(async()=>{
      await box.getByRole('button',{name:'这是谁 / 哪里'}).click();
      await page.waitForFunction(()=>[...document.querySelectorAll('.tutor .answer-tools button')].filter(b=>b.textContent==='存笔记').length===2);
    });
    return {sent,shown:await box.innerText()};
  };
  await watchEdges(page);
  await page.goto(origin+'/reading/');
  await page.locator('#books').getByRole('button',{name:'阅读《夜航船》',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#text small')?.textContent.startsWith('第 1 / '));

  // 读到第一章三成多：凶手那段还没露出来。
  await readThrough(page,2);
  const last=()=>page.evaluate(()=>{
    const edge=window.edges();
    return [...document.querySelectorAll('#text p')].findLastIndex(p=>p.getBoundingClientRect().bottom<=edge.bottom+1);
  });
  // 进度条收起后才露出来的那一段，也要停够才算。
  await settled(page);
  await page.waitForTimeout(1350);
  const seen=await last();
  assert.ok(seen>5&&seen<69,'停在短对话里 '+seen);
  let sent=await recap();
  assert.ok(sent.includes('第'+(seen+1)+'句')&&!sent.includes('第'+(seen+3)+'句')&&!/凶手|尾声/.test(sent),'回顾到停的那段为止');
  assert.ok(sent.includes('第1句'));
  assert.doesNotMatch(await follow(),/凶手|尾声/);
  await shut();
  let {sent:asked,shown}=await who();
  assert.doesNotMatch(asked+shown,/凶手|尾声/,'人物小卡：发出去的和页面上的都没有');
  await shut();

  // 读完二、三章，跳去第八章看一眼，再回第三章。
  await chapter(2);await readThrough(page);
  await chapter(3);await readThrough(page);
  await chapter(8);await readThrough(page);
  await chapter(3);
  await page.waitForTimeout(1300);
  sent=await recap();
  assert.match(sent,/标记2甲/);assert.match(sent,/标记3甲/);
  assert.doesNotMatch(sent,/标记[4-8]甲|凶手/,'后面看过一眼的、没读的都不带');
  const more=await follow();
  assert.match(more,/标记3甲/);assert.doesNotMatch(more.split('\n前面的问答')[0],/标记[4-8]甲|凶手/);
  await shut();
  ({sent:asked,shown}=await who());
  assert.match(asked,/标记[23]甲/);assert.doesNotMatch(asked+shown,/标记[4-8]甲|凶手|尾声/);
  await shut();

  // 跳过第四章读第五章：第四章不算读过。隔几天再打开也一样。
  await chapter(5);await readThrough(page);
  sent=await recap();
  assert.match(sent,/标记5甲/);assert.doesNotMatch(sent,/标记[4678]甲|凶手/);
  await shut();
  await page.click('#back');
  await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+3*86400000;});
  await page.locator('#books').getByRole('button',{name:'阅读《夜航船》',exact:true}).click();
  await page.locator('#text p').first().waitFor();
  assert.equal(await page.locator('#recall').isVisible(),false);
  sent=await recap(0);
  assert.match(sent,/标记5甲/);assert.doesNotMatch(sent,/标记[4678]甲|凶手/);
  await shut();
  // 一晃而过的不算：第六章翻开马上翻走。
  await page.click('#next');await page.waitForTimeout(150);await page.click('#next');
  await page.waitForTimeout(1400);
  sent=await recap();
  assert.match(sent,/标记7甲/);assert.doesNotMatch(sent,/标记6甲/);
  await shut();

  // 选中一句再问：这一段很长，后半截还没露出来。带到这句为止；点「本章概括」才发整章。
  await chapter(9);await page.waitForTimeout(1500);
  const choose=async(word,act)=>{
    await page.evaluate(word=>{
      const node=document.querySelector('#text p').firstChild,from=node.data.indexOf(word),range=document.createRange();
      range.setStart(node,from);range.setEnd(node,from+word.length);
      getSelection().removeAllRanges();getSelection().addRange(range);
    },word);
    const before=tutor.asked.length;
    await page.locator('.pick-menu:not([hidden]) [data-act='+act+']').click();
    await box.getByRole('button',{name:'回答操作'}).first().waitFor();
    return tutor.asked.slice(before).map(a=>a.body.quote).join('\n');
  };
  const chip=async name=>{
    const before=tutor.asked.length,cards=await box.getByRole('button',{name:'回答操作'}).count();
    if(!await box.getByRole('button',{name,exact:true}).isVisible())await box.getByRole('button',{name:'更多话题'}).click();
    await box.getByRole('button',{name,exact:true}).click();
    await page.waitForFunction(n=>[...document.querySelectorAll('.tutor .answer-tools button')].filter(b=>b.textContent==='存笔记').length>n,cards);
    return tutor.asked.slice(before).map(a=>a.body.quote).join('\n');
  };
  const near=await choose('看见桌上的信','ask');
  assert.match(near,/阿满推门进来，看见桌上的信。/);
  for(const text of [near,await chip('段落大意'),await chip('人物典故'),await chip('引申'),await follow()])
    assert.doesNotMatch(text,/雨一直下|自己写的/,'没读到的后半段不带');
  assert.match(await chip('本章概括'),/信是阿满自己写的/,'主人点了整章概括才发整章');
  await shut();
  assert.doesNotMatch(await choose('阿满','word'),/雨一直下|自己写的/);
  await shut();
  // 同一段里：开头看过，中间一下滑过去，再选后面的。滑过的那截不带，翻回去看过才算。
  await page.setViewportSize({width,height:420});
  await chapter(10);await page.waitForTimeout(1500);
  const roll=to=>page.evaluate(to=>{const v=document.querySelector('#viewport');v.scrollTop=to==='end'?v.scrollHeight:to;},to);
  await roll('end');await page.waitForTimeout(1500);
  const late=await choose('第109声','ask');
  assert.match(late,/第109声/);assert.doesNotMatch(late,/第(?:[4-7]\d|110)声/,'一下滑过去的中间那截不带');
  await shut();
  sent=await recap();
  assert.doesNotMatch(sent,/声潮响/,'没看全的这段不算读过');
  await shut();
  await roll(0);await readThrough(page);
  sent=await recap();
  assert.match(sent,/第55声/);
  await shut();
  await page.setViewportSize({width,height});
  assert.deepEqual(errors,[]);
  await context.close();close();
  console.log('✓ '+width+' 只讲读过的部分');
}

async function voice(browser,width,height,mobile){
  const {origin,speech,close}=await startPreview();
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,permissions:['microphone']});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push(e.message));
  // 开麦慢 0.4 秒；每一路都记下来，好数还有几路开着。55 秒的上限缩短了测。
  await page.addInitScript(()=>{
    const real=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices),timer=window.setTimeout;
    window.mic={wait:400,deny:false,limit:55000,tracks:[],asked:0,late:0};
    // 手机上停录到交出原声常要一两百毫秒，late 用来放慢这一步。
    const stop=Object.getOwnPropertyDescriptor(MediaRecorder.prototype,'onstop');
    Object.defineProperty(MediaRecorder.prototype,'onstop',{configurable:true,get:stop.get,set(run){stop.set.call(this,event=>window.mic.late?timer(()=>run(event),window.mic.late):run(event));}});
    navigator.mediaDevices.getUserMedia=async want=>{
      window.mic.asked++;
      await new Promise(done=>timer(done,window.mic.wait));
      if(window.mic.deny)throw new DOMException('no','NotAllowedError');
      const stream=await real(want);
      window.mic.tracks.push(...stream.getTracks());
      return stream;
    };
    window.setTimeout=(run,wait,...rest)=>timer(run,wait===55000?window.mic.limit:wait,...rest);
  });
  const live=()=>page.evaluate(()=>window.mic.tracks.filter(t=>t.readyState==='live').length);
  const set=values=>page.evaluate(values=>Object.assign(window.mic,values),values);
  const dialog=page.locator('dialog.companion'),hold=page.locator('.speak-hold'),thought=page.getByLabel('我的想法'),again=page.locator('.speak').getByRole('button',{name:'再试一次'});
  const said=n=>page.waitForFunction(n=>[...document.querySelectorAll('dialog.companion textarea')].some(t=>t.value.split('嘴上说的').length-1===n),n);
  const begin=async()=>{
    await page.waitForTimeout(500);
    await page.evaluate(()=>{
      const node=[...document.querySelectorAll('#text p')].map(p=>p.firstChild).find(n=>n?.data?.includes('孩子们在堤上')),range=document.createRange(),from=node.data.indexOf('孩子们在堤上');
      range.setStart(node,from);range.setEnd(node,from+6);
      node.parentElement.scrollIntoView({block:'center'});
      getSelection().removeAllRanges();getSelection().addRange(range);
    });
    await page.locator('.pick-menu:not([hidden]) [data-act=think]').click().catch(async e=>{if(process.env.SHOT)await page.screenshot({path:process.env.SHOT});throw e;});
    await hold.waitFor();
  };
  const down=async()=>{
    await hold.scrollIntoViewIfNeeded();
    const b=await hold.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();
  };
  const listening=()=>page.locator('.speak-hold[data-on]').waitFor();
  const press=async ms=>{await down();await listening();await page.waitForTimeout(ms);await page.mouse.up();};
  await page.goto(origin+'/reading/');
  await page.locator('#books').getByRole('button',{name:'阅读《潮汐笔记》',exact:true}).click();
  await page.getByRole('button',{name:'从头看'}).click();
  await page.getByRole('heading',{name:'第一章 退潮'}).waitFor();
  await begin();

  // 轻点一下，麦克风还没开好又按住说：松手后一路都不剩，也只转一次。
  await down();await page.waitForTimeout(80);await page.mouse.up();
  await page.waitForTimeout(100);
  await press(1300);
  await page.waitForTimeout(100);
  assert.equal(await live(),0,'松手后没有麦克风还开着');
  await said(1);
  await page.waitForTimeout(600);
  assert.equal(await live(),0);
  assert.equal(speech.heard.length,1,'没有重复转写');
  assert.equal(await page.evaluate(()=>window.mic.tracks.length),2,'两次各开各的');
  // 连点几下，谁也不录。
  for(let i=0;i<3;i++){await down();await page.waitForTimeout(60);await page.mouse.up();await page.waitForTimeout(40);}
  await page.waitForTimeout(900);
  assert.equal(await live(),0);assert.equal(speech.heard.length,1);
  await page.locator('.speak').getByText('按住不放，说完再松开').waitFor();
  // 系统取消、切到后台：马上停。说过的照样写成字。
  await down();await listening();await page.waitForTimeout(900);
  await hold.dispatchEvent('pointercancel');
  assert.equal(await live(),0,'系统取消');
  await said(2);await page.mouse.up();
  await down();await listening();await page.waitForTimeout(900);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  assert.equal(await live(),0,'切到后台');
  await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await page.mouse.up();
  // 回来时登录要重新确认，等确认完自己接着转，不用再点。
  await said(3);
  // 到时间自动停。
  await set({limit:1200});
  await down();await listening();
  await page.waitForFunction(()=>!document.querySelector('.speak-hold[data-on]'));
  assert.equal(await live(),0,'到时间');
  await page.mouse.up();await said(4);
  await set({limit:55000});
  assert.equal(speech.heard.length,4);

  // 正在转的时候点保存：不存，等写好了再存，两样都在。
  await thought.fill('打的字。');
  speech.wait=1800;
  await press(900);
  await dialog.getByRole('button',{name:'保存',exact:true}).click();
  await dialog.getByText('写好了再保存').waitFor();
  assert.ok(await dialog.isVisible());
  await said(1);
  speech.wait=0;
  assert.equal(await thought.inputValue(),'打的字。\n这是嘴上说的一句。');
  // 松手后马上又按住说：前一段还在转，第二段照样听完，转完接着转，不用点。每段只发一次。
  await thought.fill('');
  await set({wait:0,late:250});
  for(const slow of [2600,900]){                                                    // 前一段先后转完：松手以后，还按着的时候
    const before=speech.heard.length;
    speech.wait=slow;
    await press(900);
    await page.waitForTimeout(40);
    await down();await listening();await page.waitForTimeout(700);
    assert.equal(await page.locator('.speak-state').innerText(),'正在听…','按着说的时候一直写着正在听');
    await page.waitForTimeout(900);
    assert.equal(await page.locator('.speak-hold[data-on]').count(),1,'没有被提前打断');
    await page.mouse.up();
    await said(slow===2600?2:4);
    assert.equal(speech.heard.length,before+2);
    assert.ok(speech.heard.at(-1).length>1500,'第二段是完整的：'+speech.heard.at(-1).length);
    await page.waitForFunction(()=>!document.querySelector('.speak-hold').disabled&&!document.querySelector('.speak-state').textContent);
    assert.equal(await again.count(),0);
  }
  // 前一段没转成，也不耽误第二段；留下的那段再点一次就好。
  speech.wait=1200;speech.fail=1;
  await press(900);
  await page.waitForTimeout(40);
  await press(900);
  await said(5);
  await page.locator('.speak').getByText('前面有一段还没转成文字').waitFor();
  speech.wait=0;
  await again.click();
  await said(6);
  assert.equal(await again.count(),0);
  await set({wait:400,late:0});
  await thought.fill('打的字。\n这是嘴上说的一句。');
  // 没转成：误碰一下、麦克风被拒，都还能再试；再试只转原来那段。
  speech.fail=1;
  await press(900);
  await again.waitFor();
  await down();await page.waitForTimeout(60);await page.mouse.up();await page.waitForTimeout(700);
  await again.waitFor();
  await set({deny:true});
  await down();await page.locator('.speak').getByText('没有拿到麦克风').waitFor();await page.mouse.up();
  await again.waitFor();
  await set({deny:false});
  // 没转成时点保存、点关闭都先问，取消就还在。
  await dialog.getByRole('button',{name:'保存',exact:true}).click();
  await dialog.getByRole('button',{name:'只保存打好的字'}).waitFor();
  await dialog.getByRole('button',{name:'取消'}).click();
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await dialog.getByText(/还没有转成文字，现在关掉/).waitFor();
  await dialog.getByRole('button',{name:'取消'}).click();
  // 前面那段一直没转成，也不挡着后面说的。
  await press(900);
  await said(2);
  await page.locator('.speak').getByText('前面有一段还没转成文字').waitFor();
  const stuck=speech.heard.at(-2).size,heard=speech.heard.length;
  await again.click();
  await said(3);
  assert.equal(speech.heard.length,heard+1);
  assert.equal(speech.heard.at(-1).size,stuck,'再试的是原来那段');
  assert.equal(await again.count(),0);
  await dialog.getByRole('button',{name:'保存',exact:true}).click();
  await page.locator('#toast').getByText('已记下').waitFor();

  // 一个字没打，正在转就关：先问。麦克风还没开好就关掉：开好后马上放掉。
  await begin();
  speech.wait=2500;
  await press(900);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await dialog.getByRole('button',{name:'仍然关闭'}).click();
  await dialog.waitFor({state:'hidden'});
  speech.wait=0;
  await begin();
  await set({wait:900});
  await hold.focus();
  await page.keyboard.down('Enter');await page.waitForTimeout(80);
  await page.evaluate(()=>document.querySelector('dialog.companion header button').click());
  const leave=dialog.getByRole('button',{name:'仍然关闭'});
  if(await leave.isVisible())await leave.click();
  await page.waitForTimeout(1300);
  assert.equal(await live(),0,'关掉以后才开好的麦克风也放掉');
  await page.keyboard.up('Enter');
  assert.deepEqual(errors,[]);
  await context.close();close();
  console.log('✓ '+width+' 按住说话');
}
if(process.argv[1]?.endsWith('known-browser.mjs')){
  const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  try{
    for(const size of [[1360,900,false],[390,844,true]])if(!process.env.ONLY||process.env.ONLY===String(size[0])){
      if(process.env.PART!=='voice')await known(browser,...size);
      if(process.env.PART!=='known')await voice(browser,...size);
    }
  }finally{await browser.close();}
  process.exit(0);
}
