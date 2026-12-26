// Route adapter for the existing Workbench. No test session, preview host or credentials here.
import {admit,loginRequired} from '../src/site-login.mjs';
import {csrfFor,digest,equalSecret,originFor,requireOrigin} from '../src/security.mjs';
import {handleReading} from './server/index.mjs';
import {getPublicBook} from './library/source.mjs';

function problem(status) {
  return Response.json({error:'reading_unavailable'}, {status});
}
async function route(request,env) {
  const url = new URL(request.url);
  if (env.READING_ENABLED !== '1' || !loginRequired(env) || !url.pathname.startsWith('/api/reading/')) return problem(404);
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
    return Response.json({scope, csrf:csrfFor(token),sync:!!env.READING_DB,drive:!!env.READING_DRIVE}, {headers: cookie ? {'Set-Cookie':cookie} : {}});
  }
  if (!equalSecret(request.headers.get('x-reading-owner'),scope)) return problem(403);
  if (request.method !== 'GET') {
    requireOrigin(request,origin);
    if (request.method !== 'PUT' || !equalSecret(request.headers.get('x-csrf-token'),csrfFor(token))) return problem(403);
  }
  const match = /^public\/(lib-[a-z0-9-]{1,68})$/.exec(path);
  if (match && request.method === 'GET') return getPublicBook(match[1],{
    signal:request.signal,localLayout:request.headers.get('x-reading-layout')==='local'
  });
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
