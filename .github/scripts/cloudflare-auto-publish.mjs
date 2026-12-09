// 合并即上线（Claude，2026-12-07，站长确认）：从全绿 PR 合并进 main 的提交立刻发布到 haoduoyu-prod。
// 和手动发布用同一个发布器：读当前线上版本、上传、核对绑定与设置不变、100% 切换、再读回确认。
// 换掉的只有「逐个登记提交」这一步；数据库迁移或 Worker 配置有变化时一律不自动发，仍走手动发布。
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFile,appendFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {activeProduction,publishExistingWorker} from './cloudflare-publish.mjs';

export const REPOSITORY='haohaoyu-AI/haoduoyu-web';
// Paths whose change needs a person: schema migrations and Worker bindings/configuration.
export const MANUAL_ONLY=[/^drizzle\//,/^wrangler\.(toml|jsonc?)$/,/^migrations\//];

export function manualOnlyChanges(files) {return files.filter(file=>MANUAL_ONLY.some(pattern=>pattern.test(file)));}

export function checkContext(env) {
  if(env.GITHUB_REPOSITORY!==REPOSITORY)throw new Error('Auto release only runs in '+REPOSITORY);
  if(env.GITHUB_EVENT_NAME!=='push'||env.GITHUB_REF!=='refs/heads/main')
    throw new Error('Auto release only runs for a push to main');
  if(!/^[0-9a-f]{40}$/.test(env.TARGET_COMMIT||''))throw new Error('Invalid target commit');
}

async function main(env=process.env) {
  checkContext(env);
  const target={accountId:env.CLOUDFLARE_ACCOUNT_ID,workerName:env.CLOUDFLARE_WORKER_NAME,token:env.CLOUDFLARE_API_TOKEN};
  const live=await activeProduction(target);
  if(live.latest!==live.versionId)throw new Error('An uploaded version is waiting outside this run; finish or reconcile it by hand first.');
  const git=(...args)=>execFileSync('git',args,{cwd:'source',encoding:'utf8'}).trim();
  // Only move forward along main: the live commit must be an ancestor of the target.
  if(live.commit){
    if(live.commit===env.TARGET_COMMIT){console.log(JSON.stringify({status:'skipped',code:'ALREADY_LIVE'}));return;}
    try{git('merge-base','--is-ancestor',live.commit,env.TARGET_COMMIT);}
    catch{throw new Error('Live commit '+live.commit+' is not behind '+env.TARGET_COMMIT+'; release by hand.');}
    const manual=manualOnlyChanges(git('diff','--name-only',live.commit,env.TARGET_COMMIT).split('\n').filter(Boolean));
    if(manual.length){
      console.log(JSON.stringify({status:'skipped',code:'MANUAL_RELEASE_REQUIRED',files:manual}));
      if(env.GITHUB_STEP_SUMMARY)await appendFile(env.GITHUB_STEP_SUMMARY,'未自动上线：这些改动要人工发布\n\n'+manual.map(f=>'- '+f).join('\n')+'\n');
      return;
    }
  }else throw new Error('The live version carries no commit annotation; release by hand once to set a baseline.');
  const workerBytes=await readFile('source/dist/server/index.js');
  let expectedCurrentVersion=live.versionId;
  if(env.AI_KEYS_ENCRYPTION_SECRET&&!live.hasEncryptionSecret) {
    const current=await activeProduction(target);
    if(current.versionId!==live.versionId||current.latest!==live.versionId)throw new Error('Production changed before secret setup.');
    // Wrangler deploys a version when adding a secret. Use that version as the publish baseline.
    execFileSync(env.WRANGLER_BIN,['secret','put','AI_KEYS_ENCRYPTION_SECRET','--name',target.workerName],{
      cwd:env.RUNNER_TEMP,input:env.AI_KEYS_ENCRYPTION_SECRET,stdio:['pipe','ignore','ignore'],
      env:{PATH:env.PATH,HOME:env.HOME,CLOUDFLARE_API_TOKEN:target.token,CLOUDFLARE_ACCOUNT_ID:target.accountId,
        CI:'true',WRANGLER_SEND_METRICS:'false'}});
    const configured=await activeProduction(target);
    if(!configured.hasEncryptionSecret||configured.versionId!==configured.latest)throw new Error('Worker secret setup could not be verified.');
    expectedCurrentVersion=configured.versionId;
  }
  const report=await publishExistingWorker({...target,expectedCurrentVersion,workerBytes,
    expectedWorkerSha256:createHash('sha256').update(workerBytes).digest('hex'),expectedWorkerBytes:workerBytes.length,
    targetCommit:env.TARGET_COMMIT});
  console.log(JSON.stringify(report));
  if(env.GITHUB_STEP_SUMMARY)await appendFile(env.GITHUB_STEP_SUMMARY,
    (report.status==='deployed'?'已上线 ':'上线未完成 ')+env.TARGET_COMMIT.slice(0,7)+'：'+report.status+' / '+report.code+'\n');
  if(report.status!=='deployed')process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
