import assert from 'node:assert/strict';
import {test} from 'node:test';
import {earlierNoteSources, noteSearchQuery, noteSearchResults, withoutNoteFilter} from '../web/core/notes-search.mjs';
import {groupNoteCards} from '../web/notes-cards.mjs';
import {labelMatches} from '../web/note-label-pins.mjs';
import {noteActions, notePreview, revealNoteText} from '../web/notes-preview.mjs';

const query = text => noteSearchQuery(text, '2025-01-02', ['旅行','旅行/江南']);
test('碎碎念组合查找能识别跨年、周一开始的整周、闰日和第一次提到',()=>{
  assert.deepEqual(query('上个月 #工作 会议 讨论'),{start:'2024-12-01',end:'2024-12-31',words:'会议 讨论',label:'工作',first:false});
  assert.deepEqual(query('去年二月 旅行 青团'),{start:'2024-02-01',end:'2024-02-29',words:'青团',label:'旅行',first:false});
  assert.deepEqual(query('2024-02-29 #旅行/江南 第一次提到青团'),{
    start:'2024-02-29',end:'2024-02-29',words:'青团',label:'旅行/江南',first:true});
  assert.deepEqual(query('我第一次提到「江南」是什么时候？'),{start:'',end:'',label:'',first:true,words:'江南'});
  assert.deepEqual(query('本周工作标签下的版本'),{start:'2024-12-30',end:'2025-01-05',label:'工作',words:'版本',first:false});
  assert.deepEqual(query('2023年3月到6月 标签：旅行'),{start:'2023-03-01',end:'2023-06-30',label:'旅行',words:'',first:false});
  assert.equal(query('昨天 中午喝茶').words,'中午喝茶');
  assert.equal(query('近7天 #旅行').start,'2024-12-27');
  assert.equal(query('2024/2/1 至 2024/2/16 #生活 桂花').end,'2024-02-16');
  assert.equal(query('今天').start,'2025-01-02');
  assert.equal(query('2023-02-29 计划'),null);
  assert.equal(query('2023年3月到2月'),null);
  assert.equal(query('普通 待办'),null);
});
test('逐一取消日期和标签，保留关键词。最后一个条件取消后恢复全站搜索',()=>{
  const all=query('上个月 #工作 第一次提到青团');
  const left=withoutNoteFilter(all,'date');
  assert.deepEqual(left.query,query('#工作 第一次提到青团'));
  assert.equal(left.text,'#工作 第一次提到 青团');
  const one=withoutNoteFilter(left.query,'label');
  assert.deepEqual(withoutNoteFilter(one.query,'first'),{text:'青团',query:null});
  const keep=withoutNoteFilter(all,'label');
  assert.deepEqual(query(keep.text),{...all,label:''});
  assert.deepEqual(withoutNoteFilter(query('昨天 #生活'),'date'),{text:'#生活',query:query('#生活')});
  assert.deepEqual(withoutNoteFilter(query('#生活'),'label'),{text:'',query:null});
  assert.deepEqual(withoutNoteFilter(query('昨天 今天'),'date'),{text:'今天',query:null});
});
test('本机查找按同一个日期、父标签和全部词过滤，网站已翻过的旧副本不算，保留本机改动',()=>{
  const row=(id,date,labels=['旅行/江南'],text='桂花 青团')=>({source:'life',id,date,labels,text,created_at:date+'T01:00:00Z'});
  const rows=[row('a','2024-12-30'),row('b','2024-12-29'),row('c','2024-12-28',['旅行社']),
    row('d','2024-12-31',['旅行'],'桂花'),row('e','2024-12-01'),{...row('f','2024-12-30'),source:'todo'}];
  const search = {noteQuery:query('上个月 #旅行 青团 桂花'),remote:new Map(),edges:{},local:{rows,held:new Set(['life:b'])}};
  const found=()=>noteSearchResults(search,item=>item.labels);
  assert.deepEqual(found().map(x=>x.id),['a','b','e']);
  search.edges.life=null;
  search.remote.set('life:b',row('b','2024-12-29',['旅行'],'网站旧文'));
  search.remote.set('life:g',row('g','2024-12-27'));
  assert.deepEqual(found().map(x=>x.id),['b','g']);
  assert.equal(found()[0].text,'桂花 青团');
  search.noteQuery.first=true;
  assert.deepEqual(found().map(x=>x.id),['g']);
});
test('第一次提到按全局时间找最早匹配，未读完的来源只有可能更早才继续翻',()=>{
  const best={date:'2020-01-01',created_at:'2020-01-01T09:00:00Z'};
  const edges={life:['2020-01-01','2020-01-01T06:00:00Z','a'],work:['2020-01-01','2020-01-01T10:00:00Z','b'],
    legacyLife:['2019-12-31'],legacyWork:['2020-01-01']};
  assert.deepEqual(earlierNoteSources(edges,best),{life:edges.life,legacyLife:edges.legacyLife});
  assert.deepEqual(earlierNoteSources(edges,null),edges);
});
test('卡片与列表用相同父标签范围，多标签、未贴标签和周统计不重复计条',()=>{
  const rows=[['旅行/江南','旅行/秋游'],['旅行','重要'],[],['旅行社'],['小便','置顶'],['小便/早晨']]
    .map((labels,id)=>({labels,id}));
  for (const selected of ['', '旅行', '旅行/江南','小便','不存在']) {
    const visible=rows.filter(row=>labelMatches(row.labels,selected));
    const groups=groupNoteCards(rows,selected);
    assert.deepEqual([...groups.values()].flat().map(row=>row.id).sort(),visible.map(row=>row.id));
  }
  assert.equal(groupNoteCards(rows,'').get('').length,1);
  assert.equal(groupNoteCards(rows,'旅行').get('旅行').length,2);
});
test('按实际三行高度展开和收起，换宽度时复核，草稿与旧记录不重复挂按钮',t=>{
  const {document,ResizeObserver}=globalThis;
  t.after(()=>Object.assign(globalThis,{document,ResizeObserver}));
  let resized;
  globalThis.ResizeObserver=class {
    constructor(callback){resized=callback;}
    observe() {}
    unobserve() {}
  };
  const children=[];
  globalThis.document={createElement:()=>({
    dataset:{},addEventListener(type,handler){this[type]=handler;},setAttribute(name,value){this[name]=value;},
    getBoundingClientRect:()=>({top:100}),remove(){children.splice(children.indexOf(this),1);}
  })};
  const original='第一行\n第二行\n第三行\n第四行 <合成文字>';
  const body={isConnected:true,dataset:{},clientHeight:60,scrollHeight:80,textContent:original,after:button=>children.push(button)};
  const measure=()=>resized([{target:body}]);
  notePreview(body); measure();
  const [button]=children;
  assert.equal(button.hidden,false);
  button.click(); assert.equal(button['aria-expanded'],'true');
  notePreview(body);
  assert.equal(children.length,1); assert.equal(body.dataset.notePreview,'open');
  button.click(); assert.equal(body.dataset.notePreview,'closed');
  body.scrollHeight=60; measure();
  assert.equal(button.hidden,true);
  body.scrollHeight=120; revealNoteText(body);
  assert.equal(button.hidden,false); assert.equal(body.dataset.notePreview,'open');
  assert.equal(body.textContent,original);
  notePreview(body,{enabled:false}); assert.equal(children.length,0); assert.equal(body.dataset.notePreview,undefined);
  const article={append:node=>children.push(node),querySelector:()=>children.find(node=>node.dataset.noteActionsFor)};
  const id='00000000-0000-4000-8000-000000000001';
  noteActions(article,id); children[0].textContent='已填好的操作'; noteActions(article,id);
  assert.equal(children.length,1); assert.equal(children[0].textContent,'已填好的操作');
  noteActions(article,''); noteActions(article,'legacy-life:2024-01-01');
  assert.equal(children.length,0);
});
