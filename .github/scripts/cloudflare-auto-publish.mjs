// 合并即上线（Claude，2026-12-07，站长确认）：从全绿 PR 合并进 main 的提交立刻发布到 haoduoyu-prod。
// 和手动发布用同一个发布器：读当前线上版本、上传、核对绑定与设置不变、100% 切换、再读回确认。
// 换掉的只有「逐个登记提交」这一步；数据库迁移或 Worker 配置有变化时一律不自动发，仍走手动发布。
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFile,appendFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {activeProduction,diagnoseExistingWorker,publishExistingWorker} from './cloudflare-publish.mjs';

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

// 361 版，#604 / Actions 52649441025。上传成功后第一次读新版本返回 404。
// 这份回执仅供紧随 #604 的恢复 PR 使用，不接受通过环境变量指定其他版本。
export const receipt361=Object.freeze({
  base:'fbb8513efea9238b24f7a977c2b7d14a32c764ed',
  commit:'39b32f3fab8a4a62e497982ad0912255a35778a8',
  current:'cda135b9-590f-4b63-b252-57352a6b9dc9',
  uploaded:'9bb60631-8609-4ab6-a0ee-35a7b58035a9',
  digest:'db8d6dd10bd229012b1ab24da260f0aa9bdaaedbb9a8027aef37792e294221bf',
  bytes:10454927
});

export async function confirm361({target,live,parent,files,bytes,digest},inspect=diagnoseExistingWorker) {
  const pin=receipt361;
  if(parent!==pin.commit||live.commit!==pin.base||live.versionId!==pin.current||live.latest!==pin.uploaded||
    files.length!==2||!files.includes('.github/scripts/cloudflare-auto-publish.mjs')||!files.includes('tests/cloudflare-auto-release.test.mjs'))
    throw new Error('The production state or recovery change does not match the #604 receipt.');
  if(bytes!==pin.bytes||digest!==pin.digest)
    throw new Error('Worker bytes do not match the #604 upload.');
  const report=await inspect({...target,expectedCurrentVersion:pin.current,sourceReferenceVersion:pin.uploaded,expectedSourceCommit:pin.commit});
  if(report.status!=='diagnosed'||report.code!=='CANDIDATE_VERIFIED'||report.current?.active_version_id!==pin.current||
    report.current?.latest_version_id!==pin.uploaded||report.candidate?.version_id!==pin.uploaded||report.candidate?.commit!==pin.commit)
    throw new Error('Could not verify the uploaded #604 version: '+report.code);
  return {expectedCurrentVersion:pin.current,uploadedVersionId:pin.uploaded,targetCommit:pin.commit,
    expectedWorkerSha256:pin.digest,expectedWorkerBytes:pin.bytes};
}

async function main(env=process.env) {
  checkContext(env);
  const target={accountId:env.CLOUDFLARE_ACCOUNT_ID,workerName:env.CLOUDFLARE_WORKER_NAME,token:env.CLOUDFLARE_API_TOKEN};
  const live=await activeProduction(target);
  const git=(...args)=>execFileSync('git',args,{cwd:'source',encoding:'utf8'}).trim();
  const parent=git('rev-parse',env.TARGET_COMMIT+'^1');
  const recovery=parent===receipt361.commit&&git('diff','--name-only',parent,env.TARGET_COMMIT).split('\n');
  if(live.latest!==live.versionId&&!(recovery&&live.latest===receipt361.uploaded&&live.versionId===receipt361.current))
    throw new Error('An uploaded version is waiting outside this run; finish or reconcile it by hand first.');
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
  if(recovery) {
    if(live.commit===receipt361.commit&&live.versionId===receipt361.uploaded&&live.latest===live.versionId) {
      console.log(JSON.stringify({status:'skipped',code:'ALREADY_LIVE'}));return;
    }
    const verified=await confirm361({target,live,parent,files:recovery,bytes:workerBytes.length,
      digest:createHash('sha256').update(workerBytes).digest('hex')});
    // 只使用发布器原有的已上传版本核对和切换流程。此分支不上传，不设置密钥。
    const result=await publishExistingWorker({...target,workerBytes,...verified});
    console.log(JSON.stringify(result));
    if(result.status!=='deployed')process.exitCode=1;
    return;
  }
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
