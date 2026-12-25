// 鱼搭子聊天的设备批准：签的就是看到的那份确认书；回执丢了只能用同一把批准钥匙查那一份申请的结果。
// 全部合成数据、临时内存库、当场生成的钥匙。这里的签名只证明钥匙对，不证明真人在场。
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import test,{after} from 'node:test';
import worker from '../dist/server/index.js';
import {CHAT_GRANT_DAYS,CHAT_TERMS} from '../src/ayah-devices.mjs';
import {fixture,PASSWORD,USERNAME} from './harness.mjs';

const pair=()=>{const keys=generateKeyPairSync('ed25519');return {key:keys.privateKey,pub:keys.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')};};
const ayah=pair(),chat=pair(),desk=pair(),APPROVER='/api/v1/auth/ayah-devices/approver',CHAT='/auth/buddy-chat-devices',C='buddy-chat';
const sha=text=>createHash('sha256').update(text,'utf8').digest('hex'),DAY=86400000;
const PHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Mobile Safari/604.1';

// 建库最费时间，所以整份测试共用一个临时库；每条开始前把两本设备账、登录和登录次数清空，互不影响。
let shared;after(async()=>(await shared)?.mf.dispose());
async function site(t,more={}) {
  const app=await (shared??=fixture(null)),origin=app.origin,db=app.db;
  await db.batch(["matrix_audit WHERE entity_id IN ('ayah-devices','buddy-chat-devices')",'matrix_sessions','matrix_login_attempts'].map(rows=>db.prepare('DELETE FROM '+rows)));
  const owner=(await db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  // 提交前、提交后各留一个口子，用来造「正好在那一刻」的情况。
  const hook={before:null,after:null},DB={prepare:sql=>db.prepare(sql),batch:async list=>{
    const {before,after}=hook;hook.before=hook.after=null;
    if(before)await before();
    const out=await db.batch(list);
    if(after)await after();
    return out;
  }};
  const env={DB,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',
    AYAH_APPROVER_PUBLIC:ayah.pub,BUDDY_CHAT_APPROVER_PUBLIC:chat.pub,BUDDY_CHAT_DESK_PUBLIC:desk.pub,...more};
  const call=async(path,{method='GET',body,raw,headers={}}={})=>{
    const h=new Headers(headers);if(body!==undefined||raw!==undefined)h.set('Content-Type','application/json');
    const r=await worker.fetch(new Request(origin+path,{method,headers:h,redirect:'manual',body:raw??(body===undefined?undefined:JSON.stringify(body))}),env);
    const text=await r.text();let json;try {json=JSON.parse(text);} catch {}
    return {status:r.status,headers:r.headers,data:json?.data,code:json?.error?.code,text};
  };
  const login=async()=>{
    const r=await call('/api/v1/auth/login',{method:'POST',headers:{Origin:origin},body:{username:USERNAME,password:PASSWORD}});assert.equal(r.status,200,r.text);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    const web=(method,path,body,extra={})=>call('/api/v1'+path,{method,body,headers:{Origin:origin,Cookie:cookie,'User-Agent':PHONE,'X-Public-Business':'1','X-Buddy-Chat':'1',...extra}});
    return {web,apply:async(base=CHAT)=>{const r=await web('POST',base+'/apply',{});assert.equal(r.status,200,r.text);return r.data.code;},
      state:async()=>(await web('GET',CHAT)).data,
      read:async()=>{const {grant}=(await web('GET',CHAT)).data;return web('GET','/buddy/chat',undefined,{'X-Buddy-Grant':grant||''});},
      revoke:async()=>{const id=(await rows()).at(-1).detail.device;return web('POST',CHAT+'/revoke',{id});}};
  };
  const signed=(body,{key=chat.key,at=Date.now(),target=origin+APPROVER,sent}={})=>{
    const raw=JSON.stringify(body);
    return call(APPROVER,{method:'POST',raw:sent??raw,headers:{'X-Ayah-Signature':'t='+at+',sig='+sign(null,Buffer.from(['POST',target,at,raw].join('\n')),key).toString('base64')}});
  };
  const show=code=>signed({action:'show',code,scope:C});
  const approve=(code,challenge,more)=>signed({action:'approve',challenge,code,scope:C},more);
  const result=({apply_id,challenge},more)=>signed({action:'result',apply_id,challenge,scope:C},more);
  /** 像批准端那样看一份申请：从确认书原文里取内容，自己算摘要。 */
  const seen=async code=>{const r=await show(code);assert.equal(r.status,200,r.text);const paper=JSON.parse(r.data.statement);
    return {code,data:r.data,paper,apply_id:paper.apply_id,challenge:sha(r.data.statement)};};
  const rows=async(book='buddy-chat-devices')=>(await db.prepare('SELECT rowid,id,action,detail_json,created_at FROM matrix_audit WHERE entity_id=? ORDER BY rowid').bind(book).all()).results
    .map(({detail_json,...row})=>({...row,detail:JSON.parse(detail_json)}));
  const allows=async()=>(await rows()).filter(row=>row.action==='ayah_device.allow');
  const patch=(id,path,value)=>db.prepare('UPDATE matrix_audit SET detail_json=json_set(detail_json,?,?) WHERE id=?').bind(path,value,id).run();
  const revision=async()=>(await db.prepare('SELECT revision FROM matrix_control WHERE id=1').first()).revision;
  return {db,env,origin,owner,hook,call,login,signed,show,approve,result,seen,rows,allows,patch,revision};
}
const past=()=>new Date(Date.now()-1000).toISOString();

test('默认关着：没配齐两把公钥时，查看、批准、查结果都是 404，什么也不写',async t=>{
  const s=await site(t,{BUDDY_CHAT_APPROVER_PUBLIC:undefined}),me=await s.login(),gone={apply_id:randomUUID(),challenge:'a'.repeat(64)};
  const closed=async why=>{for(const r of [await s.show('123456'),await s.approve('123456',gone.challenge),await s.result(gone),await me.web('POST',CHAT+'/apply',{})]) {
    assert.equal(r.status,404,why+r.text);assert.equal(r.code,'BUDDY_CHAT_CLOSED');}};
  await closed('缺批准公钥');
  for(const same of [ayah.pub,desk.pub]) {s.env.BUDDY_CHAT_APPROVER_PUBLIC=same;await closed('借用别的公钥');}
  s.env.BUDDY_CHAT_APPROVER_PUBLIC=chat.pub;s.env.BUDDY_CHAT_DESK_PUBLIC=undefined;await closed('缺接单台公钥');
  assert.deepEqual(await s.rows(),[]);
});

test('确认书写全了本人看到的内容，摘要就是要签的挑战；六位码不在里面',async t=>{
  const s=await site(t),me=await s.login(),before=Date.now(),code=await me.apply(),view=await s.seen(code),{data,paper}=view,[row]=await s.rows();
  assert.equal(view.challenge,data.challenge);
  assert.deepEqual(Object.keys(paper),['purpose','version','origin','account','keys','apply_id','device_id','label','country','applied_at','expires_at','scope','grant_days','terms']);
  assert.deepEqual([paper.purpose,paper.version,paper.origin,paper.scope,paper.grant_days],['haoduoyu.buddy-chat.device-approval',2,s.origin,C,CHAT_GRANT_DAYS]);
  assert.deepEqual(paper.terms,[...CHAT_TERMS]);assert.match(paper.terms.join(''),/全部聊天记录.*最长 400 天.*仍会送达.*不能证明.*删除、付款/);
  assert.equal(paper.apply_id,row.id);assert.equal(paper.device_id,row.detail.device);assert.equal(paper.keys,sha(JSON.stringify([desk.pub,chat.pub])));
  for(const name of ['label','country','applied_at','expires_at','scope'])assert.equal(paper[name],data[name],name);
  assert.equal(paper.label,'iPhone · Safari');assert.equal(paper.country,null);assert.equal(data.allowed,false);
  assert.ok(Date.parse(paper.applied_at)>=before-1000&&Math.abs(Date.parse(paper.expires_at)-Date.parse(paper.applied_at)-600000)<1000&&Math.abs(Date.parse(data.now)-Date.now())<5000);
  assert.ok(!data.statement.includes('"'+code+'"')&&!data.statement.includes(s.owner)&&!data.statement.includes(USERNAME));
  assert.equal((await s.seen(code)).data.statement,data.statement);   // 再看一次，一字不差
  assert.equal((await s.rows()).length,1);
});

test('看过之后任何一项变了，原来那次签名都用不了',async t=>{
  const s=await site(t),me=await s.login(),code=await me.apply(),view=await s.seen(code),[{id,created_at,detail}]=await s.rows();
  for(const [path,value] of [['$.label','Windows 电脑 · Chrome'],['$.country','ZZ'],['$.expires_at',new Date(Date.now()+300000).toISOString()]]) {
    await s.patch(id,path,value);
    assert.equal((await s.approve(code,view.challenge)).status,409,path);
    assert.notEqual((await s.seen(code)).challenge,view.challenge);assert.equal((await s.result(view)).status,404,path);
    await s.patch(id,path,detail[path.slice(2)]);
  }
  await s.db.prepare('UPDATE matrix_audit SET created_at=? WHERE id=?').bind(new Date(Date.parse(created_at)-60000).toISOString(),id).run();
  assert.equal((await s.approve(code,view.challenge)).status,409,'申请时间');
  await s.db.prepare('UPDATE matrix_audit SET created_at=? WHERE id=?').bind(created_at,id).run();
  // 另一台设备的申请：拿这一份的签名去批另一份也不行。
  const other=await s.login(),second=await other.apply();
  assert.equal((await s.approve(second,view.challenge)).status,409);
  assert.deepEqual(await s.allows(),[]);assert.equal((await me.read()).status,403);
  assert.equal((await s.approve(code,view.challenge)).status,200);
  assert.equal((await me.read()).status,200);assert.equal((await other.read()).status,403);
});

test('批准的回执写明是哪份申请、到什么时候；同一份只批一次，并发也只留一条',async t=>{
  const s=await site(t),me=await s.login(),view=await s.seen(await me.apply());
  const all=await Promise.all(Array.from({length:5},()=>s.approve(view.code,view.challenge))),ok=all.filter(r=>r.status===200);
  assert.equal(ok.length,1);assert.ok(all.every(r=>[200,404].includes(r.status)),all.map(r=>r.status).join());
  const [given,...more]=await s.allows();assert.equal(more.length,0);
  assert.deepEqual(ok[0].data,{label:view.paper.label,country:null,applied_at:view.paper.applied_at,allowed:true,scope:C,apply_id:view.apply_id,challenge:view.challenge,
    allowed_at:given.created_at,allowed_until:given.detail.until});
  assert.equal(Date.parse(given.detail.until)-Date.parse(given.created_at),CHAT_GRANT_DAYS*DAY);
  assert.deepEqual([given.detail.apply,given.detail.challenge,given.detail.device],[view.apply_id,view.challenge,view.paper.device_id]);
  assert.equal((await s.approve(view.code,view.challenge)).status,404);
});

test('回执丢了：查那一份申请就知道批成了，和原回执一样；查多少次都不写库',async t=>{
  const s=await site(t),me=await s.login(),view=await s.seen(await me.apply());
  s.hook.after=()=>{throw new Error('合成断线：已经写进去了，回执没回来');};
  assert.ok((await s.approve(view.code,view.challenge)).status>=500);
  const before=[await s.revision(),(await s.rows()).length];
  const [r,again]=[await s.result(view),await s.result(view)],[given]=await s.allows();
  assert.equal(r.status,200,r.text);
  assert.deepEqual([r.data.outcome,r.data.final,r.data.active,r.data.reason],['approved',true,true,null]);
  assert.deepEqual(r.data.receipt,{label:view.paper.label,country:null,applied_at:view.paper.applied_at,allowed:true,scope:C,apply_id:view.apply_id,challenge:view.challenge,
    allowed_at:given.created_at,allowed_until:given.detail.until});
  assert.deepEqual(again.data.receipt,r.data.receipt);assert.equal(r.headers.get('cache-control'),'private, no-store');
  assert.deepEqual([await s.revision(),(await s.rows()).length],before);assert.equal((await me.read()).status,200);
});

test('没写进去的断线：结果是「还没批」，不是定论；查询不会替人批准',async t=>{
  const s=await site(t),me=await s.login(),view=await s.seen(await me.apply());
  s.hook.before=()=>{throw new Error('合成断线：没有写进去');};
  assert.ok((await s.approve(view.code,view.challenge)).status>=500);
  const r=await s.result(view);
  assert.deepEqual([r.data.outcome,r.data.final,r.data.active,r.data.reason,r.data.receipt],['pending',false,false,null,undefined]);
  assert.deepEqual(await s.allows(),[]);assert.equal((await me.state()).state,'waiting');assert.equal((await me.read()).status,403);
  await s.patch(view.apply_id,'$.expires_at',past());
  assert.equal((await s.result(view)).status,404);   // 改过的申请对不上原来那份确认书
});

test('查结果和批准用同一道验签：没签名、网页登录、别的钥匙、过时、改内容都不行；只给短码也不行',async t=>{
  const s=await site(t),me=await s.login(),view=await s.seen(await me.apply()),{code,apply_id,challenge}=view,body={action:'result',apply_id,challenge,scope:C};
  assert.equal((await s.approve(code,challenge)).status,200);
  for(const r of [await s.call(APPROVER,{method:'POST',body}),await me.web('POST','/auth/ayah-devices/approver',body),await s.result(view,{key:ayah.key}),await s.result(view,{key:desk.key}),
    await s.result(view,{at:Date.now()-61000}),await s.result(view,{at:Date.now()+61000}),await s.result(view,{target:'https://other.example'+APPROVER}),
    await s.signed({action:'show',code,scope:C},{sent:JSON.stringify(body)})]) {assert.equal(r.status,401,r.text);assert.ok(!r.text.includes('iPhone'));}
  for(const bad of [{action:'result',code,scope:C},{...body,code},{action:'result',apply_id,scope:C},{action:'result',challenge,scope:C},{...body,apply_id:code},{...body,apply_id:[apply_id]},
    {...body,challenge:'x'},{...body,challenge:null},{...body,extra:1}])assert.equal((await s.signed(bad)).status,400,JSON.stringify(bad));
  // 交办那本账没有这个动作：不写范围或写 ayah 都不收，用交办钥匙签也一样。
  for(const bad of [{action:'result',apply_id,challenge},{...body,scope:'ayah'},{action:'result',code}])assert.equal((await s.signed(bad,{key:ayah.key})).status,400);
  for(const wrong of [{apply_id:randomUUID(),challenge},{apply_id,challenge:'0'.repeat(64)}]) {const r=await s.result(wrong);assert.equal(r.status,404);assert.ok(!r.text.includes('iPhone'));}
});

test('没批成的都有定论：重新申请、撤销、退出登录、过期；旧签名也跟着作废',async t=>{
  const s=await site(t);
  const say=async(view,reason)=>{const r=await s.result(view);assert.equal(r.status,200,r.text);
    assert.deepEqual([r.data.outcome,r.data.final,r.data.active,r.data.reason],['not_approved',true,false,reason]);
    assert.ok([404,409].includes((await s.approve(view.code,view.challenge)).status),reason);};
  const a=await s.login(),first=await s.seen(await a.apply()),second=await s.seen(await a.apply());
  await say(first,'replaced');assert.equal((await s.result(second)).data.outcome,'pending');
  assert.equal((await a.revoke()).status,200);await say(second,'revoked');await say(first,'replaced');
  const b=await s.login(),third=await s.seen(await b.apply());assert.equal((await b.web('POST','/auth/sign-out')).status,200);await say(third,'signed_out');
  // 过期：把时间拨到两分钟前申请、刚刚到期，再按那份内容算摘要。
  const c=await s.login(),view=await s.seen(await c.apply()),expires_at=past(),statement=JSON.stringify({...view.paper,expires_at});
  await s.patch(view.apply_id,'$.expires_at',expires_at);await say({...view,challenge:sha(statement)},'expired');
  assert.deepEqual(await s.allows(),[]);
});

test('写入那一刻申请到期或登录没了：批不进去',async t=>{
  const s=await site(t),me=await s.login(),view=await s.seen(await me.apply());
  // 读的时候还没过期，写之前正好到期：只动这一行，不涨改动号，靠写入语句自己拦住。
  const expires_at=new Date(Date.now()+1500).toISOString(),statement=JSON.stringify({...view.paper,expires_at}),late={...view,challenge:sha(statement)};
  await s.patch(view.apply_id,'$.expires_at',expires_at);
  let hit=0;s.hook.before=async()=>{hit++;await new Promise(done=>setTimeout(done,Date.parse(expires_at)-Date.now()+100));};
  assert.equal((await s.approve(view.code,late.challenge)).status,404);assert.equal(hit,1);
  assert.equal((await s.result(late)).data.reason,'expired');
  const other=await s.login(),next=await s.seen(await other.apply());
  s.hook.before=async()=>{hit++;await s.db.prepare('DELETE FROM matrix_sessions').run();};
  assert.equal((await s.approve(next.code,next.challenge)).status,404);assert.equal(hit,2);
  assert.equal((await s.result(next)).data.reason,'signed_out');assert.deepEqual(await s.allows(),[]);
});

test('核对之后、写入之前被撤销或换了申请：旧签名批不进去',async t=>{
  const s=await site(t),me=await s.login();
  const view=await s.seen(await me.apply());let code;
  s.hook.before=async()=>{code=await me.apply();};
  assert.ok([404,409].includes((await s.approve(view.code,view.challenge)).status));assert.equal((await s.result(view)).data.reason,'replaced');
  const next=await s.seen(code);
  s.hook.before=async()=>{assert.equal((await me.revoke()).status,200);};
  assert.equal((await s.approve(next.code,next.challenge)).status,404);assert.equal((await s.result(next)).data.reason,'revoked');
  assert.deepEqual(await s.allows(),[]);assert.equal((await me.state()).state,'none');
});

test('批过又撤销、重新申请再批：各查各的，旧的那份说批过但已停用，不会认成新的',async t=>{
  const s=await site(t),me=await s.login(),one=await s.seen(await me.apply());
  assert.equal((await s.approve(one.code,one.challenge)).status,200);
  const was=(await s.result(one)).data.receipt;assert.equal((await me.revoke()).status,200);
  const stopped=async reason=>{const {data}=await s.result(one);assert.deepEqual([data.outcome,data.final,data.active,data.reason],['approved',true,false,reason]);assert.deepEqual(data.receipt,was);};
  await stopped('revoked');assert.equal((await me.read()).status,403);
  const two=await s.seen(await me.apply());assert.notEqual(two.apply_id,one.apply_id);
  assert.equal((await s.result(two)).data.outcome,'pending');assert.ok([404,409].includes((await s.approve(two.code,one.challenge)).status));
  assert.equal((await s.approve(two.code,two.challenge)).status,200);
  assert.equal((await s.result(two)).data.active,true);await stopped('revoked');
  assert.equal((await s.result({apply_id:one.apply_id,challenge:two.challenge})).status,404);
  assert.equal((await me.web('POST','/auth/sign-out')).status,200);
  const {data}=await s.result(two);assert.deepEqual([data.outcome,data.active,data.reason],['approved',false,'signed_out']);
});

test('授权只到批准时写下的截止时间；没写截止时间的旧记录不算；换批准公钥后全部作废',async t=>{
  const s=await site(t),me=await s.login(),view=await s.seen(await me.apply());
  assert.equal((await s.approve(view.code,view.challenge)).status,200);assert.equal((await me.read()).status,200);
  const [{id,detail}]=await s.allows(),shut=async()=>{assert.equal((await me.read()).status,403);const now=await me.state();assert.equal(now.state,'none');assert.deepEqual(now.devices,[]);assert.ok(!('grant' in now));};
  await s.patch(id,'$.until',past());await shut();assert.equal((await s.result(view)).data.reason,'ended');
  await s.db.prepare("UPDATE matrix_audit SET detail_json=json_remove(detail_json,'$.until') WHERE id=?").bind(id).run();await shut();
  await s.patch(id,'$.until',detail.until);assert.equal((await me.read()).status,200);
  const next=pair();s.env.BUDDY_CHAT_APPROVER_PUBLIC=next.pub;await shut();
  assert.equal((await s.result(view)).status,401);assert.equal((await s.result(view,{key:next.key})).status,404);
  assert.match(await me.apply(),/^\d{6}$/);   // 可以按新的钥匙重新申请
});

test('原来的「交办给阿雅」一字不变：不带确认书、不带截止时间，请求和回执都是老样子',async t=>{
  const s=await site(t),me=await s.login(),base='/auth/ayah-devices',code=await me.apply(base),old=body=>s.signed(body,{key:ayah.key});
  const shown=(await old({action:'show',code})).data,given=(await old({action:'approve',code})).data;
  assert.deepEqual(shown,{label:'iPhone · Safari',country:null,applied_at:shown.applied_at,allowed:false,scope:'ayah'});assert.deepEqual(given,{...shown,allowed:true});
  const [,allow]=await s.rows('ayah-devices');assert.deepEqual(Object.keys(allow.detail),['device']);
  assert.equal((await me.web('GET',base)).data.state,'allowed');assert.equal((await me.state()).state,'none');assert.deepEqual(await s.rows(),[]);
});
