import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fold,foldAll,joinSeen,readSeen,validEvent} from '../merge.mjs';

const note=(stamp,past,at,thought,more)=>({id:'n:note-0001',stamp,past,at,data:thought===null?null:{thought,ai:'',kind:'thought',source:{quote:'潮平'},...more}});
const place=(stamp,past,at,chapter,offset,more)=>({id:'p:local-'+'a'.repeat(64),stamp,past,at,data:{chapter,offset,progress:chapter*10,...more}});
const table=(...events)=>{const map=new Map();foldAll(map,events);return map;};
const plain=map=>Object.fromEntries([...map].sort().map(([k,v])=>[k,[v.stamp,v.data?.thought??v.data]]));

test('接着改的换新，重复送来的不再算一次',()=>{
  const first=note('stamp-01',[],1,'一'),second=note('stamp-02',['stamp-01'],2,'二');
  let {record}=fold(null,first);
  ({record}=fold(record,second));
  assert.equal(record.data.thought,'二');
  assert.equal(fold(record,first).record,record,'旧的晚到也不会盖回去');
  assert.equal(fold(record,second).record,record);
});
test('离线连改几次只送最后一次，也认得出是接着哪一版改的',()=>{
  const map=table(note('stamp-01',[],1,'一'));
  foldAll(map,[note('stamp-04',['stamp-01','stamp-02','stamp-03'],4,'四')]);
  foldAll(map,[note('stamp-02',['stamp-01'],2,'二')]);
  assert.deepEqual(plain(map),{'n:note-0001':['stamp-04','四']});
});
test('两台设备同时改，两份都在，谁先合并结果都一样',()=>{
  const base=note('stamp-00',[],1,'原来'),a=note('stamp-aa',['stamp-00'],5,'手机改的'),b=note('stamp-bb',['stamp-00'],6,'电脑改的',{delivery:'saved'});
  const one=table(base,a,b),two=table(base);
  foldAll(two,[b]);foldAll(two,[a]);
  assert.deepEqual(plain(one),plain(two));
  assert.equal(one.size,2);
  assert.equal(one.get('n:note-0001').data.thought,'电脑改的');
  assert.equal(one.get('n:stamp-aa').data.thought,'手机改的');
  assert.equal(one.get('n:stamp-aa').data.twin,'note-0001');
  const again=structuredClone(plain(one));
  foldAll(one,[a,b,base]);
  assert.deepEqual(plain(one),again,'再送一遍也不多出来');
  // 那台设备还不知道有冲突，接着自己那份往下改：仍不丢。
  foldAll(one,[note('stamp-ab',['stamp-00','stamp-aa'],9,'手机又改')]);
  assert.deepEqual([...one.values()].map(r=>r.data.thought).sort(),['手机又改','手机改的','电脑改的'].sort());
});
test('不认得的字段原样留着；送过素材的，两边同时改也还算送过',()=>{
  const base=note('stamp-00',[],1,'原来',{review:true,question:'书童问的',later:'以后才有的'});
  const one=table(base,note('stamp-aa',['stamp-00'],5,'原来',{review:true,question:'书童问的',material:'saved'}),note('stamp-bb',['stamp-00'],6,'改过',{review:true,question:'书童问的'}));
  const main=one.get('n:note-0001').data,spare=one.get('n:stamp-aa').data;
  assert.deepEqual([main.thought,main.material,main.review],['改过','saved',true]);
  assert.deepEqual([spare.thought,spare.material,spare.review],['原来',undefined,true]);
  assert.equal(table(base).get('n:note-0001').data.later,'以后才有的');
  const same=table(note('stamp-aa',[],5,'同',{material:'saved'}),note('stamp-bb',[],6,'同'));
  assert.deepEqual([same.size,same.get('n:note-0001').data.material],[1,'saved']);
});
test('三份同时改，三份都在',()=>{
  const events=['aa','bb','cc'].map((k,i)=>note('stamp-'+k,[],i+1,k));
  assert.deepEqual([...table(...events).values()].map(r=>r.data.thought).sort(),['aa','bb','cc']);
});
test('一边删一边改，改过的留下；看过之后再删就真删；改成一样的不多留',()=>{
  const base=note('stamp-00',[],1,'原来');
  for(const [gone,edit] of [[2,3],[3,2]]){
    const map=table(base,note('stamp-dd',['stamp-00'],gone,null),note('stamp-ee',['stamp-00'],edit,'改过'));
    assert.deepEqual(plain(map),{'n:note-0001':['stamp-ee','改过']});
    foldAll(map,[note('stamp-ff',['stamp-ee'],9,null)]);
    assert.equal(map.get('n:note-0001').data,null);
  }
  assert.equal(table(base,note('stamp-aa',['stamp-00'],2,'同'),note('stamp-bb',['stamp-00'],3,'同')).size,1);
});
test('进度用后动过的那台，另一台的位置留着给本人选；最远处取远的',()=>{
  const map=table(place('stamp-aa',[],5,8,.2,{reach:{chapter:9,offset:0}}),place('stamp-bb',[],6,2,.5,{reach:{chapter:2,offset:.5}}));
  const [{data}]=[...map.values()];
  assert.deepEqual([data.chapter,data.other.chapter,data.reach.chapter],[2,8,9]);
  const later=(...events)=>{const next=structuredClone(map);foldAll(next,events);return [...next.values()][0].data;};
  assert.equal(later(place('stamp-cc',['stamp-bb','stamp-aa'],7,3,0)).other,undefined,'选过之后不再问');
  // 书一直开着的那台还没见过另一处：接着翻几页都不能把它盖掉，最远处也不往回。
  const open=later(place('stamp-cc',['stamp-bb'],7,3,0,{reach:{chapter:3,offset:0}}),place('stamp-dd',['stamp-bb','stamp-cc'],8,3,.5));
  assert.deepEqual([open.chapter+open.offset,open.other.chapter,open.reach.chapter],[3.5,8,9]);
  assert.equal(later(place('stamp-cc',['stamp-bb'],7,8,.2)).other,undefined,'自己也读到那里了，就不用问');
  const near=table(place('stamp-aa',[],5,2,.505),place('stamp-bb',[],6,2,.5));
  assert.equal([...near.values()][0].data.other,undefined);
});
test('停留过的段落两台合起来算，坏的部分跳过；接着读、同时读都不会少',()=>{
  assert.equal(joinSeen('3:0-4,9;1:2','3:5-6,20-22;1:0'),'1:0,2;3:0-6,9,20-22');
  assert.equal(joinSeen('坏的;2:x;4:5-1;5:7',undefined,null,7),'5:7');
  assert.deepEqual([...readSeen('1:0-2,5')],[[1,[[0,2],[5,5]]]]);
  const a=place('stamp-aa',[],5,3,0,{seen:'0:0-9;3:0-2'}),b=place('stamp-bb',[],6,1,0,{seen:'1:0-4'}),c=place('stamp-cc',['stamp-bb','stamp-aa'],7,1,.5,{seen:'1:0-8'});
  for(const events of [[a,b],[b,a]])assert.equal([...table(...events).values()][0].data.seen,'0:0-9;1:0-4;3:0-2');
  assert.equal([...table(a,b,c).values()][0].data.seen,'0:0-9;1:0-8;3:0-2');
});
test('设备的钟不准也不漏：接着改的那版时间更早，另一份照样留下',()=>{
  const a=note('stamp-aa',[],50,'手机写的'),b=note('stamp-bb',[],60,'电脑写的'),c=note('stamp-cc',['stamp-aa','stamp-bb'],10,'平板接着电脑的改');
  for(const order of [[a,b,c],[c,b,a],[b,c,a]])assert.deepEqual([...table(...order).values()].map(r=>r.data.thought).sort(),['平板接着电脑的改','手机写的'].sort());
  // 互相提到的坏数据不会转圈。
  assert.equal(table(note('stamp-xx',['stamp-yy'],1,'x'),note('stamp-yy',['stamp-xx'],2,'y')).size>=1,true);
});
test('不合样子的改动不收',()=>{
  const good=note('stamp-aa',[],5,'好');
  assert.ok(validEvent(good));assert.ok(validEvent({...good,data:null}));assert.ok(validEvent(place('stamp-aa',[],5,1,0)));
  for(const bad of [null,[],{...good,id:'x:1'},{...good,id:'p:other-1'},{...good,stamp:'短'},{...good,at:0},{...good,at:1.5},{...good,past:['x y']},
    {...good,past:Array(81).fill('stamp-aa')},{...good,data:[]},{...good,data:'字'},{...good,extra:1},{...place('stamp-aa',[],5,1,0),data:null}])
    assert.equal(validEvent(bad),false,JSON.stringify(bad)?.slice(0,80));
});

test('书签：两台各加各的都在；一台取消、另一台在旧版页面上给它写了字，写的字留下',()=>{
  const spot=(id,stamp,past,at,more)=>({id:'n:'+id,stamp,past,at,data:more===null?null:{kind:'mark',spot:true,thought:'',ai:'',created:1,source:{quote:'潮平'},...more}});
  const both=table(spot('spot-000a','stamp-0a',[],1),spot('spot-000b','stamp-0b',[],2));
  assert.equal(both.size,2);
  for(const event of both.values())assert.ok(validEvent({id:event.id,stamp:event.stamp,past:event.past,at:event.at,data:event.data}));
  const base=spot('spot-000a','stamp-0a',[],1),gone=spot('spot-000a','stamp-1a',['stamp-0a'],5,null),wrote=spot('spot-000a','stamp-1b',['stamp-0a'],3,{kind:'thought',thought:'旧版写的'});
  for(const order of [[base,gone,wrote],[base,wrote,gone]]){
    const map=table(...order);
    assert.deepEqual([map.size,map.get('n:spot-000a').data.thought,map.get('n:spot-000a').data.spot],[1,'旧版写的',true]);
  }
  // 两台都取消：没有了，不会冒出来。
  assert.equal(table(base,gone,spot('spot-000a','stamp-1c',['stamp-0a'],6,null)).get('n:spot-000a').data,null);
});
