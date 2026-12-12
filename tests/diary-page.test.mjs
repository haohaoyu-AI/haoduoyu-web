import test from 'node:test';
import assert from 'node:assert/strict';
import {state} from '../web/core/state.mjs';
import {availablePage} from '../web/core/router.mjs';
import {mobileNavigation,sidebarNavigation} from '../web/ui/workbench.mjs';
import {markedIdeaText,renderIdeas} from '../web/pages/ideas.mjs';
import {renderDailyNotes} from '../web/pages/daily-notes.mjs';
import {diaryMonths,diaryDay,diarySearch} from '../web/pages/diary.mjs';
import {recentCards,todayHit,reviewDiaryVoice} from '../web/diary-data.mjs';
import {archiveCard,audioSource,combineRecordings,recordingGroups,recordingMessage,withAudio} from '../web/drive-recordings.mjs';

const today='2026-12-12',date='2026-12-11';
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

test('目录跨来源去重，保留同名不同路径，网站近期未归档的录音仍能打开',()=>{
  const live={id:'website',business_day:date,mode:'diary',drive_path:'好多鱼录音/甲',audio_store:'drive'};
  const old={id:'archive',source:'haoduoyu',date,category:'01-语音速记',drive_path:live.drive_path,audio:[]};
  const rows=[archiveCard(old),archiveCard({...old,id:'other',drive_path:'得到大脑备份/甲',source:'dedao',category:'02-课堂录音'})];
  const days=[{day:date,items:[live]}];
  assert.equal(combineRecordings([live],rows).length,2);
  assert.equal(recordingGroups(days,rows,'dedao','long')[0].items[0].id,'archive:other');
  assert.deepEqual(recordingGroups(days,rows,'dedao','diary'),[]);
  const combined=recordingGroups(days,rows,'haoduoyu','diary')[0].items;
  assert.equal(combined[0].archiveId,'archive');
  assert.equal(recentCards([],combined,today)[0].recordings,1);
  assert.equal(recentCards([{date},{date}],combined,today).length,2);
  assert.equal(recordingMessage('正在转文字 4 段'),'正在转文字');
});

test('只允许当前条目的同站归档地址，按原时间连续回听，不回退到已移走的地址',()=>{
  const detail={id:'site',audio_store:'drive',segments:[{seq:1,start_ms:0},{seq:2,start_ms:5000}]};
  const audio=[0,1].map(n=>({name:'音频.m4a',url:'/api/v1/drive-archive/recordings/test/audio/'+n}));
  const row=withAudio(detail,{id:'test',audio});
  assert.equal(audioSource(row,row.segments[1]),audio[1].url);
  assert.equal(row.segments[1].start_ms,5000);
  assert.equal(row.segments[1].extension,'.m4a');
  assert.equal(audioSource(detail,detail.segments[0]),'');
  assert.equal(withAudio(detail,{id:'test',audio:[{url:'https://invalid.example'}]}),detail);
  assert.equal(audioSource({...detail,audio_store:'buffer'},detail.segments[0]),'/api/v1/recordings/site/segments/1/audio');
});

test('还没进 Drive 的当天录音和打字也能查，归档后不多放一篇',()=>{
  const data={input:{text:'在海边走了一圈'},entries:[],recordings:[{transcript:'看见小船'}],title:{title:'散步'}};
  assert.equal(todayHit(data,today,'小船').date,today);
  assert.equal(todayHit(data,today,'海边').title,'散步');
  assert.match(todayHit(data,today,'散步').snippet,/海边/);
  assert.equal(todayHit(data,today,'下雨'),null);
  assert.equal(todayHit({...data,entries:[{date:today}]},today,'小船'),null);
});
