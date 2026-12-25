import {privateDiary} from './private-diary.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {roots} from '../shared/drive-archive.mjs';
import {cleanSections,voiceKey,voiceParts} from '../shared/diary-voice.mjs';
import {diarySegments} from '../web/diary-segments.mjs';
import {diaryDay} from '../web/pages/diary.mjs';
import {beijingDay} from '../src/lib/time.mjs';
import {recordingVoiceSummary} from '../src/diary-voice.mjs';


// 全是合成的话，不碰任何真日记。
const said=(topic,count=24)=>Array.from({length:count},(_,i)=>`${topic}第${i+1}件小事，记下来以后再想。`).join('');
const block=(hash,time,text)=>`<!-- diary-block ${hash} -->\n**🎙 录音 · 12月16日 ${time}**\n` +
  `<!-- diary-source {"id": "1", "time": "2026", "labels": []} -->\n\n${text}\n<!-- /diary-block ${hash} -->`;
const diary=(...blocks)=>`# 2026年12月16日 星期三 · 7分 · 仿真\n<!-- diary-snapshot cutoff=2026-12-17T00:00:00Z -->\n` +
  `## 得到大脑当天语音速记原文\n\n${blocks.join('\n\n')}\n\n## 网站当天碎碎念汇总\n\n**10:00**\n\n- 合成碎碎念一条。\n`;
const sections=[{title:'早上',points:['去海边走了走','想起一件旧事']}];
const answer=value=>Response.json({status:'completed',usage:{input_tokens:120,output_tokens:40},
  output:[{type:'message',content:[{type:'output_text',text:typeof value==='string'?value:JSON.stringify({sections:value})}]}]});

test('录音段编号：重新断行、多了空格还是同一段；数字和符号变了就是另一段；太短的不整理；系统小标题收进「⋯」',()=>{
  const long=said('海边');
  assert.match(voiceKey(long),/^v2-[0-9a-z]+-[0-9a-z]+$/,'带版本前缀');
  assert.equal(voiceKey(long),voiceKey(long.replace(/。/g,'。\n\n').replace(/，/g,' ， ')),'换行、空格变了还是同一段');
  const money=['今天结算了1.5万元','今天结算了15万元','今天结算了-15万元','今天结算了+15万元','涨了15%','涨了15'].map(tail=>voiceKey(long+tail));
  assert.equal(new Set(money).size,money.length,'小数点、正负号、百分号都算内容');
  assert.notEqual(voiceKey(long),voiceKey(long.replace(/，/g,'。')),'标点也算内容');
  assert.notEqual(voiceKey(long),voiceKey(said('山里')));
  assert.equal(voiceKey('短的一句。'),'');
  const body=diary(block('a'.repeat(8),'07:50',long),block('b'.repeat(8),'09:10','短的一句。'));
  assert.deepEqual(voiceParts(body,'仿真').map(part=>part.key),[voiceKey(long)]);
  const segments=diarySegments(body,'仿真');
  assert.ok(segments.every(segment=>segment.blocks.every(item=>item.heading!=='得到大脑当天语音速记原文')));
  assert.deepEqual(segments[0].meta,['得到大脑当天语音速记原文','🎙 录音']);
  assert.deepEqual(cleanSections([{title:'  小标题  ',points:['一', '', 3]},{title:'空的',points:[]}]),[{title:'小标题',points:['一']}]);
  assert.equal(cleanSections([{title:'没有要点'}]),null);
  assert.equal(cleanSections('不是列表'),null);
});

test('日记页：对得上编号的录音段显示小标题和要点，原文折在「原文」里；对不上时仅保留折叠原文',()=>{
  const today='2026-12-17',date='2026-12-16',long=said('海边'),key=voiceKey(long);
  const body=diary(block('a'.repeat(8),'07:50',long),block('b'.repeat(8),'09:10','短的一句。'));
  const page=voices=>diaryDay({date,today},{entries:[{id:'x',title:'仿真',date,body,voices}],recordings:[],warnings:[]});
  const html=page({[key]:sections});
  assert.match(html,/<h2>录音总结<\/h2>[\s\S]*<div class="dj-sum"><h4>早上<\/h4><ul><li>去海边走了走<\/li><li>想起一件旧事<\/li><\/ul><\/div>[\s\S]*?<details class="dj-orig" data-orig="[^"]+"><summary>看原文<\/summary><div class="dj-orig-body"><p>海边第1件小事/);
  assert.equal(html.split('dj-sum').length,2,'短的那段和碎碎念照旧');
  assert.match(html,/<p>短的一句。<\/p>/);
  assert.match(html,/合成碎碎念一条/);
  assert.doesNotMatch(html,/得到大脑当天语音速记原文/);
  for (const voices of [undefined,{['x'+key]:sections},{[key]:[{title:'坏的'}]}]) {
    const plain=page(voices);
    assert.doesNotMatch(plain,/dj-sum/);
    assert.equal(plain.match(/<details class="dj-orig"/g).length,2);
    assert.match(plain,/<p>海边第1件小事/);
  }
  // 网站里录、还没搬进 Drive 的：详情带的整理版编号要和现在的原文对得上，改过字就不显示。
  const item={id:randomUUID(),mode:'diary',source:'web',status:'done',transcript:long,started_at:Date.parse(today+'T08:00:00+08:00'),
    audio_store:'none',voice_summary:{key,sections}};
  assert.match(diaryDay({date:today,today},{entries:[],recordings:[item],warnings:[]}),/<h2>录音总结<\/h2>[\s\S]*dj-sum[\s\S]*<summary>看原文<\/summary>/);
  assert.doesNotMatch(diaryDay({date:today,today},{entries:[],recordings:[{...item,transcript:long+'后来又补了一句。'}],warnings:[]}),/dj-sum/);
});

const origin='https://synthetic.invalid';
const hash=text=>createHash('sha256').update(text).digest('hex');
const item=(id,date,body,previous=null)=>({id,kind:'diary',source:'obsidian',date,weekday:null,title:'仿真',score:7,body,
  drive_path:roots.obsidian+'/2021年5月1日 六 '+id+'.md',audio:[],fingerprint:hash(id+body),previous});
async function site(t) {
  const {db}=await fixture(t),token=randomBytes(32).toString('hex'),calls=[],pending=[];
  const state={reply:()=>answer(sections)};
  const diary=await privateDiary(db);
  const env={...diary.bindings,DB:db,SITE_ORIGIN:origin,DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token,
    OPENAI_API_KEY:'synthetic-transcription-key',
    REVIEW_AI_FETCH:async(_url,init)=>{const request=JSON.parse(init.body);calls.push(request);return state.reply(request);}};
  const ctx={waitUntil:promise=>pending.push(promise)};
  const send=async(path,init)=>{
    const response=await worker.fetch(diary.request(origin+'/api/v1/drive-archive/'+path,init),env,ctx);
    await Promise.all(pending.splice(0));
    return response;
  };
  const get=async path=>(await (await send(path)).json()).data;
  const post=async body=>{
    const response=await send('sync/v2',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',
      'X-Archive-Audio-Version':'2'},body:JSON.stringify(body)});
    assert.equal(response.status,200,await response.clone().text());
    return (await response.json()).data;
  };
  return {db,env,calls,get,post,diary};
}

test('目录版本号升到 3：手机拿着旧版网站给的版本号来问，整份重取目录',async t=>{
  const {get,post}=await site(t),today=beijingDay(Date.now());
  await post({items:[item('w',today,diary(block('a'.repeat(8),'07:00',said('窗外'))))]});
  const catalog=await get('diaries/catalog');
  assert.match(catalog.version,/\.3r?\.$/);
  const old=catalog.version.replace(/\.3(r?\.)$/,'.2$1');
  const again=await get('diaries/catalog?version='+encodeURIComponent(old));
  assert.ok(Array.isArray(again.items)&&!again.unchanged&&!again.changed,'旧版本号对不上，整份重取');
  assert.equal((await get('diaries/catalog?version='+encodeURIComponent(catalog.version))).unchanged,true);
});

function audioDb() {
  const db=new DatabaseSync(':memory:');
  const bindable=sql=>{
    const stmt=db.prepare(sql);
    const bound=params=>({
      bind(...args){return bound(args.map(value=>value instanceof Uint8Array?Buffer.from(value):value));},
      async run(){const info=stmt.run(...(params||[]));return {meta:{changes:Number(info.changes??0)}};},
      async first(){return stmt.get(...(params||[]))??null;},
      async all(){return {results:stmt.all(...(params||[]))};},
    });
    return bound([]);
  };
  return {prepare:bindable,batch:statements=>Promise.all(statements.map(statement=>statement.run()))};
}

test('网站里录的日记录音：转好后不自动整理，打开那条录音时带上已存整理版；改过字的对不上就不带',async t=>{
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const long=said('阳台'),calls=[],pending=[];
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,RECORDING_LIBRARY:'1',RECORDING_AUDIO:audioDb(),
    OPENAI_API_KEY:'synthetic-transcription-key',REVIEW_AI_FETCH:async(url,init)=>{
      calls.push(String(url));
      return String(url).includes('/audio/transcriptions')?Response.json({text:long}):answer(sections);
    }};
  async function call(path,{method='GET',json,raw,headers={}}={}) {
    const h={...headers,Cookie:session.cookie};
    if(method!=='GET')Object.assign(h,{Origin:app.origin,'X-CSRF-Token':session.csrfToken});
    if(json!==undefined)h['Content-Type']='application/json';
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:h,body:json!==undefined?JSON.stringify(json):raw}),env,
      {waitUntil:promise=>pending.push(promise)});
    await Promise.all(pending.splice(0));
    return (await response.json()).data;
  }
  const id=randomUUID(),path='/recordings/'+id;
  await call('/recordings',{method:'POST',json:{id,mode:'diary',started_at:Date.now()-120000}});
  await call(path+'/segments/1',{method:'PUT',raw:Buffer.from('synthetic audio'),
    headers:{'Content-Type':'audio/webm','X-Segment-Max-Rms':'0.02','X-Segment-Duration-Ms':'120000'}});
  const finished=await call(path+'/finish',{method:'POST'});
  assert.equal(finished.status,'done');
  assert.equal(calls.filter(url=>url.endsWith('/responses')).length,0,'录音转写保留，不调用总结');
  const key='diary-voice:'+voiceKey(long);
  await app.db.prepare("INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,'diary-voice','diary-voice.summary',?,?,?)")
    .bind(key,key,JSON.stringify({v:1,sections}),new Date().toISOString()).run();
  const detail=await call(path);
  assert.deepEqual(detail.voice_summary,{key:voiceKey(long),sections});
  assert.equal(detail.transcript,long,'原文不动');
  assert.equal(await recordingVoiceSummary(app.db,{mode:'diary',status:'done',deleted_at:null,transcript:long+'后来又补了一句。'}),null);
});

async function external(t) {
  const app=await site(t);
  Object.assign(app.env,{DIARY_PAGE:'1',RECORDING_LIBRARY:'1'});
  const path=origin+'/api/v1/assistant/voice-summaries';
  const first=app.diary.cookie,second=(await privateDiary(app.db)).cookie;
  const api=async(input,cookie=first,extra={})=>{
    const headers={...(cookie?{cookie}:{}),...(typeof input==='string'?{}:{'Content-Type':'application/json','X-Public-Business':'1',Origin:origin}),...extra};
    const request=typeof input==='string'?new Request(path+'?'+input,{headers}):new Request(path,{method:'POST',headers,body:JSON.stringify(input)});
    const r=await worker.fetch(request,app.env);
    const json=await r.json();return {status:r.status,...json};
  };
  return {...app,api,first,second};
}
test('外部录音总结：不调用 OpenAI，登录、领取、幂等、拒绝覆盖、原文换版与目录刷新',async t=>{
  const {api,post,get,db,first,second,calls}=await external(t);
  const date=beijingDay(Date.now()),long=said('海边');
  const body=diary(block('a'.repeat(8),'07:50',long),block('b'.repeat(8),'09:10','短句'));
  const original=item('original',date,body);
  await post({items:[original]});
  assert.equal((await post({action:'voice-step'})).disabled,true);
  assert.equal((await post({action:'voice-backfill'})).disabled,true);
  const list='date='+date;
  assert.equal((await api(list,null)).status,401);
  const entries=await api(list);
  assert.equal(entries.status,200,JSON.stringify(entries.error));
  assert.equal(entries.data.items.length,1);assert.ok(!JSON.stringify(entries).includes(long));
  const {id}=entries.data.items[0],claim={action:'claim',date,id},submit={action:'submit',date,id,sections};
  const catalog=await get('diaries/catalog');
  assert.equal((await api(claim,first,{Origin:'https://example.invalid'})).status,403);
  assert.equal((await api(claim,first,{'X-Public-Business':'0'})).status,403);
  assert.equal((await api(submit)).status,409);
  const claims=await Promise.all([api(claim),api(claim,second)]);
  assert.deepEqual(claims.map(c=>c.status).sort(),[200,409]);
  const winner=claims[0].status===200?first:second,other=winner===first?second:first;
  assert.equal((await api(claim,winner)).data.text,long);
  assert.equal((await api(list+'&id='+id,other)).data.text,undefined);
  assert.equal((await api(submit,other)).status,409);
  assert.equal((await api({...claim,action:'release'},winner)).status,200);
  assert.equal((await api(claim)).status,200);
  for(const invalid of [[],[{title:'',points:['要点']}],[{title:'标题',points:['密码 abc12345']}],[{title:'标题',points:['长'.repeat(101)]}]])
    assert.equal((await api({...submit,sections:invalid})).status,400);
  assert.equal((await api(submit)).status,200);
  assert.equal((await api(submit)).status,200);
  assert.equal((await api({...submit,sections:[{title:'重写',points:['另一版']}]},second)).status,409);
  assert.deepEqual((await api(list+'&id='+id)).data.sections,sections);
  assert.notEqual((await get('diaries/catalog')).version,catalog.version);
  const detail=(await get('diaries/texts?ids=original')).items[0];
  assert.equal(detail.body,body);assert.deepEqual(detail.voices[voiceKey(long)],sections);
  const kept=item('original',date,body+'\n\n新的碎碎念',original.fingerprint);
  await post({items:[kept]});assert.deepEqual(((await get('diaries/texts?ids=original')).items[0]).voices,detail.voices);
  const edited=item('original',date,body.replace('海边','下午'),kept.fingerprint);
  await post({items:[edited]});assert.equal(((await get('diaries/texts?ids=original')).items[0]).voices,undefined);
  assert.equal((await api(submit)).status,409);
  assert.equal(calls.length,0);
  assert.equal((await db.prepare("SELECT count(*) n FROM matrix_audit WHERE action='diary-voice.summary'").first()).n,1);
});

test('助理凭证在站外可交付超过十段，撤销和隐藏后不能再交，普通后台身份被拒',async t=>{
  const {api,post,db,env,calls}=await external(t);
  const token='hdys_'+randomBytes(32).toString('hex'),kid=randomUUID(),date='2020-05-01';
  const owner=env.DAILY_NOTES_OWNER_ID;
  await db.prepare("INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,'[]',?,?)")
    .bind(kid,'测试助理',hash(token),JSON.stringify(['service:assistant:'+owner+':0:-']),new Date().toISOString()).run();
  const base='date='+date;
  const byKey=async body=>{
    const url=origin+'/api/v1/assistant/voice-summaries';
    const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
    const req=body?new Request(url,{method:'POST',headers,body:JSON.stringify(body)}):new Request(url+'?'+base,{headers});
    const r=await worker.fetch(req,env);return {status:r.status,...await r.json()};
  };
  const items=Array.from({length:12},(_,n)=>item('day'+n,date,diary(block('a'.repeat(8),'07:50',said('版本'+n)))));
  await post({items});
  const restricted='hdys_'+randomBytes(32).toString('hex');
  await db.prepare("INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,'[]',?,?)")
    .bind(randomUUID(),'只读核对',hash(restricted),JSON.stringify(['service:diary']),new Date().toISOString()).run();
  assert.equal((await api(base,null,{Authorization:'Bearer '+restricted})).status,403);
  const list=await byKey();
  assert.equal(list.status,200,JSON.stringify(list.error));assert.equal(list.data.items.length,12);
  const next=await byKey({action:'next',date});
  assert.equal(next.data.id,list.data.items[0].id);
  assert.equal((await byKey({action:'next',date})).data.id,next.data.id);
  for(const {id} of list.data.items.slice(0,11)){
    assert.equal((await byKey({action:'claim',date,id})).status,200);
    assert.equal((await byKey({action:'submit',date,id,sections})).status,200);
  }
  assert.equal((await api(base)).data.items.filter(x=>x.status==='done').length,11);
  const last={id:list.data.items[11].id,date};
  await byKey({...last,action:'claim'});
  await db.prepare('UPDATE matrix_api_keys SET revoked_at=? WHERE id=?').bind(new Date().toISOString(),kid).run();
  assert.equal((await byKey({...last,action:'submit',sections})).status,401);
  await db.prepare("UPDATE matrix_drive_archive SET visibility='hidden' WHERE date=?").bind(date).run();
  assert.equal((await api({...last,action:'claim'})).status,409);
  assert.equal((await api(base)).data.items.length,0);
  assert.equal(calls.length,0);
});

test('跨午夜的创建时间是录音头的一部分，不混入转写',()=>{
  const text=said('夜间');
  const parts=voiceParts(diary(block('a'.repeat(8),'01:24 · 创建 2026-12-18T01:24:00+08:00',text)));
  assert.deepEqual(parts,[{key:voiceKey(text),text}]);
});

test('日记和归档同文合并，其他语音独立领取，课堂排除，过期可接续',async t=>{
  const {api,post,db,second,calls}=await external(t),date='2021-05-01',text=said('山谷');
  await post({items:[item('source',date,diary(block('b'.repeat(8),'12:30',text)))]});
  for(const [id,category,transcript] of [['dup','01-语音速记',text],['old','01-语音速记',text+'尾声'],['class','02-课堂录音',said('课堂')]])
    await db.prepare("INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,transcript,drive_path,audio_json,fingerprint) VALUES(?,'recording','dedao',?,'测试',?,?,?,'[]',?)")
      .bind(id,date,category,transcript,id+'.md',hash(id)).run();
  const list=await api('date='+date);
  assert.deepEqual(list.data.items.map(x=>x.source),['diary','archive']);
  const next={action:'next',date},a=await api(next),b=await api(next,second);
  assert.notEqual(a.data.id,b.data.id);
  assert.equal(b.data.text,text+'尾声');
  assert.equal((await api({action:'submit',date,id:b.data.id,sections},second)).data.status,'done');
  await db.prepare("UPDATE matrix_idempotency SET created_at='2020-01-01T00:00:00Z' WHERE key LIKE 'external-voice:%'").run();
  assert.equal((await api(next,second)).data.id,a.data.id);
  assert.equal((await api({action:'submit',date,id:a.data.id,sections})).status,409);
  assert.equal(calls.length,0);
});

test('整篇 Markdown 总结走原有领取、复查、冲突与敏感内容筛查，重导不截断',async t=>{
  const {api,post,get,second}=await external(t);
  const date=beijingDay(Date.now()),long=said('小城'),body=diary(block('c'.repeat(8),'09:00',long));
  const original=item('markdown',date,body);
  await post({items:[original]});
  const {id}= (await api({action:'next',date})).data;
  const markdown='## **下午**\n\n| 甲 | 乙 |\n|---|---|\n| [蓝:湖水] | 书 |\n\n'+'一段长话。'.repeat(45);
  const submit={action:'submit',date,id,markdown};
  for(const bad of [' ','甲'.repeat(6001),'密码 123456',false,null,'<!-- 别保存 -->'])
    assert.equal((await api({...submit,markdown:bad})).status,400);
  assert.equal((await api({...submit,sections})).status,400);
  assert.equal((await api(submit,second)).status,409);
  for(let pass=0;pass<2;pass++)assert.equal((await api(submit)).data.markdown,markdown);
  assert.equal((await api({...submit,markdown:'改写'})).status,409);
  assert.equal((await api('date='+date+'&id='+id)).data.markdown,markdown);
  await post({items:[item('markdown',date,body+'\n\n新内容',original.fingerprint)]});
  const detail=(await get('diaries/texts?ids=markdown')).items[0];
  assert.equal(detail.body,body+'\n\n新内容');
  assert.equal(detail.voices[voiceKey(long)][0].points[0],markdown);
});
