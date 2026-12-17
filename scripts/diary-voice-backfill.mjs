// 补整理旧日记里的每日录音（2026-12-17 备好，没有跑过；要跑先问站长）。
//
// 平时不用它：新进来的日记录音会自己整理。它只管上线以前就有的那些「🎙 录音」段。
// 用法：node scripts/diary-voice-backfill.mjs --token-file <归档同步密钥文件> [--origin https://haoduoyu.xyz] --go
// 不带 --go 只打印这段说明，什么也不动。带了 --go：先把所有公开的、带「🎙」录音段的日记排上队，
// 再一段一段整理（每段问一次 AI，一次一段，隔一秒半），打印进度。只打印数字，不打印日记内容。
//
// 估算（2026-12-15 冻结包，2334 篇）：带录音段的日记 23 篇，够长要整理的录音段 40 段，合计约 6.7 万字。
// 用 gpt-6-luna（输入 0.10、输出 0.50 美元/百万 token）约 0.03 美元；换成 gpt-4o-mini 也不到 0.05 美元。
// 自动整理每天最多问 10 次 AI（失败、补整理都算），当天 AI 总用量到「每日上限减 5」（默认 25）也停，留给主人。
// 所以 40 段大约要 4 天：到线它就停，第二天再跑一次接着整理，整理过的不会再花钱；
// 不再跑也行，排上队的会在之后打开日记时一段一段自己整理完。同一段话最多试 5 次，试满了照旧显示原文。
import {readFile} from 'node:fs/promises';

const args=process.argv.slice(2);
const option=name=>{const at=args.indexOf(name);return at>=0?args[at+1]:undefined;};
const origin=(option('--origin')||'https://haoduoyu.xyz').replace(/\/+$/,'');
const tokenFile=option('--token-file');
if(!args.includes('--go')||!tokenFile) {
  console.log((await readFile(new URL(import.meta.url),'utf8')).split('\n').filter(line=>line.startsWith('//')).join('\n'));
  process.exit(args.includes('--go')?2:0);
}
const token=(await readFile(tokenFile,'utf8')).trim();

async function call(action) {
  const response=await fetch(origin+'/api/v1/drive-archive/sync/v2',{method:'POST',signal:AbortSignal.timeout(120000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json','X-Archive-Audio-Version':'2'},body:JSON.stringify({action})});
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw new Error(`${action} 没成：HTTP ${response.status} ${data?.error?.code||''}`);
  return data.data;
}

const {queued}=await call('voice-backfill');
console.log(`排上队的日记：${queued} 篇`);
for(let step=1;step<=200;step++) {
  const {done,left}=await call('voice-step');
  if(!done) {
    console.log(left?`现在没有到时候的了，还有 ${left} 笔在等重试，之后会自己接着整理`:'都整理完了');
    break;
  }
  console.log(`第 ${step} 步：${done.ok?'成了':'没成（'+done.code+'）'}，还剩 ${left} 笔`);
  if(!done.ok&&(done.code==='REVIEW_AI_LIMIT'||done.code==='VOICE_DAILY_LIMIT')) {
    console.log('今天给自动整理的 AI 次数用完了（每天最多 10 次，还要给主人留 5 次）。明天再跑一次接着整理。');
    break;
  }
  if(!left)break;
  // 别的请求刚好在后台整理（同一时间只问一次）：等一分钟再来。
  await new Promise(resolve=>setTimeout(resolve,done.code==='VOICE_BUSY'?60000:1500));
}
