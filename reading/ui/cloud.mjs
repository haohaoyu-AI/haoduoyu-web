// 进度、划线和笔记的同步。先存本机，再补传；断网、关页面都不影响本机。
// 本机的笔记库和进度库一点不改版本，退回旧版页面照样能用；同步到哪一版另记在单独的库里。
import {foldAll,isNote,validEvent} from '../merge.mjs';
import {gone,notes} from './companion-store.mjs';

const uuid=()=>crypto.randomUUID();
const trim=text=>typeof text==='string'?text:'';
// 只有本机的编号、版本和没取回的回答不传，其余原样带上。以后笔记多了新字段，还没更新的那台设备也不会把它弄丢。
// 网站 334 及以前写的笔记没有建立时间，用修改时间顶上，不然别的设备不认。
const packNote=({id:_,revision:_r,pendingChat:_p,...note})=>({
  ...Object.fromEntries(Object.entries(note).filter(([,value])=>value!==undefined&&value!==null&&value!==''&&value!==false)),
  thought:trim(note.thought),ai:trim(note.ai),created:note.created||note.updated||1,updated:note.updated||note.created||1});
const round=n=>Math.round((Number(n)||0)*1e4)/1e4;
const packPlace=row=>({...(row.anchor?{anchor:row.anchor}:{}),chapter:row.chapter||0,offset:round(row.offset),progress:round(row.progress),
  ...(row.seen?{seen:row.seen}:{}),...(row.reach?{reach:{chapter:row.reach.chapter,offset:round(row.reach.offset)}}:{}),...(row.other?{other:row.other}:{})});
async function mark(data){
  if(!data)return 'gone';
  const {updated:_,...rest}=data;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(rest,Object.keys(rest).sort().concat(
    'quote','bookId','title','author','chapter','chapterTitle','offset','paragraph','gap','start','length','device','history','simplified','from','progress','at'))));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
const usable=data=>data&&typeof data==='object'&&data.source&&typeof data.source.bookId==='string'&&typeof data.source.title==='string'&&
  ['thought','ai'].every(k=>typeof data[k]==='string')&&Number.isFinite(data.created);

function openRows(scope){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('hdy-sync-'+scope,1);
    req.onupgradeneeded=()=>{req.result.createObjectStore('rows',{keyPath:'id'});req.result.createObjectStore('file');};
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
const work=(db,name,mode,use)=>new Promise((resolve,reject)=>{
  const tx=db.transaction(name,mode),req=use(tx.objectStore(name));
  tx.oncomplete=()=>resolve(req?.result);
  tx.onabort=()=>reject(tx.error);
});

export function createCloud({scope,signal,call,places,busy=()=>false,changed=()=>{}}){
  let timer,due=0,running=null,again=false,last=0,failed=0;
  const state={waiting:0,held:null,at:0,problem:''};
  // 正本在云盘。版本没变就用本机存着的那份，不重复下载。
  async function records(db,file,drive){
    const old=await work(db,'file','readonly',s=>s.get('records'));
    if(!drive)return old?.records||[];
    if(!file)return [];
    if(old?.version===file.version)return old.records;
    const {version,records}=await call('records');
    if(!Array.isArray(records))throw new Error('记录文件读不懂');
    await work(db,'file','readwrite',s=>s.put({version,records},'records'));
    return records;
  }
  async function local(){
    const items=new Map();
    for(const note of await notes(scope,signal))items.set('n:'+note.id,{note,at:note.updated||note.created||1,data:packNote(note)});
    if(places.enabled?.()!==false)for(const row of await places.latest())if(row.updatedAt>0)items.set('p:'+row.id,{at:row.readAt??row.updatedAt,snapshot:row.updatedAt,data:packPlace(row)});
    return items;
  }
  async function pass(){
    const db=await openRows(scope);
    try{
      const {events,file,drive:there,since}=await call('sync');
      const table=new Map();
      // 云盘那份读不出来，先用本机上次存的。本机的改动照样传，只是不能说已经同步好了。
      let drive=there,known;
      try{known=await records(db,file,drive);}
      catch(error){if(signal.aborted)throw error;drive=false;known=await records(db,null,false);}
      for(const r of known)if(r&&typeof r.id==='string')table.set(r.id,r);
      const rows=new Map((await work(db,'rows','readonly',s=>s.getAll())).map(r=>[r.id,r]));
      // 上次存的那份可能比本机知道的还旧。旧的不拿来比，也不拿来盖，等云盘恢复再说。
      if(!drive)for(const [id,row] of rows)if(table.has(id)&&table.get(id).stamp!==row.stamp)table.delete(id);
      const fresh=events.filter(validEvent);
      // 网站上的改动不是接着上次存的那版改的，中间差了几版，先别当成两边同时改。
      if(!drive)for(const e of fresh){const r=table.get(e.id);if(r&&r.stamp!==e.stamp&&!e.past.includes(r.stamp))table.delete(e.id);}
      foldAll(table,fresh);
      const items=await local(),removed=gone(scope),outgoing=[],left=new Set();
      let long=0;
      for(const id of removed)if(!items.has('n:'+id))items.set('n:'+id,{at:Date.now(),data:null});
      for(const [id,item] of items){
        item.mark=await mark(item.data);
        const row=rows.get(id),record=table.get(id);
        if(!item.data&&!record&&!row){gone(scope,[id.slice(2)]);continue;}   // 还没传过就删了，不用告诉别人
        if(row?.mark===item.mark&&!row.sent&&(record||!item.data||!drive))continue;   // 本机没动过
        if(!row&&record&&await mark(record.data)===item.mark)continue;        // 两边本来就一样
        // 没送到的那次先记着，下次原样重送；又改了就接在它后面，不会和自己打架。
        const same=row?.sent&&row.sent.mark===item.mark?row.sent.event:null;
        const kept=!same&&drive&&!record&&row?.mark===item.mark&&!row.sent;          // 云盘那份不见了，把原来那版补回去
        // 旧窗口补传进度时，不能冒充接着新位置翻过，也不能把时间抬到新位置之后。
        const stale=!isNote(id)&&item.at<=row?.at;
        const pending=!isNote(id)&&changedPlaces.get(id.slice(2));
        const leaving=pending?.event;
        const event=same||(leaving&&leaving.at===item.at&&JSON.stringify(leaving.data)===JSON.stringify(item.data)?leaving:null)||{id,stamp:kept?row.stamp:uuid(),past:kept||stale?[]:[...new Set([...(row?[...(row.past||[]),row.stamp]:[]),
          ...(row?.sent?[...row.sent.event.past,row.sent.event.stamp]:[])].filter(Boolean))].slice(-80),at:kept?row.at||item.at:!isNote(id)?item.at:Math.max(item.at||1,(row?.at||0)+1),data:item.data};
        if(JSON.stringify(event).length>200000||!validEvent(event)){left.add(id);long++;continue;}   // 传不了的留在本机，也不拿旧的盖它
        rows.set(id,{...(row||{id,stamp:event.stamp,at:0,mark:''}),sent:{event,mark:item.mark}});
        if(!same)await work(db,'rows','readwrite',s=>s.put(rows.get(id)));
        outgoing.push(event);
      }
      // 有一批没传上去时，先把别的设备的改动收下来，没传上去的那几条不动，稍后再传。
      const sent=[];
      let problem=null;
      for(let i=0;i<outgoing.length&&!problem;){
        const batch=[];
        for(let size=0;i<outgoing.length&&batch.length<100;i++){
          size+=new TextEncoder().encode(JSON.stringify(outgoing[i])).length;
          if(batch.length&&size>220000)break;
          batch.push(outgoing[i]);
        }
        state.waiting=outgoing.length-i+batch.length;
        if(places.enabled?.()===false)batch.splice(0,batch.length,...batch.filter(e=>isNote(e.id)));
        if(!batch.length)continue;
        try{await call('sync',{events:batch});sent.push(...batch);}catch(error){problem=error;}
      }
      if(signal.aborted)return;
      for(const e of sent)if(!isNote(e.id)&&changedPlaces.get(e.id.slice(2))?.at===e.at)changedPlaces.delete(e.id.slice(2));
      foldAll(table,sent);
      for(const event of outgoing.slice(sent.length))left.add(event.id);
      const moved=await adopt(db,table,rows,items,removed,left,drive);
      if(problem){if(moved)changed();throw problem;}
      state.waiting=0;
      Object.assign(state,{held:events.length+outgoing.length?since||new Date().toISOString():null,at:Date.now(),problem:drive===false?'drive':long?'long':''});
      if(moved)changed();
    }finally{db.close();}
  }
  // 合并好的写回本机。正在编辑或正在读的那一条先不动，等放下了再换。
  async function adopt(db,table,rows,items,removed,left,drive){
    let moved=0,put=0;
    for(const [id,record] of table){
      if(left.has(id)||!isNote(id)&&places.enabled?.()===false)continue;
      const item=items.get(id),row=rows.get(id);
      if(!drive&&row?.stamp&&row.stamp!==record.stamp&&!record.past.includes(row.stamp))continue;
      const target=await mark(record.data);
      // 进度要连来历一起记：网站会清掉被接着改的旧进度，下一次改动得自己说清楚是从哪几版来的，不然会被当成各读各的。
      // 记在旁边的另一处位置也在来历里，本机收下以后就算见过，之后选掉它才作数。
      const past=isNote(id)?null:record.past;
      const settle=()=>work(db,'rows','readwrite',s=>s.put({id,stamp:record.stamp,at:record.at,mark:target,...(past?{past}:{})}));
      if(row?.stamp===record.stamp&&!row.sent&&(item?item.mark:'gone')===target&&(!past||past.every(stamp=>row.past?.includes(stamp))))continue;
      if((item?item.mark:'gone')!==target){
        if(busy(id)){put++;continue;}
        if(!isNote(id)){
          const beside=record.data.other?.stamp,fresh=!!beside&&!row?.past?.includes(beside);   // 选掉过的那一处不再塞回来
          if(!places.adopt(id.slice(2),{...record.data,updatedAt:record.at,from:record.stamp},fresh,item?.snapshot||0)){
            put++;
            if(fresh){
              const kept=await work(db,'rows','readonly',s=>s.get(id))||{id,stamp:'',at:0,mark:''};
              await work(db,'rows','readwrite',s=>s.put({...kept,past:[...(kept.past||[]),beside]}));
            }
            continue;
          }
        }else{
          const now=item?.note;
          if(record.data&&!usable(record.data))continue;
          try{
            if(record.data)await notes(scope,signal,{keep:true,note:{...record.data,id:id.slice(2),revision:now?.revision||0,updated:record.data.updated||record.at,
              ...(now?.review?{review:true}:{}),...(now?.material==='saved'?{material:'saved'}:{}),       // 哪台都不能把这两样改没
              ...(now?.pendingChat?{pendingChat:now.pendingChat}:{})}});
            else if(now)await notes(scope,signal,{note:now,remove:true,keep:true});
          }catch(error){if(signal.aborted)throw error;continue;}               // 刚好又改了，下次再合
        }
        moved++;
      }
      // 只划掉这一轮已经报上去的。上传途中刚删的留着，下一轮再报。
      if(isNote(id)&&removed.includes(id.slice(2)))gone(scope,[id.slice(2)]);
      await settle();
    }
    if(put)soon(40000);
    return moved;
  }
  async function run(){
    if(running){again=true;return running;}
    clearTimeout(timer);due=0;last=Date.now();
    const once=async()=>{
      // 云盘读不出来也算没成，过一会儿自己再看。
      try{await pass();if(state.problem==='drive')soon(Math.min(600000,20000*2**failed++));else failed=0;}
      catch(error){
        if(signal.aborted)return;
        state.problem=error?.full?'full':'offline';
        // 没成就过一会儿自己再试，越隔越久，最长十分钟。
        soon(Math.min(600000,20000*2**failed++));
      }
    };
    // 同一个浏览器开了两个窗口时只让一个跑。
    running=(navigator.locks?navigator.locks.request('hdy-sync-'+scope,{ifAvailable:true},lock=>lock?once():null):once()).finally(()=>{
      running=null;
      if(again&&!signal.aborted){again=false;soon(1500);}
    });
    return running;
  }
  function soon(ms=2500){
    const when=Date.now()+ms;
    if(signal.aborted||due&&due<=when)return;
    clearTimeout(timer);
    due=when;
    timer=setTimeout(()=>{due=0;void run();},ms);
  }
  // 连续滚动先写本机，停下约一秒就送出。关书或切后台仍走立即同步。
  let idle;
  // 关窗事件里不能等云盘扫描和本机事务。只投递本页确实翻过的那一条，
  // 与常规同步复用同一个事件编号，本机记录仍保留供断线重试。
  const changedPlaces=new Map();
  function sendLast(){
    if(signal.aborted||places.enabled?.()===false)return;
    const jobs=[];
    for(const [id,pending] of changedPlaces){
      const row=places.read(id);
      if(!row||row.readAt!==pending.at||row.recovery)continue;
      const event=pending.event??={id:'p:'+id,stamp:uuid(),at:row.readAt,past:row.from?[row.from]:[],data:packPlace(row)};
      if(!validEvent(event)||new TextEncoder().encode(JSON.stringify(event)).length>58000)continue;
      pending.job??=call('sync',{events:[event]},true).catch(()=>{pending.job=null;});
      jobs.push(pending.job);
    }
    return Promise.all(jobs);
  }
  function progress(id){
    if(id)changedPlaces.set(id,{at:places.read(id).readAt});
    clearTimeout(idle);
    soon(document.hidden?0:90000);
    if(!document.hidden)idle=setTimeout(()=>{if(due)soon(0);},1050);
  }
  signal.addEventListener('abort',()=>clearTimeout(idle),{once:true});
  window.addEventListener('online',()=>soon(800),{signal});
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  // 要离开页面时，有没传的就马上传。
  return {run,soon,progress,sendLast,pending:()=>running,flush:()=>{if(due)void run();},state:()=>({...state}),
    // 回到书房时看一眼别的设备有没有新的；二十秒内不重复问。
    look:()=>{if(Date.now()-last>20000)return run();}};
}
