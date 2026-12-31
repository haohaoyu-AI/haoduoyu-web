import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarGrid} from '../web/diary-calendar.mjs';
import {page,plain} from './recording-page.mjs';

test('年历按篇，月历按日，跨年、无日期、闰年、空目录', () => {
  const rows = ['2024-02-29','2024-02-29','2024-12-31','2025-01-01',null].map(date=>({date}));
  const year = calendarGrid(rows,'2024-02',true,'2026-12-20');
  assert.match(year,/2024 年<small>3 篇/);
  assert.match(year,/2 月<small>2 篇/);
  assert.equal((year.match(/ 月<small>/g)||[]).length,12);
  const month = calendarGrid(rows,'2024-02',false,'2026-12-20');
  assert.equal((month.match(/class="has-entry"/g)||[]).length,1);
  assert.match(month,/2024-02-29 有日记/);
  assert.doesNotMatch(calendarGrid(rows,'2025-02',false,'2026-12-20'),/2025-02-29/);
  assert.match(calendarGrid(null,'2024-02',true,'2026-12-20'),/目录未就绪/);
});

test('两路分页、重复卡片与本机待传，共享一次请求，切换账号后缓存失效',async()=>{
  const app=await page();
  app.run(`shared.calls=[];
    localCards = async () => [{id:'same',localOnly:true},{id:'local',localOnly:true,pendingKind:true,title:'待归类'}];
    api = async path => {
      shared.calls.push(path);
      if (path.includes('drive-archive')) return {items:[
        {id:'folder',source:'haoduoyu',category:'02-长录音',title:'副本'},
        {id:'old',source:'dedao',category:'02-长录音',title:'归档',audio:['secret']}]};
      return {days:[{items:[{id:'same',title:'合成',source:'desktop',mode:'long',status:'done',
        drive_state:'done',audio_store:'drive',archive_id:'folder',transcript:'secret'}]}],
        more:!path.includes('before'),before:'2025-12-01'};
    };`);
  const [first,second]=await app.run('Promise.all([recordingIndex(), recordingIndex()])');
  assert.deepEqual(plain(first.items.map(i=>i.id)),['same','local','archive:old']);
  assert.equal(second.items[1].mode,'pending');
  assert.ok(!JSON.stringify(first).includes('secret'));
  assert.equal(app.shared.calls.length,3);
  await app.run("state.me.id='other'; recordingIndex()");
  assert.equal(app.shared.calls.length,6);
});

test('共享专注读请求合并、旧回复不能覆盖新版本，离线本机结束不写共享会话',async()=>{
  const app=await page();
  app.run(`changed = () => {}; shared.reads=[];
    api = () => new Promise(resolve=>shared.reads.push(resolve));
    void refreshFocus(); void refreshFocus();`);
  assert.equal(app.shared.reads.length,1);
  const latest = app.run('refreshFocus(true)');
  app.shared.reads[1]({session:{id:'shared',focused_seconds:55,version:3,status:'paused'}});
  await latest;
  app.shared.reads[0]({session:null});
  await app.settle();
  assert.equal(app.run('focusSnapshot().session.version'),3);
  await app.run("state.me.id='other';navigator.onLine=false;startFocus()");
  assert.equal(app.run('focusSnapshot().session.local'),true);
  await app.run('pauseFocus()');
  assert.equal(app.run('focusSnapshot().session.status'),'paused');
  await app.run('resumeFocus()');
  await app.run('finishFocus()');
  assert.equal(app.run('focusSnapshot().session'),null);
  assert.equal(app.shared.reads.length,2);
});

test('桌面宿主晚注入也只挂一次，未声明录音设置时不显示入口',async()=>{
  const app=await page();
  app.run(`shared.button = {hidden:true}; shared.listeners = {};
    shared.host = {location:{origin:'https://haoduoyu.xyz'},document:{querySelector:()=>shared.button,addEventListener(){}},
      MutationObserver:class {observe(){}},addEventListener:(name,fn)=>{shared.listeners[name]=fn;}};
    shared.host.top=shared.host;
    installDesktopBridge(shared.host);`);
  assert.equal(app.shared.host.haoduoyuDesktop,undefined);
  app.run(`shared.host.__haoduoyuDesktopVersion=1;
    shared.host.chrome={webview:{postMessage(){},addEventListener(name,fn){shared.listeners[name]=fn;}}};
    shared.listeners['haoduoyu-app-ready']();`);
  const desktop=app.shared.host.haoduoyuDesktop;
  for (const name of ['recordingIndex','openRecording','openRecordingTools']) assert.equal(typeof desktop[name],'function');
  assert.equal(app.shared.button.hidden,true);
  app.run(`shared.host.__haoduoyuRecordingSettings=true;
    shared.listeners.message({data:'recording-settings-ready'});installDesktopBridge(shared.host)`);
  assert.equal(app.shared.button.hidden,false);
  assert.equal(app.shared.host.haoduoyuDesktop,desktop);
});

for (const committed of [false,true]) test('短语音跨日用同一编号重放，首个 PUT '+(committed?'已写丢回执':'未到达'),async()=>{
  let today='2026-12-16', written=null, transcribed=0;
  const requests=[];
  const site=async(path,options)=>{
    if (options?.method!=='PUT') return {entries:[]};
    const body=plain(options.body);
    requests.push(body);
    if (requests.length===1) {
      if (committed) written=body;
      throw Object.assign(new Error('无回执'),{code:'NETWORK_UNAVAILABLE'});
    }
    if (written) assert.deepEqual(body,written);
    else if (body.date!==today) throw Object.assign(new Error('只能新增当天'),{status:400,code:'NOTES_TODAY_ONLY'});
    else written=body;
    return {id:body.save_id,text:body.text,version:1};
  };
  const open=async store=>{
    const app=await page({store,site});
    app.shared.today=()=>today;app.shared.transcribe=()=>{transcribed++;return '跨日测试';};
    app.run('dailyNotesToday = shared.today; transcribeBlob = shared.transcribe; labelRecordedNote=async()=>{};loadFloatingNotes=async()=>{}');
    return app;
  };
  const first=await open();
  await first.run("holdVoice({id:'same',blob:new Blob(['原声']),owner:voiceOwner()}).then(id=>releaseVoice(id,{}))");
  await first.run('flushOutbox()');
  assert.equal(first.rows.get('same:1').retryDay,today);
  today='2026-12-17';
  const retry=await open(first.store);
  await retry.run("flushOutbox('same')");
  assert.deepEqual(requests[0],requests[1]);
  if (!committed) {
    const kept=retry.rows.get('same:1');
    assert.equal(kept.retryDay,undefined);
    assert.equal(kept.retryText,'跨日测试');
    assert.equal(await kept.blob.text(),'原声');
    await retry.run("flushOutbox('same')");
  }
  assert.equal(written.save_id,'same');
  assert.equal(written.date,committed?'2026-12-16':today);
  assert.equal(requests.length,committed?2:3);
  assert.equal(transcribed,1);
  assert.equal(retry.rows.size,0);
  assert.deepEqual(retry.shared.puts,[]);
});

test('211 旧记录仍在原库更新、按账号隔离，同号跨库不上传或拼接',async()=>{
  const app=await page();
  const owner=app.run('voiceOwner()'), old=app.store.legacyRows;
  const row=id=>({id:id+':1',recordingId:id,seq:1,mode:'long',owner,level:.2,blob:new Blob(['旧段']),durationMs:500,localOnly:true});
  old.set('old:1',row('old'));
  old.set('other:1',{...row('other'),owner:'someone-else'});
  old.set('conflict:1',row('conflict'));
  app.rows.set('conflict:1',{...row('conflict'),textOnly:true});
  await app.run('flushOutbox()');
  assert.deepEqual(app.created().map(one=>one.body.id),['old']);
  assert.equal(app.shared.puts.length,1);
  assert.deepEqual([...old.keys()],['other:1','conflict:1']);
  assert.deepEqual([...app.rows.keys()],['conflict:1']);
});

test('桌面首次读摘要限制页数并标明不全，日记默认列表不预读整年正文',async()=>{
  const app=await page();
  app.run(`shared.requests=0;
    api=async path=>path.includes('drive-archive')?{items:[]}:{days:[],more:true,before:'page-'+(++shared.requests)};
    loadTexts=async()=>{shared.loaded=true;};`);
  assert.equal((await app.run('recordingIndex()')).partial,true);
  await app.run('recordingIndex()');
  assert.equal(app.shared.requests,2);
  await app.run("prefetch({mode:'list',month:'2026-12'}, {aborted:false})");
  assert.equal(app.shared.loaded,undefined);
});

test('桌面首读非空归档到第二页即停，保留本机待传，完整目录和搜索仍可查到更早记录',async()=>{
  const app=await page();
  app.run(`shared.requests=[];
    localCards=async()=>[{id:'offline',localOnly:true,pendingKind:true,title:'本机待传'}];
    api=async path=>{
      if(!path.includes('drive-archive'))return {days:[],more:false};
      shared.requests.push(path);
      const params=new URLSearchParams(path.split('?')[1]),offset=Number(params.get('offset'));
      return {items:[{id:'drive'+offset,category:'02-长录音',source:'dedao',title:'归档'+offset}],next:offset<300?offset+100:null};
    };`);
  const initial=await app.run('recordingIndex()');
  assert.equal(initial.partial,true);
  assert.deepEqual(plain(initial.items).map(row=>row.id),['offline','archive:drive0','archive:drive100']);
  await app.run('recordingIndex()');
  assert.equal(app.shared.requests.length,2);
  const complete=await app.run("archiveRows({q:'归档'})");
  assert.equal(complete.length,4);
  assert.equal(complete.at(-1).id,'archive:drive300');
  assert.ok(app.shared.requests.slice(2).every(path=>new URLSearchParams(path.split('?')[1]).get('q')==='归档'));
});

test('日历按日显示评分，网站读数优先，不把没打分的日子标成低分',()=>{
  const rows = [2,6,10,0,11].map((score,i)=>({date:'2025-09-0'+(i+1),score}));
  const grid = calendarGrid(rows,'2025-09',false,'2026-12-22',null,{scoreFor:date=>date==='2025-09-01'?3:undefined});
  assert.match(grid,/data-points="3"/);
  assert.match(grid,/data-points="6"/);
  assert.match(grid,/data-points="10"/);
  assert.equal(grid.match(/dj-rating"/g).length,3);
  assert.match(grid,/aria-label="2025-09-01 有日记 3分"/);
});

test('月历按天计算平均、最高分和对应日期，未打分和跨月不混入，也不再单列最近评分',()=>{
  const rows=[{date:'2025-09-01',score:6},{date:'2025-09-01',score:2},{date:'2025-09-03',score:8},
    {date:'2025-09-07',score:8,title:'<雪>'},{date:'2025-09-08'},{date:'2025-10-01',score:10}];
  const grid=calendarGrid(rows,'2025-09',false,'2026-12-22');
  assert.match(grid,/7\.33/);
  assert.match(grid,/3 天有分/);
  assert.match(grid,/最高分/);
  assert.match(grid,/9月7日 等2天/);
  assert.doesNotMatch(grid,/最近评分/);
  assert.doesNotMatch(calendarGrid([],'2025-09',false,'2026-12-22'),/dj-stats|NaN/);
});
