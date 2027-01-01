import {chromium} from 'playwright';
import {startPreview} from '../preview.mjs';
import assert from 'node:assert/strict';
const browser=await chromium.launch();
try{
 for(const action of ['desktop','back','page']){
 const {origin,drive,close}=await startPreview();
 const body=['第一章 溪流',...Array.from({length:100},(_,i)=>'林间的第'+(i+1)+'棵树有一只鸟在筑巢，傍晚时分树叶轻轻摇晃，远处还有一座石桥。')].join('\n');
 drive.file('birds','树林笔记 - 小舟.txt',body);
 try{
 const open=async width=>{
 const ctx=await browser.newContext({viewport:{width,height:800},hasTouch:width<600,isMobile:width<600});
 const p=await ctx.newPage();p.setDefaultTimeout(7500);p.on('pageerror',e=>console.log(e.message));await p.goto(origin+'/reading/');
 await p.locator('#books').getByRole('button',{name:/阅读《树林笔记》/}).click();
 await p.locator('#text p').first().waitFor();await p.waitForTimeout(480);return p};
 const phone=action!=='desktop',a=await open(phone?390:1280);
 await a.mouse.move(185,400);await a.mouse.wheel(0,2900);
 await a.waitForFunction(()=>document.getElementById('viewport').scrollTop>2400);
 await a.waitForTimeout(120);
 const from=await a.locator('#text p').evaluateAll(ps=>ps.findIndex(p=>p.getBoundingClientRect().bottom>75));
 if(action==='desktop'){console.log('desktop close',await a.evaluate(()=>{window.dispatchEvent(new Event('reading-close'));return window.readingClose()}))}
 if(action==='back'){await a.goBack({waitUntil:'commit',timeout:3000}).catch(()=>{})}
 await a.close();
 const b=await open(phone?1280:390);
 const pin=await b.evaluate(()=>[...CSS.highlights.get('hdy-pin')||[]].map(String).join(''));
 const to=await b.locator('#text p').evaluateAll(ps=>ps.findIndex(p=>p.getBoundingClientRect().bottom>75));
 console.log({action,from,to,pin});assert.ok(Math.abs(to-from)<=2&&pin);
 await b.close()
 }finally{close()}
 }
}finally{await browser.close()}
