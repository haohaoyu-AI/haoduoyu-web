import {joinSeen} from '../merge.mjs';
function done(tx){
  return new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error||new Error('本机存储不可用'));
  });
}
export async function openStore(scope){
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('hdy-reading-'+scope,1);
    req.onupgradeneeded=()=>{
      for(const name of ['books','blobs','progress','prefs'])req.result.createObjectStore(name);
    };
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
  return {
    close:()=>db.close(),
    async put(entries) {
      const tx=db.transaction([...new Set(entries.map(([table])=>table))],'readwrite');
      for (const [table,key,value] of entries)tx.objectStore(table).put(value,key);
      await done(tx);
    },
    async get(table,key){
      const tx=db.transaction(table,'readonly');
      const store=tx.objectStore(table);
      const req=key===undefined?store.getAll():store.get(key);
      await done(tx);
      return req.result;
    },
    async drop(table,keys){
      const tx=db.transaction(table,'readwrite');
      for(const key of keys)tx.objectStore(table).delete(key);
      await done(tx);
    }
  };
}
export async function fileID(file){
  if(file.size>128*1024*1024)throw new Error('单本文件不能超过 128 MB');
  const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  return 'local-'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
export const empty = id=>({id,saved:false,chapter:0,offset:0,progress:0,updatedAt:0,revision:0});
const payload=({saved,chapter,offset,progress,revision})=>({saved,chapter,offset,progress,revision});
function wasApplied(item,attempt){
  return attempt && item.revision===attempt.revision+1 &&
    ['chapter','offset','progress','saved'].every(k=>item[k]===attempt[k]);
}
export function createSync({store,remote,notify,redraw,cloud=true,moved=()=>{}}){
  const items=new Map(), sending=new Map();
  let active=null, stopped=false;
  const read=id=>items.get(id)||empty(id);
  function accept(item){
    if(stopped)return;
    // 「读到过的最远处」只在本机记，云端回执里没有，换进来时别弄丢。
    const reach=item.reach||items.get(item.id)?.reach;
    if(reach)item={...item,reach};
    // 读过哪些段落只会越来越多，两台读过的合起来算。
    const seen=joinSeen(items.get(item.id)?.seen,item.seen);
    if(seen)item={...item,seen};
    items.set(item.id,item);
    void store.put([['progress',item.id,item]]).catch(()=>notify('设备空间不足，本机进度未保存'));
  }
  function conflict(row,local){
    const recovery=payload(local.recovery||local);
    accept({...row,recovery});
    notify('另一台设备已更新，重新打开这本书时可选择进度');
    redraw();
  }
  async function refresh() {
    if(!cloud){
      const rows=await store.get('progress');
      if(stopped)return;
      for(const row of rows)if(row.id!==active&&row.updatedAt>read(row.id).updatedAt)items.set(row.id,row);
      redraw();
      return;
    }
    const {items:records}=await remote('state');
    if(stopped)return;
    for(const row of records){
      const old=read(row.id);
      if(old.pending||sending.has(row.id)||row.revision<=old.revision)continue;
      if(row.id===active||old.recovery)conflict(row,old);
      else accept(row);
    }
    redraw();
    retry();
  }
  async function send(id){
    while(!stopped&&read(id).pending){
      const snapshot=read(id);
      // Keep the unacknowledged request stable even while new scrolls arrive.
      const attempt=snapshot.attempt||payload(snapshot);
      if(!snapshot.attempt)accept({...snapshot,attempt});
      let result;
      try{
        result=await remote('state/'+id,{method:'PUT',body:JSON.stringify(attempt),keepalive:true});
      }catch{
        if(!stopped)notify('进度暂存在本机，联网后再同步');
        return;
      }
      if(stopped)return;
      const latest=read(id);
      if(result.conflict&&!wasApplied(result.item,attempt))return conflict(result.item,latest);
      if(wasApplied(result.item,payload(latest)))accept(result.item);
      else accept({...latest,revision:result.item.revision,attempt:null});
    }
  }
  function flush(id){
    if(!cloud)return;
    if(sending.has(id))return sending.get(id);
    if(!read(id).pending||stopped)return;
    const work=send(id).finally(()=>sending.delete(id));
    sending.set(id,work);
    return work;
  }
  function change(id,values) {
    if(stopped)return false;
    if(read(id).recovery){
      notify('进度有变化，请重新打开这本书选择进度');
      return false;
    }
    accept({...read(id),...values,updatedAt:Date.now(),pending:true});
    void flush(id);
    moved(id);
    return true;
  }
  // 添一笔读过的段落，不算动过进度，修改时间不变。
  const keep=(id,values)=>stopped||accept({...read(id),...values});
  function retry(){for(const id of items.keys())if(read(id).pending)void flush(id);}
  function choose(id,local){
    const {recovery,...cloud}=read(id);
    if(!recovery)return;
    accept(cloud);
    if(local)change(id,{...recovery,revision:cloud.revision,saved:cloud.saved});
  }
  async function init(){
    for(const row of await store.get('progress'))items.set(row.id,row);
    if(!cloud)return;
    try{await refresh();}catch{notify('暂时无法同步，正在使用本机进度');}
  }
  // 别的设备读到的位置。正在读的这本不挪，免得眼前的字突然跳走。
  function adopt(id,place,fresh){
    if(stopped)return false;
    if(id===active){
      // 眼前不挪，但别的设备读到哪、最远读到哪要先记下，下次打开时才问得出来。
      const now=read(id),far=now.reach,to=place.reach,other=fresh&&place.other,seen=joinSeen(now.seen,place.seen),further=to&&(!far||to.chapter+to.offset>far.chapter+far.offset);
      if(other||further||seen!==(now.seen||''))
        accept({...now,...(seen?{seen}:{}),...(other?{other}:{}),...(further?{reach:to}:{})});
      return false;
    }
    const {other:_,...old}=read(id);
    accept({...old,...place,saved:true,pending:false});
    return true;
  }
  return {all:()=>[...items.values()],adopt,active:()=>active,init,change,keep,read,flush,refresh,retry,choose,reading:id=>{active=id;},stop:()=>{stopped=true;}};
}
