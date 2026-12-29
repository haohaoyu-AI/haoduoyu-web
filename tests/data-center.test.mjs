// 数据管理中心：只给登录着的主人看；只读；数字要准；拿不到回执的写未核实，不许算正常。全部合成数据。
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import worker from '../dist/server/index.js';
import {DATA_CENTER_SCHEMA,D1_FREE,backupReceipt} from '../src/data-center.mjs';
import {digest} from '../src/security.mjs';
import {fixture,PASSWORD,USERNAME} from './harness.mjs';
import {DC_STALE_MS,dcAlertLevel,dcAssess,dcBackup,dcBytes,dcModules,dcWhen} from '../web/data-center-status.mjs';

const GET='/api/v1/data-center',CHECK=GET+'/check',RECEIPT=GET+'/receipts/backup';
const day=(offset=0)=>new Date(Date.now()+28800000+offset*86400000).toISOString().slice(0,10);
const iso=(ms=0)=>new Date(Date.now()+ms).toISOString();
const receipt=(more={})=>({at:iso(-60000),ok:true,place:'drive',bytes:7654321,verified:'passed',...more});

async function site(t,more={}) {
  const app=await fixture(t),origin=app.origin,owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',...more};
  const call=async(path,{method='GET',body,headers={},form}={})=>{
    const h=new Headers(headers);if(body!==undefined)h.set('Content-Type','application/json');if(form)h.set('Content-Type','application/x-www-form-urlencoded');
    const sent=form?new URLSearchParams(form).toString():body===undefined?undefined:JSON.stringify(body);
    const r=await worker.fetch(new Request(origin+path,{method,headers:h,redirect:'manual',body:sent}),env);
    const text=await r.text();let json;try {json=JSON.parse(text);} catch {}
    return {status:r.status,headers:r.headers,json,data:json?.data,code:json?.error?.code,text};
  };
  const login=async()=>{
    const r=await call('/api/v1/auth/login',{method:'POST',headers:{Origin:origin},body:{username:USERNAME,password:PASSWORD}});assert.equal(r.status,200,r.text);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    return {cookie,web:(method,path,body,more={})=>call(path,{method,body,headers:{Origin:origin,Cookie:cookie,'X-Public-Business':'1',...more}})};
  };
  const key=async(prefix,permissions)=>{
    const token=prefix+randomBytes(32).toString('hex');
    await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(randomUUID(),'合成钥匙-不该出现在页面里',digest(token),'[]',JSON.stringify(permissions),new Date().toISOString()).run();
    return token;
  };
  const withKey=(token,method,path,body)=>call(path,{method,body,headers:{Authorization:'Bearer '+token}});
  const rows=async id=>(await app.db.prepare('SELECT * FROM matrix_audit WHERE id=?').bind(id).all()).results;
  return {app,db:app.db,env,origin,owner,call,login,key,withKey,rows};
}
// 各模块放一点编的内容，条数都记在返回值里。
async function seed(s) {
  const {db,owner}=s,uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),batch=[];
  const sha=text=>createHash('sha256').update(text).digest('hex');
  for(let i=0;i<9;i++)batch.push(db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,weekday,title,score,body,category,duration_ms,transcript,organized,drive_path,audio_json,fingerprint)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind('1'+sha('d'+i).slice(0,32),'diary','obsidian',day(-2-i),'星期一','私密标题'+i,null,'私密日记正文'+i,null,null,null,null,'私密路径/日记'+i+'.md','[]',sha('b'+i)));
  for(let i=0;i<4;i++)batch.push(db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,weekday,title,score,body,category,duration_ms,transcript,organized,drive_path,audio_json,fingerprint)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind('2'+sha('r'+i).slice(0,32),'recording','dedao',day(-1-i),'星期一','私密录音'+i,null,null,'01',1000,'私密转写'+i,null,'私密路径/录音'+i,'[]',sha('r'+i)));
  // 站内录音 7 条：3 条进了 Drive，2 条等着（一条三天前的），1 条传失败，1 条转写失败；另有 1 条已删、1 条随手记不算等着。
  const rec=(i,{mode='diary',status='done',drive='done',ago=3600000,deleted=null}={})=>{
    const at=Date.now()-ago;
    batch.push(db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,error,transcript,audio_store,audio_type,audio_bytes,
      drive_state,drive_path,version,created_at,updated_at,deleted_at) VALUES(?,?,?,'web',?,?,60000,?,'recording',?,?,?,?,'audio/webm',1000,?,?,1,?,?,?)`)
      .bind(uid(i),owner,mode,'私密录音标题'+i,at,day(),status,status==='failed'?'TRANSCRIBE_FAILED':null,status==='done'?'私密转写内容'+i:null,drive==='done'?'drive':'buffer',drive,
        drive==='done'?'私密路径/'+i:null,at,at,deleted));
  };
  rec(1);rec(2);rec(3);rec(4,{drive:'pending',ago:2*3600000});rec(5,{drive:'pending',ago:3*86400000});rec(6,{drive:'failed'});
  rec(7,{status:'failed',drive:'none'});rec(8,{deleted:Date.now()});rec(9,{mode:'note',drive:'pending'});
  const noteAt=iso(-5*60000);
  for(let i=0;i<23;i++)batch.push(db.prepare('INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,1,?,?,?,?)')
    .bind(owner,uid(1000+i),i%4?'life':'work',day(),'私密碎碎念'+i,i+1,iso(-86400000),i===0?noteAt:iso(-3600000),i>=20?iso(-1000):null));
  for(let i=0;i<11;i++)batch.push(db.prepare('INSERT INTO matrix_todos(user_id,id,date,text,completed,version,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)')
    .bind(owner,uid(3000+i),day(),'私密待办'+i,i%2,iso(-7200000),iso(-7200000)));
  for(let i=0;i<3;i++)batch.push(db.prepare('INSERT INTO matrix_unscheduled_todos(user_id,id,text,completed,version,created_at,updated_at,deleted_at) VALUES(?,?,?,0,1,?,?,?)')
    .bind(owner,uid(3500+i),'私密待安排'+i,iso(-7200000),iso(-7200000),i===2?iso(-1000):null));
  const actor='diary-input:'+owner;
  for(let i=0;i<5;i++)batch.push(db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)')
    .bind(actor,'heart-entry:'+day(-1)+':'+uid(5000+i),sha('h'+i),JSON.stringify({text:'私密心灵交流'+i}),iso(-3600000*(i+1))));
  // 同一个人名下别的键（保存编号、一句话总结）不算心灵交流。
  batch.push(db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)').bind(actor,'heart-save:'+uid(5000),sha('s'),'{}',iso()));
  batch.push(db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)').bind(actor,'day-line:'+day(-1),sha('l'),'{}',iso()));
  // 日记补记代存：刚报到过，排着 2 份。
  batch.push(db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)').bind(actor,'delivery:heartbeat','-','{}',iso(-120000)));
  for(let i=0;i<2;i++)batch.push(db.prepare('INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)')
    .bind(actor,'outbox:'+sha('o'+i),sha('o'+i),JSON.stringify({text:'私密补记'+i}),iso(-600000*(i+1))));
  for(let i=0;i<6;i++)batch.push(db.prepare('INSERT INTO matrix_ai_reports(user_id,id,author,content,created_at) VALUES(?,?,?,?,?)').bind(owner,uid(7000+i),'合成作者','私密日报'+i,iso(-86400000*i-1000)));
  await db.batch(batch);
  return {diary:9,archived:4,recordings:7,notes:20,noteAt,todos:11,unscheduled:2,heart:5,reports:6};
}

test('表结构版本号和 drizzle 清单里最新一项一致（加了迁移要跟着改）',async()=>{
  const journal=JSON.parse(await readFile(new URL('../drizzle/meta/_journal.json',import.meta.url),'utf8'));
  assert.equal(DATA_CENTER_SCHEMA,journal.entries.at(-1).tag);
});

test('只给登录着的主人：没登录、后台钥匙、老凭证、助理钥匙都进不来；网站没开登录时整组不开',async t=>{
  const s=await site(t);
  for(const [method,path,body] of [['GET',GET],['POST',CHECK,{}],['PUT',RECEIPT,receipt()]]) {
    const r=await s.call(path,{method,body,headers:{Origin:s.origin,'X-Public-Business':'1'}});
    assert.equal(r.status,401,path);assert.equal(r.code,'LOGIN_REQUIRED');
  }
  const keys={archive:await s.key('hdys_',['service:archive']),erha:await s.key('hdys_',['service:erha']),xiaoxiaoyu:await s.key('hdys_',['service:xiaoxiaoyu']),
    diary:await s.key('hdys_',['service:diary']),recording:await s.key('hdys_',['service:recording']),server:await s.key('hdys_',['service:server']),
    legacy:await s.key('hdy_',['read','write']),assistant:await s.key('hdys_',['service:assistant:'+s.owner+':0:-'])};
  for(const [name,token] of Object.entries(keys)) {
    for(const [method,path,body] of [['GET',GET],['POST',CHECK,{}]]) {
      const r=await s.call(path,{method,body,headers:{Origin:s.origin,Authorization:'Bearer '+token,'X-Public-Business':'1'}});
      assert.equal(r.status,403,name+' '+path+' '+r.text);
    }
    if(name==='server')continue;
    const r=await s.withKey(token,'PUT',RECEIPT,receipt());
    assert.equal(r.status,403,name+' 报回执 '+r.text);
  }
  assert.equal((await s.rows('data-center:snapshot')).length,0);
  assert.equal((await s.rows('data-center:backup-receipts')).length,0);
  const owner=await s.login();
  assert.equal((await owner.web('GET',GET)).status,200);
  assert.equal((await owner.web('GET',GET+'?sql=select')).status,400);
  for(const method of ['POST','PUT','PATCH','DELETE'])assert.equal((await owner.web(method,GET,{})).status,405,method);
  for(const method of ['GET','PUT','DELETE'])assert.equal((await owner.web(method,CHECK,method==='GET'?undefined:{})).status,405,method);
  // 重新检查要从网站页面发：没有来源、没有页面标记的不收。
  assert.equal((await s.call(CHECK,{method:'POST',body:{},headers:{Cookie:owner.cookie,'X-Public-Business':'1'}})).status,403);
  assert.equal((await s.call(CHECK,{method:'POST',body:{},headers:{Cookie:owner.cookie,Origin:'https://evil.example','X-Public-Business':'1'}})).status,403);
  assert.equal((await s.call(CHECK,{method:'POST',body:{},headers:{Cookie:owner.cookie,Origin:s.origin}})).code,'CSRF');
  assert.equal((await s.rows('data-center:snapshot')).length,0);
  // 主人自己的登录也不能代备份程序报回执。
  assert.equal((await owner.web('PUT',RECEIPT,receipt())).status,403);
  const open={...s.env};delete open.LOGIN_REQUIRED;open.PUBLIC_BUSINESS_MODE='1';
  for(const [method,path,headers] of [['GET',GET,{Cookie:owner.cookie}],['POST',CHECK,{Cookie:owner.cookie}],['PUT',RECEIPT,{Authorization:'Bearer '+keys.server}]]) {
    const r=await worker.fetch(new Request(s.origin+path,{method,headers:{Origin:s.origin,'X-Public-Business':'1','Content-Type':'application/json',...headers},
      ...(method==='GET'?{}:{body:JSON.stringify(method==='PUT'?receipt():{})})}),open);
    assert.equal(r.status,404,path);assert.equal((await r.json()).error.code,'DATA_CENTER_CLOSED');
  }
});

test('MCP 连接器：读不到数据管理中心，也发不了检查和回执（没有为这一页给连接器多开权限）',async t=>{
  const s=await site(t),owner=await s.login();
  const verifier=randomBytes(32).toString('hex'),redirect='https://claude.ai/api/mcp/auth_callback';
  const ok=await s.call('/oauth/authorize',{method:'POST',headers:{Origin:s.origin,Cookie:owner.cookie},form:{response_type:'code',client_id:'claude-1',
    redirect_uri:redirect,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}});
  const token=(await s.call('/oauth/token',{method:'POST',form:{grant_type:'authorization_code',
    code:new URL(ok.headers.get('location')).searchParams.get('code'),code_verifier:verifier,redirect_uri:redirect}})).json.access_token;
  const tool=async(name,args)=>(await s.call('/mcp',{method:'POST',headers:{Authorization:'Bearer '+token},
    body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}})).json.result;
  assert.ok(!(await tool('list_notes',{date:day()})).isError);   // 连接器本身是通的
  assert.ok((await tool('api_request',{method:'GET',path:'/data-center'})).isError);
  assert.ok((await tool('api_request',{method:'POST',path:'/data-center/check',body:{},headers:{'X-Public-Business':'1'}})).isError);
  assert.ok((await tool('api_request',{method:'PUT',path:'/data-center/receipts/backup',body:receipt()})).isError);
  for(const [method,path,body] of [['GET',GET],['POST',CHECK,{}],['PUT',RECEIPT,receipt()]]) {
    const r=await s.call(path,{method,body,headers:{Origin:s.origin,Authorization:'Bearer '+token,'X-Public-Business':'1'}});
    assert.ok([401,403].includes(r.status),path+r.status);
  }
  const listed=(await s.call('/mcp',{method:'POST',headers:{Authorization:'Bearer '+token},body:{jsonrpc:'2.0',id:2,method:'tools/list'}})).text;
  assert.ok(!/data-center|数据管理中心/.test(listed));
  assert.equal((await s.rows('data-center:snapshot')).length,0);
  assert.equal((await s.rows('data-center:backup-receipts')).length,0);
});

test('聊天表还没建（聊天没开过）：表结构按前一项算正常；更早的结构仍报旧；建好以后按 0036 算',async t=>{
  const s=await site(t),owner=await s.login();
  const schema=async()=>{
    await s.db.prepare("DELETE FROM matrix_audit WHERE id='data-center:snapshot'").run();   // 跳过十分钟内不重复数
    const r=await owner.web('POST',CHECK,{});assert.equal(r.status,200,r.text);
    const {expected,found,source}=r.data.snapshot.database.schema;return [expected,found,source];
  };
  const schemaState=data=>dcAssess(data,{now:Date.now(),local:{pending:0,conflicts:0}}).database.find(item=>item.id==='db-schema').state;
  assert.deepEqual(await schema(),[DATA_CENTER_SCHEMA,DATA_CENTER_SCHEMA,'marker']);
  await s.db.prepare('DROP TABLE matrix_buddy_chat').run();
  assert.deepEqual(await schema(),['0035_audit_bootstrap_index','0035_audit_bootstrap_index','marker']);
  assert.equal(schemaState((await owner.web('GET',GET)).data),'ok');
  await s.db.prepare('DROP INDEX matrix_audit_bootstrap').run();
  assert.deepEqual(await schema(),['0035_audit_bootstrap_index','0034_drive_archive','marker']);
  assert.equal(schemaState((await owner.web('GET',GET)).data),'bad');
});

test('检查数得准：各模块条数、最近更新、录音和补记的状态、表结构、容量；十分钟内不重复数；打开页面只读几行',async t=>{
  const s=await site(t),owner=await s.login(),seeded=await seed(s);
  const first=await owner.web('GET',GET);
  assert.equal(first.status,200);assert.equal(first.data.snapshot,null);assert.deepEqual(first.data.backups,[]);assert.equal(first.data.desk,null);
  assert.deepEqual(first.data.quota,{rowsReadPerDay:5000000,rowsWrittenPerDay:100000,databaseBytes:524288000,resetUtcHour:0});
  assert.equal(first.headers.get('cache-control'),'private, no-store');
  const checked=await owner.web('POST',CHECK,{});
  assert.equal(checked.status,200,checked.text);assert.equal(checked.data.saved,true);
  const snap=checked.data.snapshot,part=(id,name='main')=>snap.modules.find(item=>item.id===id).parts[name];
  assert.deepEqual(snap.modules.map(item=>item.id),['diary','recording','note','todo','article','heart','report','memo']);
  assert.ok(snap.modules.every(item=>item.known));
  assert.deepEqual([part('diary').count,part('diary').latest,part('diary').latest_kind],[seeded.diary,day(-2),'date']);
  assert.deepEqual([part('recording','archive').count,part('recording','archive').latest],[seeded.archived,day(-1)]);
  assert.equal(part('recording').count,8);                       // 没删的 8 条（含 1 条随手记）
  assert.deepEqual([part('note').count,part('note').latest],[seeded.notes,seeded.noteAt]);
  assert.equal(part('todo').count,seeded.todos);assert.equal(part('todo','unscheduled').count,seeded.unscheduled);
  assert.equal(part('heart').count,seeded.heart);assert.equal(part('report').count,seeded.reports);
  assert.equal(part('article').count,0);assert.equal(part('memo').count,0);assert.equal(part('memo').latest,null);
  assert.deepEqual({...snap.recording,transcribing_oldest:null,drive_pending_oldest:null},
    {known:true,total:8,transcribing:0,transcribing_oldest:null,failed:1,drive_done:3,drive_pending:2,drive_pending_oldest:null,drive_failed:1});
  assert.ok(Date.now()-Date.parse(snap.recording.drive_pending_oldest)>2.9*86400000);
  assert.equal(snap.delivery.known,true);assert.equal(snap.delivery.waiting,2);
  assert.ok(Math.abs(Date.now()-120000-Date.parse(snap.delivery.live_at))<30000);
  assert.equal(snap.database.connected,true);
  assert.deepEqual([snap.database.schema.expected,snap.database.schema.found],[DATA_CENTER_SCHEMA,DATA_CENTER_SCHEMA]);
  assert.ok(snap.database.schema.tables>=50);
  assert.ok(Number.isSafeInteger(snap.database.size_bytes)&&snap.database.size_bytes>0);
  // 读量：这点合成数据下，一次检查读的行数是「各表行数 + 表清单」这个量级，不会成倍翻。
  const total=(await s.db.prepare(`SELECT (SELECT count(*) FROM matrix_drive_archive)+(SELECT count(*) FROM matrix_recordings)*2+(SELECT count(*) FROM matrix_note_entries)
    +(SELECT count(*) FROM matrix_todos)+(SELECT count(*) FROM matrix_unscheduled_todos)+(SELECT count(*) FROM matrix_idempotency)+(SELECT count(*) FROM matrix_ai_reports)
    +(SELECT count(*) FROM sqlite_master) AS n`).first()).n;
  assert.ok(snap.rows_read>0&&snap.rows_read<=total+60,`检查读了 ${snap.rows_read} 行，各表合计 ${total}`);
  assert.ok(checked.data.snapshot.rows_written>=1&&checked.data.snapshot.rows_written<=4);
  // 十分钟内再点：给上次的，不重数（库里那一行没动）。
  const row=JSON.stringify(await s.rows('data-center:snapshot'));
  await s.db.prepare("INSERT INTO matrix_todos(user_id,id,date,text,completed,version,created_at,updated_at) VALUES(?,?,?,'刚加的',0,1,?,?)").bind(s.owner,randomUUID(),day(),iso(),iso()).run();
  const again=await owner.web('POST',CHECK,{});
  assert.equal(again.data.saved,false);assert.equal(again.data.reason,'recent');assert.ok(again.data.retry_after_seconds>0&&again.data.retry_after_seconds<=600);
  assert.equal(again.data.snapshot.checked_at,snap.checked_at);
  assert.equal(JSON.stringify(await s.rows('data-center:snapshot')),row);
  // 过了十分钟（把存的时间往前拨）：重数，看得到刚加的那条待办。
  const old={...JSON.parse((await s.rows('data-center:snapshot'))[0].detail_json),checked_at:iso(-11*60000)};
  await s.db.prepare("UPDATE matrix_audit SET detail_json=? WHERE id='data-center:snapshot'").bind(JSON.stringify(old)).run();
  const third=await owner.web('POST',CHECK,{});
  assert.equal(third.data.saved,true);assert.equal(third.data.snapshot.modules.find(item=>item.id==='todo').parts.main.count,seeded.todos+1);
  assert.equal((await s.rows('data-center:snapshot')).length,1);
  assert.deepEqual([third.data.snapshot.day,third.data.snapshot.checks_today],[new Date().toISOString().slice(0,10),2]);
  // 一天最多数 24 遍：到数了就给上次的，等到 UTC 的第二天。
  const full={...JSON.parse((await s.rows('data-center:snapshot'))[0].detail_json),checked_at:iso(-11*60000),checks_today:24};
  await s.db.prepare("UPDATE matrix_audit SET detail_json=? WHERE id='data-center:snapshot'").bind(JSON.stringify(full)).run();
  const capped=await owner.web('POST',CHECK,{});
  assert.deepEqual([capped.data.saved,capped.data.reason],[false,'daily']);assert.ok(capped.data.retry_after_seconds>0&&capped.data.retry_after_seconds<=86400);
  assert.equal(JSON.parse((await s.rows('data-center:snapshot'))[0].detail_json).checks_today,24);
  // 换了一天：重新从 1 数。
  await s.db.prepare("UPDATE matrix_audit SET detail_json=? WHERE id='data-center:snapshot'").bind(JSON.stringify({...full,day:'2026-01-01'})).run();
  const nextDay=await owner.web('POST',CHECK,{});
  assert.deepEqual([nextDay.data.saved,nextDay.data.snapshot.checks_today],[true,1]);
  // 打开页面：只读固定几行和钥匙，不数业务表。
  const page=await owner.web('GET',GET);
  assert.equal(page.data.snapshot.checked_at,nextDay.data.snapshot.checked_at);assert.equal(page.data.checks_per_day,24);
  assert.ok(page.data.page_rows_read<=12,'打开页面读了 '+page.data.page_rows_read+' 行');
  // 回给页面的东西里没有正文、标题、路径、钥匙名字。
  for(const text of [page.text,third.text,checked.text,nextDay.text])assert.ok(!/私密|合成钥匙|合成作者|token|hash|password|drive_path/i.test(text),text.slice(0,200));
});

test('检查和看页面不动别的数据：全库只多（或只改）审计表里固定的两行，改动号不变',async t=>{
  const s=await site(t),owner=await s.login();await seed(s);
  const server=await s.key('hdys_',['service:server']);
  const tables=(await s.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'matrix_%' ORDER BY name").all()).results.map(row=>row.name);
  const dump=async()=>{
    const out={};
    for(const name of tables) {
      let rows=(await s.db.prepare('SELECT * FROM '+name).all()).results;
      if(name==='matrix_audit')rows=rows.filter(row=>!row.id.startsWith('data-center:'));
      if(name==='matrix_api_keys')rows=rows.map(({last_used_at,...row})=>row);   // 钥匙「最近用过」是登录总闸本来就记的
      out[name]=JSON.stringify(rows);
    }
    return out;
  };
  const before=await dump();
  assert.equal((await owner.web('GET',GET)).status,200);
  assert.equal((await owner.web('POST',CHECK,{})).status,200);
  assert.equal((await owner.web('POST',CHECK,{})).status,200);
  for(let i=0;i<3;i++)assert.equal((await s.withKey(server,'PUT',RECEIPT,receipt({at:iso(-i*3600000-1000)}))).status,200);
  assert.equal((await owner.web('GET',GET)).status,200);
  assert.deepEqual(await dump(),before);
  const mine=(await s.db.prepare("SELECT id,actor,action FROM matrix_audit WHERE id LIKE 'data-center:%' ORDER BY id").all()).results;
  assert.deepEqual(mine,[{id:'data-center:backup-receipts',actor:'data-center',action:'data-center.backup-receipt'},
    {id:'data-center:snapshot',actor:'data-center',action:'data-center.check'}]);
});

test('备份回执：只收备份程序那把钥匙、只收固定的五样；最多留 30 条；同一次重复报不多占',async t=>{
  const s=await site(t),owner=await s.login(),server=await s.key('hdys_',['service:server']);
  const put=body=>s.withKey(server,'PUT',RECEIPT,body);
  for(const bad of [{...receipt(),note:'备份好了'},{...receipt(),path:'/srv/backup.sql'},{at:iso(),ok:true},{...receipt(),ok:'yes'},{...receipt(),place:'usb'},
    {...receipt(),verified:'ok'},{...receipt(),bytes:-1},{...receipt(),bytes:1.5},{...receipt(),bytes:0},{...receipt(),at:'昨天'},{...receipt(),at:Date.now()-1000},{...receipt(),at:iso(3600000)},
    {...receipt(),at:iso(-8*86400000)},{...receipt({ok:false}),verified:'passed'},[receipt()],'备份成功'])
    assert.equal((await put(bad)).status,400,JSON.stringify(bad));
  assert.equal((await s.withKey(server,'POST',RECEIPT,receipt())).status,403);   // 钥匙名单里只有 PUT
  assert.equal((await s.withKey(server,'GET',RECEIPT)).status,403);
  assert.equal((await s.rows('data-center:backup-receipts')).length,0);
  const at=iso(-3600000);
  assert.deepEqual((await put(receipt({at}))).data,{at,saved:true,kept:1});
  assert.deepEqual((await put(receipt({at,bytes:999}))).data,{at,saved:true,kept:1});      // 同一次：照最后一次的写
  assert.equal((await put(receipt({at:iso(-7200000),ok:false,bytes:0,verified:'none'}))).status,200);
  let shown=(await owner.web('GET',GET)).data;
  assert.deepEqual(shown.backups.map(({received_at,...item})=>item),[{at,ok:true,place:'drive',bytes:999,verified:'passed'},
    {at:shown.backups[1].at,ok:false,place:'drive',bytes:0,verified:'none'}]);
  assert.ok(shown.backups.every(item=>Number.isFinite(Date.parse(item.received_at))));
  assert.equal(shown.keys.server.count,1);assert.ok(Number.isFinite(Date.parse(shown.keys.server.last_used_at)));
  for(let i=0;i<34;i++)assert.equal((await put(receipt({at:iso(-(i+3)*3600000)}))).status,200);
  shown=(await owner.web('GET',GET)).data;
  assert.equal(shown.backups.length,30);
  assert.deepEqual(shown.backups.map(item=>item.at),shown.backups.map(item=>item.at).sort().reverse());   // 新的在前
  assert.equal((await s.rows('data-center:backup-receipts')).length,1);
  // 库里那一行被人改坏了：认不出的不显示，不报错。
  await s.db.prepare("UPDATE matrix_audit SET detail_json=? WHERE id='data-center:backup-receipts'").bind(JSON.stringify({list:[{at:'x',ok:true},null,
    {...receipt({at}),received_at:iso(),note:'多出来的字段'},{...receipt({at}),received_at:iso()}]})).run();
  assert.deepEqual((await owner.web('GET',GET)).data.backups.map(item=>item.at),[at]);
  assert.throws(()=>backupReceipt({...receipt(),at:iso(-8*86400000)}));
});

test('后台钥匙只按种类报「最近什么时候来过」，不带名字；东京接单台的信号只带时间和状态词',async t=>{
  const s=await site(t),owner=await s.login();
  const archive=await s.key('hdys_',['service:archive']);await s.key('hdys_',['service:archive']);await s.key('hdys_',['service:diary']);await s.key('hdy_',['read']);
  assert.equal((await s.withKey(archive,'GET','/api/v1/todos?date='+day())).status,200);
  await s.db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES('fish-buddy:signal','fish-buddy','fish-buddy.signal','fish-buddy:signal',?,?)`)
    .bind(JSON.stringify({desk:'paused',aya:{on:true,busy:true,kind:'digest'},erha:{on:false,busy:false},at:iso(-30000)}),iso()).run();
  const shown=(await owner.web('GET',GET)).data;
  assert.deepEqual(Object.keys(shown.keys).sort(),['archive','diary']);   // 老凭证、助理、机器人的钥匙不往页面带
  assert.equal(shown.keys.archive.count,2);assert.ok(Number.isFinite(Date.parse(shown.keys.archive.last_used_at)));
  assert.deepEqual(shown.keys.diary,{count:1,last_used_at:null});
  assert.deepEqual(Object.keys(shown.desk).sort(),['at','desk']);assert.equal(shown.desk.desk,'paused');
});

// ---- 页面怎么判「正常 / 留意 / 异常 / 未核实」（纯逻辑，不联网） ----
const NOW=Date.parse('2026-12-24T04:00:00.000Z'),ago=ms=>new Date(NOW-ms).toISOString(),H=3600000;
const good=()=>({now:ago(0),quota:D1_FREE,schema_expected:DATA_CENTER_SCHEMA,page_rows_read:9,
  snapshot:{checked_at:ago(5*60000),took_ms:40,rows_read:5000,
    database:{connected:true,size_bytes:60*1024*1024,schema:{expected:DATA_CENTER_SCHEMA,found:DATA_CENTER_SCHEMA,source:'ledger',tables:56}},
    modules:[['diary',{main:{count:2333,latest:'2026-12-23',latest_kind:'date'}}],['recording',{main:{count:120,latest:ago(H),latest_kind:'updated'},archive:{count:112,latest:'2026-12-20',latest_kind:'date'}}],
      ['note',{main:{count:5000,latest:ago(2*H),latest_kind:'updated'}}],['todo',{main:{count:3000,latest:ago(H),latest_kind:'updated'},unscheduled:{count:12,latest:ago(9*H),latest_kind:'updated'}}],
      ['article',{main:{count:400,latest:ago(30*H),latest_kind:'updated'},ledger:{count:0,latest:null,latest_kind:'updated'}}],['heart',{main:{count:40,latest:ago(20*H),latest_kind:'updated'}}],
      ['report',{main:{count:300,latest:ago(3*H),latest_kind:'updated'}}],['memo',{main:{count:9,latest:ago(90*H),latest_kind:'updated'}}]].map(([id,parts])=>({id,known:true,parts})),
    recording:{known:true,total:120,transcribing:0,transcribing_oldest:null,failed:0,drive_done:118,drive_pending:0,drive_pending_oldest:null,drive_failed:0},
    delivery:{known:true,live_at:ago(8*60000),waiting:0,oldest:null}},
  backups:[{at:ago(3*H),ok:true,place:'drive',bytes:52428800,verified:'passed',received_at:ago(3*H)}],
  desk:{at:ago(40000),desk:'ok'},
  keys:{server:{count:1,last_used_at:ago(3*H)},archive:{count:1,last_used_at:ago(4*H)},diary:{count:1,last_used_at:ago(5*H)},recording:{count:1,last_used_at:ago(6*H)}}});
const assess=(data,local={pending:0,conflicts:0})=>dcAssess(data,{now:NOW,local});
const find=(assessed,id)=>[...assessed.database,assessed.backup.item,...assessed.sync].find(item=>item.id===id);

test('判状态：没有可靠回执的一律未核实，不算正常；后台程序来连过不等于办成了',()=>{
  const a=assess(good());
  // 读写用量拿不到、每天跑的三个程序没回执：未核实。其余有真数字的才是正常。
  assert.deepEqual(a.alerts.map(item=>[item.id,item.state]),[['db-usage','unknown'],['job-archive','unknown'],['job-diary','unknown'],['job-recording','unknown']]);
  assert.equal(a.overall,'unknown');assert.equal(a.summary,'核实过的都正常，另有 4 项未核实');assert.equal(dcAlertLevel(a),'');
  for(const id of ['db-link','db-schema','db-size','backup','sync-drive','sync-transcribe','sync-diary','sync-delivery','sync-desk','sync-local'])assert.equal(find(a,id).state,'ok',id);
  assert.equal(find(a,'db-usage').text,'未核实');
  assert.ok(find(a,'db-usage').lines.some(line=>/每天读 5,000,000 行、写 100,000 行/.test(line)));
  assert.ok(find(a,'db-usage').lines.some(line=>/每天北京时间 08:00 清零.*离下次清零约 20 小时/.test(line)));
  assert.ok(find(a,'db-usage').lines.some(line=>/读了 5,000 行，约占一天额度的 0.10%/.test(line)));
  assert.match(find(a,'job-archive').text,/未核实/);assert.match(find(a,'job-archive').detail,/办没办成网站不知道/);
  // 从没检查过：数据库、同步、数据概览全是未核实，没有一项正常；不亮提醒。
  const never=assess({...good(),snapshot:null,backups:[],desk:null,keys:{}},null);
  assert.equal(never.never,true);assert.equal(never.counts.ok,0);assert.equal(never.overall,'unknown');assert.equal(dcAlertLevel(never),'');
  assert.ok(never.modules.every(item=>!item.known&&item.total===null));
  // 什么都没读到（接口坏了）：也是全未核实。
  const none=assess(null,null);assert.equal(none.counts.ok,0);assert.equal(none.overall,'unknown');
});

test('判状态：备份只认回执——没回执未核实，失败是异常，没核验不算正常，太旧要留意',()=>{
  const base=good(),backup=list=>dcBackup({...base,backups:list},NOW);
  const none=backup([]);
  assert.equal(none.item.state,'unknown');assert.match(none.item.detail,/还没收到过备份回执.*来取过不等于备份成功/);assert.deepEqual(none.facts,[]);
  assert.equal(dcBackup({...base,backups:[],keys:{}},NOW).item.state,'unknown');
  const fine=backup(base.backups);
  assert.equal(fine.item.state,'ok');
  assert.deepEqual(fine.facts,[['最近一次成功备份','12-24 09:00（3 小时前）'],['放在哪','Google Drive'],['大小','50 MB'],['核验结果','核验通过']]);
  assert.equal(backup([{...base.backups[0],verified:'none'}]).item.state,'unknown');
  assert.equal(backup([{...base.backups[0],verified:'failed'}]).item.state,'bad');
  assert.equal(backup([{...base.backups[0],at:ago(40*H)}]).item.state,'warn');
  const failed=backup([{at:ago(H),ok:false,place:'server',bytes:0,verified:'none'},{...base.backups[0],at:ago(25*H)}]);
  assert.equal(failed.item.state,'bad');assert.equal(failed.facts[0][1],'12-23 11:00（25 小时前）');
  assert.deepEqual(failed.history.map(row=>[row.ok,row.state,row.size]),[[false,'bad','—'],[true,'ok','50 MB']]);
  assert.equal(backup([{at:ago(H),ok:false,place:'server',bytes:0,verified:'none'}]).facts[0][1],'未核实（回执里没有成功的）');
});

test('判状态：异常红、留意黄——录音没传成、转写卡住、表结构落后、容量快满、接单台故障、程序好久没来',()=>{
  const change=edit=>{const data=good();edit(data);return assess(data);};
  let a=change(d=>Object.assign(d.snapshot.recording,{drive_failed:2,drive_pending:1,drive_pending_oldest:ago(H)}));
  assert.equal(find(a,'sync-drive').state,'bad');assert.equal(a.overall,'bad');assert.equal(dcAlertLevel(a),'bad');assert.equal(a.alerts[0].id,'sync-drive');
  a=change(d=>Object.assign(d.snapshot.recording,{drive_pending:3,drive_pending_oldest:ago(5*H)}));
  assert.equal(find(a,'sync-drive').state,'ok');assert.match(find(a,'sync-drive').text,/3 条等着传/);
  a=change(d=>Object.assign(d.snapshot.recording,{drive_pending:3,drive_pending_oldest:ago(72*H)}));
  assert.equal(find(a,'sync-drive').state,'warn');assert.equal(dcAlertLevel(a),'warn');
  a=change(d=>Object.assign(d.snapshot.recording,{drive_pending:3,drive_pending_oldest:null}));
  assert.equal(find(a,'sync-drive').state,'warn');
  a=change(d=>Object.assign(d.snapshot.recording,{transcribing:1,transcribing_oldest:ago(20*60000)}));
  assert.equal(find(a,'sync-transcribe').state,'ok');
  a=change(d=>Object.assign(d.snapshot.recording,{transcribing:1,transcribing_oldest:ago(3*H)}));
  assert.equal(find(a,'sync-transcribe').state,'warn');assert.match(find(a,'sync-transcribe').detail,/可能卡住了/);
  a=change(d=>Object.assign(d.snapshot.recording,{failed:1}));assert.equal(find(a,'sync-transcribe').state,'bad');
  a=change(d=>{d.snapshot.recording={known:false};});assert.equal(find(a,'sync-drive').state,'unknown');assert.equal(find(a,'sync-transcribe').state,'unknown');
  a=change(d=>{d.snapshot.database.schema.found='0034_drive_archive';});assert.equal(find(a,'db-schema').state,'bad');
  a=change(d=>{d.snapshot.database.schema.found='0036_next';});assert.equal(find(a,'db-schema').state,'warn');
  a=change(d=>{d.snapshot.database.schema.found=null;});assert.equal(find(a,'db-schema').state,'unknown');
  a=change(d=>{d.snapshot.database.size_bytes=380*1024*1024;});assert.equal(find(a,'db-size').state,'warn');assert.ok(Math.abs(find(a,'db-size').meter-.76)<.001);
  a=change(d=>{d.snapshot.database.size_bytes=480*1024*1024;});assert.equal(find(a,'db-size').state,'bad');
  a=change(d=>{d.snapshot.database.size_bytes=null;});assert.equal(find(a,'db-size').state,'unknown');
  a=change(d=>{d.desk.desk='fault';});assert.equal(find(a,'sync-desk').state,'bad');
  a=change(d=>{d.desk.desk='paused';});assert.equal(find(a,'sync-desk').state,'warn');
  a=change(d=>{d.desk.at=ago(20*60000);});assert.equal(find(a,'sync-desk').state,'warn');
  a=change(d=>{d.desk=null;});assert.equal(find(a,'sync-desk').state,'unknown');
  a=change(d=>{d.keys.archive.last_used_at=ago(50*H);});assert.equal(find(a,'job-archive').state,'warn');
  a=change(d=>{d.keys.archive.last_used_at=null;});assert.equal(find(a,'job-archive').state,'unknown');
  a=change(d=>{delete d.keys.diary;});assert.equal(find(a,'job-diary').state,'unknown');
  a=change(d=>{d.snapshot.delivery.live_at=ago(2*H);});assert.equal(find(a,'sync-delivery').state,'warn');
  a=change(d=>{Object.assign(d.snapshot.delivery,{waiting:2,oldest:ago(H)});});assert.equal(find(a,'sync-delivery').state,'warn');
  a=change(d=>{d.snapshot.delivery.live_at=null;});assert.equal(find(a,'sync-delivery').state,'unknown');
  a=change(d=>{d.snapshot.modules[0].parts.main.latest='2026-12-19';});assert.equal(find(a,'sync-diary').state,'warn');
  // 检查结果放了一天多：提醒去重新检查。
  a=change(d=>{d.snapshot.checked_at=ago(DC_STALE_MS+H);d.snapshot.delivery.live_at=ago(DC_STALE_MS+H+60000);});
  assert.equal(a.stale,true);assert.ok(a.alerts.some(item=>item.id==='stale'&&item.state==='warn'));
  // 这台设备上有没传完的、有冲突的。
  assert.equal(find(assess(good(),{pending:2,conflicts:0}),'sync-local').state,'warn');
  assert.equal(find(assess(good(),{pending:0,conflicts:1}),'sync-local').state,'warn');
  assert.equal(find(assess(good(),null),'sync-local').state,'unknown');
});

test('数据概览：数出来的给数字，没数出来的写未核实（不给 0）；时间、大小的写法',()=>{
  const data=good(),modules=dcModules(data.snapshot,NOW),by=id=>modules.find(item=>item.id===id);
  assert.deepEqual(modules.map(item=>item.name),['日记','录音','碎碎念','待办','文章','心灵交流','AI 日报','备忘录']);
  assert.deepEqual([by('diary').total,by('diary').latest,by('diary').parts],[2333,'最新一篇 2026-12-23',[]]);
  assert.deepEqual([by('recording').total,by('recording').latest],[232,'最近更新 12-24 11:00']);
  assert.deepEqual(by('recording').parts,[{label:'网站里',count:120},{label:'云盘归档',count:112}]);
  assert.deepEqual([by('todo').total,by('todo').parts.map(part=>part.count)],[3012,[3000,12]]);
  data.snapshot.modules=data.snapshot.modules.filter(item=>item.id!=='memo');
  data.snapshot.modules.find(item=>item.id==='heart').known=false;
  const partial=dcModules(data.snapshot,NOW);
  for(const id of ['heart','memo'])assert.deepEqual({...partial.find(item=>item.id===id),name:0,unit:0},{id,name:0,unit:0,known:false,total:null,latest:'',parts:[]});
  assert.ok(assess(data).alerts.some(item=>item.id==='modules'&&item.state==='unknown'&&/心灵交流、备忘录/.test(item.detail)));
  assert.equal(dcWhen('2026-12-23T17:05:00.000Z',NOW),'12-24 01:05');assert.equal(dcWhen('2025-12-31T16:00:00.000Z',NOW),'01-01 00:00');
  assert.equal(dcWhen('2025-06-01T00:00:00.000Z',NOW),'2025-06-01 08:00');assert.equal(dcWhen('乱写',NOW),'');
  assert.deepEqual([dcBytes(900),dcBytes(5120),dcBytes(52428800),dcBytes(3*1024**3),dcBytes(-1)],['900 B','5.0 KB','50 MB','3.00 GB','']);
});

test('页面只读：只连这两个接口；没有执行 SQL、改数据、删数据、恢复的入口；标签只给登录着的主人',async()=>{
  const read=path=>readFile(new URL(path,import.meta.url),'utf8');
  const [page,status,server,controller,settings]=await Promise.all([read('../web/pages/data-center.mjs'),read('../web/data-center-status.mjs'),read('../src/data-center.mjs'),
    read('../web/controller.mjs'),read('../web/pages/workbench-settings.mjs')]);
  const calls=[...new Set([...page.matchAll(/api(?:Network)?\(\s*"([^"]+)"/g)].map(found=>found[1]))].sort();
  assert.deepEqual(calls,['/data-center','/data-center/check']);
  assert.deepEqual([...new Set([...page.matchAll(/method:\s*"([A-Z]+)"/g)].map(found=>found[1]))],['POST']);
  assert.ok(!/api(?:Network)?\(/.test(status)&&!/fetch\(/.test(status+page));
  // 后台：只有查询和「存检查结果 / 存回执」这一种写法，写的只有审计表固定的行。
  const writes=[...server.matchAll(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE)\b[^`'"]*/g)].map(found=>found[0].replace(/\s+/g,' '));
  assert.deepEqual(writes,['INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json']);
  assert.ok(!/\bbody\b(?!For)|\btranscript\b|\borganized\b|\btitle\b|\btext\b|token_hash|password/.test(server.replace(/\/\/.*$/gm,'').replace(/\/\*[\s\S]*?\*\//g,'')));
  assert.match(page,/dcSite\.me\?\.publicBusiness === true && dcSite\.me\.login === true/);
  assert.match(controller,/state\.me\.login === true \? \{data, security\} : \{\}/);
  assert.match(controller,/return \{appearance, todo, recording, ai, security, about, log\};/);
  assert.match(settings,/if \(tab === "data"\) return dataCenterTab\(context\);/);
});

test('部分读取行数只展示当前周期的已知模块，保留官方总量未核实，不展示输入和未知字段',async t=>{
  const s=await site(t),owner=await s.login();
  const {measure,flushReads}=await import('../src/read-meter.mjs');
  const wait=[];
  for(const [group,n] of [['review',8123],['buddy',12],['focus',5],['unknown',80000]]) {
    measure(s.db,group,{meta:{rows_read:n},results:[{title:'private-content'}]});
  }
  flushReads(s.db,p=>wait.push(p));
  await Promise.all(wait);
  const page=await owner.web('GET',GET);
  assert.equal(page.status,200);
  assert.deepEqual(page.data.read_sample,{review:8123,buddy:12,focus:5});
  assert.ok(!page.text.includes('private-content'));
  const usage=find(assess(page.data),'db-usage');
  assert.equal(usage.state,'unknown');
  assert.ok(usage.lines.some(line=>/内容复盘 8,123 行、专注 5 行、鱼搭子 12 行/.test(line)));
  assert.ok(usage.lines.every(line=>!line.includes('书房 0 行')));
});
