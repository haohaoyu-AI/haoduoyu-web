import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {publicEncrypt} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setup,dbOf,ownerOf,digest,read,stopped} from './control.mjs';
import {readDiary,same} from '../scripts/cloudflare-publish.mjs';
const sqlFiles=[
  ['0033_recordings','08387a98f532c821c32daf8c8cd5a106253e4464207396d101096835661c6d0a'],
  ['0034_drive_archive','5cc08533a1308990fc86ee175f7cb89a5169f37391eb984c6e4498e76b7e8bfd'],
  ['0035_audit_bootstrap_index','2a97ffdf52da16c2b2490deca7866eaaac040d1af9c714510329f4c4ca74f976']
];
const ddl=sqlFiles.flatMap(([file,hash])=>{
  const text=read('drizzle/'+file+'.sql');
  assert.equal(digest(text),hash);
  return text.split('--> statement-breakpoint').map(x=>x.trim());
});
assert.equal(ddl.length,7);
const index=ddl.at(-1);
const catalog="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name IN ('d1_migrations','__drizzle_migrations','matrix_recordings','matrix_recording_segments','matrix_recordings_user_day','matrix_recordings_user_updated','matrix_drive_archive','matrix_drive_archive_calendar','matrix_audit_bootstrap') ORDER BY name";
const maxRow='SELECT max(rowid) AS n, EXISTS (SELECT 1 FROM matrix_audit WHERE rowid<1) AS nonpositive FROM matrix_audit';
const present="SELECT 1 AS present FROM pragma_index_list('matrix_audit') WHERE name='matrix_audit_bootstrap' AND partial=1 AND EXISTS (SELECT 1 FROM pragma_index_info('matrix_audit_bootstrap') WHERE seqno=0 AND name='action')";
const indexes="PRAGMA index_list('matrix_audit')",columns="PRAGMA index_info('matrix_audit_bootstrap')";
const count="SELECT count(*) AS n FROM matrix_audit INDEXED BY matrix_audit_bootstrap WHERE action='auth.bootstrap'";
const proof="SELECT u.id,a.actor FROM (SELECT entity_id,actor FROM matrix_audit INDEXED BY matrix_audit_bootstrap WHERE action='auth.bootstrap' LIMIT 2) a LEFT JOIN matrix_users u ON u.id=a.entity_id";
const explain="EXPLAIN QUERY PLAN "+proof;
const allowed=new Set([catalog,maxRow,present,indexes,columns,count,proof,explain]);
const normalized=stmt=>stmt.trim().replace(/;$/,'').replace(/ IF NOT EXISTS /,' ').replace(/\s+/g,' ');
export function database(ctx,version,allowCreate=false) {
  const id=dbOf(version),root='https://api.cloudflare.com/client/v4/accounts/'+ctx.accountId+'/d1/database/'+id;
  let written=false;
  async function request(path,sql){
    assert.ok(['','/time_travel/bookmark','/query'].includes(path));
    if(path==='/query'){
      if(!allowed.has(sql)){
        assert.ok(allowCreate&&ctx.fixed.purpose==='index'&&sql===index&&!written);
        written=true;
      }
    } else assert.equal(sql,undefined);
    const res=await fetch(root+path,{method:sql?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+ctx.token,'Content-Type':'application/json'},body:sql?JSON.stringify({sql}):undefined});
    assert.equal(res.status,200);
    const envelope=await res.json();
    assert.equal(envelope.success,true);
    return envelope.result;
  }
  async function query(sql){
    const results=await request('/query',sql);
    assert.equal(results.length,1);
    const result=results[0];
    assert.equal(result.success,true);
    if(sql===index) {
      const {rows_read,rows_written}=result.meta;
      assert.ok(Number.isSafeInteger(rows_read)&&Number.isSafeInteger(rows_written));
      return {rows_read,rows_written};
    }
    assert.ok(Array.isArray(result.results));
    return result.results;
  }
  return {id,query,info:()=>request(''),bookmark:()=>request('/time_travel/bookmark')};
}
export async function structure(db) {
  const schema=await db.query(catalog);
  // Unknown migration ledgers and similarly named/conflicting objects require human review.
  assert.ok(schema.length===6||schema.length===7);
  for(const statement of ddl.slice(0,schema.length)){
    const name=/^CREATE (?:TABLE|INDEX) IF NOT EXISTS .([a-z_]+)./.exec(statement)[1];
    const matches=schema.filter(row=>row.name===name);
    assert.equal(matches.length,1);
    assert.equal(normalized(matches[0].sql),normalized(statement));
  }
  return schema.length===7;
}
async function exactIndex(db) {
  const list=(await db.query(indexes)).filter(item=>item.name==='matrix_audit_bootstrap');
  assert.equal(list.length,1);assert.equal(list[0].unique,0);assert.equal(list[0].partial,1);
  const cols=await db.query(columns);
  assert.equal(cols.length,1);assert.equal(cols[0].name,'action');assert.equal(cols[0].seqno,0);
  assert.deepEqual(await db.query(present),[{present:1}]);
}
export async function checkIdentity(ctx,version,db=database(ctx,version)){
  await exactIndex(db);
  assert.deepEqual(await db.query(count),[{n:1}]);
  const steps=await db.query(explain);
  assert.ok(steps.some(row=>/SEARCH matrix_audit USING INDEX matrix_audit_bootstrap/.test(row.detail)));
  assert.ok(!steps.some(row=>/SCAN matrix_audit/.test(row.detail)));
  const owner=ownerOf(version);
  assert.deepEqual(await db.query(proof),[{id:owner,actor:'user:'+owner}]);
}
export async function measure(db) {
  const info=await db.info();
  assert.equal(info.uuid,db.id);assert.ok(info.name&&info.version==='production');
  assert.ok(Number.isSafeInteger(info.file_size)&&info.file_size>0&&info.file_size<500000000-1048576);
  const [{n,nonpositive}]=await db.query(maxRow);
  assert.ok(Number.isSafeInteger(n)&&n>0&&n<=10000&&nonpositive===0);
  return n;
}
async function perform(stage) {
  const ctx=await setup(stage),env=process.env;
  const before=await readDiary(ctx.api,ctx.pin);
  ownerOf(before.version);
  const db=database(ctx,before.version,stage==='index');
  const exists=await structure(db);
  const n=await measure(db);
  const record={run:env.GITHUB_RUN_ID,source:ctx.pin.commit,deployment:ctx.pin.deployment,
    registration:ctx.fixed.registration,verified:ctx.fixed.verifiedRun,existing:exists};
  const receipt=digest(JSON.stringify(record));
  const file=env.RUNNER_TEMP+'/bookmark.enc';
  if(stage==='bookmark'){
    const {bookmark}=await db.bookmark();
    assert.ok(typeof bookmark==='string'&&bookmark.length>20);
    const time=new Date().toISOString();
    const encrypted=publicEncrypt({key:read('.github/one-off/bookmark-public.pem'),oaepHash:'sha256'},
      Buffer.from(JSON.stringify({bookmark,time,db:db.id,receipt})));
    writeFileSync(file,encrypted,{flag:'wx',mode:0o600});
    appendFileSync(env.GITHUB_OUTPUT,'evidence='+receipt+'\nsealed='+digest(encrypted)+'\n');
    console.log(JSON.stringify({stage:'bookmark_secured',time,existing:exists,upperBound:n}));
    return;
  }
  assert.equal(stage,'index');
  assert.equal(receipt,env.EVIDENCE);
  assert.match(env.ARTIFACT_ID,/^[1-9][0-9]+$/);
  assert.equal(env.SEALED,digest(readFileSync(file)));
  same(await readDiary(ctx.api,ctx.pin),before);
  const usage=exists?null:await db.query(index);
  console.log(JSON.stringify({stage:exists?'already_present':'created',usage}));
  assert.ok(await structure(db));
  await checkIdentity(ctx,before.version,db);
  same(await readDiary(ctx.api,ctx.pin),before);
  console.log(JSON.stringify({stage:'index_and_owner_verified',...record}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  perform(process.argv[2]).catch(stopped);
