// 事项 205：MCP 助理三项编辑权限（全部使用隔离库和合成数据）。
// 1. 改已有碎碎念文字（PATCH /note-entries/{id}/text 与 update_note_text；同时核实 PUT /note-entries/{id} 需带 save_id）
// 2. 带 expected_hash 覆盖已有录音总结（旧版保留，hash 不匹配拒绝）
// 3. 日记正文、得到录音原文、站内录音转写的「按处替换」（hash + 唯一前后文校验，保留旧版可找回，无新表无迁移）
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture,USERNAME,PASSWORD} from './harness.mjs';
import {digest} from '../src/security.mjs';
import {beijingDay,shift} from '../src/lib/time.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';
import {createSourceInventory,verifyRestoredInventory} from '../scripts/migration-inventory.mjs';
import {roots} from '../shared/drive-archive.mjs';
import {voiceKey} from '../shared/diary-voice.mjs';

const said=(head,tail='散步记事。')=>head+('今天沿着合成路线走了一会儿，顺手记下一点想法。').repeat(16)+tail;
const block=(time,text)=>`<!-- diary-block a1b2c3d4 -->\n**🎙 录音 · 12月20日 ${time}**\n<!-- diary-source {"id": "1", "time": "2026", "labels": []} -->\n\n${text}\n<!-- /diary-block a1b2c3d4 -->`;

async function setup(t) {
  const app=await fixture(t);
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,
    PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',RECORDING_LIBRARY:'1',DIARY_PAGE:'1',
    DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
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
  async function connect(label='Claude Duet',settings=env,redirect='https://claude.ai/api/mcp/auth_callback') {
    const verifier=randomBytes(32).toString('hex');
    const challenge=createHash('sha256').update(verifier).digest('base64url');
    const approved=await call('/oauth/authorize',{method:'POST',cookie,headers:{Origin:app.origin},settings,form:{
      response_type:'code',client_id:'claude-1',redirect_uri:redirect,code_challenge:challenge,code_challenge_method:'S256',label}});
    assert.equal(approved.status,302,approved.text);
    const code=new URL(approved.headers.get('location')).searchParams.get('code');
    const issued=await call('/oauth/token',{method:'POST',settings,form:{
      grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect}});
    assert.equal(issued.status,200,issued.text);
    const row=await app.db.prepare('SELECT id,name,permissions_json FROM matrix_api_keys WHERE token_hash=?').bind(digest(issued.json.access_token)).first();
    return {token:issued.json.access_token,id:row.id,name:row.name,permissions:JSON.parse(row.permissions_json)};
  }
  async function oldKey(permissions=['mcp','owner:'+owner],name='历史连接') {
    const token='hdy_'+randomBytes(32).toString('hex'),id=randomUUID();
    await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
      .bind(id,name,digest(token),'[]',JSON.stringify(permissions),new Date().toISOString()).run();
    return {token,id,name};
  }
  async function rpc(token,method,params,settings=env) {
    return call('/mcp',{method:'POST',token,settings,body:{jsonrpc:'2.0',id:1,method,params}});
  }
  async function tool(token,name,args={},settings=env) {
    const reply=await rpc(token,'tools/call',{name,arguments:args},settings);
    assert.equal(reply.status,200,reply.text);
    const result=reply.json.result,text=result.content[0].text;
    if(result.isError)return {error:text};
    return JSON.parse(text);
  }
  const api=(key,method,path,body,headers,settings)=>tool(key.token,'api_request',{method,path,...(body?{body}:{}),...(headers?{headers}:{})},settings);
  return {...app,owner,env,call,cookie,connect,oldKey,rpc,tool,api};
}

test('能力 1：PATCH /note-entries/{id}/text 与 update_note_text 修改已有碎碎念文字，保留标签/日期/分类并核实 PUT 需带 save_id',async t=>{
  const app=await setup(t),today=beijingDay(Date.now()),past=shift(today,-3);
  const duet=await app.connect('Claude Duet');
  const muse=await app.oldKey(['mcp','owner:'+app.owner],'Muse 旧连接');
  const legacy=await app.oldKey(['mcp'],'一代旧连接');

  // 合成一条过去日期且带自建标签的碎碎念
  const noteId=randomUUID();
  const stamp=past+'T08:00:00.000Z';
  await app.db.prepare('INSERT INTO matrix_note_labels(user_id,name,created_at) VALUES(?,?,?)').bind(app.owner,'家庭',stamp).run();
  await app.db.prepare(`INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at)
    VALUES(?,?,'life',?,?,1,1,?,?)`).bind(app.owner,noteId,past,'早上和赫赫一起去公园，呵呵笑了好久。',stamp,stamp).run();
  await app.db.prepare('INSERT INTO matrix_note_entry_label_sets(user_id,entry_id,labels_json) VALUES(?,?,?)')
    .bind(app.owner,noteId,JSON.stringify(['生活'])).run();
  await app.db.prepare('INSERT INTO matrix_note_entry_label_overrides(user_id,entry_id,labels_json) VALUES(?,?,?)')
    .bind(app.owner,noteId,JSON.stringify(['家庭'])).run();

  // 核实：PUT /note-entries/{id} 缺 save_id 会报「碎碎念字段或版本无效」，补齐 save_id 后可正常更新
  const badPut=await app.api(duet,'PUT','/note-entries/'+noteId,
    {category:'life',date:past,text:'缺 save_id',version:1},{'X-Note-Labels-Version':'3'});
  assert.match(badPut.error,/碎碎念字段或版本无效/);

  // 使用 PATCH /note-entries/{id}/text（通过 api_request，携带 X-Note-Labels-Version: 3）修改文字
  const patched=await app.api(duet,'PATCH','/note-entries/'+noteId+'/text',
    {text:'早上和贺贺一起去公园，呵呵笑了好久。',version:1},{'X-Note-Labels-Version':'3'});
  assert.equal(patched.error,undefined,patched.error);
  assert.equal(patched.text,'早上和贺贺一起去公园，呵呵笑了好久。');
  assert.equal(patched.version,2);
  assert.equal(patched.date,past);
  assert.equal(patched.category,'life');
  assert.deepEqual(patched.labels,['家庭','生活']);

  // 相同版本和内容重试幂等，不涨版本
  const replay=await app.api(duet,'PATCH','/note-entries/'+noteId+'/text',
    {text:'早上和贺贺一起去公园，呵呵笑了好久。',version:1},{'X-Note-Labels-Version':'3'});
  assert.equal(replay.version,2);

  // 旧版本冲突必须拒绝
  const stale=await app.tool(muse.token,'update_note_text',{id:noteId,text:'覆盖尝试',version:1});
  assert.match(stale.error,/更新|冲突/);

  // 空白文字、多余字段、老式 legacy- id 均拒绝
  assert.ok((await app.api(duet,'PATCH','/note-entries/'+noteId+'/text',{text:'   ',version:2})).error);
  assert.ok((await app.api(duet,'PATCH','/note-entries/'+noteId+'/text',{text:'有效',version:2,category:'work'})).error);
  assert.ok((await app.tool(duet.token,'update_note_text',{id:'legacy-life',text:'改不了',version:1})).error);

  // 旧一代 MCP 令牌（无需重新授权）通过 update_note_text 也能改，且标签、日期不变
  const updated=await app.tool(legacy.token,'update_note_text',{id:noteId,text:'早上和贺贺去公园，阳光很好。',version:2});
  assert.equal(updated.error,undefined,updated.error);
  assert.equal(updated.version,3);
  assert.deepEqual(updated.labels,['家庭','生活']);

  // PUT /note-entries/{id} 带齐 save_id 仍保持原有调用方式可用
  const goodPut=await app.api(muse,'PUT','/note-entries/'+noteId,
    {category:'life',date:past,text:'用 PUT 补齐 save_id 也能改。',version:3,save_id:randomUUID()},{'X-Note-Labels-Version':'3'});
  assert.equal(goodPut.version,4,goodPut.error);
  assert.deepEqual(goodPut.labels,['家庭','生活']);

  // 撤销令牌立刻失效
  await app.db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),muse.id).run();
  assert.equal((await app.rpc(muse.token,'tools/call',{name:'update_note_text',arguments:{id:noteId,text:'撤销后',version:4}})).status,401);
});

test('能力 2：submit_voice_summary 带 expected_hash 覆盖已有录音总结，哈希不匹配拒绝，旧版保留且目录失效',async t=>{
  const app=await setup(t),date=shift(beijingDay(Date.now()),-2);
  const duet=await app.connect('Claude Duet'),muse=await app.oldKey(['mcp','owner:'+app.owner],'Muse');
  const voiceText=said('今天和赫赫去书店，');
  const diaryBody='---\nsource: synthetic\n---\n# 2026年12月20日 合成日记\n\n'+block('09:30',voiceText);
  const item={id:'diary-v1',kind:'diary',source:'obsidian',date,weekday:null,title:'合成日记',score:8,
    body:diaryBody,drive_path:roots.obsidian+'/'+date+' 合成日记.md',audio:[],fingerprint:digest('diary-v1:'+diaryBody),previous:null};
  const synced=await app.call('/api/v1/drive-archive/sync/v2',{method:'POST',token:app.env.DRIVE_ARCHIVE_SYNC_TOKEN,
    headers:{'X-Archive-Audio-Version':'2'},body:{items:[item]}});
  assert.equal(synced.status,200,synced.text);

  // 先正常领取并提交第一版（带错词「赫赫」）
  const claim=await app.tool(duet.token,'claim_voice_summary',{date});
  assert.equal(claim.status,'mine');
  // 还没有总结时带 expected_hash 必须拒绝
  assert.match((await app.tool(duet.token,'submit_voice_summary',{date,id:claim.id,markdown:'## 错传\n\n- 不该通过',expected_hash:'a'.repeat(64)})).error,/VOICE_CHANGED|还没有/);

  const v1='## 书店记录\n\n- 今天和赫赫去了书店。';
  const first=await app.tool(duet.token,'submit_voice_summary',{date,id:claim.id,markdown:v1});
  assert.equal(first.status,'done');
  assert.match(first.summary_hash,/^[a-f0-9]{64}$/);

  // 读列表、单条、read_diary_day 均返回同一 summary_hash
  const listed=await app.tool(muse.token,'list_voice_summaries',{date});
  assert.equal(listed.items[0].summary_hash,first.summary_hash);
  const single=await app.tool(muse.token,'get_voice_summary',{date,id:claim.id});
  assert.equal(single.summary_hash,first.summary_hash);
  const day=await app.tool(muse.token,'read_diary_day',{date,max_chars:60000});
  assert.equal(day.items[0].voices[0].summary_hash,first.summary_hash);

  // 不带 expected_hash 不能覆盖已有总结
  assert.match((await app.tool(muse.token,'submit_voice_summary',{date,id:claim.id,markdown:'## 书店记录\n\n- 今天和贺贺去了书店。'})).error,/VOICE_EXISTS|已有总结/);

  // 带错误 expected_hash 必须拒绝
  assert.match((await app.tool(muse.token,'submit_voice_summary',{date,id:claim.id,markdown:'## 书店记录\n\n- 今天和贺贺去了书店。',expected_hash:'0'.repeat(64)})).error,/VOICE_CHANGED|不匹配/);

  // 记录覆盖前的目录版本与 mark（注意：v1 与 v2 字数完全相同！）
  const catBefore=(await app.call('/api/v1/drive-archive/diaries/catalog',{cookie:app.cookie})).data;
  const markBefore=catBefore.items.find(row=>row[0]==='diary-v1')[4];

  // 带正确 expected_hash 覆盖（相同字数：「赫赫」→「贺贺」）
  const v2='## 书店记录\n\n- 今天和贺贺去了书店。';
  assert.equal(v1.length,v2.length);
  const overwritten=await app.tool(muse.token,'submit_voice_summary',{date,id:claim.id,markdown:v2,expected_hash:first.summary_hash});
  assert.equal(overwritten.status,'done');
  assert.equal(overwritten.overwritten,true);
  assert.equal(overwritten.markdown,v2);
  assert.notEqual(overwritten.summary_hash,first.summary_hash);

  // 并发/重复覆盖：原请求重放幂等，不同内容带旧 hash 被拒
  const replay=await app.tool(muse.token,'submit_voice_summary',{date,id:claim.id,markdown:v2,expected_hash:first.summary_hash});
  assert.equal(replay.markdown,v2);
  assert.match((await app.tool(duet.token,'submit_voice_summary',{date,id:claim.id,markdown:'## 第三版\n\n- 冲突',expected_hash:first.summary_hash})).error,/VOICE_CHANGED|不匹配/);

  // 目录版本和 mark 即使字数相同也必须刷新，确保手机/网页缓存重取
  const catAfter=(await app.call('/api/v1/drive-archive/diaries/catalog?version='+encodeURIComponent(catBefore.version),{cookie:app.cookie})).data;
  assert.equal(catAfter.changed.length,1);
  assert.notEqual(catAfter.changed[0][4],markBefore);
  const detail=(await app.call('/api/v1/drive-archive/diaries/texts?ids=diary-v1',{cookie:app.cookie})).data.items[0];
  assert.equal(detail.voices[voiceKey(voiceText)][0].points[0],v2);

  // 旧版总结已保存在 matrix_idempotency（可找回），且未污染 matrix_audit 数量
  const historyRows=(await app.db.prepare("SELECT response_json FROM matrix_idempotency WHERE actor=? AND key LIKE 'voice-history:%'").bind('diary-input:'+app.owner).all()).results;
  assert.equal(historyRows.length,1);
  assert.equal(JSON.parse(historyRows[0].response_json).previous_hash,first.summary_hash);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM matrix_audit WHERE action='diary-voice.summary'").first()).n,1);

  // 独立服务钥匙不可覆盖已有总结
  const service='hdys_'+randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'旧服务钥匙',digest(service),'[]',JSON.stringify(['service:assistant:'+app.owner+':0:-']),new Date().toISOString()).run();
  const denied=await app.call('/api/v1/assistant/voice-summaries',{method:'POST',token:service,
    body:{action:'submit',date,id:claim.id,markdown:'## 越权\n\n- 不可覆盖',expected_hash:overwritten.summary_hash}});
  assert.equal(denied.status,403);
});

test('能力 3：日记正文、得到录音原文、站内录音转写「按处替换」，校验 hash 与唯一前后文、留旧版、同步与备份恢复',async t=>{
  const app=await setup(t),date=shift(beijingDay(Date.now()),-4);
  const duet=await app.connect('Claude Duet');
  const muse=await app.oldKey(['mcp','owner:'+app.owner],'Muse');
  const legacy=await app.oldKey(['mcp'],'一代连接');

  // 1) 同步一篇归档日记（含多处「呵呵」：一处是人名误识别，一处是真的在笑，以及一段长录音和已有总结）
  const diaryVoice=said('午后遇见呵呵，大家呵呵笑了，后来又和呵呵聊了一会，');
  const diaryRaw='---\nimported: 2026-12-20\n---\n# 2026年12月20日 合成日记\n\n早上见到呵呵，他说了个笑话我呵呵笑了，中午又遇到呵呵。\n\n'+block('14:10',diaryVoice);
  const diaryFp=digest('diary-fp:'+diaryRaw);
  const dedaoRaw=said('上午在路口碰到赫赫，旁边有人呵呵一笑，');
  const dedaoFp=digest('dedao-fp:'+dedaoRaw);
  const syncRes=await app.call('/api/v1/drive-archive/sync/v2',{method:'POST',token:app.env.DRIVE_ARCHIVE_SYNC_TOKEN,
    headers:{'X-Archive-Audio-Version':'2'},body:{items:[
      {id:'diary-r1',kind:'diary',source:'obsidian',date,weekday:null,title:'合成日记',score:7,body:diaryRaw,
        drive_path:roots.obsidian+'/'+date+' 合成日记.md',audio:[],fingerprint:diaryFp,previous:null},
      {id:'dedao-r1',kind:'recording',source:'dedao',date,weekday:null,title:'合成速记',score:null,body:null,
        category:'01-语音速记',duration_ms:120000,transcript:dedaoRaw,organized:null,
        drive_path:roots.dedao+'/01-语音速记/2026-12/dedao-r1',audio:[],fingerprint:dedaoFp,previous:null},
    ]}});
  assert.equal(syncRes.status,200,syncRes.text);

  // 2) 插入一条站内日记录音
  const recId=randomUUID(),recRaw=said('晚上和赫赫通了电话，聊完大家都呵呵笑了，');
  await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,business_day,day_basis,status,transcript,version,created_at,updated_at)
    VALUES(?,?,'diary','app','晚间录音',?,?,'recording','done',?,1,?,?)`)
    .bind(recId,app.owner,Date.parse(date+'T20:00:00+08:00'),date,recRaw,Date.now(),Date.now()).run();

  // 先给日记里的录音段写一份总结，验证替换录音段错词后总结不会丢失
  const claim=await app.tool(duet.token,'claim_voice_summary',{date});
  const sumMd='## 午后聊天\n\n- 遇见了朋友。';
  await app.tool(duet.token,'submit_voice_summary',{date,id:claim.id,markdown:sumMd});

  // 核对 /assistant/me 暴露完整新权限与三项入口（三代连接自动生效）
  for(const key of [duet,muse,legacy]) {
    const me=await app.api(key,'GET','/assistant/me');
    assert.equal(me.permissions.note_text_edit,true);
    assert.equal(me.permissions.voice_summary_overwrite,true);
    assert.equal(me.permissions.edit_originals,'replace_only');
    assert.equal(me.note_text_update.path,'/note-entries/{id}/text');
    assert.equal(me.voice_summary_overwrite.hash_field,'summary_hash');
    assert.equal(me.original_text_replace.path,'/assistant/text-replace');
    assert.deepEqual(me.original_text_replace.targets,['diary','archive_recording','recording']);
  }

  // 读取当天内容，拿到三类条目的 content_hash（与详情接口返回一致）
  const day=await app.tool(duet.token,'read_diary_day',{date,max_chars:60000});
  const diaryItem=day.items.find(x=>x.kind==='diary'&&x.id==='diary-r1');
  const dedaoItem=day.items.find(x=>x.kind==='archive_recording'&&x.id==='dedao-r1');
  const recItem=day.items.find(x=>x.kind==='recording'&&x.id===recId);
  assert.match(diaryItem.content_hash,/^[a-f0-9]{64}$/);
  assert.match(dedaoItem.content_hash,/^[a-f0-9]{64}$/);
  assert.match(recItem.content_hash,/^[a-f0-9]{64}$/);
  assert.equal((await app.api(duet,'GET','/drive-archive/diaries/diary-r1')).content_hash,diaryItem.content_hash);
  assert.equal((await app.api(duet,'GET','/drive-archive/recordings/dedao-r1')).content_hash,dedaoItem.content_hash);
  assert.equal((await app.api(duet,'GET','/recordings/'+recId)).content_hash,recItem.content_hash);

  // 各种拒绝场景校验
  // a) 不提供前后文拒绝
  assert.match((await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-r1',expected_hash:diaryItem.content_hash,old_text:'呵呵',new_text:'贺贺',
  })).error,/前后文/);
  // b) hash 冲突拒绝
  assert.match((await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-r1',expected_hash:'0'.repeat(64),old_text:'呵呵',new_text:'贺贺',context_before:'早上见到',context_after:'，他说',
  })).error,/TEXT_CHANGED/);
  // c) 前后文不匹配拒绝
  assert.match((await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-r1',expected_hash:diaryItem.content_hash,old_text:'呵呵',new_text:'贺贺',context_before:'根本没有这句',context_after:'，他说',
  })).error,/TEXT_NOT_FOUND/);
  // d) 匹配到多处拒绝（「呵呵」在正文与录音里都跟在「见」或标点后：用「，」或通用前后文构造多处匹配）
  assert.match((await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-r1',expected_hash:diaryItem.content_hash,old_text:'呵呵',new_text:'贺贺',context_before:'',context_after:'笑了',
  })).error,/TEXT_AMBIGUOUS/);
  // e) 企图修改 YAML frontmatter 或 HTML 归档标记拒绝
  assert.match((await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-r1',expected_hash:diaryItem.content_hash,old_text:'2026-12-20',new_text:'2026-12-21',context_before:'imported: ',context_after:'',
  })).error,/元数据|标记/);
  assert.match((await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-r1',expected_hash:diaryItem.content_hash,old_text:'a1b2c3d4',new_text:'deadbeef',context_before:'<!-- /diary-block ',context_after:' -->',
  })).error,/元数据|标记/);
  // f) 错误日期拒绝
  assert.match((await app.tool(duet.token,'replace_original_text',{
    date:shift(date,-1),id:'diary-r1',expected_hash:diaryItem.content_hash,old_text:'呵呵',new_text:'贺贺',context_before:'早上见到',context_after:'，他说',
  })).error,/找不到/);

  // 正常替换 1：日记正文第一处「呵呵」→「贺贺」，保留「我呵呵笑了」不动
  const catBefore=(await app.call('/api/v1/drive-archive/diaries/catalog',{cookie:app.cookie})).data;
  const markBefore=catBefore.items.find(r=>r[0]==='diary-r1')[4];
  const r1=await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-r1',expected_hash:diaryItem.content_hash,old_text:'呵呵',new_text:'贺贺',
    context_before:'早上见到',context_after:'，他说',
  });
  assert.equal(r1.error,undefined,r1.error);
  assert.equal(r1.kind,'diary');
  assert.equal(r1.revision,1);
  assert.notEqual(r1.content_hash,diaryItem.content_hash);

  // 并发/旧 hash 再次提交同一位置必须拒绝
  assert.match((await app.tool(muse.token,'replace_original_text',{
    date,id:'diary-r1',expected_hash:diaryItem.content_hash,old_text:'呵呵',new_text:'贺贺',
    context_before:'中午又遇到',context_after:'。',
  })).error,/TEXT_CHANGED/);

  // 链式第二次替换：用新 content_hash 修正日记录音段里的第一处「呵呵」→「贺贺」，且原有总结自动跟到新 voiceKey
  const r2=await app.tool(muse.token,'replace_original_text',{
    date,id:'diary-r1',kind:'diary',expected_hash:r1.content_hash,old_text:'呵呵',new_text:'贺贺',
    context_before:'午后遇见',context_after:'，大家',
  });
  assert.equal(r2.revision,2,r2.error);
  const updatedDiary=(await app.api(duet,'GET','/drive-archive/diaries/diary-r1')).body;
  assert.ok(updatedDiary.includes('早上见到贺贺，他说了个笑话我呵呵笑了，中午又遇到呵呵。'));
  assert.ok(updatedDiary.includes('午后遇见贺贺，大家呵呵笑了'));
  // 目录 mark 已更新，且日记录音总结仍挂在修改后的录音段上！
  const catAfter=(await app.call('/api/v1/drive-archive/diaries/catalog?version='+encodeURIComponent(catBefore.version),{cookie:app.cookie})).data;
  assert.notEqual(catAfter.changed[0][4],markBefore);
  const dayAfter=await app.tool(duet.token,'read_diary_day',{date,max_chars:60000});
  const voicesAfter=dayAfter.items.find(x=>x.id==='diary-r1').voices;
  assert.equal(voicesAfter[0].summarized,true);
  assert.equal(voicesAfter[0].summary,sumMd);

  // 正常替换 2：得到录音原文（archive_recording）
  const r3=await app.tool(legacy.token,'replace_original_text',{
    date,id:'dedao-r1',kind:'archive_recording',expected_hash:dedaoItem.content_hash,
    old_text:'赫赫',new_text:'贺贺',context_before:'上午在路口碰到',context_after:'，旁边',
  });
  assert.equal(r3.kind,'archive_recording',r3.error);
  const updatedDedao=(await app.api(duet,'GET','/drive-archive/recordings/dedao-r1')).transcript;
  assert.ok(updatedDedao.includes('上午在路口碰到贺贺，旁边有人呵呵一笑'));

  // 正常替换 3：站内录音转写（recording）
  const r4=await app.tool(duet.token,'replace_original_text',{
    date,id:recId,kind:'recording',expected_hash:recItem.content_hash,
    old_text:'赫赫',new_text:'贺贺',context_before:'晚上和',context_after:'通了电话',
  });
  assert.equal(r4.kind,'recording',r4.error);
  assert.equal(r4.version,2);
  const updatedRec=await app.api(duet,'GET','/recordings/'+recId);
  assert.ok(updatedRec.transcript.includes('晚上和贺贺通了电话，聊完大家都呵呵笑了'));
  assert.equal(updatedRec.content_hash,r4.content_hash);

  // 查询历史旧版：所有改前全文均可完整找回，且没有泄露到 /api/v1/audit
  const hist=await app.api(duet,'GET',`/assistant/text-replace?date=${date}&id=diary-r1`);
  assert.equal(hist.revision_count,2);
  assert.equal(hist.revisions[0].rev,1);
  assert.equal(hist.revisions[0].previous_text,diaryRaw);
  assert.equal(hist.revisions[0].previous_hash,diaryItem.content_hash);
  assert.equal(hist.revisions[1].rev,2);
  assert.ok(hist.revisions[1].previous_text.includes('早上见到贺贺'));
  assert.ok(hist.revisions[1].previous_text.includes('午后遇见呵呵'));
  const auditText=(await app.call('/api/v1/audit',{cookie:app.cookie})).text;
  assert.doesNotMatch(auditText,/午后遇见|上午在路口碰到|晚上和赫赫/);

  // 备份与恢复（无新表、原 v22 格式不变）+ Drive 同步重导后错词修正自动保持
  const target=await fixture(t,{bootstrap:false});
  const backup=await app.call('/api/v1/backup',{cookie:app.cookie});
  assert.equal(backup.status,200,backup.text);
  const inventory=await createSourceInventory(app.db);
  await restoreIntoEmptyDatabase(target.db,backup.data,{allowEmptyRestore:true});
  await verifyRestoredInventory(target.db,backup.data,inventory);

  // 在恢复后的空归档库重新同步同一份 Drive 原件，错词修正自动叠加回来
  const targetEnv={...app.env,DB:target.db};
  const reSync=await app.call('/api/v1/drive-archive/sync/v2',{method:'POST',token:app.env.DRIVE_ARCHIVE_SYNC_TOKEN,
    headers:{'X-Archive-Audio-Version':'2'},settings:targetEnv,body:{items:[
      {id:'diary-r1',kind:'diary',source:'obsidian',date,weekday:null,title:'合成日记',score:7,body:diaryRaw,
        drive_path:roots.obsidian+'/'+date+' 合成日记.md',audio:[],fingerprint:diaryFp,previous:null},
      {id:'dedao-r1',kind:'recording',source:'dedao',date,weekday:null,title:'合成速记',score:null,body:null,
        category:'01-语音速记',duration_ms:120000,transcript:dedaoRaw,organized:null,
        drive_path:roots.dedao+'/01-语音速记/2026-12/dedao-r1',audio:[],fingerprint:dedaoFp,previous:null},
    ]}});
  assert.equal(reSync.status,200,reSync.text);
  const restoredDiary=await target.db.prepare("SELECT body FROM matrix_drive_archive WHERE id='diary-r1'").first();
  assert.equal(restoredDiary.body,updatedDiary);
  const restoredDedao=await target.db.prepare("SELECT transcript FROM matrix_drive_archive WHERE id='dedao-r1'").first();
  assert.equal(restoredDedao.transcript,updatedDedao);
  const restoredRec=await target.db.prepare('SELECT transcript,version FROM matrix_recordings WHERE id=?').bind(recId).first();
  assert.equal(restoredRec.transcript,updatedRec.transcript);
  assert.equal(restoredRec.version,2);

  // 独立服务钥匙和未登录请求无法调用 /assistant/text-replace
  const service='hdys_'+randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'独立服务',digest(service),'[]',JSON.stringify(['service:assistant:'+app.owner+':0:-']),new Date().toISOString()).run();
  assert.equal((await app.call('/api/v1/assistant/text-replace',{method:'POST',token:service,body:{
    date,id:'diary-r1',expected_hash:r2.content_hash,old_text:'呵呵',new_text:'贺贺',context_before:'中午又遇到',context_after:'。',
  }})).status,403);
  assert.equal((await app.call('/api/v1/assistant/text-replace?date='+date+'&id=diary-r1')).status,401);
});

test('MCP initialize instructions 与 tools/list 包含三项新能力说明，未开登录时仅暴露碎碎念工具',async t=>{
  const app=await setup(t);
  const duet=await app.connect('Claude Duet');
  const init=await app.rpc(duet.token,'initialize',{protocolVersion:'2025-06-18'});
  assert.equal(init.status,200);
  const instr=init.json.result.instructions;
  assert.match(instr,/update_note_text/);
  assert.match(instr,/submit_voice_summary/);
  assert.match(instr,/replace_original_text/);

  const tools=(await app.rpc(duet.token,'tools/list')).json.result.tools;
  const byName=Object.fromEntries(tools.map(item=>[item.name,item]));
  assert.ok(byName.update_note_text);
  assert.ok(byName.replace_original_text);
  assert.ok(byName.submit_voice_summary.inputSchema.properties.expected_hash);
  assert.match(byName.api_request.description,/PATCH \/note-entries\/\{id\}\/text/);
  assert.match(byName.api_request.description,/save_id/);
  assert.match(byName.api_request.description,/POST \/assistant\/text-replace/);

  // 未开启登录的站点不暴露 replace_original_text，但保留 update_note_text
  const open=await app.connect('Open',{...app.env,LOGIN_REQUIRED:'0'});
  const openTools=(await app.rpc(open.token,'tools/list',{},{...app.env,LOGIN_REQUIRED:'0'})).json.result.tools.map(x=>x.name);
  assert.ok(openTools.includes('update_note_text'));
  assert.ok(!openTools.includes('replace_original_text'));
});
