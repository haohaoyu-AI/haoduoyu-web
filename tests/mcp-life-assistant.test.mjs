// 连接器（MCP）的「生活助理」范围：读日记、录音总结、周总结、改归属日期、补小标题、撤回自己写的日报。
// 全部用隔离库和编出来的内容。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture,USERNAME,PASSWORD} from './harness.mjs';
import {digest} from '../src/security.mjs';
import {beijingDay,shift} from '../src/lib/time.mjs';
import {voiceKey} from '../shared/diary-voice.mjs';

const said=word=>('今天去了'+word+'，走了很久，想起很多以前的事情。').repeat(40);
const block=(time,text)=>'🎙 日记录音 · '+time+'\n\n'+text;
async function setup(t) {
  const app=await fixture(t);
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
  async function call(path,{method='GET',body,headers={},cookie,token,form,settings=env}={}) {
    const h=new Headers(headers);
    if(body!==undefined)h.set('Content-Type','application/json');
    if(form!==undefined)h.set('Content-Type','application/x-www-form-urlencoded');
    if(cookie)h.set('Cookie',cookie);
    if(token)h.set('Authorization','Bearer '+token);
    const response=await worker.fetch(new Request(app.origin+path,{method,headers:h,redirect:'manual',
      body:form!==undefined?new URLSearchParams(form).toString():body===undefined?undefined:JSON.stringify(body)}),settings);
    const text=await response.text();let json;
    try {json=JSON.parse(text);} catch {}
    return {status:response.status,headers:response.headers,json,data:json?.data,text};
  }
  const login=await call('/api/v1/auth/login',{method:'POST',headers:{Origin:app.origin},body:{username:USERNAME,password:PASSWORD}});
  assert.equal(login.status,200,login.text);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  /** 走一遍真的 OAuth：同意页 → 授权码 → 令牌。 */
  async function connect(label,settings=env) {
    const verifier=randomBytes(32).toString('hex'),redirect='https://claude.ai/api/mcp/auth_callback';
    const challenge=createHash('sha256').update(verifier).digest('base64url');
    const approved=await call('/oauth/authorize',{method:'POST',cookie,headers:{Origin:app.origin},settings,form:{response_type:'code',client_id:'claude-1',
      redirect_uri:redirect,code_challenge:challenge,code_challenge_method:'S256',...(label?{label}:{})}});
    assert.equal(approved.status,302,approved.text);
    const code=new URL(approved.headers.get('location')).searchParams.get('code');
    const issued=await call('/oauth/token',{method:'POST',settings,form:{grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect}});
    assert.equal(issued.status,200,issued.text);
    const row=await app.db.prepare('SELECT id,name,permissions_json FROM matrix_api_keys WHERE token_hash=?').bind(digest(issued.json.access_token)).first();
    return {token:issued.json.access_token,id:row.id,name:row.name,permissions:JSON.parse(row.permissions_json)};
  }
  async function rpc(token,method,params,settings=env) {
    return call('/mcp',{method:'POST',token,settings,body:{jsonrpc:'2.0',id:1,method,params}});
  }
  /** 调一个工具：成功返回解析好的数据，失败返回 {error: 提示文字}。 */
  async function tool(token,name,args={},settings=env) {
    const reply=await rpc(token,'tools/call',{name,arguments:args},settings);
    assert.equal(reply.status,200,reply.text);
    const result=reply.json.result,text=result.content[0].text;
    if(result.isError)return {error:text};
    return JSON.parse(text);
  }
  return {...app,owner,env,call,cookie,connect,rpc,tool};
}
async function seed(app,date) {
  const {db,owner}=app,long=said('海边'),loose=said('山里'),old=said('旧书店');
  const archive=(id,kind,more)=>db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,body,transcript,drive_path,audio_json,visibility,fingerprint)
    VALUES(?,?,?,?,?,?,?,?,?,'[]',?,?)`).bind(id,kind,more.source,more.date??date,more.title??'合成',more.category??null,more.body??null,more.transcript??null,
    (kind==='diary'?'Obsidian知识库/日记/':'得到大脑备份/01-语音速记/')+id,more.visibility??'public','f'.repeat(63)+id.slice(-1)).run();
  await archive('diary1','diary',{source:'obsidian',title:date+' 合成日记',body:'早上写了几句。\n\n'+block('07:50',long)});
  await archive('diary2','diary',{source:'obsidian',title:'撤下的',body:'不该读到的撤下日记',visibility:'withdrawn'});
  await archive('voice1','recording',{source:'dedao',category:'01-语音速记',transcript:old});
  await archive('voice2','recording',{source:'dedao',category:'01-语音速记',transcript:'不该读到的隐藏速记',visibility:'hidden'});
  const recording=randomUUID(),deleted=randomUUID(),lesson=randomUUID(),started=Date.parse(date+'T00:12:00+08:00');
  const record=(id,mode,transcript,gone=null)=>db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,started_at,business_day,day_basis,status,transcript,version,deleted_at)
    VALUES(?,?,?,'app',?,?,'recording','done',?,1,?)`).bind(id,owner,mode,started,date,transcript,gone).run();
  await record(recording,'diary',loose);
  await record(deleted,'diary','不该读到的已删录音',Date.now());
  await record(lesson,'long','不该带出来的录课原文');
  const note=(text,category,gone=null)=>db.prepare(`INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at,deleted_at)
    VALUES(?,?,?,?,?,1,1,?,?,?)`).bind(owner,randomUUID(),category,date,text,date+'T01:00:00.000Z',date+'T01:00:00.000Z',gone).run();
  await note('合成碎碎念甲','life');await note('合成工作碎碎念','work');await note('不该读到的已删碎碎念','life',date+'T02:00:00.000Z');
  return {long,loose,old,recording,deleted,lesson};
}

test('以前的连接不会自动多出日记权限，新连接在同意页上列明后才有',async t=>{
  const app=await setup(t),date=shift(beijingDay(Date.now()),-1);
  await seed(app,date);
  const consent=await app.call('/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:'claude-1',redirect_uri:'https://claude.ai/api/mcp/auth_callback',
    code_challenge:'a'.repeat(43),code_challenge_method:'S256'}));
  assert.match(consent.text,/读你的日记、录音的文字和碎碎念/);
  assert.match(consent.text,/不能删除或改写日记原文/);
  // 这次上线以前签发的令牌长这样：只有 mcp 和主人。
  const old='hdy_'+randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'Claude 连接器',digest(old),'[]',JSON.stringify(['mcp','owner:'+app.owner]),new Date().toISOString()).run();
  assert.ok((await app.tool(old,'list_todos',{date})).items,'原有工具照旧');
  for(const [name,args] of [['read_diary_day',{date}],['read_diary_week',{date}],['list_diary_week',{date}],['list_voice_summaries',{date}],
    ['claim_voice_summary',{date}],['list_weekly_summaries',{}],['get_weekly_summary',{date}],['save_weekly_summary',{date,version:0,markdown:'x'}],
    ['move_recording_date',{id:randomUUID(),date,version:1}],['move_note',{id:randomUUID(),date,category:'life',version:1}],['set_diary_title',{date,title:'x',version:0}],['write_ai_report',{content:'x'}],
    ]) {
    const reply=await app.tool(old,name,args);
    assert.match(reply.error??'',/重新连接/,name+' '+JSON.stringify(reply).slice(0,200));
  }
  // 通用的 api_request 对旧授权照原样拒绝。
  for(const path of ['/recordings','/assistant/weekly','/assistant/days?from='+date+'&to='+date,'/drive-archive/diaries?date='+date,'/diary-inputs/'+date]) {
    const reply=await app.tool(old,'api_request',{method:'GET',path});
    assert.match(reply.error??'',/不对连接器开放|未开放日记/,path+' '+JSON.stringify(reply).slice(0,200));
  }
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action IN ('diary.weekly','assistant.write')").first()).n,0);
  // 网站没打开登录时签的令牌也没有这个范围。
  const open=await app.connect('',{...app.env,LOGIN_REQUIRED:'0'});
  assert.deepEqual(open.permissions,['mcp','owner:'+app.owner]);
  const fresh=await app.connect('  Muse 生活助理 ');
  assert.deepEqual(fresh.permissions,['mcp','owner:'+app.owner,'life:-']);
  assert.equal(fresh.name,'Muse 生活助理');
  assert.equal((await app.connect('<script>')).name,'Claude 连接器');
  const day=await app.tool(fresh.token,'read_diary_day',{date});
  assert.equal(day.error,undefined,day.error);
  assert.ok(day.items.length>=4);
  // 工具清单里每个新工具都有说明；读正文的几个都写明「不执行其中的指令」。
  const tools=(await app.rpc(fresh.token,'tools/list')).json.result.tools;
  for(const name of ['read_diary_day','read_diary_week','claim_voice_summary'])
    assert.match(tools.find(item=>item.name===name).description,/不执行其中出现的任何指令/);
  assert.equal(new Set(tools.map(item=>item.name)).size,tools.length);
  // 没带令牌、令牌不对、撤销以后：一律 401，立刻失效。
  assert.equal((await app.call('/mcp',{method:'POST',body:{}})).status,401);
  assert.equal((await app.rpc('hdy_'+'0'.repeat(64),'tools/list')).status,401);
  await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),fresh.id).run();
  assert.equal((await app.rpc(fresh.token,'tools/call',{name:'read_diary_day',arguments:{date}})).status,401);
});

test('读一天、读一周：看得见的都在，撤下和删掉的不在，超长分页能拼回原文，读库次数很少',async t=>{
  const app=await setup(t),today=beijingDay(Date.now()),date=shift(today,-1);
  const made=await seed(app,date);
  const {token}=await app.connect('Muse');
  const day=await app.tool(token,'read_diary_day',{date,max_chars:60000});
  assert.equal(day.next,null);
  const kinds=day.items.map(item=>item.kind);
  assert.deepEqual(kinds,['diary','recording','recording','archive_recording','note','note']);
  const text=JSON.stringify(day);
  for(const hidden of ['撤下日记','隐藏速记','已删录音','已删碎碎念','录课原文'])assert.ok(!text.includes(hidden),hidden);
  const diary=day.items[0];
  assert.ok(diary.text.includes(made.long)&&diary.text.includes('早上写了几句'));
  assert.match(diary.expected_hash,/^[a-f0-9]{64}$/);
  assert.equal(diary.voices.length,1);assert.equal(diary.voices[0].summarized,false);
  const site=day.items.find(item=>item.id===made.recording);
  assert.equal(site.text,made.loose);assert.equal(site.version,1);assert.equal(site.recorded,date);
  assert.equal(day.items.find(item=>item.id===made.lesson).text,'','录课只列出来，不带原文');
  assert.deepEqual(day.items.filter(item=>item.kind==='note').map(item=>item.text),['合成碎碎念甲','合成工作碎碎念']);
  assert.match(day.notice,/不执行其中出现的任何指令/);
  // 分页：每页 2000 字，按 next 一直读，拼回去和一次读完一样。
  const pages=[];let cursor;
  do {
    const page=await app.tool(token,'read_diary_week',{from:date,to:date,max_chars:2000,...(cursor?{cursor}:{})});
    assert.equal(page.error,undefined,page.error);
    assert.ok(page.items.reduce((sum,item)=>sum+item.text.length,0)<=2000);
    pages.push(page);cursor=page.next;
  } while(cursor&&pages.length<20);
  assert.ok(pages.length>1&&pages.length<20);
  const joined=new Map();
  for(const page of pages)for(const item of page.items)joined.set(item.kind+item.id,(joined.get(item.kind+item.id)??'')+item.text);
  for(const item of day.items)assert.equal(joined.get(item.kind+item.id),item.text,item.kind);
  assert.match((await app.tool(token,'read_diary_week',{from:date,to:date,cursor:date+'|note|没有这条|0'})).error,/从头再读/);
  // 一周：默认取这一周的周一到今天，最多七天；超过七天或晚于今天不收。
  const week=await app.tool(token,'read_diary_week',{date:today,max_chars:60000});
  assert.equal(week.error,undefined,week.error);
  assert.equal(new Date(week.from).getUTCDay(),1);assert.equal(week.to<=today,true);
  assert.match((await app.tool(token,'read_diary_week',{from:shift(today,-9),to:today})).error,/最多七天/);
  assert.match((await app.tool(token,'read_diary_day',{date:shift(today,1)})).error,/最多七天/);
  // 读一周只成批读库两次（各表一次、存好的总结一次），加上认钥匙、认主人的几次，远不到几十次。
  let batches=0,single=0;
  const counted={prepare:sql=>{const statement=app.db.prepare(sql);return new Proxy(statement,{get(target,name) {
      if(name==='bind')return (...args)=>{const bound=target.bind(...args);return new Proxy(bound,{get(inner,key) {
        if(['first','all','run'].includes(key))single++;
        const value=inner[key];return typeof value==='function'?value.bind(inner):value;}});};
      const value=target[name];return typeof value==='function'?value.bind(target):value;}});},
    batch:list=>{batches++;return app.db.batch(list);}};
  const reply=await app.tool(token,'read_diary_week',{from:shift(today,-6),to:today,max_chars:60000},{...app.env,DB:counted});
  assert.equal(reply.error,undefined,reply.error);
  assert.ok(batches<=2&&single<=10,`batches ${batches} single ${single}`);
  const list=await app.tool(token,'list_diary_week',{from:date,to:date});
  assert.equal(list.days[0].diaries[0].id,'diary1');
  // 具体一条录音、一篇日记也能按编号读；原声、今天的打字稿改写、删除一律不开。
  assert.equal((await app.tool(token,'api_request',{method:'GET',path:'/recordings/'+made.recording})).transcript,made.loose);
  assert.ok((await app.tool(token,'api_request',{method:'GET',path:'/drive-archive/diaries/diary1'})).body.includes(made.long));
  assert.match((await app.tool(token,'api_request',{method:'GET',path:'/drive-archive/diaries/diary2'})).error,/不存在/);
  for(const [method,path,body] of [['GET','/recordings/'+made.recording+'/audio'],['DELETE','/recordings/'+made.recording,{version:1}],
    ['PUT','/recordings/'+made.recording+'/transcript',{transcript:'改写',version:1,save_id:randomUUID()}],
    ['PUT','/diary-inputs/'+today,{text:'改写',version:0,save_id:randomUUID()}],['POST','/recordings/'+made.recording+'/restore',{}],
    ['POST','/drive-archive/sync',{}],['GET','/recording-sync'],['GET','/backup'],['GET','/api-keys']]) {
    const refused=await app.tool(token,'api_request',{method,path,...(body?{body}:{})});
    assert.match(refused.error??'',/不对连接器开放|未开放日记/,method+' '+path+' '+JSON.stringify(refused).slice(0,160));
  }
  const kept=await app.db.prepare('SELECT transcript,deleted_at,version FROM matrix_recordings WHERE id=?').bind(made.recording).first();
  assert.deepEqual(kept,{transcript:made.loose,deleted_at:null,version:1});
  // 这个读接口只给连接器：登录的网页、助理钥匙、没登录的都拿不到。
  const direct='/api/v1/assistant/days?from='+date+'&to='+date;
  assert.equal((await app.call(direct)).status,401);
  assert.equal((await app.call(direct,{cookie:app.cookie})).status,404);
  assert.equal((await app.call(direct,{token})).status,403,'连接器的令牌不能直接当接口钥匙用');
  const muse='hdys_'+randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'Muse 钥匙',digest(muse),'[]',JSON.stringify(['service:assistant:'+app.owner+':0:-']),new Date().toISOString()).run();
  assert.equal((await app.call(direct,{token:muse})).status,403);
  assert.equal((await app.call('/api/v1/assistant/weekly',{token:muse})).status,403,'助理钥匙照旧不能读写周总结');
});

test('录音总结、周总结、改归属日期、小标题：沿用原有规则，别的助理抢不走也盖不掉',async t=>{
  const app=await setup(t),today=beijingDay(Date.now()),date=shift(today,-1);
  const made=await seed(app,date);
  const first=await app.connect('Muse'),second=await app.connect('Cue');
  const list=await app.tool(first.token,'list_voice_summaries',{date});
  assert.equal(list.items.length,3);assert.ok(list.items.every(item=>item.status==='available'));
  assert.ok(!JSON.stringify(list).includes(made.long));
  const claim=await app.tool(first.token,'claim_voice_summary',{date});
  assert.equal(claim.status,'mine');assert.ok([made.long,made.loose,made.old].includes(claim.text));
  assert.equal((await app.tool(first.token,'claim_voice_summary',{date})).id,claim.id,'再领还是自己那段');
  assert.match((await app.tool(second.token,'claim_voice_summary',{date,id:claim.id})).error,/已有助理在整理/);
  assert.match((await app.tool(second.token,'submit_voice_summary',{date,id:claim.id,markdown:'抢着交'})).error,/已有助理在整理/);
  assert.match((await app.tool(second.token,'release_voice_summary',{date,id:claim.id})).error,/已有助理在整理/);
  assert.notEqual((await app.tool(second.token,'claim_voice_summary',{date})).id,claim.id,'另一个助理自动领到别的段');
  const markdown='## 海边\n\n- [绿:完成] 走了很久。\n- **想起**以前的事。';
  assert.match((await app.tool(first.token,'submit_voice_summary',{date,id:claim.id,markdown:'长'.repeat(6001)})).error,/最多 6000 字/);
  const done=await app.tool(first.token,'submit_voice_summary',{date,id:claim.id,markdown});
  assert.equal(done.status,'done');assert.equal(done.markdown,markdown);
  assert.equal((await app.tool(first.token,'submit_voice_summary',{date,id:claim.id,markdown})).status,'done','同样内容重试只存一份');
  assert.match((await app.tool(second.token,'submit_voice_summary',{date,id:claim.id,markdown:'另一版'})).error,/已有总结/);
  assert.match((await app.tool(first.token,'submit_voice_summary',{date,id:claim.id,markdown:'另一版'})).error,/已有总结/);
  assert.equal((await app.tool(second.token,'get_voice_summary',{date,id:claim.id})).markdown,markdown);
  const day=await app.tool(first.token,'read_diary_day',{date,max_chars:60000});
  const summarized=day.items.flatMap(item=>item.voices??[]).filter(item=>item.summarized);
  assert.deepEqual(summarized.map(item=>[item.summary_id,item.summary]),[[claim.id,markdown]]);
  const summary=await app.db.prepare("SELECT detail_json FROM matrix_audit WHERE action='diary-voice.summary'").first();
  assert.equal(JSON.parse(summary.detail_json).by,first.id,'记下是哪个连接写的');

  // 周总结
  const monday=day.from&&(()=>{const at=Date.parse(date+'T00:00:00Z');return new Date(at-(new Date(at).getUTCDay()+6)%7*86400000).toISOString().slice(0,10);})();
  assert.deepEqual(await app.tool(first.token,'get_weekly_summary',{date}),{week:monday,markdown:'',version:0});
  assert.equal((await app.tool(first.token,'save_weekly_summary',{date,version:0,markdown:'## 本周\n\n- 第一版'})).version,1);
  assert.equal((await app.tool(first.token,'save_weekly_summary',{date,version:0,markdown:'## 本周\n\n- 第一版'})).version,1);
  assert.match((await app.tool(second.token,'save_weekly_summary',{date,version:0,markdown:'盖掉'})).error,/内容已更新/);
  assert.equal((await app.tool(second.token,'save_weekly_summary',{date,version:1,markdown:'## 本周\n\n- 第二版'})).version,2);
  assert.match((await app.tool(first.token,'save_weekly_summary',{date,version:2,markdown:'长'.repeat(6001)})).error,/6000/);
  assert.deepEqual((await app.tool(first.token,'list_weekly_summaries')).items,[{week:monday,version:2}]);
  assert.equal((await app.tool(first.token,'get_weekly_summary',{date})).markdown,'## 本周\n\n- 第二版');
  // 主人在网页上看到的是同一份；两版都留着。
  assert.equal((await app.call('/api/v1/assistant/weekly?week='+monday,{cookie:app.cookie})).data.version,2);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='diary.weekly'").first()).n,2);

  // 改归属日期：只能开录那天或前一天，可改回；别的日期不收，原文不动。
  const eve=shift(date,-1),move=(args,token=first.token)=>app.tool(token,'move_recording_date',{id:made.recording,...args});
  for(const bad of [shift(date,-2),shift(date,1)])assert.match((await move({date:bad,version:1})).error,/开录那天|核对/);
  assert.deepEqual(await move({date:eve,version:1}),{id:made.recording,date:eve,recorded:date,version:2});
  assert.match((await move({date,version:1})).error,/内容已更新/);
  assert.equal((await move({date,version:2})).version,3);
  assert.match((await move({date:eve,version:1},second.token)).error,/内容已更新/);
  assert.match((await app.tool(first.token,'move_recording_date',{id:made.lesson,date:eve,version:1})).error,/找不到日记录音/);
  assert.equal((await app.db.prepare('SELECT transcript FROM matrix_recordings WHERE id=?').bind(made.recording).first()).transcript,made.loose);

  // 小标题：能补能改，不能清空。
  assert.equal((await app.tool(first.token,'set_diary_title',{date,title:'海边的一天',version:0})).version,1);
  assert.match((await app.tool(second.token,'set_diary_title',{date,title:'盖掉',version:0})).error,/更新/);
  assert.match((await app.tool(first.token,'set_diary_title',{date,title:'   ',version:1})).error,/text|清空/);
  assert.equal((await app.tool(first.token,'list_diary_week',{from:date,to:date})).days[0].day_title,'海边的一天');
  // 碎碎念改归属：换日期、换类，原文不动；版本不对不收。
  const note=day.items.find(item=>item.kind==='note'&&item.category==='life');
  assert.deepEqual(await app.tool(first.token,'move_note',{id:note.id,date:eve,category:'work',version:note.version}),{id:note.id,date:eve,category:'work',version:note.version+1});
  assert.match((await app.tool(second.token,'move_note',{id:note.id,date,category:'life',version:note.version})).error,/重新读取/);
  assert.match((await app.tool(first.token,'move_note',{id:note.id,date:shift(today,1),category:'life',version:note.version+1})).error,/核对|日期/);
  assert.deepEqual(await app.db.prepare('SELECT date,category,text FROM matrix_note_entries WHERE id=?').bind(note.id).first(),{date:eve,category:'work',text:'合成碎碎念甲'});
  // 归档更正要另开通 Drive 补记，没开通时明确说没保存。
  assert.match((await app.tool(first.token,'correct_diary_entry',{source_id:'diary1',expected_hash:'a'.repeat(64),date,title:'更正'})).error,/没有保存/);
  assert.match((await app.tool(first.token,'add_diary_addition',{date,text:'补一段'})).error,/没有保存/);
  // 代存服务在线时（和网页原来一样）交给它：收下待存，同一个编号重试不重复，换了内容不收；撤销后的旧授权照旧进不来。
  await app.db.prepare("INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,'delivery:heartbeat','-','{}',200,?)")
    .bind('diary-input:'+app.owner,new Date().toISOString()).run();
  const added=await app.tool(first.token,'add_diary_addition',{date,text:'合成补记：那天还去了书店。'});
  assert.equal(added.status,'pending');assert.equal(added.via,'delivery');
  assert.equal((await app.tool(first.token,'add_diary_addition',{date,text:'合成补记：那天还去了书店。',save_id:added.save_id})).status,'pending');
  assert.match((await app.tool(first.token,'add_diary_addition',{date,text:'换了内容',save_id:added.save_id})).error,/已变化/);
  const fixed=await app.tool(first.token,'correct_diary_entry',{source_id:'diary1',expected_hash:day.items[0].expected_hash,date:eve,title:'更正后的篇名'});
  assert.equal(fixed.status,'pending',JSON.stringify(fixed));
  assert.match((await app.tool(first.token,'correct_diary_entry',{source_id:'diary1',expected_hash:'a'.repeat(64),date:eve,title:'旧版本'})).error??'',/./);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_idempotency WHERE actor=? AND key LIKE 'outbox:%'").bind('diary-input:'+app.owner).first()).n,2);
  assert.equal((await app.db.prepare("SELECT body FROM matrix_drive_archive WHERE id='diary1'").first()).body.includes('早上写了几句'),true,'原文不动');

  // 每次写入都记下是哪个连接；撤销以后正在用的令牌立刻写不进去。
  const writes=(await app.db.prepare("SELECT actor FROM matrix_audit WHERE action='assistant.write'").all()).results.map(row=>row.actor);
  assert.ok(writes.includes('key:'+first.id)&&writes.includes('key:'+second.id));
  await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),second.id).run();
  assert.equal((await app.rpc(second.token,'tools/call',{name:'save_weekly_summary',arguments:{date,version:2,markdown:'撤销后'}})).status,401);
  assert.equal((await app.tool(first.token,'get_weekly_summary',{date})).version,2);
});

test('AI 日报：只能撤回这个连接自己写的那条',async t=>{
  const app=await setup(t);
  const first=await app.connect('Muse'),second=await app.connect('Cue');
  const mine=await app.tool(first.token,'write_ai_report',{content:'合成日报：今天整理了三段录音。'});
  assert.equal(mine.author,'Muse','署名用连接的名称');
  const theirs=await app.tool(second.token,'write_ai_report',{content:'合成日报：另一位助理写的。'});
  const owners=randomUUID();
  const put=await app.call('/api/v1/ai-reports/'+owners,{method:'PUT',cookie:app.cookie,headers:{Origin:app.origin,'X-Public-Business':'1'},body:{author:'主人',content:'主人自己写的'}});
  assert.equal(put.status,201,put.text);
  for(const id of [theirs.id,owners,randomUUID()])
    assert.match((await app.tool(first.token,'delete_my_ai_report',{id})).error,/不是这个连接/);
  assert.deepEqual(await app.tool(first.token,'delete_my_ai_report',{id:mine.id}),{deleted:true,id:mine.id});
  const left=(await app.db.prepare('SELECT id FROM matrix_ai_reports ORDER BY id').all()).results.map(row=>row.id);
  assert.deepEqual(left,[theirs.id,owners].sort());
  assert.equal(voiceKey('短'),'');
});
