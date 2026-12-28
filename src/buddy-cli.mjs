// 模型直聊不占用两位助手的会话或队列。每轮问题和答案同一行，状态和编号有独立前缀。
import {chatDevicesAllowed,chatGeneration,chatGrantArgs,chatGrantGuard} from './ayah-devices.mjs';
import {READING_LIMITS,readingQuestion} from '../reading/question.mjs';
import {bodyFor,fail} from './security.mjs';
import {storeFor} from './storage.mjs';

const models=['cli-astra','cli-sol','cli-opus','cli-sonnet','cli-neon','cli-carbon'];
// agent-* 固定对话身份，engine 才是每次提交时选中的模型。两种接单台互不认领。
const identities=['agent-aya','agent-erha'];
export const agentDeskId=owner=>'agent:desk:'+owner;
export function agentCapabilities(row,device,now){
  const meta=live(row,now)&&rowMeta(row);
  return meta&&meta.generation===device.generation?meta.agents:{};
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const iso=ms=>new Date(ms).toISOString(),ttl=240000;
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const bad=()=>fail(400,'VALIDATION_ERROR','直聊参数不对');
const gone=()=>fail(409,'CHAT_GONE','这句话已结束、已撤回或授权已变化。');
const rowMeta=row=>JSON.parse(row.meta_json);
const deskId=owner=>'cli:desk:'+owner;
const thread="user_id=? AND who='-' AND json_extract(meta_json,'$.model')=?";
const epochSql="COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE "+thread+" AND role='mark' ORDER BY created_at DESC,rowid DESC LIMIT 1),0)";
const openSql="EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE "+thread+" AND created_at>? AND state IN ('cli-queued','cli-taken','agent-queued','agent-taken'))";
const stampSql="INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)";
const live=(row,now)=>row&&now-Date.parse(row.updated_at)<95000;
const recent=(now)=>iso(now-ttl);
const modelReady=(row,model,device,now)=>live(row,now)&&rowMeta(row).generation===device.generation&&rowMeta(row).models.includes(model);
function visible(row,now) {
  const meta=rowMeta(row),id=row.id.slice(row.id.indexOf(':')+1),at=row.created_at,epoch=row.epoch;
  if(row.role==='mark')return [{id,at,epoch,role:'mark',text:''}];
  let state=row.state.slice(row.state.indexOf('-')+1),why=meta.why;
  if(['queued','taken'].includes(state)&&at<=recent(now)){state='failed';why='timeout';}
  const selected=meta.engine?{model:meta.engine,effort:meta.effort}:{};
  const me={...selected,id,at,epoch,text:row.text,role:'me',kind:'say',state,why,cli:true};
  if(state==='taken')me.stage='working';
  if(state!=='done')return [me];
  return [me,{...selected,id:id+':answer',at:row.updated_at,epoch,text:meta.answer,role:'buddy',tag:'said',to:id}];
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
  const agent=identities.includes(model);
  // 同一快照里只多读两位固定助手未结束的状态，不带出另一人的正文、编号或模型设置。
  const [desk,marks,rows,active]=await db.batch([
    db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(agent?agentDeskId(owner):deskId(owner)),
    db.prepare('SELECT '+epochSql+' AS epoch').bind(...args),query,
    ...(agent?[db.prepare(`SELECT json_extract(meta_json,'$.model') AS who,state FROM matrix_buddy_chat
      WHERE user_id=? AND who='-' AND role='me' AND state IN ('agent-queued','agent-taken') AND created_at>?
      ORDER BY created_at DESC,rowid DESC`).bind(owner,recent(now))]:[])]);

  const agents=agent?agentCapabilities(desk.results[0],device,now):undefined;
  const agentActivity=agent?Object.fromEntries(Object.keys(agents).map(who=>{
    const pending=active.results.find(row=>row.who===who);
    return [who,pending?pending.state.slice(6):'idle'];
  })):undefined;
  const epoch=marks.results[0].epoch,ready=agent?agents[model]:modelReady(desk.results[0],model,device,now);
  return reply({now:iso(now),agents,agentActivity,model,device:'allowed',grant:device.tag,desk:{on:{[model]:ready?'all':'off'}},
    can:{[model]:ready?'':'cli-offline'},chats:{[model]:{epoch,more:rows.results.length>size||epoch>0,messages:history(rows.results)}}});
}
// 书房只列可用模型或按本次设备的编号查一条回执，不提供跨设备聊天历史。
async function readerPage(db,owner,request,device,now){
  const query=new URL(request.url).searchParams;
  if(!query.size){
    const desk=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)).first();
    return reply({grant:device.tag,models:models.filter(model=>modelReady(desk,model,device,now))});
  }
  const id=query.get('id');
  if(query.size!==1||!uuid.test(id))throw bad();
  if(request.headers.get('X-Buddy-Grant')!==device.tag)throw gone();
  const row=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=? AND '+thread+
    " AND json_extract(meta_json,'$.device')=? AND json_extract(meta_json,'$.grant')=? AND "+chatGrantGuard)
    .bind('cli:'+id,owner,'reader',device.id,device.grant,...chatGrantArgs(device,owner)).first();
  if(!row)return reply({id,found:false});
  const [message,answer]=visible(row,now);
  return reply({id,found:true,model:message.model,state:message.state,why:message.why,
    ...(answer?{answer:answer.text,at:answer.at}:{})});
}

export async function cliChat(db,request,owner,model,action,device,sayInput) {
  const agent=identities.includes(model),prefix=agent?'agent':'cli';
  const reader=model==='reader';
  if(!agent&&!reader&&!models.includes(model))throw bad();
  const now=Date.now(),at=iso(now),args=[owner,model],grant=chatGrantArgs(device,owner);
  if(reader&&request.method==='GET')return readerPage(db,owner,request,device,now);
  if(request.method==='GET')return page(db,owner,model,new URL(request.url),device,now);
  if(request.headers.get('X-Buddy-Grant')!==device.tag)throw fail(409,'CHAT_GRANT','聊天授权已变化');
  const body=await bodyFor(request);
  if(action==='cancel'){
    if(!['id','id,stop'].includes(Object.keys(body).sort().join())||!uuid.test(body.id)||('stop' in body&&body.stop!==true))throw bad();
    // 已经取走只能停止，不能对用户声称没有投递。
    const result=await db.prepare("UPDATE matrix_buddy_chat SET state=?,updated_at=?,meta_json=json_set(meta_json,'$.why','stopped') WHERE "+
      thread+" AND id=? AND state=? AND "+chatGrantGuard)
      .bind(prefix+(body.stop?'-failed':'-cancelled'),at,...args,prefix+':'+body.id,prefix+(body.stop?'-taken':'-queued'),...grant).run();
    if(!result.meta.changes)throw gone();
    return reply({cancelled:true});
  }
  const details={model,device:device.id,grant:device.grant};
  const busy=()=>fail(409,'CHAT_BUSY','本轮仍在回复或对话已变化，请刷新后再试。');
  if(action==='reset'){
    if(Object.keys(body).join()!=='epoch'||!Number.isSafeInteger(body.epoch)||body.epoch<0)throw bad();
    const next=body.epoch+1;
    const result=await db.prepare(stampSql+" SELECT ?,?,'-',?,'mark',?,'',?,?,? WHERE "+chatGrantGuard+
      ' AND '+epochSql+'=? AND NOT '+openSql+' ON CONFLICT(id) DO NOTHING')
      .bind(prefix+':mark:'+owner+':'+model+':'+next,owner,next,prefix+'-reset',JSON.stringify({model}),at,at,...grant,...args,body.epoch,...args,recent(now)).run();
    if(!result.meta.changes)throw busy();
    return reply({started:true});
  }
  const {model:engine,effort,...message}=body;
  if(reader){
    if(Object.keys(body).sort().join()!=='chapterTitle,id,model,question,quote,title'||!models.includes(engine))throw bad();
    details.engine=engine;
  }
  // 书房「本章概括」要带上这一章的正文，只放宽这一处的字数。每小时次数、同时一句、设备授权都照旧。
  const msg=reader?sayInput({id:body.id,text:readingQuestion(body)},READING_LIMITS.text):sayInput(agent?message:body);
  if(msg.kind!=='say')throw bad();
  const id=prefix+':'+msg.id;
  const desk=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(agent?agentDeskId(owner):deskId(owner)).first();
  if(agent){
    if(!models.includes(engine)||typeof effort!=='string')throw bad();
    if(!agentCapabilities(desk,device,now)[model]?.[engine]?.includes(effort))
      throw fail(409,'CHAT_OFFLINE','这位助手的模型或强度暂时不可用，草稿已保留。');
    Object.assign(details,{engine,effort,instance:rowMeta(desk).instance});
  }else if(!modelReady(desk,reader?engine:model,device,now))throw fail(409,'CHAT_OFFLINE','这个模型暂时未连接，草稿已保留。');
  const [written,found]=await db.batch([
    db.prepare(stampSql+" SELECT ?,?,'-',?,'me',?,?,?,?,? WHERE "+chatGrantGuard+
      ' AND '+epochSql+'=? AND NOT '+openSql+
      " AND (SELECT COUNT(*) FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role='me' AND created_at>?)<120 ON CONFLICT(id) DO NOTHING")
      .bind(id,owner,msg.epoch,prefix+'-queued',msg.text,JSON.stringify(details),at,at,...grant,...args,msg.epoch,...args,recent(now),owner,iso(now-3600000)),
    db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=? AND '+thread).bind(id,...args)]);
  const row=found.results[0];
  if(!written.meta.changes&&(!row||row.text!==msg.text||row.epoch!==msg.epoch||rowMeta(row).grant!==device.grant||
    (reader&&rowMeta(row).engine!==engine)||(agent&&(rowMeta(row).engine!==engine||rowMeta(row).effort!==effort))))throw busy();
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
    db.prepare(`SELECT id,CASE json_extract(meta_json,'$.model') WHEN 'reader' THEN json_extract(meta_json,'$.engine')
      ELSE json_extract(meta_json,'$.model') END AS model FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND created_at>?
      AND state='cli-queued' ORDER BY created_at LIMIT 8`)
      .bind(owner,recent(now))]);
  return reply({items:rows.results.filter(r=>input.models.includes(r.model)).map(r=>({id:r.id.slice(4),model:r.model}))});
}
function validateAgents(agents){
  if(!agents||Array.isArray(agents)||typeof agents!=='object')throw bad();
  for(const [who,caps] of Object.entries(agents)){
    if(!identities.includes(who)||!caps||typeof caps!=='object'||Array.isArray(caps)||!Object.keys(caps).length)throw bad();
    for(const [engine,levels] of Object.entries(caps)){
      if(!models.includes(engine)||!Array.isArray(levels)||!levels.length||levels.length>4||
        levels.some(v=>!['low','medium','high','xhigh'].includes(v)))throw bad();
    }
  }
}
async function agentPull(db,owner,input,env,stamp){
  const {agents,instance}=input;
  if(Object.keys(input).sort().join()!=='agents,instance,op'||typeof instance!=='string'||!uuid.test(instance))throw bad();
  validateAgents(agents);
  const at=iso(stamp),info=JSON.stringify({agents,instance,generation:chatGeneration(env)});
  const [,rows]=await db.batch([
    db.prepare(stampSql+" VALUES(?,?,'-',0,'state','agent-live','',?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,meta_json=excluded.meta_json "+
      'WHERE updated_at<excluded.updated_at AND (updated_at<? OR meta_json<>excluded.meta_json)')
      .bind(agentDeskId(owner),owner,info,at,at,iso(stamp-40000)),
    db.prepare(`SELECT id,json_extract(meta_json,'$.model') AS model,json_extract(meta_json,'$.engine') AS engine,
      json_extract(meta_json,'$.effort') AS effort FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND created_at>? AND state='agent-queued'
      AND json_extract(meta_json,'$.instance')=? ORDER BY created_at LIMIT 8`).bind(owner,recent(Date.now()),instance)]);
  return reply({items:rows.results.filter(r=>agents[r.model]?.[r.engine]?.includes(r.effort)).map(r=>({...r,id:r.id.slice(6)}))});
}
// 保留最新完整问答，避免把长回复截在半句或把上一轮对话带进来。
function agentHistory(rows){
  let size=0;
  const result=[];
  for(const r of rows){
    size+=r.text.length+r.answer.length;
    if(size>64000)break;
    result.push(r);
  }
  return result.reverse();
}
async function cliWork(db,owner,input,env) {
  const agent=input.op.startsWith('agent'),prefix=agent?'agent':'cli';
  const {instance,...ref}=input;
  const {id,model,op,turn}=ref,now=Date.now(),at=iso(now),key=prefix+':'+id;
  const take=op===prefix+'Take';
  if(agent?(typeof instance!=='string'||!uuid.test(instance)):'instance' in input)throw bad();
  if(!(agent?identities:models).includes(model)||typeof id!=='string'||!uuid.test(id)||typeof turn!=='string'||!uuid.test(turn))throw bad();
  const keys=Object.keys(ref).sort().join();
  if(op===prefix+'Finish'?!['answer,id,model,op,turn','id,model,op,turn,why'].includes(keys):keys!=='id,model,op,turn')throw bad();
  const row=await db.prepare("SELECT * FROM matrix_buddy_chat WHERE id=? AND user_id=? AND who='-' AND created_at>?")
    .bind(key,owner,recent(now)).first();
  if(!row||row.state!==prefix+(take?'-queued':'-taken'))throw gone();
  const m=rowMeta(row);
  const reader=!agent&&m.model==='reader';
  if((reader?m.engine:m.model)!==model)throw gone();
  if((agent&&m.instance!==instance)||(!take&&m.turn!==turn))throw gone();
  const device=(await chatDevicesAllowed(storeFor(db),owner,env)).get(m.device);
  if(!device||device.grant!==m.grant){
    await db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=json_set(meta_json,'$.why','revoked'),updated_at=? WHERE id=? AND state=?").bind(prefix+'-failed',at,key,row.state).run();
    throw gone();
  }
  const guard=chatGrantArgs({...device,id:m.device},owner);
  if(take){
    const claimSql=
      db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=json_set(meta_json,'$.turn',?),updated_at=? WHERE id=? AND state=? AND "+chatGrantGuard)
        .bind(prefix+'-taken',turn,at,key,prefix+'-queued',...guard);
    if(reader){
      const claimed=await claimSql.run();
      if(!claimed.meta.changes)throw gone();
      return reply({text:row.text,history:[]});
    }
    const [claim,history]=await db.batch([claimSql,
      db.prepare("SELECT text,json_extract(meta_json,'$.answer') AS answer FROM matrix_buddy_chat WHERE changes()=1 AND "+thread+
        " AND state=? AND epoch=? AND created_at<? ORDER BY created_at DESC,rowid DESC LIMIT ?").bind(owner,model,prefix+'-done',row.epoch,row.created_at,agent?48:6)]);
    if(!claim.meta.changes)throw gone();
    if(agent)return reply({epoch:row.epoch,text:row.text,engine:m.engine,effort:m.effort,history:agentHistory(history.results)});
    return reply({text:row.text,history:history.results.reverse().map(r=>({text:r.text,answer:r.answer.slice(0,2000)}))});
  }
  if(op===prefix+'Check')return reply({active:true});
  const {answer,why}=input;
  if('answer' in input){
    if(typeof answer!=='string'||!answer.trim()||answer.length>24000||!answer.isWellFormed()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(answer))throw bad();
  }else if(!['cli-quota','cli-login','cli-unavailable','cli-long','timeout','crashed'].includes(why))throw bad();
  const done=await db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=?,updated_at=? WHERE id=? AND state=? AND json_extract(meta_json,'$.turn')=? AND "+chatGrantGuard)
    .bind(prefix+(answer?'-done':'-failed'),JSON.stringify({...m,answer,why}),at,key,prefix+'-taken',turn,...guard).run();
  if(!done.meta.changes)throw gone();
  return reply({saved:true});
}
export const cliDeskOps={cliPull,cliTake:cliWork,cliCheck:cliWork,cliFinish:cliWork,agentPull,agentTake:cliWork,agentCheck:cliWork,agentFinish:cliWork};
