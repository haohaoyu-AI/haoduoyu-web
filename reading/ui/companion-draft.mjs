// 每次输入同步落盘，不依赖关页时是否还有机会完成异步事务。
export function draftStore(scope,warn){
  const prefix='hdy-reader-draft:'+scope+':';
  function list(){
    try{
      return Object.keys(localStorage).filter(k=>k.startsWith(prefix)).map(key=>{
        const raw=localStorage.getItem(key);
        return {...JSON.parse(raw),raw,key};
      }).filter(d=>d.note?.source).sort((a,b)=>b.time-a.time);
    }catch{warn();return [];}
  }
  function edit(previous){
    let key=previous?.key||prefix+crypto.randomUUID(),raw=previous?.raw??null;
    return {
      put(note,sentence){
        try{
          // 同一个草稿已在另一个标签页修改，分开留存。
          if(localStorage.getItem(key)!==raw)key=prefix+crypto.randomUUID();
          const next=JSON.stringify({note,sentence,time:Date.now()});
          localStorage.setItem(key,next);
          raw=next;
          return true;
        }catch{warn();return false;}
      },
      remove(){
        if(raw===null)return;
        try{
          if(localStorage.getItem(key)===raw)localStorage.removeItem(key);
          raw=null;
        }catch{warn();}
      }
    };
  }
  return {list,edit};
}
