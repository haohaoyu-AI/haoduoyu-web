import test from 'node:test';
import assert from 'node:assert/strict';
import {state} from '../web/core/state.mjs';
import {availablePage} from '../web/core/router.mjs';
import {mobileNavigation,sidebarNavigation} from '../web/ui/workbench.mjs';
import {markedIdeaText,renderIdeas} from '../web/pages/ideas.mjs';
import {renderDailyNotes} from '../web/pages/daily-notes.mjs';
import {diaryMonths,diaryDay,diarySearch} from '../web/pages/diary.mjs';
import {diaryText} from '../web/diary-text.mjs';
import {dayData,recentCards,todayHit,reviewDiaryVoice} from '../web/diary-data.mjs';
import {archiveCard,archiveRows,audioPosition,audioSource,canPlay,combineRecordings,learnDuration,
  recordingGroups,recordingMessage,resolveRecordingAudio,transcriptMs,withAudio} from '../web/drive-recordings.mjs';

const today='2026-12-12',date='2026-12-11';
test('旧日期未建日记也能查看本机草稿，无草稿或今天不加入口',()=>{
  const empty={entries:[],recordings:[],warnings:[]};
  const old=diaryDay({date,today},{...empty,hasDraft:true});
  assert.match(old,/这天还没有日记/);
  assert.match(old,/data-dj="draft">查看本机草稿/);
  assert.doesNotMatch(diaryDay({date,today},empty),/本机草稿/);
  const now=diaryDay({date:today,today},{...empty,hasDraft:true});
  assert.doesNotMatch(now,/本机草稿/);
  assert.match(now,/用语音写今天的日记/);
  assert.match(now,new RegExp('data-date="'+date+'" aria-label="前一天"'));
});

test('正文还在路上、断网没存过、先找到一部分，都说得清楚，不留空白也不说没有',()=>{
  const row={id:'simulated',date,title:'仿真',score:5},data={entries:[row],recordings:[],warnings:[]};
  assert.match(diaryDay({date,today},{...data,entries:[{...row,waiting:true}]}),/正在读正文…/);
  assert.match(diaryDay({date,today},{...data,entries:[{...row,body:'',missing:true}]}),/还没存到手机里，连上网再看/);
  const blank={entries:[],recordings:[],warnings:[],pending:true};
  assert.match(diaryDay({date,today},blank),/正在看这天有没有内容/);
  assert.doesNotMatch(diaryDay({date,today},blank),/这天还没有日记/);
  assert.match(diaryDay({date:today,today},blank),/正在看今天写过的内容/);
  const months={months:[{month:'2026-12',count:1}],items:[{...row,waiting:true}],next:null};
  assert.match(diaryMonths({today,year:'2026',month:'2026-12'},months),/仿真[\s\S]*正在读…/);
  const found=partial=>diarySearch({query:'仿真'},{items:[{...row,match_field:'title'}],next:null,partial});
  assert.match(found('loading'),/先找到 1 篇[\s\S]*正在找其余的/);
  assert.match(found('offline'),/手机里找到 1 篇[\s\S]*没找全/);
  assert.match(found(''),/找到 1 篇<\/b><small>2026 年<\/small><\/div>/,'顺序不再写成字，只有一篇时也不放排序按钮');
  const two=[{...row,match_field:'title'},{...row,id:'x2',date:'2016-01-02',match_field:'title'}];
  const sorted=order=>diarySearch({query:'仿真',order},{items:two,next:null,partial:''});
  assert.match(sorted('desc'),/2016—2026 年[\s\S]*class="icon-btn sort-btn" data-order="desc"[^>]*aria-label="新的在上，点一下换成旧的在上"[^>]*data-dj="order"/);
  assert.match(sorted('asc'),/data-order="asc"[^>]*aria-label="旧的在上/);
  assert.doesNotMatch(diarySearch({query:'仿真'},{items:two,next:null,partial:'',sortable:false}),/data-dj="order"/,'网站的没翻完时不放');
  const twoMonths=diaryMonths({today,year:'2026',month:'2026-12',order:'asc'},{months:[{month:'2026-12',count:2}],items:two});
  assert.match(twoMonths,/data-order="asc"[^>]*data-dj="order"/);
  const many=diarySearch({query:'仿真'},{items:[{...row,match_field:'title'}],total:120,next:50,partial:''});
  assert.match(many,/找到 120 篇/,'只摆出一部分时，篇数照实写');
  assert.match(many,/data-dj="more">查看更多/);
});

test('归档块、时间、重复标题和旧 PDF 只整理显示，保留原文及链接',()=>{
  const title='仿真小岛',id='simulated',hash='a'.repeat(64);
  const original=`---\ncssclasses:\n  - synced-diary\n---\n# 2026年12月11日 星期五 · 8分 · ${title}
<!-- diary-import checked=2026-12-11T12:00:00.000Z -->
## 当天碎碎念
<!-- diary-block ${hash} -->
**07:50**
<!-- diary-source {"id":"test\\u002d1","time":"2026","labels":[]} -->

- 早晨去了**海边**。<img src=x>
<!-- /diary-block ${hash} -->`;
  const entry={id,title,date,body:original};
  const legacy={id:'old',title:'在路上.note.pdf',date,body:'# 在路上.note.pdf\n\n经过山谷。\n![[目录/在路上.note.pdf]]\n[原件](../originals/在路上.note)'};
  const html=diaryDay({date,today},{entries:[entry,legacy],recordings:[],warnings:[]});
  assert.doesNotMatch(html,/diary-block|diary-source|import checked|synced-diary|\.note|目录|原件|\*\*|<img|2026年12月11日/);
  for (const label of [title,'在路上','经过山谷','当天碎碎念','07:50','早晨去了海边','&lt;img']) assert.equal(html.split(label).length,2);
  assert.equal(entry.body,original);
  assert.match(html,/drive.google.com\/file\/d\/simulated\/view/);
  const hit=diarySearch({query:'海边'},{items:[{...entry,snippet:'- **海边**',match_field:'body'}]});
  assert.match(hit,/<mark>海边<\/mark>/);
  assert.doesNotMatch(hit,/\*\*/);
});

test('只去掉最末尾格式完全对得上的原件附件块，主人写的双链和文字一个不少',()=>{
  const link='21年日记\\2021年5月3日 仿真.note.pdf|2021年5月3日 仿真';
  const tail=`## 原件\r\n\r\n[[${link}]]\r\n\r\n![[${link}]]\r\n`;
  const body=`---\r\nsource_type: demo_note\r\n---\r\n\r\n早上看海。\r\n想起[[某地|那座岛]]。\r\n\r\n${tail}`;
  const show=text=>diaryText(text,'仿真');
  assert.equal(show(body),'早上看海。\n想起[[某地|那座岛]]。');
  const entry={id:'old',title:'仿真',date,body};
  assert.doesNotMatch(diaryDay({date,today},{entries:[entry],recordings:[],warnings:[]}),/原件|\.pdf/);
  assert.equal(entry.body,body);
  // 差一点都不算归档程序加的，原样留着。
  for(const [text,words] of [
    ['正文\n## 原件\n[[文件.pdf]]\n[[自写链接|最后一句]]',['原件','[[文件.pdf]]','[[自写链接|最后一句]]']],
    ['正文\n[[文件.pdf|自写说明]]',['[[文件.pdf|自写说明]]']],
    ['正文\n[[文件.pdf]] 后面还有一句',['[[文件.pdf]] 后面还有一句']],
    ['## 原件\n\n原件在抽屉里。',['原件在抽屉里。']],
    [body+'\n后来又补了一句。',['原件',`[[${link}]]`,'后来又补了一句。']],
    [body.replace(`[[${link}]]`,'[[别的.note.pdf|自写说明]]'),['原件','[[别的.note.pdf|自写说明]]']],
    [body.replaceAll('|2021年5月3日 仿真]]','|自写说明]]'),['原件','|自写说明]]']],
  ])for(const word of words)assert.ok(show(text).includes(word),word);
});

test('没转全的原话在当天和归档之后都可核对，失败可重试，确认后标记消失且不重复',async()=>{
  const item={id:'test-voice',transcript:'仿真开头',status:'failed',confirmation:'partial',segments:[{seq:1,error:'可能没转全'}]};
  const entries=[{id:'old',date,body:'归档里的其他文字'}];
  const render=(record,day=date,rows=entries)=>diaryDay({today,date:day},{entries:rows,recordings:[record],warnings:[]});
  for (const html of [render(item,today,[]),render(item)]) {
    assert.match(html,/仿真开头/);
    assert.match(html,/可能没转全/);
    assert.match(html,/确实就这些/);
    assert.match(html,/重试转文字/);
  }
  const empty=render({...item,transcript:'',confirmation:null,status_label:'没听到说话'});
  assert.match(empty,/没听到说话/);
  assert.match(empty,/重试转文字/);
  assert.doesNotMatch(empty,/确实就这些/);
  const sparse=render({...item,transcript:'',confirmation:'content'});
  assert.match(sparse,/可能没录到说话/);
  assert.match(sparse,/只保留原声/);
  const calls=[],saved={...item,status:'done',confirmation:null};
  const request=(path,opts)=>{calls.push([path,opts?.method]);return opts?saved:item;};
  const done=await reviewDiaryVoice(item,true,request);
  assert.doesNotMatch(render(done),/确实就这些|可能没转全/);
  assert.match(render(done),/仿真开头/);
  assert.equal(render(done,date,[{...entries[0],body:'- 仿真开头'}]).split('仿真开头').length,2);
  await reviewDiaryVoice(item,false,request);
  assert.deepEqual(calls,[['/recordings/test-voice/confirm','POST'],['/recordings/test-voice',undefined],['/recordings/test-voice/retry/1','POST']]);
});
test('新开关默认关，开后手机和电脑都可以从原位置进入日记，旧想法池链接仍高亮碎碎念', t=>{
  const old={...state};
  t.after(()=>Object.assign(state,old));
  assert.equal(availablePage('diary'),false);
  assert.doesNotMatch(renderDailyNotes(),/data-notes-view="ideas"/);
  assert.match(mobileNavigation(),/data-nav="ideas"/);
  Object.assign(state,{page:'ideas',diaryPage:true,recordingLibrary:true});
  assert.equal(availablePage('diary'),true);
  assert.equal(availablePage('ideas'),true);
  for (const html of [mobileNavigation(),sidebarNavigation()]) {
    assert.match(html,/data-nav="notes"[^>]+aria-current="page"/);
    assert.match(html,/data-nav="diary"/);
    assert.doesNotMatch(html,/data-nav="ideas"/);
  }
  assert.match(renderDailyNotes(),/data-notes-view="ideas"[^>]+data-nav="ideas"/);
  const item={id:'idea',date,text:'仿真想法\n优先级：★★★',status:'todo',todos:[{text:'仿真待办',kind:'future'}]};
  const html=renderIdeas({loaded:true,items:[item],open:new Set(),filter:'open'});
  assert.match(html,/data-notes-view="ideas" aria-pressed="true"/);
  assert.match(html,/data-notes-view="recordings"/);
  assert.match(html,/仿真待办/);
  assert.match(markedIdeaText(item.text,'landed',today),/优先级：★★★/);
});

test('日期待核、同日多篇、缺分和 0 分、查找高亮和转义',()=>{
  const items=[{id:'a',date,score:null,title:'<b>海风',body:'小岛 <img src=x>',snippet:'<script>小岛</script>'},
    {id:'b',date,score:0,title:'小岛',body:'第二篇'}];
  const search=diarySearch({query:'小岛'},{items});
  assert.match(search,/没打分/);
  assert.match(search,/0 分/);
  assert.match(search,/&lt;script&gt;<mark>小岛<\/mark>/);
  const pending=diaryMonths({today,year:'没日期'},{items:[{...items[0],date:null}]});
  assert.match(pending,/data-date="" data-id="a"/);
  const day=diaryDay({date,today},{entries:items,recordings:[{id:'x',transcript:'别重复',title:'一条录音'}],warnings:[]});
  assert.match(day,/小岛 &lt;img src=x&gt;/);
  assert.match(day,/第二篇/);
  assert.doesNotMatch(day,/别重复|<img/);
  const months=diaryMonths({today,year:'2026',month:'2026-12'},{items,months:[{month:'2026-12',count:2}]});
  assert.match(months,/2 篇 · 平均 0.0 分/);
});

test('只按已核实的目录编号合卡，按来源、类型和日期分组',()=>{
  const live={id:'website',business_day:date,mode:'diary',source:'web',drive_path:'好多鱼录音/甲',audio_store:'drive',
    archive_id:'archive',status:'done',drive_state:'done'};
  const old={id:'archive',source:'haoduoyu',date,category:'01-语音速记',drive_path:live.drive_path,audio:[]};
  const rows=[archiveCard(old),archiveCard({...old,id:'other',drive_path:'得到大脑备份/甲',source:'dedao',category:'02-课堂录音'})];
  const days=[{day:date,items:[live]}];
  assert.equal(combineRecordings([live],rows).length,2);
  assert.equal(recordingGroups(days,rows,'dedao','long')[0].items[0].id,'archive:other');
  assert.deepEqual(recordingGroups(days,rows,'dedao','diary'),[]);
  const combined=recordingGroups(days,rows,'haoduoyu','diary')[0].items;
  assert.equal(combined[0].archive_id,'archive');
  assert.equal(recentCards([],combined,today)[0].recordings,1);
  assert.equal(recentCards([{date},{date}],combined,today).length,2);
  assert.equal(recordingMessage('正在转文字 4 段'),'正在转文字');
});

const detail={id:'site',audio_store:'drive',mode:'diary',source:'app',archive_id:'test',drive_state:'done',duration_ms:23000,transcript:'原文保留',status:'done',segments:[
  {seq:1,start_ms:0,duration_ms:5000},{seq:2,start_ms:5000,duration_ms:7000},{seq:3,start_ms:12000,duration_ms:11000}]};
const prefix='/api/v1/drive-archive/recordings/test/audio/';
const files=[1,2,3].map(n=>({name:'音频-0'+n+'.m4a',url:prefix+'11111111-1111-4111-9111-11111111111'+n}));
const voiceFolder={id:'test',source:'haoduoyu',category:'01-语音速记'};
const playable=audio=>withAudio(detail,{...voiceFolder,audio});
const dayWith=(...recordings)=>diaryDay({date,today},{entries:[],recordings,warnings:[]});

test('同条目已核准的地址重排后仍指向原声，网站临时库和 R2 旧地址仍有效',()=>{
  const row=playable(files);
  const url=audioSource(row,row.segments[1]);
  assert.equal(url,files[1].url);
  assert.equal(row.segments[1].start_ms,5000);
  assert.equal(row.segments[1].extension,'.m4a');
  const reordered=playable([files[1],files[0],files[2]]);
  assert.equal(audioSource(reordered,reordered.segments[0]),url);
  assert.equal(reordered.segments[1].start_ms,7000);
  assert.equal(transcriptMs(reordered,6000),1000);
  assert.equal(audioSource(detail,detail.segments[0]),'');
  for (const audio_store of ['buffer','r2']) {
    const recent={...detail,audio_store};
    assert.equal(audioSource(recent,recent.segments[0]),'/api/v1/recordings/site/segments/1/audio');
    assert.match(dayWith(recent),/data-dj="play"/);
    // 离线功能转发时，没有 crossorigin 的音频请求会丢掉 Range，分块播放就打不开。
    assert.match(dayWith(recent),/<audio crossorigin="anonymous"/);
  }
});

test('空、已撤回或无效的链接保留文字，列表和日记不出现播放入口、整条时长或同步提示',()=>{
  const good=files[0].url;
  for (const audio of [null,[],[null],[{}],[{url:prefix+'0'}],[files[0],files[0]],
    [{url:'https://invalid.example'+good}],[{url:good+'?x=1'}],[{url:good.replace('/test/','/other/')}]]){
    const card=archiveCard({id:'test',duration_ms:23000,audio});
    assert.equal(card.status_label,'暂无原声');
    assert.equal(card.duration_ms,null);
    const row=playable(audio);
    assert.equal(canPlay(row),false);
    assert.equal(audioPosition(row,0),null);
    assert.deepEqual(row.segments,[]);
    assert.equal(row.duration_ms,null);
    const html=dayWith(row);
    assert.match(html,/原文保留/);
    assert.match(html,/暂无原声/);
    assert.doesNotMatch(html,/点一下就能听|播放 |同步|data-dj="play"|<audio|0:23/);
  }
  const mixed=dayWith(playable([]),playable([files[1]]));
  assert.equal(mixed.match(/data-dj="play"/g).length,1);
  assert.match(mixed,/data-dj="play" data-index="1"/);
  assert.doesNotMatch(mixed,/点一下就能听/);
});

test('缺首段或中段时按可播时间跳转，原文时间落在空缺里不能跳，原始序号和时长不变',()=>{
  const tail=playable(files.slice(1));
  assert.equal(tail.duration_ms,18000);
  assert.deepEqual(tail.segments.map(p=>p.start_ms),[0,7000]);
  assert.equal(transcriptMs(tail,4999),null);
  assert.equal(transcriptMs(tail,5000),0);
  assert.deepEqual(audioPosition(tail,7500),{index:1,offset:0.5});
  assert.equal(audioSource(tail,tail.segments[0]),files[1].url);
  const gap=playable([files[0],files[2]]);
  assert.equal(gap.duration_ms,16000);
  assert.deepEqual(gap.segments.map(p=>p.start_ms),[0,5000]);
  assert.equal(transcriptMs(gap,5000),null);
  assert.equal(transcriptMs(gap,11999),null);
  assert.equal(transcriptMs(gap,12000),5000);
  assert.equal(transcriptMs(gap,23000),null);
  assert.deepEqual(audioPosition(gap,8000),{index:1,offset:3});
  assert.deepEqual(audioPosition(gap,99999),{index:1,offset:11});
  assert.match(dayWith(gap),/<em>0:16<\/em>/);
  assert.equal(playable([files[2]]).duration_ms,11000);
  assert.equal(playable([files[0],{},files[2]]).duration_ms,16000);
  assert.equal(playable([files[0],{...files[2],name:'音频-1.m4a'}]).duration_ms,null);
  assert.deepEqual(detail.segments.map(p=>p.start_ms),[0,5000,12000]);
});

test('只有归档总时长时先顺播，单文件、多文件都等可播时长实测后再定位',()=>{
  for (const audio of [[files[2]],[files[0],files[2]]]) {
    const row={id:'test',source:'dedao',duration_ms:23000,audio};
    const item=withAudio(archiveCard(row),row);
    assert.equal(item.duration_ms,null);
    assert.equal(item.unknownTiming,true);
    assert.deepEqual(audioPosition(item,0),{index:0,offset:0});
    learnDuration(item,item.segments[0],Infinity);
    assert.equal(item.duration_ms,null);
    learnDuration(item,item.segments[0],5);
    if (audio.length===2) {
      assert.equal(item.duration_ms,null);
      learnDuration(item,item.segments[1],11);
      assert.deepEqual(audioPosition(item,8000),{index:1,offset:3});
    }
    assert.equal(item.unknownTiming,false);
    assert.equal(item.duration_ms,audio.length===2?16000:5000);
    assert.equal(transcriptMs(item,0),null);
  }
});

test('还没进 Drive 的当天录音和打字也能查，归档后不多放一篇',()=>{
  const data={input:{text:'在海边走了一圈'},entries:[],recordings:[{transcript:'看见小船'}],title:{title:'散步'}};
  assert.equal(todayHit(data,today,'小船').date,today);
  assert.equal(todayHit(data,today,'海边').title,'散步');
  assert.match(todayHit(data,today,'散步').snippet,/海边/);
  assert.equal(todayHit(data,today,'下雨'),null);
  assert.equal(todayHit({...data,entries:[{date:today}]},today,'小船'),null);
});

const shared={drive_path:'好多鱼录音/合成',title:'同名'};
const right={...detail,...shared,business_day:date};
const folder={...voiceFolder,...shared,date,audio:files};
// 只数真正发出去的请求。没准备的地址直接报错，免得漏看多余的查询。
function serve(t,answers) {
  const before=globalThis.fetch,seen=[];
  t.after(()=>{globalThis.fetch=before;});
  globalThis.fetch=async url=>{
    const path=decodeURIComponent(String(url)).replace('/api/v1','');
    seen.push(path);
    const key=Object.keys(answers).find(name=>path===name||name.endsWith('?')&&path.startsWith(name));
    assert.ok(key,'没想到会请求 '+path);
    const value=answers[key];
    return value==null?Response.json({error:{code:'NOT_FOUND',message:'没有'}},{status:404}):Response.json({data:value});
  };
  return seen;
}

test('同名同路径不代表同一条，换序、移动目录、旧缓存都不借声或吞归档',async()=>{
  const old={...right,id:'other',archive_id:undefined,archiveId:'test',archiveAudio:folder,driveAudio:true,
    segments:[{seq:1,url:files[0].url}]};
  const archive=[archiveCard(folder),archiveCard({...folder,id:'different'})];
  for(const rows of [[old,right],[right,old]])for(const catalog of [archive,archive.slice().reverse()]) {
    const together=combineRecordings(rows,catalog);
    assert.equal(together.length,3);
    assert.equal(together.find(row=>row.id===right.id).archive_id,'test');
    const wrong=together.find(row=>row.id===old.id);
    assert.equal(wrong.archive_id,undefined);
    assert.equal(wrong.archiveAudio,undefined);
    assert.equal(canPlay(wrong),false);
    assert.equal(canPlay(await resolveRecordingAudio(old,{},wrong)),false);
    assert.equal(together.at(-1).id,'archive:different');
  }
  assert.equal(combineRecordings([old],archive).length,3,'旧服务没给编号时两边分开');
  assert.equal(combineRecordings([],[...archive]).length,2);
  assert.equal(combineRecordings([right],[archiveCard({...folder,drive_path:'移动后'})]).length,1);
  // 两条抢同一目录、目录重复、来源或类型对不上，都分开放。
  for(const [live,folders] of [
    [[right,{...right,id:'other'}],archive],[[right,right],archive],[[right],[archive[0],archive[0]]],
    [[right],[archiveCard({...folder,source:'dedao'})]],[[right],[archiveCard({...folder,category:'02-长录音'})]]
  ]) {
    const separate=combineRecordings(live,folders);
    assert.equal(separate.length,live.length+folders.length);
    assert.equal(separate[0].archive_id,undefined);
  }
});

test('原声只认网站这次回执里的编号，列表还没更新不影响，前后冲突或回执缺项就不放',async()=>{
  const folders=new Map([['test',folder]]);
  const heard=async(now,before)=>canPlay(await resolveRecordingAudio(now,{},before,folders));
  for(const before of [right,undefined,{...right,archive_id:undefined},{...right,audio_store:'buffer',drive_state:'pending'}])
    assert.equal(await heard(right,before),true);
  assert.equal(await heard(right,{...right,archive_id:'another'}),false);
  for(const change of [{archive_id:null},{archive_id:'../test'},{source:null},{mode:'long'},{deleted_at:1},
    {drive_state:'pending'},{status:'failed'},{localOnly:true},{mode:'note'}])
    assert.equal(await heard({...right,...change},right),false,JSON.stringify(change));
  // 编号对，但拿到的目录不是它、换了来源或类型，也不放。
  for(const change of [{id:'different'},{source:'dedao'},{category:'02-长录音'},{kind:'diary'}]) {
    const other=new Map([['test',{...folder,...change}]]);
    assert.equal(canPlay(await resolveRecordingAudio(right,{},right,other)),false,JSON.stringify(change));
  }
});

test('桌面端随手记还没点确认时，归档里的原声照样能先回听',async()=>{
  const note={...right,mode:'note',source:'desktop',status:'failed',confirmation:'save-note'};
  const [card,...rest]=combineRecordings([note],[archiveCard(folder)]);
  assert.equal(rest.length,0);
  assert.equal(card.archive_id,'test');
  assert.equal(canPlay(await resolveRecordingAudio(note,{},card,new Map([['test',folder]]))),true);
});

test('翻页时目录刚好变动，同一编号只留一张，不影响和网站录音合在一起',async t=>{
  const {drive_path,...row}={...folder,audio:[]};
  const seen=serve(t,{'/drive-archive/recordings?offset=0&limit=100':{items:[row],next:100},
    '/drive-archive/recordings?offset=100&limit=100':{items:[{...row,audio:files},{...row,id:'next'}],next:null}});
  const rows=await archiveRows({});
  assert.deepEqual(rows.map(item=>item.archiveId),['test','next']);
  assert.equal(rows[0].audio.length,3,'留最后读到的');
  assert.equal(seen.length,2);
  assert.equal(combineRecordings([right],rows).length,2);
});

test('日记页：当天目录已有的不重复查，改过日期的只补查那一条，也不在原来那天多冒一张卡',async t=>{
  const moved={...right,id:'moved',archive_id:'elsewhere',business_day:date,title:'补记'};
  const home='2026-12-10',away={...folder,id:'elsewhere',date:home,
    audio:files.map(file=>({...file,url:file.url.replace('/test/','/elsewhere/')}))};
  const seen=serve(t,{
    '/drive-archive/diaries?':{items:[],next:null},'/note-entries?':{entries:[]},
    '/recordings?':{days:[{day:date,items:[right,moved]}]},
    ['/drive-archive/recordings?date='+date+'&category=01-语音速记&offset=0&limit=100']:{items:[folder],next:null},
    ['/drive-archive/recordings?date='+home+'&category=01-语音速记&offset=0&limit=100']:{items:[away],next:null},
    '/recordings/site':right,'/recordings/moved':moved,'/drive-archive/recordings/elsewhere':away,
  });
  const {signal}=new AbortController();
  const day=await dayData({date,today},signal);
  assert.deepEqual(day.recordings.map(row=>[row.id,canPlay(row)]),[['site',true],['moved',true]]);
  assert.match(audioSource(day.recordings[1],day.recordings[1].segments[0]),/\/elsewhere\/audio\//);
  assert.deepEqual(seen.filter(path=>/^\/drive-archive\/recordings\/\w/.test(path)),['/drive-archive/recordings/elsewhere']);
  assert.deepEqual(day.warnings,[]);
  assert.deepEqual((await dayData({date:home,today},signal)).recordings,[]);
});
