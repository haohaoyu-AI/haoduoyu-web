import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {client,readDiary,same} from '../scripts/cloudflare-publish.mjs';
const read=p=>readFileSync(p,'utf8');
const digest=x=>createHash('sha256').update(x).digest('hex');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function dbOf(version) {
  const binding=version.bindings.find(b=>b.type==='d1'&&b.name==='DB');
  assert.match(binding.id,uuid);
  assert.equal(digest(binding.id),'03c21f9b65dcdea905a8b82ebf21edd882f80d443907ed134952021ab5e48a81');
  return binding.id;
}
export function ownerOf(version) {
  const values=['DAILY_NOTES_OWNER_ID','MEMOS_OWNER_ID','PUBLIC_BUSINESS_USER_ID'].map(
    name=>version.bindings.find(b=>b.name===name&&b.type==='plain_text')?.text);
  assert.match(values[0],uuid);
  assert.ok(values.every(id=>id===values[0]));
  return values[0];
}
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
const indexes="PRAGMA index_list('matrix_audit')",columns="PRAGMA index_info('matrix_audit_bootstrap')";
const count="SELECT count(*) AS n FROM matrix_audit INDEXED BY matrix_audit_bootstrap WHERE action='auth.bootstrap'";
const proof="SELECT u.id,a.actor FROM (SELECT entity_id,actor FROM matrix_audit INDEXED BY matrix_audit_bootstrap WHERE action='auth.bootstrap' LIMIT 2) a LEFT JOIN matrix_users u ON u.id=a.entity_id";
const explain="EXPLAIN QUERY PLAN "+proof;
const normalized=stmt=>stmt.trim().replace(/;$/,'').replace(/ IF NOT EXISTS /,' ').replace(/\s+/g,' ');
const probe=read('src/site-login.mjs').match(/const index=await db\.prepare\(`(SELECT 1 AS present FROM pragma_index_list[^\x60]+)`\)\.first/)[1];
const inspect="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name='matrix_audit_bootstrap'";
const check="SELECT u.id IS NOT NULL AS linked,u.id=? AS owned,a.actor='user:'||u.id AS acting FROM (SELECT entity_id,actor FROM matrix_audit INDEXED BY matrix_audit_bootstrap WHERE action='auth.bootstrap' LIMIT 2) a LEFT JOIN matrix_users u ON u.id=a.entity_id";
const statements={inspect,indexes,columns,probe,count,explain,check};
let stage='input',rows=0;
const emit=info=>console.log('READ35 '+JSON.stringify({stage,...info}));
try{
 const {CF_TOKEN:token,CF_ACCOUNT:accountId,CF_WORKER:workerName,GITHUB_REF,GITHUB_RUN_ATTEMPT,GITHUB_REPOSITORY}=process.env;
 assert.ok(token&&/^[a-f0-9]{32}$/.test(accountId)&&workerName==='haoduoyu-prod');
 assert.equal(GITHUB_REF,'refs/heads/ops/one-off-422-read0035');
 assert.equal(GITHUB_RUN_ATTEMPT,'1');
 assert.equal(GITHUB_REPOSITORY,'haohaoyu-AI/haoduoyu-web');
 const pin=read('.github/releases/login-diary-422.json');
 assert.equal(digest(pin),'0170c1068adaaeb479801ae292f86cbe3dc6cec2ae0e5d29aeb73ff43714941b');
 const api=client({token,accountId,workerName},fetch,30000,true);
 const before=await readDiary(api,JSON.parse(pin));
 const db=dbOf(before.version),owner=ownerOf(before.version);
 emit({online314:true,latest315:true});
 async function get(key){
  stage=key;
  const sql=statements[key];
  assert.ok(/^(SELECT |PRAGMA index_(?:list|info)\(|EXPLAIN QUERY PLAN SELECT )/.test(sql)&&!sql.includes(';'));
  const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/d1/database/'+db+'/query',{
   method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},redirect:'error',
   signal:AbortSignal.timeout(15000),body:JSON.stringify({sql,...(key==='check'?{params:[owner]}:{})})});
  const v=await res.json();
  if(!res.ok||!v.success){
   const code=v.errors?.[0]?.code;
   emit({status:res.status,code:Number.isInteger(code)?code:null,unauthorized:/not authorized/i.test(v.errors?.[0]?.message)});
   throw Error();
  }
  const [r]=v.result;
  assert.ok(v.result.length===1&&r.success&&Array.isArray(r.results));
  rows+=r.meta.rows_read;
  assert.ok(r.meta.rows_written===0&&Number.isSafeInteger(rows)&&rows<3000);
  return r.results;
 }
 const schema=await get('inspect'),obj=schema[0];
 const correct=schema.length===1&&obj.type==='index'&&obj.tbl_name==='matrix_audit'&&normalized(obj.sql)===normalized(index);
 emit({found:schema.length,correct,quoteOnly:!!obj&&normalized(obj.sql).replace(/["\x60]/g,'')===normalized(index).replace(/["\x60]/g,'')});
 assert.ok(correct);
 const list=(await get('indexes')).filter(i=>i.name==='matrix_audit_bootstrap');
 emit({matches:list.length,nonunique:list[0]?.unique===0,partial:list[0]?.partial===1});
 const cols=await get('columns');
 emit({oneAction:cols.length===1&&cols[0]?.name==='action'&&cols[0]?.seqno===0});
 const app=await get('probe');
 emit({present:app.length===1&&app[0].present===1,exact:JSON.stringify(app)==='[{"present":1}]'});
 const counts=await get('count');
 assert.ok(Number.isSafeInteger(counts[0]?.n));
 emit({bootstrap:counts[0].n,exact:JSON.stringify(counts)==='[{"n":1}]'});
 try{
 const plan=await get('explain');
 const search=plan.some(r=>/SEARCH matrix_audit USING INDEX matrix_audit_bootstrap/.test(r.detail));
 const scan=plan.some(r=>/SCAN matrix_audit/.test(r.detail));
 emit({steps:plan.length,search,scan,usesIndex:plan.some(r=>/matrix_audit_bootstrap/.test(r.detail)),covering:plan.some(r=>/COVERING INDEX/.test(r.detail))});
 }catch{emit({planUnavailable:true})}
 const data=await get('check');
 emit({one:data.length===1,linked:data[0]?.linked===1,owner:data[0]?.owned===1,actor:data[0]?.acting===1});
 stage='done';
 same(await readDiary(api,JSON.parse(pin)),before);
 emit({unchanged:true,rows});
}catch{emit({stopped:true});process.exitCode=1}
