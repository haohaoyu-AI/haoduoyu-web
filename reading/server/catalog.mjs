import {bodyFor} from '../../src/security.mjs';
import {json} from './http.mjs';

// 只传本人提交的检索词。来源、链接、返回字段都限定在这里，不转发身份、笔记或阅读上下文。
async function lookup(endpoint,params,signal){
  const url=new URL(endpoint);
  url.search=new URLSearchParams(params);
  const response=await fetch(url,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
    headers:{Accept:'application/json','User-Agent':'HaoduoyuReading/1.0 (https://haoduoyu.xyz/reading/)'},signal});
  if(!response.ok||!response.body)throw Error();
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let size=0,text='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      if((size+=value.length)>160000)throw Error();
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }finally{await reader.cancel().catch(()=>{});}
}
const clean=s=>typeof s==='string'?s.replace(/[\x00-\x1f]/g,' ').trim().slice(0,140):'';
const sources={
  async wikisource(q,signal){
    const data=await lookup('https://zh.wikisource.org/w/api.php',{action:'query',format:'json',list:'search',srsearch:'intitle:'+q,srnamespace:0,srlimit:16,srprop:''},signal);
    return data.query.search.filter(b=>Number.isSafeInteger(b.pageid)&&b.pageid>0&&clean(b.title)&&!b.title.includes('/')).slice(0,6)
      .map(b=>({title:clean(b.title),author:'',id:String(b.pageid),via:'wikisource'}));
  },
  async openlibrary(q,signal){
    const data=await lookup('https://openlibrary.org/search.json',{q,fields:'key,title,author_name,first_publish_year',limit:6},signal);
    return data.docs.slice(0,6).filter(b=>/^\/works\/OL\d{1,14}W$/.test(b.key)&&clean(b.title))
      .map(b=>({title:clean(b.title),author:clean(b.author_name?.[0]),year:Number.isSafeInteger(b.first_publish_year)?String(b.first_publish_year):'',id:b.key.split('/').pop(),via:'openlibrary'}));
  }
};
export async function catalog(request){
  if(request.method!=='PUT')return json({error:'METHOD'},405);
  const body=await bodyFor(request);
  if(typeof body?.q!=='string'||Object.keys(body).length!==1||!body.q.trim()||body.q.length>80||/[\u0000-\u001f\u007f]/.test(body.q))
    return json({error:'QUERY'},400);
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5500)]),at=Object.keys(sources);
  const results=await Promise.allSettled(at.map(key=>sources[key](body.q.trim(),signal)));
  const exact=name=>name.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'');
  const keyword=exact(body.q);
  const found=results.flatMap(r=>r.value||[]),seen=new Set();
  const books=found.filter(b=>{
    const key=JSON.stringify([b.via,b.title,b.author,b.year]);
    if(seen.has(key))return false;
    seen.add(key);
    return true;
  });
  const rank=b=>exact(b.title)===keyword?0:b===found[0]?1:2;
  books.sort((a,b)=>rank(a)-rank(b));
  return json({books,down:at.filter((_,i)=>results[i].status==='rejected')});
}
