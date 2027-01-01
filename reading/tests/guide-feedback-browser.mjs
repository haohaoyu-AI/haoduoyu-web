import {openGuide} from './open-guide.mjs';
// 仅本地合成书、临时账号和模拟订阅。用真实请求正文核对偏好，不依赖模型措辞。
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';

const dir=process.argv[2]||'artifacts/guide-feedback';
await mkdir(dir,{recursive:true});
const answer=(_,body)=>body.quote.match(/【\d+】/g)?.map(id=>id+(body.question.includes('自选＋智能补充')?'译 日暮归来。':'略')).join('\n')||'以后多翻译翻译';
const {origin,drive,tutor,env,close}=await startPreview(0,{answer});
const browser=await chromium.launch({args:['--disable-gpu']});
const titles=['北宋行记','江南杂记'],errors=[],log=[];
tutor.models=['cli-astra'];
titles.forEach((title,i)=>drive.file('bias'+i,title+' - 小鱼.txt',
  ['书名：'+title,'作者：小鱼','第一章 渡口','日暮，乃归。','初授通判，迁知州。','翌日，他从家中出发。'].join('\n')));
async function pageFor(width){
  const p=await browser.newPage({viewport:{width,height:840},isMobile:width<500,hasTouch:width<500});
  p.setDefaultTimeout(8000);
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{
    if(r.method()==='PUT'&&r.url().endsWith('/preferences'))log.push(...r.postDataJSON().changes);
  });
  await p.goto(origin+'/reading/');
  return p;
}
const btn=(p,name)=>p.getByRole('button',{name,exact:true});
async function open(p,index=0){
  await btn(p,'阅读《'+titles[index]+'》').click();
  await p.locator('#text p').first().waitFor();
  await p.waitForTimeout(400);
}
async function submit(p,text){
  const input=p.locator('.tutor-ask textarea');
  await input.fill(text);
  await input.press('Enter');
}
async function proposal(p,text,scope,expected='已保存'){
  const before=log.length,count=tutor.asked.length,cards=p.locator('.answers .mind-item');
  const index=await cards.count();
  await submit(p,text);
  const card=cards.nth(index);
  await card.getByText(/请选择生效范围/).waitFor();
  assert.equal(log.length,before);
  assert.equal(tutor.asked.length,count);
  await btn(card,scope).click();
  await card.getByText(new RegExp(expected)).waitFor();
  return card;
}
async function manage(p){
  await p.locator('.tutor-settings summary').click();
  await btn(p,'性格与记忆').click();
  await p.locator('.guide-manager summary').click();
  assert.equal(await p.locator('#panel').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
}
async function request(p,name){
  const before=tutor.asked.length;
  await p.click('#translate');
  await p.locator('[data-covered]').first().waitFor();
  if(tutor.asked.length===before){
    await openGuide(p);
    await btn(p,'重新生成本章').click();
    await p.locator('[data-covered]').first().waitFor();
  }
  const body=tutor.asked[before]?.body;
  assert.ok(body,name);
  assert.equal(body.webOnce,undefined);
  assert.match(body.question,/深度适中/);
  assert.doesNotMatch(body.question,/以后多翻译翻译/);
  console.log(name,body.question.match(/读者偏好.*?。/u)?.[0]||'无偏好');
  await p.click('#translate');
  return body.question;
}
try{
  const p=await pageFor(1360);
  // 临时账号关掉联网，保留陪读。后续请求不得申请联网或夹带原话。
  const status=await p.evaluate(async()=>{
    const {scope,csrf}=await (await fetch('/api/reading/session')).json();
    const response=await fetch('/api/reading/preferences',{method:'PUT',
      headers:{'X-Reading-Owner':scope,'X-CSRF-Token':csrf,'Content-Type':'application/json'},
      body:JSON.stringify({changes:[{key:'deskControls',base:'',stamp:crypto.randomUUID(),value:{web:false,guide:true}}]})});
    return response.status;
  });
  assert.equal(status,200);
  await p.reload();
  await open(p);
  assert.doesNotMatch(await request(p,'反馈前'),/读者偏好/);
  await p.click('#reader-tutor');
  const prior=log.length;
  await submit(p,'翻译这段');
  if(await p.locator('.point-options').isVisible())await p.locator('.point-options button').first().click();
  await p.locator('.answers').getByText('以后多翻译翻译',{exact:true}).first().waitFor();
  assert.equal(await p.locator('.answers .mind-item').count(),0);
  assert.equal(log.length,prior);
  const first=await proposal(p,'以后多翻译翻译','仅本书');
  await btn(first,'撤销').click();
  await first.getByText(/已撤销/).waitFor();
  await btn(first,'所有书籍').click();
  await first.getByText(/已保存/).waitFor();
  const old=await proposal(p,'以后少讲点背景','仅本书');
  await proposal(p,'以后多讲历史背景','仅本书');
  await btn(old,'撤销').click();
  await old.getByText(/刚改过/).waitFor();
  await proposal(p,'最近讲得太多了，稍微收敛一点','所有书籍');
  await p.screenshot({path:dir+'/feedback-1360.png'});
  await btn(p,'关闭小书童').click();
  assert.match(await request(p,'反馈后'),/文言翻译增加.*历史背景增加.*总体频率减少/);
  await p.click('#back');
  await open(p,1);
  const second=await request(p,'另一本书');
  assert.match(second,/文言翻译增加.*总体频率减少/);
  assert.doesNotMatch(second,/历史背景增加/);
  await p.click('#back');
  await p.reload();
  await open(p);
  await p.click('#reader-tutor');
  await manage(p);
  assert.equal(await p.getByLabel('历史背景',{exact:true}).inputValue(),'增加');
  await p.screenshot({path:dir+'/preferences-1360.png'});
  await p.click('#close');
  await btn(p,'关闭小书童').click();
  await p.close();
  const mobile=await pageFor(390);
  await open(mobile);
  await mobile.click('#reader-tutor');
  await manage(mobile);
  const history=mobile.getByLabel('历史背景',{exact:true});
  assert.equal(await history.inputValue(),'增加');
  await mobile.screenshot({path:dir+'/preferences-390.png'});
  await history.selectOption('');
  await mobile.getByText('历史背景已保存').waitFor();
  await mobile.click('#close');
  const endpoint='**/api/reading/preferences';
  await mobile.route(endpoint,r=>r.abort());
  const pending=await proposal(mobile,'今后碰到生字帮我标一下音','仅本书','未确认同步');
  assert.doesNotMatch(await pending.textContent(),/已保存/);
  await mobile.screenshot({path:dir+'/offline-390.png'});
  const beforeRetry=log.filter(r=>r.key.startsWith('guide-sound:')).length;
  await mobile.unroute(endpoint);
  await mobile.reload();
  await mobile.locator("#text p").first().waitFor();await mobile.waitForTimeout(500);
  assert.ok(log.filter(r=>r.key.startsWith('guide-sound:')).length>beforeRetry);
  const synced=await request(mobile,'重开后离线项目同步');
  assert.match(synced,/生僻字注音增加.*文言翻译增加.*总体频率减少/);
  assert.doesNotMatch(synced,/历史背景增加/);
  await mobile.click('#reader-tutor');
  await manage(mobile);
  await mobile.getByLabel('暂时停用所有个人记忆').check();
  await btn(mobile,'保存设置').click();
  await btn(mobile,'关闭小书童').click();
  assert.doesNotMatch(await request(mobile,'安静模式'),/读者偏好/);
  await mobile.click('#back');
  const id=randomUUID();
  env.DB.raw.prepare('INSERT INTO matrix_users VALUES (?)').run(id);
  env.DB.raw.prepare('UPDATE matrix_sessions SET user_id=?').run(id);
  env.DAILY_NOTES_OWNER_ID=id;
  await mobile.reload();
  await open(mobile);
  await mobile.click('#reader-tutor');
  await manage(mobile);
  assert.equal(await mobile.getByLabel('生僻字注音',{exact:true}).inputValue(),'');
  await mobile.getByLabel('陪读偏好范围').selectOption('all');
  assert.equal(await mobile.getByLabel('总体频率',{exact:true}).inputValue(),'');
  assert.equal(await mobile.getByLabel('暂时停用所有个人记忆').isChecked(),false);
  assert.deepEqual(errors,[]);
  console.log('通过：撤销、版本冲突、重开、跨设备、清除、断网和换账号');
}finally{
  await writeFile(dir+'/requests.json',JSON.stringify({questions:tutor.asked.map(row=>row.body.question),writes:log.map(({key,value})=>({key,value})),errors},null,2));
  await browser.close();close();
}
