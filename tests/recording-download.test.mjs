import test from 'node:test';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {audioSource, withAudio} from '../web/drive-recordings.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareAudio, saveAudio, wholeAudio, audioFilename} from '../web/recording-download.mjs';
import {page} from './recording-page.mjs';

const source = (_,part) => String(part.seq);
const prepare = (detail,index) => prepareAudio(detail,'课程/练习',source,index,()=>{});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const reply = bytes => new Response(bytes,{headers:{'Content-Type':'audio/mpeg'}});
test('下载名用原题和可信日期，不猜无日期的历史录音，已有日期不重复',()=>{
  assert.equal(audioFilename('..采访/复盘','2026-12-31','.m4a'),'采访_复盘-2026-12-31.m4a');
  assert.equal(audioFilename('访谈20261231','2026-12-31','.mp3'),'访谈20261231.mp3');
  assert.equal(audioFilename('访谈',null,'.mp3'),'访谈.mp3');
  assert.equal(audioFilename('..','2026-12-31','.mp3',12),'录音-2026-12-31-第12段.mp3');
  const long='课'+'🎵'.repeat(50)+'2026-12-31';
  assert.equal(audioFilename(long,'2026-12-31','.wav'),'课'+'🎵'.repeat(29)+'-2026-12-31.wav');
});

test('确实离线时等恢复事件再续传，已取得的范围不重读',async t=>{
  const events = new EventTarget(), keys = ['navigator','addEventListener','removeEventListener'];
  for(const key of keys){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key];});
    const value=key==='navigator'?{onLine:false}:events[key].bind(events);
    Object.defineProperty(globalThis,key,{configurable:true,value});
  }
  const calls=[],messages=[];
  t.mock.method(globalThis,'fetch',async (_,opts)=>{
    calls.push(opts.headers.Range);
    if(calls.length===2)throw new Error('simulated offline');
    const start=calls.length===1?0:1;
    return new Response(new Uint8Array([start]),{status:206,headers:{'Content-Type':'audio/mpeg','Content-Range':'bytes '+start+'-'+start+'/2'}});
  });
  const job=wholeAudio('/mock',2,msg=>messages.push(msg));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['bytes=0-','bytes=1-']);
  assert.match(messages[0],/网络中断/);
  globalThis.navigator.onLine=true;
  events.dispatchEvent(new Event('online'));
  assert.deepEqual(new Uint8Array(await (await job).arrayBuffer()),new Uint8Array([0,1]));
  assert.deepEqual(calls,['bytes=0-','bytes=1-','bytes=1-']);
  assert.match(messages[1],/已恢复/);
});

function sample() {
  // 每帧 36ms、36 字节，按累计时间切，帧中标记原段号，检查整条的每一帧。
  const files = [], segments = [];
  let start = 0;
  for (let seq=1;seq<=14;seq++) {
    const end = Math.round(Math.min(seq*300000,4116000)/36)*36;
    const data = Buffer.alloc(end-start);
    for (let at=0;at<data.length;at+=36) data.set([0xff,0xf3,0x18,0xc0,seq],at);
    files.push(data);
    segments.push({seq,bytes:data.length,start_ms:start,duration_ms:end-start,sha256:hash(data)});
    start = end;
  }
  return {files,detail:{segments,status:'transcribing',audio_complete:true,final_count:14,segment_count:14,
    duration_ms:start,audio_bytes:start,business_day:'2026-12-31'}};
}

test('68 分 36 秒，未归档，乱序 14 段，第 11 段断网只重试它，原始分段只取所选一份',async t=>{
  const {files,detail} = sample(), calls = [];
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(+url);
    if (calls.length===11) throw new Error('offline');
    return reply(files[+url-1]);
  });
  detail.segments.reverse();
  const {blob,filename} = await prepare(detail);
  assert.equal(filename,'课程_练习-2026-12-31.mp3');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()),Buffer.concat(files));
  assert.deepEqual(calls,[1,2,3,4,5,6,7,8,9,10,11,11,12,13,14]);
  const one = await prepare(detail,0);
  assert.equal(one.filename,'课程_练习-2026-12-31-第14段.mp3');
  assert.deepEqual(Buffer.from(await one.blob.arrayBuffer()),files[13]);
  assert.equal(calls.length,16);
});

test('现有行数不等于应有段数，缺中间、连续缺尾、重复、时间重叠、尚未收尾均不发下载',async t=>{
  const fetch = t.mock.method(globalThis,'fetch',()=>assert.fail());
  const {detail} = sample(), parts = detail.segments;
  await assert.rejects(prepare({...detail,segments:parts.filter(p=>p.seq!==8),segment_count:13}),/缺少第 8 段/);
  await assert.rejects(prepare({...detail,segments:parts.slice(0,10),segment_count:10}),/11、12、13、14/);
  await assert.rejects(prepare({...detail,final_count:undefined,segments:parts.slice(0,10),segment_count:10}),/总时长/);
  await assert.rejects(prepare({...detail,audio_complete:false}),/还未确认/);
  await assert.rejects(prepare({...detail,segments:[...parts.slice(0,13),parts[0]]}),/重复/);
  parts[2].start_ms--;
  await assert.rejects(prepare(detail),/第 3 段/);
  assert.equal(fetch.mock.callCount(),0);
});

test('只剩一段时整条下载不发请求，单独保存保留原编号、地址和内容',async t=>{
  const {files,detail}=sample(), calls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url);
    return reply(files[Number(url.split('/').at(-2))-1]);
  });
  for (const seq of [1,2,14]) {
    const remaining={...detail,id:'site',audio_store:'buffer',segments:[detail.segments[seq-1]],segment_count:1};
    const download=index=>prepareAudio(remaining,'合成',audioSource,index,()=>{});
    await assert.rejects(download(),/缺少第/);
    const {blob,filename}=await download(0);
    assert.equal(filename,'合成-2026-12-31-第'+seq+'段.mp3');
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()),files[seq-1]);
  }
  assert.deepEqual(calls,[1,2,14].map(seq=>'/api/v1/recordings/site/segments/'+seq+'/audio'));
});

test('只剩一段的云盘单文件按原始清单编号保存，不使用播放时重排的编号',async t=>{
  const {files,detail}=sample();
  const site={...detail,id:'one',source:'app',mode:'long',status:'done',archive_id:'sample',audio_store:'drive',
    drive_state:'done',segment_count:1,segments:[detail.segments[13]]};
  const url='/api/v1/drive-archive/recordings/sample/audio/10000000-0000-4000-8000-000000000014';
  const drive=withAudio(site,{source:'haoduoyu',category:'02-长录音',id:'sample',audio:[{name:'音频.mp3',url}]});
  assert.equal(drive.segments[0].seq,1);
  const fetch=t.mock.method(globalThis,'fetch',async source=>{assert.equal(source,url);return reply(files[13]);});
  const download=index=>prepareAudio(drive,'合成',audioSource,index,()=>{});
  await assert.rejects(download(),/缺少第 1、2/);
  const {blob,filename}=await download(0);
  assert.equal(filename,'合成-2026-12-31-第14段.mp3');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()),files[13]);
  assert.equal(fetch.mock.callCount(),1);
});

test('截断、错段等长替换、范围重叠或突然改为全量响应均不交付',async t=>{
  const {files,detail} = sample();
  const fetch = t.mock.method(globalThis,'fetch',async()=>reply(files[0].subarray(1)));
  await assert.rejects(prepare(detail),/第 1 段.*没.*完/);
  fetch.mock.mockImplementation(async()=>reply(files[2]));
  await assert.rejects(prepare(detail),/第 1 段.*校验/);
  const chunk = ()=>new Response('ab',{status:206,headers:{'Content-Type':'audio/webm','Content-Range':'bytes 0-1/4'}});
  for (const second of [chunk,()=>reply('abcd')]) {
    let first=true;
    fetch.mock.mockImplementation(async()=>{if (!first) return second(); first=false; return chunk();});
    await assert.rejects(wholeAudio('/synthetic'));
  }
});

test('Windows 只有显式 download:true 且成功打开同一条录音才触发完整下载',async()=>{
  const {run,shared} = await page();
  run(`shared.downloads = [];
    recordingIndex = async()=>{desktopCache={job:Promise.resolve({rows:[{id:'one'}]})}};
    openRecordingTools = async()=>{};
    openItem = async id=>{ui.detail={id:shared.moved?'other':id}};
    libraryRoot = ()=>({querySelector:selector=>({selector})});
    downloadAudio = button=>shared.downloads.push(button.selector);`);
  for (const arg of ['',' ,download:false',',download:"true"',',download:true'])
    assert.equal((await run("openRecording({id:'one'"+arg+"})")).opened,true);
  shared.moved=true;
  assert.equal((await run("openRecording({id:'one',download:true})")).opened,false);
  assert.equal(shared.downloads.length,1);
  assert.match(shared.downloads[0],/:not\(\[data-part\]\)/);
});

test('openRecordingTools 废弃 all；openRecording/openNoteRecording 定位超30天日记录音、双端同日多条与手机返回列表可见选中原条',async()=>{
  const {run,shared} = await page();
  const idA = '11111111-1111-1111-1111-111111111111';
  const idB = '22222222-2222-2222-2222-222222222222';
  const oldDay = '2025-11-10';
  run(`
    shared.indexQueries = [];
    shared.wideMode = true;
    window.matchMedia = () => ({ matches: shared.wideMode });
    state.page = 'notes';
    state.me = { id: 'owner', login: true, csrfToken: 't' };
    state.recordingLibrary = true;
    openLibrary = async () => {};
    const rootEl = { hidden: false, isConnected: true, dataset: { rlReady: '1' }, querySelector: () => null, classList: { toggle() {} } };
    libraryRoot = () => rootEl;
    api = async (path) => {
      if (path.startsWith('/recordings/index?')) {
        shared.indexQueries.push(path);
        const u = new URL('https://local.test' + path);
        const mode = u.searchParams.get('mode');
        const date = u.searchParams.get('date');
        if (mode === 'diary' && date === '${oldDay}') {
          return {
            items: [
              { id: '${idA}', mode: 'diary', business_day: '${oldDay}', started_at: '${oldDay}T09:00:00Z', title: '早间日记', status: 'done' },
              { id: '${idB}', mode: 'diary', business_day: '${oldDay}', started_at: '${oldDay}T21:00:00Z', title: '晚间日记', status: 'done' },
            ],
            next: null,
          };
        }
        return { items: [], next: null };
      }
      if (path === '/recordings/${idB}') {
        return { id: '${idB}', mode: 'diary', business_day: '${oldDay}', started_at: '${oldDay}T21:00:00Z', title: '晚间日记', status: 'done', segments: [] };
      }
      return { days: [], more: false };
    };
    apiNetwork = api;
    recordingIndex = async () => {
      desktopCache = { job: Promise.resolve({ rows: [
        { id: '${idA}', mode: 'diary', business_day: '${oldDay}', title: '早间日记' },
        { id: '${idB}', mode: 'diary', business_day: '${oldDay}', title: '晚间日记' },
      ] }) };
    };
  `);
  // 1. openRecordingTools 不再落到废弃的 filter='all'
  await run('openRecordingTools()');
  assert.equal(run('ui.filter'), 'long', 'openRecordingTools 应默认切到 long 而非废弃的 all');

  // 2. 桌面端 openNoteRecording 打开超30天同日多条中的第二条
  const rNote = await run(`openNoteRecording('${idB}')`);
  assert.equal(rNote.opened, true);
  assert.equal(run('ui.filter'), 'diary');
  assert.equal(run('ui.selectedDate'), oldDay);
  assert.equal(run('ui.diaryMonth'), '2025-11');
  assert.equal(run('ui.diaryEarlier'), true);
  assert.equal(run('ui.selected'), idB);
  assert.equal(run('visibleItems().length'), 2, '同日两条日记录音均应出现在列表中');
  assert.match(run(`cardHtml(visibleItems()[1], true)`), /is-selected/, '桌面端原条应处于选中态');
  assert.doesNotMatch(run(`cardHtml(visibleItems()[0], true)`), /is-selected/, '同日另一条不应被误选中');

  // 3. 手机端 openRecording 打开超30天同日多条中的第二条，返回列表后原条仍可见且保持选中态
  run('shared.wideMode = false;');
  const rRec = await run(`openRecording({ id: '${idB}' })`);
  assert.equal(rRec.opened, true);
  assert.equal(run('ui.selected'), idB);
  run('returnToRecordingList()');
  assert.equal(run('ui.detail'), null, '手机返回列表后应关闭详情');
  assert.equal(run('ui.selected'), idB, '手机返回列表后应保留原条选中态');
  assert.equal(run('visibleItems().length'), 2, '手机端返回列表仍可见同日两条');
  assert.match(run(`cardHtml(visibleItems()[1], false)`), /is-selected/, '手机端原条卡片应带 is-selected');
  assert.doesNotMatch(run(`cardHtml(visibleItems()[0], false)`), /is-selected/, '手机端同日另一条不应带 is-selected');
});

test('desktopCatalog 首屏限 2 页不做全量预取，recordingIndex({ more: true }) 按需翻页可达第 3 页网站独有两条', async () => {
  const { run, shared } = await page();
  run(`
    shared.recCalls = [];
    desktopCache = null;
    state.me = { id: 'owner', login: true, csrfToken: 't' };
    state.recordingLibrary = true;
    state.diaryPage = false;
    localCards = async () => [];
    api = async (path) => {
      if (path === '/recordings/labels') return { items: {}, origins: {} };
      if (path === '/recordings') {
        shared.recCalls.push('p1');
        return { days: [{ items: [{ id: 'p1-a', mode: 'long', source: 'web', title: '一页A', status: 'done' }] }], more: true, before: 'c2' };
      }
      if (path === '/recordings?before=c2') {
        shared.recCalls.push('p2');
        return { days: [{ items: [{ id: 'p2-a', mode: 'long', source: 'web', title: '二页A', status: 'done' }] }], more: true, before: 'c3' };
      }
      if (path === '/recordings?before=c3') {
        shared.recCalls.push('p3');
        return {
          days: [{ items: [
            { id: 'p3-a', mode: 'long', source: 'web', title: '三页独有A', status: 'done' },
            { id: 'p3-b', mode: 'long', source: 'web', title: '三页独有B', status: 'done' },
          ] }],
          more: false,
          before: '',
        };
      }
      return { days: [], more: false };
    };
    apiNetwork = api;
  `);
  // 1. 首屏向后兼容调用 recordingIndex()：只拉 2 页，不预取第 3 页
  const idx1 = await run('recordingIndex()');
  assert.deepEqual([...shared.recCalls], ['p1', 'p2'], '首屏最多拉 2 页，不得全量预取');
  assert.equal(idx1.partial, true);
  assert.equal(idx1.next_before, 'c3');
  assert.deepEqual([...idx1.items.map(x => x.id)], ['p1-a', 'p2-a']);

  // 2. 按需翻页 recordingIndex({ more: true })：拉取第 3 页网站独有两条
  const idx2 = await run('recordingIndex({ more: true })');
  assert.deepEqual([...shared.recCalls], ['p1', 'p2', 'p3'], '按需翻页只补拉第 3 页');
  assert.equal(idx2.partial, false);
  assert.equal(idx2.next_before, '');
  assert.ok(idx2.items.some(x => x.id === 'p3-a') && idx2.items.some(x => x.id === 'p3-b'), '第 3 页网站独有两条均应可达');

  // 3. 对齐 E #65 recordingIndex({ mode:'diary', earlier, offset }) 按需翻页：
  //    切到更早从 offset=0 起，跨 3 页无漏无重复，第 3 页网站独有同日两条超30天可达，末页 next=null 停止
  run(`
    const all52 = Array.from({ length: 50 }, (_, i) => ({
      id: 'd-' + String(i + 1).padStart(2, '0'),
      kind: 'site', source: 'haoduoyu', mode: 'diary', date: '2025-11-20',
      started_at: '2025-11-20T10:00:00Z', title: '旧日记' + (i + 1), status: 'done',
    }));
    all52.push(
      { id: 'd-p3-a', kind: 'site', source: 'haoduoyu', mode: 'diary', date: '2025-11-10', started_at: '2025-11-10T09:00:00Z', title: '三页同日早', status: 'done' },
      { id: 'd-p3-b', kind: 'site', source: 'haoduoyu', mode: 'diary', date: '2025-11-10', started_at: '2025-11-10T21:00:00Z', title: '三页同日晚', status: 'done' },
    );
    shared.pagedUrls = [];
    api = async (path) => {
      if (path === '/recordings/labels') return { items: {}, origins: {} };
      if (path.startsWith('/recordings/index?')) {
        shared.pagedUrls.push(path);
        const u = new URL('https://local.test' + path);
        const earlier = u.searchParams.get('earlier') === '1';
        const offset = Number(u.searchParams.get('offset') || 0);
        const limit = Number(u.searchParams.get('limit') || 25);
        if (!earlier) return { items: [], next: null };
        const slice = all52.slice(offset, offset + limit);
        const next = offset + limit < all52.length ? offset + limit : null;
        return { items: slice, next };
      }
      return { days: [], more: false };
    };
    apiNetwork = api;
  `);
  const r0 = await run("recordingIndex({ mode: 'diary', earlier: false, offset: 0 })");
  assert.equal(r0.items.length, 0);
  assert.equal(r0.next, null);

  const seen = new Set();
  let off = 0, pages = 0;
  while (off !== null) {
    const pageRes = await run(`recordingIndex({ mode: 'diary', earlier: true, offset: ${off} })`);
    pages++;
    for (const it of pageRes.items) {
      assert.equal(seen.has(it.id), false, '跨页不得出现重复条目: ' + it.id);
      seen.add(it.id);
    }
    off = pageRes.next;
  }
  assert.equal(pages, 3, '52 条应恰好翻 3 页并在末页 next=null 停止');
  assert.equal(seen.size, 52, '跨 3 页无漏无重复');
  assert.ok(seen.has('d-p3-a') && seen.has('d-p3-b'), '第 3 页网站独有同日两条超30天录音可达');
});

test('安卓保存成功、取消、失败都不会再次触发浏览器下载，旧版给出升级提示',async t=>{
  const blob = new Blob(['test']), filename = '测试.m4a';
  const app = {audioDownload:true,version:'test'};
  globalThis.window = {HaoduoyuApp:app};
  t.after(()=>{delete globalThis.window;});
  let calls = 0;
  for (const result of [true,false]) {
    app.saveAudio = async (file,name)=>{calls++;assert.equal(file,blob);assert.equal(name,filename);return result;};
    assert.equal(await saveAudio(blob,filename),result);
  }
  app.saveAudio = async()=>{calls++;throw new Error('写入失败');};
  await assert.rejects(saveAudio(blob,filename),/写入失败/);
  app.audioDownload = false;
  await assert.rejects(saveAudio(blob,filename),/更新安卓/);
  assert.equal(calls,3);
});

test('归档列表重排且播放序号被重写，下载仍按网站原序号校验和合并，少一段则停止',async t=>{
  const {detail,files} = sample();
  const site = {...detail,id:'one',source:'app',mode:'long',status:'done',archive_id:'sample',audio_store:'drive',drive_state:'done'};
  const audio = site.segments.map(({seq})=>({name:'音频-'+String(seq).padStart(2,'0')+'.mp3',
    url:'/api/v1/drive-archive/recordings/sample/audio/10000000-0000-4000-8000-'+String(seq).padStart(12,'0')})).reverse();
  const drive = ()=>withAudio(site,{source:'haoduoyu',category:'02-长录音',id:'sample',audio});
  const download = ()=>prepareAudio(drive(),'合成',audioSource,null,()=>{});
  const fetch = t.mock.method(globalThis,'fetch',async url=>reply(files[+url.slice(-2)-1]));
  assert.deepEqual(Buffer.from(await (await download()).blob.arrayBuffer()),Buffer.concat(files));
  audio.splice(2,1);
  await assert.rejects(download(),/缺少第 12 段/);
  assert.equal(fetch.mock.callCount(),14);
});

// 可选实音频回归。只生成纯音，解码结果逐段量频率，防止文件只有第一段能播。
// HDY_LONG_AUDIO=1 node --test tests/recording-download.test.mjs 可复测 68:36。
const mediaTools = ['ffmpeg','ffprobe'].every(tool=>spawnSync(tool,['-version']).status===0);
test('14 个独立 AAC/Opus 容器无损重封装，可解码至末尾，13 个接点两侧都有正确声音',{skip:!mediaTools},async t=>{
  const dir = mkdtempSync(join(tmpdir(),'hdy-synthetic-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const long = process.env.HDY_LONG_AUDIO==='1';
  const lengths = Array.from({length:14},(_,i)=>long?(i===13?216:300):2);
  const tone = i=>420+20*i;
  const name = (i,ext)=>join(dir,i+'.'+ext);
  const run = (...args)=>execFileSync('ffmpeg',['-loglevel','error',...args],{maxBuffer:140*1024*1024});
  for (const [i,seconds] of lengths.entries())
    run('-f','lavfi','-i','sine=frequency='+tone(i)+':sample_rate=16000:duration='+seconds,
      '-c:a','aac','-b:a','32k',name(i,'m4a'),'-c:a','libopus','-b:a','16k',name(i,'webm'));
  for (const [ext,type] of [['m4a','audio/mp4'],['webm','audio/webm']]) {
    let ms=0;
    const segments = lengths.map((seconds,i)=>{
      const start_ms=ms;
      ms+=seconds*1000;
      return {seq:i+1,start_ms,duration_ms:seconds*1000};
    });
    const fetch=t.mock.method(globalThis,'fetch',async url=>new Response(readFileSync(name(+url-1,ext)),{headers:{'Content-Type':type}}));
    const {blob}=await prepare({segments,duration_ms:ms,status:'done',segment_count:14});
    fetch.mock.restore();
    assert.equal(blob.type,type);
    const file=name('all',ext);
    writeFileSync(file,Buffer.from(await blob.arrayBuffer()));
    const seconds=Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',file]));
    assert.ok(Math.abs(seconds-ms/1000)<0.15,ext+' 时长 '+seconds);
    const raw=run('-i',file,'-ac','1','-ar','16000','-f','s16le','-');
    const pcm=new Int16Array(raw.buffer,raw.byteOffset,raw.length/2);
    // FFmpeg 裸解码每个 AAC 文件的最后一帧会补齐 1024 个采样。按各原件的实际解码长度核对，不把填充当作内容。
    const samples = lengths.map(seconds=>ext==='m4a' ? Math.ceil(seconds*16000/1024)*1024 : seconds*16000);
    const expected = samples.reduce((n,count)=>n+count,0);
    assert.ok(Math.abs(pcm.length-expected)<1600,ext+' 实际解码采样数 '+pcm.length);
    let offset = 0;
    for (const [i,part] of segments.entries()) {
      for (const start of [250,part.duration_ms-750]) {
        const at=offset+start*16;
        let cycles=0;
        for (let n=at;n<at+8000;n++) if (pcm[n]<0 && pcm[n+1]>=0) cycles++;
        assert.ok(Math.abs(cycles*2-tone(i))<=4,ext+' 第 '+(i+1)+' 段 '+cycles*2+'Hz');
      }
      offset+=samples[i];
    }
  }
});
