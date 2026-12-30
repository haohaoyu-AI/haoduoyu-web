import test from 'node:test';
import assert from 'node:assert/strict';
import {state} from '../web/core/state.mjs';
import {availablePage} from '../web/core/router.mjs';
import {mobileNavigation,sidebarNavigation} from '../web/ui/workbench.mjs';
import {markedIdeaText,renderIdeas} from '../web/pages/ideas.mjs';
import {renderDailyNotes} from '../web/pages/daily-notes.mjs';
import {dayLineRow,dayRest,diaryList,diaryDay,diarySearch,daySegments,metaLine,orderButton,pickerSheet} from '../web/pages/diary.mjs';
import {diaryText,readingBody} from '../web/diary-text.mjs';
import {dayData,otherDays,todayHit,reviewDiaryVoice} from '../web/diary-data.mjs';
import {archiveCard,archiveRows,audioPosition,audioSource,canPlay,combineRecordings,learnDuration,
  recordingGroups,recordingMessage,resolveRecordingAudio,transcriptMs,withAudio} from '../web/drive-recordings.mjs';
import {slideHold} from '../web/diary-controller.mjs';
import {readFileSync} from 'node:fs';

const today='2026-12-12',date='2026-12-11';
test('没内容的一天只说一句，今天也不放打字框；前一天、后一天还在',()=>{
  const empty={entries:[],recordings:[],warnings:[]};
  const old=diaryDay({date,today},empty);
  assert.match(old,/这天还没有日记/);
  assert.match(old,new RegExp('data-date="2026-12-10" aria-label="前一天"'));
  const now=diaryDay({date:today,today},empty);
  assert.match(now,/今天还没录/);
  assert.match(now,/aria-label="后一天" disabled/);
  for (const html of [old,now]) assert.doesNotMatch(html,/textarea|打字|data-dj="type"|data-dj="edit"|碎碎念/);
  assert.doesNotMatch(now,/data-dj="voice"/,'日记页不再单独开录');
  assert.doesNotMatch(old,/data-dj="voice"/);
});

test('正文还在路上、断网没存过、先找到一部分，都说得清楚，不留空白也不说没有',()=>{
  const row={id:'simulated',date,title:'仿真',score:5},data={entries:[row],recordings:[],warnings:[]};
  assert.match(diaryDay({date,today},{...data,entries:[{...row,waiting:true}]}),/正在读正文…/);
  assert.match(diaryDay({date,today},{...data,entries:[{...row,body:'',missing:true}]}),/还没存到手机里，连上网再看/);
  const blank={entries:[],recordings:[],warnings:[],pending:true};
  assert.match(diaryDay({date,today},blank),/正在看这天有没有内容/);
  assert.doesNotMatch(diaryDay({date,today},blank),/这天还没有日记/);
  assert.match(diaryDay({date:today,today},blank),/正在看今天写过的内容/);
  const list={month:'2026-12',items:[{...row,waiting:true}],next:null};
  assert.match(diaryList({today},list),/仿真[\s\S]*正在读…/);
  const found=partial=>diarySearch({query:'仿真'},{items:[{...row,match_field:'title'}],next:null,partial});
  assert.match(found('loading'),/先找到 1 篇[\s\S]*正在找其余的/);
  assert.match(found('offline'),/手机里找到 1 篇[\s\S]*没找全/);
  assert.match(found(''),/找到 1 篇<\/b><small>2026 年<\/small><\/div>/,'顺序不再写成字，只有一篇时也不放排序按钮');
  const two=[{...row,match_field:'title'},{...row,id:'x2',date:'2016-01-02',match_field:'title'}];
  const sorted=order=>diarySearch({query:'仿真',order},{items:two,next:null,partial:''});
  assert.match(sorted('desc'),/2016—2026 年[\s\S]*class="icon-btn sort-btn" data-order="desc"[^>]*aria-label="新的在上，点一下换成旧的在上"[^>]*data-dj="order"/);
  assert.match(sorted('asc'),/data-order="asc"[^>]*aria-label="旧的在上/);
  assert.doesNotMatch(diarySearch({query:'仿真'},{items:two,next:null,partial:'',sortable:false}),/data-dj="order"/,'网站的没翻完时不放');
  assert.match(orderButton('asc',2),/data-order="asc"[^>]*data-dj="order"/);
  assert.equal(orderButton('asc',1),'');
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
  assert.doesNotMatch(html,/drive\.google\.com/,'原文链接收进「⋯」');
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
  const pending=diaryList({today},{month:'none',items:[{...items[0],date:null}]});
  assert.match(pending,/data-date="" data-id="a"/);
  const day=diaryDay({date,today},{entries:items,recordings:[{id:'x',transcript:'别重复',title:'一条录音'}],warnings:[]});
  assert.match(day,/小岛 &lt;img src=x&gt;/);
  assert.match(day,/第二篇/);
  assert.doesNotMatch(day,/别重复|<img/);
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
  const data={input:{text:'在海边走了一圈'},entries:[],recordings:[{transcript:'看见小船'}],meta:{title:'散步',score:null}};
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
    ['/drive-archive/recordings?date='+date+'&category=01-语音速记&text=1&offset=0&limit=100']:{items:[folder],next:null},
    ['/drive-archive/recordings?date='+home+'&category=01-语音速记&text=1&offset=0&limit=100']:{items:[away],next:null},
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

// 2026-12-16 日记页照得到大脑的排版思路重排：按时间分段、标题分数一行、底部选年月。
test('正文按时间分段：时间小字在上，标签和录音标记收进「⋯」，时间后面接着正文的不拆，一个字不少',async()=>{
  const {diarySegments,diaryPreview,timeHead,voiceTime}=await import('../web/diary-segments.mjs');
  const body='---\na: 1\n---\n# 仿真\n\n## 日记\n\n**06:00**\n<!-- diary-source {"id":"x"} -->\n\n- 凌晨醒了。\n\n'+
    '**🎙 日记录音 · 12月15日 18:07**\n\n- 听了一门课。\n\n18:07-19:41\n第三段\n\n03:11 #生活 #工作\n- 四\n\n![海](https://example.com/a.jpg)\n\n10:30的会很长。';
  const parts=diarySegments(body,'仿真');
  // 程序加的「## 日记」不占正文，记进下一段（06:00）的「⋯」。
  assert.deepEqual(parts.map(p=>p.time),['06:00','18:07','18:07–19:41','03:11']);
  assert.deepEqual(parts[0].meta,['日记']);
  assert.deepEqual(parts[1].meta,['🎙 日记录音']);
  assert.deepEqual(parts[3].meta,['#生活','#工作']);
  assert.deepEqual(parts[3].blocks,[{text:'四'},{image:'https://example.com/a.jpg',alt:'海'},{text:'10:30的会很长。'}]);
  assert.equal(timeHead('10:30的会很长。'),null);
  assert.equal(timeHead('9:05').time,'09:05');
  // 没有时间的旧日记整篇一段；只认 https 和本站的图，别的照原样当文字。
  assert.deepEqual(diarySegments('第一段\n\n第二段\n![x](javascript:alert(1))').map(p=>p.blocks.length),[2]);
  assert.equal(diaryPreview(body,'仿真'),'凌晨醒了。 听了一门课。 第三段 四 10:30的会很长。');
  assert.equal(voiceTime({started_at:Date.parse('2026-12-15T10:07:00Z'),duration_ms:94*60000}),'18:07–19:41');
  assert.equal(voiceTime({started_at:Date.parse('2026-12-15T10:07:00Z'),duration_ms:60000}),'18:07');
  const html=diaryDay({date,today},{entries:[{id:'e',date,title:'仿真',body}],recordings:[],warnings:[]});
  assert.match(html,/<time>06:00<\/time>/);
  assert.match(html,/<img src="https:\/\/example.com\/a.jpg" alt="海" loading="lazy"/);
  assert.doesNotMatch(html,/#生活|🎙|diary-source/,'标签、来源不在正文里');
  assert.equal(html.match(/data-dj="seg"/g).length,3,'只有带小标题、标签、来源的那三段有「⋯」');
  assert.doesNotMatch(html,/<h3>日记<\/h3>/);
  // 本人写的分节标题照常显示；程序加的「网站当天碎碎念汇总」收进「⋯」。
  // 程序小标题下面的第一段文字跟它的「⋯」在一起，不跟到前面的 07:00，也不让标签落到 08:00。
  const mixed=diarySegments('## 网站当天碎碎念汇总\n\n07:00\n正文\n\n## 网站当天碎碎念汇总\n\n普通段落\n\n08:00\n下一段');
  assert.deepEqual(mixed.map(p=>[p.time,p.meta,p.blocks.map(b=>b.text)]),
    [['07:00',['网站当天碎碎念汇总'],['正文']],['',['网站当天碎碎念汇总'],['普通段落']],['08:00',[],['下一段']]]);
  const own=diarySegments('## 早上\n\n跑步\n\n## 网站当天碎碎念汇总\n\n- 一条');
  assert.deepEqual(own.map(p=>[p.meta,p.blocks]),[[[],[{heading:'早上'},{text:'跑步'}]],[['网站当天碎碎念汇总'],[{text:'一条'}]]]);
});

test('旧录音的原声放在对应那段旁边：自己那段、时间对得上的那段、都没有就放第一段',()=>{
  const at=Date.parse('2026-12-11T10:07:00Z');
  const card=archiveCard({id:'test',source:'haoduoyu',category:'01-语音速记',date,title:'旧录音',audio:files});
  const archived=withAudio(card,{...card,id:'test'});
  assert.ok(canPlay(archived));
  const body='**18:07**\n\n- 写进日记的那段。\n\n**21:00**\n\n- 晚上。';
  const written=daySegments({entries:[{id:'e',date,title:'',body:body+'原文保留'}],recordings:[{...playable(files),started_at:at}],input:null},false)
    .flatMap(p=>p.segments);
  assert.deepEqual(written.map(s=>[s.time,s.plays||[]]),[['18:07',[0]],['21:00',[]]],'已经写进日记的录音不再单列，原声挂在同一时间那段');
  const flat=daySegments({entries:[{id:'e',date,title:'',body:'没有时间的旧日记。'}],recordings:[archived],input:null},false).flatMap(p=>p.segments);
  assert.deepEqual(flat[0].plays,[0],'没时间可对就放在第一段');
  const timed=daySegments({entries:[{id:'e',date,title:'',body}],recordings:[{...archived,title:'晚上 21:00'}],input:null},false).flatMap(p=>p.segments);
  assert.deepEqual(timed.find(s=>s.time==='21:00').plays,[0],'标题里的时间对得上就放那段');
  const own=daySegments({entries:[],recordings:[{...playable(files),started_at:at}],input:null},false).flatMap(p=>p.segments);
  assert.deepEqual([own[0].time,own[0].plays,own[0].meta[0]],['18:07',[0],'录音 · 手机 App']);
  const html=diaryDay({date,today},{entries:[{id:'e',date,title:'',body:'没有时间的旧日记。'}],recordings:[archived],warnings:[]});
  assert.match(html,/class="dj-play" data-dj="play" data-index="0"/);
});

// 2026-12-17 独审建议：打分滑块只跟按住它的那根手指（或鼠标左键），按 pointerId 配对松手和取消。
test('打分滑块只跟按住它的那根手指：第二根手指先抬起、取消都不算；同一根手指竖着滑被取消就不存；跨零点松手存在滑块那天',()=>{
  const hold=slideHold(),range={date},other={date:today};
  const press=(pointerId,more={})=>({pointerId,isPrimary:pointerId===1,button:0,...more});
  hold.down(press(1),range);
  assert.equal(hold.range,range);
  hold.down(press(2),other);
  assert.equal(hold.range,range,'第二根手指按上来：还是第一根手指按着的那根');
  assert.equal(hold.end(press(2)),null,'第二根手指先抬起：不算松手、不存');
  assert.equal(hold.range,range,'第一根手指还按着');
  assert.equal(hold.end(press(1)),range,'按住它的那根手指松开：交回这根滑块去存');
  assert.equal(hold.range,null);
  hold.down(press(1),range);
  assert.equal(hold.end(press(2)),null,'别的手指被取消：不算');
  assert.equal(hold.end(press(1)),range,'同一根手指被取消（竖着滑去翻页）：配上了');
  hold.down(press(1,{button:2,pointerType:'mouse'}),range);
  assert.equal(hold.range,null,'鼠标右键不算');
  hold.down(press(1),null);
  assert.equal(hold.range,null,'没按在滑块上不算');
  const source=readFileSync(new URL('../web/diary-controller.mjs',import.meta.url),'utf8');
  assert.match(source,/addEventListener\('pointercancel',event => \{\s*if \(!hold\.end\(event\)\) return;[^}]*?view\.html = null;\s*if \(active\(view\)\) redraw\(view\);\s*\}/,
    '取消：不存，只把显示换回已经存好的分');
  assert.match(source,/const date = range\.dataset\.date, value = Number\(range\.value\);[\s\S]*?if \(step === 'done'\) view\.pressed = false;[^}]*void saveScore\(date,value\);/,
    '松手存的是滑块自己那天（零点前打开的，过了零点松手还算那天）');
  assert.match(source,/if \(view\.titling \|\| view\.scoring \|\| playing\(view\)\) \{ view\.rollLater = true; return true; \}/,'滑块开着时先不换日，收起再换');
});

test('标题和分数一行：空着是淡色「起个标题」「打分」，点开分数是一根 1–10 的拖动条；不能改的人看不到这些按钮',()=>{
  const blank={title:'',score:null,canTitle:true,canScore:true};
  const empty=metaLine(date,blank,{});
  assert.match(empty,/dj-ttl is-empty" data-dj="title"[^>]*>\s*起个标题/);
  assert.match(empty,/dj-pts is-empty" data-dj="score"[^>]*>打分/);
  assert.doesNotMatch(empty,/dj-range/,'没点开不出拖动条');
  const open=metaLine(date,{...blank,score:7},{scoring:date});
  assert.doesNotMatch(open,/data-dj="setscore"|dj-scores/,'不再是一排数字');
  assert.match(open,/<div class="dj-slide"><input class="dj-range" type="range" min="1" max="10" step="1"\s+value="7" data-date="2026-12-11" aria-label="打分" aria-valuetext="7 分">/);
  assert.equal(open.match(/dj-range/g).length,1);
  const fresh=metaLine(date,blank,{scoring:date});
  assert.match(fresh,/<div class="dj-slide is-unscored"><input class="dj-range"[^>]*value="5"[^>]*aria-valuetext="没打分"/,'没打分时停在 5、淡一点');
  assert.doesNotMatch(metaLine(date,{...blank,canScore:false,score:7},{scoring:date}),/dj-range/,'不能打分的人没有拖动条');
  assert.match(metaLine(date,{...blank,title:'海<边'},{titling:date}),/<input class="dj-title-in"[^>]*value="海&lt;边"/);
  const guest=metaLine(date,{title:'海边',score:8,canTitle:false,canScore:false},{});
  assert.doesNotMatch(guest,/data-dj=|起个标题|打分/);
  assert.match(guest,/海边[\s\S]*<b>8<\/b>分/);
  assert.match(metaLine(date,{...blank,scoreStatus:'别处改过这天的分，没存上，再点一次就重存'},{}),/role="status">别处改过/);
});

test('列表最上面固定一条「今天」，下面每天一条；底部选年月有「全部」「确认」和没日期',()=>{
  const meta={title:'',score:null,canTitle:true,canScore:true};
  const list=diaryList({today},{month:'2026-12',today:{date:today,meta,preview:'',waiting:false},
    items:[{id:'a',date,title:'海边',score:8,preview:'走了很久'}],next:null});
  assert.ok(list.indexOf('今天') < list.indexOf('海边'));
  assert.match(list,/今天还没录/);
  assert.match(list,/<b>11<\/b><small>周五<\/small>[\s\S]*海边[\s\S]*8 分[\s\S]*走了很久/);
  assert.doesNotMatch(list,/碎碎念|条/,'不显示今日碎碎念多少条');
  assert.match(diaryList({today},{month:'2026-12',items:[],next:null}),/这个月没有日记/);
  const all=diaryList({today},{month:'all',items:[{id:'a',date,title:'甲'},{id:'b',date:'2026-11-30',title:'乙'}],next:50});
  assert.match(all,/2026年12月[\s\S]*甲[\s\S]*2026年11月[\s\S]*乙[\s\S]*查看更多/);
  const sheet=pickerSheet({years:['2026','2025','2016'],year:'2026',month:'12',hasUndated:true});
  assert.match(sheet,/按时间查看/);
  assert.match(sheet,/data-dj="allmonths">全部/);
  assert.match(sheet,/data-dj="pickok">确认/);
  assert.match(sheet,/data-value="没日期"/);
  assert.match(sheet,/is-on" role="option" data-value="2026"/);
  assert.equal(sheet.match(/data-wheel="month"[\s\S]*/)[0].match(/dj-wheel-item/g).length,12);
});

// 2026-12-17 独审 #406 必改。
test('录音先到、正文后到：还没读到正文的篇先不比，不报错；正文回来再判要不要单独显示',()=>{
  const voice={id:'v1',status:'done',transcript:'在海边走了很久',started_at:Date.parse('2026-12-11T10:00:00Z'),audio_store:'drive'};
  const waiting=daySegments({entries:[{id:'e',date,title:'仿真',waiting:true}],recordings:[voice]},false);
  assert.ok(waiting.flatMap(p=>p.segments).some(seg=>seg.voice===0),'正文还没来，录音那段先放着');
  const arrived=daySegments({entries:[{id:'e',date,title:'仿真',body:'在海边走了很久'}],recordings:[voice]},false);
  assert.ok(!arrived.flatMap(p=>p.segments).some(seg=>seg.voice===0),'正文里已经有了，不再重复');
});

test('今天那行分三种：正在转写、只有原声、确实还没录；没存上的分和标题标「待存」',()=>{
  const meta={title:'',score:null,canTitle:true,canScore:true};
  const row=line=>diaryList({today},{month:'2026-12',today:{date:today,meta,preview:'',line},items:[],next:null});
  assert.match(row('正在转文字…'),/正在转文字…/);
  assert.match(row('只有原声'),/只有原声/);
  assert.match(row('今天还没录'),/今天还没录/);
  const wait=metaLine(date,{...meta,score:4,waitScore:9,title:'海边',waitTitle:'看海'},{});
  assert.match(wait,/<b>4<\/b>分<i class="dj-wait-save">待存<\/i>/);
  assert.match(wait,/海边<i class="dj-wait-save">待存<\/i>/);
  assert.match(wait,/^<div class="dj-metabox" data-meta="2026-12-11">/,'外面包一层，放录音时只换这一块');
  const list=diaryList({today},{month:'2026-12',items:[{id:'',date,title:'海边',score:4,preview:'走了很久',wait:true}],next:null});
  assert.match(list,/海边<\/b><i class="dj-wait-save">待存/);
});

test('别的日子录过、还没归档成日记的，一天一行补进列表；没日期的单篇详情也写篇名；只起了标题的今天也搜得到',()=>{
  // 列表接口给的是 preview（详情才有 transcript），两样都认；正在转的单独标出来。
  const live=[{business_day:'2026-12-11',preview:'  昨晚 说的 '},{business_day:'2026-12-11',transcript:'第二条'},
    {business_day:'2026-12-10'},{business_day:'2026-12-08',transcript:'详情里的字'},{business_day:'2026-12-07',status:'transcribing'},
    {business_day:today,transcript:'今天的'},{business_day:'2026-12-09',countOnly:true}];
  assert.deepEqual(otherDays(live,today),[{date:'2026-12-11',preview:'昨晚 说的',busy:false},{date:'2026-12-10',preview:'',busy:false},
    {date:'2026-12-08',preview:'详情里的字',busy:false},{date:'2026-12-07',preview:'',busy:true}]);
  const undated=diaryDay({date:'',today},{entries:[{id:'u',title:'旧本子',body:'写的字'}],recordings:[],warnings:[]});
  assert.match(undated,/<h2 class="dj-etitle">旧本子<\/h2>/);
  const hit=todayHit({entries:[],recordings:[],input:null,meta:{title:'看海',score:7}},today,'看海');
  assert.deepEqual([hit.date,hit.title,hit.score],[today,'看海',7]);
  assert.equal(todayHit({entries:[],recordings:[],input:null,meta:{title:''}},today,'看海'),null);
});

test('心灵交流只在有条目时独立一块，网页只读；按纯文本显示',()=>{
  const view={date,today}, empty={entries:[],recordings:[],warnings:[]};
  for (const state of [{}, {heart:[]}, {pending:true}, {heartUnavailable:true}]) {
    const day=diaryDay(view,{...empty,...state});
    assert.doesNotMatch(day,/dj-heart|data-block="heart"/);
    if (state.heartUnavailable) assert.match(day,/data-dj="heart-retry"/);
  }
  assert.doesNotMatch(diaryDay(view,{...empty,heart:[{title:'',text:'合成内容'}]}),/heart-add|添加心灵交流/,'助理写入，网页不放添加按钮');
  const body='<img src=x>\n合成内容';
  const html=diaryDay(view,{...empty,heart:[{title:'<标题>',text:body},{title:'',text:'第二条'}]});
  assert.match(html,/<details class="dj-block" data-block="heart" open><summary><h2>心灵交流<\/h2><\/summary>/);
  assert.match(html,/&lt;标题&gt;[\s\S]+&lt;img src=x&gt;\n合成内容[\s\S]+第二条/);
  assert.equal(html.split('class="dj-heart-entry"').length-1,2);
  assert.doesNotMatch(html,/<img|这天还没有日记/);
});

test('仅隐藏正文末尾的机器来源，保留原文、正文中的引用及普通分隔线',()=>{
  const text='游记\n\n来源：旅行笔记。', tail='\r\n---\r\n\r\n来源：得到 note_id 1234567890123456789、\r\n987654321；网站碎碎念 2025-09-01\r\n';
  assert.equal(readingBody(text+tail),text);
  assert.equal(readingBody(text+'\n---\n来源: 网站碎碎念 2025-09-01'),text);
  assert.equal(readingBody(text+'\n---\n来源：得到 note_id 1234'),text);
  for (const rest of ['\n---','\n---\n来源：朋友','\n来源：得到 note_id 1234',tail+'更多内容',tail+'\n---\n正文']) {
    assert.equal(readingBody(text+rest),text+rest);
  }
  const entry={id:'test',body:text+tail,title:'游记'};
  assert.doesNotMatch(JSON.stringify(daySegments({entries:[entry]},false)[0].segments),/note_id/);
  assert.equal(entry.body,text+tail);
});

test('历史月份及没日期不夹今天，当月和全部中保留今天',()=>{
  const render=month=>diaryList({today},{month,today:{date:today,meta:{}},items:[],next:null});
  for(const month of ['2025-09','none'])assert.doesNotMatch(render(month),/is-today/);
  for(const month of [today.slice(0,7),'all'])assert.equal(render(month).match(/is-today/g).length,1);
});

test('日记分块：一句话总结在最前，每块一条标题；只有正文的旧日记和正在读的不分块',()=>{
  const view={date,today,folded:new Set()};
  const body='# 仿真\n\n## 得到大脑当天语音速记原文\n\n**🎙 录音 · 07:50**\n\n合成录音。\n\n## 网站当天碎碎念汇总\n\n**10:00**\n\n- 合成碎碎念。';
  const day={entries:[{id:'e',date,title:'仿真',mark:'m',body}],recordings:[],warnings:[],heart:[{title:'',text:'合成交流'}],
    line:{date,text:'今天<b>很好</b>。',version:1,canWrite:true}};
  const html=diaryDay(view,day),order=['line','voice','notes','heart'].map(name=>html.indexOf(`data-block="${name}"`));
  assert.ok(order.every((at,i)=>at>(order[i-1]??0)),order.join());
  assert.equal(diaryDay({...view,folded:new Set(['notes'])},day),html,'收起哪块由页面画完再收，不进这里：不然收一块就整页重画，暂停着的录音会回到开头');
  assert.equal(html.match(/<details class="dj-block" data-block="\w+" open>/g).length,4);
  // 写好了只显示那句话：「重写」在右上角「⋯」里，正文里不放按钮。
  assert.match(html,/<p>今天&lt;b&gt;很好&lt;\/b&gt;。<\/p>/);assert.doesNotMatch(html,/line-write|重写/);
  const written=more=>diaryDay(view,{...day,line:{...day.line,...more}});
  assert.match(written({busy:true}),/很好[\s\S]*role="status">正在重写…</);assert.doesNotMatch(written({busy:true}),/line-write/);
  assert.match(written({error:'没写成，请再试一次'}),/很好[\s\S]*role="alert">没写成，请再试一次</);
  assert.match(dayLineRow(day.line).label,/^重写一句话总结.*请求一次 AI/);
  assert.match(dayLineRow({...day.line,canWrite:false}).note,/暂时不能重写/);
  for (const line of [null,undefined,{date,text:'',version:0,canWrite:true},{...day.line,busy:true}]) assert.equal(dayLineRow(line),null);
  // 没写过、又有内容：给一个按钮；没内容、读不到时整块不出现。
  assert.match(diaryDay(view,{...day,line:{date,text:'',version:0,canWrite:true}}),/data-dj="line-write">让 AI 写一句</);
  assert.match(diaryDay(view,{...day,line:{date,text:'',version:0,canWrite:true,busy:true}}),/data-dj="line-write" disabled>正在写…</);
  for (const line of [undefined,{date,text:'',version:0,canWrite:false}]) assert.doesNotMatch(diaryDay(view,{...day,line}),/data-block="line"/);
  // 一句话先到、录音还在路上：照样说「正在看」，不像是这天只有这一句。
  const early={entries:[],recordings:[],warnings:[],line:{date,text:'先到的一句。',version:1,canWrite:false}};
  assert.match(diaryDay(view,{...early,pending:true}),/先到的一句。[\s\S]*正在看这天有没有内容/);
  assert.doesNotMatch(diaryDay(view,early),/正在看|还没有日记/);
  // 只换标题、分数、一句话够不够：看其余部分变没变。一天两篇时，改标题会让同名那篇的小标题显出来，就不能只换那几处。
  const rest=more=>dayRest(view,{...day,...more}).join('\n'),two=[day.entries[0],{id:'f',date,title:'补充一篇',mark:'m',body:'第二篇的正文。'}];
  const named=title=>({title,canTitle:true,canScore:true,score:null});
  assert.equal(rest({meta:named('仿真')}),rest({meta:{...named('改过的标题'),score:8},line:null}),'只有一篇：标题、分数、一句话都不影响其余部分');
  assert.notEqual(rest({entries:two,meta:named('仿真')}),rest({entries:two,meta:named('改过的标题')}),'两篇：同名那篇的小标题要跟着变');
  assert.equal(rest({entries:two,meta:named('甲')}),rest({entries:two,meta:named('乙')}));
  const old={entries:[{id:'o',date,title:'旧日记',mark:'m',body:'只有正文的旧日记。'}],recordings:[],warnings:[]};
  assert.doesNotMatch(diaryDay(view,old),/dj-block/);
  const withCopy={...day,recordings:[{id:'r',title:'口述',mode:'diary',status:'done',transcript:'原转写还在。',
    recording_copy:{revision:2,summary:'助理写的总结',transcript:'助理改过的全文'}}]};
  const copyHtml=diaryDay(view,withCopy);
  assert.doesNotMatch(copyHtml,/助理稿|助理写的总结|助理改过的全文/);
  assert.match(copyHtml,/原转写还在/);
  assert.doesNotMatch(diaryDay(view,{...day,entries:[{id:'w',date,title:'',waiting:true}]}),/data-block="other"/);
});
