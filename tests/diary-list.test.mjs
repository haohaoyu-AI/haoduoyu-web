import test from 'node:test';
import assert from 'node:assert/strict';
import {diaryExcerpt,summaryExcerpt} from '../web/diary-preview.mjs';
import {monthlyBook,listMonths,calendarMonths} from '../web/diary-monthly.mjs';
import {diaryTimeline} from '../web/diary-order.mjs';
import {calendarGrid,calendarWeeks} from '../web/diary-calendar.mjs';
import {diaryList} from '../web/pages/diary.mjs';
import {dayLine} from '../src/day-line.mjs';
import {fixture} from './harness.mjs';

test('已有一句话优先，转义显示，正文、录音与打分保留',()=>{
  const date='2025-12-31', title='冬日散步', preview='早上八点，河边风大。', line='湖边看见了<白鹭>。';
  const item=Object.freeze({date,title,voice:true,line,score:8,preview,waiting:true});
  const html=diaryList({},{items:[item],month:'2025-12'});
  assert.match(html,/冬日散步[\s\S]*有录音[\s\S]*8 分[\s\S]*湖边看见了&lt;白鹭&gt;。/);
  assert.doesNotMatch(html,/正在读|河边风大|<白鹭>/);
  assert.equal(item.preview,preview);
  const current=diaryList({},{items:[],month:'2025-12',today:{date,meta:{title,score:8},preview:line}});
  assert.match(current,/is-today[\s\S]*今天[\s\S]*冬日散步/);
  assert.doesNotMatch(current,/这个月没有日记/);
});

test('只略过开头连续的报日期、时间和评分，不删正文里相似的叙述',()=>{
  for (const text of [
    '今天是2026年12月27号，星期天。现在是晚上八点半，我给今天打八分。湖边有风。',
    '2026-12-27 10:20，今日评分：7分。湖边有风。',
    '今天是二〇二六年十二月二十七日周日，现在是北京时间上午十点二十分。我今天给自己打个八分。湖边有风。',
    '12月27日周日下午三点，湖边有风。',
    '星期天15:00。湖边有风。',
    '12月27日，今天打分 8/10，湖边有风。'
  ]) assert.equal(diaryExcerpt(text),'湖边有风。');
  for (const text of ['10:30的会开了两小时。','九点半的火车到了。','今天是第一次去湖边。','散了步。今天打八分。','周日早上去看雪。',
    '周日下午三点的火车晚点了。','12月27日周日的雪。','今天是12月27日周日下午三点的火车。','2026-12-27星期天10:30开会。'])
    assert.equal(diaryExcerpt(text),text);
  assert.equal(diaryExcerpt('今天是2026年12月27号，星期天。'),'');
  assert.equal(diaryExcerpt('好'.repeat(159)+'🌊').length,159);
});

test('列表周月使用同款书签，去掉开头重复日期，跨年周两端标年份且没有重复页脚',()=>{
  const weekly={week:'2025-12-29'},monthly={month:'2025-12'};
  const preview=summaryExcerpt('# 2025年12月29日 – 2026年1月4日\n\n周小结 · 12.29 – 01.04\n\n- **[绿：散步]** 看见了雾。');
  assert.equal(preview,'散步 看见了雾。');
  assert.equal(summaryExcerpt('本周周总结（3月2日—3月8日） 这一周去湖边散步。'),'这一周去湖边散步。');
  assert.equal(summaryExcerpt('月小结（2025年9月）：留下了一本手账。'),'留下了一本手账。');
  assert.equal(summaryExcerpt('本周总结（读书小组）讲的是词牌。'),'本周总结（读书小组）讲的是词牌。');
  const list=diaryList({},{items:[{weekly,preview},{monthly,preview:'月末。'}],month:'all'});
  assert.equal((list.match(/2025年12月29日 – 2026年1月4日/g)||[]).length,1);
  assert.equal((list.match(/class="dj-bookmark"/g)||[]).length,2);
  assert.match(list,/data-dj="monthly" data-month="2025-12" aria-haspopup="dialog"/);
  assert.doesNotMatch(list,/dj-week-f|12\.29/);
});

test('单月可查没有日记的月份，全年不读未来月，十年和未标日期不读',()=>{
  const today='2026-02-18';
  assert.deepEqual(listMonths('none',today),[]);
  assert.deepEqual(listMonths('2024-02',today),['2024-02']);
  assert.deepEqual(calendarMonths('2026-02',true,today),['2026-01','2026-02']);
  assert.deepEqual(calendarMonths('2025-02',false,today),['2025-02']);
  assert.deepEqual(calendarMonths('2025-03','decade',today),[]);
  assert.deepEqual(calendarMonths('2027-01',true,today),[]);
});

test('全部只按目录里实有的月稿翻页，跨年和日行归并，末日同月正反序都不漏',async()=>{
  const today='2026-02-18', days=['2026-02-10','2025-01-31','2025-01-02','2024-12-31'].map(date=>({date}));
  const drafts=['2024-09','2024-12','2025-01','2025-07','2026-03'].map(month=>({month,version:1}));
  const paths=[];
  const book=monthlyBook(new AbortController().signal,()=>1,async path=>{
    paths.push(path);
    if(!path.includes('?'))return {items:drafts};
    const query=new URLSearchParams(path.split('?')[1]);
    return {items:drafts.filter(({month})=>month>=query.get('from')&&month<=query.get('to')).map(r=>({...r,markdown:'合成月稿'}))};
  });
  assert.deepEqual(await Promise.all([book.readDirectory(),book.readDirectory()]),[true,true]);
  const first=book.page(days,today,'desc',2,2);
  assert.deepEqual(first,{months:['2025-01','2025-07'],days:days.slice(0,2),more:true,moreDays:true});
  assert.ok(await book.read(first.months));
  assert.deepEqual(book.page(days,today,'desc',1,1).months,[]);
  const asc=book.page([...days].reverse(),today,'asc',2,2);
  assert.deepEqual(asc.months,['2024-09','2024-12']);
  const last=book.page(days,today,'desc',6,2);
  assert.deepEqual(last.months,['2024-09','2024-12','2025-01','2025-07']);
  assert.equal(last.more,false);
  assert.deepEqual(paths,['/assistant/monthly','/assistant/monthly?from=2025-01&to=2025-01','/assistant/monthly?from=2025-07&to=2025-07']);
});

test('只有月稿的年份分次翻完，日行不能越过留到下一页的月稿，空目录不反复读取',async()=>{
  const today='2026-01-03', keys=calendarMonths('2025-01',true,today);
  let calls=0, owner='甲';
  const book=monthlyBook(new AbortController().signal,()=>owner,async()=>{
    calls++;
    return {items:owner==='甲'?keys.map(month=>({month,version:1})):[]};
  });
  assert.ok(await book.readDirectory());
  const first=book.page([],today,'desc',50,50);
  assert.deepEqual(first,{days:[],months:keys.slice(6),more:true,moreDays:false});
  const later=[{date:'2024-12-31'}];
  assert.deepEqual(book.page(later,today,'desc',50,50).days,[]);
  assert.deepEqual(book.page(later,today,'desc',100,50),{days:later,months:keys,more:false,moreDays:false});
  assert.deepEqual(book.page([],today,'asc',50,50).months,keys.slice(0,6));
  owner='乙';
  assert.equal(book.indexed,false);
  assert.deepEqual(book.page([],today,'desc',50,50).months,[]);
  for(let i=0;i<3;i++) {
    assert.ok(await book.readDirectory());
    assert.ok(await book.read(book.page(later,today,'asc',50,50).months));
  }
  assert.equal(calls,2);
});

test('全部按已翻到的日、月截断周稿，正反序逐页保留原有开头，周日撞月底和今天都只出现一次',async()=>{
  const today='2025-10-15', months=['2025-02','2025-03','2025-04','2025-05','2025-06','2025-07','2025-08','2025-10'];
  const book=monthlyBook(new AbortController().signal,()=>1,async()=>({items:months.map(month=>({month,version:1}))}));
  assert.ok(await book.readDirectory());
  const weeks=['2025-02-02','2025-08-31','2025-09-14','2025-09-28',today].map(date=>({date,weekly:true}));
  const days=['2025-02-01','2025-08-31','2025-09-21','2025-10-01'].map(date=>({date}));
  const key=row=>(row.monthly?'月':row.weekly?'周':'日')+row.date;
  for(const order of ['asc','desc'])for(const daily of [days,[]]) {
    const input=order==='asc'?daily:[...daily].reverse();
    let previous=[];
    for(let limit=1;limit<=10;limit++) {
      const page=book.page(input,today,order,limit,1);
      const monthly=page.months.map(month=>({date:month==='2025-10'?today:calendarWeeks(month).to,monthly:true}));
      const sorted=[...monthly,...weeks,...page.days].sort((a,b)=>b.date.localeCompare(a.date));
      const now=diaryTimeline(sorted,order,page).map(key);
      assert.deepEqual(now.slice(0,previous.length),previous);
      assert.ok(now.length>previous.length,'翻页必须继续前进');
      previous=now;
      if(!page.more)break;
    }
    assert.equal(new Set(previous).size,daily.length+weeks.length+months.length);
    assert.equal(previous.length,new Set(previous).size);
    const on=date=>previous.filter(k=>k.endsWith(date)).map(k=>k[0]).join('');
    assert.equal(on(today),order==='asc'?'周月':'月周');
    if(daily.length)assert.equal(on('2025-08-31'),order==='asc'?'日周月':'月周日');
  }
  assert.deepEqual(diaryTimeline(weeks,'desc',{days:[],more:false}),weeks);
  assert.deepEqual(diaryTimeline(weeks,'asc',{days:[],more:false}),[...weeks].reverse());
  const edge=[{monthly:true,date:today},weeks.at(-1),weeks.at(-2)];
  assert.deepEqual(diaryTimeline(edge,'desc',{days:[],more:true}),edge.slice(0,2));
});

test('目录新版能覆盖已查空和较旧的月稿，错误不报空，登录往返及离开日记丢弃晚到目录',async()=>{
  const abort=new AbortController(), month='2025-07', earlier='2025-06', old={month,version:1,markdown:'旧版'};
  const delayed=Promise.withResolvers(),closing=Promise.withResolvers();
  const index={items:[{month,version:2},{month:earlier,version:1}]};
  const replies=[{items:[old]},{items:[{month:'2025-13',version:1}]},index,{items:[old]},
    {items:[{...old,version:2,markdown:'新版'},{...old,month:earlier}]},delayed.promise,{items:[]},closing.promise];
  let owner='甲';
  const book=monthlyBook(abort.signal,()=>owner,async()=>replies.shift());
  assert.ok(await book.read([earlier,month]));
  assert.equal(await book.readDirectory(),false);
  assert.equal(book.indexed,false);
  assert.ok(await book.readDirectory());
  assert.equal(book.ready([earlier]),false);
  assert.equal(book.ready([month]),false);
  assert.equal(await book.read([earlier,month]),false);
  assert.ok(await book.read([earlier,month]));
  assert.equal(book.rows.get(month).markdown,'新版');
  owner='乙';
  const first=book.readDirectory();
  owner='甲';
  assert.ok(await book.readDirectory());
  delayed.resolve(index);
  assert.equal(await first,false);
  assert.deepEqual(book.page([],'2026-01-01','desc',50,50).months,[]);
  owner='丙';
  const last=book.readDirectory();
  abort.abort();
  closing.resolve(index);
  assert.equal(await last,false);
  assert.equal(book.indexed,false);
  assert.equal(book.rows.size,0);
  assert.equal(replies.length,0);
});

test('相邻月份可跨年，每批至多12个月，重叠请求共享，空月不显示，日历只展示当月最新一版',async()=>{
  const calls=[],month='2025-01', today='2026-02-18';
  const months=calendarMonths('2025-12',true,today);
  const cache=monthlyBook(new AbortController().signal,()=>1,async path=>{
    calls.push(path);
    return {items:path.includes('from=2024-12')?[{month,version:2,markdown:'## 最新\n\n- 湖边有风'},{month,version:1,markdown:'旧稿'}]:[]};
  });
  assert.deepEqual(await Promise.all([cache.read(['2024-12',...months]),cache.read(months)]),[true,true]);
  assert.equal(await cache.read(months),true);
  assert.deepEqual(calls,['/assistant/monthly?from=2024-12&to=2025-11','/assistant/monthly?from=2025-12&to=2025-12']);
  assert.equal(cache.rows.size,1);
  assert.equal(cache.ready(months),true);
  assert.equal(cache.rows.get(month).preview,'湖边有风');
  const draw=(m,year)=>calendarGrid([],m,year,today,null,{monthlies:cache.rows});
  assert.match(draw(month,false),/选择月份[\s\S]*data-month="2025-01"[\s\S]*<\/strong>/);
  assert.match(draw('2025-10',true),/dj-month-cell[\s\S]*data-value="1"[\s\S]*data-month="2025-01"/);
  assert.equal((draw(month,true).match(/data-dj="monthly"/g)||[]).length,1);
  for(const html of [draw('2025-10',false),draw(month,'decade'),draw('2024-01',true)])assert.doesNotMatch(html,/dj-month-tag/);
});

test('月稿读取失败、空白或月份不符都不能报成功；失败可重试，换账号后晚到的旧稿不会混入',async()=>{
  let owner='甲', release, n=0;
  const month='2025-01', row={month,version:1,markdown:'合成正文'},signal=new AbortController();
  const replies=[null,{items:[{...row,markdown:'  '}]},{items:[{...row,month:'2024-12'}]},
    new Promise(resolve=>{release=resolve;}),{items:[{...row,markdown:'乙的正文'}]}];
  const cache=monthlyBook(signal.signal,()=>owner,async()=>{
    const data=replies[n++]; if(!data)throw Error('未连接'); return data;
  });
  for(let i=0;i<3;i++) {
    assert.equal(await cache.read([month]),false);
    assert.equal(cache.ready([month]),false);
    assert.equal(cache.rows.size,0);
  }
  const first=cache.read([month]);
  owner='乙';
  assert.equal(await cache.read([month]),true);
  release({items:[row]});
  assert.equal(await first,false);
  assert.equal(cache.rows.get(month).markdown,'乙的正文');
  assert.match(calendarGrid([],month,true,'2026-02-18',null,{monthFailed:true}),/月小结暂未读到/);
  owner=null;
  assert.equal(cache.rows.size,0);
  assert.equal(await cache.read([month]),false);
  assert.equal(n,5);
  signal.abort();
});

test('按日期批量读取已有的一句话只限网页登录，隔离账号，拒绝越界和多余参数，不调用 AI',async t=>{
  const {db}=await fixture(t,{bootstrap:false});
  const date='2025-09-30', text='湖边花开了。';
  const get=(params,grant={userId:'a',session:'synthetic'})=>dayLine(db,new Request('https://example.test/assistant/day-line?'+params),{},grant);
  for(const owner of ['a','b']) for(const day of [date,'2025-09-29'])
    await db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)')
      .bind('diary-input:'+owner,'day-line:'+day,'a'.repeat(64),JSON.stringify({date:day,text:owner==='a'?text:'他人内容',version:1}),new Date().toISOString()).run();
  const response=await get('dates='+date+',2025-09-01');
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.deepEqual((await response.json()).data.items,[{date,text,version:1}]);
  assert.deepEqual((await (await get('date='+date)).json()).data,{date,text,version:1});
  await assert.rejects(get('dates='+date,{userId:'a',mcp:true}),e=>e.status===403);
  for(const q of ['dates=','dates=2025-02-29','dates=2999-01-01','dates='+date+'&date='+date,'dates='+Array(61).fill(date).join(',')])
    await assert.rejects(get(q),e=>e.status===400);
});
