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
