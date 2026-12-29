import {measure,buddyBatch} from './read-meter.mjs';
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
// 书房边写边出。主人在书房时留一行有时效的标记：看书架只记「有人在」，东京醒着等；开着书还记下选中的模型，东京先备好命令行。
const paces=['quick','deep'],warmId=owner=>'cli:warm:'+owner;
export const READER_LIVE=Object.freeze({
  warm:65000,  // 标记多久没续就算离开了。页面每 30 秒续一次，漏一次不算
  desk:20,     // 东京一次最多能要几秒
  // 免费额度里每次请求只有 10 毫秒计算时间，看一次库连同醒来约花 0.7 毫秒，所以一次请求等着的时候最多看六次，等满了由对方接着来。
  // look 是隔多久看一次，hold 是一次最多等多久。没人在书房时长请求每 2.4 秒查看一次。五秒短请求仍等两轮，进入书房及时唤醒。
  look:450,hold:3000,page:2700,
  shelf:{look:1000,hold:6000},idle:{look:2400,hold:14000},
});
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
// 写到一半的字只在回答途中留着，结束、停下、撤权时一起去掉。
const settled="json_remove(meta_json,'$.partial','$.seq')";
const hidden=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
const written=text=>typeof text==='string'&&!!text.trim()&&text.length<=24000&&text.isWellFormed()&&!hidden.test(text);
// 没给 engine 就是在看书架。另一台设备正开着书时，它的标记不动。
const markWarm=(db,owner,engine,device,at)=>db.prepare(stampSql+" SELECT ?,?,'-',0,'state','cli-warm','',?,?,? WHERE "+chatGrantGuard+
  ' ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,meta_json=excluded.meta_json'+
  (engine?'':" WHERE json_extract(meta_json,'$.engine') IS NULL OR updated_at<?"))
  .bind(warmId(owner),owner,JSON.stringify({engine,generation:device.generation}),at,at,...chatGrantArgs(device,owner),
    ...(engine?[]:[iso(Date.parse(at)-READER_LIVE.warm)]));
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
    const {results}=measure(db,'buddy',await query.all());
    return reply({who:model,more:results.length>size,messages:history(results)});
  }
  const agent=identities.includes(model);
  // 同一快照里只多读两位固定助手未结束的状态，不带出另一人的正文、编号或模型设置。
  const [desk,marks,rows,active]=await buddyBatch(db,[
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
// 书房只列可用模型或按本次设备的编号查一条回执，不提供跨设备聊天历史。stream 告诉页面这里认得边写边出的那几样。
const readerDesk=(desk,device,now)=>({grant:device.tag,models:models.filter(model=>modelReady(desk,model,device,now)),stream:true});
async function readerPage(db,owner,request,device){
  const query=new URL(request.url).searchParams;
  if(!query.size){
    const desk=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)).first();
    return reply(readerDesk(desk,device,Date.now()));
  }
  const id=query.get('id'),seen=query.get('seen');
  if(!['id','id,seen'].includes([...query.keys()].sort().join())||!uuid.test(id)||(seen!==null&&!/^\d{1,5}$/.test(seen)))throw bad();
  if(request.headers.get('X-Buddy-Grant')!==device.tag)throw gone();
  const key='cli:'+id;
  // 每次交出内容前都按发问的设备和授权核一遍，等的途中撤权也读不到。
  const read=()=>db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=? AND '+thread+
    " AND json_extract(meta_json,'$.device')=? AND json_extract(meta_json,'$.grant')=? AND "+chatGrantGuard)
    .bind(key,owner,'reader',device.id,device.grant,...chatGrantArgs(device,owner)).first();
  const writing=row=>['cli-queued','cli-taken'].includes(row.state)&&row.created_at>recent(Date.now());
  let row=await read();
  if(row&&seen!==null&&writing(row)&&(rowMeta(row).partial||'').length<=Number(seen)){
    // 等的时候只看状态和序号，有变化才整行重读。
    const at=[row.state,rowMeta(row).seq??null].join(),end=Date.now()+READER_LIVE.page;
    let now=at;
    while(now===at&&Date.now()+READER_LIVE.look<end){
      await sleep(READER_LIVE.look);
      const next=await db.prepare("SELECT state,json_extract(meta_json,'$.seq') AS seq FROM matrix_buddy_chat WHERE id=?").bind(key).first();
      now=next?[next.state,next.seq].join():'';
    }
    if(now!==at)row=await read();
  }
  if(!row)return reply({id,found:false});
  const [message,answer]=visible(row,Date.now()),{partial}=rowMeta(row);
  if(partial&&message.state==='failed')await db.prepare('UPDATE matrix_buddy_chat SET meta_json='+settled+' WHERE id=?').bind(key).run();
  return reply({id,found:true,model:message.model,state:message.state,why:message.why,
    ...(partial&&writing(row)?{partial}:{}),...(answer?{answer:answer.text,at:answer.at}:{})});
}
// 主人在书房：shelf 是看着书架，model 是开着书、可能要问。只留一行标记，顺便带回现在能用的模型。
async function readerReady(db,owner,body,device,at){
  const key=Object.keys(body).join();
  if(key==='shelf'?body.shelf!==true:key!=='model'||!models.includes(body.model))throw bad();
  const [,desk]=await buddyBatch(db,[markWarm(db,owner,body.model,device,at),
    db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner))]);
  return reply(readerDesk(desk.results[0],device,Date.now()));
}
// 停下自己这台设备问的那一句。还没取走的算撤回，已经在写的算停止。已经结束的不动。
async function readerStop(db,owner,body,device,at){
  if(Object.keys(body).join()!=='id'||!uuid.test(body.id))throw bad();
  const result=await db.prepare("UPDATE matrix_buddy_chat SET state=CASE state WHEN 'cli-queued' THEN 'cli-cancelled' ELSE 'cli-failed' END,updated_at=?,"+
    "meta_json=json_set("+settled+",'$.why','stopped') WHERE "+thread+" AND id=? AND state IN ('cli-queued','cli-taken')"+
    " AND json_extract(meta_json,'$.device')=? AND json_extract(meta_json,'$.grant')=? AND "+chatGrantGuard)
    .bind(at,owner,'reader','cli:'+body.id,device.id,device.grant,...chatGrantArgs(device,owner)).run();
  return reply({cancelled:!!result.meta.changes});
}

export async function cliChat(db,request,owner,model,action,device,sayInput) {
  const agent=identities.includes(model),prefix=agent?'agent':'cli';
  const reader=model==='reader';
  if(!agent&&!reader&&!models.includes(model))throw bad();
  const now=Date.now(),at=iso(now),args=[owner,model],grant=chatGrantArgs(device,owner);
  if(reader&&request.method==='GET')return readerPage(db,owner,request,device);
  if(request.method==='GET')return page(db,owner,model,new URL(request.url),device,now);
  if(request.headers.get('X-Buddy-Grant')!==device.tag)throw fail(409,'CHAT_GRANT','聊天授权已变化');
  const body=await bodyFor(request);
  if(reader&&action==='ready')return readerReady(db,owner,body,device,at);
  if(reader&&action==='cancel')return readerStop(db,owner,body,device,at);
  if(action==='cancel'){
    if(!['id','id,stop'].includes(Object.keys(body).sort().join())||!uuid.test(body.id)||('stop' in body&&body.stop!==true))throw bad();
    // 已经取走只能停止，不能对用户声称没有投递。
    const result=await db.prepare("UPDATE matrix_buddy_chat SET state=?,updated_at=?,meta_json=json_set("+settled+",'$.why','stopped') WHERE "+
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
    const {pace,...fields}=body;
    if(Object.keys(fields).sort().join()!=='chapterTitle,id,model,question,quote,title'||!models.includes(engine)||
      ('pace' in body&&!paces.includes(pace)))throw bad();
    details.engine=engine;
    if(pace)details.pace=pace;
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
  const [written,found]=await buddyBatch(db,[
    db.prepare(stampSql+" SELECT ?,?,'-',?,'me',?,?,?,?,? WHERE "+chatGrantGuard+
      ' AND '+epochSql+'=? AND NOT '+openSql+
      " AND (SELECT COUNT(*) FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role='me' AND created_at>?)<120 ON CONFLICT(id) DO NOTHING")
      .bind(id,owner,msg.epoch,prefix+'-queued',msg.text,JSON.stringify(details),at,at,...grant,...args,msg.epoch,...args,recent(now),owner,iso(now-3600000)),
    db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=? AND '+thread).bind(id,...args),
    // 刚问过一句，多半还要接着问。顺手续上标记，并清掉一天内已经不在写的那几行里的半截文字：超时的，和写到一半网站退回老版、由老版收尾的。
    ...(reader?[markWarm(db,owner,engine,device,at),
      db.prepare('UPDATE matrix_buddy_chat SET meta_json='+settled+" WHERE user_id=? AND who='-' AND created_at>? AND (state<>'cli-taken' OR created_at<=?) AND json_extract(meta_json,'$.partial') IS NOT NULL")
        .bind(owner,iso(now-86400000),recent(now))]:[])]);
  const row=found.results[0];
  if(!written.meta.changes&&(!row||row.text!==msg.text||row.epoch!==msg.epoch||rowMeta(row).grant!==device.grant||
    (reader&&rowMeta(row).engine!==engine)||(agent&&(rowMeta(row).engine!==engine||rowMeta(row).effort!==effort))))throw busy();
  return reply({message:visible(row,now)[0]});
}

// 复用已校验签名的接单通道。轮询只给出编号，原文只在原子认领成功后返回一次。
// 带 wait 的是新东京程序：在这一次请求里等，有新问题马上回。know 是它上次听到的情形：空的是没人在书房，shelf 是在看书架，其余是开着书选中的模型。
// 和现在的情形对不上也马上回，两次取话之间变的不会漏。没带 know 的，只在开着书时才等。
async function cliPull(db,owner,input,env,stamp) {
  const waits='wait' in input,{know}=input;
  if(Object.keys(input).sort().join()!==(waits?know===undefined?'models,op,wait':'know,models,op,wait':'models,op')||!Array.isArray(input.models)||input.models.length>models.length||
    input.models.some(m=>!models.includes(m))||(waits&&(!Number.isInteger(input.wait)||input.wait<1||input.wait>READER_LIVE.desk))||
    (know!==undefined&&!['','shelf',...models].includes(know)))throw bad();
  const at=iso(stamp),generation=chatGeneration(env),info=JSON.stringify({models:input.models,generation}),from=Date.now();
  const look=()=>db.prepare(`SELECT * FROM (SELECT id,state,meta_json,created_at,updated_at FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND created_at>?
    AND state='cli-queued' ORDER BY created_at LIMIT 8) UNION ALL SELECT id,state,meta_json,created_at,updated_at FROM matrix_buddy_chat WHERE id=?`)
    .bind(owner,recent(Date.now()),warmId(owner));
  const sort=({results})=>{
    const items=[],now=Date.now();
    let warm=null;
    for(const row of results){
      const m=rowMeta(row),reader=m.model==='reader',model=reader?m.engine:m.model;
      if(row.state==='cli-warm'){if(m.generation===generation&&now-Date.parse(row.updated_at)<READER_LIVE.warm)warm={model:m.engine||null};}
      else if(input.models.includes(model))items.push({id:row.id.slice(4),model,...(waits&&reader?{reader,...(m.pace?{pace:m.pace}:{})}:{})});
    }
    return {items,warm};
  };
  const [,first]=await buddyBatch(db,[
    db.prepare(stampSql+" VALUES(?,?,'-',0,'state','cli-live','',?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,meta_json=excluded.meta_json "+
      'WHERE updated_at<excluded.updated_at AND (updated_at<? OR meta_json<>excluded.meta_json)')
      // 长等待的来得稀，早一点续，免得漏一次就被当成不在线。
      .bind(deskId(owner),owner,info,at,at,iso(stamp-(waits?30000:40000))),look()]);
  let found=sort(first);
  if(!waits)return reply({items:found.items});
  const state=()=>found.warm?found.warm.model||'shelf':'',now=state(),known=know??now;
  const pace=!now?(input.wait<=5?{look:2200,hold:5000}:READER_LIVE.idle):now==='shelf'?READER_LIVE.shelf:READER_LIVE,end=from+Math.min(input.wait*1000,pace.hold);
  if(know===undefined&&!found.warm?.model)return reply(found);
  // 主人进了书房、打开了书、换了模型，都早点回，好让东京跟着换。
  while(!found.items.length&&state()===known&&Date.now()+pace.look<end){
    await sleep(pace.look);
    found=sort(measure(db,'buddy',await look().all()));
  }
  return reply(found);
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
  const [,rows]=await buddyBatch(db,[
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
  const take=op===prefix+'Take',part=op==='cliPart';
  if(agent?(typeof instance!=='string'||!uuid.test(instance)):'instance' in input)throw bad();
  if(!(agent?identities:models).includes(model)||typeof id!=='string'||!uuid.test(id)||typeof turn!=='string'||!uuid.test(turn))throw bad();
  const keys=Object.keys(ref).sort().join();
  if(op===prefix+'Finish'?!['answer,id,model,op,turn','id,model,op,turn,why'].includes(keys):
    keys!==(part?'id,model,op,seq,text,turn':'id,model,op,turn'))throw bad();
  if(part&&(!Number.isInteger(input.seq)||input.seq<1||input.seq>99999||!written(input.text)))throw bad();
  // 授权和这一句同时读，省一个来回。真正写的那一下还会在同一条语句里再核一次授权。
  const [row,allowed]=await Promise.all([db.prepare("SELECT * FROM matrix_buddy_chat WHERE id=? AND user_id=? AND who='-' AND created_at>?")
    .bind(key,owner,recent(now)).first(),chatDevicesAllowed(storeFor(db),owner,env)]);
  if(!row||row.state!==prefix+(take?'-queued':'-taken'))throw gone();
  const m=rowMeta(row);
  const reader=!agent&&m.model==='reader';
  if((reader?m.engine:m.model)!==model)throw gone();
  if((agent&&m.instance!==instance)||(!take&&m.turn!==turn))throw gone();
  if(part&&!reader)throw bad();
  const device=allowed.get(m.device);
  if(!device||device.grant!==m.grant){
    await db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=json_set("+settled+",'$.why','revoked'),updated_at=? WHERE id=? AND state=?").bind(prefix+'-failed',at,key,row.state).run();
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
    const [claim,history]=await buddyBatch(db,[claimSql,
      db.prepare("SELECT text,json_extract(meta_json,'$.answer') AS answer FROM matrix_buddy_chat WHERE changes()=1 AND "+thread+
        " AND state=? AND epoch=? AND created_at<? ORDER BY created_at DESC,rowid DESC LIMIT ?").bind(owner,model,prefix+'-done',row.epoch,row.created_at,agent?48:6)]);
    if(!claim.meta.changes)throw gone();
    if(agent)return reply({epoch:row.epoch,text:row.text,engine:m.engine,effort:m.effort,history:agentHistory(history.results)});
    return reply({text:row.text,history:history.results.reverse().map(r=>({text:r.text,answer:r.answer.slice(0,2000)}))});
  }
  if(op===prefix+'Check')return reply({active:true});
  if(part){
    // 序号只能往前走，晚到的旧半截不盖掉新的。
    if((m.seq||0)>=input.seq)return reply({active:true,saved:false});
    const saved=await db.prepare("UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.partial',?,'$.seq',?),updated_at=? WHERE id=? AND state='cli-taken'"+
      " AND json_extract(meta_json,'$.turn')=? AND COALESCE(json_extract(meta_json,'$.seq'),0)<? AND "+chatGrantGuard)
      .bind(input.text,input.seq,at,key,turn,input.seq,...guard).run();
    if(saved.meta.changes)return reply({active:true,saved:true});
    const after=await db.prepare('SELECT state,meta_json FROM matrix_buddy_chat WHERE id=?').bind(key).first();
    if(after?.state!=='cli-taken'||!(rowMeta(after).seq>=input.seq))throw gone();
    return reply({active:true,saved:false});
  }
  const {answer,why}=input,{partial,seq,...kept}=m;
  if('answer' in input){
    if(!written(answer))throw bad();
  }else if(!['cli-quota','cli-login','cli-unavailable','cli-long','timeout','crashed'].includes(why))throw bad();
  const done=await db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=?,updated_at=? WHERE id=? AND state=? AND json_extract(meta_json,'$.turn')=? AND "+chatGrantGuard)
    .bind(prefix+(answer?'-done':'-failed'),JSON.stringify({...kept,answer,why}),at,key,prefix+'-taken',turn,...guard).run();
  if(!done.meta.changes)throw gone();
  return reply({saved:true});
}
export const cliDeskOps={cliPull,cliTake:cliWork,cliCheck:cliWork,cliPart:cliWork,cliFinish:cliWork,agentPull,agentTake:cliWork,agentCheck:cliWork,agentFinish:cliWork};
