import {transferFor} from './mcp-transfer-tools.mjs';
import {driveId} from '../shared/drive-archive.mjs';
import {digest,fail} from './security.mjs';

// Only the login gate can register a request, after checking the owner-bound service key.
// No browser session, synthetic Origin, CSRF header or permission inherited by a nested request.
const grants=new WeakMap();
export const museGrant=request=>grants.get(request);
const id='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const path=pattern=>new RegExp('^/'+pattern.replaceAll(':id',id)+'$');
const review='review/(?:articles|snapshots|reports|benchmark-accounts|benchmark-articles|notes|account-health)';
const methods=new Map([
  ['GET',[
    'assistant/me','assistant/week','assistant/voice-summaries','diary-titles/[0-9]{4}-[0-9]{2}-[0-9]{2}','daily-scores','todos','unscheduled-todos(?:/:id)?','note-entries(?:/(?:dates|month|labels|:id))?',
    'ai-reports','review/overview',review+'(?:/:id)?','review/ai/tags',
    'diary-inputs/[0-9]{4}-[0-9]{2}-[0-9]{2}',
    'drive-archive/diaries(?:/[A-Za-z0-9_-]+)?',
    'drive-archive/recordings(?:/[A-Za-z0-9_-]+(?:/audio/:id)?)?',
    'recordings(?:/:id(?:/(?:segments/[0-9]+/)?audio)?)?',
  ].map(path)],
  ['POST',['note-entries/:id/move','todos','unscheduled-todos','unscheduled-todos/:id/(?:move|complete-today)',
    'review/(?:drafts|publications|articles)','assistant/diary-additions','assistant/voice-summaries'].map(path)],
  ['PUT',['diary-titles/[0-9]{4}-[0-9]{2}-[0-9]{2}','note-entries/:id','ai-reports/:id',review+'/:id','review/ai/tags',
    'review/(?:snapshots|benchmark-articles):batch','diary-inputs/[0-9]{4}-[0-9]{2}-[0-9]{2}'].map(path)],
  ['PATCH',['todos/:id(?:/(?:note|text))?','unscheduled-todos/:id(?:/period)?',
    'ai-reports/:id',review+'/:id'].map(path)],
]);
// 已登录模式下，MCP 的新旧连接共用业务权限。独立服务钥匙仍只走上面的 methods。
// 删除站内录音只能移到最近删除，不开放永久清除、覆盖原始转写、改原声文件或 Drive 删除。
const life=new Map([
  ['GET',['assistant/me','assistant/week','assistant/days','assistant/heart-dialogue','assistant/day-line','assistant/weekly','assistant/monthly','assistant/yearly','assistant/voice-summaries','assistant/text-replace',
    'diary-titles/[0-9]{4}-[0-9]{2}-[0-9]{2}','diary-inputs/[0-9]{4}-[0-9]{2}-[0-9]{2}','daily-scores',
    'drive-archive/diaries(?:/[A-Za-z0-9_-]+)?','drive-archive/recordings(?:/[A-Za-z0-9_-]+)?','recordings(?:/:id)?','ai-reports'].map(path)],
  ['POST',['assistant/recording-work','recordings/:id/restore','assistant/diary-body','assistant/heart-dialogue','assistant/weekly','assistant/monthly','assistant/yearly','assistant/recording-date','assistant/voice-summaries','assistant/text-replace','assistant/diary-additions','assistant/diary-delivery','note-entries/:id/move'].map(path)],
  ['PUT',['diary-titles/[0-9]{4}-[0-9]{2}-[0-9]{2}','ai-reports/:id','assistant/day-line'].map(path)],
  ['PATCH',['recordings/:id','ai-reports/:id','assistant/heart-dialogue','note-entries/:id/text'].map(path)],
  ['DELETE',['recordings/:id','ai-reports/:id',review+'/:id','review/playbooks/:id',
    '(?:accounts|articles|observations|daily-metrics)/[A-Za-z0-9_~-][A-Za-z0-9_.~-]*'].map(path)],
]);
export const lifeRoute=(method,route)=>Boolean(method==='POST'&&transferFor(route)||life.get(method)?.some(rule=>rule.test(route)));
function closed(request,route,env,open) {
  const url=new URL(request.url);
  return env.LOGIN_REQUIRED!=='1'||url.origin!==env.SITE_ORIGIN||request.headers.has('cookie')||
    request.headers.has('origin')||!open||
    url.searchParams.has('deleted')||url.searchParams.has('include_deleted')||
    (/^\/(?:drive-archive|diary-inputs|diary-titles)\//.test(route)&&env.DIARY_PAGE!=='1')||
    (route.startsWith('/assistant/')&&route!=='/assistant/me'&&env.DIARY_PAGE!=='1')||
    (route==='/daily-scores'&&env.DIARY_PAGE!=='1')||
    (route.startsWith('/drive-archive/recordings')&&env.RECORDING_LIBRARY!=='1');
}
/** 只有 mcp.mjs 在核过连接器钥匙、范围和主人以后调用。请求是进程里新建的，外面发来的请求拿不到这个登记。 */
export function lifeRequest(url,init,env,key,userId,binding) {
  const request=new Request(url,init),route=new URL(url).pathname.slice('/api/v1'.length);
  if(closed(request,route,env,lifeRoute(request.method,route)))throw fail(403,'FORBIDDEN','这个接口不对生活助理开放');
  grants.set(request,Object.freeze({userId,expires:0,binding,id:key.id,name:key.name,permissions:key.permissionsJson,
    method:request.method,route,mcp:true}));
  return request;
}
export function museRequest(request,route,env,key,info) {
  if(closed(request,route,env,methods.get(request.method)?.some(rule=>rule.test(route))))
    throw fail(403,'FORBIDDEN','助理未获此权限，请用独立服务请求');
  const headers=new Headers();
  for(const name of ['content-type','range','x-note-labels-version'])
    if(request.headers.has(name))headers.set(name,request.headers.get(name));
  const clean=new Request(request,{headers});
  grants.set(clean,Object.freeze({...info,id:key.id,name:key.name,permissions:key.permissions_json,method:request.method,route}));
  return clean;
}

export function assistantInfo(kind) {
  const parsed=/^assistant:([a-f0-9-]{36}):(0|[1-9]\d{12}):(-|[a-f0-9]{64})$/.exec(kind);
  return parsed && {userId:parsed[1],expires:Number(parsed[2]),binding:parsed[3]};
}

export function diaryDrive(env,owner) {
  let config;
  try {config=JSON.parse(env.MUSE_DIARY_DRIVE);} catch {}
  if(env.DIARY_PAGE!=='1'||env.DRIVE_ARCHIVE_PRIVATE_READ!=='1'||!(env.DRIVE_ARCHIVE_SYNC_TOKEN?.length>=32)||
    config?.owner!==owner||!['client_id','client_secret','refresh_token','folder'].every(
      name=>typeof config[name]==='string'&&config[name].trim())||!driveId.test(config.folder)||
      (config.reader_email!==undefined&&!/^[^@\s]+@[^@\s]+$/.test(config.reader_email)))return null;
  return config;
}
export function driveBinding(env,owner) {
  const config=diaryDrive(env,owner);
  return config?digest(JSON.stringify([owner,config.folder,config.client_id,config.reader_email??null])):'-';
}
export const diaryActor=grant=>grant.session?
  {kind:'session',id:grant.userId,tokenHash:grant.session}:{kind:'public',id:grant.userId,grant};
