import test from 'node:test';
import assert from 'node:assert/strict';
import {readAllAiReports} from '../web/ai-reports-controller.mjs';
import {reportEntry,reportPreview,reportDays,reportBody,renderAiReports} from '../web/pages/ai-reports.mjs';
import {weeklyRecord,renderWeeklyReview} from '../web/pages/review-weekly.mjs';

const late = Object.freeze({id:'late', author:'二哈写作', content:'2026-11-30\r\n# 标题，有问号？也保留\n\n完成了跨月校对。', created_at:'2026-12-02T16:00:00Z'});
const earlier = {...late,id:'first',content:'2026-11-30\n早一份。下一句。',created_at:'2026-12-02T15:59:59Z'};

test('补交和同署名多份逐份保留，工作日期和北京提交日期指向原来的同一条', () => {
  const rows = [late,earlier];
  const work = reportDays(rows), sent = reportDays(rows,{axis:'submitted'});
  assert.deepEqual([...work.keys()],['2026-11-30']);
  assert.deepEqual(work.get('2026-11-30'),rows);
  assert.equal(sent.get('2026-12-03')[0],work.get('2026-11-30')[0]);
  assert.equal(sent.get('2026-12-02')[0],earlier);
  assert.equal(reportEntry(late).stamp,'2026-12-03 00:00');
  assert.equal(reportEntry(earlier).stamp,'2026-12-02 23:59');
  assert.equal(reportEntry(late).title,'标题，有问号？也保留');
  assert.equal(reportEntry(earlier).title,'早一份。');
  assert.equal(reportBody(late),'<div class="ai-report-markdown"><h3>标题，有问号？也保留</h3><p>完成了跨月校对。</p></div>');
  for (const content of ['2026-02-30\n不是日期','只有一行文字']) {
    const row = {...late,content};
    assert.equal(reportEntry(row).workDate,null);
    assert.equal(reportEntry(row).body,content);
    assert.equal(reportDays([row]).get('2026-12-03')[0],row);
  }
});

test('跨页查原署名、标题和正文，重复 ID 只读一次，作者筛选按原署名精确匹配', async () => {
  const first = Array.from({length:100},(_,i) => ({id:String(i),author:'阿雅',content:'2026-12-01\n版本 V2。跨月校对',created_at:'2026-12-02T20:00:00Z'}));
  const paths = [];
  const items = await readAllAiReports(async path => {
    paths.push(path);
    return path.endsWith('=0') ? {items:first,has_more:true} : {items:[first.at(-1),late,earlier],has_more:false};
  });
  assert.deepEqual(paths,['/ai-reports?offset=0','/ai-reports?offset=100']);
  assert.equal(items.length,102);
  assert.deepEqual([...reportDays(items,{query:' 跨月校对 '}).keys()],['2026-12-01','2026-11-30']);
  assert.equal(reportDays(items,{query:'v2'}).get('2026-12-01').length,100);
  assert.deepEqual(reportDays(items,{query:'二哈'}).get('2026-11-30'),[late,earlier]);
  assert.deepEqual(reportDays(items,{query:'有问号'}).get('2026-11-30'),[late]);
  assert.deepEqual([...reportDays(items,{query:'跨月校对',author:'二哈写作'}).values()],[[late]]);
  assert.equal(reportDays(items,{author:'二哈'}).size,0);
  assert.equal(reportDays([]).size,0);
  await assert.rejects(readAllAiReports(async () => ({items:[late],has_more:true})),/不完整/);
  let reads = 0;
  assert.equal(await readAllAiReports(async () => { reads++; return {items:first,has_more:true}; }, () => false),null);
  assert.equal(reads,1);
});

test('标题和首句只取自原文，代码、链接与 HTML 作为文本处理', () => {
  assert.equal(reportPreview('标题：原文！没删后半句。\n正文'),'原文！没删后半句。');
  assert.equal(reportPreview('  **重要进展**\n第二行'),'重要进展');
  assert.equal(reportPreview('- **第一**件事！第二件。'),'第一件事！');
  assert.equal(reportPreview('3.14 的记录。后续\n## 第二节'),'3.14 的记录。');
  assert.equal(reportPreview('第一行\u2028第二行'),'第一行');
  assert.equal(reportPreview('1. Release 2.1 passed. Next.'),'Release 2.1 passed.');
  assert.equal(reportPreview('```\n# 代码\n```\n\n## [说明](https://example.test/)'),'说明');
  assert.doesNotMatch(reportBody({...late,content:'<img src=x onerror=alert(1)>\n[链接](javascript:alert(1))'}),/<img |<a /);
});

test('周报提示只介绍现有流程，无明示署名和状态不猜测，旧稿、引文、示例和否定句不能判成已生效', () => {
  const shell = renderAiReports();
  assert.doesNotMatch(shell,/二哈每周日|ai-weekly-note|ai-read-axis|ai-read-by|ai-read-query|data-ai-unfold|全部展开/);
  assert.match(shell,/data-ai-report-month/);
  assert.doesNotMatch(shell,/小小鱼每周日|周一|生成周报/);
  for (const summary_md of ['旧稿，二哈建议下周更新。','主人已确认','原来的写作规则已生效。','状态：未生效','如果已生效，请更新。','> 状态：已生效',
    '```\n署名：二哈\n状态：已生效\n```','## 生效步骤\n待复核','## 往期规则\n- 已生效。']) {
    assert.deepEqual(weeklyRecord({summary_md,period_end:'2026-12-13',playbook_version:9}),{author:'',status:''});
  }
  assert.deepEqual(weeklyRecord({summary_md:'作者：小小鱼\n状态：等主人确认\n曾经已生效'}),{author:'小小鱼',status:'等主人确认'});
  assert.deepEqual(weeklyRecord({summary_md:'**署名：** 二哈\n**状态：已生效**\n## 生效步骤\n换好规则'}),{author:'二哈',status:'已生效'});
  assert.equal(weeklyRecord({summary_md:'# 写作技能包升级（等主人确认）'}).status,'等主人确认');
  assert.equal(weeklyRecord({summary_md:'状态：等主人确认\n- 已生效'}).status,'等主人确认');
  const weekly = {account:'V字',period_type:'weekly',period_start:'2026-12-07',period_end:'2026-12-13'};
  const reports = [{...weekly,summary_md:'原始记录 <script>危险</script>'},
    {...weekly,period_end:'2026-12-20',summary_md:'署名：<img src=x>\n等主人确认'},
    {...weekly,account:'Z极客',summary_md:'另一个账号'}];
  const html = renderWeeklyReview({reports},{account:'V字',writing:true});
  assert.doesNotMatch(html,/二哈|已生效|生成|另一个账号|<script>|<img /);
  assert.match(html,/&lt;img src=x&gt;.*等主人确认/);
  assert.match(html,/未署名/);
  assert.doesNotMatch(html,/状态未注明/);
  assert.equal((html.match(/ai-weekly-state/g)||[]).length,1);
  assert.match(html,/原始记录 &lt;script&gt;危险&lt;\/script&gt;/);
  assert.equal(renderWeeklyReview({reports:[]},{account:'V字',writing:true}),'');
});

test('服务端提供续读标记时沿用同一次排序，不再重复跳过上一页', async () => {
  const first = Array.from({length:100},(_,i)=>({id:String(i)}));
  const calls=[];
  const rows=await readAllAiReports(async path=>{
    calls.push(path);
    return calls.length===1?{items:first,has_more:true,next_cursor:'p1'}:{items:[{id:'100'}],has_more:false};
  });
  assert.deepEqual(calls,['/ai-reports?offset=0','/ai-reports?cursor=p1']);
  assert.equal(rows.length,101);
  await assert.rejects(readAllAiReports(async()=>({items:first,has_more:true,next_cursor:'p1'})),/不完整/);
});
