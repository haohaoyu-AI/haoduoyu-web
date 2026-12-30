// cd reading && node build.mjs && node tests/citation-browser.mjs [截图目录]
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {buddyCitations} from '../../web/buddy-citations.mjs';
import {e} from '../../web/core/dom.mjs';

const dir=process.argv[2]||'artifacts/citations';
await mkdir(dir,{recursive:true});
const text='「潮水退了，灯亮了。」 [1]\n\n出处\n[1] 《江畔来信》第 2 章 第二章 灯塔';
const wrong={
  错章:text.replace('第二章 灯塔','第三章 大雾'),
  虚构:text.replace('潮水退了，灯亮了。','乌云散了，帆升了。'),
  别章:text.replace('潮水退了，灯亮了。','江边停着一条船。'),
  旧回答:text.replace('「潮水退了，灯亮了。」','见第二章'),
  重复:text.replace(' [1]',' [1] 「捏造的文字。」 [1]')
};
const spaced=text.replace('「潮水退了，灯亮了。」','“潮 水退了,\n灯亮了!”');
const {origin,drive,tutor,close,cookie}=await startPreview(0,{answer:(_,body)=>{
  const question=body.question.split('\n')[0];
  return Object.entries(wrong).find(([kind])=>question.includes(kind))?.[1]||spaced;
}});
const browser=await chromium.launch();
try{
  drive.file('letters','江畔来信 - 阿岸.txt','第一章 江畔\n江边停着一条船。\n第二章 灯塔\n潮水退了，灯亮了。');

  const render=(text,who='agent-shutong')=>buddyCitations({text},who,e);
  for(const other of [text.split('\n')[0],text.replace('第 2 章',''),text.replace('[1]','[3]'),text.replace('江畔来信','')])
    assert.equal(render(other),e(other));
  assert.equal(render(text,'agent-aya'),e(text));
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const [name,value]=cookie.split('=');
  await page.context().addCookies([{name,value,url:origin}]);
  const script=await build({stdin:{resolveDir:process.cwd(),contents:`
    import {watchBuddyCitations} from '../web/buddy-citations.mjs';
    import {e} from '../web/core/dom.mjs';
    watchBuddyCitations(document.querySelector('main'),e);
  `},bundle:true,format:'esm',write:false});
  const messages=[text,spaced,...Object.values(wrong)].map(t=>'<div>'+render(t)+'</div>').join('');
  await page.route(origin+'/chat',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:
    '<meta name="viewport" content="width=device-width"><style>main{white-space:pre-wrap;font:14px/1.25 sans-serif}a{color:#247568}</style><b>小书童</b><main>'+messages+'</main>'}));
  page.setDefaultTimeout(7000);
  await page.goto(origin+'/chat');
  assert.equal(await page.locator('a').count(),0);
  await page.addScriptTag({type:'module',content:script.outputFiles[0].text});
  await page.locator('[data-book-candidate]').first().waitFor({state:'detached'});
  const rows=page.locator('main div');
  assert.deepEqual(await rows.evaluateAll(els=>els.map(el=>el.querySelectorAll('a').length)),[2,2,0,0,0,0,0]);
  await page.screenshot({path:dir+'/citation.png'});
  for(const link of await rows.first().locator('a').all()){
    const [book]=await Promise.all([page.waitForEvent('popup'),link.click()]);
    book.setDefaultTimeout(4500);
    try{
      await book.locator('#reader').waitFor();
      assert.match(await book.locator('#reader').innerText(),/潮水退了，灯亮了/);
      await book.screenshot({path:dir+'/chapter.png'});
    }catch(error){console.error((await book.locator('body').innerText()).slice(-350));throw error;}
    await book.close();
  }
  await page.goto(origin+'/reading/#cite=江畔来信&chapter=2&heading=不相符');
  await page.getByText('这本书的章节和出处对不上，请核对版本').waitFor({timeout:4500});
  assert.equal(await page.locator('#reader').isVisible(),false);
  // 书房第一章直接提问，真实经过收发、展开和同页定位。
  await page.goto(origin+'/reading/');
  await page.locator('#books .open').filter({hasText:'江畔来信'}).first().click();
  await page.locator('#text').getByText('江边停着一条船。').waitFor();
  await page.click('#reader-tutor');
  const ask=async question=>{
    await page.locator('.tutor textarea').fill(question);
    await page.getByRole('button',{name:'问',exact:true}).click();
    const card=page.locator('.tutor .answer').last();
    await card.locator('.answer-tools').getByText('存笔记',{exact:true}).waitFor();
    await card.locator('.answer-rest summary').click();
    return card;
  };
  for(const kind of Object.keys(wrong)){
    const rejected=await ask('原文出处，'+kind+'测试');
    assert.equal(await rejected.locator('a').count(),0,kind);
  }
  const card=await ask('原文出处在哪一章？');
  assert.match(tutor.asked.at(-1).body.question,/翻到的原文/);
  assert.equal(await card.locator('a').count(),2);
  const source=card.locator('.answer-rest a');
  await source.scrollIntoViewIfNeeded();
  await page.screenshot({path:dir+'/tutor.png'});
  await source.click();
  await page.locator('#text').getByText('潮水退了，灯亮了。').waitFor();
  assert.equal(await page.locator('.tutor').isVisible(),false);
  await page.screenshot({path:dir+'/tutor-chapter.png'});
}finally{await browser.close();await close();}
