import {sentences} from './translation.mjs';

// 最近读过的普通译注只在同账号已验证、请求断网时备用。云端空值与清章均清理本机。
function localRows(id,entries){
  const name='hdy-guide-recent-v2';
  try{
    const now=Date.now();
    const rows=new Map(JSON.parse(localStorage.getItem(name)||'[]').filter(([,item])=>
      item.until>now&&!(entries===null&&item.id===id)));
    for(const [key,row] of entries||[]){
      rows.delete(key);
      if(row)rows.set(key,{id,row,until:now+7*86400000});
    }
    while(rows.size>256)rows.delete(rows.keys().next().value);
    if(entries!==undefined)localStorage.setItem(name,JSON.stringify([...rows]));
    return new Map([...rows].filter(([,item])=>item.id===id).map(([k,v])=>[k,v.row]));
  }catch{return new Map();}
}

async function digest(data){
  const bytes=new TextEncoder().encode(JSON.stringify(data));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
}

// 只用一章的原文计算版本。显示偏好、模型及读者记忆均不进入持久键。
export function chapterGuide(root,scope,archive){
  const spans=Array.from(root.querySelectorAll('p > .sentence')).filter(s=>s.textContent.trim());
  const indices=new Map(spans.map((s,i)=>[s,i]));
  const chapter=digest([scope,Array.from(root.querySelectorAll('p'),p=>p.textContent)]);
  let cursor=0;
  function batch(attempts){
    const available=s=>!s.hasAttribute('data-covered')&&!(attempts.get(s)>=2);
    while(cursor<spans.length&&!available(spans[cursor]))cursor++;
    const list=[];
    let size=0;
    for(let i=cursor;i<spans.length&&list.length<16;i++){
      const s=spans[i];
      if(!available(s))continue;
      size+=s.textContent.length;
      if(size>1500&&list.length)break;
      list.push(s);
    }
    return list;
  }
  async function reserve(list,read,prefs,replace){
    const id=await chapter;
    const mode=[prefs.mode,prefs.mode==='智能'?[]:prefs.chosen];
    const keys=await Promise.all(list.map(span=>digest([id,mode,indices.get(span),span.textContent])));
    const call=data=>archive({chapter:id,keys,...data});
    let result;
    try{
      result=await call({action:read?'read':replace?'replace':'claim'});
    }catch(error){
      if(!error.offline||replace)throw error;
      const saved=localRows(id);
      const hits=keys.map(key=>saved.get(key)??null);
      if(!hits.some(Boolean))throw error;
      return {hits};
    }
    if(result.disabled)localRows(id,null);
    else if(result.hits&&!result.busy)localRows(id,keys.map((key,i)=>[key,result.hits[i]]));
    return {...result,finish:result.token?async rows=>{
      const saved=await call({action:'finish',token:result.token,rows});
      if(saved.ok)localRows(id,keys.map((key,i)=>[key,rows[i]]).filter(([,row])=>row));
      return saved;
    }:null};
  }
  return {root,batch,reserve,opening:span=>indices.get(span)<16,retry:()=>{cursor=0;},
    async clear(){
      const id=await chapter;
      await archive({chapter:id,action:'clear'});
      localRows(id,null);
    },
    progress(){
      const n=spans.filter(s=>s.hasAttribute('data-covered')).length;
      return Math.floor(100*n/(spans.length||1))+'% · '+n+'/'+spans.length+' 句';
    }};

}

export function detachedChapter(paragraphs){
  const root=document.createElement('article');
  for(const line of paragraphs){
    const p=document.createElement('p');
    for(const part of sentences(line)){
      const s=document.createElement('span');
      s.className='sentence';
      s.textContent=part;
      p.append(s);
    }
    root.append(p);
  }
  return root;
}

// 视口由调用方先取。跳读到章末时先铺好下一章开头，再补本章远处的缺口。
export function backgroundBatch(current,next,attempts){
  const first=next?.batch(attempts);
  if(first?.length&&next.opening(first[0]))return {target:next,batch:first};
  const batch=current.batch(attempts);
  return batch.length||!first?.length?{target:current,batch}:{target:next,batch:first};
}
