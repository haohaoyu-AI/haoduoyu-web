// node --test tests/tutor-browser.mjs  小书童的收发规则。合成页面，服务端由各用例给出。
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {readingQuestion} from '../question.mjs';
import {earlier,previous,prompts} from '../ui/prompts.mjs';

const base=new URL('../ui/',import.meta.url);
const css=await readFile(new URL('style.css',base),'utf8');
const script=(await build({stdin:{resolveDir:fileURLToPath(base),contents:`
  import {createUI} from './common.mjs';
  import {createChat} from './chat.mjs';
  import {createTutor} from './tutor.mjs';
  import {createNotebook} from './notebook.mjs';
  const root=document.body.attachShadow({mode:'open'});
  root.innerHTML='<style>'+window.css+'</style><main id="reading-app"><p id="toast" hidden></p><dialog id="panel"><button id="close"></button><div id="panel-body"></div></dialog></main>';
  let life;
  // 假的收发：每问一句记一条，字什么时候写出来、什么时候写完都由用例给。
  function pretend(){
    window.asked=[];window.halted=[];
    const real=createChat({scope:'pretend',signal:life.signal,check:async()=>true});
    return {...real,load:async()=>['cli-sonnet'],models:()=>['cli-sonnet'],model:()=>'cli-sonnet',halt:async()=>{halted.push(asked.findIndex(a=>a.state==='stopped'));},
      ask:(fields,{stop,tell,grow,fresh,pace})=>new Promise((resolve,reject)=>{
        const one={fields,fresh,pace,tell,grow,state:'open',
          done(text){one.state='done';resolve({text,model:'cli-sonnet',at:new Date().toISOString()});},
          fail(message,more){one.state='failed';reject(Object.assign(new Error(message),{friendly:true,...more}));}};
        asked.push(one);
        tell('已交给 Claude · Sonnet…');
        stop.addEventListener('abort',()=>{if(one.state==='open'){one.state='stopped';reject(new DOMException('停','AbortError'));}});
      })};
  }
  window.mount=(scope='test',live=false)=>{
    life?.abort();
    life=new AbortController();
    root.querySelectorAll('.tutor').forEach(n=>n.remove());
    const ui=createUI(root,life.signal),notebook=window.book=createNotebook({scope,signal:life.signal});
    const chat=live?pretend():createChat({scope,signal:life.signal,check:async()=>window.allowed});
    window.tutor=createTutor({ui,chat,notebook,scope,jump(){},...(window.lines?{library:async()=>window.lines}:{}),...(window.tone?{mind:{
      // 假的「相处方式」：问题后面多带一句。
      enrich:fields=>({fields:{...fields,question:fields.question+String.fromCharCode(10)+window.tone},personal:true,consent:{}}),command(){},learn(){},manage(){}}}:{})});
  };
  window.allowed=true;mount();
`},bundle:true,write:false,target:'chrome113'})).outputFiles[0].text;
let browser;
before(async()=>{browser=await chromium.launch();});
after(()=>browser.close());
const source={bookId:'local-a',title:'春日',author:'甲',chapter:1,chapterTitle:'第二章',offset:.4,paragraph:3,quote:'潮平两岸阔，风正一帆悬'};
// 合成服务端：results 依次是每次提问的结果，同一编号只收一次。
function service(results,{post,grant=()=>'g1'}={}){
  const sent=[],asked=[];
  return {sent,asked,respond:async route=>{
    const req=route.request(),id=new URL(req.url()).searchParams.get('id');
    if(req.method()==='POST'){
      const body=req.postDataJSON();
      assert.ok(!sent.some(p=>p.id===body.id),'同一编号不能再投');
      sent.push(body);
      return post?post(route,body,sent.length):route.fulfill({json:{data:{message:{id:body.id}}}});
    }
    if(!id)return route.fulfill({json:{data:{models:['cli-sonnet','cli-sol'],grant:grant()}}});
    asked.push(id);
    const n=sent.findIndex(p=>p.id===id);
    if(n<0||results[n]===undefined)return route.fulfill({json:{data:{id,found:false}}});
    if(results[n]==='down')return route.abort();
    return route.fulfill({json:{data:{id,found:true,model:sent[n].model,at:new Date().toISOString(),...results[n]}}});
  }};
}
async function setup(t,{respond},width=360,height=740){
  const page=await browser.newPage({viewport:{width,height}});
  page.setDefaultTimeout(6000);
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const url=route.request().url();
    if(url==='https://reader.test/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><body></body>'});
    if(url==='https://reader.test/reading/kitten.webp')return route.fulfill({contentType:'image/webp',path:fileURLToPath(new URL('kitten.webp',base))});
    if(url.startsWith('https://reader.test/api/v1/buddy/chat/reader'))return respond(route);
    errors.push(url);return route.abort();
  });
  const load=async()=>{
    await page.goto('https://reader.test/');
    await page.evaluate(value=>{window.css=value;},css);
    await page.addScriptTag({content:script});
  };
  await load();
  const box=page.locator('.tutor:not([hidden])');
  const open=(more={})=>page.evaluate(args=>{
    const {chapter,...rest}=args;
    tutor.open({...rest,...(chapter?{chapter:{label:'本章概括',text:async()=>chapter}}:{})});
  },{source,kind:'ask',sentence:source.quote,context:'他念道：'+source.quote+'。众人都笑了。',...more});
  const later=ms=>page.evaluate(ms=>{const now=Date.now;Date.now=()=>now()+ms;},ms);
  return {page,box,open,load,later,button:name=>box.getByRole('button',{name,exact:true})};
}
const done=answer=>({state:'done',answer});

test('打开只问选中的这一句；其余都等本人点；答过的直接拿来用',async t=>{
  const s=service([done('**江潮**涨平'),done('大意'),done('概括'),done('追问的回答'),done('新的')]);
  const {box,open,button}=await setup(t,s);
  await open({chapter:'整章的正文'});
  await box.getByText('江潮涨平').waitFor();
  assert.equal(s.sent.length,1);
  assert.deepEqual(Object.keys(s.sent[0]).sort(),['chapterTitle','id','model','question','quote','title']);
  assert.match(s.sent[0].quote,/^选中的话：潮平两岸阔[^]*所在段落：他念道/);
  assert.doesNotMatch(JSON.stringify(s.sent[0]),/整章的正文/);
  await button('段落大意').click();
  await box.getByText('大意',{exact:true}).waitFor();
  assert.ok(await button('段落大意').isDisabled());
  await button('本章概括').click();
  await box.getByText('概括',{exact:true}).waitFor();
  assert.equal(s.sent[2].quote,'整章的正文');
  await box.getByLabel('接着问').fill('谁写的？');
  await box.getByLabel('接着问').press('Enter');
  await box.getByText('追问的回答').waitFor();
  assert.match(s.sent[3].question,/^谁写的？/);
  await box.getByRole('button',{name:'关闭小书童'}).click();
  await open({chapter:'整章的正文'});
  await box.getByText('江潮涨平').waitFor();
  assert.equal(s.sent.length,4,'同一句再打开不重新提问');
  assert.equal(await box.locator('.answer').count(),4,'追问和点过的几样也都还在');
  assert.ok(await button('段落大意').isDisabled());
  await button('回答操作').first().click();
  await button('重新回答').click();
  await box.getByText('新的',{exact:true}).waitFor();
  assert.equal(s.sent.length,5);
});
test('查词带上所在句子；选了一段就挑生僻字词；回答可存笔记并标明是 AI 写的',async t=>{
  const s=service([done('jì\n雨停'),done('没有')]);
  const {page,box,open,button}=await setup(t,s);
  await open({kind:'word',source:{...source,quote:'霁'},sentence:'山雨初霁，雾慢慢散开。'});
  await box.getByText('雨停').waitFor();
  assert.equal(s.sent[0].quote,'山雨初霁，雾慢慢散开。');
  assert.match(s.sent[0].question,/^「霁」/);
  assert.deepEqual(await box.locator('.answer-text>p').allInnerTexts(),['jì','雨停']);
  await button('回答操作').first().click();
  await button('存笔记').click();
  await box.getByText('已存，标明是 AI 写的').waitFor();
  const [note]=await page.evaluate(()=>book.all());
  assert.equal(note.kind,'excerpt');
  assert.match(note.ai,/^Claude · Sonnet · [^]*雨停$/);
  assert.equal(note.thought,'');
  await open({kind:'word'});
  await box.getByText('没有',{exact:true}).waitFor();
  assert.match(s.sent[1].question,/每行一个/);
});
test('没有正文的书不提供段落和本章概括，写明只根据划线',async t=>{
  const s=service([done('解释'),done('你关注潮水')]);
  const {box,open,button}=await setup(t,s);
  await open({bodyless:true,context:source.quote,marks:['第一条划线','第二条划线']});
  await box.getByText('解释',{exact:true}).waitFor();
  await box.getByText(/我没有正文，只看过你的划线/).waitFor();
  assert.equal(await button('段落大意').count()+await button('本章概括').count(),0);
  await button('本章划线讲什么').click();
  await box.getByText('你关注潮水').waitFor();
  assert.equal(s.sent[1].quote,'第一条划线\n第二条划线');
  assert.match(s.sent[1].question,/不是全文/);
});
test('发出时断线只查原编号，不重投；关掉再打开也接着取回',async t=>{
  const results=['down'],s=service(results,{post:route=>route.abort()});
  const {box,open,load,page}=await setup(t,s);
  await open();
  await box.getByText(/正在核对，不会重发|正在查原来的回答/).waitFor();
  await box.getByRole('button',{name:'关闭小书童'}).click();
  await load();
  results[0]=done('取回来了');
  await open();
  await box.getByText('取回来了').waitFor();
  assert.equal(s.sent.length,1);
  assert.ok(s.asked.every(id=>id===s.sent[0].id));
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hdy-reading-ask-')).length),0);
});
test('失败原因说人话：额度用完可换模型再问；没送到的半分钟后由本人再点，收到过的满四分钟才放行',async t=>{
  const s=service([{state:'failed',why:'cli-quota'},done('换了模型')]);
  const {box,open,button}=await setup(t,s);
  await open();
  await box.getByText(/额度用完了/).waitFor();
  await box.getByLabel('小书童设置').click();
  await box.getByLabel('用哪个模型回答').selectOption('cli-sol');
  await button('再试一次').click();
  await box.getByText('换了模型').waitFor();
  assert.deepEqual(s.sent.map(x=>x.model),['cli-sonnet','cli-sol']);
  for(const [post,again] of [[route=>route.abort(),1],[undefined,0]]){
    const s=service([],{post}),{page,box,open,button,later}=await setup(t,s);
    await open();
    await box.getByText(/不会重发|正在想/).first().waitFor();
    await later(again?31000:200000);
    if(!again){await page.waitForTimeout(3000);assert.equal(await button('重新问一次').count(),0,'收到过的还得等');await later(41000);}
    await box.getByText(again?/没有送到，请再点一次/:/查不到原来的回答，不会自动重发/).waitFor();
    assert.equal(await button('再试一次').count(),again);
    assert.equal(await button('重新问一次').count(),1-again);
    assert.equal(s.sent.length,1);
    if(again)continue;
    await button('重新问一次').click();
    await box.getByText('正在想…').waitFor();
    while(s.sent.length<2)await page.waitForTimeout(30);
    assert.notEqual(s.sent[0].id,s.sent[1].id);
  }
});
test('原文里看不见的控制符和方向符先去掉再发，看得见的字不变',async t=>{
  const s=service([done('好')]),{box,open}=await setup(t,s);
  const quote='潮\u202e平\u0007两岸\u2069阔\n风正';
  await open({source:{...source,quote}});
  await box.getByText('好',{exact:true}).waitFor();
  assert.equal(s.sent[0].quote.replace(/[\u202a-\u202e\u2066-\u2069\x07]/g,''),s.sent[0].quote);
  assert.ok(s.sent[0].quote.includes('潮平两岸阔\n风正'));
});
test('登录没确认、服务端拒绝时都不留回执，能再点',async t=>{
  let refuse=true;
  const s=service([undefined,done('这次好了')],{post:(route,body)=>refuse?route.fulfill({status:409,json:{error:{code:'CHAT_OFFLINE'}}}):route.fulfill({json:{data:{message:{id:body.id}}}})});
  const {page,box,open,button}=await setup(t,s);
  await page.evaluate(()=>{window.allowed=false;});
  await open();
  await box.getByText(/无法确认登录，这次没有发送/).waitFor();
  assert.equal(s.sent.length,0);
  await page.evaluate(()=>{window.allowed=true;});
  await button('再试一次').click();
  await box.getByText(/现在不在线/).waitFor();
  refuse=false;
  await button('再试一次').click();
  await box.getByText('这次好了').waitFor();
  assert.equal(s.sent.length,2);
});
test('连点两个按钮会排队，一次只发一句；换账号后旧面板不再动',async t=>{
  const results=[{state:'taken'}],s=service(results);
  const {page,box,open,button}=await setup(t,s);
  await open();
  await box.getByText('正在想…').waitFor();
  await button('人物典故').click();
  await button('引申').click();
  await box.getByText('排队中…').first().waitFor();
  await page.waitForTimeout(400);
  assert.equal(s.sent.length,1);
  // 排着队时点停下，马上就停，不等前面那句。
  const last=box.locator('.answer').last();
  await last.getByRole('button',{name:'停下'}).click();
  await last.getByText('已停下').waitFor({timeout:1000});
  assert.ok(await box.locator('.answer').first().getByText('正在想…').isVisible(),'前面那句照常');
  results.splice(0,1,done('一'),done('二'),done('三'));
  for(const text of ['一','二'])await box.getByText(text,{exact:true}).waitFor();
  assert.equal(s.sent.length,2,'停下的没有发出去');
  await last.getByRole('button',{name:'重来'}).click();
  await box.getByText('三',{exact:true}).waitFor();
  assert.equal(s.sent.length,3);
  await page.evaluate(()=>mount('other'));
  assert.equal(await box.count(),0);
  await open();
  await page.waitForFunction(()=>Object.keys(localStorage).some(k=>k.includes('-other-')));
});
test('手机上面板在下方、不横向溢出，电脑上在右侧；Esc 关闭',async t=>{
  const s=service([done('好')]);
  const {page,box,open}=await setup(t,s,320,480);
  await open();
  await box.getByText('好',{exact:true}).waitFor();
  assert.ok(await box.evaluate(n=>n.scrollWidth<=n.clientWidth&&n.getBoundingClientRect().left===0&&n.getBoundingClientRect().top>100));
  await page.setViewportSize({width:1280,height:800});
  assert.ok(await box.evaluate(n=>n.getBoundingClientRect().left>800));
  await box.getByLabel('接着问').press('Escape');
  assert.equal(await box.count(),0);
});

// 下面几条用假的收发，字一点点给。
async function writing(t,width=390,height=844){
  const s=service([]),all=await setup(t,s,width,height),{page,box}=all;
  await page.evaluate(()=>mount('test',true));
  const nth=async n=>{await page.waitForFunction(n=>asked.length>n,n);return n;};
  return {...all,nth,asked:()=>page.evaluate(()=>asked.map(({fields,pace,fresh,state})=>({...fields,pace,fresh:!!fresh,state}))),
    grow:async(text,n=0)=>page.evaluate(([n,text])=>asked[n].grow(text),[await nth(n),text]),
    done:async(text,n=0)=>page.evaluate(([n,text])=>asked[n].done(text),[await nth(n),text]),
    fail:async(message,n=0,more={})=>page.evaluate(([n,message,more])=>asked[n].fail(message,more),[await nth(n),message,more]),
    saved:scope=>page.evaluate(async scope=>{
      const db=await new Promise(r=>{indexedDB.open('hdy-answers-'+scope,1).onsuccess=e=>r(e.target.result);});
      try{return await new Promise(r=>{db.transaction('answers').objectStore('answers').getAll().onsuccess=e=>r(e.target.result);});}finally{db.close();}
    },scope||'test'),
    top:locator=>locator.evaluate(n=>Math.round(n.getBoundingClientRect().top))};
}
const model='潮水涨满，两岸更开阔。\n· 「潮平」是水面和岸齐平\n· 「悬」是高高挂着\n\n这两句写的是顺风顺水的早晨。';
test('边写边显示：先露核心回答，正在选的字不丢，不自己滚动，写完以最终内容为准',async t=>{
  const {page,box,open,button,grow,done,nth,top}=await writing(t,390,560);
  await open({chapter:'整章'});
  await nth(0);
  await box.getByText('正在想…').waitFor();
  assert.ok(await button('停下').isVisible());
  await grow('潮水涨');
  await box.locator('.answer-core').getByText('潮水涨',{exact:true}).waitFor();
  await grow('潮水涨满，两岸更开');
  const core=box.locator('.answer-core'),at=await top(core);
  await core.evaluate(n=>{window.kept=n.lastChild;const range=document.createRange();range.setStart(n.lastChild,0);range.setEnd(n.lastChild,4);getSelection().removeAllRanges();getSelection().addRange(range);});
  await box.locator('.tutor-body').evaluate(n=>{window.rolled=0;n.addEventListener('scroll',()=>{window.rolled++;});});
  for(let n=10;n<model.length;n+=5)await grow(model.slice(0,n));
  assert.equal(await box.locator('.answer-text>p').count(),3);
  assert.equal(await box.getByText('这两句写的是').isVisible(),true,'说明直接展开');
  assert.equal(await button('存笔记').count()+await button('复制').count()+await button('回答操作').count(),0,'没写完不能存');
  assert.equal(await core.evaluate(n=>n.lastChild===window.kept),true,'没有重画');
  assert.equal(await page.evaluate(()=>String(getSelection())),'潮水涨满');
  await done(model.replace('早晨','清晨'));
  await button('回答操作').waitFor();
  assert.equal(await page.evaluate(()=>String(getSelection())),'潮水涨满');
  assert.equal(await top(core),at,'从头到尾没有挪位');
  assert.equal(await page.evaluate(()=>window.rolled),0,'没有自己滚动');
  assert.equal(await button('停下').count(),0);
  await box.getByText('这两句写的是顺风顺水的清晨。').waitFor();
  assert.equal(await box.locator('h3').count(),0,'第一张不写标题');
});
test('停下：写出来的留着、注明没写完，不能存也不进缓存；可以重来',async t=>{
  const {page,box,open,button,grow,done,asked,saved,nth}=await writing(t);
  const halt=()=>box.locator('.answer').first().getByRole('button',{name:'停下'}).click();
  await open();
  await grow('潮水涨满，两岸');
  await button('人物典故').click();
  await nth(1);
  await halt();
  await box.getByText('停在这里，没有写完').waitFor();
  await box.getByText('潮水涨满，两岸').waitFor();
  assert.equal((await asked())[0].state,'stopped');
  assert.equal((await asked())[1].state,'open','只停这一句');
  assert.deepEqual(await page.evaluate(()=>halted),[0]);
  assert.equal(await button('存笔记').count()+await button('复制').count(),0);
  assert.ok((await saved()).every(r=>r.items.every(i=>!i.text&&!i.part)),'缓存里没有半截的');
  // 停在半截时接着问，带上已经看到的那截，写明没有写完；存下来的只有问句。
  await box.getByLabel('接着问').fill('开阔在哪？');
  await box.getByLabel('接着问').press('Enter');
  await nth(2);
  assert.match((await asked())[2].quote,/答（没有写完）：潮水涨满，两岸$/);
  assert.deepEqual((await saved()).flatMap(r=>r.items.filter(i=>i.mine).map(i=>[i.label,i.text,i.part])),[['开阔在哪？','',undefined]]);
  await page.evaluate(()=>{asked[2].done('在水面。');});
  await box.getByText('在水面。').waitFor();
  await button('重来').click();
  await grow('这回',3);
  await done(model,3);
  await button('回答操作').nth(1).waitFor();
  assert.deepEqual((await saved()).flatMap(r=>r.items.map(i=>i.text)).filter(Boolean),[model,'在水面。']);
  // 重新回答时停下，原来那份还能看回来，也没有被盖掉。
  await button('回答操作').first().click();
  await button('重新回答').click();
  await grow('换一种',4);
  assert.equal((await asked())[4].fresh,true);
  await halt();
  await button('看原来的回答').click();
  await box.getByText('潮水涨满，两岸更开阔。').waitFor();
  await button('回答操作').first().click();
  await button('重新回答').click();
  await nth(5);
  await halt();
  await box.getByText('已停下').waitFor();
  await box.getByText('潮水涨满，两岸更开阔。').waitFor();
  assert.ok(await button('回答操作').first().isVisible(),'一个字没写就停下，直接回到原来的');
  assert.deepEqual((await saved()).flatMap(r=>r.items.map(i=>i.text)).filter(Boolean),[model,'在水面。']);
});
test('写到一半断了，写出来的留着，说明没写完，能再试',async t=>{
  const {box,open,button,grow,fail,done}=await writing(t);
  await open();
  await grow('潮水涨满，两岸更开阔。'.repeat(60));
  await fail('这次没有答成，可以再问一次');
  await box.getByText('这次没有答成，可以再问一次。上面没有写完').waitFor();
  assert.equal(await button('存笔记').count(),0);
  assert.ok(await box.evaluate(b=>b.querySelector('.answer-live button').getBoundingClientRect().bottom<=b.querySelector('.tutor-body').getBoundingClientRect().bottom),'写得再长，原因和再试一次也露在外面');
  await button('再试一次').click();
  await done(model,1);
  await box.getByText('潮水涨满，两岸更开阔。').waitFor();
  assert.equal(await box.locator('.answer-wait').isVisible(),false);
});
test('刚翻到就问，写到一半关掉；再打开时上文变长了，也接着取同一问',async t=>{
  const results=[{state:'taken'},{state:'taken'}],s=service(results),{page,box,load}=await setup(t,s);
  const shut=()=>box.getByRole('button',{name:'关闭小书童'}).click();
  const open=(context,quote=source.quote)=>page.evaluate(([source,context])=>tutor.open({source,context}),[{...source,quote},context]);
  const sent=async n=>{for(let i=0;s.sent.length<n&&i<200;i++)await page.waitForTimeout(30);assert.equal(s.sent.length,n);};
  const story=box.getByRole('button',{name:'人物典故'}),forget=()=>page.evaluate(()=>{for(const k of Object.keys(localStorage))if(k.startsWith('hdy-reading-ask-'))localStorage.removeItem(k);});
  await open('潮平两岸阔，风正一帆悬。');
  await sent(1);await page.waitForTimeout(200);
  await shut();
  await open('客路青山外，行舟绿水前。潮平两岸阔，风正一帆悬。');
  await box.getByText('正在想…').waitFor();
  results[0]=done('船走得很稳');
  await box.getByText('船走得很稳').waitFor();
  assert.equal(s.sent.length,1);
  // 点出来的那几样也一样，刷新以后也认得。
  await story.click();
  await sent(2);await page.waitForTimeout(200);
  await shut();await load();
  await open('海日生残夜，江春入旧年。客路青山外，行舟绿水前。潮平两岸阔，风正一帆悬。');
  await box.getByText('正在想…').waitFor();
  results[1]=done('写的是北固山');
  await box.getByText('写的是北固山').waitFor();
  await box.getByText('船走得很稳').waitFor();
  assert.equal(s.sent.length,2);
  await shut();
  // 回执没有了：一打开就讲的那句照常再问，点出来的不自己重问，按钮还能点。
  results.push({state:'taken'},{state:'taken'},{state:'taken'});
  await open('海日生残夜，江春入旧年。','海日生残夜');
  await sent(3);await page.waitForTimeout(200);
  await shut();await forget();
  await open('海日生残夜，江春入旧年。','海日生残夜');
  await sent(4);
  results[3]=done('天亮了');
  await box.getByText('天亮了').waitFor();
  await story.click();
  await sent(5);await page.waitForTimeout(200);
  await shut();await forget();
  await open('海日生残夜，江春入旧年。','海日生残夜');
  await box.getByText('天亮了').waitFor();
  await page.waitForTimeout(400);
  assert.equal(s.sent.length,5);
  assert.ok(await story.isEnabled());
});
test('书童说说有什么关系：写到一半关掉再开，照样接着取；接着讲深一点也一样',async t=>{
  const results=[done('船走得很稳'),{state:'taken'},{state:'taken'}],s=service(results),{page,box,open,load,button}=await setup(t,s);
  const shut=()=>box.getByRole('button',{name:'关闭小书童'}).click();
  const lines=()=>page.evaluate(source=>{window.lines=[{title:'江行小记',text:'两岸潮平，风正帆悬，船像停在镜子里。',date:'',source}];mount();},source);
  const sent=async n=>{for(let i=0;s.sent.length<n&&i<200;i++)await page.waitForTimeout(30);assert.equal(s.sent.length,n);};
  await lines();await open();
  await box.getByText('船走得很稳').waitFor();
  await button('更多话题').click();
  await button('别处划过的').click();
  await button('书童说说有什么关系').click();
  await sent(2);await page.waitForTimeout(200);
  await shut();await load();await lines();await open();
  await box.getByText('正在想…').waitFor();
  results[1]=done('都写水面开阔');
  await box.getByText('都写水面开阔').waitFor();
  assert.equal(await box.getByText('网络不稳').count(),0);
  assert.equal(s.sent.length,2);
  await shut();
  // 另一处同样的字：答好了接着讲深一点，也是写到一半关掉。
  const other={source:{...source,paragraph:9}},card=box.locator('.answer',{hasText:'都写水面开阔'});
  await open(other);
  await button('更多话题').click();
  await button('别处划过的').click();
  await button('书童说说有什么关系').click();
  await card.waitFor();
  await card.getByRole('button',{name:'回答操作',exact:true}).click();
  await card.getByRole('button',{name:'讲深一点'}).click();
  await sent(3);await page.waitForTimeout(200);
  await shut();await open(other);
  results[2]=done('一个写行船，一个写停船');
  await box.getByText('一个写行船，一个写停船').waitFor();
  assert.equal(s.sent.length,3);
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hdy-reading-ask-')).length),0,'取回来以后回执就清掉');
});
test('第一句停下以后点了别的，写到一半关掉再开：正在写的不停掉，也不自己重问第一句',async t=>{
  const results=[{state:'taken'},{state:'taken'}],s=service(results),{page,box,open,button}=await setup(t,s);
  const sent=async n=>{for(let i=0;s.sent.length<n&&i<200;i++)await page.waitForTimeout(30);assert.equal(s.sent.length,n);};
  await open();await sent(1);await page.waitForTimeout(200);
  await box.locator('.answer').first().getByRole('button',{name:'停下'}).click();
  await box.getByText('已停下').waitFor();
  // 网站答应停下以后，这一句的回执就没有了。
  await page.evaluate(()=>{for(const k of Object.keys(localStorage))if(k.startsWith('hdy-reading-ask-'))localStorage.removeItem(k);});
  await button('人物典故').click();
  await sent(2);await page.waitForTimeout(200);
  await box.getByRole('button',{name:'关闭小书童'}).click();
  await open();
  await box.getByText('上次没有等到回答').waitFor();
  results[1]=done('写的是北固山');
  await box.getByText('写的是北固山').waitFor();
  assert.equal(s.sent.length,2,'没有多问');
  assert.equal(await box.locator('.answer').first().getByRole('button',{name:'再试一次'}).count(),1,'第一句由本人决定');
});
test('对着整本书连着问两句再关掉：正在写的那句接着取，后一句点再试也不停掉它、不多问',async t=>{
  const results=[{state:'taken'}],s=service(results),{page,box}=await setup(t,s);
  const sent=async n=>{for(let i=0;s.sent.length<n&&i<200;i++)await page.waitForTimeout(30);assert.equal(s.sent.length,n);};
  const whole=()=>page.evaluate(source=>tutor.open({kind:'book',source:{...source,quote:'',paragraph:null},tools:[],background:async()=>'读过的部分'}),source);
  const ask=async text=>{await box.getByLabel('接着问').fill(text);await box.getByLabel('接着问').press('Enter');await page.waitForTimeout(250);};
  await whole();
  await ask('讲什么？');await sent(1);await ask('谁写的？');await sent(1);
  await box.getByRole('button',{name:'关闭小书童'}).click();await page.waitForTimeout(200);await whole();
  await box.getByText('正在想…').waitFor();
  assert.equal(await box.getByText(/^以前问过的/).count(),0,'两句都直接摆出来');
  await box.locator('.answer',{hasText:'谁写的？'}).getByRole('button',{name:'再试一次'}).click();await page.waitForTimeout(300);
  await sent(1);
  results.push({state:'taken'});results[0]=done('讲潮水');
  await box.getByText('讲潮水').waitFor();
  await sent(2);results[1]=done('甲写的');
  await box.getByText('甲写的').waitFor();
  assert.deepEqual([s.sent.length,s.sent.filter(q=>q.question.startsWith('讲什么')).length],[2,1],'第一句只问过一次');
});
test('同样的话打过两遍、第一遍没答成：再打开接着取，两张都写上，一次不多问；隔久了重试的也直接摆出来',async t=>{
  const quota={state:'failed',why:'cli-quota'},results=[quota,{state:'taken'}],s=service(results),{page,box,later,button}=await setup(t,s);
  const sent=async n=>{for(let i=0;s.sent.length<n&&i<200;i++)await page.waitForTimeout(30);assert.equal(s.sent.length,n);};
  const whole=()=>page.evaluate(source=>tutor.open({kind:'book',source:{...source,quote:'',paragraph:null},tools:[],background:async()=>'读过的部分'}),source);
  const ask=async text=>{await box.getByLabel('接着问').fill(text);await box.getByLabel('接着问').press('Enter');};
  const shut=()=>box.getByRole('button',{name:'关闭小书童'}).click();
  await whole();
  await ask('讲什么？');await sent(1);await button('再试一次').waitFor();
  await ask('讲什么？');await sent(2);await page.waitForTimeout(200);
  await shut();await whole();
  await box.getByText('正在想…').first().waitFor();
  results[1]=done('讲潮水');
  await box.getByText('讲潮水').nth(1).waitFor();
  await page.waitForTimeout(500);
  assert.equal(s.sent.length,2,'什么都没点，不多问');
  await shut();
  // 没答成，隔了十几分钟才重试，写到一半关掉：还是直接摆出来，再问别的排在后面。
  results.push(quota,{state:'taken'});
  await whole();
  await ask('谁写的？');await sent(3);await button('再试一次').waitFor();
  await later(660000);
  await button('再试一次').click();await sent(4);await page.waitForTimeout(200);
  await shut();await whole();
  await box.getByText('正在想…').waitFor();
  assert.ok(await box.locator('.answer',{hasText:'谁写的？'}).isVisible());
  results[3]=done('甲写的');
  await box.getByText('甲写的').waitFor();
  assert.equal(s.sent.length,4);
});
test('接着取的时候设备授权刚好变了：再试一次还是取原来那句，不换成新的一问',async t=>{
  const results=[{state:'taken'}],s=service(results),{page,box,button}=await setup(t,s);
  const open=context=>page.evaluate(([source,context])=>tutor.open({source,context}),[source,context]);
  await open('潮平两岸阔，风正一帆悬。');
  for(let i=0;!s.sent.length&&i<200;i++)await page.waitForTimeout(30);
  await page.waitForTimeout(200);
  await box.getByRole('button',{name:'关闭小书童'}).click();
  let once=true;
  await page.route('https://reader.test/api/v1/buddy/chat/reader?id=*',route=>once?(once=false,route.fulfill({status:409,json:{error:{code:'CHAT_GRANT'}}})):route.fallback());
  await open('客路青山外，行舟绿水前。潮平两岸阔，风正一帆悬。');
  await box.getByText('设备授权有变化，请再点一次').waitFor();
  results[0]=done('船走得很稳');
  await button('再试一次').click();
  await box.getByText('船走得很稳').waitFor();
  assert.equal(s.sent.length,1);
});
test('348 留下的记录：第一句停下过、打字问的正在写，换成新版再打开，不重问也不停掉',async t=>{
  const results=[{state:'taken'},{state:'taken'}],s=service(results),{page,box,open}=await setup(t,s);
  const sent=async n=>{for(let i=0;s.sent.length<n&&i<200;i++)await page.waitForTimeout(30);assert.equal(s.sent.length,n);};
  await open();await sent(1);await page.waitForTimeout(200);
  await box.locator('.answer').first().getByRole('button',{name:'停下'}).click();
  await box.getByText('已停下').waitFor();
  await page.evaluate(()=>{for(const k of Object.keys(localStorage))if(k.startsWith('hdy-reading-ask-'))localStorage.removeItem(k);});
  await box.getByLabel('接着问').fill('谁写的？');await box.getByLabel('接着问').press('Enter');
  await sent(2);await page.waitForTimeout(200);
  await box.getByRole('button',{name:'关闭小书童'}).click();
  // 348 不记没答成的第一句。
  assert.equal(await page.evaluate(async()=>{
    const db=await new Promise(done=>{indexedDB.open('hdy-answers-test',1).onsuccess=e=>done(e.target.result);});
    const store=db.transaction('answers','readwrite').objectStore('answers'),rows=await new Promise(done=>{store.getAll().onsuccess=e=>done(e.target.result);});
    const row=rows.find(r=>r.waiting?.some(i=>i.id==='first'));delete row.waiting;
    await new Promise(done=>{store.put(row).onsuccess=done;});db.close();return row.items.length;
  }),1);
  await open();
  await box.getByText('正在想…').waitFor();await page.waitForTimeout(500);
  results[1]=done('王湾写的');
  await box.getByText('王湾写的').waitFor();
  assert.equal(s.sent.length,2,'没有多问');
});
test('没答成的不占问过的位置，旧版网页也看不见',async t=>{
  const {page,box,open,button,nth,done,saved}=await writing(t);
  await open();await done(model);await button('回答操作').first().waitFor();
  await button('人物典故').click();await nth(1);
  await box.locator('.answer').nth(1).getByRole('button',{name:'停下'}).click();
  await box.getByText('已停下').waitFor();
  let row;for(let i=0;!row?.waiting?.length&&i<60;i++){[row]=await saved();await page.waitForTimeout(30);}
  assert.deepEqual(row.items.map(i=>i.id),['first']);
  assert.deepEqual(row.waiting.map(i=>i.kind),['story']);
  await box.locator('.answer').nth(1).getByRole('button',{name:'重来'}).click();
  await nth(2);await done('写的是北固山',2);
  for(let i=0;row.waiting.length&&i<60;i++){[row]=await saved();await page.waitForTimeout(30);}
  assert.deepEqual([row.items.map(i=>i.kind),row.waiting],[['ask','story'],[]],'答好了就搬过来');
});
test('追问写到一半关掉、刷新，再打开自己接着取，不多问；取不到了才由本人决定',async t=>{
  const results=[done('第一句的意思'),{state:'taken'}],s=service(results),{page,box,open,load,button}=await setup(t,s);
  const shut=()=>box.getByRole('button',{name:'关闭小书童'}).click();
  const whole=()=>page.evaluate(source=>tutor.open({kind:'book',source:{...source,quote:'',paragraph:null},tools:[],background:async()=>'读过的部分'}),source);
  const ask=async text=>{await box.getByLabel('接着问').fill(text);await box.getByLabel('接着问').press('Enter');};
  await open();
  await box.getByText('第一句的意思').waitFor();
  await ask('后来呢？');
  await page.waitForFunction(()=>Object.keys(localStorage).some(k=>k.startsWith('hdy-reading-ask-')));
  await shut();await open();
  await box.getByText('正在想…').waitFor();
  await load();await open();
  await box.getByText('正在想…').waitFor();
  assert.equal(await box.getByText('上次没有等到回答').count(),0);
  results[1]=done('后来天亮了');
  await box.getByText('后来天亮了').waitFor();
  assert.equal(s.sent.length,2);
  await shut();
  // 对着整本书问的：前面还有别的问答，也认得出是同一问，直接摆在外面。
  results.push(done('一本讲潮水的书'),{state:'taken'});
  await whole();
  await ask('讲什么？');await box.getByText('一本讲潮水的书').waitFor();
  await ask('接着讲？');
  while(s.sent.length<4)await page.waitForTimeout(30);
  assert.match(s.sent[3].quote,/一本讲潮水的书/);
  await shut();await whole();
  await box.getByText('正在想…').waitFor();
  await box.getByText('以前问过的 1 条').waitFor();
  results[3]=done('讲完了');
  await box.getByText('讲完了').waitFor();
  assert.equal(s.sent.length,4);
  await shut();
  // 回执没有了的，不自己重问。
  results.push({state:'taken'});
  await open();
  await ask('还有吗？');
  while(s.sent.length<5)await page.waitForTimeout(30);
  await shut();
  await page.evaluate(()=>{for(const k of Object.keys(localStorage))if(k.startsWith('hdy-reading-ask-'))localStorage.removeItem(k);});
  await open();
  await box.getByText('上次没有等到回答').waitFor();
  await page.waitForTimeout(300);
  assert.equal(s.sent.length,5);
  assert.ok(await button('再试一次').isVisible());
});
test('重点写完、说明直接展开；选择模型收在设置里，不占回答区域',async t=>{
  const {page,box,open,grow,done}=await writing(t);
  await open();
  assert.ok(await box.getByLabel('用哪个模型回答').isHidden());
  await box.getByLabel('小书童设置').click();
  assert.ok(await box.getByLabel('用哪个模型回答').isVisible());
  await box.getByLabel('小书童设置').click();
  await grow('潮水涨满，两岸更开阔。\n· 「潮平」是水面和岸齐平');
  await box.getByText('正在写…').waitFor();
  await grow(model.slice(0,-3));
  await box.getByText('这两句写的是').waitFor();
  await done(model);
  assert.equal(await box.locator('.answer-wait').isVisible(),false);
  assert.equal(await page.evaluate(()=>asked.length),1);
});
test('没按格式写的整段照常显示',async t=>{
  const {box,open,done}=await writing(t);
  const long='这句写的是江上清晨的开阔，水面和岸齐平，船帆正正地挂着。后半句说风向正好，不用费力就能走。作者写到这里，心里是松快的。\n接着没有空行，又写了一段。';
  await open();
  await done(long);
  await box.getByText('接着没有空行，又写了一段。').waitFor();
  assert.equal((await box.locator('.answer-text').innerText()).replace(/\s/g,''),long.replace(/\s/g,''));
  assert.equal(await box.getByText('展开看看').isVisible(),false);
});
test('以前存在本机的旧回答认得出来，照常显示，不再提问',async t=>{
  const s=service([]),{page,box,open}=await setup(t,s);
  const quote='选中的话：'+source.quote+'\n所在段落：他念道：'+source.quote+'。众人都笑了。',old='潮水涨平，两岸显得更宽。\n「悬」是高高挂着的意思。';
  const text=readingQuestion({title:source.title,chapterTitle:source.chapterTitle,quote,question:earlier.ask});
  await page.evaluate(async([key,text])=>{
    const db=await new Promise(r=>{const q=indexedDB.open('hdy-answers-test',1);q.onupgradeneeded=()=>q.result.createObjectStore('answers',{keyPath:'key'});q.onsuccess=()=>r(q.result);});
    await new Promise(r=>{const tx=db.transaction('answers','readwrite');tx.objectStore('answers').put({key,text,model:'cli-sonnet',at:'2026-12-01T00:00:00Z'});tx.oncomplete=r;});
    db.close();
  },[createHash('sha256').update(text).digest('hex'),old]);
  await open();
  await box.getByText('潮水涨平，两岸显得更宽。').waitFor();
  await box.getByText('「悬」是高高挂着的意思。').waitFor();
  assert.equal(s.sent.length,0);
});
test('选了几句：译文一句一行都露出来，选段不重复，说明直接展开',async t=>{
  const {box,open,grow,done,asked}=await writing(t),quote='渔人归，潮未落。邻人问之，曰：「不与海争先。」';
  await open({source:{...source,quote}});
  await grow('译文：\n渔人回来时，潮水还没退。\n邻居问他，');
  await box.getByText('邻居问他，').waitFor();
  assert.equal(await box.getByText('译文：').count(),0,'记号不露出来');
  await done('译文：\n渔人回来时，潮水还没退。\n邻居问他，他说：“我不跟大海抢先。”\n说明：\n「归」是回来。');
  await box.getByText('「归」是回来。').waitFor();
  const lines=box.locator('.answer-said');
  assert.equal(await box.locator('.answer-original').count(),0,'选段只在顶部出现一次');
  assert.ok(await box.locator('.tutor-quote span').evaluate(p=>parseFloat(getComputedStyle(p).fontSize)>=17));
  assert.deepEqual(await lines.allInnerTexts(),['渔人回来时，潮水还没退。','邻居问他，他说：“我不跟大海抢先。”']);
  assert.equal(new Set(await lines.evaluateAll(all=>all.map(p=>{const s=getComputedStyle(p);return s.fontSize+s.fontWeight+s.color;}))).size,1,'两句一样醒目');
  assert.equal(await box.getByText('「归」是回来。').isVisible(),true);
  assert.equal((await asked())[0].question,prompts.ask);
});
test('上一版答过的：只选一句的照常认；选了几句的可能缺句，不拿来用，重新译全',async t=>{
  const s=service([done('译文：\n第一句的新译文。\n第二句的新译文。')]),{page,box,open}=await setup(t,s);
  const put=(quote,question,text)=>page.evaluate(async([key,text])=>{
    const db=await new Promise(r=>{const q=indexedDB.open('hdy-answers-test',1);q.onupgradeneeded=()=>q.result.createObjectStore('answers',{keyPath:'key'});q.onsuccess=()=>r(q.result);});
    await new Promise(r=>{const tx=db.transaction('answers','readwrite');tx.objectStore('answers').put({key,text,model:'cli-sonnet',at:'2026-12-29T00:00:00Z'});tx.oncomplete=r;});
    db.close();
  },[createHash('sha256').update(readingQuestion({title:source.title,chapterTitle:source.chapterTitle,quote,question})).digest('hex'),text]);
  const about=quote=>'选中的话：'+quote+'\n所在段落：他念道：'+source.quote+'。众人都笑了。';
  await put(about(source.quote),previous.ask,'潮水涨平，船帆高挂。');
  await open();
  await box.getByText('潮水涨平，船帆高挂。').waitFor();
  assert.equal(s.sent.length,0,'一句的不再问');
  // 几句的：缓存里有旧回答也不拿来用。
  const two='渔人归，潮未落。邻人问之。';
  await put(about(two),previous.ask,'只译了第一句。');
  await open({source:{...source,quote:two}});
  await box.getByText('第二句的新译文。').waitFor();
  assert.equal(await box.getByText('只译了第一句。').count(),0);
  assert.equal(s.sent.length,1);
});
// 把存着的问答改成以前的问法问的，按新问法存的那份也去掉。
const ageAll=(page,question)=>page.evaluate(async question=>{
  for(const {name} of await indexedDB.databases()){
    const db=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);});
    if(db.objectStoreNames.contains('answers')){
      const tx=db.transaction('answers','readwrite'),store=tx.objectStore('answers'),all=store.getAll();
      all.onsuccess=()=>{for(const row of all.result)if(row.items){for(const item of row.items)if(item.id==='first')item.sent.question=question;store.put(row);}else store.delete(row.key);};
      await new Promise(r=>{tx.oncomplete=r;});
    }
    db.close();
  }
},question);
const stored=page=>page.evaluate(async()=>{
  const rows=[];
  for(const {name} of await indexedDB.databases()){
    const db=await new Promise(r=>{indexedDB.open(name).onsuccess=e=>r(e.target.result);});
    if(db.objectStoreNames.contains('answers'))rows.push(...await new Promise(r=>{db.transaction('answers').objectStore('answers').getAll().onsuccess=e=>r(e.target.result);}));
    db.close();
  }
  return JSON.stringify(rows);
});
test('填了相处方式：旧问答只自己补译一次，补的那次不带个人资料，反复开关不再问',async t=>{
  for(const broken of [false,true]){
    const {page,box,open,done,asked}=await writing(t),two={source:{...source,quote:'渔人归，潮未落。邻人问之。'}};
    await open(two);
    await done('只译了第一句。');
    await box.getByText('只译了第一句。').waitFor();
    await page.waitForTimeout(150);
    await ageAll(page,previous.ask);
    await page.evaluate(()=>{window.tone='说话像老朋友';mount('test',true);});
    await page.evaluate(()=>{window.asked=[];});
    await open(two);
    await page.waitForFunction(()=>asked.length===1);
    assert.doesNotMatch((await asked())[0].question,/老朋友/);
    if(broken)await page.evaluate(()=>asked[0].fail('网络断了'));
    else await done('译文：\n第一句。\n第二句也译了。',0);
    const words=broken?'只译了第一句。':'第二句也译了。';
    await box.getByText(broken?'网络断了':words).waitFor();
    await page.waitForTimeout(150);
    for(let n=0;n<3;n++){
      await box.getByRole('button',{name:'关闭小书童'}).click();
      await open(two);
      await box.getByText(words).waitFor();
      await page.waitForTimeout(150);
      assert.equal((await asked()).length,1,'第 '+(n+1)+' 次再打开');
    }
    assert.doesNotMatch(await stored(page),/老朋友/,'个人资料不存本机');
    // 本人另外问的照常带，也照常不存。
    await box.getByLabel('接着问').fill('谁写的？');
    await box.getByLabel('接着问').press('Enter');
    await page.waitForFunction(()=>asked.length===2);
    assert.match((await asked())[1].question,/老朋友/);
    await done('不存的回答',1);
    await box.getByText('不存的回答').waitFor();
    await page.waitForTimeout(150);
    assert.doesNotMatch(await stored(page),/老朋友|不存的回答/);
  }
});
test('补译写到一半关掉再开：旧的还在，接着取原来那一次，不多问',async t=>{
  const results=[done('只译了第一句。'),{state:'taken'}],s=service(results),{page,box,open}=await setup(t,s),two={source:{...source,quote:'渔人归，潮未落。邻人问之。'}};
  const shut=()=>box.getByRole('button',{name:'关闭小书童'}).click();
  await open(two);
  await box.getByText('只译了第一句。').waitFor();
  await page.waitForTimeout(150);
  await ageAll(page,previous.ask);
  await shut();await open(two);
  for(let i=0;s.sent.length<2&&i<100;i++)await page.waitForTimeout(30);
  await page.waitForTimeout(200);
  await shut();await open(two);
  await box.getByText('只译了第一句。').waitFor();
  results[1]=done('译文：\n第一句。\n第二句也译了。');
  await box.getByText('第二句也译了。').waitFor();
  assert.equal(s.sent.length,2);
  await page.waitForTimeout(150);
  await shut();await open(two);
  await box.getByText('第二句也译了。').waitFor();
  assert.equal(s.sent.length,2);
});
test('问过「别处划过的」再打开：那张卡、讲深一点和后面的追问都还在；这次没有的几样也不影响',async t=>{
  const s=service([done('船走得很稳'),done('都写水面开阔'),done('一个行船一个停船'),done('这一章讲出海'),done('追问的回答')]),{page,box,open,button}=await setup(t,s);
  await page.evaluate(source=>{window.lines=[{title:'江行小记',text:'两岸潮平，风正帆悬，船像停在镜子里。',date:'',source}];mount();},source);
  await open({chapter:'整章的正文'});
  await box.getByText('船走得很稳').waitFor();
  await button('更多话题').click();
  await button('别处划过的').click();
  await button('书童说说有什么关系').click();
  const card=box.locator('.answer',{hasText:'都写水面开阔'});
  await card.waitFor();
  await card.getByRole('button',{name:'回答操作',exact:true}).click();
  await card.getByRole('button',{name:'讲深一点'}).click();
  await box.getByText('一个行船一个停船').waitFor();
  await button('本章概括').click();
  await box.getByText('这一章讲出海').waitFor();
  await box.getByLabel('接着问').fill('谁写的？');
  await box.getByLabel('接着问').press('Enter');
  await box.getByText('追问的回答').waitFor();
  await page.waitForTimeout(150);
  await box.getByRole('button',{name:'关闭小书童'}).click();
  // 这次打开没有整章可讲。
  await open();
  for(const words of ['船走得很稳','都写水面开阔','一个行船一个停船','这一章讲出海','追问的回答'])await box.getByText(words,{exact:true}).waitFor();
  assert.equal(s.sent.length,5);
});
test('再打开几句的旧问答：旧的先看得见，新的译全了换上；断了就还是旧的，只自己补一次，以后由本人点',async t=>{
  const {page,box,open,done,asked}=await writing(t),two={source:{...source,quote:'渔人归，潮未落。邻人问之。'}};
  await open(two);
  await done('只译了第一句。\n· 邻人问他');
  await box.getByText('只译了第一句。').waitFor();
  const age=question=>ageAll(page,question);
  await page.waitForTimeout(150);
  // 现在的问法答过的，再打开不重问。
  await open(two);
  await box.getByText('只译了第一句。').waitFor();
  await page.waitForTimeout(200);
  assert.equal((await asked()).length,1);
  await age(previous.ask+'\n后面还有性格');
  await open(two);
  await box.getByText('只译了第一句。').waitFor();
  await page.waitForFunction(()=>asked.length===2);
  await page.evaluate(()=>asked[1].fail('网络断了'));
  await box.getByText('网络断了').waitFor();
  assert.ok(await box.getByText('只译了第一句。').isVisible(),'没答成，旧的还在');
  await page.waitForTimeout(150);
  for(let n=0;n<2;n++){
    await open(two);
    await box.getByText('只译了第一句。').waitFor();
    await page.waitForTimeout(200);
    assert.equal((await asked()).length,2,'自己只补一次');
  }
  await box.getByRole('button',{name:'译全',exact:true}).click();
  await page.waitForFunction(()=>asked.length===3);
  await done('译文：\n第一句。\n第二句也译了。',2);
  await box.getByText('第二句也译了。').waitFor();
  assert.equal(await box.getByText('只译了第一句。').count(),0);
  await page.waitForTimeout(150);
  await open(two);
  await box.getByText('第二句也译了。').waitFor();
  await page.waitForTimeout(200);
  assert.equal((await asked()).length,3,'译全以后不再重问');
});
test('讲深一点：用深的一档、更细的问法，带的摘录一样，接在下面；再打开都在',async t=>{
  const {page,box,open,button,done,asked}=await writing(t);
  await open({chapter:'整章'});
  await done(model);
  await button('回答操作').click();
  await button('讲深一点').click();
  await done('关键在一个「悬」字。\n\n先说水，再说风。',1);
  await box.getByText('先说水，再说风。').waitFor();
  let [first,second]=await asked();
  assert.deepEqual([first.pace,second.pace],['quick','deep']);
  assert.equal(first.quote,second.quote);
  assert.equal(first.question,prompts.ask);
  assert.match(second.question,/讲深一点/);
  assert.match(second.question,/不要提摘录之后/);
  await button('回答操作').first().click();
  assert.ok(await button('讲深一点').isDisabled(),'讲过就不重复');
  assert.equal(await button('讲深一点').count(),1);
  await button('本章概括').click();
  await done('整章的概括',2);
  // 追问默认快答，也能讲深一点；引申一开始就想深。
  await box.getByLabel('接着问').fill('风从哪来？');
  await box.getByLabel('接着问').press('Enter');
  await done('从海上来。',3);
  await box.locator('.answer').last().getByRole('button',{name:'回答操作',exact:true}).click();
  await box.locator('.answer').last().getByRole('button',{name:'讲深一点'}).click();
  await done('海上白天起风。',4);
  await button('更多话题').click();
  await button('引申').click();
  await done('想到行船和读书。',5);
  const all=await asked();
  assert.deepEqual(all.map(a=>a.pace),['quick','deep','quick','quick','deep','deep']);
  assert.match(all[4].question,/^风从哪来？\n（这个问题请讲深一点/);
  assert.equal(all[3].quote,all[4].quote);
  assert.match(all[4].question,/不剧透/);
  assert.doesNotMatch(all[4].question,/想知道才讲/);
  const order=()=>box.locator('.answer').evaluateAll(n=>n.map(x=>x.getAttribute('aria-label')));
  const shown=['这句的意思','讲深一点','本章概括','风从哪来？','讲深一点','引申'];
  assert.deepEqual(await order(),shown);
  await box.getByRole('button',{name:'关闭小书童'}).click();
  await open({chapter:'整章'});
  await box.getByText('想到行船和读书。').waitFor();
  assert.deepEqual(await order(),shown);
  assert.equal((await asked()).length,6,'再打开不花额度');
  // 再打开后接着问，带上看得见的前两次问答，概括整章的那条不带。
  await box.getByLabel('接着问').fill('还有呢？');
  await box.getByLabel('接着问').press('Enter');
  await page.waitForFunction(()=>asked.length===7);
  const last=(await asked())[6].quote;
  assert.match(last,/海上白天起风/);assert.match(last,/想到行船和读书/);assert.doesNotMatch(last,/整章的概括/);
});
test('没发出去的话关掉再打开还在，只在那一处，换人看不到；问句一发出去就在列表里',async t=>{
  const {page,box,open,button,done,asked,nth}=await writing(t);
  const input=box.getByLabel('接着问'),other={source:{...source,quote:'众人都笑了',start:20}};
  const shut=()=>box.getByRole('button',{name:'关闭小书童'}).click();
  await open();
  await done(model);
  await input.fill('这句是谁写');
  await shut();
  await open(other);
  assert.equal(await input.inputValue(),'','别处没有');
  await shut();
  await open({kind:'word'});
  assert.equal(await input.inputValue(),'这句是谁写','同一处换个入口也在');
  await shut();
  await page.evaluate(()=>mount('other',true));
  await open();
  assert.equal(await input.inputValue(),'','换了登录的人看不到');
  await nth(0);
  await page.evaluate(()=>mount('test',true));
  await open();
  await box.getByText('潮水涨满，两岸更开阔。').waitFor();
  assert.equal((await asked()).length,0);
  await input.fill('这句是谁写的？');
  await button('问').click();
  assert.equal(await box.locator('.asked').innerText(),'这句是谁写的？');
  assert.equal(await input.inputValue(),'');
  // 还没答完就关掉：问句留着，由本人决定要不要再等。
  await shut();
  await open();
  await box.locator('.asked').getByText('这句是谁写的？').waitFor();
  await box.getByText('上次没有等到回答').waitFor();
  assert.equal(await input.inputValue(),'');
  await page.waitForTimeout(200);
  assert.equal((await asked()).length,1,'不自己重发');
  await button('再试一次').click();
  await done('书上没有写。',1);
  await box.getByText('书上没有写。').waitFor();
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hdy-tutor-draft:')).length),0);
});
test('选中的原文只占一行，点一下看全；话题最多先露三个；对着整本书时以前问过的收在下面',async t=>{
  const {page,box,open,button,done,asked}=await writing(t,360,740);
  const quote='山雨初霁，海面上的雾慢慢散开。'.repeat(8);
  await open({source:{...source,quote},chapter:'整章'});
  await done(model);
  const line=box.locator('.tutor-quote');
  assert.ok(await line.evaluate(n=>n.offsetHeight<48));
  await line.click();
  assert.ok(await line.evaluate(n=>n.offsetHeight>80&&n.getAttribute('aria-expanded')==='true'));
  await line.click();
  assert.match((await asked())[0].question,/原文一句，译文一行/,'选了一大段，也逐句译全');
  assert.deepEqual(await box.locator('.tutor-chips button:visible').allInnerTexts(),['段落大意','本章概括','人物典故','更多话题']);
  await button('更多话题').click();
  assert.equal(await button('更多话题').count(),0);
  assert.ok(await button('引申').isVisible());
  const whole=()=>page.evaluate(source=>tutor.open({kind:'book',source:{...source,quote:'',paragraph:null},tools:[{label:'上次读到哪',build:()=>({quote:'读过的',question:'问'})}],background:async()=>'读过的部分'}),source);
  await whole();
  await box.getByLabel('接着问').fill('老周后来呢');
  await box.getByLabel('接着问').press('Enter');
  await done('他还在等船。',1);
  await button('上次读到哪').click();
  await done('读到起雾。',2);
  await box.getByText('读到起雾。').waitFor();
  await whole();
  await box.getByText('以前问过的 1 条').click();
  await box.getByText('他还在等船。').waitFor();
  assert.equal(await box.getByText('读到起雾。').count(),0);
  assert.ok(await button('上次读到哪').isEnabled());
  assert.equal((await asked()).length,3);
});

test('新手写联网先核对关键词，取消不送、重放不查，普通追问不带网页',async t=>{
  const s=service(['原文回答','搜到的公开网页摘要（未核对全文）\n\n「合成网页」\nhttps://sample.org/','普通回答','再次手写'].map(done));
  const {box,open,page}=await setup(t,s);
  await open();
  await box.getByText('原文回答').waitFor();
  await box.getByLabel('用哪个模型回答').selectOption('cli-sol',{force:true});
  const ask=async value=>{await box.getByLabel('接着问').fill(value);await box.getByLabel('接着问').press('Enter');};
  const dialogs=[];
  page.on('dialog',async d=>{dialogs.push(d.message());await (dialogs.length===1?d.dismiss():d.accept());});
  for(const q of ['不搜','张三 血糖偏高','密令 spring','苏轼 仅本地'])await ask('联网查 '+q);
  assert.equal(dialogs.length,0);
  const question='联网查《春日》的写作背景';
  await ask(question);
  assert.equal(s.sent.length,1);
  assert.equal(dialogs[0].split('\n').at(-1),'《春日》的写作背景');
  await ask(question);
  await box.getByText(/合成网页/).first().waitFor();
  assert.deepEqual(s.sent[1],{id:s.sent[1].id,model:'cli-sol',title:'',chapterTitle:'',quote:'',question,webOnce:true,webQuery:'《春日》的写作背景'});
  const last=box.locator('.answer').last();
  assert.equal(await last.getByText(/重新回答|讲深一点/).count(),0);
  await ask('搜索一下这本书里的原文');
  await box.getByText('普通回答').waitFor();
  assert.deepEqual(s.sent.map(q=>q.webOnce),[undefined,true,undefined]);
  assert.doesNotMatch(s.sent.at(-1).quote,/合成网页|sample.org|联网查/);
  await ask(question);
  await box.getByText('再次手写').waitFor();
  assert.equal(dialogs.length,3);
  assert.notEqual(s.sent.at(-1).id,s.sent[1].id);
});
