import {privateDiary} from './private-diary.mjs';
// 2026-12-17 以前月份的录音并进日记：得到大脑的语音速记（归档里 01-语音速记）挂到日记那天，列表上那天标一个小话筒。
// 写进日记正文的（新格式「🎙 录音」段抄原文、旧格式「## 录音」抄整理稿）认出来，原声挂那段旁边；没写的单独一段显示原文或整理版。
// 全是编的内容。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {daySegments,diaryDay,diaryList} from '../web/pages/diary.mjs';
import {dayData} from '../web/diary-data.mjs';
import {archiveCard,canPlay,withAudio} from '../web/drive-recordings.mjs';
import {checkVoiceDays,forgetBook,hasVoiceDay,openVoiceDays,voiceDayList,withVoiceOnlyDays} from '../web/diary-book.mjs';
import {voiceKey,writtenVoice} from '../shared/diary-voice.mjs';

const date='2026-11-20',today='2026-12-17';
const say=(word,n)=>Array.from({length:n},(_,i)=>word+'第'+i+'句，').join('');
// 原文、得到大脑整理过的稿子（改了标点、去了口头语），都够长（两百个字以上），能算出整理版的编号。
const raw1=say('嗯早上去海边跑步',30),tidy1=say('早上去海边跑步。',30).replace(/，/g,'。');
const raw2=say('晚上读一本旧小说',30),raw3=say('下午和朋友在公园散步',30);
const audio=id=>[{name:'音频.mp3',url:`/api/v1/drive-archive/recordings/${id}/audio/11111111-1111-4111-9111-11111111111${id.length%10}`}];
function old(id,more={}) {
  const card=archiveCard({id,source:'dedao',category:'01-语音速记',date,title:'11月20日',duration_ms:60000,audio:audio(id),...more});
  return withAudio(card,{...card,id});
}
const segments=data=>daySegments({input:null,...data},false).flatMap(part=>part.segments);

test('写进日记的旧录音不再单列：抄原文的、抄整理稿的都认得出，原声挂在写着它的那段旁边，不堆在第一段',()=>{
  const fresh='**07:00**\n\n- 起床。\n\n## 得到大脑当天语音速记原文\n\n**🎙 录音 · 11月20日 08:30**\n\n- '+raw1+
    '\n\n**🎙 录音 · 11月20日 21:00**\n\n- '+raw2+'\n\n## 网站当天碎碎念汇总\n\n- 一条';
  const recordings=[old('first',{transcript:raw1,organized:tidy1}),old('second',{transcript:raw2,organized:null})];
  assert.ok(recordings.every(canPlay));
  const parts=segments({entries:[{id:'e',date,title:'',mark:'m1',body:fresh}],recordings});
  assert.deepEqual(parts.map(s=>[s.time,s.plays||[]]),[['07:00',[]],['08:30',[0]],['21:00',[1]],['',[]]]);
  assert.equal(parts.filter(s=>s.voice!==undefined).length,0,'没有单列的旧录音段');
  // 旧格式：「## 录音」下面抄的是得到大脑整理过的稿子，原文对不上，整理稿对得上。
  const older='今天在家。\n\n## 录音\n\n16:25\n\n- '+tidy1.slice(0,200)+'\n\n- '+tidy1.slice(200)+'\n\n## 碎碎念\n\n晚上早睡。';
  const kept=segments({entries:[{id:'e',date,title:'',mark:'m2',body:older}],recordings:[recordings[0]]});
  // 「## 录音」那行小标题自成一段，原声挂在下面写着它的 16:25 那段。
  assert.deepEqual(kept.map(s=>[s.time,s.plays||[]]),[['',[]],['',[]],['16:25',[0]],['',[]]]);
  // 改了几个字也认：一半以上的小块对得上就算写过了。
  const edited=older.replace(tidy1.slice(40,60),'改过的字');
  assert.deepEqual(segments({entries:[{id:'e',date,title:'',mark:'m3',body:edited}],recordings:[recordings[0]]}).map(s=>s.plays||[]),
    [[],[],[0],[]]);
});

// 独审 #419（908bc29）必改 1：两条短录音只有开头八个字一样，原来只取完整的八字块、并列取第一段，晚上那条也挂到了早上。
test('同一天两条短录音开头一样、结尾不同：各挂各的那段；正文只写了早上那条时，晚上那条单独列出，不硬挂',()=>{
  const morning='提醒我明天早上去买菜',evening='提醒我明天早上去医院';
  const voice=(time,text)=>'**🎙 录音 · 11月20日 '+time+'**\n\n- '+text+'\n';
  const recordings=[old('m',{transcript:morning,organized:null}),old('n',{transcript:evening,organized:null})];
  const both=segments({entries:[{id:'e',date,title:'',mark:'s1',body:voice('08:30',morning)+'\n'+voice('21:00',evening)}],recordings});
  assert.deepEqual(both.map(s=>[s.time,s.plays||[]]),[['08:30',[0]],['21:00',[1]]]);
  assert.equal(both.filter(s=>s.voice!==undefined).length,0,'两条都写过，不单列');
  const one=segments({entries:[{id:'e',date,title:'',mark:'s2',body:voice('08:30',morning)}],recordings});
  assert.deepEqual(one.map(s=>[s.time,s.plays||[],s.voice??null,s.blocks.map(b=>b.text).join('')]),
    [['08:30',[0],null,morning],['',[1],1,evening]]);
});

test('认写在哪一段：整段原样只在一段里才算那段；几段都原样写着、只有共同开头、两段写得一样多、散在几段凑的都不猜',()=>{
  const a='提醒我明天早上去买菜',b='提醒我明天早上去医院';
  assert.equal(writtenVoice([a],[b,a]),1);
  assert.equal(writtenVoice([a],['早上醒了。'+a,a+'。']),-1,'两段都原样写着');
  assert.equal(writtenVoice(['提醒我明天早上去'],[a,b]),-1,'只有共同开头');
  assert.equal(writtenVoice([b],[a]),-1,'只写了开头一样的另一条');
  assert.equal(writtenVoice(['好的'],['好的。']),-1,'不到八个字的不认');
  const long=raw3,edited=long.slice(0,60)+'改过几个字'+long.slice(70);
  assert.equal(writtenVoice([long],['开头一段。',edited]),1,'改过几个字的按小块认');
  assert.equal(writtenVoice([long],[edited,edited+'。']),-1,'两段写得一样多');
  // 散着写的要用不重复的句子（上面那段每句开头都一样，哪一段都能找到一大半小块）。
  const spread=['早上想换一条路线去上班','周末打算去看看海边的日落','要记得给阳台上那盆绿萝换盆','下个月开始每天早起半小时',
    '路过新开的旧书店进去转了转','突然很想学口琴','想把旧衣服整理出来捐掉','年底前读完那套历史书','和老同学约了下周爬山'];
  assert.equal(writtenVoice([spread.join('，')],[spread.slice(0,3).join('，'),spread.slice(3,6).join('，'),spread.slice(6).join('，')]),-1,
    '散在三段，哪段都不到一半');
  assert.equal(writtenVoice([null,tidy1],['开头',tidy1]),1,'原文没有时按整理稿认');
});

test('没写进日记的旧录音单独一段：显示原文（够长又存过整理版的显示整理版，原文折起来），只读，原声在这段头上',()=>{
  const body='**09:00**\n\n- 在家写字。';
  const summary={key:voiceKey(raw3),sections:[{title:'散步',points:['和朋友去公园']}]};
  const plain=old('plain',{transcript:raw3,organized:null});
  const parts=segments({entries:[{id:'e',date,title:'',mark:'m',body}],recordings:[plain]});
  assert.deepEqual(parts.map(s=>[s.time,s.plays||[]]),[['09:00',[]],['',[0]]]);
  const own=parts[1];
  assert.deepEqual([own.meta,own.edit,own.voice,own.blocks.map(b=>b.text)],[['录音 · 得到大脑'],'',0,[raw3]]);
  const html=diaryDay({date,today},{entries:[{id:'e',date,title:'',mark:'m',body}],recordings:[plain],warnings:[]});
  assert.match(html,/下午和朋友在公园散步第0句/);
  assert.match(html,/data-dj="play" data-index="0"/);
  // 存过整理版、编号对得上：显示小标题和要点，原文一个字不少折在「原文」里。
  const sum=diaryDay({date,today},{entries:[{id:'e',date,title:'',mark:'m',body}],recordings:[{...plain,voice_summary:summary}],warnings:[]});
  assert.match(sum,/<div class="dj-sum"><h4>散步<\/h4><ul><li>和朋友去公园<\/li><\/ul><\/div><details class="dj-orig"/);
  assert.match(sum,/<summary>录音原文<\/summary><div class="dj-orig-body"><p>下午和朋友在公园散步第0句/);
  // 原文改过（编号对不上）就不挂旧的整理版。
  const moved=diaryDay({date,today},{entries:[],recordings:[{...plain,transcript:raw3+'补一句',voice_summary:summary}],warnings:[]});
  assert.doesNotMatch(moved,/dj-sum/);
  assert.match(moved,/补一句/);
  assert.doesNotMatch(moved,/这天还没有日记/,'只有录音的那天也不说没有');
  // 只有整理稿、没有原文的那条，显示整理稿。一个字都没有的，只放原声。
  assert.deepEqual(segments({entries:[],recordings:[old('tidy',{transcript:null,organized:'只有整理稿。'})]})[0].blocks,[{text:'只有整理稿。'}]);
  const bare=segments({entries:[],recordings:[old('none',{transcript:null,organized:null})]});
  assert.deepEqual(bare.map(s=>[s.blocks,s.plays]),[[[],[0]]]);
});

test('正文还在路上时先不认，也不先单列；旧网站没给原文那一栏的，照旧把原声挂在时间对得上的那段或第一段',()=>{
  const item=old('wait',{transcript:raw3,organized:null});
  const waiting=segments({entries:[{id:'e',date,title:'',waiting:true}],recordings:[item]});
  assert.deepEqual(waiting.map(s=>[s.voice,s.plays||[]]),[[undefined,[]]]);
  const loaded=segments({entries:[{id:'e',date,title:'',mark:'m',body:'没写录音的一天。'}],recordings:[item]});
  assert.deepEqual(loaded.map(s=>[s.voice,s.plays||[]]),[[undefined,[]],[0,[0]]]);
  const missing=segments({entries:[{id:'e',date,title:'',body:'',missing:true}],recordings:[item]});
  assert.equal(missing.filter(s=>s.voice===0).length,1,'连不上网、正文没存过时也把录音的字给出来');
  const {transcript,organized,...legacy}=item;
  assert.deepEqual(segments({entries:[{id:'e',date,title:'',mark:'m',body:'没写录音的一天。'}],recordings:[legacy]}).map(s=>s.plays||[]),[[0]]);
});

test('列表：有录音的那天标题后面一个小话筒，没有的不标',()=>{
  const items=[{date,id:'',title:'海边',score:7,preview:'跑步',voice:true},{date:'2026-11-19',id:'',title:'在家',score:null,preview:'看书'}];
  const html=diaryList({today},{month:'2026-11',items,next:null,today:null});
  assert.equal(html.match(/class="dj-mic" role="img" aria-label="有录音"/g).length,1);
  assert.match(html,/海边<\/b><i class="dj-mic"[\s\S]*<em>7 分<\/em>/);
});

// 只有几个接口的假网站。没准备的地址直接报错，免得漏看多余的查询。
function serve(t,answers) {
  const before=globalThis.fetch,seen=[];
  t.after(async()=>{globalThis.fetch=before;await forgetBook();});
  globalThis.fetch=async url=>{
    const path=decodeURIComponent(String(url)).replace('/api/v1','');
    seen.push(path);
    const key=Object.keys(answers).find(name=>path===name||name.endsWith('?')&&path.startsWith(name));
    assert.ok(key,'没想到会请求 '+path);
    const value=answers[key];
    return value==null?Response.json({error:{code:'NOT_FOUND',message:'没有'}},{status:404}):Response.json({data:value});
  };
  return seen;
}

test('点开某天：语音速记连原文一起要；归档里网站自己的、没和网站那条对上的（随手记、改过日子的）不进这天的日记',async t=>{
  const row=(id,source)=>({id,source,category:'01-语音速记',date,title:'11月20日',audio:audio(id),transcript:raw3,organized:null});
  const seen=serve(t,{'/recordings?':{days:[]},
    ['/drive-archive/recordings?date='+date+'&category=01-语音速记&text=1&offset=0&limit=100']:{items:[row('dedao1','dedao'),row('site1','haoduoyu')],next:null}});
  const day=await dayData({date,today},new AbortController().signal);
  assert.deepEqual(day.recordings.map(item=>[item.id,item.transcript===raw3,canPlay(item)]),[['archive:dedao1',true,true]]);
  assert.deepEqual(day.warnings,[]);
  assert.equal(seen.length,2);
});

test('哪几天有录音：手机里存一份，10 分钟内不重问；旧网站没有这个接口时当没有；日记本清掉时一起清掉',async t=>{
  const answers={'/drive-archive/recordings/days':{days:[[date,2],['2026-12-01',1]]}};
  const seen=serve(t,answers);
  await openVoiceDays();
  assert.equal(hasVoiceDay(date),false);
  assert.equal(await checkVoiceDays(),true);
  assert.deepEqual([hasVoiceDay(date),hasVoiceDay('2026-11-21'),voiceDayList()],[true,false,[date,'2026-12-01']]);
  assert.equal(await checkVoiceDays(),false);
  assert.equal(seen.length,1,'10 分钟内只问一次');
  await forgetBook();
  assert.equal(hasVoiceDay(date),false);
  answers['/drive-archive/recordings/days']=null;
  assert.equal(await checkVoiceDays(),false,'旧网站答「没有」不报错');
  assert.deepEqual(voiceDayList(),[]);
  assert.equal(await checkVoiceDays(),false);
  assert.equal(seen.length,2,'答过「没有」也 10 分钟内不再问');
});

// 独审 #419 建议 2：超时、出错以前不记时间，翻一次月就再问一次；现在问成没问成都 10 分钟内不再问，没问到留着原来的标记。
test('哪几天有录音：没问到（出错）时留着原来的标记，10 分钟内不再问，过了 10 分钟再问；「全部」把只有录音的那天按日子排进去',async t=>{
  const before=globalThis.fetch,realNow=Date.now;let calls=0,fail=false,shift=0;
  t.after(async()=>{globalThis.fetch=before;Date.now=realNow;await forgetBook();});
  Date.now=()=>realNow()+shift;
  globalThis.fetch=async url=>{
    assert.equal(decodeURIComponent(String(url)).replace('/api/v1',''),'/drive-archive/recordings/days');
    calls++;
    return fail?Response.json({error:{code:'BUSY',message:'忙'}},{status:503}):Response.json({data:{days:[['2026-11-18',1],[date,1],[today,1]]}});
  };
  assert.equal(await checkVoiceDays(),true);
  fail=true;shift=600001;
  assert.equal(await checkVoiceDays(),false,'出错不报错');
  assert.deepEqual([calls,voiceDayList()],[2,['2026-11-18',date,today]],'没问到，原来的标记还在');
  shift+=300000;
  assert.equal(await checkVoiceDays(),false);
  assert.equal(calls,2,'出错后 10 分钟内不再问');
  shift+=300001;fail=false;
  await checkVoiceDays();
  assert.equal(calls,3,'过了 10 分钟再问');
  const rows=[{id:'b',date:'2026-11-21'},{id:'a',date},{id:'c',date:'2026-11-17'}];
  assert.deepEqual(withVoiceOnlyDays(rows,today).map(row=>[row.date,row.id,Boolean(row.voiceOnly)]),
    [['2026-11-21','b',false],[date,'a',false],['2026-11-18','',true],['2026-11-17','c',false]],'今天和已经有日记的那天不重复补');
});

const origin='https://synthetic.invalid';
async function archiveSite(t) {
  const {db}=await fixture(t),{id:owner}=await db.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const diary=await privateDiary(db);
  const env={...diary.bindings,DB:db,SITE_ORIGIN:origin,DRIVE_ARCHIVE_PRIVATE_READ:'1',RECORDING_LIBRARY:'1',
    DAILY_NOTES_OWNER_ID:owner,DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
  const get=async path=>{
    const response=await worker.fetch(diary.request(origin+'/api/v1/drive-archive/recordings'+path),env);
    return {status:response.status,data:(await response.json()).data};
  };
  const add=(id,day,{source='dedao',category='01-语音速记',visibility='public',transcript=null,organized=null}={})=>db.prepare(
    `INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,transcript,organized,drive_path,audio_json,visibility,fingerprint)
     VALUES(?,'recording',?,?,'仿真',?,?,?,?,'[]',?,?)`).bind(id,source,day,category,transcript,organized,
    (source==='dedao'?'得到大脑备份/':'好多鱼录音/')+category+'/'+id,visibility,'f'+id).run();
  const record=(id,day,mode,deleted=null)=>db.prepare(`INSERT INTO matrix_recordings(id,user_id,mode,source,business_day,status,deleted_at)
    VALUES(?,?,?,'web',?,'done',?)`).bind(id,owner,mode,day,deleted).run();
  return {db,env,get,add,record};
}

test('网站：哪几天有算日记的录音，只给日子和条数；课堂、撤下的、网站自己的随手记和删了的都不算',async t=>{
  const {env,get,add,record}=await archiveSite(t);
  await add('a1',date);
  await add('a2',date);
  await add('a3','2026-11-21',{category:'02-课堂录音'});
  await add('a4','2026-11-22',{visibility:'hidden'});
  await add('a5','2026-11-23',{source:'haoduoyu'});
  await add('a6',null);
  await record('11111111-1111-4111-9111-000000000001','2026-12-02','diary');
  await record('11111111-1111-4111-9111-000000000002','2026-12-03','note');
  await record('11111111-1111-4111-9111-000000000003','2026-12-04','diary',Date.now());
  await record('11111111-1111-4111-9111-000000000004',date,'diary');
  const {status,data}=await get('/days');
  assert.equal(status,200);
  assert.deepEqual(data,{days:[[date,3],['2026-12-02',1]]});
  delete env.RECORDING_LIBRARY;
  assert.deepEqual((await get('/days')).data.days,[[date,2]],'录音库关着时网站自己的不数');
  env.DRIVE_ARCHIVE_PRIVATE_READ='0';
  assert.equal((await get('/days')).status,404,'归档关着时一样答没有');
});

test('网站：按天要语音速记时连原文和整理稿一起给，存过整理版的带上；不按天要原文不给',async t=>{
  const {db,get,add}=await archiveSite(t);
  await add('a1',date,{transcript:raw3,organized:'整理稿'});
  await add('a2',date,{transcript:'太短不整理'});
  await add('a3','2026-11-21',{transcript:raw1});
  const key=voiceKey(raw3),sections=[{title:'散步',points:['和朋友去公园']}];
  await db.prepare("INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,'diary-voice','diary-voice.summary',?,?,?)")
    .bind('diary-voice:'+key,'diary-voice:'+key,JSON.stringify({v:1,sections,model:'仿真'}),new Date().toISOString()).run();
  const {data}=await get('?date='+date+'&category=01-语音速记&text=1');
  const items=Object.fromEntries(data.items.map(item=>[item.id,item]));
  assert.deepEqual([items.a1.transcript,items.a1.organized,items.a1.voice_summary],[raw3,'整理稿',{key,sections}]);
  assert.deepEqual([items.a2.transcript,Object.hasOwn(items.a2,'voice_summary')],['太短不整理',false]);
  const plain=(await get('?date='+date+'&category=01-语音速记')).data.items;
  assert.ok(plain.every(item=>!Object.hasOwn(item,'transcript')&&!Object.hasOwn(item,'organized')),'不带 text=1 照旧不给原文');
  for(const path of ['?text=1','?year=2026&text=1','?date='+date+'&text=2'])assert.equal((await get(path)).status,400,path);
});

test('补整理：得到大脑旧语音速记里没写进日记正文、又够长的才排队，整理一次存下，日记页按原文编号带上；写过的不花钱',async t=>{
  const {db}=await fixture(t),token=randomBytes(32).toString('hex'),calls=[],pending=[];
  const sections=[{title:'散步',points:['和朋友去公园']}];
  const diary=await privateDiary(db);
  const env={...diary.bindings,DB:db,SITE_ORIGIN:origin,DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token,
    OPENAI_API_KEY:'synthetic-transcription-key',
    REVIEW_AI_FETCH:async(_url,init)=>{calls.push(JSON.parse(init.body));return Response.json({status:'completed',usage:{input_tokens:9,output_tokens:9},
      output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({sections})}]}]});}};
  const send=async(path,init)=>{
    const response=await worker.fetch(diary.request(origin+'/api/v1/drive-archive/'+path,init),env,{waitUntil:promise=>pending.push(promise)});
    await Promise.all(pending.splice(0));
    return (await response.json()).data;
  };
  const post=body=>send('sync/v2',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',
    'X-Archive-Audio-Version':'2'},body:JSON.stringify(body)});
  const add=(id,kind,more)=>db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,category,body,transcript,organized,drive_path,audio_json,fingerprint)
    VALUES(?,?,?,?,'仿真',?,?,?,?,?,'[]',?)`).bind(id,kind,more.source??'dedao',date,more.category??null,more.body??null,more.transcript??null,
    more.organized??null,'仿真/'+id,'f'+id).run();
  await add('d1','diary',{source:'obsidian',body:'今天在家。\n\n## 录音\n\n16:25\n\n- '+tidy1});
  await add('a1','recording',{category:'01-语音速记',transcript:raw1,organized:tidy1});
  await add('a2','recording',{category:'01-语音速记',transcript:raw3});
  await add('a3','recording',{category:'01-语音速记',transcript:'太短不整理'});
  await add('a4','recording',{category:'02-课堂录音',transcript:raw2});
  assert.equal((await post({action:'voice-backfill'})).queued,1);
  const todos=(await db.prepare("SELECT id FROM matrix_audit WHERE id LIKE 'diary-voice-todo:%' ORDER BY id").all()).results.map(row=>row.id);
  assert.deepEqual(todos,['diary-voice-todo:a:a2']);
  const step=await post({action:'voice-step'});
  assert.deepEqual([step.done.source,step.done.ok,step.left],['a:a2',true,0]);
  assert.equal(calls.length,1);
  assert.match(calls[0].input[1].content,/^转写：\n下午和朋友在公园散步第0句/);
  const day=(await send('recordings?date='+date+'&category=01-语音速记&text=1')).items;
  assert.deepEqual(day.find(row=>row.id==='a2').voice_summary,{key:voiceKey(raw3),sections});
  assert.equal(day.find(row=>row.id==='a1').voice_summary,undefined);
  // 再排一次：整理过的直接出队，不再问 AI。
  assert.equal((await post({action:'voice-backfill'})).queued,1);
  assert.equal((await post({action:'voice-step'})).left,0);
  assert.equal(calls.length,1);
});
