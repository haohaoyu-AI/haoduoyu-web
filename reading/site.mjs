// Workbench entry point. No development sessions, private file paths or user data.
import {Buffer} from 'node:buffer';
import packed from './site-assets.json' with {type:'json'};
import {handleReadingAPI} from './gateway.mjs';

const types={webp:'image/webp',jpg:'image/jpeg',png:'image/png',js:'text/javascript; charset=utf-8',mjs:'text/javascript; charset=utf-8',
  css:'text/css; charset=utf-8',svg:'image/svg+xml',html:'text/html; charset=utf-8',
  ttf:'font/ttf',pfb:'application/octet-stream',bcmap:'application/octet-stream',icc:'application/octet-stream'};
const unavailable=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});
const hex=array=>Buffer.from(array).toString('hex');
async function extraBytes(name,signal){
  const [bytes,hash]=packed.extra[name];
  const path='pdfjs-dist@'+packed.pdfVersion+'/'+name.slice(6);
  for(const base of ['https://cdn.jsdelivr.net/npm/','https://unpkg.com/']){
    if(signal.aborted)break;
    try{
      const response=await fetch(base+path,{redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
        signal:AbortSignal.any([signal,AbortSignal.timeout(7000)]),cf:{cacheEverything:true,cacheTtlByStatus:{200:604800}}});
      if(!response.ok||!response.body||Number(response.headers.get('content-length'))>bytes) {
        await response.body?.cancel(); continue;
      }
      const content=new Uint8Array(bytes);
      let size=0;
      for await(const chunk of response.body){
        if(size+chunk.length>bytes){size=-1;break;}
        content.set(chunk,size);
        size+=chunk.length;
      }
      if(size===bytes&&hex(await crypto.subtle.digest('SHA-256',content))===hash)return content;
    }catch{/* Only known, verified font and character-map bytes may be returned. */}
  }
  return null;
}
export async function readingSite(request,env,path){
  if(env.READING_ENABLED==='0')return unavailable(404);
  if(path.startsWith('/api/reading/'))return handleReadingAPI(request,{...env,READING_ENABLED:'1'});
  if(!['GET','HEAD'].includes(request.method))return unavailable(405);
  if(path==='/reading')return new Response(null,{status:302,headers:{Location:'/reading/'}});
  const name=path.slice('/reading/'.length)||'index.html';
  const local=Object.hasOwn(packed.files,name);
  if(!local&&!Object.hasOwn(packed.extra,name))return unavailable(404);
  const [source,hash]=local?packed.files[name]:packed.extra[name];
  const ext=name.split('.').pop();
  const headers={
    'Content-Type':types[ext]||'text/plain; charset=utf-8',
    'Cross-Origin-Resource-Policy':'same-origin',
    'Cache-Control':ext==='html'?'no-store':'no-cache',
    ETag:'"'+hash+'"'
  };
  if(ext!=='html'&&request.headers.get('If-None-Match')===headers.ETag)return new Response(null,{headers,status:304});
  if(request.method==='HEAD')return new Response(null,{headers});
  const body=local?(/\.(?:bcmap|ttf|pfb|icc|jpg|png|webp)$/i.test(name)?Buffer.from(source,'base64'):source)
    :await extraBytes(name,request.signal);
  return body?new Response(body,{headers}):unavailable(503);
}
