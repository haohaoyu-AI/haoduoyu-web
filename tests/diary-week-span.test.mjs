import test from 'node:test';
import assert from 'node:assert/strict';
import {state,runtime} from '../web/core/state.mjs';
import {readWeeklies,weeklyBetween,weekliesLoaded} from '../web/diary-weekly.mjs';

test('周小结跨空白年份只读有稿区间，后到的更早月份只补缺口，退出不再接收旧目录',async t=>{
  const old=globalThis.fetch, original=state.me;
  t.after(()=>{ globalThis.fetch=old; state.me=original; runtime.sessionEpoch++; });
  state.me={id:'synthetic',login:true};
  runtime.sessionEpoch++;
  const weeks=['1991-01-07','2011-08-01','2025-12-29','2026-01-05','2026-12-21'];
  const reads=[], since='2001-01-01', end='2026-12-27';
  let gate;
  globalThis.fetch=async path=>{
    const url=new URL(path,'https://fixture.invalid');
    assert.equal(url.pathname,'/api/v1/assistant/weekly');
    const from=url.searchParams.get('from'),to=url.searchParams.get('to');
    reads.push([from,to]);
    if(!from){
      if(gate)await gate.promise;
      return Response.json({data:{items:weeks.map(week=>({week,version:1}))}});
    }
    assert.ok(from<=to&&Date.parse(to)-Date.parse(from)<=360*86400000);
    const found=weeks.filter(week=>week>=from&&week<=to);
    assert.ok(found.length,'目录显示为空的年份不逐年读取');
    return Response.json({data:{items:found.map(week=>({week,version:1,markdown:'合成周小结'}))}});
  };
  assert.equal(await readWeeklies(since,end),true);
  assert.deepEqual(weeklyBetween(since,end).map(row=>row.week),weeks.slice(1).reverse());
  assert.equal(reads.length,3);
  assert.equal(await readWeeklies(since,end),false);
  assert.equal(reads.length,3);
  const earlier='1991-01-01';
  assert.equal(await readWeeklies(earlier,end),true);
  assert.equal(reads.length,5);
  assert.deepEqual(weeklyBetween(earlier,end).map(row=>row.week),[...weeks].reverse());
  assert.ok(weekliesLoaded(earlier,end));
  assert.ok(reads.at(-1)[1]<since);
  gate=Promise.withResolvers();
  const delayed=readWeeklies('1900-01-01',end);
  runtime.sessionEpoch++;
  state.me=null;
  gate.resolve();
  assert.equal(await delayed,false);
  assert.deepEqual(weeklyBetween(earlier,end),[]);
  assert.equal(weekliesLoaded(earlier,end),false);
  assert.equal(reads.length,6);
});
