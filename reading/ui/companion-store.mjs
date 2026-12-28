// 独立于书房进度库。每次写入在同一事务内比较版本，防止另一窗口覆盖刚改的笔记。
// 本人删过的笔记编号，等同步时告诉云盘。不带第二个参数是读，带上就是把这些划掉。
export function gone(scope,done){
  const key='hdy-reading-gone-'+scope;
  let list=[];
  try{list=JSON.parse(localStorage.getItem(key)||'[]').filter(id=>typeof id==='string');}catch{/* 当作没有 */}
  if(!done)return list;
  const left=list.filter(id=>!done.includes(id));
  if(left.length!==list.length)try{localStorage.setItem(key,JSON.stringify(left));}catch{/* 下次再划 */}
}
function forget(scope,id){
  const key='hdy-reading-gone-'+scope;
  try{localStorage.setItem(key,JSON.stringify([...new Set([...gone(scope),id])]));}catch{/* 存不下就只在本机删 */}
}
// keep：同步写回来的，保留原来的修改时间，也不算本人删的。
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
        if(change?.remove&&!change.keep)forget(scope,change.note.id);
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
            result={...note,revision:note.revision+1,updated:change.keep?note.updated:Date.now()};
            store.put(result);
          }
        }catch{cancel();}
      };
    });
  }finally{db.close();}
}
