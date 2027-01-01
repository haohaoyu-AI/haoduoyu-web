// node --test reading/tests/tutor-283-browser.mjs  283 D组：小书童对话（桌面与手机验收）
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright';

const base=new URL('../ui/',import.meta.url);
const css=await readFile(new URL('style.css',base),'utf8')+'\n'+await readFile(new URL('tutor-283.css',base),'utf8');
const script=(await build({stdin:{resolveDir:fileURLToPath(base),contents:`
  import {createUI} from './common.mjs';
  import {createChat} from './chat.mjs';
  import {createTutor} from './tutor.mjs';
  import {inlineTranslation} from './inline-translation.mjs';
  window.inlineTranslation=inlineTranslation;
  import {createNotebook} from './notebook.mjs';
  const root=document.body.attachShadow({mode:'open'});
  root.innerHTML='<style>'+window.css+'</style><main id="reading-app"><p id="toast" hidden></p><dialog id="panel"><button id="close"></button><div id="panel-body"></div></dialog></main>';
  let life;
  window.jumped=[];
  window.libraryCalls=0;
  window.mindCalls=0;
  window.mount=(scope='test283')=>{
    life?.abort();
    life=new AbortController();
    root.querySelectorAll('.tutor').forEach(n=>n.remove());
    const ui=createUI(root,life.signal),notebook=createNotebook({scope,signal:life.signal});
    const chat=createChat({scope,signal:life.signal,check:async()=>true});
    window.tutor=createTutor({
      ui,chat,notebook,scope,
      currentBook:()=>({book:{id:'local-283',title:'苏东坡新传'},chapters:[{title:'第一章',paragraphs:['a']},{title:'金莲烛',paragraphs:['第一段','第二段']}]}),
      jump:spot=>{window.jumped.push(spot);},
      library:async()=>{
        window.libraryCalls++;
        return [{title:'东坡志林',text:'苏轼在改官案后仍从容读书。',source:{bookId:'other-1',chapter:0,paragraph:0,offset:0,quote:'苏轼在改官案后仍从容读书。'}}];
      },
      mind:{
        canRelate:()=>true,
        enrich:fields=>{
          window.mindCalls++;
          return {fields:{...fields,question:fields.question+'\\n[已授权记忆]'},personal:true,consent:{versions:{v:1},valid:()=>true}};
        },
        command(){},learn(){},manage(){}
      }
    });
  };
  mount();
`},bundle:true,write:false,target:'chrome113'})).outputFiles[0].text;

let browser;
before(async()=>{browser=await chromium.launch({args:['--no-sandbox']});});
after(()=>browser.close());

async function openHarness(t,{width,height}){
  const page=await browser.newPage({viewport:{width,height}});
  page.setDefaultTimeout(6000);
  const errors=[],posts=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const req=route.request(),url=req.url();
    if(url==='https://reader.test/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><body></body>'});
    if(url==='https://reader.test/reading/kitten.webp')return route.fulfill({contentType:'image/webp',path:fileURLToPath(new URL('kitten.webp',base))});
    if(url.startsWith('https://reader.test/api/v1/buddy/chat/reader')){
      if(req.method()==='POST'){
        const body=req.postDataJSON();
        posts.push(body);
        return route.fulfill({json:{data:{message:{id:body.id}}}});
      }
      const id=new URL(url).searchParams.get('id');
      if(!id)return route.fulfill({json:{data:{models:['cli-astra'],grant:'g283'}}});
      return route.fulfill({json:{data:{id,found:true,state:'done',model:'cli-astra',at:new Date().toISOString(),answer:'这是结合原文的回答。'}}});
    }
    errors.push(url);return route.abort();
  });
  await page.goto('https://reader.test/');
  await page.evaluate(value=>{window.css=value;},css);
  await page.addScriptTag({content:script});
  const box=page.locator('.tutor:not([hidden])');
  return {page,box,posts};
}

for(const {name,width,height,mobile} of [
  {name:'桌面端 1280x800',width:1280,height:800,mobile:false},
  {name:'手机端 390x844',width:390,height:844,mobile:true}
]){
  test(`${name}：打开有内容无额外请求、复用译注与真实前后联系、总结收进更多、跨书与联系自己按需授权触发、开始聊天收起推荐`,async t=>{
    const {page,box,posts}=await openHarness(t,{width,height});
    await page.evaluate(()=>{
      const rows=[
        {chapter:1,chapterTitle:'金莲烛',paragraph:1,offset:0.4,quote:'去年冬季，赵君锡提出改官案，苏轼没有急着辩白，而是先想自己要留下做什么。'},
        {chapter:1,chapterTitle:'金莲烛',paragraph:0,offset:0.1,quote:'前一章苏轼在衡量别人的文章，反复斟酌去取。'}
      ];
      tutor.open({
        kind:'book',
        source:{bookId:'local-283',title:'苏东坡新传',author:'测试作者',chapter:1,chapterTitle:'金莲烛',offset:0.4,paragraph:null,start:null,quote:''},
        annotations:()=>[{paragraph:1,quote:rows[0].quote,解:'回应指责与决定留下做什么，苏轼把两件事分开了。',音:'劾读 hé'}],
        location:{atEnd:()=>false,list:()=>rows,update(){},light(){},listen(){}}
      });
    });

    // 打开即有内容，不自动发 AI 请求，也不自动拉取跨书/私人数据
    await box.locator('.tutor-opening').waitFor({state:'visible'});
    assert.equal(posts.length,0,'打开面板不能额外自动发 AI 请求');
    assert.equal(await page.evaluate(()=>window.libraryCalls),0,'打开面板不能自动查跨书');
    assert.equal(await page.evaluate(()=>window.mindCalls),0,'打开面板不能自动取个人记忆');
    await box.locator('.tutor-opening-insight').getByText('把两件事分开了').waitFor();
    await box.locator('.tutor-opening-link').getByText('苏轼').waitFor();
    assert.equal(await box.locator('.tutor-opening-facets button').count(),2,'应显示音/解分项追问');

    // 「总结这一页」已收进更多（小书童设置），不在主 chips 区
    assert.equal(await box.locator('.tutor-chips').getByRole('button',{name:'总结这一页'}).count(),0);
    await box.locator('.tutor-settings summary').click();
    await box.locator('.tutor-foot').getByRole('button',{name:'总结这一页'}).waitFor({state:'visible'});
    await box.locator('.tutor-settings summary').click();

    // 显式点击「跨书关联」才触发 library 查询
    await box.locator('.tutor-opening-actions').getByRole('button',{name:'跨书关联'}).click();
    await box.getByText('别的书里划过的相近句子').waitFor();
    assert.equal(await page.evaluate(()=>window.libraryCalls),1);

    // 重新打开，测试「联系自己」按现有 mind 授权发问，且开始聊天后收起推荐
    await page.evaluate(()=>{
      const rows=[
        {chapter:1,chapterTitle:'金莲烛',paragraph:1,offset:0.4,quote:'去年冬季，赵君锡提出改官案，苏轼没有急着辩白，而是先想自己要留下做什么。'},
        {chapter:1,chapterTitle:'金莲烛',paragraph:0,offset:0.1,quote:'前一章苏轼在衡量别人的文章，反复斟酌去取。'}
      ];
      tutor.open({
        kind:'book',
        source:{bookId:'local-283',title:'苏东坡新传',author:'测试作者',chapter:1,chapterTitle:'金莲烛',offset:0.4,paragraph:null,start:null,quote:''},
        annotations:()=>[{paragraph:1,quote:rows[0].quote,解:'回应指责与决定留下做什么，苏轼把两件事分开了。'}],
        location:{atEnd:()=>false,list:()=>rows,update(){},light(){},listen(){}}
      });
    });
    await box.locator('.tutor-opening').waitFor({state:'visible'});
    await box.locator('.tutor-opening-actions').getByRole('button',{name:'联系自己'}).click();
    await box.getByText('这是结合原文的回答。').waitFor();
    assert.equal(posts.length,1);
    assert.equal(await page.evaluate(()=>window.mindCalls),1,'点联系自己后才按授权走 mind.enrich');
    assert.ok(posts[0].memory,'应携带授权记忆版本');
    assert.equal(await box.locator('.tutor-opening').isHidden(),true,'开始聊天后应收起推荐');
  });
}

for(const choice of ['原句','另一段','跨章同句']){
  test('从音进入再选择'+choice+'，推荐和实际发送的原文只跟随当前选句',async t=>{
    const {page,box,posts}=await openHarness(t,{width:1280,height:800});
    const old='岸边泊着一只船。',other='渔民收起了渔网。';
    await page.evaluate(({old,other})=>{
      const pick={chapter:1,chapterTitle:'渡口',paragraph:0,start:0,quote:old,kind:'音',gloss:'音 · 泊读 bó'};
      const rows=[{chapter:1,chapterTitle:'渡口',paragraph:1,start:0,quote:other},
        {chapter:2,chapterTitle:'归途',paragraph:0,start:0,quote:old}];
      const text=document.createElement('article');
      text.innerHTML='<p><span data-covered data-gloss="音 · 泊读 bó"><button class="guide-note" data-label="音" data-note="泊读 bó"></button></span></p>';
      text.querySelector('span').prepend(old);
      document.body.shadowRoot.append(text);
      const inline=inlineTranslation({text,cacheScope:()=>({chapter:1}),screen:()=>({top:-Infinity,bottom:Infinity})});
      tutor.open({kind:'book',guidePick:pick,source:{bookId:'local-283',title:'岸边',chapter:1,chapterTitle:'渡口',offset:0,quote:''},
        annotations:inline.annotations,location:{list:()=>rows,update(){},light(){},listen(){}}});
    },{old,other});
    const first=box.locator('.tutor-opening-questions button').first();
    assert.match(await first.innerText(),/为什么这里这样读/);
    if(choice!=='原句'){
      await box.getByLabel('切换当前段落').click();
      await box.locator('.point-options button').nth(choice==='另一段'?1:2).click();
      assert.doesNotMatch(await first.innerText(),/读/);
      assert.doesNotMatch(await box.locator('.tutor-opening').innerText(),/泊读|追问 · 音/);
    }
    const selected=choice==='另一段'?other:old;
    assert.equal(await box.locator('.tutor-opening-quote').innerText(),selected);
    await first.click();
    await box.getByText('这是结合原文的回答。').waitFor();
    assert.equal(posts.length,1);
    assert.ok(posts[0].quote.includes(selected));
    if(choice==='另一段')assert.ok(!posts[0].quote.includes(old));
    assert.equal(posts[0].question.includes('「音」'),choice==='原句');
    assert.equal(posts[0].quote.includes('泊读'),choice==='原句');
    assert.equal(posts[0].chapterTitle,choice==='跨章同句'?'归途':'渡口');
  });
}
