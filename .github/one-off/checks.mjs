import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {writeFileSync} from 'node:fs';
import {createCipheriv,publicEncrypt,randomBytes,createHash} from 'node:crypto';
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
const statements={
 users:"SELECT count(*) AS n,sum(id=?) AS matching FROM matrix_users",
 actions:"SELECT action,count(*) AS n FROM matrix_audit GROUP BY action"
};
let stage='input',rows=0;
const emit=info=>console.log('OWNERPROOF '+JSON.stringify({stage,...info}));
try{
 const {CF_TOKEN:token,CF_ACCOUNT:accountId,CF_WORKER:workerName,GITHUB_REF,GITHUB_RUN_ATTEMPT,GITHUB_REPOSITORY}=process.env;
 assert.ok(token&&/^[a-f0-9]{32}$/.test(accountId)&&workerName==='haoduoyu-prod');
 assert.equal(GITHUB_REF,'refs/heads/ops/one-off-422-ownerproof');
 assert.equal(GITHUB_RUN_ATTEMPT,'1');
 assert.equal(GITHUB_REPOSITORY,'haohaoyu-AI/haoduoyu-web');
 const pin=read('.github/releases/login-diary-422.json');
 assert.equal(digest(pin),'0170c1068adaaeb479801ae292f86cbe3dc6cec2ae0e5d29aeb73ff43714941b');
 const api=client({token,accountId,workerName},fetch,30000,true);
 const before=await readDiary(api,JSON.parse(pin));
 const db=dbOf(before.version),owner=ownerOf(before.version);
 assert.equal(digest(owner),'1459fb8067d83fa2006f4603d62317e04f3f3ca5e8ae028cb206a0e18720793f');
 emit({online314:true,latest315:true,versionsOff:true,bothOwnersMatch:true,dbMatch:true,publicOff:true,privateArchiveOff:true,loginOff:true});
 async function get(key){
  stage=key;
  const sql=statements[key];
  assert.ok(/^(SELECT |PRAGMA index_(?:list|info)\(|EXPLAIN QUERY PLAN SELECT )/.test(sql)&&!sql.includes(';'));
  const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/d1/database/'+db+'/query',{
   method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},redirect:'error',
   signal:AbortSignal.timeout(15000),body:JSON.stringify({sql,...(key==='users'?{params:[owner]}:{})})});
  const v=await res.json();
  if(!res.ok||!v.success){
   const code=v.errors?.[0]?.code;
   emit({status:res.status,code:Number.isInteger(code)?code:null,unauthorized:/not authorized/i.test(v.errors?.[0]?.message)});
   throw Error();
  }
  const [r]=v.result;
  assert.ok(v.result.length===1&&r.success&&Array.isArray(r.results));
  rows+=r.meta.rows_read;
  assert.ok(r.meta.rows_written===0&&Number.isSafeInteger(rows)&&rows<10000);
  return r.results;
 }

 const [u]=await get('users');
 emit({unique:u.n===1,matches:u.matching===1});
 assert.ok(u.n===1&&u.matching===1);
 const actions=await get('actions');
 const key=randomBytes(32),iv=randomBytes(12);
 const cipher=createCipheriv('aes-256-gcm',key,iv);
 const data=Buffer.concat([cipher.update(JSON.stringify(actions)),cipher.final()]);
 const wrapped=publicEncrypt({key:read('.github/one-off/action-pub.pem'),oaepHash:'sha256'},key);
 writeFileSync(process.env.RUNNER_TEMP+'/action-counts.enc',Buffer.concat([wrapped,iv,cipher.getAuthTag(),data]),{mode:0o600,flag:'wx'});
 let total=0,bootstrap=0,suspects=0,unclassified=0;
 for(const {action,n} of actions){
  assert.ok(typeof action==='string'&&Number.isSafeInteger(n)&&n>0);
  total+=n;
  const canonical=action.toLowerCase().normalize('NFKC').replace(/[^a-z0-9一-龥]/g,'');
  if(action==='auth.bootstrap')bootstrap+=n;
  if(/boot|setup|init|register|signup|install|owner|provision|onboard|seed|admincreate|createadmin|usercreate|createuser|建站|初始化|注册|开户|安装|首设|导入用户/.test(canonical))suspects+=n;
  else if(!/^(?:auth\.(?:login|logout|password_changed)|(?:api_key|account|article|ai[-_]|review|diary|daily|memos?|recording|drive|widget|todo|tag|note|work|content|publication|focus|observation|mcp|oauth|platform|snapshot|profile|draft|stats|backup|benchmark|schedule|publish|export|analytics|report|alert|metric|body|reminder|archive|voice|label|rules|segment|prompt|title|transcript|audio|idea|rating|record|inspiration|clip|material|score|task|video|category|comment|event|project|performance|post|diagnos)[a-z0-9._-]*|(?:POST|PUT|PATCH|DELETE) \/(?:articles|accounts|api-keys|daily-metrics|observations|reviews|rules|metrics|profiles|snapshots|notes|todos|reports|review|assets|workbench|memos|recordings|dashboard|publications|tags|categories)(?:\/[^?]*)?)$/.test(action))unclassified++;
 }
 emit({groups:actions.length,total,bootstrap,suspects,unclassified,rows});
 assert.equal(bootstrap+suspects,0);emit({manualClassificationRequired:unclassified>0});
 stage='done';
 same(await readDiary(api,JSON.parse(pin)),before);
 emit({unchanged:true,rows});
}catch{emit({stopped:true});process.exitCode=1}
