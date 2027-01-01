import {chatGeneration,chatGrantArgs,chatGrantGuard} from './ayah-devices.mjs';
import {fail} from './security.mjs';
const bad=()=>fail(400,'VALIDATION_ERROR','书桌参数不对');
const changed=()=>fail(409,'DESK_CHANGED','书桌有变化，请重新查看');
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const day=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().startsWith(v);
const exact=(v,k)=>v&&Object.keys(v).sort().join()===k;
const key=owner=>'reader-desk:'+owner;
const expired=m=>Date.now()-m.at>=90000;
function valid({id,action,...args}){
  if(!uuid(id))return false;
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
export async function deskPage(db,owner,device,desk,study){
  const m=await load(db,owner),live=desk&&Date.now()-Date.parse(desk.updated_at)<95000&&JSON.parse(desk.meta_json);
  const available=live?.generation===device.generation&&live.desk===true;
  const data={available,study,grant:device.tag,base:m?.command.id||''};
  if(m?.generation===device.generation){
    const {command,state,why,at,snapshot}=m;
    data.receipt={action:command.action,at,why,state:state==='pending'&&expired(m)?'unknown':state};
    if(snapshot&&available&&!expired(m)){
      data.snapshot=snapshot;
      const notes=snapshot.notes||[],ids=notes.filter(n=>typeof n.id==='string').map(n=>n.id);
      if(ids.length){
        const {results}=await db.prepare("SELECT id,version FROM matrix_note_entries WHERE user_id=? AND deleted_at IS NULL AND category IN ('life','work') AND id IN (SELECT value FROM json_each(?))").bind(owner,JSON.stringify(ids)).all();
        const current=new Map(results.map(r=>[r.id,r.version]));
        snapshot.notes=notes.filter(n=>!n.id||current.has(n.id)&&current.get(n.id)===n.version);
      }
    }
  }
  return reply(data);
}
// 一人一个待办，用上一条指令号防止两个窗口重复提交。
export async function enqueueDesk(db,owner,device,{base,...command}){
  if(!valid(command)||base!==''&&!uuid(base))throw bad();
  const old=await load(db,owner),now=Date.now(),at=new Date(now).toISOString();
  if((old?.command.id||'')!==base||command.id===base||old?.state==='pending'&&!expired(old))throw changed();
  if(command.action!=='refresh'&&(!old||old.generation!==device.generation||!old.snapshot?.actions.includes(command.action)))throw changed();
  const {id,session,grant,generation}=device;
  const meta=JSON.stringify({command,state:'pending',at:now,generation,device:{id,session,grant}});
  const result=await db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
    SELECT ?,?,'-',0,'state','desk-pending','',?,?,? WHERE ${chatGrantGuard}
    AND EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=? AND updated_at>? AND json_extract(meta_json,'$.desk')=1 AND json_extract(meta_json,'$.generation')=?)
    ON CONFLICT(id) DO UPDATE SET state=excluded.state,meta_json=excluded.meta_json,updated_at=excluded.updated_at
    WHERE user_id=excluded.user_id AND meta_json=?`).bind(key(owner),owner,meta,at,at,...chatGrantArgs(device,owner),
      'cli:desk:'+owner,new Date(now-95000).toISOString(),generation,JSON.stringify(old)).run();
  if(!result.meta.changes)throw changed();
  return reply({state:'pending',id:command.id});
}
export async function deliverDesk(db,owner,m,generation){
  if(m.generation!==generation||expired(m))return null;
  const ok=await db.prepare('SELECT 1 WHERE '+chatGrantGuard).bind(...chatGrantArgs(m.device,owner)).first();
  return ok?m.command:null;
}
export async function deskReport(db,owner,{id,state,why,snapshot},env){
  if(env.READING_ENABLED==='0'||!uuid(id)||!['done','failed'].includes(state)||why!==undefined&&typeof why!=='string')throw bad();
  if(snapshot&&(!Array.isArray(snapshot.actions)||['diary','notes','journal'].some(k=>k in snapshot&&!Array.isArray(snapshot[k]))||
    new TextEncoder().encode(JSON.stringify(snapshot)).length>49152))throw bad();
  const m=await load(db,owner);
  if(!m||m.command.id!==id||m.generation!==chatGeneration(env))throw changed();
  if(m.state!=='pending')return reply({ok:true});
  const meta=JSON.stringify({command:m.command,generation:m.generation,state,at:Date.now(),why,snapshot});
  const saved=await db.prepare("UPDATE matrix_buddy_chat SET state='desk-receipt',meta_json=?,updated_at=? WHERE id=? AND user_id=? AND meta_json=? AND "+chatGrantGuard)
    .bind(meta,new Date().toISOString(),key(owner),owner,JSON.stringify(m),...chatGrantArgs(m.device,owner)).run();
  if(!saved.meta.changes)throw changed();
  return reply({ok:true});
}

