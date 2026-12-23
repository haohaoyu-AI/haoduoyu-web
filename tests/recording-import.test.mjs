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
test('导入的那条转好以后自动整理一次；没转好的、别人的、过期的不动；已经整理过、开过头的不再花一次钱',async()=>{
  const saved=new Map();globalThis.localStorage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value)};
  const {organizeImported}=await import('../web/recording-import.mjs');
  const at=Date.now(),KEY='hdy-imported-recordings',left=()=>JSON.parse(saved.get(KEY)).map(row=>row.id);
  const remember=(...rows)=>saved.set(KEY,JSON.stringify(rows.map(([id,owner='我',when=at])=>({id,owner,at:when}))));
  const asked=[],site=new Map(),organize=async(id,more)=>{asked.push([id,more.version,more.total]);if(id==='c')throw new Error('没额度');};
  const read=async id=>{if(!site.has(id))throw new Error('断网');return site.get(id);};
  const fresh=(version,more={})=>({version,transcript:'原文',organized:null,organize:{state:'none',total:2},...more});
  const done=(id,version=1)=>({id,mode:'long',status:'done',version});
  remember(['a'],['b'],['c'],['d','别人'],['e','我',at-8*86400000]);
  for(const id of 'abcde')site.set(id,fresh(5));
  const items=[done('a',3),{...done('b'),status:'transcribing'},done('c',2),done('d'),done('e')];
  await Promise.all([organizeImported('我',items,{read,organize}),organizeImported('我',items,{read,organize})]);
  await organizeImported('我',items,{read,organize});
  assert.deepEqual(asked,[['a',5,2],['c',5,2]],'每条只请求一次，用刚读到的版本；失败也不自己重来');
  assert.deepEqual(plain(left()),['b','d']);
  asked.length=0;remember(['整理过'],['做到一半'],['断网'],['进度没读到'],['没有原文']);
  site.set('整理过',fresh(2,{organized:{title:'已有'},organize:{state:'done',total:2}}));
  site.set('做到一半',fresh(2,{organize:{state:'paused',done:1,total:3}}));
  site.set('进度没读到',fresh(2,{organize:undefined}));
  site.set('没有原文',{version:2,transcript:'',organized:null});
  await organizeImported('我',['整理过','做到一半','断网','进度没读到','没有原文'].map(id=>done(id)),{read,organize});
  assert.deepEqual(asked,[],'已经有整理稿、自动整理做到一半的，都不再花一次钱');
  assert.deepEqual(plain(left()),['断网','进度没读到'],'没读到的留着，下次读列表时再说');
  delete globalThis.localStorage;
});
test('正在导入时页面不让走；存不下就一段都不留；从搜索和 Windows 客户端打开时不带着标签筛选',async()=>{
  const app=await setup(async()=>{throw gone();});
  app.shared.locks=[];
  app.run(`navigator.locks={request:(name,fn)=>{shared.locks.push(name);return Promise.resolve(fn({name}));},query:async()=>({held:[]})}`);
  let release;const slow=mp3('慢的.mp3',1),bytes=await slow.arrayBuffer();
  slow.arrayBuffer=()=>new Promise(resolve=>{release=()=>resolve(bytes);});
  app.shared.files=[slow];app.run('shared.job=importFiles(shared.files)');await app.settle();
  assert.equal(app.run('mustStay()'),true,'还没存进这台设备，离开前要问');
  assert.deepEqual(plain(app.shared.locks.filter(name=>name.startsWith('haoduoyu-recording:'))),['haoduoyu-recording:import'],'Windows 客户端看到录音锁就不换页');
  app.run('shared.second=importFiles([{name:"又选了一次.mp3"}])');await app.shared.second;
  assert.ok(app.shared.toasts.some(text=>/上一批还在处理/.test(text)));assert.equal(app.run("takeLocks.has('import')"),true,'第二次没接，也不替上一批松开锁');
  release();await app.shared.job;await app.run('flushing');
  assert.equal(app.run('mustStay()'),false);assert.equal(app.run("takeLocks.has('import')"),false);
  const before=app.kept().length;app.store.full=true;
  await app.pick([mp3('放不下.mp3',25)]);
  assert.equal(app.kept().length,before);assert.ok(app.shared.toasts.some(text=>/^放不下：.*空间不够/.test(text)));
  app.run(`ui.label='会议';searchLibrary('湖边')`);assert.equal(app.run('ui.label'),'');
});
test('几条都在等转写时：头一次收尾算有进展，之后只是问一声，不叫列表一直重读；转好了再算一次',async()=>{
  let answer='transcribing';
  const app=await setup(async(path,options)=>path==='/recordings'?{id:options.body.id,status:'recording'}:{id:'x',status:answer,segments:[]});
  await app.pick([mp3('甲.mp3',2),mp3('乙.mp3',2)]);
  assert.equal(app.kept().filter(row=>row.finish).length,2,'网站还在排队，收尾标记留着');
  const asked=()=>app.shared.asked.filter(one=>one.path.endsWith('/finish')).length,before=asked();
  assert.equal(await app.run('flushOutbox()'),0);assert.equal(await app.run('flushOutbox()'),0);
  assert.equal(asked(),before+4,'还是每条都问一声');
  answer='done';assert.equal(await app.run('flushOutbox()'),2);
  assert.equal(app.kept().length,0);
});
test('还在上传的那条：详情照实说在上传，不说「正在录」，也不说已经在转文字',async()=>{
  const app=await setup(async()=>{throw gone();});
  for(const status of ['recording','transcribing']) {
    const html=app.run(`tabsHtml({mode:'long',status:'${status}',sending:true})`);
    assert.match(html,/原声还没传完/);assert.doesNotMatch(html,/录完|后台正在转文字/);
  }
  assert.match(app.run("tabsHtml({mode:'long',status:'transcribing'})"),/后台正在转文字/);
});
test('读标签的时候刚好贴了一个：早一步出发的那份旧的不盖掉它',async()=>{
  let give;
  const app=await setup(async(path,options)=>options?.method==='PUT'?{id:options.body.id,labels:options.body.labels}:new Promise(resolve=>{give=resolve;}));
  const read=async during=>{app.run("shared.job=loadLabels('我',{})");await during?.();give({items:{a:['上课']}});await app.shared.job;};
  const chips=id=>app.run(`labelChips({mode:'long',id:'${id}'})`);
  await read();assert.match(chips('a'),/>上课</);
  await read(()=>app.run("saveLabels('b',['会议'],{})"));
  assert.match(chips('b'),/>会议</);
});
