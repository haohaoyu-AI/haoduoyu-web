import {bodyFor} from '../../src/security.mjs';
import {json} from './http.mjs';

// 搜新书仅使用授权服务端的 Z-Library 桥接（ZLIB_BRIDGE_URL + ZLIB_BRIDGE_TOKEN）。
// 仅传本人提交的检索词/筛选或所选书号，绝不向前端暴露凭据或密钥，不接入其他书源或付费服务。
const ZLIB_ID_RE=/^\d+:[a-z0-9]{1,32}$/i;
const VALID_LANGS=new Set(['','中文','英文','chinese','english']);
const VALID_EXTS=new Set(['','epub','pdf','mobi','txt']);
const clean=s=>typeof s==='string'?s.replace(/[\u0000-\x1f\u007f]/g,' ').trim().slice(0,200):'';

async function callBridge(env,path,payload,signal,timeoutMs=18000) {
  const base=typeof env?.ZLIB_BRIDGE_URL==='string'?env.ZLIB_BRIDGE_URL.replace(/\/+$/,''):'';
  const token=typeof env?.ZLIB_BRIDGE_TOKEN==='string'?env.ZLIB_BRIDGE_TOKEN:'';
  if(!base||token.length<16)return {ok:false,status:503,error:'ZLIB_UNAVAILABLE'};
  const combined=AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]);
  try {
    const res=await fetch(base+path,{
      method:'POST',
      credentials:'omit',
      redirect:'error',
      referrerPolicy:'no-referrer',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify(payload),
      signal:combined,
    });
    const data=await res.json().catch(()=>null);
    if(!res.ok||!data)return {ok:false,status:res.status===429?429:503,error:data?.error||'ZLIB_UNAVAILABLE'};
    return {ok:true,data};
  } catch {
    return {ok:false,status:503,error:'ZLIB_UNAVAILABLE'};
  }
}

export async function catalog(request,env) {
  if(request.method==='PUT') {
    const body=await bodyFor(request);
    if(!body||typeof body!=='object'||Array.isArray(body))return json({error:'QUERY'},400);
    const allowed=new Set(['q','lang','ext','page']);
    if(Object.keys(body).some(k=>!allowed.has(k)))return json({error:'QUERY'},400);
    if(typeof body.q!=='string'||!body.q.trim()||body.q.length>80||/[\u0000-\x1f\u007f]/.test(body.q))
      return json({error:'QUERY'},400);
    const lang=typeof body.lang==='string'?body.lang.trim():'';
    const ext=typeof body.ext==='string'?body.ext.trim().toLowerCase():'';
    const page=body.page===undefined?1:Number(body.page);
    if(!VALID_LANGS.has(lang)||!VALID_EXTS.has(ext)||!Number.isSafeInteger(page)||page<1||page>20)
      return json({error:'QUERY'},400);
    const res=await callBridge(env,'/search',{q:body.q.trim(),lang,ext,page},request.signal,18000);
    if(!res.ok)return json({error:res.error,source:'zlib',books:[],down:['zlib']},res.status);
    const books=(Array.isArray(res.data.books)?res.data.books:[])
      .filter(b=>b&&typeof b.id==='string'&&ZLIB_ID_RE.test(b.id)&&clean(b.title))
      .slice(0,25)
      .map(b=>({
        id:b.id,
        title:clean(b.title),
        author:clean(b.author),
        year:clean(b.year).slice(0,10),
        language:clean(b.language).slice(0,20),
        format:clean(b.format).toUpperCase().slice(0,10)||'EPUB',
        size:clean(b.size).slice(0,30),
        via:'zlib',
      }));
    return json({source:'zlib',books,page:Number(res.data.page)||page,totalPages:Number(res.data.totalPages)||1,down:[]});
  }
  if(request.method==='POST') {
    const body=await bodyFor(request);
    if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.id!=='string'||!ZLIB_ID_RE.test(body.id))
      return json({error:'INVALID_ID'},400);
    const res=await callBridge(env,'/download',{id:body.id},request.signal,60000);
    if(!res.ok)return json({error:res.error},res.status);
    if(typeof res.data.contentBase64!=='string'||!res.data.contentBase64)
      return json({error:'DOWNLOAD_FAILED'},502);
    return json({
      status:'saved',
      book:{
        id:'zlib:'+body.id,
        zlibId:body.id,
        title:clean(body.title)||clean(res.data.name),
        author:clean(body.author),
        format:clean(body.format).toUpperCase()||'EPUB',
        filename:clean(res.data.name)||('book.'+(clean(body.format).toLowerCase()||'epub')),
        size:Number(res.data.size)||0,
        contentBase64:res.data.contentBase64,
      },
    });
  }
  return json({error:'METHOD'},405);
}
