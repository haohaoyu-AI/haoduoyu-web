// 两个独立浏览器上下文，共用合成账号和服务端。模型只返回合成编号。
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import {openGuide} from './open-guide.mjs';

const lines=bank=>Array.from({length:22},(_,i)=>bank+'岸第'+(i+1)+'天，落潮后石阶露出了水面，渡船缓缓地靠近了码头。');
const answer=(_,body)=>body.quote.split('\n').flatMap(line=>{
  const match=line.match(/(【\d+】)([东西南]岸第\d+天)/);
  return match?[match[1]+'译 '+match[2]+'，船靠岸了。']:[];
}).join('\n');
const {drive,tutor,origin,close,env}=await startPreview(0,{answer});
tutor.models=['cli-astra'];
env.DB.raw.prepare('INSERT INTO matrix_idempotency VALUES(?,?,?,?,200,?)').run('reading-prefs:'+env.DAILY_NOTES_OWNER_ID,
  'tutor',crypto.randomUUID(),JSON.stringify({style:'合成隐私标记',learn:false,notes:false,diary:false,quiet:false,relate:true}),new Date().toISOString());
drive.file('ferry','渡船小记 - 小舟.txt',['书名：渡船小记','作者：小舟','第一章 初见',...lines('东'),'第二章 暮雨',...lines('西'),'第三章 归程',...lines('南')].join('\n'));
const browser=await chromium.launch(),errors=[];
async function device(width){
  const p=await browser.newPage({viewport:{width,height:780},hasTouch:width<500,isMobile:width<500});
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(20000);
  await p.goto(origin+'/reading/');
  await p.locator('#books .open').filter({hasText:'渡船小记'}).first().click();
  await p.locator('#text p').first().waitFor();
  await p.waitForTimeout(520);
  if(await p.locator('#translate').getAttribute('aria-pressed')!=='true')await p.click('#translate');
  return p;
}
const seen=()=>tutor.asked.flatMap(({body})=>Array.from(body.quote.matchAll(/【\d+】([东西南]岸第\d+天)/g),m=>m[1]));
const full=p=>p.waitForFunction(()=>document.querySelectorAll('#text [data-gloss]').length===22);
const shot=async(p,name)=>{if(process.env.READING_SHOTS)await p.screenshot({path:process.env.READING_SHOTS+'/'+name+'.png'});};
try{
  const p=await device(360);
  await full(p);
  assert.equal(seen().length,22);
  assert.equal(new Set(seen()).size,22);
  const move=ratio=>p.locator('#viewport').evaluate((v,r)=>v.scrollTop=(v.scrollHeight-v.clientHeight)*r,ratio);
  await move(.55);
  await p.waitForTimeout(1300);
  assert.equal(seen().length,22);
  await move(.81);
  for(let n=0;n<80&&seen().length<44;n++)await p.waitForTimeout(250);
  await p.waitForTimeout(1500);
  assert.equal(seen().length,44);
  assert.equal(new Set(seen()).size,44);
  assert.ok(seen()[22].startsWith('西岸第1天'));
  assert.ok(!seen().some(s=>s.startsWith('南')));
  await shot(p,'phone');
  await openGuide(p);
  await shot(p,'phone-progress');
  assert.deepEqual(await p.locator('.guide-meter progress').evaluateAll(bars=>bars.map(bar=>bar.position)),[1,1]);
  assert.match(await p.locator('.guide-progress').innerText(),/下章 100%/);
  await p.close();
  const q=await device(1360);
  await full(q);
  assert.equal(seen().length,44,'跨设备命中后不再生成');
  await shot(q,'desktop');
  await openGuide(q);
  await shot(q,'desktop-progress');
  q.once('dialog',d=>d.accept());
  await q.getByRole('button',{name:'清除本章陪读'}).click();
  await q.locator('#translate[data-paused]').waitFor();
  await q.waitForFunction(()=>!document.querySelector('[data-gloss]'));
  await q.waitForTimeout(1000);
  assert.equal(seen().length,44);
  await openGuide(q);
  await q.getByRole('button',{name:'继续',exact:true}).click();
  await full(q);
  assert.equal(seen().length,66);
  assert.ok(tutor.asked.every(({body})=>!body.memory&&!JSON.stringify(body).includes('合成隐私标记')));
  assert.deepEqual(errors,[]);
  console.log('360 / 1360：整章、70% 阈值、只预备一章、跨设备不重复、清章暂停、继续通过');
}finally{await browser.close();close();}
