// 跨来源录音索引、权限隔离与小鱼标签建议后端测试（全合成数据）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {digest} from '../src/security.mjs';
import {HISTORY_CATEGORY} from '../shared/history-recordings.mjs';

async function setup(t) {
  const app=await fixture(t);
  const ownerSession=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session:ownerSession})).data.id;
  const syncToken=randomBytes(32).toString('hex');
  const env={
    DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_MODE:'1',
    PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',
    DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,
    RECORDING_LIBRARY:'1',DIARY_PAGE:'1',
    DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:syncToken,
    HISTORY_RECORDINGS:'1',
  };
  const auth={Cookie:ownerSession.cookie,'X-CSRF-Token':ownerSession.csrfToken,Origin:app.origin};
  const call=async(path,method='GET',body,headers=auth)=>{
    const res=await worker.fetch(new Request(app.origin+'/api/v1'+path,{
      method,
      headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})
    }),env,{waitUntil(){}});
    return {status:res.status,...await res.json()};
  };
  await call('/recordings'); // ensure schema

  const addSite=async(mode,more={})=>{
    const id=more.id||randomUUID();
    const at=more.at||Date.now();
    const day=more.day||'2026-12-20';
    await app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,organized,audio_store,drive_state,
      version,created_at,updated_at,deleted_at) VALUES(?,?,?,'app',?,?,60000,?,'recording','done',?,?,'none','none',1,?,?,NULL)`)
      .bind(id,owner,mode,more.title||'合成长录音',at,day,more.transcript||'合成正文内容',more.organized||null,at,at).run();
    return id;
  };
  const addArchive=async(folder,more={})=>{
    const source=more.source||'dedao';
    const category=more.category||'02-长录音';
    const day=more.date===undefined?'2025-11-10':more.date;
    await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,duration_ms,transcript,organized,drive_path,audio_json,visibility,fingerprint)
      VALUES(?,'recording',?,?,?,?,120000,?,?,?,'[]','public',?)`)
      .bind(folder,source,day,more.title||'归档合成录音',category,more.transcript||'归档转写正文',more.organized||null,'归档/'+folder,'b'.repeat(64)).run();
    return folder;
  };
  const addHistory=async(playId,more={})=>{
    const id='history:'+playId;
    const ownerHash=more.ownerHash||digest(owner);
    const meta={key:'k:'+playId,owner:ownerHash,status:'ready',review:null,raw_date_hint:more.hint||null,note:more.note||''};
    const files=[{id:'df-'+playId,name:'rec.mp3',folders:['03-历史录音'],approvedSha256:'c'.repeat(64),playId}];
    await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,category,title,date,duration_ms,drive_path,body,audio_json,visibility,fingerprint)
      VALUES(?,'recording','haoduoyu',?,?,?,?,?,?,?,'hidden',?)`)
      .bind(id,HISTORY_CATEGORY,more.title||'历史合成录音',more.date===undefined?'2024-06-15':more.date,90000,'03-历史录音/'+playId,JSON.stringify(meta),JSON.stringify(files),'d'.repeat(64)).run();
    return id;
  };

  return {app,env,owner,auth,call,addSite,addArchive,addHistory};
}

test('跨来源统一索引：合并站内/归档/历史录音，无历史筛选项，支持年月/无日期/多标签/未标注/检索/分页，不返回全文',async t=>{
  const {call,addSite,addArchive,addHistory}=await setup(t);
  const siteId=await addSite('long',{title:'产品复盘会议',day:'2026-12-20',transcript:'今天讨论了产品复盘与下季度架构规划，非常详细。'.repeat(20)});
  const diaryId=await addSite('diary',{title:'今日日记',day:'2026-12-21',transcript:'日记录音正文'});
  const archFolder=await addArchive('arch-2025-1',{source:'dedao',title:'得到的架构课',date:'2025-11-10',transcript:'系统架构设计原则'});
  const histPlay=randomUUID();
  const histId=await addHistory(histPlay,{title:'老项目复盘',date:'2024-06-15'});
  const undatedPlay=randomUUID();
  const undatedHistId=await addHistory(undatedPlay,{title:'无日期老录音',date:null,hint:'某年夏天'});

  // 给历史录音贴标签并重读验证持久化
  assert.equal((await call('/recordings/labels','PUT',{id:histId,labels:['复盘','架构']})).status,200);
  assert.equal((await call('/recordings/labels','PUT',{id:siteId,labels:['复盘']})).status,200);
  const allLbl=(await call('/recordings/labels')).data.items;
  assert.deepEqual(allLbl[histId],['复盘','架构']);

  // 统一索引 + facets
  const idx=await call('/recordings/index?mode=long&facets=1');
  assert.equal(idx.status,200);
  assert.equal(idx.data.total,4,'站内1 + 归档1 + 历史2，不含日记录音');
  assert.ok(!idx.data.items.some(i=>i.id===diaryId));
  // 历史录音融入原录制日期排序，无日期兜底排最后
  assert.deepEqual(idx.data.items.map(i=>i.id),[siteId,'archive:'+archFolder,histId,undatedHistId]);
  // 历史仅作内部 kind='history'，用户可见 source 为 haoduoyu，facets.sources 不含 history
  const histItem=idx.data.items.find(i=>i.id===histId);
  assert.equal(histItem.kind,'history');
  assert.equal(histItem.source,'haoduoyu');
  assert.equal(histItem.id,'history:'+histPlay);
  assert.ok(!idx.data.facets.sources.some(s=>s.source==='history'),'不增加名为历史的用户筛选项');
  assert.equal(idx.data.facets.undated,1);
  assert.equal(idx.data.facets.untagged,2);
  // 列表绝不返回全文 transcript / organized
  for(const item of idx.data.items) {
    assert.equal(item.transcript,undefined);
    assert.equal(item.organized,undefined);
  }

  // 按年份、月份、无日期、多标签、未标注、检索、分页筛选
  assert.deepEqual((await call('/recordings/index?mode=long&year=2024')).data.items.map(i=>i.id),[histId]);
  assert.deepEqual((await call('/recordings/index?mode=long&month=2025-11')).data.items.map(i=>i.id),['archive:'+archFolder]);
  assert.deepEqual((await call('/recordings/index?mode=long&undated=1')).data.items.map(i=>i.id),[undatedHistId]);
  assert.deepEqual((await call('/recordings/index?mode=long&tags=复盘,架构')).data.items.map(i=>i.id),[histId]);
  assert.equal((await call('/recordings/index?mode=long&untagged=1')).data.total,2);
  const qRes=await call('/recordings/index?mode=long&q=架构规划');
  assert.deepEqual(qRes.data.items.map(i=>i.id),[siteId]);
  assert.ok(qRes.data.items[0].snippet.includes('架构规划'));

  // 分页
  const p1=await call('/recordings/index?mode=long&limit=2&offset=0');
  assert.equal(p1.data.items.length,2);
  assert.equal(p1.data.next,2);
  const p2=await call('/recordings/index?mode=long&limit=2&offset=2');
  assert.equal(p2.data.items.length,2);
  assert.equal(p2.data.next,null);
});

test('小鱼标签建议：优先已有标签、利用已有总结/文字、确认生效、忽略持久化、支持新旧录音且不动源行',async t=>{
  const {app,call,addSite,addHistory}=await setup(t);
  const seedId=await addSite('long',{title:'产品复盘',day:'2026-12-10'});
  assert.equal((await call('/recordings/labels','PUT',{id:seedId,labels:['产品复盘','读书笔记']})).status,200);

  const targetId=await addSite('long',{
    title:'本周产品复盘会',
    day:'2026-12-20',
    organized:JSON.stringify({title:'本周产品复盘会',one_line:'围绕产品复盘与增长指标展开',points:['增长指标优化']}),
    transcript:'我们今天做一次产品复盘。',
  });
  const histPlay=randomUUID();
  const histId=await addHistory(histPlay,{title:'读书笔记分享',date:'2024-05-01',note:'整理读书笔记要点'});

  // 新录音建议：优先命中已有标签「产品复盘」
  const s1=await call('/recordings/label-suggestions?id='+targetId);
  assert.equal(s1.status,200);
  assert.equal(s1.data.basis,'organized');
  assert.equal(s1.data.suggestions[0].label,'产品复盘');
  assert.equal(s1.data.suggestions[0].existing,true);

  // 忽略后记住，不再推荐
  const dis=await call('/recordings/label-suggestions/dismiss','POST',{id:targetId,label:'产品复盘'});
  assert.equal(dis.status,200);
  assert.deepEqual(dis.data.dismissed,['产品复盘']);
  const s2=await call('/recordings/label-suggestions?id='+targetId);
  assert.ok(!s2.data.suggestions.some(s=>s.label==='产品复盘'),'忽略后不再推荐');

  // 确认建议：写入标签且不改录音 version
  const conf=await call('/recordings/label-suggestions/confirm','POST',{id:histId,label:'读书笔记'});
  assert.equal(conf.status,200);
  assert.deepEqual(conf.data.labels,['读书笔记']);
  const histAfter=await call('/recordings/label-suggestions?id='+histId);
  assert.ok(!histAfter.data.suggestions.some(s=>s.label==='读书笔记'),'已贴标签不再重复推荐');
  assert.equal((await app.db.prepare('SELECT version FROM matrix_recordings WHERE id=?').bind(targetId).first()).version,1);
});

test('权限隔离：未登录与非主人均不可读写索引、标签或小鱼建议',async t=>{
  const {app,call,addSite,addHistory}=await setup(t);
  const siteId=await addSite('long',{title:'私密长录音'});
  const histId=await addHistory(randomUUID(),{title:'私密历史录音'});

  // 未登录
  assert.equal((await call('/recordings/index','GET',undefined,{})).status,401);
  assert.equal((await call('/recordings/label-suggestions?id='+siteId,'GET',undefined,{})).status,401);
  assert.equal((await call('/recordings/label-suggestions/dismiss','POST',{id:histId,label:'测试'},{Origin:app.origin})).status,401);

  // 他人历史录音（owner 不匹配）对当前主人也返回 404
  const foreignHist=await addHistory(randomUUID(),{title:'他人历史',ownerHash:digest('other-user-id')});
  assert.equal((await call('/recordings/labels','PUT',{id:foreignHist,labels:['越权']})).status,404);
  assert.equal((await call('/recordings/label-suggestions?id='+foreignHist)).status,404);
});

test('各来源超500条：最老命中检索、深分页、同日期稳定排序、无日期兜底与跨页归档去重无漏无重',async t=>{
  const {app,env,owner,call}=await setup(t);
  const N=510;
  const baseAt=Date.parse('2026-12-01T00:00:00Z');
  const ownerHash=digest(owner);
  const stamp=new Date().toISOString();

  // 批量插入 510 站内 + 510 归档（含 1 条与站内配对）+ 510 历史（含 2 条无日期、多条同日期）
  const stmts=[];
  let oldestSiteId='',oldestArchId='arch-oldest-510',oldestHistId='';
  let pairedSiteId='',pairedFolder='arch-paired-001';
  for(let i=0;i<N;i++) {
    const isOldest=i===N-1;
    const day=isOldest?'2020-01-01':(i<5?'2025-06-15':new Date(baseAt-i*86400000).toISOString().slice(0,10));
    const sid=randomUUID();
    if(i===0)pairedSiteId=sid;
    if(isOldest)oldestSiteId=sid;
    stmts.push(app.db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,title,started_at,duration_ms,business_day,day_basis,status,transcript,audio_store,drive_state,version,created_at,updated_at,deleted_at)
      VALUES(?,?, 'long','app',?,?,60000,?,'recording','done',?,'none','none',1,?,?,NULL)`)
      .bind(sid,owner,isOldest?'最老站内命中关键词XYZ':'站内录音'+i,baseAt-i*1000,day,isOldest?'只有最老站内含独有词OLDEST_HIT_999':'普通正文'+i,baseAt,baseAt));

    const fid=i===0?pairedFolder:(isOldest?oldestArchId:'arch-'+String(i).padStart(4,'0'));
    stmts.push(app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,duration_ms,transcript,drive_path,audio_json,visibility,fingerprint)
      VALUES(?,'recording','dedao',?,?,'02-长录音',60000,?,?,'[]','public',?)`)
      .bind(fid,day,isOldest?'最老归档命中':'归档录音'+i,isOldest?'归档最老含独有词OLDEST_HIT_999':'归档正文'+i,'归档/'+fid,'a'.repeat(64)));

    const playId=randomUUID(),hid='history:'+playId;
    if(isOldest)oldestHistId=hid;
    const hDay=i===1||i===2?null:day; // 2 条无日期历史录音
    const meta=JSON.stringify({key:'hk:'+i,owner:ownerHash,status:'ready',review:null,raw_date_hint:hDay?null:'无日期线索'});
    const files=JSON.stringify([{id:'df-'+i,name:'h.mp3',folders:['03-历史录音'],approvedSha256:'b'.repeat(64),playId}]);
    stmts.push(app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,category,title,date,duration_ms,drive_path,body,audio_json,visibility,fingerprint)
      VALUES(?,'recording','haoduoyu',?,?,?,?,?,?,?,'hidden',?)`)
      .bind(hid,HISTORY_CATEGORY,isOldest?'历史最老独有词OLDEST_HIT_999':'历史录音'+i,hDay,60000,'03-历史录音/'+i,meta,files,'c'.repeat(64)));
  }
  // 将 pairedFolder 与 pairedSiteId 配对，验证跨页去重
  stmts.push(app.db.prepare(`INSERT INTO matrix_idempotency(actor,key,request_hash,response_json,status,created_at) VALUES('recording-archive-folder',?,?,?,200,?)`)
    .bind(pairedFolder,digest('recording:'+pairedSiteId),JSON.stringify({id:pairedSiteId}),stamp));
  for(let i=0;i<stmts.length;i+=100)await app.db.batch(stmts.slice(i,i+100));

  const expectedTotal=N*3-1; // 1529（配对归档已去重）
  // 1. 仅最老命中检索：三来源最老记录全部找到，无 500 条截断
  const searchRes=await call('/recordings/index?mode=long&q=OLDEST_HIT_999');
  assert.equal(searchRes.status,200);
  assert.equal(searchRes.data.total,3);
  assert.deepEqual(new Set(searchRes.data.items.map(i=>i.id)),new Set([oldestSiteId,'archive:'+oldestArchId,oldestHistId]));

  // 2. 深分页与无日期兜底：最后几条包含 2 条无日期历史录音，且绝不包含已配对归档
  const deep=await call(`/recordings/index?mode=long&limit=25&offset=${expectedTotal-25}`);
  assert.equal(deep.status,200);
  assert.equal(deep.data.total,expectedTotal);
  assert.equal(deep.data.items.length,25);
  assert.equal(deep.data.next,null);
  assert.equal(deep.data.items.slice(-2).every(i=>i.undated),true,'无日期稳定排在最后');

  const mid=await call('/recordings/index?mode=long&limit=50&offset=600');
  assert.equal(mid.status,200);
  assert.equal(mid.data.items.length,50);
  assert.equal(mid.data.next,650);
  assert.ok(!mid.data.items.some(i=>i.id==='archive:'+pairedFolder),'跨页去重不出现已配对归档');

  // 3. 同一日期跨页边界无重复无遗漏
  const sameDay1=await call('/recordings/index?mode=long&date=2025-06-15&limit=5&offset=0');
  const sameDay2=await call('/recordings/index?mode=long&date=2025-06-15&limit=5&offset=5');
  const sameDay3=await call('/recordings/index?mode=long&date=2025-06-15&limit=5&offset=10');
  const combined=[...sameDay1.data.items,...sameDay2.data.items,...sameDay3.data.items].map(i=>i.id);
  assert.equal(new Set(combined).size,combined.length,'同日期跨页无重复');
  assert.equal(combined.length,sameDay3.data.total,'同日期跨页无遗漏');

  // 4. 查询次数核验：翻页与搜索仅 1 次 UNION ALL（无冗余 count(*)），首屏 facets=1 复用总数（<=2 次 UNION ALL）
  let unionQueries=0;
  const wrapDb=target=>new Proxy(target,{
    get(obj,prop,recv) {
      const val=Reflect.get(obj,prop,recv);
      if(prop==='prepare'&&typeof val==='function')return sql=>{
        if(String(sql).includes('UNION ALL'))unionQueries++;
        return val.call(obj,sql);
      };
      if(prop==='withSession'&&typeof val==='function')return (...a)=>wrapDb(val.apply(obj,a));
      return typeof val==='function'?val.bind(obj):val;
    }
  });
  const origDb=env.DB;
  env.DB=wrapDb(origDb);
  try {
    unionQueries=0;
    const pageCheck=await call('/recordings/index?mode=long&limit=25&offset=600');
    assert.equal(pageCheck.data.next,625);
    assert.equal(unionQueries,1,'翻页仅 1 次 UNION ALL，无冗余 count(*)');

    unionQueries=0;
    const qCheck=await call('/recordings/index?mode=long&q=OLDEST_HIT_999');
    assert.equal(qCheck.data.items.length,3);
    assert.equal(unionQueries,1,'搜索仅 1 次 UNION ALL，无冗余 count(*)');

    unionQueries=0;
    const firstLoad=await call('/recordings/index?mode=long&limit=25&offset=0&facets=1');
    assert.equal(firstLoad.data.total,expectedTotal,'首屏复用 facets.total');
    assert.equal(firstLoad.data.facets.total,expectedTotal);
    assert.ok(unionQueries<=2,'首屏 facets=1 合并为单次分组查询，无 6 次重复扫描');
  } finally {
    env.DB=origDb;
  }

  // 5. undated=1 与 facets 统计准确
  const undatedRes=await call('/recordings/index?mode=long&undated=1&facets=1');
  assert.equal(undatedRes.data.total,2);
  assert.equal(undatedRes.data.facets.total,expectedTotal);
  assert.equal(undatedRes.data.facets.undated,2);
});

test('archive:<folder> 标签写入前校验存在及归属：覆盖不存在、他人/隐藏、日记速记与合法未配对归档',async t=>{
  const {app,call,addArchive}=await setup(t);
  // 1. 不存在的归档 -> 404
  assert.equal((await call('/recordings/labels','PUT',{id:'archive:does-not-exist',labels:['测试']})).status,404);
  // 2. 隐藏/他人的归档 -> 404
  await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,transcript,drive_path,audio_json,visibility,fingerprint)
    VALUES('hidden-other','recording','dedao','2026-01-01','隐藏归档','02-长录音','正文','归档/hidden','[]','hidden',?)`).bind('f'.repeat(64)).run();
  assert.equal((await call('/recordings/labels','PUT',{id:'archive:hidden-other',labels:['测试']})).status,404);
  // 3. 日记语音速记（非长录音）-> 400
  await addArchive('diary-voice-only',{source:'dedao',category:'01-语音速记',title:'速记'});
  assert.equal((await call('/recordings/labels','PUT',{id:'archive:diary-voice-only',labels:['测试']})).status,400);
  // 4. 合法未配对公开长录音归档 -> 200 并持久化
  await addArchive('valid-unpaired-long',{source:'dedao',category:'02-长录音',title:'合法未配对长录音'});
  assert.equal((await call('/recordings/labels','PUT',{id:'archive:valid-unpaired-long',labels:['归档标签']})).status,200);
  assert.deepEqual((await call('/recordings/labels')).data.items['archive:valid-unpaired-long'],['归档标签']);
});
