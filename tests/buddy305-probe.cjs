// Exercise actual released shells and their unmodified service workers on one isolated origin.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createServer} = require('node:http');
const {readFileSync} = require('node:fs');
const {chromium, devices} = require('playwright-core');
function shell(ref) {
  const read = name => ref ? execFileSync('git',['show',ref+':public/'+name],{maxBuffer:4*1024*1024}) : readFileSync('public/'+name);
  const worker = read('sw.js');
  const config = JSON.parse(/HAODUOYU_SHELL_START \*\/ (.*?) \/\* HAODUOYU_SHELL_END/.exec(worker.toString())[1]);
  const assets = new Map(config.assets.map(({url}) => [url,read(url==='/'?'index.html':url.slice(1))]));
  assets.set('/sw.js',worker);
  return {config,assets};
}
const mime = {js:'application/javascript',css:'text/css',svg:'image/svg+xml',webmanifest:'application/manifest+json'};
async function waitForWorker(page, observe, arg) {
  const deadline = Date.now()+30000;
  while (!await page.evaluate(observe,arg)) {
    if (Date.now()>deadline) throw new Error('Timed out waiting for shell activation');
    await page.waitForTimeout(100);
  }
}
const {appendFileSync}=require('node:fs');
const {response}=require('./browser-pwa-outbox.cjs');
const old = shell('62db84b66f4d9af6e857c3c3e484c4904a1ce7c0');
const base = shell('a19b3fb6cca98fb368271b95500eac9652245069');
const installed = readFileSync('Settings.cs','utf8').split('const string SettingsScript="""')[1].split('""";')[0];
let current=old,chat=true;
const server = createServer((req,res)=>{
  res.setHeader('Cache-Control','no-store');
  const path=new URL(req.url,'http://localhost').pathname;
  if(req.method!=='GET')return res.writeHead(405).end();
  if(current.assets.has(path)){
    res.setHeader('Content-Type',path==='/'?'text/html':mime[path.split('.').pop()]);
    return res.end(current.assets.get(path));
  }
  if(/^\/buddy-[a-z-]+1.webp$/.test(path))return res.writeHead(200,{'Content-Type':'image/webp'}).end(readFileSync('public'+path));
  if(!path.startsWith('/api/v1/'))return res.writeHead(404).end();
  let data=response(path,req);
  if(path.endsWith('/auth/me'))data.publicBusiness=true;
  if(path.endsWith('/buddy'))data={chat,tasks:[],now:new Date().toISOString()};
  if(path.endsWith('/auth/ayah-devices'))data={state:'none',devices:[]};
  if(path.endsWith('/auth/buddy-chat-devices'))data={state:'allowed',grant:'demo',devices:[{id:'self',label:'合成设备',current:true}]};
  if(path.endsWith('/buddy/chat')){
    const history=who=>({epoch:0,messages:Array.from({length:34},(_,n)=>({id:who+n,role:n%2?'buddy':'me',state:'done',
      text:n===33?'最新一条合成回复 · 34':(n%2?'示例回复 · ':'测试消息 · ')+(n+1),at:new Date(Date.now()-(33-n)*10000).toISOString()}))});
    data={device:'allowed',grant:'demo',chats:{aya:history('aya'),erha:history('erha')},desk:{on:{aya:'all',erha:'all'}},can:{aya:'',erha:''}};
  }
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({data}));
});
const errors=[];
async function init(browser,origin){
  const ctx=await browser.newContext({viewport:{width:1445,height:908},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  await ctx.addInitScript({content:[
    "window.chrome ??= {}; window.messages=[]; chrome.webview=Object.assign(new EventTarget(),{postMessage(m){messages.push(m);if(m==='desktop-settings/update-read')queueMicrotask(()=>setUpdate({phase:'latest'}))}});",
    "window.setUpdate=s=>chrome.webview.dispatchEvent(new MessageEvent('message',{data:{kind:'desktop-update',current:'3.11.7',checkedAt:'12月26日 13:46',...s}}));",
    installed.replace('https://haoduoyu.xyz',origin)
  ].join('\n')});
  const page=await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>{errors.push(e.message);console.error(e)});
  page.on('request',req=>{if(!req.url().startsWith(origin+'/')&&!req.url().startsWith('data:'))errors.push(req.url())});
  return page;
}
async function measure(page,label,shot=false){
  await page.locator('#buddy-chat-form:not([hidden])').waitFor();
  await page.locator('#buddy-chat-log [data-id=aya33]').waitFor();
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
  const data=await page.evaluate(()=>{
    const box=s=>{const e=document.querySelector(s);if(!e)return null;const {top,bottom,height}=e.getBoundingClientRect();return [top,bottom,height].map(Math.round)};
    const log=document.querySelector('#buddy-chat-log');
    return {build:document.querySelector('[name=haoduoyu-web-build]').content,view:[innerWidth,innerHeight],scrollY,
      outerMax:document.scrollingElement.scrollHeight-innerHeight,header:box('#page-header'),card:box('#desktop-update-settings'),
      status:document.querySelector('#desktop-update-line')?.textContent,chat:box('#buddy-chat'),log:box('#buddy-chat-log'),
      gap:log.scrollHeight-log.clientHeight-log.scrollTop,latest:box('[data-id=aya33]'),input:box('.buddy-chat-text'),send:box('.buddy-chat-send')};
  });
  console.log(label,JSON.stringify(data));
  appendFileSync('evidence/measurements.jsonl',JSON.stringify({label,...data})+'\n');
  if(shot)await page.screenshot({path:'evidence/'+label+'.png'});
  return data;
}
async function run(){
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  try{
    for(const [name,build] of [['301',old],['303',base]]){
      current=build;
      const page=await init(browser,origin);
      await page.goto(origin+'/?page=buddy');
      const before=await measure(page,name+'-cold',true);
      assert.ok(before.card&&before.scrollY===0&&before.input[1]>before.view[1]);
      await page.mouse.move(825,550);await page.mouse.wheel(0,420);await page.waitForTimeout(250);
      assert.equal((await measure(page,name+'-wheel-log')).scrollY,0);
      await page.mouse.move(330,400);await page.mouse.wheel(0,420);await page.waitForTimeout(250);
      const scrolled=await measure(page,name+'-wheel-outside',true);
      assert.ok(scrolled.scrollY>0&&scrolled.input[1]<=scrolled.view[1]);
      await page.context().close();
    }
    assert.deepEqual(errors,[]);
  } finally { await browser.close();server.closeAllConnections();server.close() }
}
run().catch(e=>{console.error(e);process.exitCode=1});
