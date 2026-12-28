// node --test tests/tutor-browser.mjs  小书童的收发规则。合成页面，服务端由各用例给出。
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright';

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
  window.mount=(scope='test')=>{
    life?.abort();
    life=new AbortController();
    root.querySelectorAll('.tutor').forEach(n=>n.remove());
    const ui=createUI(root,life.signal),notebook=window.book=createNotebook({scope,signal:life.signal});
    const chat=createChat({scope,signal:life.signal,check:async()=>window.allowed});
    window.tutor=createTutor({ui,chat,notebook});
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
  await button('重新回答').click();
  await box.getByText('新的',{exact:true}).waitFor();
  assert.equal(s.sent.length,5);
});
test('查词带上所在句子；选了一段就挑生僻字词；回答可存进摘抄并标明是 AI 写的',async t=>{
  const s=service([done('jì\n雨停'),done('没有')]);
  const {page,box,open,button}=await setup(t,s);
  await open({kind:'word',source:{...source,quote:'霁'},sentence:'山雨初霁，雾慢慢散开。'});
  await box.getByText('雨停').waitFor();
  assert.equal(s.sent[0].quote,'山雨初霁，雾慢慢散开。');
  assert.match(s.sent[0].question,/^「霁」/);
  await button('存进摘抄').click();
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
  await box.getByText(/这里没有正文，只根据你的划线回答/).waitFor();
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
test('失败原因说人话：额度用完可换模型再问；超过四分钟查无回执才放行，收到过的不放行',async t=>{
  const s=service([{state:'failed',why:'cli-quota'},done('换了模型')]);
  const {box,open,button}=await setup(t,s);
  await open();
  await box.getByText(/额度用完了/).waitFor();
  await box.getByLabel('用哪个模型回答').selectOption('cli-sol');
  await button('再试一次').click();
  await box.getByText('换了模型').waitFor();
  assert.deepEqual(s.sent.map(x=>x.model),['cli-sonnet','cli-sol']);
  for(const [post,again] of [[route=>route.abort(),1],[undefined,0]]){
    const s=service([],{post}),{box,open,button,later}=await setup(t,s);
    await open();
    await box.getByText(/不会重发|已交给/).first().waitFor();
    await later(241000);
    await box.getByText(again?/没有送到，请再点一次/:/查不到原来的回答，不会自动重发/).waitFor();
    assert.equal(await button('再试一次').count(),again);
    assert.equal(await button('重新问一次').count(),1-again);
    assert.equal(s.sent.length,1);
    if(again)continue;
    await button('重新问一次').click();
    await box.getByText(/已交给/).waitFor();
    assert.equal(s.sent.length,2);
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
  await box.getByText(/正在读/).waitFor();
  await button('人物典故').click();
  await button('引申').click();
  await page.waitForTimeout(400);
  assert.equal(s.sent.length,1);
  results.splice(0,1,done('一'),done('二'),done('三'));
  for(const text of ['一','二','三'])await box.getByText(text,{exact:true}).waitFor();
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
