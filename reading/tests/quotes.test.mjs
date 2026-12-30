// node --test tests/quotes.test.mjs  每日金句：收文件、每天换、轮完前不重复。全是现编的句子。
import test from 'node:test';
import assert from 'node:assert/strict';
import {deal,people,readQuotes} from '../ui/quotes.mjs';
const id=n=>n.toString(16).padStart(16,'0'),local='local-'+'a'.repeat(64);
const file=(quotes,books={b1:{title:'潮汐笔记',author:'阿岸',read:'101'},b2:{title:'江畔来信',local}})=>({kind:'haoduoyu-reading-quotes',version:1,books,quotes});
const one=(n,more={})=>({id:id(n),book:n%2?'b1':'b2',text:'现编的第 '+n+' 句话。',count:1000+n,from:'weread',...more});

test('只收对得上格式的；坏的一条跳过，整份不对就当没有',()=>{
  for(const bad of [null,[],'x',{},{...file([]),version:2},{...file([]),kind:'别的'},{...file([]),quotes:{}}])assert.equal(readQuotes(bad),null);
  const got=readQuotes(file([one(1),one(1),one(2,{from:'tutor',count:999}),one(3,{text:'短'}),one(4,{text:'长'.repeat(121)}),one(5,{book:'没有'}),one(6,{count:0}),one(7,{from:'别处'}),
    one(8,{text:'带换行\n的一句话。'}),one(9,{id:'<b>'}),null,one(10,{text:'  前后有空的一句。 '})]));
  assert.deepEqual(got.quotes.map(q=>[q.id,q.count]),[[id(1),1001],[id(2),0],[id(10),1010]]);
  assert.equal(got.quotes[2].text,'前后有空的一句。');
  assert.deepEqual(got.books.get('b2'),{title:'江畔来信',author:'',read:'',local,cover:''});
  assert.equal(readQuotes(file([one(1)],{b1:{title:'没有编号'}})).quotes.length,0);
  assert.equal(readQuotes(file(Array.from({length:6000},(_,n)=>one(n)))).quotes.length,5000);
});
test('同一天不变，换天才换；点换一句也算看过；全部轮完前不重复',()=>{
  const {quotes}=readQuotes(file(Array.from({length:40},(_,n)=>one(n))));
  let state,seen=[];
  for(let day=0;seen.length<40;day++){
    let got=deal(quotes,state,'第'+day+'天');
    assert.deepEqual(deal(quotes,got.state,'第'+day+'天'),got);
    seen.push(got.quote.id);state=JSON.parse(JSON.stringify(got.state));
    if(day%3===0&&seen.length<40){got=deal(quotes,state,'第'+day+'天',true);seen.push(got.quote.id);state=got.state;}
  }
  assert.equal(new Set(seen).size,40);
  const again=deal(quotes,state,'新一轮');
  assert.notEqual(again.quote.id,seen.at(-1));
  assert.equal(again.state.round,1);
  assert.equal(again.state.seen.length,1);
  // 新加的句子马上排得进来，删掉的不留在账上。
  const more=[...quotes.slice(5),{id:id(99),book:'b1',text:'新来的一句。',count:0}];
  assert.equal(deal(more,{...state,round:0},'后来').quote.id,id(99));
  assert.ok(deal(more,{...state,round:0},'后来').state.seen.length<=36);
});
test('各台设备次序一样；尽量不连着出自同一本；只有一句、存坏了也不出错',()=>{
  const {quotes}=readQuotes(file(Array.from({length:30},(_,n)=>one(n))));
  assert.equal(deal(quotes,undefined,'甲').quote.id,deal(quotes.toReversed(),{},'甲').quote.id);
  let state,last='';
  for(let n=0;n<20;n++){const got=deal(quotes,state,''+n);assert.notEqual(got.quote.book,last);last=got.quote.book;state=got.state;}
  assert.equal(deal([],state,'x').quote,null);
  const single=quotes.slice(0,1);
  assert.equal(deal(single,deal(single,{},'a').state,'b').quote.id,single[0].id);
  for(const bad of ['坏',[],{seen:'x',round:'y',id:3}])assert.ok(deal(quotes,bad,'甲').quote);
});
test('人数写法',()=>{assert.deepEqual([860,9999,10000,12999,130211].map(people),['860 人','9999 人','1 万人','1.2 万人','13 万人']);});
