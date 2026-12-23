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
