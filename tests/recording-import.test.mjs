// 「导入录音」：真的打包代码，假的手机存储和网站。选文件 → 切段 → 登记 → 上传 → 收尾；转好以后自动整理一次。
import test from 'node:test';
import assert from 'node:assert/strict';
import {gone,page,plain} from './recording-page.mjs';

const scope='a'.repeat(64),me=`{id:'owner',csrfToken:'x',login:true,recordingScope:'${scope}'}`;
const frame=i=>{const bytes=new Uint8Array(36);bytes.set([0xff,0xf3,0x18,0xc0]);new DataView(bytes.buffer).setUint32(8,i);return bytes;};
const mp3=(name,minutes)=>Object.assign(new Blob(Array.from({length:Math.round(minutes*60000/36)},(_,i)=>frame(i))),{name});
async function setup(site) {
  const app=await page({site:async(path,options)=>path==='/auth/me'?{id:'owner',login:true,recordingScope:scope}:site(path,options)});
  await app.settle();
  app.run(`state.me=${me};shared.files=[];refresh=async()=>{};`);
  app.pick=async files=>{app.shared.files=files;app.run('shared.job=importFiles(shared.files)');await app.shared.job;await app.run('flushing');await app.settle();};
  app.kept=()=>[...app.rows.values()];
  return app;
}
test('一个 25 分钟的 mp3：存成三段，登记成长录音，按顺序上传再收尾，标题用文件名',async()=>{
  const app=await setup(async(path,options)=>path==='/recordings'?{id:options.body.id,status:'recording'}:{id:'x',status:'transcribing',segments:[]});
  await app.pick([mp3('12月21日 周会.mp3',25)]);
  const asked=app.shared.asked.filter(one=>one.method==='POST'),[made]=asked;
  assert.equal(made.path,'/recordings');assert.deepEqual([made.body.mode,made.body.title],['long','12月21日 周会']);
  assert.ok(Math.abs(app.shared.t-made.body.started_at-25*60000)<2000,'归到今天，开始时刻按时长往前推');
  assert.equal(asked.filter(one=>one.path==='/recordings').length,1,'只登记一次');
  const whole=app.shared.puts.filter(one=>/\/segments\/\d+$/.test(one.url));
  assert.deepEqual(whole.map(one=>Number(one.url.split('/').at(-1))),[1,2,3]);
  assert.ok(app.shared.puts.some(one=>one.url.includes('/parts/')),'大段分块传');
  assert.ok(app.shared.asked.some(one=>one.path.endsWith('/'+made.body.id+'/finish')),'传完收尾');
  assert.ok(app.shared.toasts.some(text=>/已导入 1 条/.test(text)));
});
test('断网时留在这台设备上，不登记也不丢；读不了的文件单独说，不碍着别的',async()=>{
  const app=await setup(async()=>{throw gone();});
  await app.pick([mp3('能读的.mp3',11),Object.assign(new Blob([new Uint8Array(3000)]),{name:'坏的.mp3'})]);
  const rows=app.kept().filter(row=>row.blob);
  assert.deepEqual(rows.map(row=>[row.seq,row.mode,row.title,row.localOnly]),[[1,'long','能读的',true],[2,'long','能读的',true]]);
  assert.equal(app.kept().filter(row=>row.finish).length,1,'收尾标记也留着，联网后接着传');
  assert.ok(app.shared.toasts.some(text=>/^坏的：.*读不出来/.test(text)),app.shared.toasts.join('|'));
  app.run(`state.me={...state.me,login:false}`);
  assert.equal(app.run('importButton()'),'','没登录不放导入按钮');
});
test('导入的那条转好以后自动整理一次；没转好的、别人的、已经整理过的不动',async()=>{
  const saved=new Map();globalThis.localStorage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value)};
  const {organizeImported}=await import('../web/recording-import.mjs');
  const at=Date.now(),asked=[],organize=async(id,more)=>{asked.push([id,more.version]);if(id==='c')throw new Error('没额度');};
  saved.set('hdy-imported-recordings',JSON.stringify([{id:'a',owner:'我',at},{id:'b',owner:'我',at},{id:'c',owner:'我',at},{id:'d',owner:'别人',at},{id:'e',owner:'我',at:at-8*86400000}]));
  const items=[{id:'a',mode:'long',status:'done',version:3},{id:'b',mode:'long',status:'transcribing',version:1},{id:'c',mode:'long',status:'done',version:2},
    {id:'d',mode:'long',status:'done',version:1},{id:'e',mode:'long',status:'done',version:1}];
  await organizeImported('我',items,organize);await organizeImported('我',items,organize);
  assert.deepEqual(asked,[['a',3],['c',2]],'每条只请求一次，失败也不自己重来');
  assert.deepEqual(plain(JSON.parse(saved.get('hdy-imported-recordings')).map(row=>row.id)),['b','d']);
  delete globalThis.localStorage;
});
