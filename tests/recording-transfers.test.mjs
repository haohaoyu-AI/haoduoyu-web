// 「导入进度」窗口、「导入」来源、卡片上直接贴标签：真的打包代码，假的手机存储和网站，内容全是编的。
import test from 'node:test';
import assert from 'node:assert/strict';
import {gone,page,plain} from './recording-page.mjs';

const scope='a'.repeat(64),me=`{id:'owner',csrfToken:'x',login:true,recordingScope:'${scope}'}`;
const frame=i=>{const bytes=new Uint8Array(36);bytes.set([0xff,0xf3,0x18,0xc0]);new DataView(bytes.buffer).setUint32(8,i);return bytes;};
const mp3=(name,minutes)=>Object.assign(new Blob(Array.from({length:Math.round(minutes*60000/36)},(_,i)=>frame(i))),{name,lastModified:1});
const accepted=async(path,options)=>path==='/recordings'?{id:options.body.id,status:'recording'}
  :{id:'x',status:'transcribing',status_label:'原声已保存，等待后台转写',segments:[]};
async function setup(site=accepted) {
  const app=await page({site:async(path,options)=>path==='/auth/me'?{id:'owner',login:true,recordingScope:scope}:site(path,options)});
  await app.settle();
  // 这台设备记进度用的小本子：页面关了再开还在。
  app.run(`state.me=${me};shared.files=[];refresh=async()=>{};shared.kept=new Map();
    localStorage={getItem:key=>shared.kept.get(key)??null,setItem:(key,value)=>{shared.kept.set(key,String(value));},removeItem:key=>{shared.kept.delete(key);}};`);
  app.pick=async(files,more='')=>{app.shared.files=files;app.run(`shared.job=importFiles(shared.files${more})`);await app.shared.job;await app.run('flushing');await app.settle();};
  // 录音库读列表时顺手做的那一步（走真的那条路）：拿待传队列对一遍，本人核实过、整份读出来、没剩段的才是传完了。
  app.check=async()=>{await app.run('localCards()');return plain(app.run('transferSummary()'));};
  // 页面关了再开：这一页量到的进度没了，小本子和待传队列还在。
  app.reopen=(identity=me)=>app.run(`transferView.live.clear();uploadProgress.clear();state.me=${identity};`);
  app.waiting=()=>[...app.rows.values()].filter(row=>!row.finish&&!row.drop);
  app.act=async(action,id='')=>{app.run(`transferAction(${JSON.stringify(action)},{dataset:{id:${JSON.stringify(id)}}})`);
    await app.settle();await app.run('flushing');await app.settle();};
  app.cards=()=>app.run("transferSummary().rows.map(transferCard).join('')");
  app.posts=()=>app.shared.asked.filter(one=>one.path==='/recordings'&&one.method==='POST');
  app.whole=()=>app.shared.puts.filter(one=>/\/segments\/\d+$/.test(one.url)).map(one=>Number(one.url.split('/').at(-1)));
  app.saved=()=>JSON.parse(app.shared.kept.get('hdy-import-transfers')||'[]');
  return app;
}

test('百分比只算网站确认收下的：分块收下算一半，整段确认才算满；登记时带上「导入」标记；传完和后面的转写分开说',async()=>{
  const heads=[],seen=[];
  const app=await setup(async(path,options)=>{if(path==='/recordings')heads.push(options.headers?.['X-Recording-Origin']||'');return accepted(path,options);});
  app.shared.put=async url=>{seen.push([url.includes('/parts/')?'part':'whole',app.run('transferSummary().percent')]);return Response.json({data:{status:'done'}});};
  const file=mp3('公开课 第一讲.mp3',25);
  await app.pick([file]);
  assert.deepEqual(heads,['import'],'只登记一次，带着标记');
  assert.equal(seen[0][1],0,'一块都没确认时是 0');
  assert.ok(seen.every(([,percent],at)=>!at||percent>=seen[at-1][1]),'只增不减：'+JSON.stringify(seen));
  const at=seen.findIndex(([kind])=>kind==='whole'),firstWhole=seen[at][1],confirmed=seen[at+1][1];
  assert.ok(firstWhole>0&&Math.abs(confirmed-2*firstWhole)<=2,`第一段分块都收下时只算它的一半（${firstWhole}），整段确认了才算满（${confirmed}）`);
  assert.equal(seen.at(-1)[1]<100,true,'没全部确认前到不了 100');
  const summary=await app.check();
  assert.deepEqual([summary.by.sending.length,summary.by.sent.length,summary.by.attention.length],[0,1,0]);
  const [row]=app.saved();
  assert.deepEqual([row.state,row.bytes,row.parts,row.name,row.site.status],['sent',file.size,3,'公开课 第一讲','transcribing']);
  assert.match(app.cards(),/查看录音/);assert.match(app.cards(),/已上传 · 原声已保存，等待后台转写/);
  assert.doesNotMatch(app.cards(),/文字稿已完成/,'网站没说转好就不说转好');
  assert.equal(app.run('transferBrief().processing'),1);
  assert.match(app.run('transferButtonHtml()'),/正在处理 1 个/);
  assert.doesNotMatch(app.run('transferButtonHtml()'),/ hidden/);
  app.run(`transferSite(${JSON.stringify(row.id)},{status:'done',status_label:''})`);
  assert.match(app.cards(),/文字稿已完成/);
  assert.deepEqual(plain(app.run('transferBrief()')),{sending:0,sent:1,attention:0,percent:0});
  assert.match(app.run('transferButtonHtml()'),/ hidden/);
  app.run("ui.source='import'");
  assert.doesNotMatch(app.run('transferButtonHtml()'),/transfer-open" hidden/);
  assert.match(app.run('transferButtonHtml()'),/导入记录/);
  // 窗口开着时自己去问转好没有：一次最多 3 条；转好的、传完两小时还没好的不再问
  app.run(`transferView.hooks={...transferView.hooks,shown:()=>true,read:async id=>{shared.polled.push(id);return {status:'transcribing',status_label:''};}};
    shared.polled=[];document.hidden=false;navigator.onLine=true;transferView.open=true;`);
  const rows=['甲','乙','丙','丁'].map((name,at)=>({...row,id:'p'+at,name,site:{status:'transcribing',label:'',organized:false},sentAt:app.shared.t}));
  app.shared.kept.set('hdy-import-transfers',JSON.stringify([row,...rows,{...rows[0],id:'old',sentAt:app.shared.t-3*3600000,at:app.shared.t-3*3600000}]));
  app.run(`transferSite(${JSON.stringify(row.id)},{status:'done',status_label:''})`);
  await app.run('transferPoll()');
  assert.equal(app.shared.polled.length,3);assert.ok(app.shared.polled.every(id=>/^p\d$/.test(id)),String(app.shared.polled));
  app.run('transferView.open=false');await app.run('transferPoll()');assert.equal(app.shared.polled.length,3,'窗口收起就不问');
});

test('传到一半断线：已经确认的那段留着，回来只传剩下的，不重新登记；网站明确不收的进「需处理」等人点重试',async()=>{
  let broken=true;
  const app=await setup();
  app.shared.put=async url=>{if(broken&&/\/segments\/2$/.test(url))throw new TypeError('断线');return Response.json({data:{status:'done'}});};
  await app.pick([mp3('周会.mp3',25)]);
  const [{id}]=app.saved();
  let summary=await app.check();
  assert.equal(summary.by.sending.length,1);assert.ok(summary.percent>=33&&summary.percent<67,'第一、三段确认了的进度还在：'+summary.percent);
  assert.match(app.cards(),/连接中断，稍后自动重试 · 传好的 \d+% 不用重传/);assert.match(app.cards(),/data-rl-action="transfer-retry"/);
  assert.match(app.run('transferButtonHtml()'),/正在上传 1 个/);
  broken=false;await app.act('transfer-retry',id);
  assert.deepEqual(app.whole().sort(),[1,2,2,3],'只有没成的那一段重传了一次');
  assert.equal(app.posts().length,1,'不重新登记');
  summary=await app.check();assert.equal(summary.by.sent.length,1);
  // 网站明确说不收
  app.shared.put=async url=>/\/segments\/1$/.test(url)
    ?Response.json({error:{code:'SEGMENT_CONFLICT',message:'同一分段已经保存了另一份音频'}},{status:409}):Response.json({data:{status:'done'}});
  await app.pick([mp3('访谈.mp3',2)]);
  summary=await app.check();
  assert.equal(summary.by.attention.length,1);
  assert.match(app.cards(),/网站没收：同一分段已经保存了另一份音频/);assert.match(app.run('transferButtonHtml()'),/1 个需要处理/);
  const before=app.shared.puts.length;await app.run('flushOutbox()');await app.settle();
  assert.equal(app.shared.puts.length,before,'不收的不自己一遍遍重发');
});

test('同一个文件又选一次：正在传的不再收；传完的先问，本人说要才再导入一次；读不了的文件单独留一格',async()=>{
  let online=true;
  const app=await setup(async(path,options)=>{if(!online)throw gone();return accepted(path,options);});
  const first=mp3('课堂讨论.mp3',2);
  await app.pick([first]);await app.check();
  await app.pick([mp3('课堂讨论.mp3',2)]);
  assert.equal(app.posts().length,1,'没问过人就不再登记');
  assert.equal(app.run('transferView.asking.files.length'),1);assert.match(app.run('transferAskHtml()'),/「课堂讨论」已经导入过.*再算一次钱/s);
  await app.act('transfer-dup-skip');
  assert.equal(app.run('transferView.asking'),null);assert.equal(app.posts().length,1);
  await app.pick([mp3('课堂讨论.mp3',2)]);await app.act('transfer-dup-again');
  await app.shared.job;await app.settle();await app.run('flushing');await app.settle();
  assert.equal(app.posts().length,2,'本人点了「仍要再导入一次」才再来');
  assert.equal(new Set(app.posts().map(one=>one.body.id)).size,2,'是另一条新的');
  // 还在传的
  online=false;
  await app.pick([mp3('没网时选的.mp3',2)]);
  const count=[...app.rows.values()].length;
  await app.pick([mp3('没网时选的.mp3',2)]);
  assert.equal([...app.rows.values()].length,count,'没多存一份');
  assert.ok(app.shared.toasts.some(text=>/「没网时选的\.mp3」正在导入，没有重复导入/.test(text)),app.shared.toasts.join('|'));
  // 读不了的
  await app.pick([Object.assign(new Blob([new Uint8Array(3000)]),{name:'坏的.mp3'})]);
  const bad=app.saved().find(row=>row.state==='failed');
  assert.match(bad.problem,/读不出来/);assert.equal((await app.check()).by.attention.length,1);
  await app.act('transfer-dismiss',bad.id);
  assert.equal(app.saved().some(row=>row.state==='failed'),false,'点「知道了」就拿掉');
});

test('进度只给本人看：换了人、退出登录都看不到上一位的；页面重开后从待传队列认回来，升级前排着的也认',async()=>{
  const app=await setup(async()=>{throw gone();});
  await app.pick([mp3('甲.mp3',2)]);
  assert.equal((await app.check()).by.sending.length,1);
  app.run("state.me={...state.me,id:'other',recordingScope:'"+'b'.repeat(64)+"'}");
  assert.equal(app.run('transferSummary().rows.length'),0);
  app.run(`state.me={...${me},login:false}`);
  assert.equal(app.run('transferSummary().rows.length'),0);assert.equal(app.run('recordingTransfers()'),null);
  assert.equal(app.run("transferOpen()"),false,'没登录打不开进度窗口');
  // 页面重开：这一页记的丢了，小本子也清空（比如换了浏览器资料），待传队列里带着导入标记的照样补一格
  app.run(`state.me=${me};shared.kept.clear();transferView.live.clear();`);
  const summary=await app.check();
  assert.equal(summary.by.sending.length,1);
  const [row]=app.saved();assert.deepEqual([row.name,row.state,row.parts],['甲','sending',1]);
  assert.ok(row.bytes>0);
});

test('来源「导入」只认网站记下的标记：没记的旧录音不猜；标签读失败照实说，不拿旧名单去改；别处刚贴的不被盖掉',async()=>{
  const app=await setup(async(path,options)=>{
    if(path!=='/recordings/labels')return accepted(path,options);
    if(options?.method==='PUT')return {id:options.body.id,labels:options.body.labels};
    if(app.shared.answer instanceof Error)throw app.shared.answer;
    return app.shared.answer;
  });
  const owner=app.run('recordingOwner()'),asked=method=>app.shared.asked.filter(one=>one.path==='/recordings/labels'&&one.method===method);
  const change=change=>app.run(`changeLabels('a',${JSON.stringify(change)},${JSON.stringify(owner)},{})`);
  app.shared.answer={items:{a:['上课']},origins:{b:'import','archive:f':'import',c:'别的写法'}};
  await app.run(`loadLabels(${JSON.stringify(owner)},{})`);
  const origin=item=>app.run(`recordingOrigin(${JSON.stringify(item)})`);
  assert.deepEqual([origin({id:'b',mode:'long',source:'web'}),origin({id:'archive:f',source:'haoduoyu'}),origin({id:'a',source:'web'}),origin({id:'c',source:'app'}),
    origin({id:'b',source:'dedao'})],['import','import','haoduoyu','haoduoyu','dedao']);
  assert.match(app.run('sourceOptions()'),/全部来源.*好多鱼.*得到大脑.*导入/s);
  // 旧版网站的回执没有 origins：一条都不算导入，但这一页刚登记的那条认着
  app.shared.answer={items:{a:['上课']}};app.shared.t+=6000;
  await app.run(`loadLabels(${JSON.stringify(owner)},{})`);
  assert.equal(origin({id:'b',source:'web'}),'haoduoyu');
  app.run("noteImportedRecording('n')");assert.equal(origin({id:'n',source:'web'}),'import');
  // 5 秒内读过的直接用；再旧就先读一遍，在最新的名单上改
  let reads=asked('GET').length;
  assert.deepEqual(plain(await change({add:'会议'})),['上课','会议']);assert.equal(asked('GET').length,reads,'刚读过，不用再读');
  app.shared.answer={items:{a:['上课','会议','别处贴的']}};app.shared.t+=6000;
  assert.deepEqual(plain(await change({add:'采访'})),['上课','会议','别处贴的','采访']);
  assert.deepEqual(plain(asked('PUT').at(-1).body),{id:'a',labels:['上课','会议','别处贴的','采访']});
  assert.deepEqual(plain(await change({remove:'上课'})),['会议','别处贴的','采访']);
  // 读不出来：不改
  const puts=asked('PUT').length;app.shared.answer=gone();app.shared.t+=6000;
  await assert.rejects(change({add:'电话'}),/标签没读出来，先不改/);
  assert.equal(asked('PUT').length,puts);assert.equal(app.run(`labelsFailed(${JSON.stringify(owner)})`),true);
  assert.match(app.run("labelEditor({id:'a',mode:'long',status:'done'},'list')"),/编辑标签/,'读成功过的那份还给看');
  // 满 6 个
  app.shared.answer={items:{a:['一','二','三','四','五','六']}};
  await assert.rejects(change({add:'七'}),/最多 6 个标签/);assert.equal(asked('PUT').length,puts);
  assert.deepEqual(plain(await change({add:'六'})),['一','二','三','四','五','六'],'已经有的不算多贴');assert.equal(asked('PUT').length,puts);
  app.run(`state.me={...state.me,login:false};ui.source='import'`);
  assert.doesNotMatch(app.run('sourceOptions()'),/导入/);assert.equal(app.run('ui.source'),'all','没登录看不到「导入」这一档');
  assert.equal(app.run("labelEditor({id:'a',mode:'long',status:'done'},'list')"),'','没登录没有贴标签的钮');
});

test('Windows 原生录音库拿到的那一份：每条带来源、标签、能不能贴；贴标签走网页同一条保存；旧客户端不带新参数时照旧',async()=>{
  const app=await setup();
  app.run(`shared.calls=[];shared.labelPuts=[];
    localCards = async () => [{id:'local',localOnly:true,mode:'long',imported:true,title:'正在传的',status:'recording'}];
    api = async (path, options) => {
      shared.calls.push((options?.method || 'GET') + ' ' + path);
      if (path === '/recordings/labels') {
        if (options?.method === 'PUT') { shared.labelPuts.push(options.body); return {id:options.body.id,labels:options.body.labels}; }
        if (shared.labelsDown) throw Object.assign(new Error('断网'),{code:'NETWORK_UNAVAILABLE'});
        return {items:{one:['会议'],'archive:old':['采访']},origins:{one:'import'}};
      }
      if (path.includes('drive-archive')) return {items:[{id:'old',source:'dedao',category:'02-长录音',title:'归档'}]};
      return {days:[{items:[{id:'one',title:'导入的',source:'web',mode:'long',status:'done'},{id:'two',title:'录的',source:'desktop',mode:'long',status:'done'},
        {id:'day',title:'日记',source:'app',mode:'diary',status:'done'}]}],more:false};
    };apiNetwork = api;`);
  const index=plain(await app.run('recordingIndex()')),by=Object.fromEntries(index.items.map(item=>[item.id,item]));
  assert.deepEqual([index.labels,index.import,index.transfers.sending],['ready',true,0]);
  assert.deepEqual([by.one.origin,by.two.origin,by.local.origin,by['archive:old'].origin,by.day.origin],['import','haoduoyu','import','dedao','haoduoyu']);
  assert.deepEqual([by.one.labels,by.two.labels,by.day.labels],[['会议'],[],[]]);
  assert.deepEqual([by.one.can_label,by.two.can_label,by.day.can_label,by.local.can_label],[true,true,false,false]);
  assert.ok(index.label_choices.includes('会议')&&index.label_choices.includes('采访'));
  const saved=plain(await app.run("recordingLabels({id:'two',add:'周会'})"));
  assert.deepEqual(saved.labels,['周会']);assert.deepEqual(plain(app.shared.labelPuts),[{id:'two',labels:['周会']}]);
  // 标签读不出来：照实说，不给标签也不让改
  app.run("shared.labelsDown=true;forgetLabels();desktopCache=null;");
  const down=plain(await app.run('recordingIndex()'));
  assert.equal(down.labels,'failed');assert.ok(down.items.every(item=>!item.can_label&&!item.labels.length));
  await assert.rejects(app.run("recordingLabels({id:'two',add:'会议'})"),/标签没读出来/);
  // 没登录：没有导入、没有进度、不能贴
  app.run("state.me={id:'owner',csrfToken:'x'};forgetLabels();desktopCache=null;");
  const guest=plain(await app.run('recordingIndex()'));
  assert.deepEqual([guest.labels,guest.import,guest.transfers],['none',false,null]);
  await assert.rejects(app.run("recordingLabels({id:'two',add:'会议'})"),/请先登录/);
});

// —— 独审查出的阻断（2026-12-24）：身份还没核实时，本人的待传段被滤成空名单，进度窗口把「正在上传」永久改成了「已上传」。
const cached=`{...${me},offlineIdentity:true}`,other=`{id:'other',csrfToken:'y',login:true,recordingScope:'${'b'.repeat(64)}'}`;
const state3=summary=>[summary.by.sending.length,summary.by.sent.length,summary.by.attention.length];

test('传到一半断网、重开时身份还没核实：原声还在这台设备上就不说「已上传」，进度数字还在；核实后只传剩下的，传完才算已上传',async()=>{
  let broken=true;
  const app=await setup();
  app.shared.put=async url=>{if(broken&&/\/segments\/2$/.test(url))throw new TypeError('断线');return Response.json({data:{status:'done'}});};
  await app.pick([mp3('周会.mp3',25)]);
  const [{id}]=app.saved();
  const before=await app.check();
  assert.deepEqual(state3(before),[1,0,0]);assert.ok(before.percent>=33&&before.percent<67,String(before.percent));
  const puts=app.shared.puts.length;
  // 重开，网站还没答（没有身份）：什么都不画、什么都不改
  app.reopen('null');
  assert.deepEqual(state3(await app.check()),[0,0,0]);assert.equal(app.saved()[0].state,'sending');
  // 重开，用的是缓存的身份（离线，或网站 10 秒没答）：本人的段这时在录音库那边是被滤掉的
  app.reopen(cached);
  for(let round=0;round<3;round++){
    const summary=await app.check();
    assert.deepEqual(state3(summary),[1,0,0],'不能因为名单被滤空就说已上传');
    assert.equal(summary.percent,before.percent,'网站确认过的进度还在');
  }
  assert.deepEqual([app.saved()[0].state,app.saved()[0].sentAt],['sending',undefined]);
  assert.equal(app.waiting().length,1,'没传的那一段原声还在这台设备上');
  assert.match(app.cards(),/还没核对上登录身份，先不传 · 传好的 \d+% 不用重传/);
  assert.doesNotMatch(app.cards(),/查看录音|已上传 ·|现在重试/);
  assert.match(app.run('transferTotalHtml(transferSummary())'),/已暂停 1 个文件/);
  assert.match(app.run('transferButtonHtml()'),/正在上传 1 个/);assert.match(app.run('transferButtonHtml()'),new RegExp('>'+before.percent+'%<'));
  assert.deepEqual(plain(app.run('recordingTransfers()')),{sending:1,sent:0,attention:0,percent:before.percent},'Windows 顶栏的数字也还在');
  await app.run('flushOutbox()');await app.settle();
  assert.equal(app.shared.puts.length,puts,'身份没核实时一个字节都不传');
  // 网站核实了身份：还是正在上传，接着只传剩下的那一段
  app.reopen();
  const back=await app.check();
  assert.deepEqual([...state3(back),back.percent],[1,0,0,before.percent]);assert.doesNotMatch(app.cards(),/还没核对上登录身份/);
  broken=false;await app.act('transfer-retry',id);
  assert.deepEqual(app.whole().sort(),[1,2,2,3],'只有没传成的那一段传了第二次');assert.equal(app.posts().length,1,'不重新登记');
  assert.equal(app.waiting().length,0);
  assert.deepEqual(state3(await app.check()),[0,1,0]);
  assert.deepEqual([app.saved()[0].state,app.saved()[0].left],['sent',0]);
  assert.match(app.cards(),/已上传 · /);assert.doesNotMatch(app.cards(),/文字稿已完成/,'传完和转好分开说');
});

test('以前被错记成「已上传」的：本人核实后队列里还有段就改回「正在上传」，进度照实；网站明确不收的一直留在「需处理」',async()=>{
  let broken=true;
  const app=await setup();
  app.shared.put=async url=>{if(broken&&/\/segments\/2$/.test(url))throw new TypeError('断线');return Response.json({data:{status:'done'}});};
  await app.pick([mp3('周会.mp3',25)]);
  const real=(await app.check()).percent,[{id}]=app.saved();
  // 小本子上是错的那种：已上传、带着网站状态，没有存进度（旧写法）
  const wrong=rows=>app.shared.kept.set('hdy-import-transfers',JSON.stringify(rows.map(({left,refused,...row})=>
    ({...row,state:'sent',sentAt:app.shared.t,site:{status:'transcribing',label:'',organized:false}}))));
  wrong(app.saved());app.reopen(cached);
  assert.deepEqual(state3(await app.check()),[0,1,0],'身份没核实时不知道对错，一格都不改');
  app.reopen();
  const fixed=await app.check();
  assert.deepEqual([...state3(fixed),fixed.percent],[1,0,0,real],'本人还有段没传：改回正在上传，数字是真的');
  assert.deepEqual([app.saved()[0].state,app.saved()[0].sentAt,app.saved()[0].site],['sending',undefined,undefined]);
  assert.doesNotMatch(app.cards(),/查看录音/);
  broken=false;await app.act('transfer-retry',id);
  assert.deepEqual(app.whole().sort(),[1,2,2,3]);assert.equal(app.posts().length,1);
  assert.deepEqual(state3(await app.check()),[0,1,0],'补完才算已上传');
  // 网站明确不收的
  app.shared.put=async()=>Response.json({error:{code:'SEGMENT_CONFLICT',message:'同一分段已经保存了另一份音频'}},{status:409});
  await app.pick([mp3('访谈.mp3',2)]);
  assert.deepEqual(state3(await app.check()),[0,1,1]);
  app.reopen(cached);
  assert.deepEqual(state3(await app.check()),[0,1,1],'重开、身份没核实：还在「需处理」');
  assert.match(app.cards(),/网站没收：同一分段已经保存了另一份音频/);
  wrong(app.saved());app.reopen();
  assert.deepEqual(state3(await app.check()),[0,1,1],'错记成已上传的改回来，还是「需处理」');
  assert.match(app.cards(),/网站没收：同一分段已经保存了另一份音频.*原声还在这台设备上，可以重试/s);
  const count=app.shared.puts.length;await app.run('flushOutbox()');await app.settle();
  assert.equal(app.shared.puts.length,count,'不收的不自己重发');
});

test('不串号、不拿过期或没读成的结果当数：别人的格子不动；读到一半换了人这一次不算；队列读不出来不改；确认不要的不留成「已上传」',async()=>{
  const app=await setup(async()=>{throw gone();});
  await app.pick([mp3('甲.mp3',2)]);
  const mine=app.saved()[0].id;
  app.run(`state.me=${other}`);
  await app.pick([mp3('乙.mp3',2)]);
  const theirs=app.saved().find(row=>row.id!==mine).id,of=id=>app.saved().find(row=>row.id===id)?.state;
  assert.deepEqual(state3(await app.check()),[1,0,0]);assert.deepEqual([of(mine),of(theirs)],['sending','sending']);
  assert.equal(app.waiting().length,2,'两个人的原声都还在这台设备上');
  // 两格都被错记成已上传；读队列读到一半换了人：这一次的结果不算，谁的都不改
  const wrong=()=>app.shared.kept.set('hdy-import-transfers',JSON.stringify(app.saved().map(({left,...row})=>({...row,state:'sent',sentAt:app.shared.t}))));
  wrong();
  app.run(`shared.reading=localCards();state.me=${me}`);await app.shared.reading;await app.settle();
  assert.deepEqual([of(mine),of(theirs)],['sent','sent'],'读之前和读完不是同一个人');
  // 现在这个人自己读一遍：只改自己的那一格
  assert.deepEqual(state3(await app.check()),[1,0,0]);assert.deepEqual([of(mine),of(theirs)],['sending','sent']);
  app.run(`state.me=${other}`);
  assert.deepEqual(state3(await app.check()),[1,0,0]);assert.deepEqual([of(mine),of(theirs)],['sending','sending']);
  // 队列读不出来：不改
  app.run(`state.me=${me}`);wrong();
  const open=app.store.indexedDB.open;
  app.store.indexedDB.open=()=>{const request={};queueMicrotask(()=>request.onerror?.());return request;};
  assert.deepEqual(plain(await app.run('localCards()')),[]);assert.equal(of(mine),'sent','没读成，不知道，不改');
  app.store.indexedDB.open=open;
  assert.deepEqual(state3(await app.check()),[1,0,0]);
  // 本人确认不要、还没删完的：进度里不再留，更不会变成「已上传」
  await app.run(`markDrop(${JSON.stringify(mine)},voiceOwner())`);
  assert.deepEqual(state3(await app.check()),[0,0,0]);assert.equal(of(mine),undefined);assert.equal(of(theirs),'sent','别人的那一格没动');
  app.run(`state.me=${other}`);
  assert.deepEqual(state3(await app.check()),[1,0,0]);assert.equal(of(theirs),'sending','等那个人自己核实了再改');
  assert.equal(app.waiting().length,2,'原声一段没少（确认不要的那条等着删）');
  assert.equal(app.shared.puts.length,0,'断着网，一个字节原声都没传出去');
});
