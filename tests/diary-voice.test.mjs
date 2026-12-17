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
import {queueRecordingVoice,recordingVoiceSummary,runVoiceQueue} from '../src/diary-voice.mjs';

// 全是合成的话，不碰任何真日记。
const said=(topic,count=24)=>Array.from({length:count},(_,i)=>`${topic}第${i+1}件小事，记下来以后再想。`).join('');
const block=(hash,time,text)=>`<!-- diary-block ${hash} -->\n**🎙 录音 · 12月16日 ${time}**\n` +
  `<!-- diary-source {"id": "1", "time": "2026", "labels": []} -->\n\n${text}\n<!-- /diary-block ${hash} -->`;
const diary=(...blocks)=>`# 2026年12月16日 星期三 · 7分 · 仿真\n<!-- diary-snapshot cutoff=2026-12-17T00:00:00Z -->\n` +
  `## 得到大脑当天语音速记原文\n\n${blocks.join('\n\n')}\n\n## 网站当天碎碎念汇总\n\n**10:00**\n\n- 合成碎碎念一条。\n`;
const sections=[{title:'早上',points:['去海边走了走','想起一件旧事']}];
const answer=value=>Response.json({status:'completed',usage:{input_tokens:120,output_tokens:40},
  output:[{type:'message',content:[{type:'output_text',text:typeof value==='string'?value:JSON.stringify({sections:value})}]}]});

test('录音段编号只看字母和数字，太短的不整理；系统小标题收进「⋯」',()=>{
  const long=said('海边');
  assert.equal(voiceKey(long),voiceKey(long.replace(/，/g,'\n\n').replace(/。/g,'. ')),'换行、标点变了还是同一段');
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

test('日记页：对得上编号的录音段显示小标题和要点，原文折在「原文」里；对不上就照旧',()=>{
  const today='2026-12-17',date='2026-12-16',long=said('海边'),key=voiceKey(long);
  const body=diary(block('a'.repeat(8),'07:50',long),block('b'.repeat(8),'09:10','短的一句。'));
  const page=voices=>diaryDay({date,today},{entries:[{id:'x',title:'仿真',date,body,voices}],recordings:[],warnings:[]});
  const html=page({[key]:sections});
  assert.match(html,/<div class="dj-sum"><h4>早上<\/h4><ul><li>去海边走了走<\/li><li>想起一件旧事<\/li><\/ul><\/div><details class="dj-orig" data-orig="[^"]+"><summary>原文<\/summary><p>海边第1件小事/);
  assert.equal(html.split('dj-sum').length,2,'短的那段和碎碎念照旧');
  assert.match(html,/<p>短的一句。<\/p>/);
  assert.match(html,/合成碎碎念一条/);
  assert.doesNotMatch(html,/得到大脑当天语音速记原文/);
  for (const voices of [undefined,{['x'+key]:sections},{[key]:[{title:'坏的'}]}]) {
    const plain=page(voices);
    assert.doesNotMatch(plain,/dj-sum|dj-orig/);
    assert.match(plain,/<p>海边第1件小事/);
  }
  // 网站里录、还没搬进 Drive 的：详情带的整理版编号要和现在的原文对得上，改过字就不显示。
  const item={id:randomUUID(),mode:'diary',source:'web',status:'done',transcript:long,started_at:Date.parse(today+'T08:00:00+08:00'),
    audio_store:'none',voice_summary:{key,sections}};
  assert.match(diaryDay({date:today,today},{entries:[],recordings:[item],warnings:[]}),/dj-sum[\s\S]*<summary>原文<\/summary>/);
  assert.doesNotMatch(diaryDay({date:today,today},{entries:[],recordings:[{...item,transcript:long+'后来又补了一句。'}],warnings:[]}),/dj-sum/);
});

const origin='https://synthetic.invalid';
const hash=text=>createHash('sha256').update(text).digest('hex');
const item=(id,date,body,previous=null)=>({id,kind:'diary',source:'obsidian',date,weekday:null,title:'仿真',score:7,body,
  drive_path:roots.obsidian+'/2021年5月1日 六 '+id+'.md',audio:[],fingerprint:hash(id+body),previous});
async function site(t) {
  const {db}=await fixture(t),token=randomBytes(32).toString('hex'),calls=[],pending=[];
  const state={reply:()=>answer(sections)};
  const env={DB:db,SITE_ORIGIN:origin,PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_PUBLIC_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token,
    DAILY_NOTES_OWNER_ID:randomUUID(),OPENAI_API_KEY:'synthetic-transcription-key',
    REVIEW_AI_FETCH:async(_url,init)=>{const request=JSON.parse(init.body);calls.push(request);return state.reply(request);}};
  const ctx={waitUntil:promise=>pending.push(promise)};
  const send=async(path,init)=>{
    const response=await worker.fetch(new Request(origin+'/api/v1/drive-archive/'+path,init),env,ctx);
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
  const todo=async id=>db.prepare('SELECT detail_json,created_at FROM matrix_audit WHERE id=?').bind('diary-voice-todo:d:'+id).first();
  return {db,env,calls,state,get,post,todo};
}

test('同步进来的新日记：回完请求后在后台整理一次，跟正文一起给手机；改了正文不重复花钱',async t=>{
  const {calls,get,post,todo}=await site(t),today=beijingDay(Date.now()),long=said('海边'),key=voiceKey(long);
  const first=item('a',today,diary(block('a'.repeat(8),'07:50',long),block('b'.repeat(8),'09:10','短的一句。')));
  await post({items:[first]});
  assert.equal(calls.length,1,'只有够长的那段问了 AI');
  assert.equal(calls[0].model,'gpt-6-luna');
  assert.deepEqual(calls[0].reasoning,{effort:'low'});
  assert.match(calls[0].input[0].content,/不添加、不推测/);
  assert.match(calls[0].input[1].content,/^转写：\n海边第1件小事/);
  assert.equal(await todo('a'),null,'整理完就不在队里了');
  const [text]=(await get('diaries/texts?ids=a')).items;
  assert.deepEqual(text.voices,{[key]:sections});
  const catalog=await get('diaries/catalog');
  assert.equal(catalog.items[0][4],text.mark);
  assert.match(text.mark,new RegExp('^'+first.fingerprint.slice(0,16)+'\\.\\d+$'),'挂上整理版后指纹变了，手机会重取');

  // 正文改了（加了一条碎碎念），录音段没变：同步时整理版先清空，后台按编号挂回去，不再问 AI。
  const second=item('a',today,first.body+'\n**11:00**\n\n- 又一条。\n',first.fingerprint);
  await post({items:[second]});
  assert.equal(calls.length,1);
  const delta=await get('diaries/catalog?version='+encodeURIComponent(catalog.version));
  assert.deepEqual(delta.changed.map(row=>row[0]),['a']);
  assert.match(delta.changed[0][4],new RegExp('^'+second.fingerprint.slice(0,16)+'\\.\\d+$'));
  assert.deepEqual((await get('diaries/texts?ids=a')).items[0].voices,{[key]:sections});

  // 旧日记先不补：同步进来也不排队、不花钱。
  await post({items:[item('old','2021-05-01',diary(block('c'.repeat(8),'08:00',said('山里'))))]});
  assert.equal(calls.length,1);
  assert.equal(await todo('old'),null);
  assert.equal((await get('diaries/texts?ids=old')).items[0].voices,undefined);
});

test('整理不成就照旧显示原文，隔一阵再试，最多试 5 次；每天次数用完不算一次',async t=>{
  const {db,env,calls,state,get,post,todo}=await site(t),today=beijingDay(Date.now());
  state.reply=()=>answer('这不是 JSON');
  await post({items:[item('c',today,diary(block('c'.repeat(8),'08:00',said('山里'))))]});
  assert.equal(calls.length,1);
  let now=Date.now(),row=await todo('c');
  assert.equal(JSON.parse(row.detail_json).tries,1);
  assert.ok(Date.parse(row.created_at)>now+9*60000,'十分钟后再试');
  assert.equal((await get('diaries/texts?ids=c')).items[0].voices,undefined);
  for(let round=2;round<=5;round++) {
    now=Date.parse((await todo('c')).created_at)+1000;
    assert.equal(await runVoiceQueue(db,env,now-2000),null,'没到时候不试');
    const done=await runVoiceQueue(db,env,now);
    assert.deepEqual([done.ok,done.tries,done.code],[false,round,'REVIEW_AI_FAILED']);
  }
  assert.equal(calls.length,5);
  assert.equal(await todo('c'),null,'试满 5 次就算了');
  assert.equal(await runVoiceQueue(db,env,now+30*86400000),null);

  // 补整理：旧的、没整理成的都重新排队，一次一段；每天的 AI 次数用完时这次不算，明天再接着来。
  state.reply=()=>answer(sections);
  await post({items:[item('old','2021-05-01',diary(block('d'.repeat(8),'08:00',said('河边'))))]});
  await db.prepare("INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES('limit','review-ai:'||?,'review-ai.settings','review-ai:settings',?,?)")
    .bind(env.DAILY_NOTES_OWNER_ID,JSON.stringify({daily_limit:5,features:{}}),new Date().toISOString()).run();
  assert.equal((await post({action:'voice-backfill'})).queued,2);
  const limited=await post({action:'voice-step'});
  assert.deepEqual([limited.done.ok,limited.done.code,limited.left],[false,'REVIEW_AI_LIMIT',2]);
  assert.equal(calls.length,5);
  const waiting=await db.prepare("SELECT detail_json,created_at FROM matrix_audit WHERE id LIKE 'diary-voice-todo:%' ORDER BY created_at DESC").first();
  assert.equal(JSON.parse(waiting.detail_json).tries,0,'次数用完不算一次');
  assert.ok(Date.parse(waiting.created_at)>Date.now()+3600000||new Date(Date.now()+8*3600000).getUTCHours()>=23,'等到北京时间明天');
  await db.prepare("DELETE FROM matrix_audit WHERE id='limit'").run();
  await db.prepare("UPDATE matrix_audit SET created_at=? WHERE id LIKE 'diary-voice-todo:%'").bind(new Date(Date.now()-1000).toISOString()).run();
  // 每一步回完以后后台也会顺手再整理一段，所以只数总共问了几次 AI。
  for(let step=0;step<4;step++) {
    const {done,left}=await post({action:'voice-step'});
    if(done)assert.equal(done.ok,true);
    if(!left)break;
  }
  assert.equal(calls.length,7,'两篇各问一次');
  assert.deepEqual((await post({action:'voice-step'})),{done:null,left:0});
  for(const id of ['c','old'])assert.equal(Object.keys((await get('diaries/texts?ids='+id)).items[0].voices).length,1);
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

test('网站里录的日记录音：转好后整理一次，打开那条录音时带上整理版；改过字的对不上就不带',async t=>{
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
  assert.equal(calls.filter(url=>url.endsWith('/responses')).length,1,'转好后整理了一次');
  const detail=await call(path);
  assert.deepEqual(detail.voice_summary,{key:voiceKey(long),sections});
  assert.equal(detail.transcript,long,'原文不动');
  assert.equal(await recordingVoiceSummary(app.db,{mode:'diary',status:'done',deleted_at:null,transcript:long+'后来又补了一句。'}),null);
  const queued=[];
  queueRecordingVoice({queue:(...args)=>queued.push(args)},id,'短的一句。');
  assert.deepEqual(queued,[],'太短的不排队');
});
