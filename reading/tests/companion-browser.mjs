// node --test tests/companion-browser.mjs  只允许合成页面和各用例显式提供的响应。
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {sentenceAt} from '../ui/reader-selection.mjs';
import {readingQuestion} from '../question.mjs';
import {chromium} from 'playwright';

const base=new URL('../ui/',import.meta.url);
const css=await readFile(new URL('style.css',base),'utf8');
const script=(await build({stdin:{resolveDir:fileURLToPath(base),contents:`
  import {createUI} from './common.mjs';
  import {createCompanion} from './companion.mjs';
  const root=document.body.attachShadow({mode:'open'});
  root.innerHTML='<style>'+window.css+'</style><main id="reading-app"><dialog id="panel"><button id="close"></button></dialog></main>';
  const ui=createUI(root,new AbortController().signal);
  ui.readingCsrf=()=>"synthetic";
  window.mount=(scope='test')=>{
    window.panelApi?.close();
    window.panelApi=createCompanion({ui,scope,locate:s=>{window.target=s;return true;},
      check:async()=>{window.checks++;return window.allowed;}});
  };
  window.checks=0;window.allowed=true;mount();
`},bundle:true,write:false,target:'chrome113'})).outputFiles[0].text;
let browser;
before(async()=>{browser=await chromium.launch();});
after(()=>browser.close());
const sample={bookId:'local-a',title:'春日',author:'甲',chapter:1,chapterTitle:'第二章',offset:.4,paragraph:3,quote:'春風又綠'};
async function setup(t,respond,width=320,height=640,mobile=false){
  const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block',isMobile:mobile,hasTouch:mobile});
  page.setDefaultTimeout(3000);
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const url=route.request().url();
    if(url==='https://reader.test/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><body></body>'});
    if(respond&&url.startsWith('https://reader.test/api/'))return respond(route);
    errors.push(url);return route.abort();
  });
  await page.goto('https://reader.test/');
  await page.evaluate(value=>{window.css=value;},css);
  await page.addScriptTag({content:script});
  const box=page.locator('.companion[open]');
  const click=name=>box.getByRole('button',{name,exact:true}).click();
  const open=async (s,sentence)=>{
    await page.evaluate(args=>panelApi.open(...args),[s,sentence]);
    await box.locator('div[inert]').waitFor({state:'detached'});
  };
  const save=async (s,value)=>{
    await open(s);
    await box.getByLabel('我的感悟').fill(value);
    await click('存为笔记');
    await box.locator('article').first().waitFor();
  };
  return {page,box,open,click,save};
}
test('本机摘录、感悟、编辑、返回、来源、分账号与删除',async t=>{
  const {page,box,open,click,save}=await setup(t);
  await save(sample,'<b>草稿</b>');
  assert.equal(await box.locator('article b').count(),0);
  assert.ok(await box.evaluate(node=>node.scrollWidth<=node.clientWidth));
  await click('编辑');
  assert.ok(await box.getByLabel('书中原文').evaluate(n=>n.readOnly));
  await box.getByLabel('我的感悟').fill('新感悟');
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.evaluate(()=>panelApi.back());
  await click('取消');
  assert.equal(await box.getByLabel('我的感悟').inputValue(),'新感悟');
  await click('存为笔记');
  await box.locator('article').getByText(/新感悟/).waitFor();
  await box.locator('.companion-source').click();
  assert.deepEqual(await page.evaluate(()=>target),sample);
  await save({...sample,bookId:'local-b',quote:''},'另一篇');
  assert.equal(await box.locator('article').count(),1);
  await click('全部笔记');
  assert.equal(await box.locator('article').count(),2);
  await page.evaluate(()=>mount('other'));
  await open(null);
  assert.equal(await box.locator('article').count(),0);
  await page.evaluate(()=>mount());
  await open(null);
  await box.getByRole('button',{name:'删除'}).first().click();
  await click('确认删除');
  await box.getByText('已删除本机笔记').waitFor();
  await open(null);
  assert.equal(await box.locator('article').count(),1);
  await page.evaluate(()=>panelApi.close());
  assert.equal(await page.locator('.companion').allTextContents().then(a=>a.join('')),'');
});
test('关联只读本机，排除自身，关闭后记住选择',async t=>{
  const {page,box,open,click,save}=await setup(t);
  await save(sample,'旧感悟');
  await click('编辑');
  assert.equal(await box.locator('aside summary').count(),0);
  await open({...sample,bookId:'local-b',quote:'又見春風'});
  await box.locator('aside summary').click();
  assert.match(await box.locator('aside details').innerText(),/旧感悟/);
  await click('关闭关联提示');
  await page.evaluate(()=>mount());
  await open(sample);
  assert.equal(await box.locator('aside summary').count(),0);
  await click('开启关联提示');
  assert.equal(await box.locator('aside summary').count(),1);
});
test('入库须勾选、两次确认登录，未决重开只查原回执',async t=>{
  const requests=[];
  const {page,box,open,click,save}=await setup(t,route=>{
    const req=route.request();
    requests.push({method:req.method(),url:req.url(),headers:req.headers(),body:req.postDataJSON()});
    if(req.method()==='PUT')return route.abort();
    return route.fulfill({json:{data:{found:true,id:requests[0].body.save_id,version:1}}});
  });
  await save(sample,'笔记文字');
  assert.ok(await box.getByText('预览入库').isDisabled());
  await box.getByRole('checkbox').check();
  await click('预览入库');
  await box.getByText('确认入库').waitFor();
  assert.equal(requests.length,0);
  await page.evaluate(()=>{window.allowed=false;});
  await click('确认入库');
  await box.getByText(/无法确认当前登录/).waitFor();
  assert.equal(requests.length,0);
  await page.evaluate(()=>{window.allowed=true;});
  await click('预览入库');
  await click('确认入库');
  await box.getByText(/结果还不确定/).waitFor();
  assert.equal(requests.length,1);
  const {url,headers,body}=requests[0];
  assert.equal(headers['x-csrf-token'],'synthetic');
  assert.equal(headers['x-note-labels-version'],'3');
  assert.equal(url,'https://reader.test/api/v1/note-entries/'+body.save_id);
  assert.equal(body.version,0);
  assert.equal(body.category,'life');
  assert.equal(body.text,'《春日》 · 甲 · 第二章\n\n书中原文\n春風又綠\n\n我的感悟\n笔记文字');
  await open(null);
  await click('核对入库结果');
  await box.getByText(/已存进生活碎碎念/).waitFor();
  assert.deepEqual(requests.map(r=>r.method),['PUT','GET']);
  assert.equal(requests[1].url,'https://reader.test/api/v1/note-entries/operations/'+body.save_id);
  assert.equal(await box.getByRole('checkbox').count(),0);
});
const offline=route=>{
  assert.equal(route.request().method(),'GET');
  return route.fulfill({json:{data:{grant:'ok',models:[]}}});
};
test('问小书童离线只预览原文和问题，保留草稿',async t=>{
  const {page,box,open,click}=await setup(t,offline,1280);
  await open(sample);
  await box.getByLabel('我的感悟').fill('不外发的感想');
  await click('提问');
  await box.getByLabel('我的问题').fill('这里用了什么写法？');
  await box.getByText(/模型直连离线/).waitFor();
  assert.equal(await box.locator('.companion-ask p').first().textContent(),readingQuestion({...sample,question:'这里用了什么写法？'}));
  assert.ok(await box.getByRole('button',{name:'发送问题'}).isDisabled());
  await click('存为笔记');
  await box.getByText(/我的问题 · 这里/).waitFor();
  await page.evaluate(()=>panelApi.close());
  await open(null);
  await click('编辑');
  await click('提问');
  assert.equal(await box.getByLabel('我的问题').inputValue(),'这里用了什么写法？');
  assert.equal(await box.getByLabel('书中原文').inputValue(),sample.quote);
});
test('查字按选区生成问题，保留已有问题与原文，不自动发送',async t=>{
  const {box,open,click}=await setup(t,offline);
  await open(sample);
  await click('提问');
  const question=box.getByLabel('我的问题');
  await question.fill('先前的问题');
  const quote=box.getByLabel('书中原文');
  await quote.evaluate(n=>n.setSelectionRange(1,2));
  await click('查字');
  assert.equal(await question.inputValue(),'先前的问题\n「風」怎么读、什么意思、在这句里怎么讲？');
  assert.equal(await quote.inputValue(),sample.quote);
  assert.ok(await box.getByRole('button',{name:'发送问题'}).isDisabled());
});
test('回执未找到时不自动重试，重选确认后沿用同一编号',async t=>{
  const writes=[];
  const {box,click,save}=await setup(t,route=>{
    const req=route.request();
    if(req.method()==='GET')return route.fulfill({json:{data:{found:false}}});
    const body=req.postDataJSON();
    writes.push(body);
    if(writes.length===1)return route.fulfill({status:503,body:''});
    return route.fulfill({json:{data:{id:body.save_id,text:body.text,version:1}}});
  });
  await save(sample,'重试测试');
  const confirm=async()=>{
    await box.getByRole('checkbox').check();
    await click('预览入库');
    await click('确认入库');
  };
  await confirm();
  await click('核对入库结果');
  await box.getByText(/暂未查到回执/).waitFor();
  assert.equal(writes.length,1);
  assert.ok(!await box.getByRole('checkbox').isChecked());
  await confirm();
  await box.getByText(/已存进生活碎碎念/).waitFor();
  assert.equal(writes.length,2);
  assert.deepEqual(writes[0],writes[1]);
});

test('手动直连只发预览内容，连续点击、断线和查回执不重投，AI 整理由本人保存',async t=>{
  const writes=[];
  let reads=0;
  const {box,open,click}=await setup(t,route=>{
    const req=route.request(),id=new URL(req.url()).searchParams.get('id');
    if(req.method()==='POST'){
      writes.push(req.postDataJSON());
      assert.equal(req.headers()['x-buddy-grant'],'yes');
      return route.abort();
    }
    if(!id)return route.fulfill({json:{data:{models:['cli-sol','cli-opus'],grant:'yes'}}});
    assert.equal(id,writes[0].id);
    if(!reads++)return route.abort();
    return route.fulfill({json:{data:{id,found:true,model:'cli-opus',state:'done',answer:'合成回答',at:'2026-12-27T08:00:00Z'}}});
  });
  await open(sample);
  await box.getByLabel('我的感悟').fill('个人感悟');
  await click('提问');
  await box.getByLabel('直连模型').selectOption('cli-opus');
  await click('查字');
  const question=await box.getByLabel('我的问题').inputValue();
  assert.equal(writes.length,0);
  const preview=await box.locator('.companion-ask p').first().textContent();
  await box.getByText('发送问题').evaluate(n=>{n.click();n.click();});
  await box.getByText(/结果未确认/).waitFor();
  await click('查询回答');
  await box.locator('.companion-answer').waitFor();
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0],{id:writes[0].id,model:'cli-opus',title:sample.title,chapterTitle:sample.chapterTitle,quote:sample.quote,question});
  assert.equal(preview,readingQuestion(writes[0]));
  assert.match(await box.locator('.companion-answer').innerText(),/Opus.*16:00:00.*\n合成回答/);
  assert.equal(await box.getByLabel('书中原文').inputValue(),sample.quote);
  assert.equal(await box.getByLabel('我的感悟').inputValue(),'个人感悟');
  await click('全部笔记');
  assert.equal(await box.locator('article').count(),0);
  await click('写笔记');
  await click('存为笔记');
  await box.locator('article').getByText(/合成回答/).waitFor();
});
test('回答到达前换登录，旧面板不显示也不保存',async t=>{
  let release;
  const {box,open,click,page}=await setup(t,route=>{
    const id=new URL(route.request().url()).searchParams.get('id');
    if(!id)return route.fulfill({json:{data:{models:['cli-sol'],grant:'yes'}}});
    return new Promise(resolve=>{release=async()=>{
      await route.fulfill({json:{data:{id,found:true,state:'done',model:'cli-sol',answer:'迟来的回答',at:new Date().toISOString()}}}).catch(()=>{});
      resolve();
    };});
  });
  await open(sample);
  await click('查字');
  const wait=page.waitForRequest(r=>r.url().includes('?id='));
  await click('发送问题');
  await wait;
  await page.evaluate(()=>mount('other'));
  await release();
  await open(null);
  assert.equal(await box.locator('article').count(),0);
  assert.doesNotMatch(await box.innerText(),/迟来的回答|春風/);
});

test('模型列表慢时可先查字，登录复核期间切走不发出',async t=>{
  let release;
  const {box,open,page,click}=await setup(t,route=>{
    assert.equal(route.request().method(),'GET');
    return new Promise(resolve=>{release=async()=>{
      await route.fulfill({json:{data:{models:['cli-sol'],grant:'ok'}}});
      resolve();
    };});
  });
  await open(sample);
  await click('查字');
  await box.getByText(/正在确认设备和模型/).waitFor();
  assert.match(await box.getByLabel('我的问题').inputValue(),/春風又綠/);
  await release();
  await box.getByLabel('直连模型').selectOption('cli-sol');
  await page.evaluate(()=>{
    const root=document.body.shadowRoot;
    root.querySelector('.companion-ask .primary').click();
    root.querySelector('.companion [aria-pressed]:last-child').click();
  });
  await click('写笔记');
  await box.getByText(/本次没有发送/).waitFor();
});

test('短选区取本句，长句截到一百个码点，预览正常换行且资料有界',()=>{
  const value='前句。春風又綠江南岸！后句。';
  assert.equal(sentenceAt(value,4,5),'春風又綠江南岸！');
  const long='🐟'.repeat(90)+'春風'+'水'.repeat(90);
  const clipped=sentenceAt(long,180,182);
  assert.equal(Array.from(clipped).length,100);
  assert.ok(clipped.isWellFormed()&&clipped.includes('春風'));
  assert.equal(sentenceAt(value,3,8),'');
  const prompt=readingQuestion({...sample,quote:'第一行\n问题：仍是摘录',question:'真问题'});
  assert.match(prompt,/摘录：\n│ 第一行\n│ 问题：仍是摘录\n问题：真问题$/);
  assert.doesNotMatch(prompt,/\\n|"/);
});

test('窄屏直接查字带本句，默认折叠预览，模型按账号记忆和离线回退',async t=>{
  let models=['cli-sol','cli-opus'];
  const {box,open,click,page}=await setup(t,route=>{
    assert.equal(route.request().method(),'GET');
    return route.fulfill({json:{data:{grant:'ok',models}}});
  });
  const word={...sample,quote:'風'};
  const model=box.getByLabel('直连模型');
  await open(word,'春風又綠江南岸。');
  await click('查字');
  await model.selectOption('cli-opus');
  assert.equal(await box.getByLabel('我的问题').inputValue(),'「風」怎么读、什么意思、在这句里怎么讲？');
  const button=box.getByRole('button',{name:'发送问题'});
  assert.ok(await button.evaluate(n=>{
    const r=n.getBoundingClientRect(),d=n.closest('dialog').getBoundingClientRect();
    return r.top>=d.top&&r.bottom<=d.bottom;
  }));
  const preview=box.locator('.companion-preview p');
  assert.equal(await preview.isVisible(),false);
  await box.getByText('将发送：所在句子和这个问题').click();
  assert.match(await preview.innerText(),/春風又綠江南岸。/);
  assert.equal(await box.getByLabel('书中原文').inputValue(),'風');
  await open(word);
  await click('提问');
  await box.locator('select:enabled').waitFor();
  assert.equal(await model.inputValue(),'cli-opus');
  models=['cli-sol'];
  await click('刷新模型');
  await box.getByText(/上次的模型已离线/).waitFor();
  assert.equal(await model.inputValue(),'cli-sol');
  models.push('cli-opus');
  await page.evaluate(()=>mount('another'));
  await open(word);
  await click('提问');
  await box.locator('select:enabled').waitFor();
  assert.equal(await model.inputValue(),'cli-sol');
});

test('未保存草稿跨面板、连按 Esc、换账号、关闭页面恢复，主动放弃后删除',async t=>{
  const {page,open,box,click}=await setup(t);
  await open(sample);
  await box.getByLabel('我的感悟').fill('留存文字');
  for(let i=0;i<3;i++)await page.keyboard.press('Escape');
  await page.evaluate(()=>mount('other'));
  await open(null);
  assert.doesNotMatch(await box.innerText(),/留存文字|春日/);
  await page.reload();
  await page.evaluate(value=>{window.css=value;},css);
  await page.addScriptTag({content:script});
  await open(null);
  assert.equal(await box.getByLabel('我的感悟').inputValue(),'留存文字');
  assert.equal(await box.getByLabel('书中原文').inputValue(),sample.quote);
  await click('关闭');
  await click('放弃修改');
  await open(null);
  assert.equal(await box.getByLabel('我的感悟').isVisible(),false);
});

test('查询断网后恢复连接只读回执',async t=>{
  let reads=0,writes=0;
  const {open,box,click,page}=await setup(t,route=>{
    const req=route.request(),id=new URL(req.url()).searchParams.get('id');
    if(req.method()==='POST')writes++;
    if(!id)return route.fulfill({json:{data:{models:['cli-sol'],grant:'yes'}}});
    if(!reads++)return route.abort();
    return route.fulfill({json:{data:{id,found:true,model:'cli-sol',state:'done',answer:'恢复回答',at:new Date().toISOString()}}});
  });
  await open(sample);
  await click('查字');
  await click('发送问题');
  await box.getByText(/结果未确认/).waitFor();
  await page.evaluate(()=>dispatchEvent(new Event('online')));
  await box.getByText(/恢复回答/).waitFor();
  assert.equal(writes,1);
});

test('等回答时先保存再编辑，查字保留整句和原编号，自动取回且不重发',async t=>{
  let sent,done=false;
  const {box,click,page,open}=await setup(t,route=>{
    const req=route.request(),id=new URL(req.url()).searchParams.get('id');
    if(req.method()==='POST'){assert.ok(!sent);sent=req.postDataJSON();}
    if(!id)return route.fulfill({json:{data:{models:['cli-sol'],grant:'yes'}}});
    assert.equal(id,sent.id);
    return route.fulfill({json:{data:{id,found:true,model:'cli-sol',state:done?'done':'taken',answer:'本句解释',at:new Date().toISOString()}}});
  });
  await open({...sample,quote:'風'},'春風又綠。');
  await click('查字');
  await click('发送问题');
  await box.getByText(/等待.*回答/).waitFor();
  await click('存为笔记');
  await box.locator('article').waitFor();
  await page.evaluate(()=>sessionStorage.clear());
  done=true;
  await click('编辑');
  await box.getByText(/本句解释/).waitFor();
  assert.equal(await box.locator('.companion-preview p').textContent(),readingQuestion(sent));
  assert.ok(await box.getByText('发送问题').isDisabled());
  await page.evaluate(()=>panelApi.close());
  await open(null);
  await box.getByText(/本句解释/).waitFor();
});

test('超过四分钟原授权明确查无回执，允许本人重新发送，不自动投递',async t=>{
  let count=0;
  const {box,open,page,click}=await setup(t,route=>{
    const req=route.request(),id=new URL(req.url()).searchParams.get('id');
    if(req.method()==='POST'){count++;return route.abort();}
    return route.fulfill({json:{data:id?{id,found:false}:{grant:'one',models:['cli-sol']}}});
  });
  await open(sample);
  await click('查字');await click('发送问题');
  await box.getByText(/结果未确认/).waitFor();
  await page.evaluate(()=>{const now=Date.now();Date.now=()=>now+241000;});
  await click('查询回答');
  await box.getByText(/没有送到/).waitFor();
  assert.equal(count,1);
  await click('发送问题');
  await box.getByText(/结果未确认/).waitFor();
  assert.equal(count,2);
});

test('明确拒绝入库时保留原笔记并提示删减',async t=>{
  const {box,save,click}=await setup(t,route=>route.fulfill({status:413,body:''}));
  await save(sample,'不删除');
  await box.getByRole('checkbox').check();
  await click('预览入库');await click('确认入库');
  await box.getByText(/太长，未入库/).waitFor();
  assert.equal(await box.getByText('核对入库结果').count(),0);
  assert.ok(await box.getByText('编辑').isEnabled());
});

test('回看、返回、从这里继续读和独立页失焦快捷键',async t=>{
  const page=await browser.newPage({viewport:{width:320,height:640}});
  t.after(()=>page.close());
  const html=await readFile(new URL('index.html',base),'utf8');
  await page.setContent(html.replace(/<link[^>]+>|<script.*?<\/script>/g,''));
  await page.addStyleTag({content:css});
  const code=await build({stdin:{resolveDir:fileURLToPath(base),contents:`
    import {createReader} from './reader.mjs';
    import {createUI} from './common.mjs';
    const ui=createUI(document,new AbortController().signal);
    ui.$('library').hidden=true;
    ui.$('reader').hidden=false;
    const progress=window.progress={chapter:1,offset:.6,saved:true};
    const doc={chapters:['甲','乙'].map(title=>({title,paragraphs:Array(80).fill('山中问答')}))};
    const reader=window.reader=createReader({ui,sync:{reading(){},read:()=>progress,change:(_,row)=>Object.assign(progress,row)},
      saveSettings(){},returnTo:s=>reader.locate({...s,returning:true}),back:()=>window.left=true});
    window.ready=reader.open({id:'test',title:'山'},doc,new AbortController());
    window.jump=()=>reader.locate({bookId:'test',chapter:0,paragraph:3,offset:0});
  `},bundle:true,write:false,target:'chrome113'});
  await page.addScriptTag({content:code.outputFiles[0].text});
  await page.evaluate(()=>window.ready);
  assert.ok(await page.evaluate(()=>document.querySelector(".pager").getBoundingClientRect().top>=document.getElementById("viewport").getBoundingClientRect().bottom));
  await page.evaluate(()=>window.jump());
  await page.locator('#viewport').evaluate(n=>{n.scrollTop=800;window.dispatchEvent(new Event('pagehide'));});
  await page.click('#return-position');
  await page.waitForSelector('#reader-companion:enabled');
  assert.equal(await page.locator('#text h1').textContent(),'乙');
  assert.equal(await page.evaluate(()=>progress.offset),.6);
  await page.evaluate(()=>window.jump());
  await page.click('#continue-here');
  assert.equal(await page.evaluate(()=>progress.chapter),0);
  assert.doesNotMatch(await page.locator('.kicker').textContent(),/选字后/);
  await page.evaluate(()=>document.activeElement.blur());
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('#reader-companion:enabled');
  assert.equal(await page.locator('#text h1').textContent(),'乙');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>window.left),true);
});

test('回前台续查，回答落盘后清回执，锁定清屏再打开能恢复',async t=>{
  let ready=false,posts=0;
  const {box,click,page,open}=await setup(t,route=>{
    const req=route.request(),id=new URL(req.url()).searchParams.get('id');
    if(req.method()==='POST')posts++;
    if(!id)return route.fulfill({json:{data:{models:['cli-sol'],grant:'yes'}}});
    return route.fulfill({json:{data:{id,found:true,model:'cli-sol',state:ready?'done':'taken',answer:'前台回答',at:new Date().toISOString()}}});
  });
  await open(sample);
  await box.getByLabel('我的感悟').fill('我的想法');
  await click('查字');await click('发送问题');
  await box.getByText(/等待.*回答/).waitFor();
  const hide=value=>page.evaluate(value=>{
    Object.defineProperty(document,'hidden',{configurable:true,value});
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  await hide(true);
  ready=true;
  await hide(false);
  await box.getByText(/前台回答/).waitFor();
  assert.equal(await page.evaluate(()=>sessionStorage.length),0);
  await page.evaluate(()=>panelApi.close());
  assert.equal(await page.locator('.companion').innerHTML(),'');
  await open(null);
  await box.getByText(/前台回答/).waitFor();
  assert.equal(await box.getByLabel('我的感悟').inputValue(),'我的想法');
  assert.equal(posts,1);
});

test('草稿写入失败有明确提示，编辑框中的文字保留',async t=>{
  const {box,page,open}=await setup(t);
  await open(sample);
  await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new DOMException('满','QuotaExceededError');};});
  await box.getByLabel('我的感悟').fill('保留文字');
  await box.getByText(/本机草稿存储不可用/).waitFor();
  assert.equal(await box.getByLabel('我的感悟').inputValue(),'保留文字');
});

// 合成服务端：按 results 依次给出每次提问的结果，同一编号只收一次。
function service(results){
  const sent=[];
  return {sent,respond:route=>{
    const req=route.request(),id=new URL(req.url()).searchParams.get('id');
    if(req.method()==='POST'){
      const body=req.postDataJSON();
      assert.ok(!sent.some(p=>p.id===body.id));
      sent.push(body);
      return route.fulfill({json:{data:{message:{id:body.id}}}});
    }
    if(!id)return route.fulfill({json:{data:{models:['cli-sol','cli-opus'],grant:'yes'}}});
    const n=sent.findIndex(p=>p.id===id);
    return route.fulfill({json:{data:{id,found:true,model:sent[n].model,at:new Date().toISOString(),...results[n]}}});
  }};
}
const reload=async page=>{
  await page.reload();
  await page.evaluate(value=>{window.css=value;},css);
  await page.addScriptTag({content:script});
};
test('额度用完后换模型，同一句能再发并得到回答，答完不重复发',async t=>{
  const {sent,respond}=service([{state:'failed',why:'cli-quota'},{state:'done',answer:'换模型的回答'}]);
  const {box,open,click}=await setup(t,respond);
  await open(sample);
  await click('查字');await click('发送问题');
  await box.getByText('这个模型额度用完了，换一个再试').waitFor();
  await box.getByLabel('直连模型').selectOption('cli-opus');
  assert.equal(await box.getByText(/额度用完/).count(),0);
  await click('发送问题');
  await box.getByText(/换模型的回答/).waitFor();
  assert.deepEqual(sent.map(p=>p.model),['cli-sol','cli-opus']);
  assert.equal(sent[0].question,sent[1].question);
  const send=box.getByRole('button',{name:'发送问题'});
  assert.ok(await send.isDisabled());
  await box.getByLabel('直连模型').selectOption('cli-sol');
  assert.ok(await send.isDisabled());
  assert.equal(sent.length,2);
});
test('超时后重开网页，同一模型能再发，等待时连点只查询',async t=>{
  const results=[{state:'failed',why:'timeout'},{state:'taken'}];
  const {sent,respond}=service(results);
  const {box,open,click,page}=await setup(t,respond);
  await open(sample);
  await click('查字');await click('发送问题');
  await box.getByText(/等太久没有等到回答/).waitFor();
  assert.ok(await box.getByRole('button',{name:'发送问题'}).isEnabled());
  await reload(page);
  await open(null);
  await click('发送问题');
  await box.getByText(/等待.*回答/).waitFor();
  assert.equal(sent.length,2);
  assert.equal(sent[0].model,sent[1].model);
  await box.getByText('查询回答').evaluate(n=>{n.click();n.click();});
  await reload(page);
  await open(null);
  await box.getByText(/等待.*回答/).waitFor();
  assert.equal(await box.getByText('发送问题').count(),0);
  results[1]={state:'done',answer:'第二次的回答'};
  await box.getByText(/第二次的回答/).waitFor();
  assert.ok(await box.getByText('发送问题').isDisabled());
  assert.equal(sent.length,2);
});
test('没有原因或原因不认识时不猜是额度，关页期间没答成的也能再发',async t=>{
  const results=[{state:'taken'},{state:'failed',why:'crashed'}];
  const {sent,respond}=service(results);
  const {box,open,click,page}=await setup(t,respond);
  await open(sample);
  await click('查字');await click('发送问题');
  await box.getByText(/等待.*回答/).waitFor();
  await page.evaluate(()=>panelApi.close());
  results[0]={state:'failed'};
  await reload(page);
  await open(null);
  await box.getByText(/这次没有答成/).waitFor();
  assert.equal(sent.length,1);
  await click('发送问题');
  await box.getByText(/这次没有答成/).waitFor();
  assert.equal(sent.length,2);
  assert.doesNotMatch(await box.innerText(),/额度用完/);
});

test('只选原文看一眼不留草稿，书架仍开全部笔记，写了再清空也一样',async t=>{
  const {box,open,click,page}=await setup(t,route=>route.fulfill({json:{data:{models:['cli-sol','cli-opus'],grant:'yes'}}}));
  const drafts=()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hdy-reader-draft:')).length);
  const shelf=async()=>{
    await open(null);
    assert.equal(await box.locator('[aria-pressed=true]').textContent(),'全部笔记');
    assert.equal(await box.getByRole('button',{name:/^继续草稿/}).count(),0);
  };
  for(const paragraph of [3,4,5]){
    await open({...sample,paragraph});
    await click('提问');
    await box.getByLabel('直连模型').selectOption('cli-opus');
    await click('关闭');
    assert.equal(await box.count(),0);
  }
  assert.equal(await drafts(),0);
  await shelf();
  await open(sample);
  await box.getByLabel('我的感悟').fill('写了又删');
  assert.equal(await drafts(),1);
  await box.getByLabel('我的感悟').fill(' ');
  assert.equal(await drafts(),0);
  await click('关闭');
  assert.equal(await box.count(),0);
  await shelf();
  // 只写问题或手打摘录，都算写过。
  await open(sample);
  await click('提问');
  await box.getByLabel('我的问题').fill('只有问题');
  await page.evaluate(()=>panelApi.close());
  await open(null);
  assert.equal(await box.getByLabel('我的问题').inputValue(),'只有问题');
  await click('关闭');await click('放弃修改');
  await open({...sample,quote:''});
  await box.getByLabel('书中原文').fill('手打的摘录');
  await page.evaluate(()=>panelApi.close());
  await open(null);
  assert.equal(await box.getByLabel('书中原文').inputValue(),'手打的摘录');
});

const hide=(page,value)=>page.evaluate(value=>{
  Object.defineProperty(document,'hidden',{configurable:true,value});
  document.dispatchEvent(new Event('visibilitychange'));
},value);
const later=(page,ms)=>page.evaluate(ms=>{const now=Date.now;Date.now=()=>now()+ms;},ms);
test('离开超过四分钟，回来网慢、登录晚确认，仍自动显示回答，全程只发一次',async t=>{
  const results=[{state:'taken'}],{sent,respond}=service(results);
  let broken=0;
  const {box,open,click,page}=await setup(t,route=>broken-->0?route.abort():respond(route));
  await open(sample);
  await click('查字');await click('发送问题');
  await box.getByText(/等待.*回答/).waitFor();
  await hide(page,true);
  await later(page,360000);
  results[0]={state:'done',answer:'隔了很久的回答'};
  broken=1;
  await page.evaluate(()=>{window.allowed=false;});
  await hide(page,false);
  await box.getByText(/结果未确认/).waitFor();
  await box.getByText(/正在等待确认登录/).waitFor({timeout:5000});
  await page.evaluate(()=>{window.allowed=true;});
  await box.getByText(/隔了很久的回答/).waitFor({timeout:9000});
  assert.equal(sent.length,1);
});
test('重开网页时没连上也自动再查，四分钟后没答成给出明确结果',async t=>{
  const results=[{state:'taken'}],{sent,respond}=service(results);
  let broken=0;
  const {box,open,click,page}=await setup(t,route=>broken-->0?route.abort():respond(route));
  await open(sample);
  await click('查字');await click('发送问题');
  await box.getByText(/等待.*回答/).waitFor();
  await reload(page);
  await later(page,360000);
  results[0]={state:'failed',why:'timeout'};
  broken=1;
  await open(null);
  await box.getByText(/网络还没恢复/).waitFor();
  await box.getByText(/等太久没有等到回答/).waitFor({timeout:5000});
  assert.ok(await box.getByRole('button',{name:'发送问题'}).isEnabled());
  assert.equal(sent.length,1);
});
test('服务端收过却查不到时不再自动查，也不放行重发',async t=>{
  const results=[{state:'taken'}],{sent,respond}=service(results);
  let reads=0;
  const {box,open,click,page}=await setup(t,route=>{
    if(route.request().url().includes('?id='))reads++;
    return respond(route);
  });
  await open(sample);
  await click('查字');await click('发送问题');
  await box.getByText(/等待.*回答/).waitFor();
  results[0]={found:false};
  await later(page,360000);
  await box.getByText(/查不到原来的回执/).waitFor({timeout:5000});
  const before=reads;
  await page.waitForTimeout(3000);
  assert.equal(reads,before);
  assert.equal(await box.getByText('发送问题').count(),0);
  await click('查询回答');
  await box.getByText(/查不到原来的回执/).waitFor();
  assert.equal(sent.length,1);
});

// 合成键盘：视口从 710 缩到 447。面板在手指离开 350 毫秒后才重新定位，等它跑完再量。
const models=route=>route.fulfill({json:{data:{models:['cli-sol'],grant:'yes'}}});
const settle=page=>page.waitForTimeout(450);
async function resize(page,height,width=360){
  await page.setViewportSize({width,height});
  await page.waitForFunction(h=>innerHeight===h,height);
  await settle(page);
}
const cut=(box,...nodes)=>Promise.all(nodes.map(n=>n.evaluate(n=>{
  const a=n.getBoundingClientRect(),d=n.closest('dialog').getBoundingClientRect();
  return Math.round(Math.max(0,d.top-a.top,a.bottom-Math.min(d.bottom,innerHeight)));
})));
const long={...sample,quote:'霁，是雨停以后天色转晴。山路还湿着，林间的雾慢慢散开，溪水清亮起来，远处传来一声鸟鸣，山谷又安静下来。'};
for(const way of ['查字后点问题框','提问直接进入','写感悟时改点问题框'])test('键盘弹出后问题框和发送按钮都完整可见：'+way,async t=>{
  const {page,box,open}=await setup(t,models,360,710,true);
  const tap=name=>box.getByRole('button',{name,exact:true}).tap();
  const question=box.getByLabel('我的问题'),send=box.getByRole('button',{name:'发送问题'});
  await open(long,'霁，是雨停以后天色转晴。');
  if(way==='提问直接进入')await tap('提问');
  else{
    await box.getByLabel('书中原文').evaluate(n=>n.setSelectionRange(0,1));
    await tap('查字');
    await box.locator('select:enabled').waitFor();
    if(way==='写感悟时改点问题框'){
      await box.getByLabel('我的感悟').tap();
      await resize(page,447);
      // 键盘已经开着，不会再有尺寸变化。先摆成只看得到问题框。
      await question.evaluate(n=>{
        const d=n.closest('dialog');
        d.scrollTop+=n.getBoundingClientRect().bottom-d.getBoundingClientRect().bottom+4;
      });
      assert.ok((await cut(box,send))[0]>0);
    }
    await question.tap();
  }
  await resize(page,447);
  assert.ok(await question.evaluate(n=>n.getRootNode().activeElement===n));
  assert.deepEqual(await cut(box,question,send),[0,0]);
});
test('屏幕兼收手写笔、浏览器不报粗指针时，手指点按仍留住按钮，鼠标点按不滚动',async t=>{
  const {page,box,open}=await setup(t,models,360,710);
  const finger=await page.context().newCDPSession(page);
  const press=async(node,mouse)=>{
    await node.scrollIntoViewIfNeeded();
    const b=await node.boundingBox(),x=b.x+b.width/2,y=b.y+b.height/2;
    if(mouse)return page.mouse.click(x,y);
    // 不开触屏模拟，只发真触摸，两项粗指针判断才会都是假。
    await finger.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await finger.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  const question=box.getByLabel('我的问题'),send=box.getByRole('button',{name:'发送问题'});
  const thought=box.getByLabel('我的感悟'),save=box.getByRole('button',{name:'存为笔记'});
  const focused=node=>page.waitForFunction(n=>n.getRootNode().activeElement===n,node);
  await open(long);
  assert.deepEqual(await page.evaluate(()=>['(pointer:coarse)','(any-pointer:coarse)'].map(q=>matchMedia(q).matches)),[false,false]);
  await press(box.getByRole('button',{name:'提问',exact:true}));
  await box.locator('select:enabled').waitFor();
  await focused(await question.elementHandle());
  await resize(page,447);
  assert.deepEqual(await cut(box,question,send),[0,0]);
  await resize(page,710);
  await press(thought);
  await focused(await thought.elementHandle());
  await resize(page,447);
  assert.deepEqual(await cut(box,thought,save),[0,0]);
  // 换回鼠标后，缩小窗口不动面板。
  await resize(page,710);
  await press(question,true);
  await focused(await question.elementHandle());
  await box.evaluate(n=>{n.scrollTop=0;});
  await resize(page,447);
  assert.equal(await box.evaluate(n=>n.scrollTop),0);
});
// 双击问题框选字。间隔从第一下抬手算起，慢的那种第二下抬手已超过 350 毫秒。
for(const [name,gap,hold] of [['快',90,30],['慢',280,130]])test('发送按钮在下方看不见时，双击问题框不会误发：'+name,async t=>{
  const {sent,respond}=service([{state:'taken'}]);
  const {page,box,open}=await setup(t,respond,360,710,true);
  const question=box.getByLabel('我的问题'),send=box.getByRole('button',{name:'发送问题'});
  await open(long);
  await box.getByRole('button',{name:'提问',exact:true}).tap();
  await question.fill('这句话是什么意思，请讲一讲');
  await box.locator('select:enabled').waitFor();
  const finger=await page.context().newCDPSession(page);
  await resize(page,447);
  for(const below of [62,78,94]){
    // 写完感悟，键盘还开着，滑回到只看得见问题框的位置。
    await box.getByLabel('我的感悟').evaluate(n=>n.focus());
    await settle(page);
    await send.evaluate((n,below)=>{
      const d=n.closest('dialog');
      d.scrollTop+=n.getBoundingClientRect().bottom-d.getBoundingClientRect().bottom-below;
    },below);
    assert.deepEqual(await cut(box,question,send),[0,below]);
    const b=await question.boundingBox(),x=b.x+b.width/3,y=b.y+b.height/2;
    for(const [wait,down] of [[0,30],[gap,hold]]){
      await page.waitForTimeout(wait);
      await finger.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await page.waitForTimeout(down);
      await finger.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    await settle(page);
    assert.equal(sent.length,0,'停在 '+below);
    assert.deepEqual(await cut(box,question,send),[0,0]);
  }
});
test('收起键盘去读回答，面板不往下滚',async t=>{
  const results=[{state:'taken'}],{sent,respond}=service(results);
  const {page,box,open}=await setup(t,respond,360,710,true);
  await open(long);
  await box.getByLabel('书中原文').evaluate(n=>n.setSelectionRange(0,1));
  await box.getByRole('button',{name:'查字',exact:true}).tap();
  await box.locator('select:enabled').waitFor();
  await box.getByRole('button',{name:'发送问题'}).tap();
  await box.getByText(/等待.*回答/).waitFor();
  await box.getByLabel('我的感悟').tap();
  await resize(page,447);
  results[0]={state:'done',answer:'这一段回答比较长，读的时候需要从头看起。'.repeat(16)};
  await box.getByText(/这一段回答比较长/).waitFor({timeout:5000});
  await settle(page);
  const top=await box.evaluate(n=>n.scrollTop);
  await resize(page,710);
  assert.equal(await box.evaluate(n=>n.scrollTop),top);
  assert.equal(sent.length,1);
});
test('键盘弹出后感悟框和保存按钮都完整可见',async t=>{
  const {page,box,open}=await setup(t,models,360,710,true);
  await open(long);
  const thought=box.getByLabel('我的感悟'),save=box.getByRole('button',{name:'存为笔记'});
  await thought.tap();
  await resize(page,447);
  assert.deepEqual(await cut(box,thought,save),[0,0]);
  await box.getByRole('button',{name:'提问',exact:true}).tap();
  await resize(page,710);
  await thought.tap();
  await resize(page,447);
  assert.deepEqual(await cut(box,thought,save),[0,0]);
});

test('本人滑动后、只打字、焦点不在框里，都不抢滚动',async t=>{
  const {page,box,open}=await setup(t,models,360,710,true);
  const question=box.getByLabel('我的问题'),send=box.getByRole('button',{name:'发送问题'});
  const top=()=>box.evaluate(n=>n.scrollTop);
  const back=()=>box.evaluate(n=>{n.scrollTop=0;});
  await open(long);
  await box.getByRole('button',{name:'提问',exact:true}).tap();
  await resize(page,447);
  // 真触摸滑回顶部，再打字、候选栏让面板又矮一点。
  const touch=await page.context().newCDPSession(page);
  const swipe=async()=>{
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:180,y:150}]});
    for(let y=180;y<=390;y+=30)await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:180,y}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  const before=await top();
  await swipe();
  await page.waitForFunction(n=>document.body.shadowRoot.querySelector('.companion').scrollTop<n,before);
  await back();
  await resize(page,400);
  assert.equal(await top(),0);
  // 收起键盘后焦点还在，再点问题框，键盘弹出时重新留在可见处。
  await resize(page,710);
  await question.tap();
  await resize(page,447);
  assert.deepEqual(await cut(box,question,send),[0,0]);
  await question.pressSequentially('这句');
  await box.evaluate(n=>{n.scrollTop-=20;});
  const typed=await top();
  await question.pressSequentially('话');
  await settle(page);
  assert.equal(await top(),typed);
  await question.evaluate(n=>n.blur());
  await back();
  await resize(page,400);
  assert.equal(await top(),0);
});
test('电脑上缩小窗口不滚动面板，关掉面板后不留监听',async t=>{
  const {page,box,open,click}=await setup(t,models,1280,900);
  await open(long);
  await click('提问');
  await box.locator('select:enabled').waitFor();
  await box.evaluate(n=>{n.scrollTop=0;});
  await resize(page,447,1280);
  assert.equal(await box.evaluate(n=>n.scrollTop),0);
  // 面板真变矮时数一数排了几次定位。关掉后应当一次也没有。
  await page.evaluate(()=>{
    const old=window.setTimeout;
    window.placed=0;
    window.setTimeout=(fn,ms,...args)=>{if(ms===350)placed++;return old(fn,ms,...args);};
    window.matchMedia=()=>({matches:true});
    panelApi.close();
    panelApi.open({bookId:'x',title:'书',author:'',chapter:0,chapterTitle:'章',offset:0,paragraph:0,quote:'字'});
  });
  await box.getByLabel('我的感悟').waitFor();
  const placed=async height=>{
    await page.evaluate(()=>{window.placed=0;});
    await resize(page,height,1280);
    return page.evaluate(()=>window.placed);
  };
  assert.equal(await placed(430),2);
  assert.equal(await placed(440),0);
  await page.evaluate(()=>panelApi.close());
  assert.equal(await placed(420),0);
});
