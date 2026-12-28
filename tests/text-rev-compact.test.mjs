// 改词历史旧行瘦身：只改写能逐字、逐字节变回去的行，随时可停、可重复跑、可原样还原。全部是合成数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {fixture} from './harness.mjs';
import {storeFor} from '../src/storage.mjs';
import {originalTextHash,resolveRevisions,archivedTranscript} from '../src/text-replace.mjs';
import {planRows,run,BEFORE} from '../.github/scripts/compact-text-revisions.mjs';

const at='2026-12-20T12:00:00.000Z',date='2026-12-20',owner=randomUUID(),actor='diary-input:'+owner;
const start=n=>Array.from({length:n},(_,i)=>`第${i}句🐟合成「呵呵」散步，换行\n引号"也有\\。`).join('');
/** 照旧格式造一条原文的历史：每一版都带整篇。steps 里 jump = 改词之前经别的途径变过，move = 改词之前改了归属日期，done = 归档以后。 */
function legacy(kind,id,steps,at='2026-12-20T12:00:00.000Z') {
  let text=start(60),day=date;const rows=[],texts=[];
  steps.forEach((step,i)=>{
    if(step.jump)text+='别处补了一句。';
    if(step.move)day=step.move;
    const old_text='呵呵',index=text.indexOf(old_text,(i*97)%800),new_text=step.word??'贺贺🐠',next=text.slice(0,index)+new_text+text.slice(index+old_text.length);
    const hash=value=>originalTextHash(kind,id,day,value),rev=i+1;
    const item={kind,id,date:day,rev,previous_hash:hash(text),new_hash:hash(next),previous_text:text,old_text,new_text,context_before:'「',context_after:'」',
      ...(kind==='recording'?{drive_state:step.done?'done':'pending',audio_store:'drive'}:{}),index,by:'key:synthetic',edited_at:at};
    rows.push({actor,key:`orig-rev:${kind}:${id}:${String(rev).padStart(6,'0')}`,request_hash:item.new_hash,response_json:JSON.stringify(item)});
    texts.push(text);text=next;
  });
  return {rows,texts};
}
const steps=(n,at={})=>Array.from({length:n},(_,i)=>({word:['贺','贺贺先生🐠','荷荷'][i%3],...at[i+1]}));
async function setup(t,groups) {
  const {db}=await fixture(t);
  await db.batch(groups.flatMap(group=>group.rows).map(row=>db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)')
    .bind(row.actor,row.key,row.request_hash,row.response_json,at)));
  const query=async(sql,params)=>db.prepare(sql).bind(...params).all();
  const table=async()=>(await query('SELECT rowid,* FROM matrix_idempotency ORDER BY rowid',[])).results;
  const history=async group=>{
    const prefix=group.rows[0].key.slice(0,-6);
    return resolveRevisions((await query('SELECT response_json FROM matrix_idempotency WHERE key>=? AND key<? ORDER BY key',[prefix,prefix+'~'])).results.map(row=>JSON.parse(row.response_json)));
  };
  return {db,query,table,history};
}

test('先看不改；分批改写时历史随时完整；重复跑不再改；还原后整张表逐字节一样',async t=>{
  const a=legacy('recording',randomUUID(),steps(12,{5:{jump:true},8:{done:true},9:{done:true},10:{done:true},11:{done:true},12:{done:true}}));
  const b=legacy('diary','synthetic-diary_1',steps(6)),c=legacy('archive_recording','synthetic-diary_1',steps(1));
  const {db,query,table,history}=await setup(t,[a,b,c]),before=await table();
  const archived=()=>archivedTranscript(storeFor(db),owner,JSON.parse(a.rows[0].response_json).id);
  assert.equal(await archived(),a.texts[7]);
  const seen=await run(query);
  // 12 版里第 1 版、第 5 版（接不上）、第 8 版（归档后第一次）留整篇，另两条各留第 1 版。
  assert.deepEqual([seen.texts,seen.rows,seen.rows_changed,seen.more,seen.kept],[3,19,14,false,{first:3,gap:1,archived:1}]);
  assert.deepEqual(await table(),before);
  let changed=0,rounds=0;
  for(;;) {
    const step=await run(query,{mode:'compact',maxRows:4});rounds++;changed+=step.rows_changed;
    for(const group of [a,b,c])assert.deepEqual(await history(group),group.texts);
    assert.equal(await archived(),a.texts[7]);
    if(!step.more)break;
  }
  assert.deepEqual([changed,rounds],[14,4]);
  const small=await table();
  assert.deepEqual(small.map(({response_json:_,...row})=>row),before.map(({response_json:_,...row})=>row));
  assert.equal(seen.bytes_saved,seen.bytes_before-(await run(query)).bytes_before);
  assert.deepEqual(small.filter(row=>row.key.includes(':diary:')).map(row=>JSON.parse(row.response_json).previous_text_from),[undefined,1,2,3,4,5]);
  assert.deepEqual([seen.unreadable,(await run(query)).unreadable],[0,0]);
  assert.equal((await run(query,{mode:'compact'})).rows_changed,0);
  assert.deepEqual(await table(),small);
  const back=await run(query,{mode:'restore',maxRows:5});
  assert.deepEqual([back.rows_changed,back.more],[5,true]);
  for(const group of [a,b,c])assert.deepEqual(await history(group),group.texts);
  assert.equal((await run(query,{mode:'restore'})).rows_changed,9);
  assert.deepEqual(await table(),before);
});

test('三种整篇一定留着：第一版、哈希接不上的那一版、归档后第一版；其余改写后逐字推得回来',()=>{
  const id=randomUUID(),cases={
    第一版:[steps(5),[1]],
    经别的途径变过:[steps(6,{4:{jump:true}}),[1,4]],
    改了归属日期:[steps(6,{3:{move:'2026-12-19'}}),[1,3]],
    归档后第一版:[steps(6,{4:{done:true},5:{done:true},6:{done:true}}),[1,4]],
    归档状态来回变:[steps(7,{3:{done:true},5:{done:true},6:{done:true}}),[1,3]],
    归档后第一版也接不上:[steps(6,{4:{jump:true,done:true},5:{done:true},6:{done:true}}),[1,4]],
    一开始就已归档:[steps(4,{1:{done:true},2:{done:true},3:{done:true},4:{done:true}}),[1]],
    三种都有:[steps(9,{3:{jump:true},6:{done:true},7:{done:true},8:{done:true,move:'2026-12-19'},9:{done:true}}),[1,3,6,8]],
  };
  for(const [name,[list,stay]] of Object.entries(cases)) {
    const {rows,texts}=legacy('recording',id,list),{updates}=planRows(rows,'compact');
    const changed=new Map(updates.map(item=>[item.key,item])),after=rows.map(row=>({...row,response_json:changed.get(row.key)?.to??row.response_json}));
    // 留下的行一个字节都没动，仍带着原来的整篇。
    assert.deepEqual(after.flatMap((row,i)=>row.response_json===rows[i].response_json?[i+1]:[]),stay,name);
    for(const rev of stay)assert.equal(JSON.parse(after[rev-1].response_json).previous_text,texts[rev-1],name);
    assert.ok(updates.every(item=>!('previous_text' in JSON.parse(item.to))),name);
    assert.deepEqual(resolveRevisions(after.map(row=>JSON.parse(row.response_json))),texts,name);
  }
});

test('新格式上线以后写的行，压缩和还原都不碰，隔多久还原都只涨回原来那么多',()=>{
  const old=legacy('diary','synthetic-diary_4',steps(4)).rows;
  const mixed=legacy('diary','synthetic-diary_4',steps(8)).rows.map((row,i)=>{
    if(i<4)return old[i];
    const {previous_text:_,...item}=JSON.parse(row.response_json);
    return {...row,response_json:JSON.stringify({...item,edited_at:BEFORE,previous_text_from:i})};
  });
  const apply=(rows,{updates})=>rows.map(row=>({...row,response_json:updates.find(item=>item.key===row.key)?.to??row.response_json}));
  const small=apply(mixed,planRows(mixed,'compact')),plan=planRows(small,'restore');
  assert.deepEqual([plan.updates.length,plan.kept],[3,{recent:4}]);
  assert.deepEqual(apply(small,plan),mixed);
  assert.deepEqual(planRows(legacy('diary','synthetic-diary_5',steps(3),BEFORE).rows,'compact').updates,[]);
});

test('还原后读回来核对按变大后的大小分批；只看不改时能数出推不出来的版本',async t=>{
  const a=legacy('diary','synthetic-diary_6',steps(6)),{db,query,table}=await setup(t,[a]),before=await table();
  await run(query,{mode:'compact'});
  // 一次最多取两行整篇那么多；还原以后读回来也不许超过。
  const readBytes=2*Buffer.byteLength(a.rows[5].response_json);let most=0;
  await run(async(sql,params)=>{
    const result=await query(sql,params);
    if(/^SELECT key,request_hash/.test(sql))most=Math.max(most,result.results.reduce((sum,row)=>sum+Buffer.byteLength(row.response_json),0));
    return result;
  },{mode:'restore',readBytes});
  assert.ok(most>0&&most<=readBytes,most+' / '+readBytes);
  assert.deepEqual(await table(),before);
  await run(query,{mode:'compact'});
  await db.prepare("UPDATE matrix_idempotency SET response_json=replace(response_json,'\"rev\":3','\"rev\":9') WHERE key LIKE '%000003'").run();
  assert.equal((await run(query)).unreadable,4);
});

test('核对不过的行原样保留',()=>{
  const {rows}=legacy('diary','synthetic-diary_2',steps(6));
  const edit=(i,change)=>rows.map((row,n)=>n===i?{...row,...change(JSON.parse(row.response_json),row)}:row);
  const json=item=>({response_json:JSON.stringify(item)});
  const keys=plan=>plan.updates.map(item=>Number(item.key.slice(-6)));
  assert.deepEqual(keys(planRows(rows,'compact')),[2,3,4,5,6]);
  // 整篇被动过一个字；下标不对；哈希列对不上；不是网站写出来的那种排版。
  for(const [i,change,left,kept] of [
    [2,item=>json({...item,previous_text:item.previous_text+'多'}),[2,5,6],{first:1,unverified:1,gap:1}],
    [2,item=>json({...item,index:item.index+1}),[2,3,5,6],{first:1,gap:1}],
    [2,()=>({request_hash:'0'.repeat(64)}),[2,4,5,6],{first:1,unverified:1}],
    [2,item=>({response_json:JSON.stringify(item,null,1)}),[2,4,5,6],{first:1,shape:1}],
  ]) {
    const plan=planRows(edit(i,change),'compact');
    assert.deepEqual([keys(plan),plan.kept],[left,kept]);
  }
  assert.deepEqual(keys(planRows(rows.filter((_,i)=>i!==2),'compact')),[2,5,6]);
});

test('写入途中行变了就停下；写完读回不对就把刚改的放回去；回话丢了但其实写成的不算错',async t=>{
  const a=legacy('diary','synthetic-diary_3',steps(5)),{query,table}=await setup(t,[a]),before=await table();
  await assert.rejects(run(async(sql,params)=>/^UPDATE/.test(sql)?{results:[],meta:{changes:0}}:query(sql,params),{mode:'compact'}),/^Error: ROW_CHANGED$/);
  assert.deepEqual(await table(),before);
  let reads=0;
  await assert.rejects(run(async(sql,params)=>{
    const result=await query(sql,params);
    if(/^SELECT key,request_hash/.test(sql)&&++reads===2)result.results[2].response_json=result.results[2].response_json.replace('"rev":3','"rev":4');
    return result;
  },{mode:'compact'}),/^Error: VERIFY_FAILED_AND_UNDONE$/);
  assert.deepEqual(await table(),before);
  const lost=async(sql,params)=>{const result=await query(sql,params);return /^UPDATE/.test(sql)?{results:[],meta:{changes:0}}:result;};
  assert.equal((await run(lost,{mode:'compact'})).rows_changed,4);
});

test('运行单默认只看不改，只能手动运行，钥匙只给那一步',()=>{
  const text=readFileSync(new URL('../.github/workflows/compact-text-revisions.yml',import.meta.url),'utf8');
  assert.match(text,/on:\n  workflow_dispatch:/);
  assert.ok(!/\n  (?:push|schedule|pull_request)/.test(text));
  assert.match(text,/default: check/);
  assert.match(text,/if: github\.ref == 'refs\/heads\/main'/);
  assert.equal(text.split('secrets.').length,2);
});
