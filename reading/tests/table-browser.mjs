// node tests/table-browser.mjs  封面核对表、书单、云盘清单谁先谁后、谁没取到，都不闪出主人否掉的那张，该有的封面也不会一直空着。
// 先 node build.mjs。书、书单、表全是现编的，慢和断都是这里做出来的。
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {coverBook,photo} from './covers-fixtures.mjs';

const browser=await chromium.launch(),errors=[];
const no='灯塔集',ok='潮汐表',alone='山谣集';                         // 否掉封面的、照常的、只在微信读书里的
async function world({denied=true}={}){
  const app=await startPreview(),{drive}=app,ids={};
  for(const id of ['long','epub','pdf','scan','mobi','books'])drive.nodes.delete(id);
  for(const [i,title] of [no,ok].entries()){
    const bytes=Buffer.from(coverBook({title,author:'小舟',how:'none',pages:6,words:title}));
    drive.file('b'+i,title+' - 小舟.epub',bytes);
    ids[title]='local-'+createHash('sha256').update(bytes).digest('hex');
  }
  const taken=[];
  drive.other=request=>{const n=/fake\/(\d)\.png/.exec(request.url)?.[1];taken.push(n);return n?new Response(photo(Number(n),250,357)):new Response(null,{status:404});};
  const list=(...more)=>drive.file('w','books.json',JSON.stringify([no,ok,alone,...more].map((title,i)=>({id:'910'+(i+1),title,author:'小舟',cover:'https://cdn.weread.qq.com/fake/'+(i+1)+'.png',
    state:'在读',progress:20,minutes:5,days:1,last:'2026-12-20',marks:[{ch:[1,'第一章'],text:title+'里划过的一句话',date:'2026-12-19',range:'1-9'}],thoughts:[]}))),'away');
  const table=on=>drive.file('c','covers.json',JSON.stringify({kind:'haoduoyu-reading-covers',version:1,reads:{},books:on?{[ids[no]]:{skip:'9101',only:'cover',no:['9101']}}:{}}),'away');
  list();table(denied);
  return {...app,taken,list,table,context:await browser.newContext({viewport:{width:1000,height:900}})};
}
// slow：哪个接口慢多少毫秒；bad：哪个接口返回 503。shown 记下每次变了以后，书架上哪几本有封面、划线页有没有。
async function open({origin,context},{slow={},bad=[]}={}){
  const page=await context.newPage(),asked=[];
  page.setDefaultTimeout(20000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.shown=[];
    setInterval(()=>{
      const now=[...document.querySelectorAll('.book .open')].filter(b=>b.querySelector('.jacket.real .cover')).map(b=>b.querySelector('strong').textContent);
      if(document.querySelector('#record:not([hidden]) .jacket.real .cover'))now.push('划线页');
      if(JSON.stringify(now)!==JSON.stringify(window.shown.at(-1)))window.shown.push(now);
    },30);
  });
  await page.route(url=>/\/api\/reading\/(drive|covers|weread)$/.test(url.pathname),async route=>{
    const name=new URL(route.request().url()).pathname.split('/').pop();
    asked.push(name);
    if(slow[name])await new Promise(done=>setTimeout(done,slow[name]));
    if(bad.includes(name))return route.fulfill({status:503,body:'{}'}).catch(()=>{});
    await route.continue().catch(()=>{});
  });
  await page.goto(origin+'/reading/');
  const has=async titles=>page.waitForFunction(titles=>titles.every(title=>window.shown.at(-1)?.includes(title)),titles,{timeout:8000}).then(()=>true,()=>false);
  return {page,asked,has,
    cards:n=>page.waitForFunction(n=>document.querySelectorAll('.book').length>=n,n),
    ever:title=>page.evaluate(title=>window.shown.some(one=>one.includes(title)),title),
    now:()=>page.evaluate(()=>window.shown.at(-1)||[]),
    // 切到别的应用，过一会儿再回来。
    async away(){for(const hidden of [true,false]){await page.evaluate(hidden=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});document.dispatchEvent(new Event('visibilitychange'));},hidden);await page.waitForTimeout(300);}}
  };
}
const walks={
  async 新设备表来得慢时先进了没正文的书(){
    const app=await world(),d=await open(app,{slow:{covers:3000}});
    await d.cards(3);await d.page.locator('.open[data-book="weread-9103"]').click();
    assert.ok(await d.has(['划线页']),'表到了，停在划线页也把封面补上');
    return app;
  },
  async 表先到书单后来没取到(){
    const app=await world();
    let d=await open(app,{bad:['covers']});await d.cards(3);await d.page.waitForTimeout(800);await d.page.close();
    app.list('新来的');
    d=await open(app,{slow:{weread:1500},bad:['weread']});await d.cards(3);
    assert.ok(await d.has([ok,alone]),'书单没取到，手头几本的封面照样有');
    assert.equal(await d.ever(no),false);
    return app;
  },
  async 新设备表在路上时切走再回来(){
    const app=await world(),d=await open(app,{slow:{covers:3500}});
    await d.cards(3);await d.page.waitForTimeout(500);await d.away();
    await d.page.waitForTimeout(1500);
    assert.deepEqual(await d.now(),[],'表没到，先空着');
    assert.ok(await d.has([ok,alone]));
    assert.equal(await d.ever(no),false,'否掉的一次也没露');
    assert.ok(!app.taken.includes('1'),'也没去取');
    return app;
  },
  async 没存过表书单先没取到(){
    const app=await world();
    let d=await open(app,{bad:['covers']});await d.cards(3);await d.page.waitForTimeout(800);await d.page.close();
    app.list('新来的');app.taken.length=0;
    d=await open(app,{slow:{covers:2500},bad:['weread']});await d.cards(3);
    assert.ok(await d.has([ok,alone]));
    // 上一次没有表，那张按没表办，已经存在本机。这次表没到之前也不摆。
    assert.equal(await d.ever(no),false);
    return app;
  },
  async 新表到了书单没取到也马上撤下(){
    const app=await world({denied:false});
    let d=await open(app);await d.cards(3);assert.ok(await d.has([no,ok,alone]));await d.page.close();
    app.table(true);app.list('新来的');
    d=await open(app,{bad:['weread']});await d.cards(3);
    await d.page.waitForFunction(title=>window.shown.length&&!window.shown.at(-1).includes(title)&&window.shown.at(-1).length,no,{timeout:8000});
    assert.deepEqual((await d.now()).toSorted(),[alone,ok].toSorted());
    return app;
  },
  async 两个窗口一个收下新表另一个刷新就用上(){
    const app=await world({denied:false}),a=await open(app);
    await a.cards(3);assert.ok(await a.has([no,ok]));
    app.table(true);
    const b=await open(app);await b.cards(3);assert.ok(await b.has([ok]));await b.page.waitForTimeout(500);assert.ok(!(await b.now()).includes(no));
    await a.page.click('#import');await a.page.getByRole('button',{name:'我放好了，刷新书架'}).click();
    await a.page.waitForFunction(title=>!window.shown.at(-1).includes(title),no,{timeout:8000});
    assert.ok((await a.now()).includes(ok));
    return app;
  },
  async 新设备清单在路上时切走再回来(){
    const app=await world(),d=await open(app,{slow:{drive:2000}});
    await d.page.waitForTimeout(700);await d.away();
    await d.cards(3);
    assert.ok(await d.has([ok,alone]),'书架和封面都齐');
    assert.equal(await d.ever(no),false);
    assert.equal(d.asked.filter(name=>name==='drive').length,1,'取回来的那份照收，不多问一次');
    return app;
  }
};
let bad=0;
for(const [name,walk] of Object.entries(walks)){
  let app;
  try{app=await walk();console.log('✓ '+name);}catch(error){bad++;console.log('✗ '+name+'  '+String(error.message).split('\n')[0]);}
  await app?.context.close();app?.close();
}
await browser.close();
assert.deepEqual(errors,[]);
process.exit(bad?1:0);
