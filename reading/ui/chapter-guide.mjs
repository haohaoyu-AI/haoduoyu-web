import {sentences} from './translation.mjs';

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
  async function reserve(list,read,prefs,replace,privateRows,consent){
    const id=await chapter;
    const mode=[prefs.mode,prefs.mode==='智能'?[]:prefs.chosen];
    const keys=await Promise.all(list.map(span=>digest([id,mode,indices.get(span),span.textContent])));
    // 授权联系个人资料的结果只活在本次阅读内，重新检查每一批的授权。
    if(privateRows){
      const hits=keys.map(key=>{
        const saved=privateRows.get(key);
        return !replace&&saved?.valid()?saved.row:null;
      });
      if(read||hits.some(Boolean))return {hits};
      return {finish(rows){
        rows.forEach((row,i)=>{if(!row||!consent?.valid())return;
          privateRows.set(keys[i],{row,valid:consent.valid});
          if(privateRows.size>2048)privateRows.delete(privateRows.keys().next().value);});
        return {ok:true};
      }};
    }
    const call=data=>archive({chapter:id,keys,...data});
    const result=await call({action:read?'read':replace?'replace':'claim'});
    return {...result,finish:result.token?rows=>call({action:'finish',token:result.token,rows}):null};
  }
  return {root,batch,reserve,retry:()=>{cursor=0;},
    clear:async()=>archive({chapter:await chapter,action:'clear'}),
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
