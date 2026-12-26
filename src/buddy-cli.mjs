// 模型直聊不占用两位助手的会话或队列。每轮问题和答案同一行，状态和编号有独立前缀。
import {chatDevicesAllowed,chatGeneration,chatGrantArgs,chatGrantGuard} from './ayah-devices.mjs';
import {bodyFor,fail} from './security.mjs';
import {storeFor} from './storage.mjs';

const models=['cli-astra','cli-sol','cli-opus','cli-sonnet','cli-neon','cli-carbon'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const iso=ms=>new Date(ms).toISOString(),ttl=240000;
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const bad=()=>fail(400,'VALIDATION_ERROR','直聊参数不对');
const gone=()=>fail(409,'CHAT_GONE','这句话已结束、已撤回或授权已变化。');
const rowMeta=row=>JSON.parse(row.meta_json);
const deskId=owner=>'cli:desk:'+owner;
const thread="user_id=? AND who='-' AND json_extract(meta_json,'$.model')=?";
const epochSql="COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE "+thread+" AND role='mark' ORDER BY created_at DESC,rowid DESC LIMIT 1),0)";
const openSql="EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE "+thread+" AND created_at>? AND state IN ('cli-queued','cli-taken'))";
const stampSql="INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)";
const live=(row,now)=>row&&now-Date.parse(row.updated_at)<95000;
const recent=(now)=>iso(now-ttl);
const modelReady=(row,model,device,now)=>live(row,now)&&rowMeta(row).generation===device.generation&&rowMeta(row).models.includes(model);
function visible(row,now) {
  const meta=rowMeta(row),id=row.id.slice(4),at=row.created_at,epoch=row.epoch;
  if(row.role==='mark')return [{id,at,epoch,role:'mark',text:''}];
  let state=row.state.slice(4),why=meta.why;
  if(['queued','taken'].includes(state)&&at<=recent(now)){state='failed';why='timeout';}
  const me={id,at,epoch,text:row.text,role:'me',kind:'say',state,why,cli:true};
  if(state==='taken')me.stage='working';
  if(state!=='done')return [me];
  return [me,{id:id+':answer',at:row.updated_at,epoch,text:meta.answer,role:'buddy',tag:'said',to:id}];
}
async function page(db,owner,model,url,device,now) {
  const before=url.searchParams.get('before');
  if(url.search&&([...url.searchParams.keys()].sort().join()!=='before,who'||url.searchParams.get('who')!==model||
    !before||before.length>40||!Number.isFinite(Date.parse(before))))throw bad();
  const args=[owner,model],size=24;
  const filter=before?"role IN ('me','mark') AND created_at<?":"role='me' AND epoch="+epochSql;
  const query=db.prepare('SELECT * FROM matrix_buddy_chat WHERE '+thread+' AND '+filter+' ORDER BY created_at DESC,rowid DESC LIMIT ?')
    .bind(...args,...(before?[before]:args),size+1);
  const history=rows=>rows.slice(0,size).reverse().flatMap(row=>visible(row,now));
  if(before){
    const {results}=await query.all();
    return reply({who:model,more:results.length>size,messages:history(results)});
  }
  const [desk,marks,rows]=await db.batch([
    db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)),
    db.prepare('SELECT '+epochSql+' AS epoch').bind(...args),query]);
  const epoch=marks.results[0].epoch,ready=modelReady(desk.results[0],model,device,now);
  return reply({now:iso(now),model,device:'allowed',grant:device.tag,desk:{on:{[model]:ready?'all':'off'}},
    can:{[model]:ready?'':'cli-offline'},chats:{[model]:{epoch,more:rows.results.length>size||epoch>0,messages:history(rows.results)}}});
}
export async function cliChat(db,request,owner,model,action,device,sayInput) {
  if(!models.includes(model))throw bad();
  const now=Date.now(),at=iso(now),args=[owner,model],grant=chatGrantArgs(device,owner);
  if(request.method==='GET')return page(db,owner,model,new URL(request.url),device,now);
  if(request.headers.get('X-Buddy-Grant')!==device.tag)throw fail(409,'CHAT_GRANT','聊天授权已变化');
  const body=await bodyFor(request);
  if(action==='cancel'){
    if(!['id','id,stop'].includes(Object.keys(body).sort().join())||!uuid.test(body.id)||('stop' in body&&body.stop!==true))throw bad();
    // 已经取走只能停止，不能对用户声称没有投递。
    const result=await db.prepare("UPDATE matrix_buddy_chat SET state=?,updated_at=?,meta_json=json_set(meta_json,'$.why','stopped') WHERE "+
      thread+" AND id=? AND state=? AND "+chatGrantGuard)
      .bind(body.stop?'cli-failed':'cli-cancelled',at,...args,'cli:'+body.id,body.stop?'cli-taken':'cli-queued',...grant).run();
    if(!result.meta.changes)throw gone();
    return reply({cancelled:true});
  }
  const details={model,device:device.id,grant:device.grant};
  const busy=()=>fail(409,'CHAT_BUSY','本轮仍在回复或对话已变化，请刷新后再试。');
  if(action==='reset'){
    if(Object.keys(body).join()!=='epoch'||!Number.isSafeInteger(body.epoch)||body.epoch<0)throw bad();
    const next=body.epoch+1;
    const result=await db.prepare(stampSql+" SELECT ?,?,'-',?,'mark','cli-reset','',?,?,? WHERE "+chatGrantGuard+
      ' AND '+epochSql+'=? AND NOT '+openSql+' ON CONFLICT(id) DO NOTHING')
      .bind('cli:mark:'+owner+':'+model+':'+next,owner,next,JSON.stringify({model}),at,at,...grant,...args,body.epoch,...args,recent(now)).run();
    if(!result.meta.changes)throw busy();
    return reply({started:true});
  }
  const msg=sayInput(body);
  if(msg.kind!=='say')throw bad();
  const id='cli:'+msg.id;
  const desk=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)).first();
  if(!modelReady(desk,model,device,now))throw fail(409,'CHAT_OFFLINE','这个模型暂时未连接，草稿已保留。');
  const [written,found]=await db.batch([
    db.prepare(stampSql+" SELECT ?,?,'-',?,'me','cli-queued',?,?,?,? WHERE "+chatGrantGuard+
      ' AND '+epochSql+'=? AND NOT '+openSql+
      " AND (SELECT COUNT(*) FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role='me' AND created_at>?)<120 ON CONFLICT(id) DO NOTHING")
      .bind(id,owner,msg.epoch,msg.text,JSON.stringify(details),at,at,...grant,...args,msg.epoch,...args,recent(now),owner,iso(now-3600000)),
    db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=? AND '+thread).bind(id,...args)]);
  const row=found.results[0];
  if(!written.meta.changes&&(!row||row.text!==msg.text||row.epoch!==msg.epoch||rowMeta(row).grant!==device.grant))throw busy();
  return reply({message:visible(row,now)[0]});
}

// 复用已校验签名的接单通道。轮询只给出编号，原文只在原子认领成功后返回一次。
async function cliPull(db,owner,input,env,stamp) {
  if(Object.keys(input).sort().join()!=='models,op'||!Array.isArray(input.models)||input.models.length>models.length||
    input.models.some(m=>!models.includes(m)))throw bad();
  const at=iso(stamp),now=Date.now(),info=JSON.stringify({models:input.models,generation:chatGeneration(env)});
  const [,rows]=await db.batch([
    db.prepare(stampSql+" VALUES(?,?,'-',0,'state','cli-live','',?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,meta_json=excluded.meta_json "+
      'WHERE updated_at<excluded.updated_at AND (updated_at<? OR meta_json<>excluded.meta_json)')
      .bind(deskId(owner),owner,info,at,at,iso(stamp-40000)),
    db.prepare("SELECT id,json_extract(meta_json,'$.model') AS model FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND created_at>? AND state='cli-queued' ORDER BY created_at LIMIT 8")
      .bind(owner,recent(now))]);
  return reply({items:rows.results.filter(r=>input.models.includes(r.model)).map(r=>({id:r.id.slice(4),model:r.model}))});
}
async function cliWork(db,owner,input,env) {
  const {id,model,op,turn}=input,now=Date.now(),at=iso(now),key='cli:'+id;
  if(!models.includes(model)||!uuid.test(id)||!uuid.test(turn))throw bad();
  const keys=Object.keys(input).sort().join();
  if(op==='cliFinish'?!['answer,id,model,op,turn','id,model,op,turn,why'].includes(keys):keys!=='id,model,op,turn')throw bad();
  const row=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=? AND '+thread+' AND created_at>?').bind(key,owner,model,recent(now)).first();
  if(!row||row.state!==(op==='cliTake'?'cli-queued':'cli-taken'))throw gone();
  const m=rowMeta(row);
  if(op!=='cliTake'&&m.turn!==turn)throw gone();
  const device=(await chatDevicesAllowed(storeFor(db),owner,env)).get(m.device);
  if(!device||device.grant!==m.grant){
    await db.prepare("UPDATE matrix_buddy_chat SET state='cli-failed',meta_json=json_set(meta_json,'$.why','revoked'),updated_at=? WHERE id=? AND state=?").bind(at,key,row.state).run();
    throw gone();
  }
  const guard=chatGrantArgs({...device,id:m.device},owner);
  if(op==='cliTake'){
    const [claim,history]=await db.batch([
      db.prepare("UPDATE matrix_buddy_chat SET state='cli-taken',meta_json=json_set(meta_json,'$.turn',?),updated_at=? WHERE id=? AND state='cli-queued' AND "+chatGrantGuard)
        .bind(turn,at,key,...guard),
      db.prepare("SELECT text,json_extract(meta_json,'$.answer') AS answer FROM matrix_buddy_chat WHERE changes()=1 AND "+thread+
        " AND state='cli-done' AND epoch=? AND created_at<? ORDER BY created_at DESC LIMIT 6").bind(owner,model,row.epoch,row.created_at)]);
    if(!claim.meta.changes)throw gone();
    return reply({text:row.text,history:history.results.reverse().map(r=>({text:r.text,answer:r.answer.slice(0,2000)}))});
  }
  if(op==='cliCheck')return reply({active:true});
  const {answer,why}=input;
  if('answer' in input){
    if(typeof answer!=='string'||!answer.trim()||answer.length>24000||!answer.isWellFormed()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(answer))throw bad();
  }else if(!['cli-quota','cli-login','cli-unavailable','cli-long','timeout','crashed'].includes(why))throw bad();
  const done=await db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=?,updated_at=? WHERE id=? AND state='cli-taken' AND json_extract(meta_json,'$.turn')=? AND "+chatGrantGuard)
    .bind(answer?'cli-done':'cli-failed',JSON.stringify({...m,answer,why}),at,key,turn,...guard).run();
  if(!done.meta.changes)throw gone();
  return reply({saved:true});
}
export const cliDeskOps={cliPull,cliTake:cliWork,cliCheck:cliWork,cliFinish:cliWork};
