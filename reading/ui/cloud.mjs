// 进度、划线和笔记的同步。先存本机，再补传；断网、关页面都不影响本机。
// 本机的笔记库和进度库一点不改版本，退回旧版页面照样能用；同步到哪一版另记在单独的库里。
import {foldAll,isNote,validEvent} from '../merge.mjs';
import {gone,notes} from './companion-store.mjs';

const uuid=()=>crypto.randomUUID();
const trim=text=>typeof text==='string'?text:'';
// 只传笔记本身。未取回的回答只在提问的那台设备上有用，不传。
const packNote=({source,thought,ai,question,kind,created,updated,delivery,twin})=>({source,thought:trim(thought),ai:trim(ai),
  ...(question?{question}:{}),...(kind?{kind}:{}),...(delivery?{delivery}:{}),...(twin?{twin}:{}),created,updated});
const round=n=>Math.round((Number(n)||0)*1e4)/1e4;
const packPlace=row=>({chapter:row.chapter||0,offset:round(row.offset),progress:round(row.progress),
  ...(row.reach?{reach:{chapter:row.reach.chapter,offset:round(row.reach.offset)}}:{}),...(row.other?{other:row.other}:{})});
async function mark(data){
  if(!data)return 'gone';
  const {updated:_,...rest}=data;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(rest,Object.keys(rest).sort().concat(
    'quote','bookId','title','author','chapter','chapterTitle','offset','paragraph','start','simplified','from','progress','at'))));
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
  let timer,due=0,running=null,again=false,last=0;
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
    for(const row of places.all())if(row.updatedAt>0)items.set('p:'+row.id,{at:row.updatedAt,data:packPlace(row)});
    return items;
  }
  async function pass(){
    const db=await openRows(scope);
    try{
      const {events,file,drive,since}=await call('sync');
      const table=new Map();
      for(const r of await records(db,file,drive))if(r&&typeof r.id==='string')table.set(r.id,r);
      foldAll(table,events.filter(validEvent));
      const rows=new Map((await work(db,'rows','readonly',s=>s.getAll())).map(r=>[r.id,r]));
      const items=await local(),removed=gone(scope),outgoing=[];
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
        const event=same||{id,stamp:kept?row.stamp:uuid(),past:kept?[]:[...new Set([...(row?.sent?[...row.sent.event.past,row.sent.event.stamp]:[]),
          ...(row?[row.stamp]:[])])].slice(-80),at:kept?row.at||item.at:Math.max(item.at||1,(row?.at||0)+1),data:item.data};
        if(JSON.stringify(event).length>200000||!validEvent(event))continue;
        rows.set(id,{...(row||{id,stamp:event.stamp,at:0,mark:''}),sent:{event,mark:item.mark}});
        if(!same)await work(db,'rows','readwrite',s=>s.put(rows.get(id)));
        outgoing.push(event);
      }
      for(let i=0;i<outgoing.length;){
        const batch=[];
        for(let size=0;i<outgoing.length&&batch.length<100;i++){
          size+=new TextEncoder().encode(JSON.stringify(outgoing[i])).length;
          if(batch.length&&size>220000)break;
          batch.push(outgoing[i]);
        }
        state.waiting=outgoing.length-i+batch.length;
        await call('sync',{events:batch});
      }
      state.waiting=0;
      foldAll(table,outgoing);
      const moved=await adopt(db,table,rows,items);
      Object.assign(state,{held:events.length+outgoing.length?since||new Date().toISOString():null,at:Date.now(),problem:drive===false?'drive':''});
      if(moved)changed();
    }finally{db.close();}
  }
  // 合并好的写回本机。正在编辑或正在读的那一条先不动，等放下了再换。
  async function adopt(db,table,rows,items){
    let moved=0,put=0;
    for(const [id,record] of table){
      const item=items.get(id),row=rows.get(id),target=await mark(record.data);
      const settle=()=>work(db,'rows','readwrite',s=>s.put({id,stamp:record.stamp,at:record.at,mark:target}));
      if(row?.stamp===record.stamp&&!row.sent&&(item?item.mark:'gone')===target)continue;
      if((item?item.mark:'gone')!==target){
        if(busy(id)){put++;continue;}
        if(!isNote(id)){
          if(!places.adopt(id.slice(2),{...record.data,updatedAt:record.at})){put++;continue;}
        }else{
          const now=item?.note;
          if(record.data&&!usable(record.data))continue;
          try{
            if(record.data)await notes(scope,signal,{keep:true,note:{...record.data,id:id.slice(2),revision:now?.revision||0,updated:record.data.updated||record.at,
              ...(now?.pendingChat?{pendingChat:now.pendingChat}:{})}});
            else if(now)await notes(scope,signal,{note:now,remove:true,keep:true});
          }catch(error){if(signal.aborted)throw error;continue;}               // 刚好又改了，下次再合
        }
        moved++;
      }
      if(isNote(id))gone(scope,[id.slice(2)]);
      await settle();
    }
    if(put)soon(40000);
    return moved;
  }
  async function run(){
    if(running){again=true;return running;}
    clearTimeout(timer);due=0;last=Date.now();
    const once=async()=>{try{await pass();}catch(error){if(signal.aborted)return;state.problem=error?.full?'full':'offline';}};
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
  window.addEventListener('online',()=>soon(800),{signal});
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  // 要离开页面时，有没传的就马上传。
  return {run,soon,flush:()=>{if(due)void run();},state:()=>({...state}),
    // 回到书房时看一眼别的设备有没有新的；二十秒内不重复问。
    look:()=>{if(Date.now()-last>20000)return run();}};
}
