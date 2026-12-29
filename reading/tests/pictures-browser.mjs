// node tests/pictures-browser.mjs [截图目录]  图片 EPUB：云盘里一百多兆的一本，按页取、翻页、续读、断网重试、内存。
// 书、图和云盘都是现编的。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {comicEpub,pageColor} from './pictures-fixtures.mjs';

const dir=process.argv[2]||'artifacts/pictures';
await mkdir(dir,{recursive:true});
const pages=240,author='小舟';
// 同一卷的两个版本：书里写的书名一样，文件名不同。
const books=[['comic-a','海岛漫游 01 旧版.epub',comicEpub({pages,padding:510000,author,w:600,h:900})],
  ['comic-b','海岛漫游 01 新版.epub',comicEpub({pages:180,padding:210000,author,extra:{'OPS/note.txt':[new Uint8Array(9),{level:0}]}})],
  ['comic-r','右翻的漫画.epub',Buffer.from(comicEpub({pages:40,padding:200000,title:'右翻的漫画',author,rtl:true}))]];
const size=books[0][2].length;
assert.ok(size>116*1048576,'合成的这本 '+size);
const browser=await chromium.launch({args:['--enable-precise-memory-info']});
let origin,drive,close;
const media=()=>drive.calls.filter(c=>c.url.searchParams.get('alt')==='media'&&c.url.pathname.includes('comic'));
const bytes=calls=>calls.reduce((n,c)=>{const [,a,b]=/(\d+)-(\d+)/.exec(c.range||'')||[];return n+(b?b-a+1:size);},0);
try{
  for(const [width,height,mobile] of [[1360,900,false],[390,844,true]]){
    // 读到哪会在设备之间同步，每个宽度各用一份新的，才都从第一页开始。
    ({origin,drive,close}=await startPreview());
    for(const book of books)drive.file(...book);
    const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?3:1});
    const p=await context.newPage(),errors=[];
    p.setDefaultTimeout(9000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('request',r=>{if(!r.url().startsWith(origin)&&!/^(data|blob):/.test(r.url()))errors.push('站外请求');});
    const shown=n=>p.waitForFunction(({n,color,pages})=>{
      const canvas=document.querySelector('#text canvas');
      if(!canvas?.width||!document.querySelector('.kicker')?.textContent.startsWith(n+' / '))return false;
      const [r,g,b]=canvas.getContext('2d').getImageData(canvas.width/2,canvas.height/2,1,1).data;
      return r===color[0]&&g===color[1]&&b===color[2];
    },{n,color:pageColor(n)});
    const open=name=>p.locator('#books').getByRole('button',{name:'阅读《'+name+'》',exact:true}).click();
    await p.goto(origin+'/reading/');
    await open('海岛漫游 01 旧版').catch(async e=>{console.log(await p.locator('#books').innerText());throw e;});
    const start=media().length;
    await shown(1);
    assert.equal(await p.locator('#panel[open]').count(),0,'不弹扫描版提示');
    const box=await p.locator('#text canvas').boundingBox(),view=await p.locator('#viewport').boundingBox();
    assert.ok(box.height<=view.height&&box.width<=view.width+1,'整页放进屏幕');
    await p.screenshot({path:dir+'/'+width+'-漫画.png'});
    // 连翻三十页：每页大约两次请求，只取看到的和下一页。
    for(let n=2;n<=31;n++){
      if(mobile&&n%2)await p.touchscreen.tap(width-30,height/2);
      else if(n%3===0)await p.keyboard.press('ArrowRight');
      else await p.click('#next');
      await shown(n);
    }
    const used=media().slice(start);
    assert.ok(used.every(c=>c.range),'从不整本取');
    assert.ok(used.length<=80,'请求次数 '+used.length);
    assert.ok(bytes(used)<33*560000+1048576,'传输 '+bytes(used));
    if(mobile){await p.touchscreen.tap(20,height/2);await shown(30);await p.touchscreen.tap(width-20,height/2);await shown(31);}
    // 开着小书童再收起，这一页还是原来的大小、原来的地方。
    const sheet=()=>p.locator('#text canvas').evaluate(n=>{const {left,top,width,height}=n.getBoundingClientRect();return [left,top,width,height].map(Math.round);});
    const before=await sheet();
    await p.click('#reader-tutor');
    await p.locator('.tutor:not([hidden])').waitFor();
    await p.waitForTimeout(350);
    await p.screenshot({path:dir+'/'+width+'-漫画小书童.png'});
    await p.locator('.tutor').getByRole('button',{name:'关闭小书童'}).click();
    await p.waitForTimeout(350);
    assert.deepEqual(await sheet(),before,'收起小书童后图挪了');
    await shown(31);
    await p.waitForTimeout(950);
    const heap=await p.evaluate(()=>{globalThis.gc?.();return performance.memory.usedJSHeapSize;});
    assert.ok(heap<60*1048576,'脚本内存 '+heap);
    // 跳页、断网提示、恢复后重试。
    await p.click('#toc');
    await p.getByPlaceholder('输入页码').fill('200');
    await p.getByPlaceholder('输入页码').press('Enter');
    await shown(200);
    await p.waitForTimeout(300);
    await p.route('**/api/reading/drive/**',route=>route.abort());
    await p.click('#toc');
    await p.getByPlaceholder('输入页码').fill('120');
    await p.getByPlaceholder('输入页码').press('Enter');
    await p.getByText('这一页暂时无法显示').waitFor();
    await p.unroute('**/api/reading/drive/**');
    await p.getByRole('button',{name:'重新加载'}).click();
    await shown(120);
    await p.waitForTimeout(950);
    // 关掉再开，从原来那页接着看。
    await p.click('#back');
    await p.reload();
    await p.locator('#resume button').click();
    await shown(120);
    await p.click('#tune');
    await p.getByRole('button',{name:'200%'}).click();
    await p.click('#close');
    await p.waitForFunction(()=>document.querySelector('#text canvas').clientWidth>innerWidth*.9);
    if(mobile){
      // 放大后只比屏幕高一点点，往下挪到头，图的下沿也不能还压在底栏后面。
      await p.click('#tune');await p.getByRole('button',{name:'125%'}).click();await p.click('#close');
      await p.waitForFunction(()=>Math.abs(document.querySelector('#text canvas').clientWidth-innerWidth*1.25)<2);
      const [low,foot]=await p.evaluate(()=>{const view=document.querySelector('#viewport');view.scrollTop=view.scrollHeight;
        return ['#text canvas','.pager'].map(s=>document.querySelector(s).getBoundingClientRect()).map((r,i)=>Math.round(i?r.top:r.bottom));});
      assert.ok(low<=foot,'放大后图的下沿被底栏盖住 '+low+' '+foot);
    }
    await p.click('#tune');await p.getByRole('button',{name:'100%'}).click();await p.click('#close');
    await p.click('#back');
    // 从右往左翻的书，点左边是下一页，方向键也跟着反过来。
    await open('右翻的漫画');
    await shown(1);
    if(mobile)await p.touchscreen.tap(20,height/2);else await p.mouse.click(40,height/2);
    await shown(2);
    await p.keyboard.press('ArrowLeft');await shown(3);
    await p.keyboard.press('ArrowRight');await shown(2);
    await p.click('#back');
    // 另一个版本单独一本，进度分开。打开过以后仍按文件名区分。
    await open('海岛漫游 01 新版');
    await shown(1);
    await p.click('#back');
    const names=await p.locator('.open').evaluateAll(n=>n.map(b=>b.getAttribute('aria-label')).filter(t=>t.includes('海岛')));
    assert.deepEqual(names.sort(),['阅读《海岛漫游 01 新版》','阅读《海岛漫游 01 旧版》']);
    await p.screenshot({path:dir+'/'+width+'-漫画书架.png'});
    assert.deepEqual(errors,[]);
    console.log('✓ '+width+'：'+Math.round(size/1048576)+' MB、'+pages+' 页，翻 31 页共 '+used.length+' 次请求、'+Math.round(bytes(used)/1048576)+' MB，脚本内存 '+Math.round(heap/1048576)+' MB');
    await context.close();close();close=null;
  }
}finally{await browser.close();close?.();}
process.exit(0);
