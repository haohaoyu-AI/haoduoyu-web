import test from 'node:test';
import assert from 'node:assert/strict';
import {diaryDay} from '../web/pages/diary.mjs';
import {renderVoiceSummary} from '../web/summary-markdown.mjs';
import {markdownSections,cleanSections} from '../shared/diary-voice.mjs';
import {parseSummary} from '../web/voice-summaries.mjs';

test('新旧总结共用加粗和五色标记，保留表格、任务、代码和换行',()=>{
  const md=['## 本周','**小结** [蓝:再读] [红：留意] [橙:提醒] [绿:完成] [紫:**专注**]','',
    '> 感受','', '- [x] 阅读','- [ ] 复盘','','甲|乙','---|---','~~昨天~~|明天','','~~~js','**示例**','~~~'].join('\n');
  assert.deepEqual(parseSummary(md),{markdown:md});
  const s=markdownSections(md);
  assert.deepEqual(cleanSections(s),s);
  const html=renderVoiceSummary(s);
  for(const token of ['<strong>小结</strong>','<h2>本周','<blockquote>','<table>','<del>昨天','type="checkbox"','<pre><code','**示例**'])
    assert.ok(html.includes(token),token);
  for(const color of ['red','orange','green','blue','purple'])assert.ok(html.includes('dj-tone-'+color));
  const old=[{title:'**标题**',points:['[绿:重点]和**加粗**','<span style="color: red">再看</span>']}];
  assert.deepEqual(parseSummary(JSON.stringify(old)),{sections:old});
  assert.match(renderVoiceSummary(old),/<strong>标题<\/strong>[\s\S]*dj-tone-green[\s\S]*<strong>加粗<\/strong>[\s\S]*dj-tone-red/);
  assert.throws(()=>parseSummary('多'.repeat(6001)));
});

test('不执行外来 HTML，不加载远程图片，外链只允许明确的网页地址',()=>{
  const html=renderVoiceSummary(markdownSections([
    '<script>hello</script>','','<img src="x">','','[未知](file:///x) ![图](https://example.org/image)',
    '[资料](https://example.org/a)','<span style="color:red;background:none">不放行</span>'].join('\n')));
  assert.doesNotMatch(html,/<script|<img|<span style|href="file:|<iframe/);
  assert.match(html,/rel="noopener noreferrer" href="https:\/\/example.org\/a"/);
  assert.equal(html.match(/href=/g).length,1);
});

test('多篇日记按天分区，菜单及播放仍指向原段号，无文字遗漏或重复',()=>{
  const text=(value,meta=[])=>({blocks:[{text:value}],meta});
  const voice=n=>({...text('原文'+n,['🎙 录音']),sum:[{title:'整理'+n,points:['要点']}],sumKey:'key'+n,plays:[n]});
  const parts=[{entry:{id:'entry1'},segments:[text('其他一',['日记']),text('想法一',['碎碎念汇总']),voice(1)]},
    {entry:{id:'entry2'},segments:[text('其他二'),voice(0),text('想法二',['网站当天碎碎念汇总']),text('想法三')]}];
  const before=JSON.stringify(parts);
  const html=diaryDay({date:'2026-12-18',today:'2026-12-19'},{parts,recordings:[{title:'原声甲'},{title:'原声乙'}]});
  let pos=-1;
  for(const snippet of ['整理1','整理0','data-index="1"','data-seg="2"','原文1','data-index="0"','data-seg="4"','原文0',
    'dj-notes-div','想法一','想法二','想法三','其他日记内容','其他一','其他二']) {
    assert.ok(html.indexOf(snippet)>pos,snippet);
    assert.equal(html.split(snippet).length,2,snippet);
    pos=html.indexOf(snippet);
  }
  assert.equal(JSON.stringify(parts),before);
  assert.equal(html.match(/<details class="dj-orig" data-orig="[^"]+">/g).length,2);
});

test('改期按原始开录时间排，只在改期的日记录音旁标记',()=>{
  const date='2026-12-13';
  const item=(id,start,day_basis)=>({id,mode:'diary',source:'app',status:'done',business_day:date,
    day_basis,started_at:Date.parse(start+'+08:00'),transcript:id,audio_store:'none'});
  const html=diaryDay({date,today:'2026-12-14'},{entries:[],recordings:[
    item('凌晨补记','2026-12-14T00:15','manual'),item('晚间记录','2026-12-13T23:00','recording')]});
  assert.match(html,/晚间记录[\s\S]*00:15[\s\S]*已改期[\s\S]*凌晨补记/);
  assert.equal(html.split('已改期').length,2);
});
