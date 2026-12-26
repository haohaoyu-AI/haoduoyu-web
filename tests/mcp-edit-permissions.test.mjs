// 事项 205：MCP 助理三项编辑权限（全部使用隔离库和合成数据）。
// 1. 改已有碎碎念文字（PATCH /note-entries/{id}/text 与 update_note_text；同时核实 PUT /note-entries/{id} 需带 save_id）
// 2. 带 expected_hash 覆盖已有录音总结（旧版保留，hash 不匹配拒绝）
// 3. 日记正文、得到录音原文、站内录音转写的「按处替换」（hash + 唯一前后文校验，保留旧版可找回，无新表无迁移）
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture,USERNAME,PASSWORD} from './harness.mjs';
import {digest,stable} from '../src/security.mjs';
import {beijingDay,shift} from '../src/lib/time.mjs';
import {exportBackup,restoreIntoEmptyDatabase} from '../src/backup.mjs';
import {createSourceInventory,verifyRestoredInventory} from '../scripts/migration-inventory.mjs';
import {roots} from '../shared/drive-archive.mjs';
import {voiceKey} from '../shared/diary-voice.mjs';
import {syncItem} from '../src/recordings.mjs';
import {inspectArchivedDiary} from '../src/drive-archive-audio.mjs';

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
    assert.equal(me.recording_work.path,'/assistant/recording-work');
    assert.equal(me.recording_work.short_summary,true);
    assert.equal((await app.tool(key.token,'read_recording_text',{kind:'site',id:recId})).text,recRaw);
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
  for(const name of ['list_recording_library','read_recording_text','read_recording_audio','save_recording_text',
    'list_recording_versions','restore_recording_version'])assert.ok(byName[name]&&instr.includes(name));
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
  assert.ok(!openTools.includes('save_recording_text'));
});

test('回归 1：原件指纹变过后再改词不丢旧修正（改词 1 → 原件变同步 → 改词 2 → 原件再变同步，日记与得到录音均覆盖）',async t=>{
  const app=await setup(t),date=shift(beijingDay(Date.now()),-2);
  const duet=await app.connect('Claude Duet');
  const syncItems=async items=>{
    const res=await app.call('/api/v1/drive-archive/sync/v2',{method:'POST',token:app.env.DRIVE_ARCHIVE_SYNC_TOKEN,
      headers:{'X-Archive-Audio-Version':'2'},body:{items}});
    assert.equal(res.status,200,res.text);
  };
  const diaryOf=(body,previous)=>({id:'diary-chain',kind:'diary',source:'obsidian',date,weekday:null,title:'连改合成日记',score:7,
    body,drive_path:roots.obsidian+'/'+date+' 连改合成日记.md',audio:[],fingerprint:digest('dc:'+body),previous});
  const dedaoOf=(transcript,previous)=>({id:'dedao-chain',kind:'recording',source:'dedao',date,weekday:null,title:'连改合成速记',
    score:null,body:null,category:'01-语音速记',duration_ms:60000,transcript,organized:null,
    drive_path:roots.dedao+'/01-语音速记/2026-12/dedao-chain',audio:[],fingerprint:digest('rc:'+transcript),previous});

  const d1='早上见呵呵去散步，中午见赫赫喝茶。';
  const r1='上午在路口碰到呵呵，下午在书店遇到赫赫。';
  const df1=digest('dc:'+d1),rf1=digest('rc:'+r1);
  await syncItems([diaryOf(d1,null),dedaoOf(r1,null)]);

  // 改词 1：「呵呵」→「贺贺」
  const dHash1=(await app.api(duet,'GET','/drive-archive/diaries/diary-chain')).content_hash;
  const rHash1=(await app.api(duet,'GET','/drive-archive/recordings/dedao-chain')).content_hash;
  assert.equal((await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-chain',kind:'diary',expected_hash:dHash1,old_text:'呵呵',new_text:'贺贺',context_before:'早上见',context_after:'去散步',
  })).revision,1);
  assert.equal((await app.tool(duet.token,'replace_original_text',{
    date,id:'dedao-chain',kind:'archive_recording',expected_hash:rHash1,old_text:'呵呵',new_text:'贺贺',context_before:'路口碰到',context_after:'，下午',
  })).revision,1);

  // 原件第一次变化并同步（指纹变更）
  const d2=d1+'\n晚上补记了一行合成内容。',r2=r1+'\n末尾追加一句合成话。';
  const df2=digest('dc:'+d2),rf2=digest('rc:'+r2);
  await syncItems([diaryOf(d2,df1),dedaoOf(r2,rf1)]);
  const afterSync1D=await app.api(duet,'GET','/drive-archive/diaries/diary-chain');
  const afterSync1R=await app.api(duet,'GET','/drive-archive/recordings/dedao-chain');
  assert.ok(afterSync1D.body.includes('早上见贺贺去散步')&&afterSync1D.body.includes('中午见赫赫喝茶'));
  assert.ok(afterSync1R.transcript.includes('路口碰到贺贺，下午')&&afterSync1R.transcript.includes('书店遇到赫赫'));

  // 改词 2：「赫赫」→「贺贺」（此时原件指纹已不同于改词 1 时）
  assert.equal((await app.tool(duet.token,'replace_original_text',{
    date,id:'diary-chain',kind:'diary',expected_hash:afterSync1D.content_hash,old_text:'赫赫',new_text:'贺贺',context_before:'中午见',context_after:'喝茶',
  })).revision,2);
  assert.equal((await app.tool(duet.token,'replace_original_text',{
    date,id:'dedao-chain',kind:'archive_recording',expected_hash:afterSync1R.content_hash,old_text:'赫赫',new_text:'贺贺',context_before:'书店遇到',context_after:'。',
  })).revision,2);

  // 原件第二次变化并同步（指纹再次变更）：两处修正都必须完整保留
  const d3=d2+'\n次日又补记一行。',r3=r2+'\n再次追加一句。';
  const df3=digest('dc:'+d3),rf3=digest('rc:'+r3);
  await syncItems([diaryOf(d3,df2),dedaoOf(r3,rf2)]);
  const afterSync2D=await app.api(duet,'GET','/drive-archive/diaries/diary-chain');
  const afterSync2R=await app.api(duet,'GET','/drive-archive/recordings/dedao-chain');
  assert.ok(afterSync2D.body.includes('早上见贺贺去散步，中午见贺贺喝茶。'),afterSync2D.body);
  assert.ok(afterSync2D.body.includes('次日又补记一行。'),afterSync2D.body);
  assert.ok(afterSync2R.transcript.includes('路口碰到贺贺，下午在书店遇到贺贺。'),afterSync2R.transcript);
  assert.ok(afterSync2R.transcript.includes('再次追加一句。'),afterSync2R.transcript);

  // 即使原件外部手工改好了第一处（旧 edit1 不再命中），后续 edit2 仍正常叠加不中断
  const d4='早上见贺贺去散步，中午见赫赫喝茶。\n外端手工修过第一处。';
  await syncItems([diaryOf(d4,df3)]);
  const afterSync3D=await app.api(duet,'GET','/drive-archive/diaries/diary-chain');
  assert.ok(afterSync3D.body.includes('早上见贺贺去散步，中午见贺贺喝茶。'),afterSync3D.body);
});

test('回归 2：站内日记录音归档后改词与归档前改词，每日回听接回均返回 200 且保留改后文字',async t=>{
  const app=await setup(t),nowMs=Date.now(),after=nowMs-3600000;
  const date=beijingDay(nowMs-900000);
  const duet=await app.connect('Claude Duet');
  const replayToken='hdys_'+randomBytes(32).toString('hex');
  await app.db.prepare('INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(randomUUID(),'回听专用',digest(replayToken),'[]',JSON.stringify(['service:replay']),new Date().toISOString()).run();

  // 轻量内存假 Drive，走完整 /diary-replay 验签与元数据核验
  const nodes=new Map();
  let seqId=0;
  const newId=prefix=>prefix+(++seqId);
  nodes.set('root',{id:'root',name:roots.haoduoyu,parents:[],mimeType:'application/vnd.google-apps.folder',trashed:false,version:'17',owners:[{permissionId:'owner'}],permissionIds:['owner']});
  const mkdir=path=>{
    let parent='root';
    for(const name of path.split('/').slice(1)) {
      let node=[...nodes.values()].find(n=>n.parents[0]===parent&&n.name===name);
      if(!node) {
        const id=newId('dir');
        node={id,name,parents:[parent],mimeType:'application/vnd.google-apps.folder',trashed:false,version:'17',owners:[{permissionId:'owner'}],permissionIds:['owner']};
        nodes.set(id,node);
      }
      parent=node.id;
    }
    return parent;
  };
  const putFile=(folder,name,body,mime)=>{
    const buf=Buffer.isBuffer(body)?body:Buffer.from(body,'utf8');
    const id=newId('file');
    const node={id,name,parents:[folder],mimeType:mime,trashed:false,size:String(buf.length),
      sha256Checksum:digest(buf),md5Checksum:createHash('md5').update(buf).digest('hex'),
      capabilities:{canDownload:true},version:'17',owners:[{permissionId:'owner'}],permissionIds:['owner']};
    nodes.set(id,node);
    return node;
  };
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  const driveFetch=async url=>{
    const u=new URL(url);
    if(u.hostname==='oauth2.googleapis.com')return Response.json({access_token:'synthetic-tok',expires_in:3600});
    const parts=u.pathname.split('/');
    if(parts.at(-1)==='permissions')return Response.json({permissions:[{id:'owner',type:'user',role:'owner',deleted:false,pendingOwner:false}]});
    if(parts.at(-1)==='files') {
      const q=u.searchParams.get('q')||'';
      const parent=/'([^']+)' in parents/.exec(q)?.[1];
      const name=/name = '([^']+)'/.exec(q)?.[1];
      const files=[...nodes.values()].filter(n=>n.parents[0]===parent&&(!name||n.name===name));
      return Response.json({incompleteSearch:false,files});
    }
    const id=decodeURIComponent(parts.at(-1));
    return Response.json(nodes.get(id));
  };
  globalThis.fetch=driveFetch;

  const env={...app.env,
    DRIVE_ARCHIVE_AUDIO:JSON.stringify({haoduoyu:'root',client_id:'syn',client_secret:'syn',refresh_token:'syn'}),
    DIARY_REPLAY_AFTER:new Date(after).toISOString(),
    DIARY_REPLAY_MINIMUM:new Date(after).toISOString(),
  };
  const seal=v=>digest(JSON.stringify(stable(v)));
  const scope=seal([app.owner,'root',after]);
  const approval=seal(['replay-v2',scope,after]);
  const replayCall=(path,{method='GET',body}={})=>app.call('/api/v1'+path,{method,token:replayToken,settings:env,
    headers:{'X-Replay-Scope':approval},body});

  // 造录音和云盘归档目录的工具：uploadText 是归档时刻写入云盘「语音转文字.md」和「本条说明.md」的文字
  async function createSiteDiary({title,transcript,driveState}) {
    const id=randomUUID(),started=nowMs-900000,audio=Buffer.from('synthetic-audio-'+id);
    const sha=digest(audio),key=id+':1:'+sha;
    const rowBase={id,mode:'diary',source:'app',title,started_at:started,duration_ms:60000,business_day:date,
      day_basis:'recording',audio_bytes:audio.length,audio_type:'audio/mp4',transcript,organized:null};
    const dir=syncItem(rowBase,[]).bundle.dir;
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,error,transcript,audio_store,audio_type,audio_bytes,drive_state,drive_path,version,created_at,updated_at)
      VALUES(?,?,'diary','app',?,?,?,?,?,'done',NULL,?,?,?, ?,?,?,1,?,?)`)
      .bind(id,app.owner,title,started,60000,date,'recording',transcript,driveState==='done'?'drive':'buffer','audio/mp4',
        audio.length,driveState,driveState==='done'?dir:null,started,started).run();
    await app.db.prepare(`INSERT INTO matrix_recording_segments(recording_id,seq,start_ms,duration_ms,audio_key,bytes,status,transcript,attempts,updated_at)
      VALUES(?,1,0,60000,?,?,'done',?,1,?)`).bind(id,key,audio.length,transcript,started).run();
    return {id,dir,audio,sha,rowBase};
  }
  async function uploadToDrive(rec,uploadText) {
    const folder=mkdir(rec.dir);
    const part={seq:1,name:'音频.m4a',bytes:rec.audio.length,sha256:rec.sha};
    putFile(folder,part.name,rec.audio,'audio/mp4');
    const home=rec.dir.slice(roots.haoduoyu.length+1)+'/';
    const {bundle}=syncItem({...rec.rowBase,transcript:uploadText},[]);
    const files=[{path:home+part.name,sha256:part.sha256,size:part.bytes,role:'audio'}];
    const tBytes=Buffer.byteLength(bundle.transcript_md),tSha=digest(bundle.transcript_md);
    putFile(folder,'语音转文字.md',bundle.transcript_md,'text/markdown');
    files.push({path:home+'语音转文字.md',sha256:tSha,size:tBytes,role:'transcript'});
    const sidecar='# 本条说明\n\n```json\n'+JSON.stringify({...bundle.description,files},null,2)+'\n```\n';
    putFile(folder,'本条说明.md',sidecar,'text/markdown');
    await app.db.prepare("UPDATE matrix_recordings SET drive_state='done',audio_store='drive',drive_path=? WHERE id=?")
      .bind(rec.dir,rec.id).run();
    return {folder,parts:[part]};
  }
  async function runReplay(id,folder) {
    const listed=await replayCall('/diary-replay');
    assert.equal(listed.status,200,listed.text);
    const it=listed.data.items.find(x=>x.id===id);
    assert.ok(it,'录音应在待接回清单里');
    const records=await inspectArchivedDiary('root',it.dir,it.parts,url=>driveFetch(url).then(r=>r.json()));
    const posted=await replayCall('/diary-replay/'+id,{method:'POST',body:{
      version:it.version,folder,manifest:seal(it),records,until:Date.now()+60000,
    }});
    assert.equal(posted.status,200,posted.text);
    assert.deepEqual(posted.data,{linked:true,replayed:false});
  }

  // 场景 A：归档 → 连续改词两次 → 接回返回 200，站内保留改后文字且已挂上 archive_id
  const recA=await createSiteDiary({title:'归档后改词',transcript:'早上遇到呵呵，晚上又见到赫赫。',driveState:'done'});
  const drvA=await uploadToDrive(recA,'早上遇到呵呵，晚上又见到赫赫。');
  const hA1=(await app.api(duet,'GET','/recordings/'+recA.id,undefined,undefined,env)).content_hash;
  const eA1=await app.tool(duet.token,'replace_original_text',{
    date,id:recA.id,kind:'recording',expected_hash:hA1,old_text:'呵呵',new_text:'贺贺',context_before:'早上遇到',context_after:'，晚上',
  },env);
  assert.equal(eA1.error,undefined,eA1.error);
  const eA2=await app.tool(duet.token,'replace_original_text',{
    date,id:recA.id,kind:'recording',expected_hash:eA1.content_hash,old_text:'赫赫',new_text:'贺贺',context_before:'又见到',context_after:'。',
  },env);
  assert.equal(eA2.error,undefined,eA2.error);
  await runReplay(recA.id,drvA.folder);
  const detailA=await app.api(duet,'GET','/recordings/'+recA.id,undefined,undefined,env);
  assert.equal(detailA.transcript,'早上遇到贺贺，晚上又见到贺贺。');
  assert.equal(detailA.archive_id,drvA.folder);

  // 场景 B：归档前改词 → 归档（云盘写的是改后文字）→ 接回返回 200
  const recB=await createSiteDiary({title:'归档前改词',transcript:'中午和赫赫一起散步。',driveState:'pending'});
  const hB1=(await app.api(duet,'GET','/recordings/'+recB.id,undefined,undefined,env)).content_hash;
  const eB1=await app.tool(duet.token,'replace_original_text',{
    date,id:recB.id,kind:'recording',expected_hash:hB1,old_text:'赫赫',new_text:'贺贺',context_before:'中午和',context_after:'一起散步',
  },env);
  assert.equal(eB1.error,undefined,eB1.error);
  const drvB=await uploadToDrive(recB,'中午和贺贺一起散步。');
  await runReplay(recB.id,drvB.folder);
  const detailB=await app.api(duet,'GET','/recordings/'+recB.id,undefined,undefined,env);
  assert.equal(detailB.transcript,'中午和贺贺一起散步。');
  assert.equal(detailB.archive_id,drvB.folder);

  // 场景 C：归档前改词 → 归档 → 归档后再改词 → 接回仍精准匹配归档时刻那一版文字并返回 200
  const recC=await createSiteDiary({title:'前后都改词',transcript:'上午见呵呵，下午见赫赫。',driveState:'pending'});
  const hC1=(await app.api(duet,'GET','/recordings/'+recC.id,undefined,undefined,env)).content_hash;
  const eC1=await app.tool(duet.token,'replace_original_text',{
    date,id:recC.id,kind:'recording',expected_hash:hC1,old_text:'呵呵',new_text:'贺贺',context_before:'上午见',context_after:'，下午',
  },env);
  assert.equal(eC1.error,undefined,eC1.error);
  const drvC=await uploadToDrive(recC,'上午见贺贺，下午见赫赫。');
  const eC2=await app.tool(duet.token,'replace_original_text',{
    date,id:recC.id,kind:'recording',expected_hash:eC1.content_hash,old_text:'赫赫',new_text:'贺贺',context_before:'下午见',context_after:'。',
  },env);
  assert.equal(eC2.error,undefined,eC2.error);
  await runReplay(recC.id,drvC.folder);
  const detailC=await app.api(duet,'GET','/recordings/'+recC.id,undefined,undefined,env);
  assert.equal(detailC.transcript,'上午见贺贺，下午见贺贺。');
  assert.equal(detailC.archive_id,drvC.folder);
});
