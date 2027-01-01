import {chatGeneration,chatGrantArgs,chatGrantGuard} from './ayah-devices.mjs';
import {fail} from './security.mjs';
const bad=()=>fail(400,'VALIDATION_ERROR','书桌参数不对');
const changed=()=>fail(409,'DESK_CHANGED','书桌有变化，请重新查看');
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const day=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().startsWith(v);
const exact=(v,k)=>v&&Object.keys(v).sort().join()===k;
const supported=new Set('refresh pause resume update priority read pauseBook resumeBook reread backfill forbid settings bookDetails journalDetails'.split(' '));
const key=owner=>'reader-desk:'+owner;
const expired=m=>Date.now()-m.at>=90000;
function valid({id,action,...args}){
  if(!uuid(id)||!supported.has(action))return false;
  if(action==='journalDetails')return exact(args,'entry')&&day(args.entry);
  if(action==='bookDetails')return exact(args,'book,chapter')&&Number.isInteger(args.chapter)&&args.chapter>0&&args.chapter<1000000&&
    typeof args.book==='string'&&/^local-[a-f0-9]{64}$/.test(args.book);
  if(['priority','read','pauseBook','resumeBook','reread'].includes(action))return exact(args,'book')&&typeof args.book==='string'&&/^local-[a-f0-9]{64}$/.test(args.book);
  if(action==='forbid')return exact(args,'entry')&&(day(args.entry)||typeof args.entry==='string'&&/^[a-f0-9]{32}$/.test(args.entry));
  if(action==='backfill')return exact(args,'from,to')&&day(args.from)&&day(args.to)&&args.from<=args.to&&
    Date.parse(args.to)-Date.parse(args.from)<=30*86400000&&args.to<new Date(Date.now()+28800000).toISOString().slice(0,10);
  if(action!=='settings')return ['refresh','pause','resume','update'].includes(action)&&exact(args,'');
  const s=args.settings;
  return exact(args,'settings')&&exact(s,'amount,books,diary,model,notes,time')&&
    ['books','diary','notes'].every(k=>typeof s[k]==='boolean')&&['cli-sol','cli-astra'].includes(s.model)&&
    Number.isInteger(s.amount)&&s.amount>=24000&&s.amount<=1200000&&typeof s.time==='string'&&/^(?:[01]\d|2[01]):[0-5]\d$/.test(s.time);
}
async function load(db,owner){
  const row=await db.prepare('SELECT meta_json FROM matrix_buddy_chat WHERE id=? AND user_id=?').bind(key(owner),owner).first();
  return row?JSON.parse(row.meta_json):null;
}
export async function deskPage(db,owner,device,desk,study,receipt){
  const m=await load(db,owner),live=desk&&Date.now()-Date.parse(desk.updated_at)<95000&&JSON.parse(desk.meta_json);
  const available=live?.generation===device.generation&&live.desk===true;
  const data={available,study,grant:device.tag,base:m?.command.id||''};
  if(m?.generation===device.generation){
    const {command,state,why,at,snapshot}=m;
    data.activity=publicActivity(m,available&&!expired(m));
    data.receipt={action:command.action,at,why:reason(why),state:state==='pending'&&expired(m)?'unknown':state};
    if(snapshot&&available&&!expired(m)){
      data.snapshot=snapshot;

      // 云盘版本只在东京生成时可核对。日期记录仅随本设备刚发出的请求领取一次，重新打开须重新核实。
      if(snapshot.diary||snapshot.journal){
        let fresh=false;
        if(receipt===command.id&&m.source===device.grant&&Date.now()-at<30000){
          const saved=await db.prepare("UPDATE matrix_buddy_chat SET meta_json=json_remove(meta_json,'$.source','$.snapshot.diary','$.snapshot.journal') WHERE id=? AND meta_json=? AND "+chatGrantGuard)
            .bind(key(owner),JSON.stringify(m),...chatGrantArgs(device,owner)).run();
          fresh=!!saved.meta.changes;
        }
        snapshot.diary=fresh?(snapshot.diary||[]).filter(x=>day(x?.date)&&typeof x.id==='string'&&/^[a-f0-9]{32}$/.test(x.id)):[];
        snapshot.journal=fresh?(snapshot.journal||[]).filter(x=>day(x?.date)):[];
      }
      delete data.snapshot.task;
      delete data.snapshot.duplicateOf;
      const notes=(snapshot.notes||[]).filter(n=>typeof n?.id==='string'&&n.id&&Number.isSafeInteger(n.version)&&n.version>0);
      const ids=notes.map(n=>n.id);
      if(snapshot.notes)snapshot.notes=[];
      if(ids.length){
        const {results}=await db.prepare("SELECT id,version FROM matrix_note_entries WHERE user_id=? AND deleted_at IS NULL AND category IN ('life','work') AND id IN (SELECT value FROM json_each(?))").bind(owner,JSON.stringify(ids)).all();
        const current=new Map(results.map(r=>[r.id,r.version]));
        snapshot.notes=notes.filter(n=>current.has(n.id)&&current.get(n.id)===n.version);
      }
    }
  }
  return reply(data);
}
// 一人一个待办，用上一条指令号防止两个窗口重复提交。
export async function enqueueDesk(db,owner,device,{base,...command}){
  if(command.action==='claim')return claim(db,owner,device,command);
  if(!valid(command)||base!==''&&!uuid(base))throw bad();
  const old=await load(db,owner),now=Date.now(),at=new Date(now).toISOString();
  const interrupt=isDetail(old?.command.action)&&['forbid','settings','pause'].includes(command.action);
  if((old?.command.id||'')!==base||command.id===base||old?.state==='pending'&&!expired(old)&&!interrupt)throw changed();
  if(command.action!=='refresh'&&(!old||expired(old)||old.generation!==device.generation||!(old.snapshot?.actions||old.actions)?.includes(command.action)))throw changed();
  const {id,session,grant,generation}=device;
  const secret=isDetail(command.action)?encode(crypto.getRandomValues(new Uint8Array(32))):undefined;
  const actions=secret?old.snapshot?.actions:undefined;
  const recent=old?.generation===generation?activity(old):[];
  const meta=JSON.stringify({command,secret,actions,recent,state:'pending',at:now,generation,device:{id,session,grant}});
  const result=await db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
    SELECT ?,?,'-',0,'state','desk-pending','',?,?,? WHERE ${chatGrantGuard}
    AND EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=? AND updated_at>? AND json_extract(meta_json,'$.desk')=1 AND json_extract(meta_json,'$.generation')=?)
    ON CONFLICT(id) DO UPDATE SET state=excluded.state,meta_json=excluded.meta_json,updated_at=excluded.updated_at
    WHERE user_id=excluded.user_id AND meta_json=?`).bind(key(owner),owner,meta,at,at,...chatGrantArgs(device,owner),
      'cli:desk:'+owner,new Date(now-95000).toISOString(),generation,JSON.stringify(old)).run();
  if(!result.meta.changes)throw changed();
  return reply({state:'pending',id:command.id,secret});
}
export async function deliverDesk(db,owner,m,generation){
  if(m.generation===generation&&!expired(m)){
    const ok=await db.prepare('SELECT 1 FROM matrix_buddy_chat WHERE id=? AND meta_json=? AND '+chatGrantGuard)
      .bind(key(owner),JSON.stringify(m),...chatGrantArgs(m.device,owner)).first();
    if(ok)return m.command;
  }
  await db.prepare("UPDATE matrix_buddy_chat SET state='desk-receipt',meta_json=? WHERE id=? AND meta_json=?")
    .bind(JSON.stringify({command:m.command,recent:m.recent,generation:m.generation,state:'failed',why:'disabled',at:Date.now()}),key(owner),JSON.stringify(m)).run();
  return null;
}
export async function deskReport(db,owner,{id,state,why,snapshot},env){
  if(env.READING_ENABLED==='0'||!uuid(id)||!['done','failed'].includes(state)||why!==undefined&&typeof why!=='string')throw bad();
  if(snapshot&&(!Array.isArray(snapshot.actions)||snapshot.actions.some(a=>!supported.has(a))||['diary','notes','journal'].some(k=>k in snapshot&&!Array.isArray(snapshot[k]))||
    new TextEncoder().encode(JSON.stringify(snapshot)).length>49152))throw bad();
  const m=await load(db,owner);
  if(!m||m.command.id!==id||m.generation!==chatGeneration(env))throw changed();
  if(m.state!=='pending')return reply({ok:true});
  if(expired(m))throw changed();
  if(snapshot)validateTask(snapshot,m.command);
  let box;
  if(snapshot?.details){
    const details=snapshot.details;
    delete snapshot.details;
    if(!m.secret||!isDetail(m.command.action)||state!=='done'||
      (m.command.action==='bookDetails'?details.book!==m.command.book:details.date!==m.command.entry))throw bad();
    box=await seal(details,m);
  }
  const meta=JSON.stringify({box,recent:m.recent,source:m.device.grant,command:m.command,generation:m.generation,state,at:Date.now(),why:reason(why),snapshot});
  const saved=await db.prepare("UPDATE matrix_buddy_chat SET state='desk-receipt',meta_json=?,updated_at=? WHERE id=? AND user_id=? AND meta_json=? AND "+chatGrantGuard)
    .bind(meta,new Date().toISOString(),key(owner),owner,JSON.stringify(m),...chatGrantArgs(m.device,owner)).run();
  if(!saved.meta.changes)throw changed();
  return reply({ok:true});
}

// 详情不进跨端摘要。提交时只把一次性钥匙交给当前页面，收到回执后用密文替换临时钥匙。
const isDetail=a=>a==='bookDetails'||a==='journalDetails';
const bytes=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
const encode=v=>btoa(String.fromCharCode(...new Uint8Array(v)));
const aes=secret=>crypto.subtle.importKey('raw',bytes(secret),'AES-GCM',false,['encrypt','decrypt']);
async function seal(details,m){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},await aes(m.secret),new TextEncoder().encode(JSON.stringify(details)));
  return {data:encode(data),iv:encode(iv),device:m.device.id,grant:m.device.grant};
}
async function claim(db,owner,device,{id,secret}){
  const m=await load(db,owner),box=m?.box;
  if(!box||m.command.id!==id||m.generation!==device.generation||box.device!==device.id||box.grant!==device.grant||
    Date.now()-m.at>30000||typeof secret!=='string'||secret.length!==44)throw changed();
  let details;
  try{
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(box.iv)},await aes(secret),bytes(box.data));
    details=JSON.parse(new TextDecoder().decode(plain));
  }catch{throw changed();}
  const refs=details.refs??[];
  if(!Array.isArray(refs)||refs.some(r=>typeof r?.id!=='string'||!Number.isSafeInteger(r.version)))throw changed();
  // 只在版本仍有效、没有其他操作覆盖、设备仍有权时销账并交出一次。
  const saved=await db.prepare(`UPDATE matrix_buddy_chat SET meta_json=json_remove(meta_json,'$.box')
    WHERE id=? AND user_id=? AND meta_json=? AND ${chatGrantGuard}
    AND NOT EXISTS (SELECT 1 FROM json_each(?) r WHERE NOT EXISTS (
      SELECT 1 FROM matrix_note_entries n WHERE n.user_id=? AND n.id=json_extract(r.value,'$.id')
      AND n.version=json_extract(r.value,'$.version') AND n.deleted_at IS NULL AND n.category IN ('life','work')))`)
    .bind(key(owner),owner,JSON.stringify(m),...chatGrantArgs(device,owner),JSON.stringify(refs),owner).run();
  if(!saved.meta.changes)throw changed();
  delete details.refs;
  return reply({details});
}

// 只沿用同一授权世代的操作类型、时间、状态和任务编号。刷新、详情、来源、日期和正文都不写入动态。
const reason=value=>['paused','missing','invalid','disabled','busy','failed','quota','cli-quota','cli-login'].includes(value)?value:undefined;
const background=action=>action==='backfill'||action==='update';
function activity(m){
  const recent=m.recent||[],{command,state,at,snapshot:s}=m,{action,id}=command;
  if(action==='refresh'||isDetail(action))return recent;
  const item={action,at,state:state==='pending'&&expired(m)?'unknown':state,why:reason(m.why)};
  if(state==='done'){
    if(action==='pause')item.state=s?.state==='paused'?'paused':'unknown';
    else if(action==='resume')item.state=['running','idle','failed'].includes(s?.state)?'resumed':'unknown';
    else if(background(action)){
      item.taskId=s?.duplicateOf||id;
      item.state='registered';
      item.duplicate=!!s?.duplicateOf;
    }else item.state=['read','reread','priority'].includes(action)?'registered':'applied';
  }
  return [item,...recent.filter(r=>!item.taskId||item.taskId!==r.taskId)].slice(0,5);
}
function publicActivity(m,fresh){
  const task=fresh?m.snapshot?.task:null;
  return activity(m).map(({taskId,...item})=>{
    if(taskId){
      // 任务登记不是阅读凭证。只接受同一任务、同一种操作、当次复核后的状态。
      if(task?.id===taskId&&task.action===item.action){
        item.state=task.state;
        item.why=reason(task.why);
      }else if(task||!fresh)item.state='unknown';
    }
    return item;
  });
}
function validateTask(snapshot,command){
  const {task,duplicateOf}=snapshot;
  if(task!==undefined){
    if(!uuid(task?.id)||!background(task.action)||!['queued','running','partial','complete','failed','unknown'].includes(task.state))throw bad();
    snapshot.task={id:task.id,action:task.action,state:task.state,why:reason(task.why)};
  }
  if(duplicateOf!==undefined&&(!uuid(duplicateOf)||duplicateOf!==task?.id||command.action!==task.action||duplicateOf===command.id))throw bad();
}

