// Synthetic, process-local D1 and real shipped Worker; no production credentials or external network.
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {beijingDay,shift} from '../src/lib/time.mjs';
import {voiceKey} from '../shared/diary-voice.mjs';

let app,env;
const server=createServer(async (incoming,outgoing)=>{
  try {
    const chunks=[];
    for await (const chunk of incoming)chunks.push(chunk);
    const body=Buffer.concat(chunks);
    const response=await worker.fetch(new Request(env.SITE_ORIGIN+incoming.url,{method:incoming.method,
      headers:incoming.headers,...(body.length?{body}:{})}),env);
    outgoing.writeHead(response.status,Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch(error) {
    outgoing.writeHead(500,{'Content-Type':'text/plain'});
    outgoing.end(String(error));
  }
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port,today=beijingDay(Date.now()),historical=shift(today,-1);
app=await fixture(null,{origin});
const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
env={DB:app.db,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,DAILY_NOTES_OWNER_ID:owner,
  MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',RECORDING_LIBRARY:'1',DIARY_PAGE:'1',DRIVE_ARCHIVE_PRIVATE_READ:'1',
  DRIVE_ARCHIVE_SYNC_TOKEN:randomBytes(32).toString('hex')};
if(process.argv.includes('--lecture'))env.RECORDING_AUDIO=app.db;
const original='全人工合成的日记原文。'+'这是足够长的合成语音转写，以便检验总结和原文的分区。'.repeat(24);
const diary='# 仿真日记\n\n## 得到大脑当天语音速记原文\n\n**🎙 录音 · 07:50**\n\n'+original+
  '\n\n## 网站当天碎碎念汇总\n\n**10:00**\n\n- 合成碎碎念一条。';
const organized=JSON.stringify({v:1,voices:{[voiceKey(original)]:[{title:'合成录音总结',points:['合成要点一','合成要点二']}]}});
await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,body,organized,drive_path,audio_json,visibility,fingerprint)
  VALUES('synthetic-heart-original','diary','obsidian',?,?,?,?,'Obsidian知识库/日记/synthetic.md','[]','public',?)`)
  .bind(today,today+' 合成记录',diary,organized,'a'.repeat(64)).run();
// 只给时光回顾走查预置日期。用独立日历运算，避免把产品的选日逻辑复制到测试中。
if(process.argv.includes('--revisit')) {
  const dates=[shift(today,-7)];
  const earlierMonth=shift(today.slice(0,8)+'01',-1).slice(0,7)+today.slice(7);
  if(shift(earlierMonth,0)===earlierMonth)dates.push(earlierMonth);
  for(let back=1;back<=12;back++){
    const prior=(Number(today.slice(0,4))-back)+today.slice(4);
    if(shift(prior,0)===prior)dates.push(prior);
  }
  for(const [index,date] of dates.entries()){
    const title=['初冬散步','读到深夜','一页旧书','沿河而行'][index%4];
    const body='我在湖边散步，路上看见一群白鹭。回来泡了杯热茶，读完了搁在窗边的那本书。';
    await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,body,drive_path,audio_json,visibility,fingerprint)
      VALUES(?,'diary','obsidian',?,?,?,?,'[]','public',?)`)
      .bind('revisit-'+date,date,title,body,'synthetic/'+date+'.md',String(index+1).padStart(64,'0')).run();
  }
}
if(process.argv.includes('--calendar')) {
  env.AI_KEYS_ENCRYPTION_SECRET=randomBytes(32).toString('hex');
  for(const [index,score] of [9,7,5,8,6,3,10,9,6,8,4,6,10,5,7,8,9,4,7,6,10,8,5,4,7].entries()){
    const date='2025-09-'+String(index+1).padStart(2,'0'), time=date+'T12:00:00Z';
    await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,body,drive_path,audio_json,visibility,fingerprint)
      VALUES(?, 'diary','obsidian',?,?,?,?,'[]','public',?)`)
      .bind('test-'+date,date,'九月漫步','仿真日记，湖边有风。\n\n来源：旅行笔记。\n\n---\n来源：得到 note_id 123456、789012；网站碎碎念 '+date,'synthetic/'+date+'.md',randomBytes(32).toString('hex')).run();
    await app.db.prepare('INSERT INTO matrix_daily_scores(user_id,date,score,version,created_at,updated_at) VALUES(?,?,?,1,?,?)')
      .bind(owner,date,score,time,time).run();
  }
}
if(process.argv.includes('--diary-list')) {
  const entries=[
    ['2024-12-31','旧岁新笺','写好今年最后一页。',8],
    ['2025-01-01','新年初晴','窗外天色正好。',9],
    ['2025-09-30','桂花满巷','今天是2025年9月30日，星期二，现在是上午八点半。我给今天打八分。巷口的桂花开了，花香一路跟着我走到车站。',8],
    ['2025-09-29','山间晨风','走到山顶，天边的云刚好散开。',7],
    ['2025-09-28','周日小聚','和老朋友在街角的茶馆坐了一个下午。',9],
    [historical,'微雨散步','今天是'+historical+'。现在是晚上九点，我给今天打七分。雨刚停，我沿着老街一路走回家。',7],
    [shift(today,-2),'冬日来信','收到一封手写的信，拆信的时候忽然想起了那年一起旅行的夏天。',9],
    [shift(today,-3),'围炉煮茶','屋外刮着风，和朋友围坐喝茶，聊到很晚。',8],
    [shift(today,-4),'拾起画笔','翻出搁了很久的素描本，画完窗边的那盆花。',7]
  ];
  for(const [date,title,body,score] of entries) {
    await app.db.prepare(`INSERT INTO matrix_drive_archive(id,kind,source,date,title,score,body,drive_path,audio_json,visibility,fingerprint)
      VALUES(?, 'diary','obsidian',?,?,?,?,?,'[]','public',?)`)
      .bind('list-'+date,date,title,score,body,'synthetic/list-'+date+'.md',randomBytes(32).toString('hex')).run();
  }
}
// 云端字幕：合成钥匙，假的 OpenAI 只回固定的话。真正的应答由页面里的另一头给（browser-cloud-captions.mjs）。
if(process.argv.includes('--captions'))Object.assign(env,{OPENAI_API_KEY:'sk-synthetic-'+'x'.repeat(30),AI_KEYS_ENCRYPTION_SECRET:randomBytes(32).toString('hex'),
  SPEECH_FETCH:async url=>url.endsWith('/client_secrets')?Response.json({value:'ek_synthetic_'+'y'.repeat(20)}):new Response('v=0 synthetic',{status:201})});
console.log(JSON.stringify({origin,today,historical}));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{
  server.closeAllConnections();
  server.close();
  await app.mf.dispose();
  process.exit(0);
});
