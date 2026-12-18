import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {admitService} from '../src/site-login.mjs';
import {digest,stable} from '../src/security.mjs';
import {exportBackup} from '../src/backup.mjs';
import {fixture,applyFixtureMigrations} from './harness.mjs';

test('0035 indexes only bootstrap events without changing backups or service ownership',async t=>{
  const {db,origin}=await fixture(t,{migrationCount:35}); // through 0034
  const owner=(await db.prepare('SELECT id FROM matrix_users').first()).id;
  const env={DAILY_NOTES_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,MEMOS_OWNER_ID:owner};
  const token='hdys_'+randomBytes(32).toString('hex'),stamp=new Date().toISOString();
  await db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'synthetic',digest(token),'[]','["service:server"]',stamp).run();

  // Measure the statement actually issued by the service gate.
  let query;
  const observed={batch:statements=>db.batch(statements),prepare(sql){
    if(sql.includes("'auth.bootstrap'"))query=sql;
    return db.prepare(sql);
  }};
  const verify=()=>admitService(observed,new Request(origin+'/api/v1/backup',{headers:{Authorization:'Bearer '+token}}),'/backup',env);
  assert.equal((await verify()).service.userId,owner);
  async function backupContent() {
    const {data,sha256}=await exportBackup(db);
    assert.equal(sha256,digest(JSON.stringify(stable(data))));
    const {exported_at,...content}=data;
    assert.ok(Number.isFinite(Date.parse(exported_at)));
    return content;
  }
  const original=await backupContent();
  await applyFixtureMigrations(db,{through:36});
  assert.deepEqual(await backupContent(),original);
  const migration=await readFile(new URL('../drizzle/0035_audit_bootstrap_index.sql',import.meta.url),'utf8');
  const index='matrix_audit_bootstrap';
  const catalog=await db.prepare('SELECT sql FROM sqlite_schema WHERE type=\'index\' AND name=?').bind(index).first();
  assert.match(catalog.sql,/WHERE `action` = 'auth\.bootstrap'$/);

  // Rehearse removal and reapplication only in this disposable local fixture.
  await db.prepare('DROP INDEX matrix_audit_bootstrap').run();
  await db.prepare(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<99999)
    INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at)
    SELECT 'test-'||i,'synthetic','synthetic.event','item-'||i,'{}',? FROM seq`).bind(stamp).run();
  assert.equal((await db.prepare('SELECT count(*) AS n FROM matrix_audit').first()).n,100000);
  async function measure(){
    const plan=(await db.prepare('EXPLAIN QUERY PLAN '+query).all()).results.map(row=>row.detail);
    const {results,meta}=await db.prepare(query).all();
    assert.deepEqual(results,[{id:owner,actor:'user:'+owner}]);
    return {plan,rows:meta.rows_read,bytes:meta.size_after};
  }
  const before=await measure();
  const {meta}=await db.prepare(migration).run();
  const after=await measure();
  assert.ok(before.rows>=100000);
  assert.ok(after.plan.some(line=>line.includes(index)));
  assert.ok(after.rows<=4);
  t.diagnostic(JSON.stringify({before,after,creation:{read:meta.rows_read,written:meta.rows_written,ms:meta.duration}}));
  await db.prepare(migration).run();
  assert.equal((await verify()).service.userId,owner);
  const orphan=randomUUID();
  await db.prepare("INSERT INTO matrix_audit VALUES(?,?,'auth.bootstrap',?,'{}',?)")
    .bind(randomUUID(),'user:'+orphan,orphan,stamp).run();
  assert.equal((await db.prepare(query).all()).results.length,2);
  await assert.rejects(verify(),{status:503,code:'CONFIGURATION'});
  await db.prepare('DROP INDEX matrix_audit_bootstrap').run();
  await assert.rejects(verify(),{status:503,code:'CONFIGURATION'});
});
