// 整份备份越长越大时也要导得完：D1 单条结果有上限，本地模拟器不拦，这里按比例缩小后自己拦。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {digest,stable} from '../src/security.mjs';
import {exportBackup} from '../src/backup.mjs';

const LIMIT=6_000_000,at='2026-12-26T00:00:00.000Z';
/** 单条结果超过上限就按 D1 的原话报错；calls 按免费版的算法数，一次 batch 算一次。 */
function limitedDb(db,{limit=LIMIT,before}={}) {
  const seen={calls:0,largest:0};
  const check=result=>{
    const size=Buffer.byteLength(JSON.stringify(result.results??[]));
    if(size>limit)throw Error('D1_ERROR: D1 query result exceeded the maximum response size limit of 50 MB');
    seen.largest=Math.max(seen.largest,size);return result;
  };
  const wrap=(raw,sql)=>({raw,sql,bind:(...args)=>wrap(raw.bind(...args),sql),
    async all(){seen.calls++;await before?.(sql,seen);return check(await raw.all());},
    async run(){seen.calls++;return raw.run();},
    async first(){return (await this.all()).results[0]??null;}});
  return {seen,prepare:sql=>wrap(db.prepare(sql),sql),
    async batch(list){seen.calls++;return (await db.batch(list.map(item=>item.raw))).map(check);}};
}
async function setup(t) {
  const app=await fixture(t),owner=(await app.db.prepare('SELECT id FROM matrix_users').first()).id,token='hdys_'+randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'合成服务器',digest(token),'[]','["service:server"]',at).run();
  const env=db=>({DB:db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner});
  const download=db=>worker.fetch(new Request(app.origin+'/api/v1/backup',{headers:{Authorization:'Bearer '+token}}),env(db));
  const add=async rows=>{
    for(let i=0;i<rows.length;i+=100)await app.db.batch(rows.slice(i,i+100).map(([actor,key,value])=>app.db.prepare(
      'INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)').bind(actor,key,digest(value),value,at)));
  };
  // 成批的合成行用一句 SQL 造，逐条插会很慢。
  const fill=(prefix,n,chars)=>app.db.prepare(`WITH RECURSIVE i(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM i WHERE n<?)
    INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at)
    SELECT ?,?||n,printf('%064d',n),'"'||replace(hex(zeroblob(?)),'00','鱼')||n||'"',200,? FROM i`).bind(n,'user:'+owner,prefix,chars,at).run();
  return {...app,owner,download,add,fill};
}

test('a table larger than one D1 result still exports in full, with the same digest and rows',async t=>{
  const app=await setup(t),other=randomUUID();
  // 大行；单行就比一页大；跨过一页行数上限的许多小行；换行、引号、表情和控制符。
  await app.fill('big-',280,30000);
  await app.fill('huge-',1,600000);
  await app.fill('small-',4300,1);
  await app.add([
    ['user:'+app.owner,'marks',JSON.stringify('引号"\\换行\n🐟\u0001')],
    // 别人的录音回执和没有归属的回执都不能带出去。
    ['recording-archive-site',digest('recording:'+randomUUID()),'null'],['recording-archive-folder','synthetic-folder','{}'],
    ['review-publication:'+other,'other','{}']]);
  const db=limitedDb(app.db),response=await app.download(db);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-type'),'application/json');
  const text=await response.text(),{data:backup}=JSON.parse(text);
  assert.ok(Buffer.byteLength(text)>25_000_000,'large enough to be sent while it is still being read');
  assert.equal(backup.sha256,digest(JSON.stringify(stable(backup.data))));
  const rows=backup.data.tables.idempotency,expected=await app.db.prepare('SELECT count(*) AS n FROM matrix_idempotency').first();
  assert.equal(rows.length,expected.n-3);
  assert.equal(new Set(rows.map(row=>row.actor+' '+row.key)).size,rows.length);
  assert.ok(rows.some(row=>row.key==='huge-1')&&!rows.some(row=>row.actor.startsWith('recording-archive')||row.key==='other'));
  const object=await exportBackup(app.db,{todoUserId:app.owner,workspaceOwner:true});
  assert.deepEqual(backup.data.tables,object.data.tables);
  assert.equal(backup.data.format,object.data.format);
  assert.ok(db.seen.calls<=50,'D1 calls '+db.seen.calls);
});

test('a change is retried while the backup can still be reread; a later one breaks the download instead of passing as a good backup',async t=>{
  const app=await setup(t);
  await app.fill('big-',110,30000);
  const bump=()=>app.db.prepare('UPDATE matrix_control SET revision=revision+1 WHERE id=1').run();
  let early=0;
  const retried=await app.download(limitedDb(app.db,{before:async sql=>{if(/actor IN \(\?,\?\)/.test(sql)&&!early++)await bump();}}));
  assert.equal(early,2);
  assert.equal(retried.status,200);
  const good=JSON.parse(await retried.text()).data;
  assert.equal(good.sha256,digest(JSON.stringify(stable(good.data))));
  assert.equal(good.data.source_revision,(await app.db.prepare('SELECT revision FROM matrix_control').first()).revision);
  // 大到要边读边发的，回话以后才变就来不及重读了。
  await app.fill('more-',180,30000);
  const logged=t.mock.method(console,'error',()=>{});
  const broken=await app.download(limitedDb(app.db));
  assert.equal(broken.status,200);
  await bump();
  let received='';
  await assert.rejects(async()=>{for await(const chunk of broken.body)received+=Buffer.from(chunk).toString();});
  assert.ok(received.length>0);
  assert.throws(()=>JSON.parse(received));
  assert.ok(!received.includes('sha256'));
  assert.equal(logged.mock.callCount(),1);
});

test('a read failure names only the step and kind, never the database wording or content',async t=>{
  const app=await setup(t);
  t.mock.method(console,'error',()=>{});
  const response=await app.download(limitedDb(app.db,{before:sql=>{if(/actor IN \(\?,\?\)/.test(sql))throw Error('D1_ERROR: D1 query result exceeded the maximum response size limit of 50 MB 私人内容');}}));
  assert.equal(response.status,500);
  assert.deepEqual((await response.json()).error,{code:'BACKUP_READ_FAILED',message:'备份读取失败：receipts，单条结果太大'});
});
