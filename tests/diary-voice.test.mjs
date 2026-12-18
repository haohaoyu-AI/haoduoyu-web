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
import {queueRecordingVoice,recordingVoiceSummary,runVoiceQueue} from '../src/diary-voice.mjs';
import {runReviewAi} from '../src/review-ai.mjs';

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

test('日记页：对得上编号的录音段显示小标题和要点，原文折在「原文」里；对不上就照旧',()=>{
  const today='2026-12-17',date='2026-12-16',long=said('海边'),key=voiceKey(long);
  const body=diary(block('a'.repeat(8),'07:50',long),block('b'.repeat(8),'09:10','短的一句。'));
  const page=voices=>diaryDay({date,today},{entries:[{id:'x',title:'仿真',date,body,voices}],recordings:[],warnings:[]});
  const html=page({[key]:sections});
  assert.match(html,/录音总结<\/span>[\s\S]*<div class="dj-sum"><h4>早上<\/h4><ul><li>去海边走了走<\/li><li>想起一件旧事<\/li><\/ul><\/div><details class="dj-orig" data-orig="[^"]+"><summary>录音原文<\/summary><div class="dj-orig-body"><p>海边第1件小事/);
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
  assert.match(diaryDay({date:today,today},{entries:[],recordings:[item],warnings:[]}),/录音总结<\/span>[\s\S]*dj-sum[\s\S]*<summary>录音原文<\/summary>/);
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
  const row=id=>db.prepare('SELECT detail_json,created_at FROM matrix_audit WHERE id=?').bind(id).first();
  const todo=id=>row('diary-voice-todo:d:'+id);
  const tries=async key=>JSON.parse((await row('diary-voice-try:'+key))?.detail_json??'{"tries":0}').tries;
  const autoToday=async()=>JSON.parse((await row('diary-voice-day:'+beijingDay(Date.now())))?.detail_json??'{"n":0}').n;
  // 主人今天自己用过的 AI 次数（只记「开始」那一行，和设置页的计数一样）。
  const used=count=>Promise.all(Array.from({length:count},()=>db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at)
    VALUES(?,?,?,?,?,?)`).bind(randomUUID(),'review-ai:'+env.DAILY_NOTES_OWNER_ID,'review-ai.run','review-ai:runs:'+beijingDay(Date.now()),
    JSON.stringify({id:randomUUID(),feature:'todo',phase:'started'}),new Date().toISOString()).run()));
  return {db,env,calls,state,get,post,todo,tries,autoToday,used};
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

  // 正文改了（加了一条碎碎念），录音段没变：同步时按编号留下整理版，不再问 AI。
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

test('改了数字（1.5万→15万）：旧的整理版不再挂上，没整理好以前照旧显示原文',async t=>{
  const {calls,state,get,post}=await site(t),today=beijingDay(Date.now());
  const before=said('结账')+'今天结算了1.5万元。',after=said('结账')+'今天结算了15万元。';
  const first=item('m',today,diary(block('a'.repeat(8),'08:00',before)));
  await post({items:[first]});
  assert.equal(calls.length,1);
  assert.deepEqual(Object.keys((await get('diaries/texts?ids=m')).items[0].voices),[voiceKey(before)]);
  state.reply=()=>answer('这不是 JSON');
  await post({items:[item('m',today,diary(block('a'.repeat(8),'08:00',after)),first.fingerprint)]});
  assert.equal(calls.length,2,'改过数字的那段重新问了 AI，没拿旧的顶替');
  assert.match(calls[1].input[1].content,/今天结算了15万元/);
  const [text]=(await get('diaries/texts?ids=m')).items;
  assert.equal(text.voices,undefined,'旧整理版不挂了');
  const html=diaryDay({date:today,today},{entries:[{id:'m',title:'仿真',date:today,body:text.body,voices:text.voices}],recordings:[],warnings:[]});
  assert.doesNotMatch(html,/dj-sum/);
  assert.match(html,/今天结算了15万元/,'原文照旧显示');
});

test('旧日记改标题、删一段：还对得上的段照旧有整理版，删掉的段不留，不再问 AI；近期日记新加的段没整理成，旧段的照旧在',async t=>{
  const {calls,state,get,post,todo}=await site(t);
  const date=beijingDay(Date.now()-10*86400000),one=said('湖边'),two=said('林间'),keys=[voiceKey(one),voiceKey(two)];
  const body=diary(block('a'.repeat(8),'07:00',one),block('b'.repeat(8),'08:00',two));
  const first=item('o',date,body);
  await post({items:[first]});
  assert.equal(calls.length,0,'十天前的日记不自动整理');
  assert.equal((await post({action:'voice-backfill'})).queued,1);
  for(let step=0;step<3&&(await post({action:'voice-step'})).left;step++);
  assert.equal(calls.length,2);
  const voicesOf=async id=>Object.keys((await get('diaries/texts?ids='+id)).items[0].voices??{}).sort();
  assert.deepEqual(await voicesOf('o'),[...keys].sort());
  const renamed={...item('o',date,body,first.fingerprint),title:'改过的标题',fingerprint:hash('o-renamed')};
  await post({items:[renamed]});
  assert.deepEqual(await voicesOf('o'),[...keys].sort(),'改了标题，两段的整理版都在');
  const trimmed={...item('o',date,diary(block('a'.repeat(8),'07:00',one)),renamed.fingerprint),title:'改过的标题'};
  await post({items:[trimmed]});
  assert.deepEqual(await voicesOf('o'),[keys[0]],'删掉的那段不留');
  assert.equal(calls.length,2,'都没再问 AI');
  assert.equal(await todo('o'),null,'旧日记不排队');

  // 近期日记：已经整理过的话（上面那篇的第一段）直接挂上；新加一段整理失败，原来那段照旧在。
  const today=beijingDay(Date.now()),recent=item('n',today,diary(block('c'.repeat(8),'07:00',one)));
  await post({items:[recent]});
  assert.equal(calls.length,2,'整理过的话不再花钱');
  assert.deepEqual(await voicesOf('n'),[keys[0]]);
  state.reply=()=>answer('这不是 JSON');
  await post({items:[item('n',today,diary(block('c'.repeat(8),'07:00',one),block('d'.repeat(8),'09:00',said('桥上'))),recent.fingerprint)]});
  assert.equal(calls.length,3,'新加的那段问了一次，没成');
  assert.deepEqual(await voicesOf('n'),[keys[0]],'原来那段的整理版还在');
});

test('一篇两段、第一段一直整理不成：第二段照样整理；每段最多试 5 次，重新导入不清零；写回不碰新排的那笔',async t=>{
  const {db,env,calls,state,get,post,todo,tries}=await site(t),today=beijingDay(Date.now());
  const bad=said('河边'),good=said('树下'),[badKey,goodKey]=[voiceKey(bad),voiceKey(good)];
  state.reply=request=>request.input[1].content.includes('河边')?answer('这不是 JSON'):answer(sections);
  const first=item('q',today,diary(block('a'.repeat(8),'07:00',bad),block('b'.repeat(8),'08:00',good)));
  await post({items:[first]});
  assert.equal(calls.length,1);
  assert.equal(await tries(badKey),1);
  const more=await runVoiceQueue(db,env);
  assert.deepEqual([more.ok,calls.length],[true,2],'第二段接着就整理了');
  assert.deepEqual(Object.keys((await get('diaries/texts?ids=q')).items[0].voices),[goodKey]);

  // 重新导入同一篇（加了一条碎碎念）：第一段试过的次数不清零，也不提前重试。
  await post({items:[item('q',today,first.body+'\n**11:00**\n\n- 又一条。\n',first.fingerprint)]});
  assert.deepEqual([calls.length,await tries(badKey)],[2,1]);
  assert.deepEqual(Object.keys((await get('diaries/texts?ids=q')).items[0].voices),[goodKey]);

  for(let round=2;round<=5;round++) {
    const now=Date.parse((await todo('q')).created_at)+1000;
    assert.equal(await runVoiceQueue(db,env,now-2000),null,'没到时候不试');
    let requeued=null;
    // 第 5 次问到一半，同步口又把这篇排了一次：试完写回时不能删掉新排的那笔。
    if(round===5)state.reply=async()=>{
      requeued=new Date(now+5000).toISOString();
      await db.prepare("UPDATE matrix_audit SET created_at=? WHERE id='diary-voice-todo:d:q'").bind(requeued).run();
      return answer('这不是 JSON');
    };
    const done=await runVoiceQueue(db,env,now);
    assert.deepEqual([done.ok,done.tries,done.code],[false,round,'REVIEW_AI_FAILED']);
    if(round===5)assert.equal((await todo('q')).created_at,requeued,'新排的那笔还在');
  }
  assert.equal(calls.length,6,'第一段 5 次，第二段 1 次');
  const last=await runVoiceQueue(db,env,Date.parse((await todo('q')).created_at)+1000);
  assert.deepEqual([last.ok,calls.length,await todo('q')],[true,6,null],'试满 5 次就算了，不领第 6 次');
  assert.deepEqual(Object.keys((await get('diaries/texts?ids=q')).items[0].voices),[goodKey]);
});

test('第 5 次领取后被掐断：过了占用时间也不领第 6 次，跳过这段接着整理下一段',async t=>{
  const {db,calls,get,post,todo,tries}=await site(t),today=beijingDay(Date.now());
  const stuck=said('雨里'),next=said('窗前'),id='diary-voice-try:'+voiceKey(stuck);
  await db.prepare('INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)').bind(id,'diary-voice',
    'diary-voice.try',id,JSON.stringify({tries:5,next:new Date(Date.now()-180000).toISOString()}),new Date().toISOString()).run();
  await post({items:[item('s',today,diary(block('a'.repeat(8),'07:00',stuck),block('b'.repeat(8),'08:00',next)))]});
  assert.equal(calls.length,1,'只问了第二段');
  assert.match(calls[0].input[1].content,/窗前/);
  assert.equal(await tries(voiceKey(stuck)),5,'没有第 6 次');
  assert.equal(await todo('s'),null,'第一段试满了，这篇不再排队');
  assert.deepEqual(Object.keys((await get('diaries/texts?ids=s')).items[0].voices),[voiceKey(next)]);
});

test('自动整理每天最多问 10 次：失败、补整理都算；手动补整理每一步只问一次，回完不在后台多问',async t=>{
  const {calls,state,post,todo,autoToday}=await site(t);
  state.reply=()=>answer('这不是 JSON');
  const date=beijingDay(Date.now()-30*86400000);
  const blocks=Array.from({length:11},(_,i)=>block('f'+String(i).padStart(7,'0'),'07:'+String(10+i),said('第'+(i+1)+'段话')));
  await post({items:[item('p',date,diary(...blocks))]});
  assert.equal((await post({action:'voice-backfill'})).queued,1);
  assert.equal(calls.length,0,'排队这一步不问 AI，回完也不在后台顺手整理');
  const codes=[];
  for(let step=0;step<11;step++)codes.push((await post({action:'voice-step'})).done.code);
  assert.deepEqual(codes,[...Array(10).fill('REVIEW_AI_FAILED'),'VOICE_DAILY_LIMIT']);
  assert.equal(calls.length,10,'每一步只问一次，第 11 步没问');
  assert.equal(await autoToday(),10);
  const waiting=await todo('p');
  assert.ok(Date.parse(waiting.created_at)>Date.now()+3600000||new Date(Date.now()+8*3600000).getUTCHours()>=23,'到线就等北京时间明天');
});

test('给主人留次数：今天已用 29 次（上限 30），后台不问、这次不算；主人自己还能用最后一次',async t=>{
  const {db,env,calls,post,todo,tries,autoToday,used}=await site(t),today=beijingDay(Date.now()),text=said('街角');
  await used(29);
  await post({items:[item('r',today,diary(block('a'.repeat(8),'07:00',text)))]});
  assert.equal(calls.length,0,'后台没问');
  assert.ok(Date.parse((await todo('r')).created_at)>Date.now(),'明天再来');
  assert.deepEqual([await tries(voiceKey(text)),await autoToday()],[0,0],'这段不算试过，今天自动整理的次数也还回去了');
  const mine=await runReviewAi(db,env.DAILY_NOTES_OWNER_ID,env,'todo',{},async()=>({text:'好',input_tokens:1,output_tokens:1}));
  assert.equal(mine.text,'好','主人自己还能用最后一次');
  await assert.rejects(runReviewAi(db,env.DAILY_NOTES_OWNER_ID,env,'todo',{},async()=>({text:'好'})),error=>error.code==='REVIEW_AI_LIMIT');

  // 抢在主人后面撞上总上限（后台查的时候还有，真问时已经用完）：这次没真问，段和次数都不算，明天再来。
  const later=Date.now()+2*86400000,done=await runVoiceQueue(db,env,later);
  assert.deepEqual([done.ok,done.code,calls.length,await tries(voiceKey(text))],[false,'REVIEW_AI_LIMIT',0,0]);
  assert.ok(Date.parse((await todo('r')).created_at)>later);
});

test('几个请求一起来：同一时间只问一次 AI，另一个这次让开、不扣次数',async t=>{
  const {db,env,calls,state,post,autoToday}=await site(t),date=beijingDay(Date.now()-30*86400000);
  await post({items:[item('u',date,diary(block('a'.repeat(8),'07:00',said('门口')))),item('v',date,diary(block('b'.repeat(8),'08:00',said('楼下'))))]});
  assert.equal((await post({action:'voice-backfill'})).queued,2);
  let entered,release;
  const inside=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  state.reply=async()=>{entered();await gate;return answer(sections);};
  const first=runVoiceQueue(db,env);
  await inside;
  const second=await runVoiceQueue(db,env);
  assert.deepEqual([second.ok,second.code],[false,'VOICE_BUSY']);
  release();
  assert.equal((await first).ok,true);
  assert.deepEqual([calls.length,await autoToday()],[1,1],'让开的那次不问、不扣');
  assert.equal((await runVoiceQueue(db,env,Date.now()+61000)).ok,true,'过一分钟接着整理');
  assert.equal(calls.length,2);
});

test('目录版本号升到 2：手机拿着旧版网站给的版本号来问，整份重取目录',async t=>{
  const {get,post}=await site(t),today=beijingDay(Date.now());
  await post({items:[item('w',today,diary(block('a'.repeat(8),'07:00',said('窗外'))))]});
  const catalog=await get('diaries/catalog');
  assert.match(catalog.version,/\.2r?\.$/);
  const old=catalog.version.replace(/\.2(r?\.)$/,'.1$1');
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
