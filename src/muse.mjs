import {fail} from './security.mjs';

// Only the login gate can register a request, after checking the owner-bound service key.
// No browser session, synthetic Origin, CSRF header or permission inherited by a nested request.
const grants=new WeakMap();
export const museGrant=request=>grants.get(request);
const id='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const path=pattern=>new RegExp('^/'+pattern.replaceAll(':id',id)+'$');
const review='review/(?:articles|snapshots|reports|benchmark-accounts|benchmark-articles|notes|account-health)';
const methods=new Map([
  ['GET',[
    'muse/week','diary-titles/[0-9]{4}-[0-9]{2}-[0-9]{2}','daily-scores','todos','unscheduled-todos(?:/:id)?','note-entries(?:/(?:dates|month|labels|:id))?',
    'ai-reports','review/overview',review+'(?:/:id)?','review/ai/tags',
    'diary-inputs/[0-9]{4}-[0-9]{2}-[0-9]{2}',
    'drive-archive/diaries(?:/[A-Za-z0-9_-]+)?',
    'drive-archive/recordings(?:/[A-Za-z0-9_-]+(?:/audio/:id)?)?',
    'recordings(?:/:id(?:/(?:segments/[0-9]+/)?audio)?)?',
  ].map(path)],
  ['POST',['note-entries/:id/move','todos','unscheduled-todos','unscheduled-todos/:id/(?:move|complete-today)',
    'review/(?:drafts|publications|articles)','muse/diary-additions'].map(path)],
  ['PUT',['diary-titles/[0-9]{4}-[0-9]{2}-[0-9]{2}','note-entries/:id','ai-reports/:id',review+'/:id','review/ai/tags',
    'review/(?:snapshots|benchmark-articles):batch','diary-inputs/[0-9]{4}-[0-9]{2}-[0-9]{2}'].map(path)],
  ['PATCH',['todos/:id(?:/(?:note|text))?','unscheduled-todos/:id(?:/period)?',
    'ai-reports/:id',review+'/:id'].map(path)],
]);
export function museRequest(request,route,env,key,userId) {
  const url=new URL(request.url);
  if(env.LOGIN_REQUIRED!=='1'||url.origin!==env.SITE_ORIGIN||request.headers.has('cookie')||
    request.headers.has('origin')||!methods.get(request.method)?.some(rule=>rule.test(route))||
    url.searchParams.has('deleted')||url.searchParams.has('include_deleted')||
    (/^\/(?:drive-archive|diary-inputs|diary-titles|muse)\//.test(route)&&env.DIARY_PAGE!=='1')||
    (route==='/daily-scores'&&env.DIARY_PAGE!=='1')||
    (route.startsWith('/drive-archive/recordings')&&env.RECORDING_LIBRARY!=='1'))
    throw fail(403,'FORBIDDEN','Muse 未获此权限，请用独立服务请求');
  const headers=new Headers();
  for(const name of ['content-type','range','x-note-labels-version'])
    if(request.headers.has(name))headers.set(name,request.headers.get(name));
  const clean=new Request(request,{headers});
  grants.set(clean,Object.freeze({id:key.id,userId,permissions:key.permissions_json}));
  return clean;
}
