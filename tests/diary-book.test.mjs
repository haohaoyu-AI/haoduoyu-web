import test from 'node:test';
import assert from 'node:assert/strict';
import {localCopies,localFirst,withinTime} from '../web/core/local-first.mjs';
import {allowBook,checkBook,currentBook,forgetBook,loadTexts,monthCounts,openBook,recentDiaries,rowsOfDay,rowsOfMonth,searchBook,undatedRows,
  withText} from '../web/diary-book.mjs';
import {dayData,todayCopy} from '../web/diary-data.mjs';

const wait=ms=>new Promise(resolve=>{setTimeout(resolve,ms);});
const failed=()=>Object.assign(new Error('没连上'),{code:'NETWORK_UNAVAILABLE'});

test('先显示手机里存的，网站的到了再换；网站先到就不再画旧的',async()=>{
  const seen=[],show=(value,saved)=>seen.push([value,saved]);
  assert.deepEqual(await localFirst({read:async()=>'旧',load:async()=>{await wait(10);return '新';},show}),{value:'新'});
  assert.deepEqual(seen.splice(0),[['旧',true],['新',false]]);
  await localFirst({read:async()=>{await wait(20);return '旧';},load:async()=>'新',show});
  await wait(30);
  assert.deepEqual(seen.splice(0),[['新',false]]);
  const kept=await localFirst({read:async()=>'旧',load:async()=>{throw failed();},show});
  assert.deepEqual([kept.value,kept.error.code],['旧','NETWORK_UNAVAILABLE']);
  await assert.rejects(localFirst({read:async()=>undefined,load:async()=>{throw failed();},show}),/没连上/);
  const stop=new AbortController(),left=localFirst({signal:stop.signal,read:async()=>{await wait(5);return '旧';},
    load:async()=>{await wait(10);return '新';},show});
  seen.length=0;stop.abort();
  await assert.rejects(left,error=>error.name==='AbortError');
  assert.deepEqual(seen,[],'离开以后不再画');
});

test('连着但不回应：到点就按没连上算，并把那次请求中断',async()=>{
  let given;
  await assert.rejects(withinTime(signal=>{given=signal;return new Promise(()=>{});},20),error=>error.code==='NETWORK_UNAVAILABLE');
  assert.equal(given.aborted,true);
  assert.equal(await withinTime(async()=>'好',20),'好');
});

// 一个只有目录和正文两个接口的假网站。
function site(t,rows) {
  const before=globalThis.fetch,asked=[],state={version:1,rows,down:false,closed:false};
  t.after(async()=>{globalThis.fetch=before;await forgetBook();});
  const mark=row=>'m'+row.body.length+row.title;
  const pack=row=>[row.id,row.date,row.title,row.score??null,mark(row)];
  globalThis.fetch=async url=>{
    const path=decodeURIComponent(String(url)).replace('/api/v1/drive-archive/diaries','');
    asked.push(path);
    if(state.down)throw new TypeError('断网');
    if(state.closed)return Response.json({error:{code:'NOT_FOUND',message:'没有'}},{status:404});
    if(path.startsWith('/catalog')) {
      const version='v'+state.version,known=path.split('version=')[1];
      if(known===version)return Response.json({data:{version,unchanged:true}});
      if(known&&state.delta)return Response.json({data:{version,changed:state.delta.changed.map(pack),removed:state.delta.removed}});
      return Response.json({data:{version,items:state.rows.map(pack)}});
    }
    const ids=path.split('ids=')[1].split(',');
    return Response.json({data:{items:state.rows.filter(row=>ids.includes(row.id)).map(row=>({id:row.id,mark:mark(row),body:row.body,summary:row.body.slice(0,4)}))}});
  };
  return {state,asked};
}
const sample=()=>[{id:'a',date:'2021-05-01',title:'甲',body:'海边有一座灯塔。'},{id:'b',date:'2021-05-01',title:'乙',body:'第二篇正文'},
  {id:'c',date:'2021-06-03',title:'灯塔',body:'第三篇正文'},{id:'d',date:null,title:'丁',body:'没写日期'}];

test('目录取一次就能翻年月、点开、搜标题；正文要看哪几篇取哪几篇，不重复取',async t=>{
  await forgetBook();
  const {asked}=site(t,sample());
  assert.equal(await checkBook(),true);
  assert.deepEqual(monthCounts('2021').filter(row=>row.count),[{month:'2021-05',count:2},{month:'2021-06',count:1}]);
  assert.deepEqual([rowsOfMonth('2021-05').length,rowsOfDay('2021-05-01').length,undatedRows().length],[2,2,1]);
  assert.deepEqual(recentDiaries('2021-06-03').map(row=>row.id),['b','a']);
  assert.equal(withText(rowsOfMonth('2021-06')[0]).waiting,true);
  await Promise.all([loadTexts(rowsOfMonth('2021-05')),loadTexts(rowsOfMonth('2021-05'))]);
  await loadTexts(rowsOfMonth('2021-05'));
  assert.equal(asked.filter(path=>path.startsWith('/texts')).length,1);
  assert.equal(withText(rowsOfDay('2021-05-01').find(row=>row.id==='a')).body,'海边有一座灯塔。');
  const part=await searchBook('灯塔');
  assert.deepEqual([part.complete,part.items.map(row=>[row.id,row.match_field])],[false,[['c','title'],['a','body']]]);
  await loadTexts([...rowsOfMonth('2021-06'),...undatedRows()]);
  assert.equal((await searchBook('灯塔')).complete,true,'每篇都存过，就不用再问网站');
  // 半分钟内不重复问；离开再开只带版本号问一句。
  asked.length=0;
  assert.equal(await checkBook(),false);
  assert.deepEqual(asked,[]);
  assert.equal(await checkBook({force:true}),false);
  assert.deepEqual(asked,['/catalog?version=v1']);
});

test('撤下的、改过的一联网就从手机里删掉；没连上时照旧能看',async t=>{
  await forgetBook();
  const {state}=site(t,sample());
  await checkBook();
  await loadTexts([...rowsOfMonth('2021-05'),...rowsOfMonth('2021-06')]);
  state.down=true;
  await assert.rejects(checkBook({force:true}),error=>error.code==='NETWORK_UNAVAILABLE');
  assert.equal(withText(rowsOfDay('2021-05-01')[0]).waiting,undefined);
  const changed={...state.rows[0],body:'改过的正文更长一些。'};
  Object.assign(state,{down:false,version:2,rows:[changed,...state.rows.slice(2)],delta:{changed:[changed],removed:['b']}});
  assert.equal(await checkBook({force:true}),true);
  assert.deepEqual(rowsOfDay('2021-05-01').map(row=>[row.id,withText(row).waiting]),[['a',true]],'旧正文不再显示');
  const saved=await localCopies.get('diary/text/2021-05');
  assert.equal(saved,undefined);
  assert.equal((await localCopies.get('diary/text/2021-06')).length,1,'没动的不用重取');
  assert.doesNotMatch(JSON.stringify(await localCopies.get('diary/catalog')),/"b"/);
  await loadTexts(rowsOfDay('2021-05-01'));
  assert.equal(withText(rowsOfDay('2021-05-01')[0]).body,changed.body);
  state.closed=true;
  await assert.rejects(checkBook({force:true}),error=>error.status===404);
  assert.equal(currentBook(),null);
  assert.deepEqual(await localCopies.keys('diary/'),[],'整个关掉，手机里一篇不留');
  assert.equal(await openBook(),null);
});

test('另一个窗口已按新目录清理过，这边晚到的正文不能把撤下的写回手机',async t=>{
  await forgetBook();
  site(t,sample());
  await checkBook();
  const saved=await localCopies.get('diary/catalog');
  await localCopies.put('diary/catalog',{...saved,version:'更新的版本'});
  await loadTexts(rowsOfMonth('2021-05'));
  assert.equal(await localCopies.get('diary/text/2021-05'),undefined);
});

test('日记页关掉清空以后，清空之前发出去的读取晚到了，目录和正文都不再存回手机',async t=>{
  const {state,asked}=site(t,sample()),answer=globalThis.fetch;
  for(const late of ['/catalog','/texts']) {
    await forgetBook();
    globalThis.fetch=answer;
    if(late==='/texts')await checkBook();
    let release;
    const parked=new Promise(resolve=>{release=resolve;});
    globalThis.fetch=async url=>{const value=await answer(url);if(String(url).includes(late))await parked;return value;};
    const reading=late==='/texts'?loadTexts(rowsOfMonth('2021-05')):checkBook();
    await new Promise(resolve=>setImmediate(resolve));
    await forgetBook();
    release();await reading;
    assert.deepEqual(await localCopies.keys('diary/'),[],late);
    assert.equal(currentBook(),null);
  }
  globalThis.fetch=answer;
  // 正要离开的那一页接着往下读，也不再去问。
  allowBook(false);asked.length=0;
  assert.equal(await checkBook({force:true}),false);
  await loadTexts([{id:'a',date:'2021-05-01'}]);
  assert.deepEqual([asked,await localCopies.keys('diary/')],[[],[]]);
  // 再打开时从头取，不受刚才那次影响。
  allowBook(true);
  assert.equal(await checkBook(),true);
  assert.equal(currentBook().rows.length,state.rows.length);
});

test('断网打开今天这页：录音、打字稿用手机里存的那份（分数和小标题 2026-12-16 起由 diary-meta 单独读）',async t=>{
  const before=globalThis.fetch;t.after(()=>{globalThis.fetch=before;});
  globalThis.fetch=async()=>{throw new TypeError('断网');};
  const today='2026-12-16',kept=async()=>({input:{text:'打的字'},recordings:[{id:'site'}]});
  const data=await dayData({date:today,today,kept},new AbortController().signal);
  assert.deepEqual([data.input.text,data.recordings[0].id],['打的字','site']);
  assert.equal('title' in data || 'score' in data,false);
  assert.ok(data.warnings.length);
  const blank=await dayData({date:today,today},new AbortController().signal);
  assert.deepEqual([blank.input,blank.recordings],[null,[]]);
});

test('存进手机的今天那份不带归档录音的文字和播放地址',()=>{
  const archive={id:'archive:x',business_day:'2026-12-10',title:'归档标题',preview:'归档文字',audio:[{url:'/secret'}]};
  const site={id:'site',business_day:'2026-12-10',title:'网站录音',preview:'一句',transcript:'全文'};
  const copy=todayCopy('2026-12-16',{recordings:[archive,site],input:null});
  assert.doesNotMatch(JSON.stringify(copy),/归档标题|归档文字|secret/);
  assert.deepEqual(copy.recordings,[site]);
});

test('同机旧目录及另一窗口写回的旧副本不能替另一位主人打开日记',async()=>{
  await forgetBook();
  const catalog={version:'old',fullAt:Date.now(),items:[['id','2026-01-01','synthetic',7,'mark']]};
  await localCopies.put('diary/catalog',catalog);
  await localCopies.put('diary/'+'a'.repeat(64)+'/catalog',catalog);
  allowBook(true,'b'.repeat(64));
  assert.equal(await openBook(),null);
  allowBook(false);
  assert.equal(await openBook(),null);
  allowBook(true,'a'.repeat(64));
  assert.equal((await openBook()).version,'old');
  await forgetBook();
  allowBook(true);
});
