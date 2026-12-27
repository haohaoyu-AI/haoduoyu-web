// 日记返回定位：点开某一天时把「哪个月、哪一天、滚到哪、翻了几页」记在这个标签页里，刷新、被系统收走重开以后返回还回原处。
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {djPlaceForget,djPlaceKeep,djPlaceReopened,djPlaceTake} from '../web/diary-place.mjs';

function storage() {
  const data=new Map();
  return {data,getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>{data.set(key,String(value));},removeItem:key=>{data.delete(key);}};
}
const NOW=Date.parse('2026-12-24T04:00:00Z'),KEY='haoduoyu.diary.place';
const place=(more={})=>({step:1798000000001,mode:'list',month:'2025-09',scroll:1492.4,limit:50,query:'',date:'2025-09-15',id:'',jump:'',...more});
function withStore(t) {
  const store=storage(),had=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:store});
  t.after(()=>{if(had)Object.defineProperty(globalThis,'sessionStorage',had);else delete globalThis.sessionStorage;});
  return store;
}

test('记下来、读回去：月份、点开的那天、滚到哪、翻了几页都在；只认同一步、同一个人、6 小时内',t=>{
  const store=withStore(t);
  assert.equal(djPlaceKeep('owner-a',place(),NOW),true);
  assert.deepEqual(djPlaceTake('owner-a',1798000000001,NOW+60000),
    {step:1798000000001,mode:'list',query:'',month:'2025-09',scroll:1492,limit:50,date:'2025-09-15',id:'',jump:''});
  assert.equal(djPlaceTake('owner-a',1798000000002,NOW),null);            // 不是这一步（比如从底栏正常进日记）
  assert.equal(djPlaceTake('owner-b',1798000000001,NOW),null);            // 换了人
  assert.equal(djPlaceTake('owner-a',1798000000001,NOW+6*3600000+1),null); // 放太久
  assert.equal(djPlaceTake('owner-a',1798000000001,NOW-120000),null);      // 时间对不上
  assert.equal(djPlaceTake('owner-a',undefined,NOW),null);
  assert.deepEqual(Object.keys(JSON.parse(store.data.get(KEY))).sort(),['at','date','id','jump','limit','mode','month','scope','scroll','step']);
  djPlaceForget();
  assert.equal(store.data.size,0);assert.equal(djPlaceTake('owner-a',1798000000001,NOW),null);
});

test('「全部」「没日期」和日历点的那一天也记得住；乱写的月份、日期不收',t=>{
  withStore(t);
  for(const month of ['all','none','2024-12'])  {
    assert.equal(djPlaceKeep('o',place({month,jump:'2025-03-20',limit:150}),NOW),true);
    assert.deepEqual([djPlaceTake('o',place().step,NOW).month,djPlaceTake('o',place().step,NOW).jump,djPlaceTake('o',place().step,NOW).limit],[month,'2025-03-20',150]);
  }
  djPlaceForget();
  for(const month of ['2025-13','2025-9','','<script>',null,202509])assert.equal(djPlaceKeep('o',place({month}),NOW),false,String(month));
  assert.equal(djPlaceKeep('o',place({step:'1'}),NOW),false);assert.equal(djPlaceKeep('o',null,NOW),false);
  assert.equal(djPlaceTake('o',place().step,NOW),null);
  djPlaceKeep('o',place({date:'9月15日',jump:'x',scroll:-5,limit:-1,id:'a'.repeat(200)}),NOW);
  const back=djPlaceTake('o',place().step,NOW);
  assert.deepEqual([back.date,back.jump,back.scroll,back.limit,back.id.length],['','',0,0,80]);
});

test('刷新只记可见日期、周或月及行顶位置，不能带入正文、搜索词或未校验的定位信息',t=>{
  const store=withStore(t), read=()=>djPlaceTake('o',place().step,NOW);
  for(const [attr,value] of [['date','2025-09-05'],['week','2025-09-15'],['month','2025-07']]) {
    const row={attr,value,top:291.125};
    djPlaceKeep('o',place({month:'all',row:{...row,body:'不进历史的正文'},query:'搜过的词'}),NOW);
    assert.deepEqual(read().row,row);
    assert.doesNotMatch(store.data.get(KEY),/不进历史的正文|搜过的词/);
    assert.equal(djPlaceTake('other',place().step,NOW),null);
  }
  const row={attr:'date',value:'2025-09-05',top:200};
  for(const input of [{attr:'id'},{value:'bad'},{attr:'month',value:'all'},{top:null},{top:Infinity}]) {
    djPlaceKeep('o',place({row}),NOW);
    const saved=JSON.parse(store.data.get(KEY));
    store.data.set(KEY,JSON.stringify({...saved,row:{...row,...input}}));
    assert.equal(read().row,undefined);
    assert.equal(read().scroll,1492);
  }
  for(const extra of [{mode:'search'},{jump:'2025-09-05',fromCalendar:true}]) {
    djPlaceKeep('o',place({...extra,row}),NOW);
    assert.equal(read().row,undefined);
  }
});

test('从搜索结果点开的：搜的字不往标签页里存；回去时落在那一天所在的月份、把那一天摆在眼前',t=>{
  const store=withStore(t);
  djPlaceKeep('o',place({mode:'search',query:'只有自己知道的词',month:'2026-12',date:'2025-09-15',scroll:800,limit:100}),NOW);
  assert.ok(!store.data.get(KEY).includes('只有自己知道的词'));
  assert.deepEqual(djPlaceTake('o',place().step,NOW),{step:place().step,mode:'list',query:'',month:'2025-09',scroll:null,limit:0,date:'2025-09-15',id:'',jump:'2025-09-15'});
  djPlaceKeep('o',place({mode:'search',date:''}),NOW);
  assert.equal(djPlaceTake('o',place().step,NOW),null);                    // 不知道是哪一天，就不猜
});

test('比这次打开页面还早记下的位置：只在刷新、后退回来、系统重开时用；重新输网址进来的照旧是今天',t=>{
  withStore(t);
  djPlaceKeep('o',place(),NOW);
  assert.equal(djPlaceTake('o',place().step,NOW+5000,{opened:NOW+1000,reopened:false}),null);
  assert.ok(djPlaceTake('o',place().step,NOW+5000,{opened:NOW+1000,reopened:true}));
  assert.ok(djPlaceTake('o',place().step,NOW+5000,{opened:NOW-1000,reopened:false}));   // 这次打开以后记的：页面自己重摆时照用
  const had=Object.getOwnPropertyDescriptor(globalThis,'performance');
  t.after(()=>{if(had)Object.defineProperty(globalThis,'performance',had);});
  for(const [type,want] of [['reload',true],['back_forward',true],['navigate',false],['prerender',false]]) {
    Object.defineProperty(globalThis,'performance',{configurable:true,value:{getEntriesByType:()=>[{type}]}});
    assert.equal(djPlaceReopened(),want,type);
  }
  Object.defineProperty(globalThis,'performance',{configurable:true,value:{getEntriesByType(){throw new Error('no');}}});
  assert.equal(djPlaceReopened(),false);
});

test('浏览器不让存（隐私模式）时不报错，只是不记',t=>{
  const had=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,get(){throw new Error('denied');}});
  t.after(()=>{if(had)Object.defineProperty(globalThis,'sessionStorage',had);else delete globalThis.sessionStorage;});
  assert.equal(djPlaceKeep('o',place(),NOW),false);assert.equal(djPlaceTake('o',place().step,NOW),null);assert.doesNotThrow(()=>djPlaceForget());
});

test('接线：点开某一天、换月份、切到后台时记；重新摆页面时先看记下的位置；从导航正常进日记不带位置；退出登录时忘掉',async()=>{
  const read=path=>readFile(new URL(path,import.meta.url),'utf8');
  const [diary,controller]=await Promise.all([read('../web/diary-controller.mjs'),read('../web/controller.mjs')]);
  assert.match(diary,/if \(view\.trail\) Object\.assign\(view\.trail,\{date,id\}\);\s*keepPlace\(view\);\s*return showDay\(view,date,id\);/);
  assert.match(diary,/window\.addEventListener\('pagehide',remember,\{signal\}\);/);
  assert.match(diary,/if \(document\.visibilityState === 'hidden'\) remember\(\);/);
  // 只有历史里这一步带着日记自己的编号才用；带着日期或搜索词进来的（搜索结果、别处跳来）不用。
  assert.match(diary,/const place = pendingDay \|\| wanted \? null : keptPlace\(previous\);/);
  assert.match(diary,/const route = globalThis\.history\?\.state, step = route\?\.diaryStep;\s*if \(!step\) return null;/);
  assert.match(diary,/djPlaceTake\(placeScope\(\),step,Date\.now\(\),\{opened:globalThis\.performance\?\.timeOrigin \|\| 0, reopened:djPlaceReopened\(\)\}\)/);
  assert.match(controller,/forgetSession\(\);\s*forgetDiaryPlace\(\);/);
});

test('从月历进入保留日历标记，翻到别的日子后仍选中原点的日期',t=>{
  withStore(t);
  const source=place({fromCalendar:true,jump:'2025-09-01'});
  djPlaceKeep('o',source,NOW);
  const back=djPlaceTake('o',source.step,NOW);
  assert.equal(back.fromCalendar,true);
  assert.equal(back.jump,'2025-09-01');
  assert.equal(back.date,'2025-09-15');
  djPlaceKeep('o',{...source,fromCalendar:false},NOW);
  assert.ok(!djPlaceTake('o',source.step,NOW).fromCalendar);
});
