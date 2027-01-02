import {flushReads} from './read-meter.mjs';
import {pageRevision} from './page-revision.mjs';
import {readingSite} from '../reading/site.mjs';
import {recordingWork} from './mcp-recordings.mjs';
import {recordingCapabilities,recordingPath,recordingTools} from './mcp-recording-tools.mjs';
import {addBody,withdrawBody,bodyEnabled,bodyTool} from './diary-body.mjs';
import {transfers,transferEnabled,transferFor} from './mcp-transfer-tools.mjs';
import {diaryTransfer,downloadDiaryAudio} from './mcp-transfer.mjs';
import {weekly,monthly,yearly,recordingDate,timepostState} from './diary-weekly.mjs';
import {enqueueDiary,dispatchDiary} from './diary-delivery.mjs';
import {driveBinding,museGrant} from './muse.mjs';
import {museWeek} from './muse-week.mjs';
import {diaryDays} from './mcp-diary.mjs';
import {addDiary} from './muse-diary.mjs';
import {handleAiKeys} from './ai-keys.mjs';
import {handleAiProviders} from './ai-providers.mjs';
import {handleSpeechCaptions} from './speech-captions.mjs';
import {readArticleReconciliation} from './article-reconciliation.mjs';
import {MCP_PATHS,handleMcp,internalDispatch} from './mcp.mjs';
import { randomUUID,randomBytes } from 'node:crypto';
import { hashPassword,verifyPassword } from '../shared/auth.mjs';
import { createRecords } from './records.mjs';
import { ensureControl,storeFor,mutate,consistentRead,revision,statement } from './storage.mjs';
import { fail,digest,csrfFor,now,originFor,bodyFor,authenticate,requireAdmin,requireOrigin,requireCsrf,equalSecret,sessionCookie,throttleLogin,recordLoginFailure,stable,SESSION_MS } from './security.mjs';
import { assets } from './assets.generated.mjs';
import {handleDiaryReplay} from './diary-replay.mjs';
import { backupStream } from './backup.mjs';
import { matchesIfNoneMatch } from './lib/http.mjs';
import { overviewCache } from './overview-cache.mjs';
import { requestTrace,traceRoute,withRequestId,logServerFailure } from './lib/request-trace.mjs';
import {loginRetryAfter} from './lib/login-backoff.mjs';
import {handleTodos} from './todos.mjs';
import {desktopSyncPrefix,handleDesktopTodos} from './desktop-todo-sync.mjs';
import {handleTodoCarry} from './todo-carry.mjs';
import {handleTodoParse} from './todo-parse.mjs';
import {handleNoteSuggest,handleTodoCommand} from './todo-assist.mjs';
import {handleUnscheduledTodos} from './unscheduled-todos.mjs';
import {handleTodoTemplates} from './todo-templates.mjs';
import {handleTodoPreferences} from './todo-preferences.mjs';
import {publicBusinessAccess,publicArticle,requirePublicAccount,publicBusinessResult} from './public-business.mjs';
import {requireBusinessCsrf} from './business-access.mjs';
import {deletePublicBusiness} from './public-business-delete.mjs';
import {publicBusinessDocs} from './public-business-docs.mjs';
import {handleNotionSnapshot} from './notion-snapshot.mjs';
import {handleDailyNotes,dailyNotesOwner} from './daily-notes.mjs';
import {memosOwner} from './memos-validation.mjs';
import {handleDailyScores} from './daily-scores.mjs';
import {internalRequests,privateDiaryPath} from './lib/internal-requests.mjs';
import {handleDiaryTitles} from './diary-titles.mjs';
import {heartDialogue} from './heart-dialogue.mjs';
import {dayLine} from './day-line.mjs';
import {handleMemos} from './memos.mjs';
import {validateArticleStatusQuery,validateArticleInputComplexity,rethrowArticlePipelineConflict} from './article-pipeline-io.mjs';
import {upsertArticle,authorizeArticleUpsert} from './article-upsert.mjs';
import {validateArticlePipelineQueryMultiplicity} from './article-pipeline-query.mjs';
import {handleSnapshot} from './snapshot.mjs';
import {handleNoteEntries} from './note-entries.mjs';
import {isIdeaRoute,handleIdeas} from './idea-pool.mjs';
import {handleNoteWorkspace} from './note-workspace.mjs';
import {handleSiteSearch} from './site-search.mjs';
import {handleBodySummary,BODY_SUMMARY_ROUTES} from './body-summary.mjs';
import {handleWorkbenchSnapshot} from './workbench-snapshot.mjs';
import {handleWorkReminders} from './work-reminders.mjs';
import {handleTodoPlan} from './todo-plan.mjs';
import {isFocusRoute,handleFocus} from './focus.mjs';
import {handleAiReports} from './ai-reports.mjs';
import {handleContentReview} from './content-review.mjs';
import {handleOpenaiReview} from './openai-review.mjs';
import {handleSpeechTranscribe} from './speech-transcribe.mjs';
import {handleSpeechRealtime} from './speech-realtime.mjs';
import {handleRecordingProcess,RECORDING_ROUTE} from './recording-process.mjs';
import {handleDiaryInput} from './diary-inputs.mjs';
import {handleDriveArchive} from './drive-archive.mjs';
import {handleHistory} from './history-recordings.mjs';
import {handleRecordings,recordingFlag} from './recordings.mjs';
import {ensureClaudeEditionCleanup} from './recording-edition-cleanup.mjs';
import {autoPairArchived} from './diary-archive-pair.mjs';
import {pairProbeRows} from './diary-pair-probe.mjs';
import {AYAH_APPROVER,approveDevice} from './ayah-devices.mjs';
import {voiceSummaries} from './external-voice.mjs';
import {textReplace,textReplaceEnabled} from './text-replace.mjs';
import {buddyRoute,handleBuddy} from './fish-buddy.mjs';
import {buddyChatVoiceAllowed} from './fish-buddy-chat.mjs';
import {dataCenterRoute,handleDataCenter} from './data-center.mjs';
import {loginRequired,diaryOwner,admit,admitService,signIn,setUp,accountRoute,handleAccount,checkCurrentPassword} from './site-login.mjs';
// 公开模式关着（2026-12-17 主人止血）：碎碎念、备忘录、每日打分、工作提醒的读只认主人自己的登录。
// 没登录、编的 cookie、认不出的钥匙 401；老 API 凭证、别的登录身份 403。公开模式开着时不走这里。
async function requireOwnerRead(store,request,owner) {
  let actor=null;
  if(request.headers.has('authorization')||/(?:^|;\s*)matrix_session=/.test(request.headers.get('cookie')||'')) {
    try {actor=await authenticate(store,request,'read');}
    catch(error) {if(error.status!==401)throw error;}
  }
  if(!actor)throw fail(401,'UNAUTHORIZED','请先登录');
  if(actor.kind!=='session'||actor.id!==owner)throw fail(403,'FORBIDDEN','此登录身份无权查看');
  requireAdmin(actor);
  return actor;
}
const OWNER_READS=/^\/(daily-notes|daily-scores|note-entries|memos|work-reminders)(\/|$)/;

const prefix='/api/v1';
// 只标识录音归属，不参与登录。改名、改密码或换设备不会改变它。
const recordingScope=userId=>digest('recording-owner:'+userId);
const revalidatedStatic=new Set(['/app.js','/style.css','/memos.css','/favicon.svg','/openapi.json','/sw.js']);
const writing=new Set(['POST','PUT','PATCH','DELETE']);
const articleWriting=(method,route)=>(method==='POST'||method==='PATCH')&&route==='/articles'||method==='PUT'&&/^\/articles\/[^/]+$/.test(route);
const dummyHash='scrypt$32768$8$1$00112233445566778899aabbccddeeff$'+'00'.repeat(64);
const json=(data,status=200,headers={})=>Response.json({data},{status,headers});
const csv=value=>{let text=value==null?'':String(value);if(/^[\s]*[=+\-@\t\r]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};

async function bootstrap(db,request,env,origin) {
  const secret=env.MATRIX_BOOTSTRAP_SECRET;
  if(typeof secret!=='string'||secret.length<32) throw fail(404,'NOT_FOUND','接口不存在');
  requireOrigin(request,origin);
  const received=request.headers.get('authorization')?.replace(/^Bearer /,'');
  if(!equalSecret(received,secret)) throw fail(401,'UNAUTHORIZED','初始化授权无效');
  const input=await bodyFor(request);
  if(typeof input.username!=='string'||!/^[a-zA-Z0-9_.@-]{3,80}$/.test(input.username)) throw fail(400,'INVALID_USERNAME','账号需要 3 至 80 个字母、数字或 . _ @ -');
  const passwordHash=await hashPassword(input.password),id=randomUUID(),stamp=now();
  return (await mutate(db,async store=>{
    const control=await store.get('SELECT initialized FROM matrix_control WHERE id=1');
    if(control.initialized||(await store.get('SELECT count(*) AS n FROM users')).n) throw fail(409,'SETUP_COMPLETE','初始化已完成');
    store.queue('UPDATE matrix_control SET setup_guard=CASE WHEN initialized=0 AND NOT EXISTS(SELECT 1 FROM users) THEN 1 ELSE 0 END WHERE id=1');
    store.queue('INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)',id,input.username,passwordHash,stamp);
    for(const [accountId,platform,name] of [['toutiao-haoduoyu','toutiao','好多鱼'],['zhihu-haoduoyu','zhihu','好多鱼'],['wechat-xiaoyuer','wechat','小鱼儿真保鲜']])
      store.queue('INSERT INTO accounts(id,platform,name,active,created_at) VALUES(?,?,?,1,?)',accountId,platform,name,stamp);
    store.queue('UPDATE matrix_control SET initialized=1 WHERE id=1');
    store.audit('user:'+id,'auth.bootstrap',id);
    return {response:json({initialized:true,username:input.username},201)};
  })).response;
}

async function login(db,request,env,origin) {
  requireOrigin(request,origin);
  const input=await bodyFor(request);
  if(typeof input.username!=='string'||input.username.length>80||typeof input.password!=='string'||input.password.length>256) throw fail(401,'INVALID_CREDENTIALS','账号或密码错误');
  const bucket=await throttleLogin(db,input.username,request,env);
  const user=await storeFor(db).get('SELECT * FROM users WHERE username=?',input.username);
  const valid=await verifyPassword(input.password,user?.password_hash||dummyHash);
  if(!user||!valid) {
    await recordLoginFailure(db,bucket);
    throw fail(401,'INVALID_CREDENTIALS','账号或密码错误');
  }
  const token=randomBytes(32).toString('hex'),tokenHash=digest(token);
  return (await mutate(db,async store=>{
    const current=await store.get('SELECT password_hash FROM users WHERE id=?',user.id);
    if(current?.password_hash!==user.password_hash) throw fail(401,'INVALID_CREDENTIALS','账号或密码错误');
    store.queue('UPDATE matrix_control SET auth_guard=CASE WHEN EXISTS(SELECT 1 FROM users WHERE id=? AND password_hash=?) THEN 1 ELSE 0 END WHERE id=1',user.id,user.password_hash);
    store.queue('DELETE FROM sessions WHERE expires_at<=?',now());
    store.queue('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',tokenHash,user.id,new Date(Date.now()+SESSION_MS).toISOString());
    store.queue('DELETE FROM login_attempts WHERE bucket=?',bucket);
    store.audit('user:'+user.id,'auth.login');
    return {response:json({username:user.username,csrfToken:csrfFor(token)},200,{'Set-Cookie':sessionCookie(token,origin)})};
  })).response;
}

async function protectedRead(db,request,route,query,initialRevision,publicActor=null,env={}) {
  let readActor,attemptTicket=null,attemptResponse=null;
  const abandon=async()=>{
    if(attemptTicket) await attemptTicket.abort();
    if(attemptResponse?.body) await attemptResponse.body.cancel().catch(()=>{});
    attemptTicket=null;attemptResponse=null;
  };
  try {
  const response=await consistentRead(db,async (store,before)=>{
    if(attemptTicket||attemptResponse) await abandon();
    const actor=publicActor||await authenticate(store,request),records=createRecords(store);
    readActor=actor;
    const articleMatch=/^\/articles\/([^/]+)$/.exec(route);
    if(route==='/auth/me') {
      requireAdmin(actor);
      const identity={id:actor.id,username:actor.username,csrfToken:csrfFor(actor.token)};
      return json(identity);
    }
    if(route==='/accounts') return json(await records.listAccounts(actor.scope));
    if(route==='/account-profiles') return json(await records.listAccountProfiles(actor.scope));
    if(route==='/article-reconciliation') return json(await readArticleReconciliation(store,query,actor.scope));
    if(route==='/articles') return Response.json(await records.articlePage(query,actor.scope));
    if(articleMatch) {
      const value=await records.getArticle(articleMatch[1],actor.scope);
      return json(publicActor?publicArticle(value):value);
    }
    if(route==='/due-reviews') return json(await records.dueReviews(query,actor.scope));
    if(route==='/observations') return json(await records.listObservations(query,actor.scope));
    if(route==='/daily-metrics') return json(await records.listDaily(query,actor.scope));
    if(route==='/dashboard') return json(await records.dashboard(query.account_id||null,actor.scope),200,{Deprecation:'true'});
    if(route==='/overview') {
      // Match the original records.overview default-time evaluation point.
      const at=Date.now(),key=overviewCache.key(db,before,query,actor);
      if(key) attemptTicket=overviewCache.get(key,at);
      if(attemptTicket) return null;
      let until;
      const value=await records.overview(query,actor.scope,at,deadline=>{until=deadline;});
      const text=JSON.stringify({data:value});
      if(key) attemptTicket=overviewCache.reserve(key,at,until,text);
      if(attemptTicket) return null;
      attemptResponse=new Response(text,{headers:{'Content-Type':'application/json'}});
      return attemptResponse;
    }
    if(route==='/api-keys') {
      requireAdmin(actor);
      return json((await store.all('SELECT id,name,account_ids_json,permissions_json,created_at,revoked_at,last_used_at FROM api_keys ORDER BY created_at DESC')).map(({account_ids_json,permissions_json,...row})=>({...row,account_ids:JSON.parse(account_ids_json),permissions:JSON.parse(permissions_json)})));
    }
    // ?only=diary-pair-probe：只给日记录音接回的那几行诊断（按主键取，不扫整张表，不带文章标题）。照旧只有管理员能读。
    if(route==='/audit'&&query.only==='diary-pair-probe') {requireAdmin(actor);return json(await pairProbeRows(store));}
    if(route==='/audit') {
      requireAdmin(actor);
      // 操作记录可见年稿的年份和时间。正文只在单年阅读时返回，备份仍保留原始修订。
      const rows=await store.all(`SELECT log.id,log.actor,log.action,log.entity_id,log.created_at,
        CASE WHEN log.action='diary.yearly' THEN '{}' ELSE log.detail_json END AS detail_json,article.title AS entity_label
        FROM audit AS log LEFT JOIN articles AS article ON article.id=log.entity_id AND
        (log.action IN ('POST /articles','PATCH /articles','article.create','article.update') OR log.action='PUT /articles/'||article.id)
        ORDER BY log.created_at DESC,log.rowid DESC LIMIT 200`);
      return json(rows.map(({detail_json,...row})=>({...row,detail:JSON.parse(detail_json)})));
    }
    if(route==='/backup') {
      // 美国服务器每天备份用自己的后台钥匙（登录总闸核过、只开这一个读接口），不再用主人的密码登录。
      if(!(actor.kind==='service'&&actor.permissions.includes('backup')))requireAdmin(actor);
      // 只有两项配置都明确指向当前登录时，才保留主人原有的历史回执范围。
      let workspaceOwner=false;
      try {workspaceOwner=actor.id===dailyNotesOwner(env)&&actor.id===memosOwner(env);}
      catch(error) {if(!['NOTES_CONFIG','MEMOS_CONFIG'].includes(error.code))throw error;}
      // 记下来：要重读时 abandon 会先取消它，放掉已攒的内容。
      attemptResponse=new Response(await backupStream(store,before,{todoUserId:actor.id,workspaceOwner},async()=>await revision(db)===before),
        {headers:{'Content-Type':'application/json','Content-Disposition':'attachment; filename="haoduoyu-matrix-backup.json"'}});
      return attemptResponse;
    }
    if(route==='/export') {
      if(!publicActor) requireAdmin(actor);
      const rows=await records.listArticles({},publicActor?actor.scope:null),cols=['id','account_name','platform','title','url','published_at','started_at','duration_seconds','production_mode','summary','notes'];
      return new Response('\uFEFF'+[cols.map(csv).join(','),...rows.map(row=>cols.map(col=>csv(row[col])).join(','))].join('\r\n'),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="haoduoyu-articles.csv"'}});
    }
    throw fail(404,'NOT_FOUND','接口不存在');
  },initialRevision);
  // Informational usage metadata only. It changes no permission or business fact.
  const usedAt=now(),cutoff=new Date(Date.parse(usedAt)-300000).toISOString();
  if(readActor.kind==='key'&&(readActor.lastUsedAt===null||Date.parse(readActor.lastUsedAt)<Date.parse(cutoff)))
    await statement(db,'UPDATE api_keys SET last_used_at=? WHERE id=? AND token_hash=? AND revoked_at IS NULL AND (last_used_at IS NULL OR last_used_at<?)',usedAt,readActor.id,readActor.tokenHash,cutoff).run();
  if(attemptTicket) {
    const result=attemptTicket.response();
    attemptTicket.publish(Date.now());attemptTicket=null;attemptResponse=null;
    return result;
  }
  attemptResponse=null;
  return response;
  } catch(error) {await abandon();throw error;}
}

async function protectedWrite(db,request,route,env,origin,trace,publicActor=null) {
  // Authorize before reading a possibly large body or performing a slow KDF.
  const first=publicActor||await authenticate(storeFor(db),request,'write');
  requireBusinessCsrf(request,first,origin);
  if(route==='/auth/logout'&&request.method==='POST') return (await mutate(db,async store=>{
    const actor=await authenticate(store,request,'write');requireAdmin(actor);requireCsrf(request,actor,origin);
    store.queue('DELETE FROM sessions WHERE token_hash=?',actor.tokenHash);store.audit(actor.actor,'auth.logout');
    return {actor,response:json({logged_out:true},200,{'Set-Cookie':sessionCookie('',origin)})};
  })).response;
  const input=request.method==='DELETE'&&/^\/api-keys\/[^/]+$/.test(route)?{}:await bodyFor(request);
  if(articleWriting(request.method,route))validateArticleInputComplexity(input);
  let passwordProof,newHash,passwordBucket;
  if(route==='/auth/password'&&request.method==='PUT') {
    requireAdmin(first);
    // 和设置页的新改密码共用输错次数和等待（site-login.mjs），这个老接口的请求和回答格式不变。
    ({password_hash:passwordProof,bucket:passwordBucket}=await checkCurrentPassword(db,first.id,input.currentPassword,'当前密码错误'));
    newHash=await hashPassword(input.newPassword);
  }
  const key=request.headers.get('idempotency-key');
  if(key!==null&&!/^[A-Za-z0-9_.:-]{1,160}$/.test(key)) throw fail(400,'VALIDATION','Idempotency-Key 格式无效');
  const requestHash=digest(request.method+':'+prefix+route+':'+JSON.stringify(stable(input)));
  const result=await mutate(db,async store=>{
    const actor=publicActor||await authenticate(store,request,'write');requireBusinessCsrf(request,actor,origin);
    const records=createRecords(store),method=request.method;
    const articleMatch=/^\/articles\/([^/]+)$/.exec(route),accountMatch=/^\/accounts\/([^/]+)$/.exec(route),keyMatch=/^\/api-keys\/([^/]+)$/.exec(route);
    if(route==='/auth/password'&&method==='PUT') {
      requireAdmin(actor);
      const current=await store.get('SELECT password_hash FROM users WHERE id=?',actor.id);
      if(current?.password_hash!==passwordProof) throw fail(409,'CONFLICT','密码已修改，请重新登录');
      store.queue('UPDATE users SET password_hash=? WHERE id=? AND password_hash=?',newHash,actor.id,passwordProof);store.expectChange();
      store.queue('DELETE FROM sessions WHERE user_id=?',actor.id);store.queue('DELETE FROM login_attempts WHERE bucket=?',passwordBucket);
      store.audit(actor.actor,'auth.password_changed');
      return {actor,response:json({changed:true,login_required:true},200,{'Set-Cookie':sessionCookie('',origin)})};
    }
    if(route==='/api-keys'&&method==='POST') {
      requireAdmin(actor);
      if(typeof input.name!=='string'||!input.name.trim()||input.name.length>80||!Array.isArray(input.account_ids)||input.account_ids.length<1||input.account_ids.length>100||!Array.isArray(input.permissions)||!input.permissions.length||input.permissions.some(p=>!['read','write'].includes(p))) throw fail(400,'VALIDATION','请填写凭证名称、运营账号与读写权限');
      const ids=[...new Set(input.account_ids)],permissions=[...new Set(input.permissions)];
      if(ids.some(id=>typeof id!=='string')||(await store.all('SELECT id FROM accounts WHERE id IN (SELECT value FROM json_each(?))',JSON.stringify(ids))).length!==ids.length) throw fail(400,'VALIDATION','授权账号不存在');
      const id=randomUUID(),token='hdy_'+randomBytes(32).toString('hex'),created=now();
      store.queue('INSERT INTO api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,?,?,?)',id,input.name.trim(),digest(token),JSON.stringify(ids),JSON.stringify(permissions),created);
      store.audit(actor.actor,'api_key.created',id,{account_ids:ids,permissions});
      return {actor,response:json({id,name:input.name.trim(),token,account_ids:ids,permissions,created_at:created},201)};
    }
    if(keyMatch&&method==='DELETE') {
      requireAdmin(actor);
      if(!await store.get('SELECT id FROM api_keys WHERE id=? AND revoked_at IS NULL',keyMatch[1])) throw fail(404,'NOT_FOUND','凭证不存在或已撤销');
      store.queue('UPDATE api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL',now(),keyMatch[1]);store.expectChange();
      store.audit(actor.actor,'api_key.revoked',keyMatch[1]);return {actor,response:json({revoked:true})};
    }
    let action;
    if(method==='POST'&&route==='/accounts') {
      if(!publicActor) requireAdmin(actor);
      else requirePublicAccount(actor);
      action=b=>records.createAccount(b,actor.scope);
    }
    if(method==='PUT'&&accountMatch) {
      if(!publicActor) requireAdmin(actor);
      else requirePublicAccount(actor,accountMatch[1]);
      action=b=>records.updateAccount(accountMatch[1],b);
    }
    if(method==='POST'&&route==='/articles') action=b=>records.createArticle(b,actor.scope);
    if(method==='PUT'&&articleMatch) action=b=>records.updateArticle(articleMatch[1],b,actor.scope);
    const pipelineUpsert=method==='PATCH'&&route==='/articles';
    if(pipelineUpsert) {
      await authorizeArticleUpsert(records,input,actor.scope);
      action=b=>upsertArticle(store,records,b,actor.scope);
    }
    if(method==='POST'&&route==='/observations') action=b=>records.createObservation(b,actor.scope);
    if(method==='POST'&&route==='/daily-metrics') action=b=>records.upsertDaily(b,actor.scope);
    if(!action) throw fail(404,'NOT_FOUND','接口不存在');
    if(key) {
      const saved=await store.get('SELECT * FROM idempotency WHERE actor=? AND key=?',actor.actor,key);
      if(saved) {
        if(saved.request_hash!==requestHash) throw fail(409,'IDEMPOTENCY_CONFLICT','同一幂等键已经用于不同内容');
        const payload={data:JSON.parse(saved.response_json)};
        if(saved.status>=400) payload.request_id=trace.rid;
        return {replayed:true,response:Response.json(payload,{status:saved.status})};
      }
    }
    const planned=await action(input);
    const value=pipelineUpsert?{...planned.value,upsert_action:planned.unchanged?'unchanged':planned.created?'created':'updated'}:planned;
    const reusedProfile=route==='/accounts'&&Boolean(planned.profile_reused);
    const status=reusedProfile?200:method==='POST'||pipelineUpsert&&planned.created?201:200;
    if(reusedProfile&&!key)return {replayed:true,response:json(value,status)};
    if(pipelineUpsert&&planned.unchanged&&!key)return {replayed:true,response:json(value,status)};
    if(!reusedProfile&&(!pipelineUpsert||!planned.unchanged))store.audit(actor.actor,method+' '+route,value?.id||null,{fields:Object.keys(input)});
    if(key) store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,?,?)',actor.actor,key,requestHash,JSON.stringify(value),status,now());
    if(actor.kind==='key') store.queue('UPDATE api_keys SET last_used_at=? WHERE id=?',now(),actor.id);
    return {actor,response:json(value,status)};
  }).catch(error=>{
    if(articleWriting(request.method,route))rethrowArticlePipelineConflict(error);
    throw error;
  });
  return result.response;
}

async function handle(request,env,trace) {
  const url=new URL(request.url),path=url.pathname,method=request.method;
  trace.route=traceRoute(path);
  if(path==='/reading'||path.startsWith('/reading/')||path.startsWith('/api/reading/'))return readingSite(request,env,path);
  if(path==='/health'&&method==='GET') return json({status:'ok',application:'haoduoyu-matrix'});
  if(path==='/mcp/diary-audio')return downloadDiaryAudio(request,env);
  if(MCP_PATHS.includes(path)) {
    if(!env.DB) throw fail(503,'CONFIGURATION','D1 绑定未配置');
    const origin=originFor(env);
    // Tool calls re-enter this handler; an error there becomes the same JSON error a browser would get.
    const inner=r=>handle(r,env,requestTrace(r.method)).catch(error=>Response.json({error:{code:error.code||'INTERNAL_ERROR',
      message:error.status?error.message:'服务暂时不可用'}},{status:error.status||500}));
    return handleMcp(request,env,{origin,db:env.DB,dispatch:internalDispatch(origin,inner)});
  }
  // No app handlers are registered for dispatch-owned sign-in/callback routes.
  if(path.startsWith(prefix+'/')) {
    const route=path.slice(prefix.length),internal=internalRequests.has(request);
    if(internal&&privateDiaryPath.test(route))throw fail(403,'FORBIDDEN','这个接口不对连接器开放');
    // 维护接口仍核自己的签名。旧公开开关不能授权读取，退回旧登录也不能打开直链。
    const archiveRead=(route==='/drive-archive'||route.startsWith('/drive-archive/'))&&
      !(route==='/drive-archive/sync'&&(method==='GET'||method==='POST')||route==='/drive-archive/sync/v2'&&method==='POST');
    if(archiveRead&&(!loginRequired(env)||env.DRIVE_ARCHIVE_PRIVATE_READ!=='1'||route==='/drive-archive/sync'||route==='/drive-archive/sync/v2'))
      throw fail(404,'NOT_FOUND','归档不存在');
    if(!env.DB) throw fail(503,'CONFIGURATION','D1 绑定未配置');
    env={...env,onAiFallback:provider=>{trace.fallbackProvider=provider;},aiDefer:trace.defer};
    const origin=originFor(env),db=env.DB;
    // 网站要登录（LOGIN_REQUIRED=1）：先认人，认出来照旧按工作台往下走，认不出来就 401（见 site-login.mjs）。
    let admitted=null;
    if(loginRequired(env)) {
      if(route==='/auth/login'&&method==='POST')return signIn(db,request,env,origin);
      if(route==='/auth/setup'&&method==='POST')return setUp(db,request,env,origin);
      admitted=await admit(db,request,route,env,origin);
      request=admitted.request;env=admitted.env;
      if(admitted.session)env.aiLoginSession=admitted.session;
      if(admitted.cookie)trace.setCookie=admitted.cookie;
      if(route===AYAH_APPROVER)return approveDevice(db,request,env,origin,diaryOwner);
      if(accountRoute(route))return handleAccount(db,request,route,env,origin,admitted);
      if(buddyRoute(route))return handleBuddy(db,request,route,env,origin,admitted);
      if(dataCenterRoute(route))return handleDataCenter(db,request,route,env,origin,admitted);
    }else if(route==='/auth/setup'&&method==='POST') {
      throw fail(409,'LOGIN_NOT_ON','网站还没打开登录，等打开以后再用这个链接');
    }else if(/^Bearer hdys_/.test(request.headers.get('authorization')||'')) {
      // 总闸还没打开：后台钥匙先能用上（别的凭证照旧），上线前就能把各个后台程序换好、核对好。
      admitted=await admitService(db,request,route,env);
      if(admitted){request=admitted.request;env=admitted.env;}
    }
    // 鱼搭子只在网站要登录时开：没开登录就认不出主人，不给看交办记录，也不收状态信号。
    if(buddyRoute(route))throw fail(404,'BUDDY_CLOSED','鱼搭子要在网站打开登录后才能用');
    // 数据管理中心也一样：没开登录就认不出主人，整组接口当作不存在（后台钥匙在总闸没开时也进不来）。
    if(dataCenterRoute(route))throw fail(404,'DATA_CENTER_CLOSED','数据管理中心要在网站打开登录后才能用');
    // 新网页带上开录时的归属。核实后到交付前若换了 cookie、换主人或退回公开态，拒绝接收。
    if(request.headers.has('X-Recording-Owner')&&(route.startsWith('/recordings')||route==='/speech/transcribe')) {
      const userId=admitted?.session?.userId;
      if(!userId||userId!==dailyNotesOwner(env)||request.headers.get('X-Recording-Owner')!==recordingScope(userId))
        throw fail(403,'RECORDING_OWNER_CHANGED','录音归属已变化，请重新登录');
    }
    const flag=route==='/recordings/enabled', recording=!flag&&(route==='/recordings'||route.startsWith('/recordings/'));
    const input=route.startsWith('/diary-inputs/')||recording&&route.endsWith('/transcript');
    const meta=/^\/(daily-scores|diary-titles)(?:\/|$)/.test(route);
    const signedTitle=route.startsWith('/diary-titles/')&&(request.headers.has('signature-input')||request.headers.has('signature'));
    const diaryFlag=flag&&env.DIARY_PAGE==='1'&&env.RECORDING_LIBRARY==='1';
    // 禁止退闸后走公开工作台取音频、读写日记。签名搬运与小标题仍由各自接口核验。
    if(!loginRequired(env)&&(input||recording&&env.DIARY_PAGE==='1'||
      meta&&!signedTitle&&!admitted?.service&&env.DIARY_PAGE==='1'&&env.PUBLIC_BUSINESS_MODE==='1'||
      request.headers.has('X-Diary-Owner')))throw fail(404,'DIARY_CLOSED','日记未开放');
    if(loginRequired(env)&&(archiveRead||input||recording||diaryFlag||meta&&!signedTitle)&&!admitted.service) {
      // 只给打分和读小标题核对连接器本次调用的临时会话，不把内部请求当成网页登录。
      const connector=internal&&meta&&(route.startsWith('/daily-scores')||method==='GET')?await authenticate(storeFor(db),request):null;
      const id=connector?.kind==='session'?connector.id:admitted.session?.userId;
      if(!id||id!==await diaryOwner(db,env)||request.headers.has('X-Diary-Owner')&&request.headers.get('X-Diary-Owner')!==recordingScope(id))
        throw fail(403,'FORBIDDEN','日记归属未确认');
      if(diaryFlag)env.verifiedDiaryScope=recordingScope(id);
    }
    if(route==='/bootstrap'&&method==='POST') {await ensureControl(db);return bootstrap(db,request,env,origin);}
    if(route==='/snapshot'||route==='/snapshot/index')return handleSnapshot(db,request,route,env);
    if(route==='/workbench-snapshot'||route==='/workbench-snapshot/index'||route==='/workbench-snapshot/scope')return handleWorkbenchSnapshot(db,request,route,env);
    if(route.startsWith(desktopSyncPrefix+'/'))return handleDesktopTodos(db,request,route,env,origin);
    const access=await publicBusinessAccess(db,request,route,env,origin);
    const state=admitted?.state||await db.prepare('SELECT initialized,revision FROM matrix_control WHERE id=1').first();
    if(state?.initialized!==1) throw fail(503,'SETUP_REQUIRED',state?.initialized===2?'数据库恢复未完成，服务保持隔离':'请先完成管理员初始化');
    // Change marker for the pages' auto sync. Every save advances this one global number in the same batch,
    // so an unchanged number means nothing to re-read. Costs the single control-row read above.
    if(route==='/drive-archive/sync/v2'&&method==='POST'&&request.headers.has('X-Diary-Delivery')) {
      if(internal||!loginRequired(env))throw fail(403,'FORBIDDEN','未开放代存');
      return dispatchDiary(db,request,env,diaryOwner);
    }
    if(route==='/assistant/me'&&method==='GET'&&museGrant(request)) {
      const {name,expires,binding,userId,mcp}=museGrant(request);
      const info={name,expires_at:expires?new Date(expires).toISOString():null,drive:binding!=='-'&&binding===driveBinding(env,userId)};
      const replaceReady=textReplaceEnabled(env);
      // 已连接的客户端也能通过 api_request 只读核对权限，无需重新授权或试删数据。
      if(mcp)info.permissions={business:'read_write_delete',all_authors:true,article_delete:true,
        recording_trash:env.RECORDING_LIBRARY==='1',recording_restore_days:env.RECORDING_LIBRARY==='1'?30:0,
        note_text_edit:true,voice_summary_overwrite:replaceReady,
        edit_originals:replaceReady?'replace_only':false,manage_credentials:false};
      if(mcp)info.note_text_update={name:'update_note_text',method:'PATCH',path:'/note-entries/{id}/text',
        required:['text','version'],put_note:'PUT /note-entries/{id} 须带齐 category、date、text、version、save_id（UUID）及可选 labels；已有记录的日期和分类不可更改，新增只能是北京时间当天；只改文字请用 PATCH /note-entries/{id}/text'};
      if(mcp&&env.DIARY_PAGE==='1')info.monthly_summary={
        path:'/assistant/monthly',period:'YYYY-MM',read:'GET ?month=YYYY-MM',history:'GET ?month=YYYY-MM&version=1',
        save:'POST',required:['month','markdown','version'],max_chars:6000,
        instructions:'先读当前月稿，初稿版本为 0。修改带上读到的版本号，有冲突先重读再合并。'};
      if(mcp&&env.DIARY_PAGE==='1')info.yearly_summary={
        path:'/assistant/yearly',period:'YYYY',read:'GET ?year=YYYY',history:'GET ?year=YYYY&version=1',
        save:'POST',required:['year','markdown','version'],max_chars:6000,
        instructions:'只读目标年份的年度总结，初稿版本为 0。修改带上读到的版本号，有冲突先重读再合并。'};
      if(mcp&&env.DIARY_PAGE==='1')info.heart_dialogue_update={name:'update_heart_dialogue',
        method:'PATCH',path:'/assistant/heart-dialogue',required:['date','id','expected_hash','text']};
      if(mcp&&replaceReady) {
        info.voice_summary_overwrite={name:'submit_voice_summary',method:'POST',path:'/assistant/voice-summaries',
          action:'submit',required:['date','id','markdown','expected_hash'],hash_field:'summary_hash'};
        info.original_text_replace={name:'replace_original_text',method:'POST',path:'/assistant/text-replace',
          history_path:'/assistant/text-replace?date={date}&id={id}',mode:'replace_only',
          targets:['diary','archive_recording','recording'],required:['date','id','expected_hash','old_text','new_text'],
          context_fields:['context_before','context_after'],hash_field:'content_hash'};
      }
      if(mcp&&bodyEnabled(env))info.diary_body={...bodyTool,mode:'create_only'};
      if(mcp&&transferEnabled(env))info.recording_work={...recordingCapabilities(env.HISTORY_RECORDINGS==='1'),tools:recordingTools};
      if(mcp)info.transfer_tools=transferEnabled(env)?transfers:[];
      return json(info);
    }
    if(route===recordingPath){
      const grant=museGrant(request);
      if(method!=='POST'||!grant?.mcp||internal||!transferEnabled(env)||new URL(request.url).search)
        throw fail(403,'FORBIDDEN','仅限已授权连接');
      return recordingWork(db,request,env,grant);
    }
    if(method==='POST'&&transferFor(route)) {
      const grant=museGrant(request);
      if(!grant?.mcp||internal||!transferEnabled(env)||new URL(request.url).search)
        throw fail(403,'FORBIDDEN','仅限已授权连接');
      return diaryTransfer(db,request,env,grant);
    }
    const monthlyRoute=route==='/assistant/monthly'&&['GET','POST'].includes(method);
    const yearlyRoute=route==='/assistant/yearly'&&['GET','POST'].includes(method);
    const weeklyRoute=route==='/assistant/weekly'&&['GET','POST'].includes(method);
    const timepostRoute=route==='/assistant/timepost-state'&&['GET','POST'].includes(method);
    const moveRoute=route==='/assistant/recording-date'&&method==='POST';
    const daysRoute=route==='/assistant/days'&&method==='GET';
    const heartRoute=route==='/assistant/heart-dialogue'&&['GET','POST','PATCH'].includes(method);
    const lineRoute=route==='/assistant/day-line'&&['GET','POST','PUT'].includes(method);
    const bodyRoute=method==='POST'&&['/assistant/diary-body','/assistant/withdraw-body'].includes(route);
    const replaceRoute=route==='/assistant/text-replace'&&['GET','POST'].includes(method);
    if(replaceRoute||bodyRoute||heartRoute||lineRoute||weeklyRoute||monthlyRoute||yearlyRoute||timepostRoute||moveRoute||daysRoute||route==='/assistant/voice-summaries'&&['GET','POST'].includes(method)||
      route==='/assistant/week'&&method==='GET'||['/assistant/diary-additions','/assistant/diary-delivery'].includes(route)&&method==='POST') {
      let grant=museGrant(request);
      if(!loginRequired(env)||env.DIARY_PAGE!=='1'||internal)throw fail(403,'FORBIDDEN','未开放日记');
      if(!grant) {
        const userId=admitted?.session?.userId;
        if(!userId||userId!==await diaryOwner(db,env))throw fail(403,'FORBIDDEN','请由主人登录');
        if(method!=='GET') {
          requireOrigin(request,origin);
          if(request.headers.get('x-public-business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
        }
        grant={userId,session:admitted.session.hash,binding:driveBinding(env,userId)};
      }
      if(replaceRoute) {
        if(!grant.session&&!grant.mcp||!textReplaceEnabled(env))throw fail(403,'FORBIDDEN','未开放原文错词替换');
        if(request.headers.has('X-Diary-Owner')&&request.headers.get('X-Diary-Owner')!==recordingScope(grant.userId))
          throw fail(403,'FORBIDDEN','日记归属未确认');
        return textReplace(db,request,env,grant);
      }
      if(bodyRoute) {
        if(!bodyEnabled(env)||grant.userId!==await diaryOwner(db,env))throw fail(403,'FORBIDDEN','日记归属未确认');
        if(route==='/assistant/diary-body')return addBody(db,request,grant);
        if(!grant.session||request.headers.get('X-Diary-Owner')!==recordingScope(grant.userId))
          throw fail(403,'FORBIDDEN','仅限本人登录网站');
        return withdrawBody(db,request,grant);
      }
      if(timepostRoute) {
        if(!grant.session||(request.headers.has('X-Diary-Owner')&&
          request.headers.get('X-Diary-Owner')!==recordingScope(grant.userId)))
          throw fail(403,'FORBIDDEN','仅限本人登录网站');
        return timepostState(db,request,grant);
      }
      if(heartRoute||lineRoute) {
        // 与周总结共用主人会话和已核实的 MCP 身份。独立服务钥匙不可用。
        if(method==='PATCH'&&!grant.mcp)throw fail(403,'FORBIDDEN','仅限主人已授权的 MCP 连接');
        if((!grant.session&&!grant.mcp)||(request.headers.has('X-Diary-Owner')&&
          request.headers.get('X-Diary-Owner')!==recordingScope(grant.userId)))
          throw fail(403,'FORBIDDEN','日记归属未确认');
        return lineRoute?dayLine(db,request,env,grant):heartDialogue(db,request,grant);
      }
      // 按天读日记只给连接器里带「生活助理」范围的授权（网页自己有日记页）。
      if(daysRoute) {
        if(!grant.mcp)throw fail(404,'NOT_FOUND','接口不存在');
        return diaryDays(db,request,env,grant);
      }
      if(weeklyRoute||monthlyRoute||yearlyRoute||moveRoute) {
        // 主人登录或经核实的 MCP 连接。独立服务钥匙仍不可用。
        if(!grant.session&&!grant.mcp||moveRoute&&env.RECORDING_LIBRARY!=='1')throw fail(403,'FORBIDDEN','请由主人登录');
        if(monthlyRoute||yearlyRoute) {
          if(request.headers.has('X-Diary-Owner')&&request.headers.get('X-Diary-Owner')!==recordingScope(grant.userId))
            throw fail(403,'FORBIDDEN','日记归属未确认');
          return yearlyRoute?yearly(db,request,grant):monthly(db,request,grant);
        }
        return weeklyRoute?weekly(db,request,grant):recordingDate(db,request,grant);
      }
      if(route==='/assistant/voice-summaries')return voiceSummaries(db,request,env,grant);
      if(route==='/assistant/diary-delivery')return enqueueDiary(db,request,env,grant);
      return method==='GET'?museWeek(db,request,env,grant):addDiary(db,request,env,grant);
    }
    if(route==='/sync-marker'&&method==='GET') {
      if(env.PUBLIC_BUSINESS_MODE!=='1') await authenticate(storeFor(db),request);
      return json(await pageRevision(db,request.headers.get('X-Page-Sync'),state.revision));
    }
    // 公开模式关着（2026-12-17 主人止血）：碎碎念（连同老的 daily-notes、标签、按月这些）、备忘录、每日打分、工作提醒的读，
    // 只认主人自己的登录，没登录 401、别的身份 403。公开模式开着时不走这里，和以前一样。
    if(env.PUBLIC_BUSINESS_MODE!=='1'&&(method==='GET'||method==='HEAD')&&OWNER_READS.test(route))
      await requireOwnerRead(storeFor(db),request,route.startsWith('/memos')?memosOwner(env):dailyNotesOwner(env));
    if(admitted?.service?.kind==='replay'&&/^\/diary-replay(?:\/|$)/.test(route))
      return handleDiaryReplay(db,request,route,env,admitted.service);
    if(route.startsWith('/diary-inputs/'))return handleDiaryInput(db,request,route,env,origin);
    if(route==='/history-recordings'||route.startsWith('/history-recordings/'))return handleHistory(db,request,route,env,admitted?.session,diaryOwner);
    if(route.startsWith('/drive-archive/'))return handleDriveArchive(db,request,route,env);
    if(route==='/daily-notes'||route.startsWith('/daily-notes/'))
      return handleDailyNotes(db,request,route,env,origin,state.revision);
    if(route==='/daily-scores'||route.startsWith('/daily-scores/'))
      return handleDailyScores(db,request,route,env,origin,state.revision);
    if(route.startsWith('/diary-titles/'))return handleDiaryTitles(db,request,route,env,origin,state.revision);
    if(BODY_SUMMARY_ROUTES.includes(route))return handleBodySummary(db,request,route,dailyNotesOwner(env),env,origin);
    if(route==='/note-entries'||route.startsWith('/note-entries/'))
      return handleNoteEntries(db,request,route,env,origin,state.revision,admitted?.session);
    if(route==='/speech/transcribe'&&request.headers.get('X-Buddy-Chat')==='1') {
      const check=async()=>{
        if(request.signal.aborted||!await buddyChatVoiceAllowed(db,env,admitted?.session,request.headers.get('X-Buddy-Grant')))
          throw fail(403,'CHAT_DEVICE','这台设备现在不能用聊天语音');
      };
      await check();
      // 响应头到达以后读正文也可能断流。授权仍有效时沿用原结果或原错误。
      try {return await handleSpeechTranscribe(db,request,env,origin,check);}
      finally {await check();}
    }
    if(route==='/speech/transcribe')
      return handleSpeechTranscribe(db,request,env,origin);
    if(route==='/speech/realtime')
      return handleSpeechRealtime(db,request,env,origin);
    if(route==='/speech/captions'||route==='/speech/captions/usage')
      return handleSpeechCaptions(db,request,route,env,origin);
    if(route==='/ai-keys'||route.startsWith('/ai-keys/'))return handleAiKeys(db,request,route,env,origin);
    if(route==='/ai-providers'||route.startsWith('/ai-providers/'))return handleAiProviders(db,request,route,env,origin);
    if(route===RECORDING_ROUTE)
      return handleRecordingProcess(db,request,env,origin);
    // 录音库开关默认关。这个查询永远有答案，不进 /auth/me（离线身份会把多出来的字段剥掉）。
    if(route==='/recordings/enabled'&&method==='GET'&&!url.search) return await recordingFlag(db,request,env,origin);
    if((route==='/recordings'||route.startsWith('/recordings/')||route.startsWith('/recording-sync'))&&env.RECORDING_LIBRARY!=='1')
      throw fail(404,'NOT_FOUND','接口不存在');
    if(route==='/recordings'||route.startsWith('/recordings/')||route.startsWith('/recording-sync')) {
      const answer=await handleRecordings(db,request,route,env,origin,state.revision);
      // 归档服务来过以后，把已归档的日记录音接回回听（见 diary-archive-pair.mjs）。放到回完话以后做，成不成都不影响这次回话。
      if(answer.ok&&route.startsWith('/recording-sync/')) {
        const pairing=autoPairArchived(db,env,route,method);
        if(env.aiDefer)env.aiDefer(pairing);else await pairing;
      }
      return answer;
    }
    if(route==='/ai-reports'||route.startsWith('/ai-reports/'))
      return handleAiReports(db,request,route,env,origin,state.revision);
    if(route==='/openai-review'||route.startsWith('/openai-review/'))
      return handleOpenaiReview(db,request,route,env,origin,state.revision);
    if(route==='/review'||route.startsWith('/review/'))
      return handleContentReview(db,request,route,env,origin,state.revision,trace);
    if(route==='/todos/plan'||route.startsWith('/todos/plan/'))return handleTodoPlan(db,request,route,env,origin,admitted?.session,state.revision);
    if(isFocusRoute(route))return handleFocus(db,request,route,env,origin,state.revision);
    if(route==='/ideas/organize')return handleNoteWorkspace(db,request,env,origin,admitted?.session,state.revision);
    if(route==='/work-reminders'||route.startsWith('/work-reminders/'))
      return handleWorkReminders(db,request,route,env,origin,state.revision);
    if(route==='/memos'||route.startsWith('/memos/'))
      return handleMemos(db,request,route,env,origin,state.revision);
    if(route==='/integrations/notion/snapshot'&&method==='POST')
      return json(await handleNotionSnapshot(db,request,env,origin));
    if(method==='GET'&&route==='/overview' && url.searchParams.getAll('period').length>1) throw fail(400,'VALIDATION_ERROR','period 只能提供一次');
    if(method==='GET'&&route==='/articles') {
      validateArticleStatusQuery(url.searchParams);
      validateArticlePipelineQueryMultiplicity(url.searchParams);
    }
    if(route==='/search') return handleSiteSearch(db,access?.request||request,env,origin);
    if(access) {
      request=access.request;
      if(route==='/auth/me') return json({id:'public-business',username:'公开编辑',publicBusiness:true,...(admitted?.session?{login:true,recordingScope:recordingScope(admitted.session.userId)}:{})});
      if(route==='/todos'||route.startsWith('/todos/')) return handleTodos(db,request,route,origin,state.revision);
      if(route==='/unscheduled-todos'||route.startsWith('/unscheduled-todos/')) return handleUnscheduledTodos(db,request,route,origin,state.revision);
      if(route==='/todo-templates'||route.startsWith('/todo-templates/')) return handleTodoTemplates(db,request,route,origin,state.revision);
      if(route==='/todo-preferences') return handleTodoPreferences(db,request,origin,state.revision);
      if(route==='/todo-carry') return handleTodoCarry(db,request,origin);
      if(route==='/todo-parse') return handleTodoParse(db,request,env,origin);
      if(route==='/note-suggest') return handleNoteSuggest(db,request,env,origin);
      if(route==='/todo-command') return handleTodoCommand(db,request,env,origin);
      if(isIdeaRoute(route)) return handleIdeas(db,request,route,env,origin);
      if(method==='DELETE') return deletePublicBusiness(db,request,route,access.actor);
      if(method==='GET') return publicBusinessResult(protectedRead(db,request,route,Object.fromEntries(url.searchParams),state.revision,access.actor));
      return publicBusinessResult(protectedWrite(db,request,route,env,origin,trace,access.actor));
    }
    if(route==='/auth/login'&&method==='POST') return login(db,request,env,origin);
    if(route==='/todos'||route.startsWith('/todos/')) return handleTodos(db,request,route,origin,state.revision);
    if(route==='/unscheduled-todos'||route.startsWith('/unscheduled-todos/')) return handleUnscheduledTodos(db,request,route,origin,state.revision);
    if(route==='/todo-templates'||route.startsWith('/todo-templates/')) return handleTodoTemplates(db,request,route,origin,state.revision);
    if(route==='/todo-preferences') return handleTodoPreferences(db,request,origin,state.revision);
    if(route==='/todo-carry') return handleTodoCarry(db,request,origin);
    if(route==='/todo-parse') return handleTodoParse(db,request,env,origin);
    if(route==='/note-suggest') return handleNoteSuggest(db,request,env,origin);
    if(route==='/todo-command') return handleTodoCommand(db,request,env,origin);
    if(isIdeaRoute(route)) return handleIdeas(db,request,route,env,origin);
    if(admitted?.service?.kind==='server'&&route==='/backup'&&method==='GET')
      return protectedRead(db,request,route,{},state.revision,{kind:'service',id:admitted.service.userId,actor:'key:'+admitted.service.id,scope:null,
        permissions:['backup']},env);
    if(method==='GET') {
      return protectedRead(db,request,route,Object.fromEntries(url.searchParams),state.revision,null,env);
    }
    if(writing.has(method)) return protectedWrite(db,request,route,env,origin,trace);
    await authenticate(storeFor(db),request);
    throw fail(404,'NOT_FOUND','接口不存在');
  }
  if(!['GET','HEAD'].includes(method)) throw fail(404,'NOT_FOUND','页面不存在');
  let decoded;try {decoded=decodeURIComponent(path);} catch {throw fail(400,'VALIDATION','地址格式无效');}
  if(decoded.includes('\0')||decoded.includes('\\')||decoded.split('/').some(p=>p.startsWith('.'))) throw fail(404,'NOT_FOUND','文件不存在');
  const name=decoded==='/'?'index.html':decoded.slice(1),asset=Object.hasOwn(assets,name)?assets[name]:null;
  if(!asset||(name==='privacy'&&path!=='/privacy')) throw fail(404,'NOT_FOUND','文件不存在');
  const headers={'Content-Type':asset.type};
  // 历史回听的兼容播放器只使用已授权同源音频组成的临时 Blob。
  // 仅工作台文档放行 blob: 媒体，原有脚本、连接、样式和其他路由政策保持不变。
  if(path==='/'||path==='/index.html') headers['Content-Security-Policy']=
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
  if(path==='/privacy') headers['Content-Security-Policy']=
    "default-src 'none'; style-src 'sha256-8RZbiHNaP8XqLnrokddX8kl8VwvLDiyuu79NFXk6DzE='; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
  // Keep the main application CSP unchanged. Only the dedicated TinyASR page may fetch pinned public model bytes.
  if(path==='/tinyasr-local.html') headers['Content-Security-Policy']=
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' https://raw.githubusercontent.com; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'";
  if(path==='/tinyasr-engine-worker.js') headers['Content-Security-Policy']=
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  if(['/tinyasr-local.html','/tinyasr-local.js','/tinyasr-local.css','/tinyasr-engine-worker.js','/tinyasr-license.txt'].includes(path)) {
    headers['Cache-Control']='no-cache';headers.ETag=asset.etag;
  }
  // New AudioContexts also reuse the versioned worklet before the service worker takes control.
  if(path==='/native-record-pcm.js' && /^[a-f0-9]{64}$/.test(url.searchParams.get('__shell') || ''))
    headers['Cache-Control']='private, max-age=300';
  if(path==='/sw.js')headers['Service-Worker-Allowed']='/';
  // 鱼搭子的头像：名字里带版本号，内容不会变，浏览器存着不用再问。
  if(/^\/buddy-[a-z]+-\d+\.webp$/.test(path))headers['Cache-Control']='public, max-age=31536000, immutable';
  if(revalidatedStatic.has(path)) {
    headers['Cache-Control']='no-cache';headers.ETag=asset.etag;
    if(matchesIfNoneMatch(request.headers.get('If-None-Match'),asset.etag))
      return new Response(null,{status:304,headers:{'Cache-Control':'no-cache',ETag:asset.etag,
        ...(path==='/sw.js'?{'Service-Worker-Allowed':'/'}:{})}});
    headers['Content-Length']=String(asset.length);
  }
  const content=name==='api-docs'&&env.PUBLIC_BUSINESS_MODE==='1'?publicBusinessDocs(asset.content):asset.content;
  return new Response(method==='HEAD'?null:asset.encoding==='base64'?Uint8Array.from(atob(content),c=>c.charCodeAt(0)):content,{headers});
}
export default {
  async fetch(request,env,ctx) {
    const trace=requestTrace(request.method);
    // 记用量这类小事放到回完话以后做，不让人等。
    if(typeof ctx?.waitUntil==='function')trace.defer=work=>ctx.waitUntil(work);
    // 只在正式 Worker 请求里清一次误写入的助理稿，避免测试里的直接 fetch 把读取预算算进去。
    if(ctx&&env.DB)await ensureClaudeEditionCleanup(env.DB,env.DAILY_NOTES_OWNER_ID).catch(()=>{});
    let response,caughtError,didThrow=false;
    try {response=await handle(request,env,trace);} catch(error) {
      caughtError=error;didThrow=true;
      try {
        const duplicate=/UNIQUE constraint failed/.test(String(error));
        const status=error.status||(duplicate?409:500),code=error.status?error.code:duplicate?'DUPLICATE':'INTERNAL_ERROR';
        const message=error.status?error.message:duplicate?'记录已存在，请检索后更新原记录':'服务暂时不可用';
        response=Response.json({error:{code,message},request_id:trace.rid},{status});
        if(status===429) response.headers.set('Retry-After',String(error.code==='NOTION_RATE_LIMIT'?error.notionRetryAfter:error.code==='NOTES_RATE_LIMIT'?60:loginRetryAfter(error)));
        if(status===503) response.headers.set('Retry-After','1');
      } catch {
        // Only the old error renderer failed; never inspect the secondary error.
        response=Response.json({error:{code:'INTERNAL_ERROR',message:'服务暂时不可用'},request_id:trace.rid},{status:500});
      }
    }
    response=withRequestId(response,trace);
    // 登录用着自动顺延：总闸改了到期时间，这里把 cookie 的有效期也续上（回应自己要清 cookie 的不动）。
    if(trace.setCookie&&!response.headers.has('Set-Cookie'))response.headers.append('Set-Cookie',trace.setCookie);
    if(response.ok&&trace.fallbackProvider)response.headers.set('X-AI-Fallback',trace.fallbackProvider);
    if(!response.headers.has('Cache-Control')) response.headers.set('Cache-Control','no-store');
    for(const [key,value] of Object.entries({
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
      // A page that brings its own policy (the Claude connector's approval page) keeps it.
      'Content-Security-Policy':response.headers.get('Content-Security-Policy')||"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Permissions-Policy':'camera=(), microphone=(self), geolocation=()',
    })) response.headers.set(key,value);
    if(response.ok&&trace.defer&&env.DB)flushReads(env.DB,trace.defer);
    if(response.status===500) logServerFailure(trace,caughtError,!didThrow);
    return response;
  },
};
