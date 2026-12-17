import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {publicEncrypt} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {client,readDiary,same} from '../scripts/cloudflare-publish.mjs';
import {dbOf,ownerOf,digest,read} from './control.mjs';
import {database,structure,checkIdentity,measure} from './index.mjs';

const evidence='21bc31bfd22250f3b2cb756881aa6540c43c6827633bcd4ea2f936d9011b130a';
const migration='efed1597-1afe-4aa5-8e8a-d6ba7eb4f108';
const userDigest='1459fb8067d83fa2006f4603d62317e04f3f3ca5e8ae028cb206a0e18720793f',createdDigest='69a993de1e9a7b34806777cef0edef6b7d206baab69060cb498070b75f64efcf';
const registration='d45d24d61a8ae286472936a41eb15d2a24e28bcf';
const insert=read('.github/one-off/insert.sql');
const actions='SELECT action,count(*) AS n FROM matrix_audit GROUP BY action';
const user='SELECT created_at FROM matrix_users WHERE id=? AND (SELECT count(*) FROM matrix_users)=1';
const witness="SELECT count(*) AS n FROM matrix_audit WHERE id=? AND actor='user:'||? AND action='auth.bootstrap' AND entity_id=? AND created_at=? AND json_extract(detail_json,'$.evidence_sha256')=?";
const root='https://api.cloudflare.com/client/v4';
const {CF_ACCOUNT:account,CF_WORKER:workerName,CF_TOKEN:token}=process.env;
const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
let stage='preflight',used=false,rows=0;
const require=x=>assert.ok(x);
async function quota(){
  const date=new Date().toISOString().slice(0,10);
  const query='query {viewer {accounts(filter:{accountTag:"'+account+'"}){d1AnalyticsAdaptiveGroups(limit:2,filter:{date_geq:"'+date+'",date_leq:"'+date+'"}){sum{rowsRead rowsWritten} dimensions{date}}}}}';
  const response=await fetch(root+'/graphql',{method:'POST',redirect:'error',headers,body:JSON.stringify({query}),signal:AbortSignal.timeout(20000)});
  const report=await response.json();
  if(response.status===403||report.errors?.some(e=>/not authorized|forbidden|permission|does not have access|not allowed|access denied|not enabled/i.test(e.message))) {
    console.log('D1_ANALYTICS_PERMISSION_UNKNOWN');
  }else{
    require(response.ok&&!report.errors?.length);
    const rows=report.data.viewer.accounts[0].d1AnalyticsAdaptiveGroups;
    require(rows.length===1&&rows[0].dimensions.date===date);
    const {rowsRead,rowsWritten}=rows[0].sum;
    require(Number.isSafeInteger(rowsRead)&&Number.isSafeInteger(rowsWritten)&&rowsRead>=0&&rowsWritten>=0);
    console.log('QUOTA '+JSON.stringify({date,rowsRead,rowsWritten,remaining:5000000-rowsRead}));
    stage='quota';require(rowsRead<=4000000&&rowsWritten<100000);
  }
}
const env=process.env,op=process.argv[2];
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
try {
  assert.equal(env.GITHUB_REPOSITORY,'haohaoyu-AI/haoduoyu-web');
  assert.equal(env.GITHUB_REF,'refs/heads/ops/one-off-422-attest');
  assert.equal(env.GITHUB_EVENT_NAME,'push');
  assert.equal(env.GITHUB_RUN_ATTEMPT,'1');
  assert.ok(['bookmark','attest'].includes(op));
  assert.equal(git('rev-parse','HEAD^'),registration);
  assert.equal(git('rev-parse','HEAD'),env.GITHUB_SHA);
  assert.equal(git('status','--porcelain'),'');
  assert.equal(digest(insert),'1e55b47a3e4c917d2b240f2bfd35827941f41837ab0775408975a7fcf5ae9700');
  const source=read('.github/releases/login-diary-422.json');
  assert.equal(digest(source),'0170c1068adaaeb479801ae292f86cbe3dc6cec2ae0e5d29aeb73ff43714941b');
  const pin=JSON.parse(source);
  require(account&&/^[a-f0-9]{32}$/.test(account)&&workerName==='haoduoyu-prod'&&token);
  const api=client({accountId:account,workerName,token},fetch,30000,true);
  const before=await readDiary(api,pin),v=before.version;
  const owner=ownerOf(v),dbid=dbOf(v);
  assert.equal(digest(owner),userDigest);
  const ctx={accountId:account,token,fixed:{purpose:'attest'}};
  const db=database(ctx,v,false);
  const receipt=digest(JSON.stringify({run:env.GITHUB_RUN_ID,head:env.GITHUB_SHA,evidence,migration,dbid}));
  const path=env.RUNNER_TEMP+'/bookmark.enc';
  if(op==='bookmark'){
    stage='bookmark';
    const {bookmark}=await db.bookmark();
    require(typeof bookmark==='string'&&bookmark.length>20);
    const time=new Date().toISOString();
    const sealed=publicEncrypt({key:read('.github/one-off/bookmark-public.pem'),oaepHash:'sha256'},
      Buffer.from(JSON.stringify({bookmark,time,db:dbid,receipt})));
    writeFileSync(path,sealed,{flag:'wx',mode:0o600});
    appendFileSync(env.GITHUB_OUTPUT,'evidence='+receipt+'\nsealed='+digest(sealed)+'\n');
    console.log(JSON.stringify({stage:'bookmark_secured',time}));
  } else {
    stage='sealed';
    assert.equal(receipt,env.EVIDENCE);
    assert.match(env.ARTIFACT_ID,/^[1-9][0-9]+$/);
    assert.equal(env.SEALED,digest(readFileSync(path)));
    stage='quota';
    await quota();
    async function query(sql,params=[]) {
      assert.ok([actions,user,insert,witness].includes(sql));
      if(sql===insert){
        assert.ok(!used&&stage==='insert'&&rows<10000);
        used=true;
      }
      const res=await fetch(root+'/accounts/'+account+'/d1/database/'+dbid+'/query',{
        method:'POST',headers,redirect:'error',body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(45000)});
      assert.equal(res.status,200);
      const packet=await res.json();
      require(packet.success&&packet.result.length===1);
      const [result]=packet.result;
      require(result.success);
      const {rows_read,rows_written,changes}=result.meta;
      require(Number.isSafeInteger(rows_read)&&Number.isSafeInteger(rows_written));
      rows+=rows_read;
      if(sql===insert){
        console.log(JSON.stringify({stage:'insert_receipt',changes,rows_read,rows_written}));
        require(changes===1&&rows_written===4);
      } else require(rows_written===0);
      require(rows<18000);
      return result.results;
    }
    stage='structure';
    require(await structure(db));
    require(await measure(db)<=5000);
    stage='owner';
    const users=await query(user,[owner]);
    assert.equal(users.length,1);
    const created=users[0].created_at;
    assert.equal(digest(created),createdDigest);
    stage='actions';
    const groups=await query(actions);
    assert.equal(digest(JSON.stringify(groups.map(({action,n})=>({action,n})).sort((a,b)=>a.action<b.action?-1:a.action>b.action?1:0))),
      'cd39062a4ab00f27ca71cc8b746e4d2df6c8f3d28a9aab3c743f9247b9df08c0');
    const ids=['DAILY_NOTES_OWNER_ID','PUBLIC_BUSINESS_USER_ID','MEMOS_OWNER_ID'].map(name=>v.bindings.find(b=>b.name===name).text);
    stage='reread';
    same(await readDiary(api,pin),before);
    const stamp=new Date().toISOString();
    stage='insert';
    await query(insert,[migration,evidence,stamp,...ids,created]);
    stage='witness';
    assert.deepEqual(await query(witness,[migration,owner,owner,stamp,evidence]),[{n:1}]);
    stage='postcheck';
    require(await structure(db));
    await checkIdentity(ctx,v,db);
    same(await readDiary(api,pin),before);
    console.log(JSON.stringify({stage:'attested_owner_verified',stamp,registration,evidence,statementRowsRead:rows}));
  }
} catch {
  console.error('STOPPED_STAGE_'+stage.toUpperCase());
  process.exitCode=1;
}
