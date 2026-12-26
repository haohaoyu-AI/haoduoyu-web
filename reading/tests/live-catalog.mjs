// Explicit live test, Node 24. Uses the existing dist/reading build and public mirrors.
// node reading/tests/live-catalog.mjs                     # entire catalog, sequential
// node reading/tests/live-catalog.mjs 红楼梦 lib-23839   # exact titles or IDs
import {mkdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {catalog} from '../library/index.mjs';
import {formatBook,fingerprint} from '../library/edition.mjs';
import {fingerprints} from '../library/fingerprints.mjs';
import {openText} from '../formats/text.mjs';

const args=process.argv.slice(2);
const selected=new Set(args.map(arg=>catalog.find(b=>[b.id,b.id.slice(4),b.title].includes(arg))));
if(selected.has(undefined)){
  console.error('用法：node reading/tests/live-catalog.mjs [红楼梦 lib-23839 23950 …]，省略书目查全部。');
  process.exit(args.length===1&&args[0]==='--help'?0:2);
}
const books=selected.size?[...selected]:catalog;
const output=fileURLToPath(new URL('../artifacts/catalog/',import.meta.url));
const report=output+(selected.size?'selection':'report')+'.json';
// Independent known counts for editions checked in library/verify.mjs.
const counts={24264:120,23950:120,23962:100,23863:71,23835:100,51828:496,25192:4,
  52323:320,23839:20,25501:69,23873:305,25225:222};

// Only fixed diagnostics go to disk. Never serialize responses, session data or exception messages.
class CheckError extends Error {}
function check(ok,reason){
  if(!ok)throw new CheckError(reason);
}
function same(actual,expected){
  return actual.length===expected.length&&actual.every((line,i)=>line===expected[i]);
}
async function checkChapter(page,chapters,index){
  const chapter=chapters[index];
  const body=page.locator('#text p');
  await body.first().waitFor();
  check(await page.locator('#text .kicker').textContent()===`第 ${index+1} / ${chapters.length} 节`,'章节序号或总数不符');
  check(await page.locator('#text h1').textContent()===chapter.title,'章节标题不符');
  check(same(await body.allTextContents(),chapter.paragraphs),'章节正文与取回的原文不符');
  check(chapter.paragraphs.some(p=>/\p{Script=Han}/u.test(p)),'无中文正文');
  check(await page.locator('#prev').isDisabled()===(index===0)&&
    await page.locator('#next').isDisabled()===(index===chapters.length-1),'翻页边界错误');
}

async function checkDirectory(page,chapters,shot){
  await page.click('#toc');
  const list=page.locator('#panel[open] .chapters');
  check(await list.locator('[aria-current=true]').textContent()===chapters[0].title,'目录当前项不符');
  if(chapters.length>1)await shot('directory');
  const titles=[];
  // Long directories render in pages. Walk the visible buttons instead of reading the JS model.
  for(;;){
    const labels=await list.locator('button').allTextContents();
    if(labels[0]==='往前翻')labels.shift();
    const more=labels.at(-1)==='往后翻';
    if(more)labels.pop();
    titles.push(...labels);
    check(labels.length&&titles.length<=chapters.length,'目录分页异常');
    if(!more)break;
    await list.getByRole('button',{name:'往后翻',exact:true}).click();
  }
  check(same(titles,chapters.map(c=>c.title)),'目录数量、顺序或篇名不符');
  await list.locator('button').last().click();
  await page.locator('#panel').waitFor({state:'hidden'});
}

async function verify(browser,origin,book,result,capture){
  const page=await browser.newPage({viewport:{width:1280,height:800},serviceWorkers:'block'});
  page.setDefaultTimeout(6500);
  const endpoint=origin+'/api/reading/public/'+book.id;
  let opening=false,requests=0,blocked=false,pageError=false;
  page.on('pageerror',()=>{pageError=true;});
  const shot=async name=>{
    if(capture)await page.screenshot({path:output+book.id+'-'+name+'.png',animations:'disabled'});
  };
  try{
    // Chromium can return an empty DevTools body when the reader consumes a Blob.
    // Observe a clone of that one real fetch, leaving the reader's response untouched.
    await page.addInitScript(url=>{
      const fetchBook=window.fetch;
      window.fetch=async(...args)=>{
        const response=await fetchBook(...args);
        if(response.url===url)window.catalogText=response.clone().text();
        return response;
      };
    },endpoint);
    await page.context().route('**/*',route=>{
      const request=route.request(),url=new URL(request.url());
      const isBook=url.pathname.startsWith('/api/reading/public/');
      if(url.origin!==origin||isBook&&(!opening||url.href!==endpoint||request.method()!=='GET'||++requests!==1)){
        blocked=true;
        return route.abort();
      }
      return route.continue();
    });
    result.stage='搜索';
    await page.goto(origin+'/reading/');
    await page.fill('#query',book.title);
    await page.click('#search button');
    const first=page.locator('#books .open').first();
    check((await page.locator('#heading').textContent()).startsWith('搜索结果')&&
      await first.locator('strong').textContent()===book.title,'搜索首项不是目标书');
    check(!blocked&&!requests,'搜索时出现异常请求');
    await shot('search');

    result.stage='实取';
    opening=true;
    const [response]=await Promise.all([page.waitForResponse(endpoint,{timeout:26000}),first.click()]);
    result.status=response.status();
    check(result.status===200,'实取失败');
    check(/^text\/plain; charset=utf-8$/i.test(response.headers()['content-type']),'书源格式错误');
    await page.locator('#reader').waitFor();
    let text=await page.evaluate(()=>window.catalogText);
    result.deviceLayout=response.headers()['x-reading-layout']==='local';
    if(result.deviceLayout){
      const number=Number(book.id.slice(4));
      const body=text.replace(/\r\n?/g,'\n').normalize('NFC');
      check(await fingerprint(body)===fingerprints[number],'原典校验失败');
      text=formatBook(body,number);
    }
    check(text&&!text.includes('\uFFFD'),'实取正文为空或存在解码错误');
    const bytes=new TextEncoder().encode(text);
    result.bytes=bytes.length;
    check(!/gutenberg|https?:\/\/|Produced by|^Author:|^Title:/im.test(text),'正文含书源外框');
    const {chapters}=await openText(bytes,book.title);
    result.chapters=chapters.length;
    const expected=counts[book.id.slice(4)];
    check(!expected||chapters.length===expected,'与已核版本章节数不符');

    result.stage='首节';
    check(await page.locator('#current').textContent()===book.title,'阅读器书名不符');
    if(book.id==='lib-23835'){
      check(chapters[34].paragraphs.some(line=>line.startsWith('尾声：'))&&
        chapters[35].title.startsWith('第三十六回'),'诗曲被误列为单独章节');
    }
    await checkChapter(page,chapters,0);
    if(chapters.length>1)await shot('first');
    result.stage='目录';
    await checkDirectory(page,chapters,shot);
    result.stage='末节';
    await checkChapter(page,chapters,chapters.length-1);
    const last=page.locator('#text p').last();
    await last.scrollIntoViewIfNeeded();
    check(await last.isVisible()&&await page.locator('#text .end').textContent()==='读完本书','书尾不可读');
    if(chapters.length>1)await shot('last');
    check(!pageError&&!blocked&&requests===1,'页面异常、越界请求或重复取书');
    result.stage='通过';
  }finally{
    await page.close();
  }
}

await mkdir(output,{recursive:true});
const browser=await chromium.launch();
const results=[];
let preview;
try{
  preview=await startPreview();
  for(const [i,book] of books.entries()){
    if(i)await delay(2000);
    const result={id:book.id,title:book.title,stage:'启动'};
    results.push(result);
    const start=Date.now();
    try{
      await verify(browser,preview.origin,book,result,i===0);
    }catch(error){
      result.error=error instanceof CheckError?error.message:error.name==='TimeoutError'?'超时':'执行异常';
      process.exitCode=1;
    }
    result.ms=Date.now()-start;
    console.log(`[${i+1}/${books.length}]`,JSON.stringify(result));
    await writeFile(report,JSON.stringify({total:books.length,results},null,2)+'\n');
    if(!browser.isConnected())break;
  }
  console.log(`通过 ${results.filter(r=>!r.error).length}/${books.length}`,report);
}finally{
  preview?.close();
  await browser.close();
}
