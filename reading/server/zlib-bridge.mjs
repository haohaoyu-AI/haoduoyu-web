// 授权服务端 Z-Library 桥接（仅在授权宿主进程运行，调用已安装的 zlib CLI，绝不向前端暴露凭据）。
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,mkdir} from 'node:fs/promises';
import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';

const run=promisify(execFile);
export const ZLIB_ID_RE=/^\d+:[a-z0-9]{1,32}$/i;
const VALID_EXTS=new Set(['epub','pdf','mobi','txt']);
const LANG_MAP={
  '中文':'chinese',chinese:'chinese',zh:'chinese',
  '英文':'english',english:'english',en:'english',
};

function normalizeLang(raw) {
  const s=String(raw||'').trim().toLowerCase();
  if(s.includes('chinese')||s.includes('中文')||s==='zh')return '中文';
  if(s.includes('english')||s.includes('英文')||s==='en')return '英文';
  return String(raw||'').trim().slice(0,20);
}

function langMatches(bookLang,filterLang) {
  if(!filterLang)return true;
  const target=LANG_MAP[String(filterLang).trim().toLowerCase()];
  if(!target)return true;
  const got=String(bookLang||'').trim().toLowerCase();
  if(target==='chinese')return got.includes('chinese')||got.includes('中文')||got==='zh';
  if(target==='english')return got.includes('english')||got.includes('英文')||got==='en';
  return true;
}

async function execZlib(args,{timeout=25000,retries=0}={}) {
  let lastErr;
  for(let attempt=0;attempt<=retries;attempt++) {
    try {
      const {stdout}=await run('zlib',args,{timeout,maxBuffer:4*1024*1024,env:process.env});
      const text=String(stdout||'').trim();
      if(!text)throw Object.assign(new Error('EMPTY_RESPONSE'),{code:'UPSTREAM_ERROR'});
      return JSON.parse(text);
    } catch(err) {
      lastErr=err;
      const msg=String(err?.stderr||err?.message||'');
      if(attempt<retries&&/\b(502|503|504)\b/.test(msg)) {
        await new Promise(r=>setTimeout(r,600*(attempt+1)));
        continue;
      }
      if(err?.code===3)throw Object.assign(new Error('ZLIB_AUTH_REQUIRED'),{code:'ZLIB_AUTH_REQUIRED',status:503});
      if(err?.code===4)throw Object.assign(new Error('ZLIB_NETWORK_ERROR'),{code:'ZLIB_NETWORK_ERROR',status:503});
      throw Object.assign(new Error('ZLIB_FAILED'),{code:err?.code||'ZLIB_FAILED',status:502,detail:msg.slice(0,200)});
    }
  }
  throw lastErr;
}

export async function searchZlib({q,lang='',ext='',page=1,count=15}={}) {
  const query=String(q||'').trim();
  if(!query||query.length>80)throw Object.assign(new Error('QUERY'),{status:400,code:'QUERY'});
  const cleanExt=String(ext||'').trim().toLowerCase();
  const args=['search',query,'--json','--count',String(Math.min(Math.max(Number(count)||15,1),25))];
  if(Number.isSafeInteger(page)&&page>1&&page<=20)args.push('--page',String(page));
  if(cleanExt&&VALID_EXTS.has(cleanExt))args.push('--ext',cleanExt);
  const data=await execZlib(args,{timeout:20000,retries:2});
  const rawBooks=Array.isArray(data?.books)?data.books:[];
  const books=[];
  for(const b of rawBooks) {
    if(!b||typeof b.id!=='string'||!ZLIB_ID_RE.test(b.id))continue;
    if(!langMatches(b.language,lang))continue;
    const fmt=String(b.extension||'').trim().toLowerCase();
    if(cleanExt&&VALID_EXTS.has(cleanExt)&&fmt!==cleanExt)continue;
    books.push({
      id:b.id,
      title:String(b.name||b.title||'').trim().slice(0,200),
      author:Array.isArray(b.authors)?b.authors.join(', ').slice(0,200):String(b.author||'').trim().slice(0,200),
      year:String(b.year||'').trim().slice(0,10),
      language:normalizeLang(b.language),
      format:fmt.toUpperCase()||'EPUB',
      size:String(b.size||'').trim().slice(0,30),
    });
  }
  return {
    source:'zlib',
    books,
    page:Number(data?.page)||page,
    totalPages:Number(data?.total_pages)||1,
  };
}

export async function downloadZlib(id,dir) {
  if(typeof id!=='string'||!ZLIB_ID_RE.test(id))throw Object.assign(new Error('INVALID_ID'),{status:400,code:'INVALID_ID'});
  const profile=await execZlib(['profile','--json'],{timeout:15000,retries:0});
  if(profile?.quota_known===true&&Number(profile?.daily_remaining)===0) {
    throw Object.assign(new Error('QUOTA_EXHAUSTED'),{status:429,code:'QUOTA_EXHAUSTED'});
  }
  await mkdir(dir,{recursive:true});
  const result=await execZlib(['download',id,'--dir',dir,'--json'],{timeout:60000,retries:0});
  if(!result?.path)throw Object.assign(new Error('DOWNLOAD_FAILED'),{status:502,code:'DOWNLOAD_FAILED'});
  const bytes=await readFile(result.path);
  return {
    id:result.id||id,
    name:result.name||'',
    path:result.path,
    size:bytes.byteLength,
    bytes,
  };
}

function safeEqual(a,b) {
  const ba=Buffer.from(String(a||'')),bb=Buffer.from(String(b||''));
  return ba.length===bb.length&&timingSafeEqual(ba,bb);
}

export function createZlibBridgeServer({token,downloadDir='/tmp/hdy-zlib-isolated'}) {
  if(!token||token.length<16)throw new Error('ZLIB_BRIDGE_TOKEN must be >=16 chars');
  return http.createServer(async(req,res)=>{
    const send=(status,obj)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      res.end(JSON.stringify(obj));
    };
    if(!safeEqual(req.headers.authorization,'Bearer '+token))return send(401,{error:'UNAUTHORIZED'});
    if(req.method!=='POST')return send(405,{error:'METHOD_NOT_ALLOWED'});
    let raw='';
    for await (const chunk of req) {
      raw+=chunk;
      if(raw.length>16384)return send(413,{error:'TOO_LARGE'});
    }
    let body={};
    try {body=JSON.parse(raw||'{}');} catch {return send(400,{error:'INVALID_JSON'});}
    try {
      if(req.url==='/search') {
        const data=await searchZlib(body);
        return send(200,data);
      }
      if(req.url==='/download') {
        const dl=await downloadZlib(body.id,downloadDir);
        return send(200,{
          id:dl.id,name:dl.name,size:dl.size,
          contentBase64:dl.bytes.toString('base64'),
        });
      }
      return send(404,{error:'NOT_FOUND'});
    } catch(err) {
      return send(err?.status||502,{error:err?.code||'ZLIB_ERROR'});
    }
  });
}
