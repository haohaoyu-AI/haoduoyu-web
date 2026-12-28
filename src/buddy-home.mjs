// 本人主聊天的临时取阅。网站只中转浏览器的临时公钥和东京密封的一份结果。
// 只在已开通设备前台打开时取一份，不加入说话队列、历史、离线缓存或业务备份。
import {chatGeneration,chatDevicesAllowed,chatGrantGuard,chatGrantArgs} from './ayah-devices.mjs';
import {bodyFor,fail} from './security.mjs';
import {storeFor} from './storage.mjs';

const PEOPLE=['aya','erha'],HEX=/^[0-9a-f]{64}$/,UUID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const MAX_OPEN=12,LIFE=45000,FRESH=45000;
const iso=ms=>new Date(ms).toISOString();
const valid=(re,s)=>typeof s==='string'&&re.test(s);
const keys=(o,list)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join()===list;
const b64=(s,size)=>typeof s==='string'&&s.length===size&&/^[A-Za-z0-9+/]+={0,2}$/.test(s);
const invalid=()=>fail(400,'VALIDATION_ERROR','主聊天同步请求格式不对');
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const stem=owner=>'home-view:'+owner+':',range=owner=>[stem(owner),stem(owner)+'~'];
const fields=row=>{try {return JSON.parse(row?.meta_json)||{};} catch {return {};}};
const active='id>=? AND id<? AND user_id=? AND who=\'-\' AND role=\'state\'';
const PUBLIC=/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const EFFORTS=['','auto','none','minimal','low','medium','high','xhigh','max','persistent'];

// 字段逐个选出。不能把聊天号、内部代次、工作区或额外文字混在这里。
function validInfo(item) {
  return keys(item,'busy,destination,effort,history,model,provider,revision,version')&&valid(HEX,item.destination)&&
    valid(HEX,item.version)&&valid(HEX,item.revision)&&
    valid(PUBLIC,item.provider)&&(item.model===''||valid(PUBLIC,item.model))&&EFFORTS.includes(item.effort)&&
    [true,false,null].includes(item.busy)&&typeof item.history==='boolean';
}
export function homeReport(input) {
  const map=input.home;
  if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).some(who=>!PEOPLE.includes(who)||
      input.on[who]!=='all'||!input.slots?.[who]?.length||!validInfo(map[who])))throw invalid();
  return map;
}
export function homeSnapshot(row,can,now) {
  if(!row||Math.abs(now-Date.parse(row.updated_at))>=FRESH)return;
  const out={},map=fields(row).home;
  for(const who of PEOPLE)if(can[who]===''&&validInfo(map?.[who])) {
    const {destination,...display}=map[who];
    out[who]={...display,options:[]};
  }
  if(Object.keys(out).length)return out;
}
// 设备、授权和同一代内的近况都必须在交付的那个事务里仍然有效。
const latest=`EXISTS(SELECT 1 FROM matrix_buddy_chat d WHERE d.id=? AND d.updated_at>?
    AND json_extract(d.meta_json,'$.generation')=? AND json_extract(d.meta_json,?)=?
    AND json_extract(d.meta_json,?)=? AND json_extract(d.meta_json,?)=1)`;
const bound=(owner,who,generation,version,revision,now)=>['desk:'+owner,iso(now-FRESH),generation,
  '$.home.'+who+'.version',version,'$.home.'+who+'.revision',revision,'$.home.'+who+'.history'];
function current(row,who,version,revision,now,generation,epoch) {
  const h=fields(row),m=h.home?.[who];
  return h.generation===generation&&h.on?.[who]==='all'&&h.slots?.[who]?.includes(epoch)&&
    Math.abs(now-Date.parse(row.updated_at))<FRESH&&validInfo(m)&&m.history&&m.version===version&&m.revision===revision;
}
export async function homeView(db,request,owner,who,device,readLink) {
  const input=await bodyFor(request),{id,op,version,revision,key}=input;
  if(!PEOPLE.includes(who)||!valid(UUID,id)||!valid(HEX,version)||!valid(HEX,revision)||
     !(op==='read'&&keys(input,'id,op,revision,version')||op==='start'&&keys(input,'id,key,op,revision,version')&&b64(key,88)))throw invalid();
  const now=Date.now(),rowId=stem(owner)+id,at=iso(now),from=iso(now-LIFE);
  const {desk,can,epoch}=await readLink(now);
  if(can||!current(desk,who,version,revision,now,device.generation,epoch))throw fail(409,'HOME_CHANGED','主聊天状态已变化，请稍后重试');
  if(op==='start') {
    const details={id,who,version,revision,key,device:device.id,grant:device.grant,generation:device.generation};
    // 同时开两个标签页，各取各的。总数有限，早退的页面无需发送清理请求。
    const started=await db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
      SELECT ?,?,'-',?,'state','home-wait','',?,?,? WHERE ${chatGrantGuard}
      AND (SELECT count(*) FROM matrix_buddy_chat WHERE ${active} AND created_at>?)<?
      ON CONFLICT(id) DO NOTHING`)
      .bind(rowId,owner,epoch,JSON.stringify(details),at,at,...chatGrantArgs(device,owner),...range(owner),owner,from,MAX_OPEN).run();
    if(!started.meta.changes)throw fail(409,'HOME_BUSY','主聊天正在同步，请稍后重试');
    return reply({id,pending:true});
  }
  // 同一份只能由原设备、原授权、原助手取一次。取走时同时清除密文。
  const where=`id=? AND user_id=? AND epoch=? AND who='-' AND role='state' AND created_at>?
    AND json_extract(meta_json,'$.who')=? AND json_extract(meta_json,'$.version')=?
    AND json_extract(meta_json,'$.device')=? AND json_extract(meta_json,'$.grant')=?
    AND json_extract(meta_json,'$.generation')=? AND json_extract(meta_json,'$.revision')=? AND ${chatGrantGuard} AND ${latest}`;
  const args=[rowId,owner,epoch,from,who,version,device.id,device.grant,device.generation,revision,...chatGrantArgs(device,owner),
    ...bound(owner,who,device.generation,version,revision,now)];
  const [found]=await db.batch([
    db.prepare(`SELECT state,text FROM matrix_buddy_chat WHERE ${where}`).bind(...args),
    db.prepare(`DELETE FROM matrix_buddy_chat WHERE ${where} AND state='home-ready'`).bind(...args)]);
  const row=found.results[0];
  if(row?.state==='home-wait')return reply({id,pending:true});
  if(row?.state!=='home-ready')throw fail(409,'HOME_EXPIRED','请重新同步主聊天');
  return reply({id,pending:false,box:JSON.parse(row.text)});
}

// 随已验签报到同批查有序主键的小范围，不遍历话题和历史。老接单台不会收到这些字段。
export function homeRequests(db,owner) {
  return db.prepare(`SELECT id,state,epoch,meta_json,created_at FROM matrix_buddy_chat WHERE changes()=1
    AND ${active} ORDER BY id LIMIT ?`).bind(...range(owner),owner,MAX_OPEN*2);
}
export async function pendingHome(db,owner,rows,env,input,now,allowed,ready) {
  const out=[],done=[],generation=chatGeneration(env);
  for(const row of rows) {
    const m=fields(row),{id,who,version,revision,key}=m;
    if(now-Date.parse(row.created_at)>=LIFE||m.generation!==generation||!valid(UUID,id)||row.id!==stem(owner)+id||
       !PEOPLE.includes(who)||!input.home?.[who]?.history||input.home[who].version!==version||input.home[who].revision!==revision||
       !input.slots?.[who]?.includes(row.epoch)||!m.grant||allowed.get(m.device)?.grant!==m.grant) {
      done.push(db.prepare('DELETE FROM matrix_buddy_chat WHERE id=? AND user_id=? AND created_at=?').bind(row.id,owner,row.created_at));
    } else if(row.state==='home-wait'&&out.length<2)out.push({id,who,key,version,revision});
    else if(row.state==='home-ready'&&!ready.includes(who))ready.push(who);
  }
  if(done.length)await db.batch(done);
  return out;
}
export async function homeReply(db,owner,input,env,stamp) {
  const {who,id,version,revision,box}=input;
  if(!keys(input,'box,id,op,revision,version,who')||!PEOPLE.includes(who)||!valid(UUID,id)||!valid(HEX,version)||!valid(HEX,revision)||
    !keys(box,'data,iv,key')||!b64(box.key,88)||!b64(box.iv,16)||typeof box.data!=='string'||
    box.data.length<24||box.data.length>160000||box.data.length%4||!b64(box.data,box.data.length))throw invalid();
  const row=await db.prepare("SELECT meta_json,epoch,created_at FROM matrix_buddy_chat WHERE id=? AND user_id=? AND state='home-wait'")
    .bind(stem(owner)+id,owner).first(),m=fields(row);
  const now=Date.now(),created=Date.parse(row?.created_at);
  if(!row||m.who!==who||m.version!==version||m.revision!==revision||!m.grant||m.generation!==chatGeneration(env)||
     !(now-created<LIFE)||stamp<created-60000)return reply({saved:false});
  const d=(await chatDevicesAllowed(storeFor(db),owner,env)).get(m.device);
  if(d?.grant!==m.grant)return reply({saved:false});
  const changed=await db.prepare(`UPDATE matrix_buddy_chat SET state='home-ready',text=?,updated_at=?
    WHERE id=? AND user_id=? AND meta_json=? AND created_at=? AND state='home-wait' AND ${chatGrantGuard} AND ${latest}`)
    .bind(JSON.stringify(box),iso(now),stem(owner)+id,owner,row.meta_json,row.created_at,...chatGrantArgs(d,owner),
      ...bound(owner,who,d.generation,version,revision,now)).run();
  return reply({saved:!!changed.meta.changes});
}
