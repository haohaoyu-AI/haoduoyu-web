import {apart,furthest,joinSeen} from '../merge.mjs';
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
    // 读出来、改好、写回去，中间不让别的窗口插进来。
    async swap(table,key,make){
      const tx=db.transaction(table,'readwrite'),store=tx.objectStore(table),req=store.get(key);
      req.onsuccess=()=>store.put(make(req.result),key);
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
// 云盘的 updatedAt 来自阅读事件。旧 state 接口的 updatedAt 只是服务器写入时间。
export function latestReading(row){
  const local=row.recovery||row.other;
  if(!local)return row;
  const a=row.readAt??(row.recovery?undefined:row.updatedAt),b=row.recovery?local.readAt:local.at;
  const reliable=t=>Number.isSafeInteger(t)&&t>0&&t<=Date.now();
  if(!reliable(a)||!reliable(b)||a===b)return null;
  return a>b?row:local;
}
export function createSync({store,remote,notify,redraw,cloud=true,enabled=true,moved=()=>{},scope=''}){
  const items=new Map(), sending=new Map();
  let active=null, stopped=false;
  const read=id=>items.get(id)||empty(id);
  // 同一个浏览器开着两个窗口时，本机存着的可能是另一个窗口收下的、别的设备读到的位置，这个窗口还不知道。
  // 只是停着没动，就不拿眼前的旧位置盖它；真的又读了一页，就把那一处记在旁边，下次打开时由本人选。
  function beside(id,old,turned){
    const now=items.get(id);
    if(!old)return now;
    const seen=joinSeen(now.seen,old.seen),reach=furthest(now.reach,old.reach),more={...(seen?{seen}:{}),...(reach?{reach}:{})};
    if(!turned&&old.updatedAt>now.updatedAt)return {...old,...more};
    // 同源窗口按实际滚动时间排序，旧窗口延迟落盘时不抢回进度。
    if(turned&&old.from===now.from&&old.readAt>now.readAt&&old.updatedAt>=now.updatedAt){
      const latest={...old,...more};
      items.set(id,latest);
      return latest;
    }
    const met=old.from&&old.from!==now.from?{from:old.from,
      ...(apart(old,now)?{other:{...(old.anchor?{anchor:old.anchor}:{}),chapter:old.chapter,offset:old.offset,progress:old.progress,at:old.readAt??old.updatedAt,stamp:old.from}}:{})}:{};
    // 别的设备钟走得快时，也要排在它后面。
    const next={...now,...more,...met,updatedAt:Math.max(now.updatedAt,turned?old.updatedAt+1:0)};
    items.set(id,next);
    return next;
  }
  // 本人翻过、数据库还没写完的那几本。
  const loose=new Map();
  function accept(item,mine,make){
    if(stopped)return;
    // 「读到过的最远处」只在本机记，云端回执里没有，换进来时别弄丢。
    const reach=item.reach||items.get(item.id)?.reach;
    if(reach)item={...item,reach};
    // 读过哪些段落只会越来越多，两台读过的合起来算。
    const seen=joinSeen(items.get(item.id)?.seen,item.seen);
    if(seen)item={...item,seen};
    items.set(item.id,item);
    if(mine==='turned')loose.set(item.id,item);
    return (mine?store.swap('progress',item.id,make||(old=>beside(item.id,old,mine==='turned'))):store.put([['progress',item.id,item]])).then(()=>{
      if(loose.get(item.id)===item)loose.delete(item.id);
      return true;
    },()=>notify('设备空间不足，本机进度未保存'));
  }
  function conflict(row,local){
    const prior=local.recovery||local;
    const recovery={...payload(prior),anchor:prior.anchor,readAt:prior.readAt};
    accept({...row,recovery});
    notify('另一台设备已更新，重新打开这本书时可选择进度');
    redraw();
  }
  async function refresh() {
    if(!cloud||!enabled){
      const rows=await store.get('progress');
      if(stopped)return;
      for(const row of rows)if(row.id!==active&&row.updatedAt>read(row.id).updatedAt)items.set(row.id,row);
      redraw();
      return;
    }
    const {items:records}=await remote('state');
    if(stopped||!enabled)return;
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
    while(enabled&&!stopped&&read(id).pending){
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
      if(wasApplied(result.item,payload(latest)))accept({...result.item,anchor:latest.anchor,readAt:latest.readAt,updatedAt:result.item.updatedAt??latest.updatedAt});
      else accept({...latest,revision:result.item.revision,attempt:null});
    }
  }
  function flush(id){
    if(!cloud||!enabled)return;
    if(sending.has(id))return sending.get(id);
    if(!read(id).pending||stopped)return;
    const work=send(id).finally(()=>sending.delete(id));
    sending.set(id,work);
    return work;
  }
  function change(id,values,movedAt) {
    if(stopped)return false;
    if(read(id).recovery){
      notify('进度有变化，请重新打开这本书选择进度');
      return false;
    }
    // 后翻的总排在后面：别的设备钟走得快，也不会把眼前这一下当成旧的。
    const readAt=movedAt??Date.now();
    const saved=accept({...read(id),...values,readAt,updatedAt:Math.max(readAt,read(id).updatedAt+1),pending:true},'turned');
    // 滚动事件会延迟保存，等窗口间的原子比较做完再上传。
    if(movedAt!=null)void saved.then(()=>flush(id));
    else void flush(id);
    moved(id);
    return true;
  }
  // 添一笔读过的段落，不算动过进度，修改时间不变。
  const keep=(id,values)=>stopped||accept({...read(id),...values},'kept');
  function retry(){for(const id of items.keys())if(read(id).pending)void flush(id);}
  function choose(id,local){
    const {recovery,...cloud}=read(id);
    if(!recovery)return;
    accept(cloud);
    if(local)change(id,{...recovery,revision:cloud.revision,saved:cloud.saved});
  }
  // 刷新、关页那一刻，本机数据库常常来不及写完，最后翻的那一下会丢。这里当场另记一份，下次打开时合回去。
  // 只记这一页自己翻过、还没写完的：两页开着同一本书，停着没动的那页关掉时没有东西可记，盖不掉另一页刚读到的。
  const last='hdy-reading-last:'+scope+':';
  const parse=text=>{try{return JSON.parse(text);}catch{return null;}};
  function hold(){
    if(!scope)return;
    for(const id of loose.keys()){
      const {chapter,offset,progress,updatedAt,readAt,anchor,reach}=items.get(id);
      try{
        const held=parse(localStorage.getItem(last+id)),far=furthest(reach,held?.reach);
        if(!(held?.updatedAt>updatedAt))localStorage.setItem(last+id,JSON.stringify({id,chapter,offset,progress,updatedAt,readAt,anchor,...(far?{reach:far}:{})}));
      }catch{/* 记不下就靠数据库那份 */}
    }
  }
  async function unhold(){
    if(!scope)return;
    try{
      const keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).filter(key=>key.startsWith(last));
      await Promise.all(keys.map(async key=>{
        const text=localStorage.getItem(key),held=parse(text),now=held&&read(held.id);
        // 写进数据库了才划掉。数据库里已经有更新的，accept 不会拿这份盖它。
        const kept=held?.updatedAt>now?.updatedAt&&!now.recovery?await accept({...now,...held,readAt:held.readAt??held.updatedAt,reach:furthest(held.reach,now.reach),saved:true,pending:true},'kept'):true;
        if(kept&&localStorage.getItem(key)===text)localStorage.removeItem(key);
      }));
    }catch{/* 认不出就不用 */}
  }
  async function init(){
    for(const row of await store.get('progress'))items.set(row.id,row);
    await unhold();
    if(!cloud||!enabled)return;
    try{await refresh();}catch{notify('暂时无法同步，正在使用本机进度');}
  }
  // 同步时以本机存着的为准，另一个窗口刚写的也算。没在读的书顺便换成新的。
  async function latest(){
    const rows=new Map(items);
    for(const row of await store.get('progress'))if(row.updatedAt>read(row.id).updatedAt){
      rows.set(row.id,row);
      if(row.id!==active&&!stopped)items.set(row.id,row);
    }
    return [...rows.values()];
  }
  // 打开前再看一眼：另一页可能刚读过这本，这一页还停在旧位置上。
  async function look(id){
    const row=(await store.get('progress')).find(row=>row.id===id);
    if(row?.updatedAt>read(id).updatedAt&&id!==active&&!stopped)items.set(id,row);
  }
  // 别的设备读到的位置。正在读的这本不挪，免得眼前的字突然跳走。at 是上传前看到的本机时间：
  // 等云盘回话的工夫，本人又在这本上翻过（这一页或另一页），就不能拿云端那份盖掉，记在旁边由本人选。
  function adopt(id,place,fresh,at=read(id).updatedAt){
    if(stopped)return false;
    if(id===active&&place.anchor&&place.updatedAt>(read(id).readAt??read(id).updatedAt)&&read(id).updatedAt<=at){
      notify('另一台设备有更新的续读位置，点书签可回到原句');
    }else if(id===active){
      // 眼前不挪，但别的设备读到哪、最远读到哪要先记下，下次打开时才问得出来。
      const now=read(id),far=now.reach,to=place.reach,other=fresh&&place.other,seen=joinSeen(now.seen,place.seen),further=to&&(!far||to.chapter+to.offset>far.chapter+far.offset);
      if(other||further||seen!==(now.seen||''))
        accept({...now,...(seen?{seen}:{}),...(other?{other}:{}),...(further?{reach:to}:{})},'kept',
          old=>({...beside(id,old),...(other?{other}:{})}));
      return false;
    }
    const merge=(old=empty(id))=>{
      const seen=joinSeen(old.seen,place.seen),reach=furthest(old.reach,place.reach),both={...(seen?{seen}:{}),...(reach?{reach}:{})};
      const before=old.readAt??old.updatedAt;
      if(old.updatedAt<=at&&(before<place.updatedAt||before===place.updatedAt&&(!apart(old,place)||place.other))){
        const {other:_,...rest}=old;
        return {...rest,anchor:null,...place,...both,readAt:place.updatedAt,saved:true,pending:false};
      }
      return {...old,...both,...(place.from?{from:place.from}:{}),
        ...(place.from&&place.from!==old.from&&apart(old,place)?{other:{...(place.anchor?{anchor:place.anchor}:{}),chapter:place.chapter,offset:place.offset,progress:place.progress,at:place.updatedAt,stamp:place.from}}:{})};
    };
    accept(merge(read(id)),'kept',old=>{const next=merge(old);items.set(id,next);return next;});
    return true;
  }
  return {enabled:()=>enabled,setEnabled:value=>{enabled=value;if(value)retry();},all:()=>[...items.values()],latest,look,adopt,active:()=>active,init,hold,change,keep,read,flush,refresh,retry,choose,reading:id=>{active=id;},stop:()=>{stopped=true;}};
}
