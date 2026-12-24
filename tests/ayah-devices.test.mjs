// 「阿雅，」交办证明：只有在专属聊天里核对过的设备、主人亲手新发的那一条才有。全部合成数据。
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import test from 'node:test';
import worker from '../dist/server/index.js';
import {digest} from '../src/security.mjs';
import {fixture,PASSWORD,USERNAME} from './harness.mjs';

const TEXT='阿雅，整理昨天的碎碎念',BASE='/api/v1/auth/ayah-devices';
const keys=generateKeyPairSync('ed25519'),PUBLIC=keys.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64');
const today=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);

async function site(t) {
  const app=await fixture(t),origin=app.origin,owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',
    DIARY_PAGE:'1',RECORDING_LIBRARY:'1',AYAH_APPROVER_PUBLIC:PUBLIC};
  const call=async(path,{method='GET',body,raw,headers={},form}={})=>{
    const h=new Headers(headers);if(body!==undefined||raw!==undefined)h.set('Content-Type','application/json');if(form)h.set('Content-Type','application/x-www-form-urlencoded');
    const r=await worker.fetch(new Request(origin+path,{method,headers:h,redirect:'manual',body:form?new URLSearchParams(form).toString():raw??(body===undefined?undefined:JSON.stringify(body))}),env);
    const text=await r.text();let json;try {json=JSON.parse(text);} catch {}
    return {status:r.status,headers:r.headers,json,data:json?.data,code:json?.error?.code,text};
  };
  const login=async(ua='Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Mobile Safari/604.1')=>{
    const r=await call('/api/v1/auth/login',{method:'POST',headers:{Origin:origin},body:{username:USERNAME,password:PASSWORD}});assert.equal(r.status,200,r.text);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    const web=(method,path,body,more={})=>call(path.startsWith('/api/')?path:'/api/v1'+path,{method,body,headers:{Origin:origin,Cookie:cookie,'User-Agent':ua,'X-Public-Business':'1','X-Note-Labels-Version':'3',...more}});
    return {cookie,web,
      apply:async()=>(await web('POST',BASE+'/apply',{})),
      state:async()=>(await web('GET',BASE)).data,
      write:async(text=TEXT,{asked=true,id=randomUUID(),version=0,save_id=randomUUID(),labels=['生活']}={})=>{const r=await web('PUT','/note-entries/'+id,{category:'life',date:today(),text,version,save_id,labels},asked?{'X-Ayah-Request':'1'}:{});return {...r,id,save_id};}};
  };
  const approver=(body,{at=Date.now(),key=keys.privateKey,target=origin+BASE+'/approver',sent}={})=>{
    const raw=JSON.stringify(body);
    return call(BASE+'/approver',{method:'POST',raw:sent??raw,headers:{'X-Ayah-Signature':'t='+at+',sig='+sign(null,Buffer.from(['POST',target,at,raw].join('\n')),key).toString('base64')}});
  };
  const approve=code=>approver({action:'approve',code});
  const allowed=async ua=>{const d=await login(ua),code=(await d.apply()).data.code;assert.equal((await approve(code)).status,200);return d;};
  /** 接单台那份登录来核对。 */
  const robot=await login('robot'),proof=id=>robot.web('GET','/note-entries/'+id+'/owner-request');
  return {app,env,origin,owner,call,login,approver,approve,allowed,robot,proof};
}

test('一台设备从申请到交办：码只在申请时出现；批准后新写的才有证明；证明只有摘要，没有正文',async t=>{
  const s=await site(t),phone=await s.login();
  assert.deepEqual(await phone.state(),{state:'none',expires_at:null,devices:[]});
  const before=await phone.write();assert.equal(before.status,200);
  const applied=await phone.apply();assert.match(applied.data.code,/^\d{6}$/);
  const waiting=await phone.state();assert.equal(waiting.state,'waiting');assert.ok(!JSON.stringify(waiting).includes(applied.data.code));
  assert.equal((await s.proof((await phone.write()).id)).status,404);
  const shown=await s.approver({action:'show',code:applied.data.code});
  assert.equal(shown.data.label,'iPhone · Safari');assert.equal(shown.data.allowed,false);assert.equal((await phone.state()).state,'waiting');
  assert.equal((await s.approve(applied.data.code)).data.allowed,true);
  const now=await phone.state();assert.equal(now.state,'allowed');assert.equal(now.devices.length,1);assert.equal(now.devices[0].current,true);
  const note=await phone.write(),proof=(await s.proof(note.id)).data;
  assert.deepEqual(proof,{id:note.id,verified:true,text_sha256:createHash('sha256').update(TEXT).digest('hex'),created_at:note.data.created_at});
  assert.equal((await s.proof(before.id)).status,404);   // 批准之前写的不补认
  const audit=JSON.stringify((await s.app.db.prepare('SELECT * FROM matrix_audit').all()).results);
  assert.ok(!audit.includes('整理昨天')&&!audit.includes(phone.cookie.split('=')[1])&&!audit.includes('"'+applied.data.code+'"'));
});

test('光有登录或密码不行：别的登录、没批准的设备、接单台那份登录写的都没有证明',async t=>{
  const s=await site(t);await s.allowed();
  const other=await s.login('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0');
  for(const d of [other,s.robot]) {const n=await d.write();assert.equal(n.status,200);assert.equal((await s.proof(n.id)).status,404);assert.equal((await d.state()).state,'none');}
});

test('不是主人亲手新发的都没有证明：没点发送、不是交办、改旧的、重放',async t=>{
  const s=await site(t),phone=await s.allowed();
  assert.equal((await s.proof((await phone.write(TEXT,{asked:false})).id)).status,404);           // 语音直存、补发、录音转写
  for(const text of ['今天天气不错','跟阿雅说，整理碎碎念','「阿雅，整理碎碎念」',' 阿雅，整理碎碎念'])assert.equal((await s.proof((await phone.write(text)).id)).status,404,text);
  const plain=await phone.write('今天天气不错');
  assert.equal((await phone.write(TEXT,{id:plain.id,version:1})).status,200);assert.equal((await s.proof(plain.id)).status,404);
  const note=await phone.write(),again=await phone.write(TEXT,{id:note.id,save_id:note.save_id});
  assert.equal(again.status,200);
  assert.equal((await s.app.db.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='note.owner_request'").first()).n,1);
  // 助理后来改了正文：摘要还是主人当时那句，接单台一比就对不上。
  await s.robot.web('PUT','/note-entries/'+note.id,{category:'life',date:today(),text:'阿雅，整理全年碎碎念',version:1,save_id:randomUUID()},{'X-Ayah-Request':'1'});
  assert.equal((await s.proof(note.id)).data.text_sha256,digest(TEXT));
});

test('MCP 和助理钥匙：带上标记也没有证明，碰不到设备接口，也批准不了',async t=>{
  const s=await site(t),phone=await s.allowed();
  const verifier=randomBytes(32).toString('hex'),redirect='https://claude.ai/api/mcp/auth_callback';
  const ok=await s.call('/oauth/authorize',{method:'POST',headers:{Origin:s.origin,Cookie:phone.cookie},form:{response_type:'code',client_id:'claude-1',redirect_uri:redirect,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}});
  const token=(await s.call('/oauth/token',{method:'POST',form:{grant_type:'authorization_code',code:new URL(ok.headers.get('location')).searchParams.get('code'),code_verifier:verifier,redirect_uri:redirect}})).json.access_token;
  const tool=async(name,args)=>(await s.call('/mcp',{method:'POST',headers:{Authorization:'Bearer '+token},body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}})).json.result;
  const added=JSON.parse((await tool('add_note',{text:TEXT})).content[0].text);assert.equal((await s.proof(added.id)).status,404);
  const id=randomUUID(),body={category:'life',date:today(),text:TEXT,version:0,save_id:randomUUID(),labels:['生活']};
  const put=await tool('api_request',{method:'PUT',path:'/note-entries/'+id,body,headers:{'X-Note-Labels-Version':'3','X-Ayah-Request':'1'}});assert.ok(!put.isError,put.content[0].text);
  assert.equal((await s.proof(id)).status,404);
  for(const [method,path] of [['GET',''],['POST','/apply'],['POST','/revoke'],['POST','/approver']])
    assert.ok((await tool('api_request',{method,path:'/auth/ayah-devices'+path,body:method==='POST'?{}:undefined})).isError,path);
  const key='hdys_'+randomBytes(32).toString('hex');
  await s.app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)').bind(randomUUID(),'合成助理',digest(key),'[]',JSON.stringify(['service:assistant:'+s.owner+':0:-']),new Date().toISOString()).run();
  const auth={Authorization:'Bearer '+key,'X-Note-Labels-Version':'3','X-Ayah-Request':'1'},nid=randomUUID();
  assert.equal((await s.call('/api/v1/note-entries/'+nid,{method:'PUT',headers:auth,body:{...body,save_id:randomUUID()}})).status,200);
  assert.equal((await s.proof(nid)).status,404);
  assert.equal((await s.call(BASE+'/apply',{method:'POST',headers:auth,body:{}})).status,403);
  assert.equal((await s.call(BASE)).status,401);
});

test('批准只认私钥签名：没签名、换钥匙、改内容、过时、换地址都不行；网页登录也批不了',async t=>{
  const s=await site(t),phone=await s.login(),code=(await phone.apply()).data.code,body={action:'approve',code},wrong=generateKeyPairSync('ed25519').privateKey;
  for(const r of [await phone.web('POST',BASE+'/approver',body),await s.call(BASE+'/approver',{method:'POST',body}),await s.approver(body,{key:wrong}),
    await s.approver(body,{at:Date.now()-61000}),await s.approver(body,{at:Date.now()+61000}),await s.approver(body,{target:'https://other.example'+BASE+'/approver'}),
    await s.approver({action:'show',code},{sent:JSON.stringify(body)})])assert.equal(r.status,401,r.text);
  assert.equal((await phone.state()).state,'waiting');
  for(const bad of [{action:'approve',code:'12345'},{action:'revoke',code},{action:'approve',code,extra:1}])assert.equal((await s.approver(bad)).status,400);
  delete s.env.AYAH_APPROVER_PUBLIC;assert.equal((await s.approve(code)).status,401);   // 正式环境只认写死的那把公钥
});

test('码：错的、用过的、过期的、重新申请前的都不行；撤销后旧批准不能重放',async t=>{
  const s=await site(t),phone=await s.login(),first=(await phone.apply()).data.code,second=(await phone.apply()).data.code;
  if(first!==second)assert.equal((await s.approve(first)).status,404);
  assert.equal((await s.approve(second===('000000')?'000001':'000000')).status,404);
  assert.equal((await s.approve(second)).status,200);assert.equal((await s.approve(second)).status,404);
  assert.equal((await phone.apply()).code,'ALREADY_ALLOWED');
  const {devices:[mine]}=await phone.state();assert.equal((await phone.web('POST',BASE+'/revoke',{id:mine.id})).status,200);
  assert.equal((await s.approve(second)).status,404);assert.equal((await phone.state()).state,'none');
  const third=(await phone.apply()).data.code;
  await s.app.db.prepare("UPDATE matrix_audit SET detail_json=json_set(detail_json,'$.expires_at','2026-01-01T00:00:00.000Z') WHERE action='ayah_device.apply'").run();
  assert.equal((await s.approve(third)).status,404);assert.equal((await phone.state()).state,'none');
});

test('多端各批各的；从电脑撤销手机，手机写过的证明马上作废，电脑不受影响；退出登录也作废',async t=>{
  const s=await site(t),phone=await s.allowed(),desk=await s.allowed('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36');
  const a=await phone.write(),b=await desk.write();
  assert.ok((await s.proof(a.id)).data.verified&&(await s.proof(b.id)).data.verified);
  const {devices}=await desk.state();assert.deepEqual(devices.map(d=>d.label).sort(),['Windows 电脑 · Chrome','iPhone · Safari']);
  assert.equal((await desk.web('POST',BASE+'/revoke',{id:devices.find(d=>!d.current).id})).status,200);
  assert.equal((await s.proof(a.id)).data.verified,false);assert.equal((await s.proof(b.id)).data.verified,true);
  assert.equal((await s.proof((await phone.write()).id)).status,404);
  assert.equal((await desk.web('POST',BASE+'/revoke',{id:devices.find(d=>!d.current).id})).status,404);
  assert.equal((await s.approve((await phone.apply()).data.code)).status,200);
  assert.equal((await s.proof(a.id)).data.verified,false);
  assert.equal((await s.proof((await phone.write()).id)).data.verified,true);
  assert.equal((await desk.web('POST','/auth/sign-out')).status,200);
  assert.equal((await s.proof(b.id)).data.verified,false);
});

test('跨站和不合规的请求进不来；申请有次数限制；自动化浏览器会写明',async t=>{
  const s=await site(t),phone=await s.login('Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/140.0 Safari/537.36');
  assert.equal((await phone.web('POST',BASE+'/apply',{},{Origin:'https://evil.example'})).status,403);
  assert.equal((await phone.web('POST',BASE+'/apply',{},{'X-Public-Business':'0'})).status,403);
  assert.equal((await phone.web('POST',BASE+'/revoke',{id:'x'})).status,400);assert.equal((await phone.web('DELETE',BASE)).status,405);
  const code=(await phone.apply()).data.code;assert.match((await s.approver({action:'show',code})).data.label,/自动化程序/);
  for(let i=0;i<9;i++)assert.equal((await phone.apply()).status,200);
  assert.equal((await phone.apply()).status,429);
});
