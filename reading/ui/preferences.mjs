import {legalPreference} from '../preferences.mjs';

// 离线先放入本机。写入按项目核对版本；不同书、同一本的分组和状态都不会互相覆盖。
// 写入和读回用同一个 IndexedDB 事务合并，窗口 A 的回执不清窗口 B 的新改动。
export function studyPreferences({store,remote,notify,signal,changed}){
  const name='study-1',initial=()=>({items:{},pending:[],conflicts:[]});
  let state=initial(),run,repeat=false,seen=false,busy=false;
  const current=(data,key)=>data.pending.findLast(c=>c.key===key)||data.items[key];
  const get=key=>current(state,key)?.value??null;
  const all=prefix=>[...new Set([...Object.keys(state.items),...state.pending.map(c=>c.key)])]
    .filter(k=>k.startsWith(prefix)&&get(k)!==null).map(key=>({key,value:get(key)}));
  async function update(make){
    if(signal.aborted)return;
    let next;
    await store.swap('prefs',name,data=>(next=make(data||initial())));
    if(!signal.aborted){state=next;changed();}
  }
  async function send(){
    if(busy||signal.aborted)return;
    busy=true;
    try{
      do{
        repeat=false;
        const batch=state.pending.slice(0,150),body=batch.length?{method:'PUT',body:JSON.stringify({changes:batch})}:{};
        const reply=await remote('preferences',body);
        if(signal.aborted||!Array.isArray(reply.items))return;
        const items=Object.fromEntries(reply.items.filter(x=>x&&legalPreference(x.key,x.value)).map(x=>[x.key,x]));
        const acknowledged=new Set(batch.map(x=>x.stamp));
        let conflict=false;
        seen=true;
        await update(data=>{
          const pending=[],conflicts=[...data.conflicts];
          for(const c of data.pending){
            const received=items[c.key]?.stamp||'';
            if(received===c.stamp)continue;
            if(received===c.base){pending.push(c);continue;}
            if(acknowledged.has(received)&&batch.some(r=>r.key===c.key&&r.base===c.base)){
              pending.push({...c,base:received});continue;
            }
            if(JSON.stringify(items[c.key]?.value??null)===JSON.stringify(c.value))continue;
            // 临时断网或两个窗口同时改同一项时，保留另一份，由本人确认。
            conflict=true;
            conflicts.push(c);
          }
          return {items,pending,conflicts};
        });
        if(conflict)notify('另一台也改过，请在「整理」里核对两份选择');
      }while(!signal.aborted&&(repeat||state.pending.length));
    }catch{
      seen=false;
      if(!signal.aborted&&state.pending.length)notify('已保存在本机，联网后再同步');
    }finally{busy=false;}
  }
  function refresh(){
    if(busy){repeat=true;return run;}
    return run=send();
  }
  async function save(entries,resolve,guard){
    if(signal.aborted)return false;
    if(!entries.every(([key,value])=>legalPreference(key,value)))throw new Error('书房信息格式不正确');
    const before=state;
    let stale=false;
    await update(data=>{
      const map=new Map(data.pending.map(c=>[c.key,c]));
      for(const [key,value] of entries){
        const old=current(data,key),was=current(before,key);
        if(guard&&old?.stamp!==guard.expected){stale=true;return data;}
        if(!resolve&&old?.stamp!==was?.stamp&&JSON.stringify(old?.value)!==JSON.stringify(was?.value)){
          stale=true;return data;
        }
        const stamp=crypto.randomUUID();
        if(guard)guard.written=stamp;
        map.set(key,{key,value,base:data.items[key]?.stamp||'',stamp});
      }
      return {...data,pending:[...map.values()],conflicts:data.conflicts.filter(c=>!resolve||c.stamp!==resolve)};
    });
    if(signal.aborted)return false;
    if(stale)throw new Error('另一个窗口刚改过，请再确认一次');
    if(guard)await refresh();
    else void refresh();
    return true;
  }
  return {get,all,save,refresh,synced:key=>seen&&!state.pending.some(c=>c.key===key)&&!state.conflicts.some(c=>c.key===key),stamp:key=>current(state,key)?.stamp,verified:()=>seen&&!state.pending.some(c=>c.key==='tutor'),
    conflicts:()=>state.conflicts,init:async()=>{state=await store.get('prefs',name)||state;}};
}
