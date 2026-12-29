// Route adapter for the existing Workbench. No test session, preview host or credentials here.
import {admit,loginRequired} from '../src/site-login.mjs';
import {csrfFor,digest,equalSecret,originFor,requireOrigin} from '../src/security.mjs';
import {handleReading} from './server/index.mjs';
import {memoryCurrent} from './server/preferences.mjs';
import {driveReady} from './server/drive.mjs';
import {deskPath,handleDesk,syncReady} from './server/sync.mjs';
import {finderPath,handleFinderDesk} from './server/finder.mjs';

function problem(status) {
  return Response.json({error:'reading_unavailable'}, {status});
}
async function route(request,env) {
  const url = new URL(request.url);
  if (env.READING_ENABLED !== '1' || !loginRequired(env) || !url.pathname.startsWith('/api/reading/')) return problem(404);
  // 东京收件程序不登录，凭它自己的密钥来取。网页带着登录走不到这里。
  if (url.pathname === deskPath) return handleDesk(request,env);
  if (url.pathname === finderPath) return handleFinderDesk(request,env);
  const origin = originFor(env);
  if (url.origin !== origin || url.search || request.headers.has('authorization')) return problem(403);
  const {session,state,cookie} = await admit(env.DB,request,'/reading',env,origin);
  if (!session?.userId || state?.initialized !== 1) return problem(403);
  const ownerId = session.userId;
  const scope = digest('reading:'+ownerId);
  const path = url.pathname.slice('/api/reading/'.length);
  const token = /(?:^|;\s*)matrix_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('cookie')||'')?.[1];
  if (!token || !equalSecret(session.hash,digest(token))) return problem(401);
  if (path === 'session' && request.method === 'GET') {
    const refs=request.headers.get('x-reading-memory');
    const consent=refs===null?{}:{memoryCurrent:equalSecret(request.headers.get('x-reading-owner'),scope)&&await memoryCurrent(env,ownerId,refs)};
    return Response.json({scope,...consent, csrf:csrfFor(token),sync:!!env.READING_DB,drive:driveReady(env),records:syncReady(env,ownerId)}, {headers: cookie ? {'Set-Cookie':cookie} : {}});
  }
  if (!equalSecret(request.headers.get('x-reading-owner'),scope)) return problem(403);
  if (request.method !== 'GET') {
    requireOrigin(request,origin);
    if (request.method !== 'PUT' || !equalSecret(request.headers.get('x-csrf-token'),csrfFor(token))) return problem(403);
  }
  return handleReading(request, env, {ownerId});
}
export async function handleReadingAPI(request,env) {
  let result;
  try {result = await route(request,env);}
  catch (err) {result = problem([401,403,404].includes(err.status) ? err.status : 503);}
  const headers = new Headers(result.headers);
  headers.set('Cache-Control','private, no-store');
  headers.set('X-Content-Type-Options','nosniff');
  headers.set('Cross-Origin-Resource-Policy','same-origin');
  headers.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; sandbox");
  return new Response(result.body,{status:result.status,headers});
}
