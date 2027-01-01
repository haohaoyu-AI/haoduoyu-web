// 本地合成测试，真实 Chromium + 实际历史播放器模块，不用账户、外部服务或私人录音。
const {createServer}=require('node:http');
const {readFileSync,mkdirSync}=require('node:fs');
const {resolve,relative}=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const root=resolve(__dirname,'..'), audio=readFileSync(resolve(__dirname,'fixtures/history-playback-synthetic.mp3'));
const requests=[];
const html='<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>历史回听测试</title><link rel="stylesheet" href="/public/workbench.css"><script type="module" src="/test.mjs"></script></head><body><h1>历史录音 · 合成测试</h1><main id="root"></main></body></html>';
const script=`import {historyPlayer} from '/web/history-recordings.mjs';
import {wholeAudio,saveAudio} from '/web/recording-download.mjs';
const root=document.querySelector('#root'), playback={current:null}, progress=new Map();
for (const id of ['short','other']) {
  const article=document.createElement('article');article.className='rl-item';
  const h=document.createElement('h2');h.textContent=id==='short'?'已核对的 MP3 · 合成录音':'第二条合成录音';
  const actions=document.createElement('section');actions.className='rl-history-actions';
  article.append(h,actions);root.append(article);
  historyPlayer(article,{play:id,title:'TEST',date:'2025-07-14',extension:'.mp3'},root,()=>article.isConnected,
    {toast:console.warn,wholeAudio,saveAudio,progress,playback});
}
root.addEventListener('close-test',()=>playback.current?.stop());
`;
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path.startsWith('/api/v1/history-recordings/audio/')){
    const dest=req.headers['sec-fetch-dest'],range=req.headers.range||'';
    // 模拟线上已复现的现象：直接 <audio> 请求失败，明确 Range 的同源 fetch 成功。
    if(dest==='audio'){
      requests.push({dest,range,status:416});
      res.writeHead(416,{'Content-Range':'bytes */'+audio.length});res.end();return;
    }
    const match=/^bytes=(\d+)-$/.exec(range);
    if(!match){res.writeHead(400);res.end();return;}
    const start=+match[1],end=Math.min(audio.length-1,start+2047),part=audio.subarray(start,end+1);
    requests.push({dest,range,status:206});
    res.writeHead(206,{'Content-Type':'audio/mpeg','Content-Length':part.length,'Content-Range':`bytes ${start}-${end}/${audio.length}`,'Accept-Ranges':'bytes'});
    return res.end(part);
  }
  if(path==='/'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
    return res.end(html);
  }
  if(path==='/test.mjs'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(script);}
  // 独立播放器用例不打开助理稿，避免无关工作台登录与离线模块启动；意外调用即失败。
  if(path==='/web/recording-copy.mjs'){
    res.writeHead(200,{'Content-Type':'text/javascript'});
    return res.end("export function recordingCopy(){throw Error('unexpected recording-copy call in playback test');}");
  }
  if(path.startsWith('/web/')||path==='/public/workbench.css'){
    const file=resolve(root,'.'+path);
    if(relative(root,file).startsWith('..')){res.writeHead(404);return res.end();}
    try{
      res.writeHead(200,{'Content-Type':path.endsWith('.css')?'text/css':'text/javascript'});return res.end(readFileSync(file));
    }catch{res.end();return;}
  }
  res.writeHead(404);res.end();
});
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({args:['--no-sandbox','--mute-audio']});
    const artifacts=resolve(root,'artifacts/pwa-press');mkdirSync(artifacts,{recursive:true});
    for(const [name,viewport]of [['desktop',{width:1280,height:720}],['phone',{width:390,height:844}]]){
      requests.length=0;
      const page=await browser.newPage({viewport,isMobile:name==='phone',hasTouch:name==='phone'});
      const errors=[];page.on('pageerror',error=>{errors.push(String(error));console.error('Browser page error:',error);});
      page.on('console',message=>{if(message.type()==='error') console.error('Browser console:',message.text());});
      await page.goto('http://127.0.0.1:'+server.address().port);
      const first=page.locator('article').nth(0),second=page.locator('article').nth(1);
      await first.getByRole('button',{name:'回听',exact:true}).waitFor({timeout:10000});
      assert.deepEqual(errors,[]);
      await first.getByRole('button',{name:'回听',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('article audio').currentTime>0.2);
      assert.equal(await first.locator('audio').evaluate(a=>a.src.startsWith('blob:')&&!a.paused&&a.duration>2),true);
      assert.ok(requests.some(r=>r.dest==='audio'&&r.status===416));
      assert.ok(requests.filter(r=>r.status===206).length>1);
      await page.screenshot({path:resolve(artifacts,'history-playback-'+name+'.png')});
      await first.getByRole('button',{name:'暂停',exact:true}).click();
      assert.equal(await first.locator('audio').evaluate(a=>a.paused),true);
      await first.getByRole('button',{name:'继续回听',exact:true}).click();
      await page.waitForFunction(()=>!document.querySelector('article audio').paused);
      const count=requests.length;
      await second.getByRole('button',{name:'回听',exact:true}).click();
      await page.waitForFunction(()=>document.querySelectorAll('article audio')[1].currentTime>0.2);
      assert.equal(await first.locator('audio').evaluate(a=>a.paused&&!a.getAttribute('src')),true);
      assert.ok(requests.length>count);
      await page.evaluate(()=>document.querySelector('#root').dispatchEvent(new Event('close-test')));
      assert.equal(await second.locator('audio').evaluate(a=>a.paused&&!a.getAttribute('src')),true);
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({name,native416:requests.filter(r=>r.status===416).length,explicit206:requests.filter(r=>r.status===206).length,played:true,cleanup:true}));
      await page.close();
    }
  }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
