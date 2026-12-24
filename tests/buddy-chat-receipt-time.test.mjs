// 只用内存 SQLite 和本次生成的合成身份。应用与数据库用同一只模拟时钟。
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {approveDevice,handleAyahDevices,chatDeviceState,chatDevicesAllowed,CHAT_GRANT_DAYS} from '../src/ayah-devices.mjs';
import {admit,LOGIN_MS} from '../src/site-login.mjs';
import {digest} from '../src/security.mjs';
import {handleBuddyChat} from '../src/fish-buddy-chat.mjs';
import {storeFor} from '../src/storage.mjs';

const DAY=86400000,MIN=60000,BASE='/auth/buddy-chat-devices',origin='https://test.invalid',scope='buddy-chat';
const key=()=>{const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  return {privateKey,pub:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')};};

function setup(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,0,1)});
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
  sql.exec(readFileSync(new URL('../drizzle/0000_lively_stellaris.sql',import.meta.url),'utf8'));
  sql.function('julianday',value=>2440587.5+(value==='now'?Date.now():Date.parse(value))/DAY);
  sql.exec('INSERT INTO matrix_control(id,revision,initialized) VALUES(1,1,1)');
  const plans=[];
  const db={prepare(text){
    let args=[];
    const read=()=>{
      plans.push(text.includes('FROM matrix_audit')?
        sql.prepare('EXPLAIN QUERY PLAN '+text).all(...args).map(row=>row.detail):[]);
      return sql.prepare(text);
    };
    return {
      bind(...v){args=text.includes('?1')?[Object.fromEntries(v.map((value,i)=>['?'+(i+1),value]))]:v;return this;},
      first(){return read().get(...args);},all(){return {results:read().all(...args)};},
      run(){sql.prepare(text).run(...args);}};
  },async batch(statements){
    sql.exec('BEGIN');
    try {const out=statements.map(s=>s.all());sql.exec('COMMIT');return out;}
    catch(e){sql.exec('ROLLBACK');throw e;}
  }};
  const owner=randomUUID(),chat=key(),legacy=key(),env={DAILY_NOTES_OWNER_ID:owner,LOGIN_REQUIRED:'1',
    AYAH_APPROVER_PUBLIC:legacy.pub,BUDDY_CHAT_APPROVER_PUBLIC:chat.pub,BUDDY_CHAT_DESK_PUBLIC:key().pub};
  sql.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(owner,'test','test',new Date().toISOString());
  const signed=async (body,signer=chat)=>{
    const raw=JSON.stringify({scope,...body}),target=origin+'/api/v1/auth/ayah-devices/approver',at=Date.now();
    const signature=sign(null,Buffer.from(['POST',target,at,raw].join('\n')),signer.privateKey).toString('base64');
    const request=new Request(target,{method:'POST',body:raw,headers:{'Content-Type':'application/json','X-Ayah-Signature':'t='+at+',sig='+signature}});
    return (await (await approveDevice(db,request,env,origin,()=>owner)).json()).data;
  };
  const result=async ({apply_id,challenge},signer)=>{
    const changes=()=>sql.prepare('SELECT total_changes() AS n').get().n,before=changes();
    sql.exec('PRAGMA query_only=ON');
    try {return await signed({action:'result',apply_id,challenge},signer);}
    finally {sql.exec('PRAGMA query_only=OFF');assert.equal(changes(),before);}
  };
  const device=()=>{
    const token=digest(randomUUID()),hash=digest(token),session={hash,userId:owner};
    const identity=()=>admit(db,new Request(origin+'/api/v1/buddy/chat',{headers:{cookie:'matrix_session='+token}}),'/buddy/chat',env,origin);
    const renew=async()=>assert.ok((await identity()).cookie);
    const read=async()=>{
      const login=await identity();
      return handleBuddyChat(db,login.request,'/buddy/chat',login.env,origin,login);
    };
    sql.prepare('INSERT INTO matrix_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(hash,owner,new Date(Date.now()+LOGIN_MS).toISOString());
    const web=async (path='',data,base=BASE)=>{
      const request=new Request(origin+base+path,{method:data?'POST':'GET',body:JSON.stringify(data),
        headers:{Origin:origin,'Content-Type':'application/json','X-Public-Business':'1','User-Agent':'iPhone Safari/1'}});
      return (await (await handleAyahDevices(db,request,base+path,origin,session,env)).json()).data;
    };
    const apply=async()=>{
      const {code}=await web('/apply',{}),{statement,challenge}=await signed({action:'show',code});
      const {apply_id,device_id}=JSON.parse(statement);
      return {apply_id,challenge,device_id,approve:()=>signed({action:'approve',code,challenge})};
    };
    const assignment=(path='',data)=>web(path,data,'/auth/ayah-devices');
    return {apply,read,renew,assignment,list:()=>web(),revoke:id=>web('/revoke',{id}),state:()=>chatDeviceState(storeFor(db),owner,hash,env),
      logout:()=>sql.prepare('DELETE FROM matrix_sessions WHERE token_hash=?').run(hash)};
  };
  return {device,result,signed,legacy,env,plans,allowed:()=>chatDevicesAllowed(storeFor(db),owner,env)};
}

for(const delta of [-121000,-MIN,-1,0,1,1000,90*DAY])test('延迟两分钟批准，距截止时间的毫秒偏移 '+delta,async t=>{
  const s=setup(t),me=s.device(),asked=await me.apply();
  t.mock.timers.tick(2*MIN);
  const receipt=await asked.approve(),active=delta<0;
  assert.equal(Date.parse(receipt.allowed_until)-Date.now(),CHAT_GRANT_DAYS*DAY);
  t.mock.timers.tick(250*DAY-2*MIN);await me.renew();
  t.mock.timers.tick((CHAT_GRANT_DAYS-250)*DAY+2*MIN+delta);
  const check=async()=>{
    const list=await me.list();
    assert.equal(list.state,active?'allowed':'none');
    assert.equal((await me.state()).state,list.state);
    if(active)assert.equal((await me.read()).status,200);
    else await assert.rejects(me.read(),{status:403,code:'CHAT_DEVICE'});
    assert.equal((await s.allowed()).has(asked.device_id),active);
    return list.devices.map(d=>d.label);
  };
  const labels=await check();
  t.diagnostic('设备说明 '+(labels[0]||'无')+'，聊天 '+(active?'200':'403'));
  for(let i=0;i<2;i++){
    const r=await s.result(asked);
    assert.deepEqual([r.outcome,r.final,r.active,r.reason],['approved',true,active,active?null:'ended']);
    assert.ok(JSON.stringify(r.receipt)===JSON.stringify(receipt));
    if(!i)t.diagnostic('原回执相同，'+r.outcome+' active='+r.active+' reason='+r.reason);
  }
  assert.deepEqual(labels,active?['iPhone · Safari']:[]);
  assert.deepEqual(await check(),labels);
});

test('历史回执仍区分撤销、退出、换申请和未批到期，不能替新申请开通',async t=>{
  const s=setup(t),a=s.device(),b=s.device(),c=s.device(),d=s.device();
  const first=await a.apply(),second=await b.apply(),old=await c.apply(),fresh=await c.apply(),expired=await d.apply();
  assert.equal((await s.result(fresh)).outcome,'pending');
  await first.approve();await second.approve();
  await a.revoke(first.device_id);b.logout();
  t.mock.timers.tick(250*DAY);
  for(const me of [a,c,d])await me.renew();
  t.mock.timers.tick(250*DAY);
  const latest=await a.apply();
  for(const [asked,outcome,reason] of [[first,'approved','revoked'],[second,'approved','signed_out'],[old,'not_approved','replaced'],
    [fresh,'not_approved','expired'],[expired,'not_approved','expired']]){
    const r=await s.result(asked);
    assert.deepEqual([r.outcome,r.final,r.active,r.reason],[outcome,true,false,reason]);
  }
  assert.equal((await s.result(latest)).outcome,'pending');
  await assert.rejects(s.result({...first,challenge:second.challenge}),{status:404});
  assert.equal((await a.state()).state,'waiting');assert.equal((await s.allowed()).size,0);
});

test('多设备清单一次读取批准和申请说明，不逐台发查询',async t=>{
  const s=setup(t),all=Array.from({length:4},()=>s.device());
  const requests=[];for(const me of all)requests.push(await me.apply());
  t.mock.timers.tick(2*MIN);
  for(const req of requests)await req.approve();
  t.mock.timers.tick(250*DAY);
  for(const me of all)await me.renew();
  t.mock.timers.tick((CHAT_GRANT_DAYS-250)*DAY-MIN);
  s.plans.length=0;
  const list=await all[0].list();
  assert.deepEqual(list.devices.map(d=>d.label),all.map(()=>'iPhone · Safari'));
  assert.equal(s.plans.length,2);
  const plan=s.plans.flat().join(' / ');
  t.diagnostic('清单 '+plan);
  assert.match(plan,/SEARCH e USING INDEX matrix_audit_entity_time .*entity_id=/);
  assert.match(plan,/SEARCH matrix_audit USING (?:COVERING )?INDEX matrix_audit_entity_time .*entity_id=.*created_at>/);
  assert.doesNotMatch(plan,/SCAN (?:e|matrix_audit)\b/);
  assert.match(plan,/SEARCH a USING INDEX .*\(id=\?\)/);
  s.plans.length=0;
  assert.equal((await s.result(requests[0])).active,true);
  const history=s.plans.flat().join(' / ');
  t.diagnostic('回执 '+history);
  assert.doesNotMatch(history,/SCAN matrix_audit/);
  assert.match(history,/SEARCH matrix_audit USING INDEX .*\(id=\?\)/);
  // 后继事件按提交顺序查，不能用 created_at 排除时间倒序的行。两次查询均限定到对应账本。
  assert.equal(s.plans.flat().filter(step=>/SEARCH matrix_audit USING INDEX matrix_audit_entity_time .*entity_id=/.test(step)).length,2);
});

test('登录自然截止后原回执有效，但不能恢复会话；换批准身份、换范围或换申请摘要均不认',async t=>{
  const s=setup(t),me=s.device(),asked=await me.apply();
  await asked.approve();t.mock.timers.tick(LOGIN_MS);
  await assert.rejects(me.read(),{status:401});
  const past=await s.result(asked);
  assert.deepEqual([past.outcome,past.active,past.reason],['approved',false,'signed_out']);
  assert.equal((await s.allowed()).size,0);
  await assert.rejects(me.read(),{status:401});
  await assert.rejects(s.result(asked,s.legacy),{status:401});
  await assert.rejects(s.result({...asked,challenge:digest('other')}),{status:404});
  const replacement=key();s.env.BUDDY_CHAT_APPROVER_PUBLIC=replacement.pub;
  await assert.rejects(s.result(asked),{status:401});
  await assert.rejects(s.result(asked,replacement),{status:404});
  delete s.env.BUDDY_CHAT_APPROVER_PUBLIC;
  await assert.rejects(s.result(asked),{status:404,code:'BUDDY_CHAT_CLOSED'});
});

test('旧交办与聊天分开。最后一分钟撤销重批，同一毫秒按提交顺序区分两份回执',async t=>{
  const s=setup(t),me=s.device(),{code}=await me.assignment('/apply',{});
  const receipt=await s.signed({scope:'ayah',action:'approve',code},s.legacy);
  assert.equal(receipt.allowed,true);assert.equal(receipt.scope,'ayah');assert.ok(!('allowed_until' in receipt));
  assert.equal((await me.list()).state,'none');
  const original=await me.apply();t.mock.timers.tick(2*MIN);await original.approve();
  t.mock.timers.tick(250*DAY);await me.renew();t.mock.timers.tick((CHAT_GRANT_DAYS-250)*DAY-MIN);
  assert.equal((await me.assignment()).state,'none');
  assert.equal((await me.list()).state,'allowed');
  await me.revoke(original.device_id);
  const fresh=await me.apply();await fresh.approve();
  t.mock.timers.tick(MIN);
  assert.equal((await s.result(original)).reason,'revoked');
  assert.equal((await s.result(fresh)).active,true);
  assert.equal((await me.read()).status,200);
  await assert.rejects(s.result({...original,challenge:fresh.challenge}),{status:404});
});

test('自然到期后重新批准只启用新申请，查询旧回执不延长两次许可',async t=>{
  const s=setup(t),me=s.device(),original=await me.apply();
  t.mock.timers.tick(2*MIN);const receipt=await original.approve();
  t.mock.timers.tick(250*DAY);await me.renew();
  t.mock.timers.tick((CHAT_GRANT_DAYS-250)*DAY+1000);
  const waiting=await me.apply();await me.revoke(waiting.device_id);
  assert.equal((await s.result(waiting)).reason,'revoked');
  const fresh=await me.apply();await fresh.approve();
  const old=await s.result(original);
  assert.deepEqual([old.outcome,old.active,old.reason],['approved',false,'ended']);
  assert.ok(JSON.stringify(old.receipt)===JSON.stringify(receipt));
  assert.equal((await s.result(fresh)).active,true);
  assert.equal((await me.read()).status,200);
  assert.equal((await me.list()).devices.length,1);
});

for(const offset of [0,-1,-30000,-3*MIN])test('撤销后提交、时钟相差 '+offset+' 毫秒，换申请和到期边界都不恢复原批准',async t=>{
  const s=setup(t),me=s.device(),start=Date.now(),ask=await me.apply(),approvedAt=start+2*MIN;
  const move=ms=>t.mock.timers.setTime(ms);
  move(approvedAt);
  const receipt=await ask.approve(),end=Date.parse(receipt.allowed_until);
  assert.equal((await me.read()).status,200);
  move(approvedAt+offset);
  assert.equal((await me.revoke(ask.device_id)).revoked,true);
  const check=async state=>{
    const list=await me.list();
    assert.equal(list.state,state);assert.deepEqual(list.devices,[]);assert.ok(!('grant' in list));
    assert.equal((await me.state()).state,state);assert.ok(!(await s.allowed()).has(ask.device_id));
    await assert.rejects(me.read(),{status:403,code:'CHAT_DEVICE'});
    const old=await s.result(ask);
    assert.deepEqual([old.outcome,old.final,old.active,old.reason],['approved',true,false,'revoked']);
    assert.ok(JSON.stringify(old.receipt)===JSON.stringify(receipt));
  };
  move(approvedAt+1000);await check('none');
  move(start+250*DAY);await me.renew();
  // 先查未换申请的情况，防止新申请碰巧遮住已掉出移动窗口的撤销。
  move(end-1);await check('none');
  const fresh=await me.apply();await check('waiting');
  assert.equal((await s.result(fresh)).outcome,'pending');
  move(end);await check('waiting');
  await fresh.approve();assert.equal((await me.read()).status,200);
  assert.equal((await s.result(fresh)).active,true);assert.equal((await s.result(ask)).reason,'revoked');
});

test('倒序撤销不能在原批准截止前一毫秒从清单和实际访问检查中消失',async t=>{
  const s=setup(t),me=s.device(),ask=await me.apply();
  t.mock.timers.tick(2*MIN);const receipt=await ask.approve();
  t.mock.timers.setTime(Date.now()-1);await me.revoke(ask.device_id);
  t.mock.timers.tick(250*DAY);await me.renew();
  t.mock.timers.setTime(Date.parse(receipt.allowed_until)-1);
  const list=await me.list(),status=await me.read().then(r=>r.status,e=>e.status),r=await s.result(ask);
  t.diagnostic(JSON.stringify({state:list.state,labels:list.devices.length,chat:status,active:r.active,reason:r.reason}));
  assert.deepEqual([list.state,list.devices.length,status,r.active,r.reason],['none',0,403,false,'revoked']);
});

test('重批的时间更早，重批先到期也不能让原批准重新生效',async t=>{
  const s=setup(t),me=s.device(),first=await me.apply(),at=Date.now()+2*MIN;
  t.mock.timers.setTime(at);const original=await first.approve();
  t.mock.timers.setTime(at-MIN);await me.revoke(first.device_id);
  const second=await me.apply();
  t.mock.timers.setTime(at-MIN-1000);const newer=await second.approve();
  assert.equal((await s.result(first)).reason,'revoked');
  assert.equal((await s.result(second)).active,true);
  t.mock.timers.setTime(at+250*DAY);await me.renew();
  t.mock.timers.setTime(Date.parse(newer.allowed_until)-1);
  assert.equal((await me.list()).devices[0].allowed_at,newer.allowed_at);
  assert.equal((await me.read()).status,200);
  for(const when of [Date.parse(newer.allowed_until),Date.parse(original.allowed_until)-1]){
    t.mock.timers.setTime(when);
    assert.equal((await me.list()).state,'none');assert.equal((await s.allowed()).size,0);
    await assert.rejects(me.read(),{status:403,code:'CHAT_DEVICE'});
    assert.equal((await s.result(first)).reason,'revoked');
    assert.equal((await s.result(second)).reason,'ended');
  }
});

test('旧批准自然到期后才重申，重申的撤销即使倒序也只属于新申请',async t=>{
  const s=setup(t),me=s.device(),first=await me.apply(),receipt=await first.approve();
  t.mock.timers.tick(250*DAY);await me.renew();
  const end=Date.parse(receipt.allowed_until);
  t.mock.timers.setTime(end+1000);
  assert.equal((await s.result(first)).reason,'ended');
  const fresh=await me.apply();
  t.mock.timers.setTime(end-1000);await me.revoke(fresh.device_id);
  t.mock.timers.setTime(end+2000);
  assert.equal((await s.result(first)).reason,'ended');
  assert.equal((await s.result(fresh)).reason,'revoked');
  await assert.rejects(me.read(),{status:403,code:'CHAT_DEVICE'});
});
