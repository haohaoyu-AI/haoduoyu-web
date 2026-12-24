// 日记录音接回的诊断记录本（src/diary-pair-probe.mjs）：只收固定阶段、数字状态和超时类别，别的一概不留。合成数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {pairProbe,probeText} from '../src/diary-pair-probe.mjs';

const secret='owner@example.invalid /drive/v3/files/SECRET?key=K 机密';
function fakeDb() {
  const writes=[];
  return {writes,prepare:sql=>({bind:(...args)=>({run:async()=>{writes.push({sql,args});}})})};
}

test('记录本只留固定阶段和数字：错误原文、多余字段、乱写的阶段和状态都进不来',()=>{
  assert.throws(()=>pairProbe('别的路'),TypeError);
  const probe=pairProbe('hourly',{open:3,pick:1});
  probe.at(secret);probe.at('__proto__');probe.at('acl');
  for(const junk of [secret,'403',403.5,99,600,null,undefined,{status:403}])probe.seen(junk);
  probe.seen(200);probe.seen(204);probe.seen(403);probe.seen(500);
  const error=Object.assign(new Error(secret),{status:503,code:'DRIVE_UNAVAILABLE',url:secret,headers:{authorization:secret},cause:new Error(secret)});
  const detail=probe.record(error);
  assert.deepEqual({...detail,ms:0},{v:1,route:'hourly',result:'failed',stage:'acl',code:503,reason:'unavailable',http:403,lost:null,ok:2,open:3,pick:1,ms:0});
  assert.ok(detail.ms>=0&&detail.ms<=600000);
  assert.equal(JSON.stringify(detail).includes('SECRET'),false);
  // 错误的 code 不在固定名单里：只记 other，不把那串字存下来；status 不是数字或不在 400–599：一律 500。
  for(const [thrown,code,reason] of [[Object.assign(new Error(secret),{status:418,code:secret}),418,'other'],[new TypeError(secret),500,'other'],
    [Object.assign(new Error('x'),{status:'503 '+secret,code:'AUDIO_NOT_FOUND'}),500,'mismatch'],[Object.assign(new Error('x'),{status:200}),500,'other'],
    [null,500,'other'],[secret,500,'other'],[Object.assign(new Error('x'),{status:409,code:'DIARY_TRANSFER_CONFLICT'}),409,'conflict'],
    [Object.assign(new Error('x'),{status:403,code:'DIARY_AUDIO_RESTRICTED'}),403,'restricted'],[Object.assign(new Error('x'),{status:404,code:'toString'}),404,'other']]) {
    const got=pairProbe('manual').record(thrown);
    assert.deepEqual([got.result,got.code,got.reason,got.open,got.pick],['failed',code,reason,null,null]);
    assert.equal(JSON.stringify(got).includes('SECRET'),false);
  }
  // 候选数、第几条只收小的非负整数。
  for(const bad of [secret,-1,1.5,1000,NaN,'2'])assert.deepEqual([pairProbe('hourly',{open:bad,pick:bad}).record('paired').open,pairProbe('hourly',{open:bad,pick:bad}).record('paired').pick],[null,null]);
  // 没等到回话：只分超时和连不上，只留头一个。
  const slow=pairProbe('receipt');
  slow.lost(new DOMException(secret,'TimeoutError'));slow.lost(new TypeError(secret));
  assert.equal(slow.record(new Error('x')).lost,'timeout');
  const aborted=pairProbe('receipt');aborted.lost(new DOMException(secret,'AbortError'));
  assert.equal(aborted.record(new Error('x')).lost,'timeout');
  const cut=pairProbe('receipt');cut.lost(secret);
  assert.equal(cut.record(new Error('x')).lost,'network');
  // 成功：不带失败的阶段。
  const fine=pairProbe('manual');fine.at('write');fine.seen(200);
  assert.deepEqual([fine.record('paired').stage,fine.record('paired').code,fine.record('paired').result],['done',null,'paired']);
  assert.equal(fine.record('replayed').result,'failed','只认 paired 这一个成功字样');
});

test('给人看的那句话只由固定词和数字拼成',()=>{
  const words=/^日记录音接回 · (每小时自动|归档回执后自动|助理手动)( · 待接 \d+ 条，这次试从新往旧第 \d+ 条)? · (已接上|停在「(选取和库内预检|换令牌|根目录元数据|读共享名单|列目录|比对文件|最终写入)」：(等 Google 超时|连不上 Google|Google 回 \d{3}|和登记的规矩对不上|库内核对没过|可能含敏感字样|没拿到可用的应答|出错)（网站回 \d{3}，之前 Google 答对 \d+ 次）)$/;
  const stages=['select','token','root','acl','list','check','write'],routes=['hourly','receipt','manual'];
  const errors=[Object.assign(new Error(secret),{status:503,code:'DRIVE_UNAVAILABLE'}),Object.assign(new Error(secret),{status:404,code:'AUDIO_NOT_FOUND'}),
    Object.assign(new Error(secret),{status:409,code:'DIARY_TRANSFER_CONFLICT'}),Object.assign(new Error(secret),{status:403,code:'DIARY_AUDIO_RESTRICTED'}),new RangeError(secret)];
  let n=0;
  for(const route of routes)for(const stage of stages)for(const error of errors)for(const mark of ['none','http','timeout','network']) {
    const probe=pairProbe(route,route==='hourly'?{open:5,pick:n%5}:{});
    probe.at(stage);
    if(mark==='http')probe.seen(400+n%200);
    if(mark==='timeout')probe.lost(new DOMException(secret,'TimeoutError'));
    if(mark==='network')probe.lost(new TypeError(secret));
    const text=probeText(probe.record(error));
    assert.match(text,words);assert.ok(text.length<=90,text);
    n++;
  }
  for(const route of routes)assert.match(probeText(pairProbe(route).record('paired')),words);
  assert.equal(probeText(pairProbe('hourly',{open:3,pick:0}).record('paired')),'日记录音接回 · 每小时自动 · 待接 3 条，这次试从新往旧第 1 条 · 已接上');
});

test('写库：固定行、覆盖不累加；每小时自动按第几条分行，最多 8 行；写不成不抛错',async()=>{
  const db=fakeDb();
  for(let pick=0;pick<30;pick++)await pairProbe('hourly',{open:30,pick}).save(db,Object.assign(new Error(secret),{status:503,code:'DRIVE_UNAVAILABLE'}));
  await pairProbe('receipt').save(db,'paired');await pairProbe('manual').save(db,'paired');await pairProbe('hourly').save(db,'paired');
  const ids=new Set(db.writes.map(write=>write.args[0]));
  assert.deepEqual([...ids].sort(),['diary-pair-probe:hourly:0','diary-pair-probe:hourly:1','diary-pair-probe:hourly:2','diary-pair-probe:hourly:3','diary-pair-probe:hourly:4',
    'diary-pair-probe:hourly:5','diary-pair-probe:hourly:6','diary-pair-probe:hourly:7','diary-pair-probe:manual','diary-pair-probe:receipt']);
  for(const {sql,args} of db.writes) {
    assert.match(sql,/^INSERT INTO matrix_audit\(id,actor,action,entity_id,detail_json,created_at\) VALUES\(\?,\?,\?,NULL,\?,\?\)\s+ON CONFLICT\(id\) DO UPDATE SET action=excluded\.action,detail_json=excluded\.detail_json,created_at=excluded\.created_at$/);
    assert.equal(args.length,5);assert.equal(args[1],'diary-pair-probe');
    assert.equal(args[2],probeText(JSON.parse(args[3])));
    assert.ok(Number.isFinite(Date.parse(args[4])));
    assert.equal(JSON.stringify(args).includes('SECRET'),false);
  }
  await pairProbe('manual').save({prepare() {throw new Error('down');}},'paired');
  await pairProbe('manual').save({prepare:()=>({bind:()=>({run:async()=>{throw new Error('busy');}})})},new Error('x'));
  await pairProbe('manual').save(null,'paired');
});
