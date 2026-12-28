// 独立于书房进度库。每次写入在同一事务内比较版本，防止另一窗口覆盖刚改的笔记。
export async function notes(scope,signal,change){
  if(!scope)throw new Error('未确认登录');
  signal.throwIfAborted();
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('hdy-companion-'+scope,1);
    req.onupgradeneeded=()=>req.result.createObjectStore('notes',{keyPath:'id'});
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  try{
    signal.throwIfAborted();
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('notes',change?'readwrite':'readonly');
      const store=tx.objectStore('notes');
      let result,conflict=false;
      const cancel=()=>{try{tx.abort();}catch{/* 已提交 */}};
      signal.addEventListener('abort',cancel,{once:true});
      tx.onabort=()=>{
        signal.removeEventListener('abort',cancel);
        reject(conflict?new Error('笔记已变化，请复制草稿后重新打开'):tx.error);
      };
      tx.oncomplete=()=>{
        signal.removeEventListener('abort',cancel);
        resolve(result);
      };
      if(!change){
        const req=store.getAll();
        req.onsuccess=()=>{result=req.result.sort((a,b)=>b.updated-a.updated);};
        return;
      }
      const {note,remove}=change;
      const req=store.get(note.id);
      req.onsuccess=()=>{
        if((req.result?.revision??0)!==note.revision){conflict=true;cancel();return;}
        try{
          if(remove)store.delete(note.id);
          else{
            result={...note,revision:note.revision+1,updated:Date.now()};
            store.put(result);
          }
        }catch{cancel();}
      };
    });
  }finally{db.close();}
}
