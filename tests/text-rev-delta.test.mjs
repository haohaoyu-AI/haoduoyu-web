// 回退包：新写的每一版都存整篇；已经写下的「只存改动处」的版本，历史和每日接回照样读得出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './harness.mjs';
import {storeFor} from '../src/storage.mjs';
import {textReplace,originalTextHash,archivedTranscript,resolveRevisions} from '../src/text-replace.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';
import {beijingDay,shift} from '../src/lib/time.mjs';

const say=n=>Array.from({length:n},(_,i)=>`第${i}句：🐟合成的「呵呵」散步记录${i}号，说完就走。\n`).join('');
async function setup(t) {
  const app=await fixture(t),owner=(await app.db.prepare('SELECT id FROM matrix_users').first()).id;
  const date=shift(beijingDay(Date.now()),-3),id=randomUUID(),actor='diary-input:'+owner,prefix='orig-rev:recording:'+id+':';
  const env={DIARY_PAGE:'1',RECORDING_LIBRARY:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:'t'.repeat(40)};
  const session='s'.repeat(64),grant={session,userId:owner},exec=(sql,...args)=>app.db.prepare(sql).bind(...args).run();
  await exec('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',session,owner,new Date(Date.now()+3600000).toISOString());
  await exec(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,business_day,day_basis,status,transcript,version,created_at,updated_at)
    VALUES(?,?,'long','app','合成录音',?,?,'recording','done',?,1,?,?)`,id,owner,Date.now(),date,say(40),Date.now(),Date.now());
  const ask=async(method,url,body,db=app.db)=>(await (await textReplace(db,new Request(app.origin+url,{method,
    ...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})}),env,grant)).json()).data;
  const day=async()=>(await app.db.prepare('SELECT business_day FROM matrix_recordings WHERE id=?').bind(id).first()).business_day;
  const text=async()=>(await app.db.prepare('SELECT transcript FROM matrix_recordings WHERE id=?').bind(id).first()).transcript;
  const set=(field,value)=>exec(`UPDATE matrix_recordings SET ${field}=? WHERE id=?`,value,id);
  // 每次都另存一份改前全文，当作标准答案。
  const kept=[];
  async function edit(n,new_text='贺贺',old_text='呵呵') {
    const before=await text(),at=await day();
    const done=await ask('POST','/api/v1/assistant/text-replace',{date:at,id,kind:'recording',old_text,new_text,
      expected_hash:originalTextHash('recording',id,at,before),context_before:`第${n}句：🐟合成的「`,context_after:'」散'});
    kept.push(before);
    // 写下来的是整篇；再按网站回退前的规则改成「只存改动处」，后面的读法测试照跑。
    const list=await rows(),now=list.at(-1),last=list.at(-2);
    assert.equal(now.previous_text,before);
    if(last&&last.new_hash===now.previous_hash&&!(now.drive_state==='done'&&last.drive_state!=='done'))
      await rewrite(now.rev,({previous_text:_,...row})=>({...row,previous_text_from:row.rev-1}));
    return done;
  }
  const rows=async()=>(await app.db.prepare('SELECT key,response_json FROM matrix_idempotency WHERE actor=? AND key>=? AND key<? ORDER BY key').bind(actor,prefix,prefix+'~').all())
    .results.map(row=>({key:row.key,...JSON.parse(row.response_json)}));
  const history=async db=>ask('GET',`/api/v1/assistant/text-replace?date=${await day()}&id=${id}&kind=recording`,undefined,db);
  const rewrite=(rev,change)=>app.db.prepare('SELECT response_json FROM matrix_idempotency WHERE actor=? AND key=?').bind(actor,prefix+String(rev).padStart(6,'0')).first()
    .then(row=>exec('UPDATE matrix_idempotency SET response_json=? WHERE actor=? AND key=?',JSON.stringify(change(JSON.parse(row.response_json))),actor,prefix+String(rev).padStart(6,'0')));
  return {...app,owner,id,date,kept,edit,rows,history,rewrite,set,text};
}
const fulls=rows=>rows.map(row=>typeof row.previous_text==='string');
// 旧格式：每一版都带整篇。
const oldStyle=(item,previous_text)=>{const {kind,id,date,rev,previous_hash,new_hash,previous_text:_,previous_text_from:__,...rest}=item;
  return {kind,id,date,rev,previous_hash,new_hash,previous_text,...rest};};

test('只有第一版带整篇，历史接口给出的内容和每版都存整篇时逐字相同，备份恢复后也一样',async t=>{
  const app=await setup(t);
  // 新词长短不一、含表情，后面各版的下标都会挪动；同一处还会反复改。
  for(const [n,word] of [[30,'贺'],[2,'贺贺先生🐠'],[17,'荷荷'],[0,'🐟'],[39,'鹤鹤鹤'],[21,'贺贺']])await app.edit(n,word);
  await app.edit(17,'呵呵','荷荷');await app.edit(17,'和和');
  const rows=await app.rows();
  assert.deepEqual(fulls(rows),[true,...Array(7).fill(false)]);
  assert.ok(rows.slice(1).every((row,i)=>JSON.stringify(row).length<900&&row.previous_text_from===i+1));
  const seen=await app.history();
  assert.equal(seen.revision_count,8);
  assert.equal(JSON.stringify(seen.revisions),JSON.stringify(rows.map(({key:_,...row},i)=>oldStyle(row,app.kept[i]))));
  assert.equal(seen.current_hash,rows.at(-1).new_hash);
  const target=await fixture(t,{bootstrap:false}),backup=await exportBackup(app.db);
  await restoreIntoEmptyDatabase(target.db,backup,{allowEmptyRestore:true});
  assert.deepEqual(await app.history(target.db),seen);
});

test('旧格式照读，新改动接在旧格式后面；原文经别的途径变过或改了归属日期，就重新存整篇',async t=>{
  const app=await setup(t);
  await app.edit(1);await app.edit(2);
  for(const rev of [1,2])await app.rewrite(rev,row=>oldStyle(row,app.kept[rev-1]));
  await app.edit(3);
  await app.set('transcript',(await app.text())+'别处补了一句。');
  await app.edit(4);await app.edit(5);
  await app.set('business_day',shift(app.date,-1));
  await app.edit(6);await app.edit(7);
  assert.deepEqual(fulls(await app.rows()),[true,true,false,true,false,true,false]);
  assert.deepEqual((await app.history()).revisions.map(row=>row.previous_text),app.kept);
});

test('链条对不上时明说、不给错的文字，后面有整篇的版本照常给',async t=>{
  const app=await setup(t);
  for(const n of [1,2,3])await app.edit(n);
  await app.set('transcript',(await app.text())+'尾巴');
  for(const n of [4,5])await app.edit(n);
  const good=(await app.history()).revisions;
  const broken=async(rev,change)=>{
    const was=(await app.rows())[rev-1];
    await app.rewrite(rev,change);
    const seen=(await app.history()).revisions;
    await app.rewrite(rev,()=>{const {key:_,...row}=was;return row;});
    return seen;
  };
  const nulls=seen=>seen.map(row=>row.previous_text===null);
  // 下标错一位、改动处的字被动过、第一版整篇被动过、哈希被动过。
  for(const [rev,change,expected] of [
    [2,row=>({...row,index:row.index+1}),[false,false,true,false,false]],
    [2,row=>({...row,new_text:'别的'}),[false,false,true,false,false]],
    [1,row=>({...row,previous_text:row.previous_text+'多'}),[true,true,true,false,false]],
    [2,row=>({...row,previous_hash:'0'.repeat(64)}),[false,true,true,false,false]],
  ]) {
    const seen=await broken(rev,change);
    assert.deepEqual(nulls(seen),expected);
    for(const [i,row] of seen.entries()) {
      if(expected[i])assert.match(row.previous_text_error,/没有通过核对/);
      else {assert.equal(row.previous_text,app.kept[i]);assert.ok(!('previous_text_error' in row));}
    }
  }
  assert.deepEqual((await app.history()).revisions,good);
  // 中间少一版也不能硬接。
  const list=(await app.rows()).slice(0,3);
  assert.deepEqual(resolveRevisions([list[0],list[2]]).map(text=>text===null),[false,true]);
});

test('归档后第一次改词也存整篇，每日接回取到的仍是归档那一刻的原文；推不出来就报错，不当成没改过',async t=>{
  const app=await setup(t),store=storeFor(app.db),read=()=>archivedTranscript(store,app.owner,app.id);
  await app.edit(1);await app.edit(2);
  assert.equal(await read(),null);
  await app.set('drive_state','done');
  const archived=await app.text();
  await app.edit(3);await app.edit(4);
  assert.deepEqual(fulls(await app.rows()),[true,false,true,false]);
  assert.equal(await read(),archived);
  // 就算这一版没有整篇，也能从前面推。
  await app.rewrite(3,({previous_text:_,...row})=>({...row,previous_text_from:2}));
  assert.equal(await read(),archived);
  await app.rewrite(2,row=>({...row,index:row.index+1}));
  await assert.rejects(read,error=>error.status===409&&error.code==='DIARY_TRANSFER_CONFLICT');
});
