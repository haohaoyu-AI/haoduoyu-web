import {legalPreference} from '../reading/preferences.mjs';
import {deskPage,deskReport,deliverDesk,enqueueDesk} from './reader-desk.mjs';
import {memoryFor} from './buddy-memory.mjs';
import {measure,buddyBatch} from './read-meter.mjs';
// 模型直聊不占用两位助手的会话或队列。每轮问题和答案同一行，状态和编号有独立前缀。
import {chatDevicesAllowed,chatGeneration,chatGrantArgs,chatGrantGuard} from './ayah-devices.mjs';
import {webRequest,publicWords} from '../reading/web-request.mjs';
import {READING_LIMITS,readingQuestion} from '../reading/question.mjs';
import {bodyFor,fail} from './security.mjs';
import {storeFor} from './storage.mjs';

const models=['cli-astra','cli-sol','cli-opus','cli-sonnet','cli-neon','cli-carbon'];
// agent-* 固定对话身份，engine 才是每次提交时选中的模型。两种接单台互不认领。
export const identities=['agent-aya','agent-erha','agent-shutong'];
export const agentDeskId=owner=>'agent:desk:'+owner;
// 三位的前台和直连是东京同一个程序，报到写在同一行里，不另占一行、不多查一次。单独报到的旧写法也认。
export const agentDesks=owner=>[agentDeskId(owner),deskId(owner)];
const agentDesk=(rows,device,now)=>rows.filter(row=>live(row,now)).map(rowMeta)
  .find(meta=>meta.generation===device.generation&&meta.agents&&Object.keys(meta.agents).length);
export const agentCapabilities=(rows,device,now)=>agentDesk(rows,device,now)?.agents||{};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ttl=240000;
const iso=ms=>new Date(ms).toISOString();
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const bad=()=>fail(400,'VALIDATION_ERROR','直聊参数不对');
const gone=()=>fail(409,'CHAT_GONE','这句话已结束、已撤回或授权已变化。');
const rowMeta=row=>JSON.parse(row.meta_json);
const deskId=owner=>'cli:desk:'+owner;
const thread="user_id=? AND who='-' AND json_extract(meta_json,'$.model')=?";
// 分隔线的编号是按顺序排的，直接按编号找，不翻整段聊天。
const epochSql="COALESCE((SELECT MAX(epoch) FROM matrix_buddy_chat WHERE id>=? AND id<?),0)";
export const markRange=(owner,model)=>[':',';'].map(end=>(identities.includes(model)?'agent':'cli')+':mark:'+owner+':'+model+end);
const markId=(owner,model,epoch)=>(identities.includes(model)?'agent':'cli')+':mark:'+owner+':'+model+':'+epoch;
// 三位前台各留一行：现在是第几个对话，这个对话里最近几句的编号。看一眼、取前文都按编号去拿，不从整段历史里翻。
// 退回老版时这一行没人续：开过新对话的，按下一条分隔线认出来；多说过话的，由页面发现后重新数一遍。
export const agentStateId=(owner,model)=>'state:'+owner+':'+model;
const KEEP=26;
export const agentEpochSql="CASE WHEN EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=?||(COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE id=?),0)+1)) THEN "+epochSql+
  " ELSE COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE id=?),0) END";
export const agentEpochArgs=(owner,model)=>[markId(owner,model,''),agentStateId(owner,model),...markRange(owner,model),agentStateId(owner,model)];
/** 紧跟在存下一句的后面：真存下了，才把编号记进那一行。 */
export const noteAgent=(db,owner,model,id,epoch,at)=>db.prepare(stampSql+" SELECT ?,?,'-',?,'state','agent-state','',?,?,? WHERE changes()=1"+
  " ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,meta_json=json_insert(CASE WHEN json_array_length(matrix_buddy_chat.meta_json,'$.ids')>="+KEEP+
  " THEN json_remove(matrix_buddy_chat.meta_json,'$.ids[0]') ELSE matrix_buddy_chat.meta_json END,'$.ids[#]',?)")
  .bind(agentStateId(owner,model),owner,epoch,JSON.stringify({ids:[id]}),at,at,id);
/** 那一行缺了、旧了，就把这个对话从头数一遍补上。期间有人说了话就不写，下次再补。 */
export async function healAgent(db,owner,model,row) {
  const marks=markRange(owner,model);
  const [marked,rows]=await buddyBatch(db,[db.prepare('SELECT epoch,created_at FROM matrix_buddy_chat WHERE id>=? AND id<? ORDER BY epoch DESC LIMIT 1').bind(...marks),
    db.prepare("SELECT id FROM matrix_buddy_chat WHERE "+thread+" AND role IN ('me','buddy') AND epoch="+epochSql+' ORDER BY created_at DESC,rowid DESC LIMIT '+KEEP).bind(owner,model,...marks)]);
  const epoch=marked.results[0]?.epoch||0,since=marked.results[0]?.created_at||'',info={ids:rows.results.map(one=>one.id.slice(6)).reverse(),since,whole:true},at=iso(Date.now());
  await db.prepare(stampSql+" VALUES(?,?,'-',?,'state','agent-state','',?,?,?) ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,meta_json=excluded.meta_json,updated_at=excluded.updated_at WHERE meta_json=?")
    .bind(agentStateId(owner,model),owner,epoch,JSON.stringify(info),at,at,row?.meta_json||'').run();
  return {epoch,since};
}
const openSql="EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE "+thread+" AND created_at>? AND state IN ('cli-queued','cli-taken','agent-queued','agent-taken'))";
// 要先问一句才办的事，网页据此给出按钮。
const asks=['forget','late'];
export const stampSql="INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)";
const live=(row,now)=>row&&now-Date.parse(row.updated_at)<95000;
// 书房边写边出。主人在书房时留一行有时效的标记：看书架只记「有人在」，东京醒着等；开着书还记下选中的模型，东京先备好命令行。
const paces=['quick','deep'];
export const warmId=owner=>'cli:warm:'+owner;
export const READER_LIVE=Object.freeze({
  warm:65000,  // 标记多久没续就算离开了。页面每 30 秒续一次，漏一次不算
  desk:20,     // 东京一次最多能要几秒
  // 免费额度里每次请求只有 10 毫秒计算时间，看一次库连同醒来约花 0.7 毫秒，所以一次请求等着的时候最多看六次，等满了由对方接着来。
  // look 是隔多久看一次，hold 是一次最多等多久。没人在书房时长请求每 2.4 秒查看一次。五秒短请求仍等两轮，进入书房及时唤醒。
  look:450,hold:3000,page:2700,
  shelf:{look:1000,hold:6000},front:{look:600,hold:3600},idle:{look:2400,hold:14000},
});
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
// 写到一半的字只在回答途中留着，结束、停下、撤权时一起去掉。
export const settled="json_remove(meta_json,'$.partial','$.seq','$.doing')";
const hidden=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
const written=text=>typeof text==='string'&&!!text.trim()&&text.length<=24000&&text.isWellFormed()&&!hidden.test(text);
// 没给 engine 就是在看书架。另一台设备正开着书时，它的标记不动。
// 书房和鱼搭子各记各的时间（at、front），写在同一行里，东京看一眼就都知道。
const readAt="MIN(COALESCE(json_extract(matrix_buddy_chat.meta_json,'$.at'),matrix_buddy_chat.updated_at),matrix_buddy_chat.updated_at)";
const markWarm=(db,owner,engine,device,at)=>db.prepare(stampSql+" SELECT ?,?,'-',0,'state','cli-warm','',?,?,? WHERE "+chatGrantGuard+
  " ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,meta_json=json_set(excluded.meta_json,'$.front',json_extract(matrix_buddy_chat.meta_json,'$.front'))"+
  (engine?'':" WHERE json_extract(meta_json,'$.engine') IS NULL OR "+readAt+"<?"))
  .bind(warmId(owner),owner,JSON.stringify({engine,generation:device.generation,at}),at,at,...chatGrantArgs(device,owner),
    ...(engine?[]:[iso(Date.parse(at)-READER_LIVE.warm)]));
/** 主人正看着鱼搭子：半分钟内只记一次，东京好先备着。 */
export const markFront=(db,owner,device,at)=>db.prepare(stampSql+" SELECT ?,?,'-',0,'state','cli-warm','',?,?,? WHERE "+chatGrantGuard+
  " ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,meta_json=json_set(matrix_buddy_chat.meta_json,'$.front',excluded.updated_at,'$.at',"+readAt+",'$.generation',?)"+
  " WHERE COALESCE(json_extract(matrix_buddy_chat.meta_json,'$.front'),'')<? OR json_extract(matrix_buddy_chat.meta_json,'$.generation')<>?")
  .bind(warmId(owner),owner,JSON.stringify({generation:device.generation,at:'',front:at}),at,at,...chatGrantArgs(device,owner),
    device.generation,iso(Date.parse(at)-30000),device.generation);
const recent=(now)=>iso(now-ttl);
const modelReady=(row,model,device,now)=>live(row,now)&&rowMeta(row).generation===device.generation&&rowMeta(row).models.includes(model);
export function visible(row,now) {
  const meta=rowMeta(row),id=row.id.slice(row.id.indexOf(':')+1),at=row.created_at,epoch=row.epoch;
  if(row.role==='buddy'&&meta.letter===true)return [{id:id+':answer',at,epoch,text:meta.answer,role:'buddy',tag:'said',letter:true}];
  if(row.role==='mark')return [{id,at,epoch,role:'mark',text:''}];
  let state=row.state.slice(row.state.indexOf('-')+1),why=meta.why;
  if(['queued','taken'].includes(state)&&at<=recent(now)){state='failed';why='timeout';}
  const selected=meta.engine?{model:meta.engine,effort:meta.effort}:{};
  const me={...selected,id,at,epoch,text:row.text,role:'me',kind:'say',state,why,cli:true};
  if(state==='taken')me.stage='working';
  if(state!=='done')return [me];
  if(!meta.answer)return [me];
  const tag=meta.ask?'need':meta.ok===undefined?'said':meta.ok?'done':'refused';
  return [me,{...selected,id:id+':answer',at:row.updated_at,epoch,text:meta.answer,role:'buddy',tag,to:id,...(meta.ask?{ask:meta.ask}:{})}];
}
async function page(db,owner,model,url,device,now) {
  const before=url.searchParams.get('before');
  if(url.search&&([...url.searchParams.keys()].sort().join()!=='before,who'||url.searchParams.get('who')!==model||
    !before||before.length>40||!Number.isFinite(Date.parse(before))))throw bad();
  const args=[owner,model],marks=markRange(owner,model),size=24;
  const filter=before?"role IN ('me','mark') AND created_at<?":"role='me' AND epoch="+epochSql;
  const query=db.prepare('SELECT * FROM matrix_buddy_chat WHERE '+thread+' AND '+filter+' ORDER BY created_at DESC,rowid DESC LIMIT ?')
    .bind(...args,...(before?[before]:marks),size+1);
  const history=rows=>rows.slice(0,size).reverse().flatMap(row=>visible(row,now));
  if(before){
    const {results}=measure(db,'buddy',await query.all());
    return reply({who:model,more:results.length>size,messages:history(results)});
  }
  const [desk,marked,rows]=await buddyBatch(db,[db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)),
    db.prepare('SELECT '+epochSql+' AS epoch').bind(...marks),query]);
  const epoch=marked.results[0].epoch,ready=modelReady(desk.results[0],model,device,now);
  return reply({now:iso(now),model,device:'allowed',grant:device.tag,desk:{on:{[model]:ready?'all':'off'}},
    can:{[model]:ready?'':'cli-offline'},chats:{[model]:{epoch,more:rows.results.length>size||epoch>0,messages:history(rows.results)}}});
}
// 书房只列可用模型或按本次设备的编号查一条回执，不提供跨设备聊天历史。stream 告诉页面这里认得边写边出的那几样。
const readerDesk=(desk,device,now)=>({grant:device.tag,models:models.filter(model=>modelReady(desk,model,device,now)),stream:true});
const edition=/^local-[a-f0-9]{64}$/;
function validStudy(map){
  if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>500)return false;
  return Object.entries(map).every(([id,value])=>{
    if(!edition.test(id)||!value||Object.keys(value).sort().join()!=='read,state,total')return false;
    const {state,read,total}=value;
    if(state==='waiting')return read===0&&total===0;
    return Number.isInteger(total)&&total>0&&total<=999999&&Number.isInteger(read)&&read>=0&&
      (state==='complete'?read===total:state==='partial'&&read<total);
  });
}
const studyLifetime=95000;
export function studyMap(desk,device,now=Date.now()){
  if(!live(desk,now)||!desk.text)return {};
  try{
    const {generation,studyAt}=rowMeta(desk);
    if(generation!==device.generation||!Number.isSafeInteger(studyAt)||now-studyAt>=studyLifetime)return {};
    const map=JSON.parse(desk.text);
    return validStudy(map)?map:{};
  }catch{return {};}
}
async function readerPage(db,owner,request,device){
  const query=new URL(request.url).searchParams;
  if(query.get('desk')==='1'&&(query.size===1||query.size===2&&uuid.test(query.get('receipt')))){
    const desk=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)).first();
    return deskPage(db,owner,device,desk,studyMap(desk,device),query.get('receipt'));
  }
  if(query.has('study')){
    const id=query.get('study');
    if(query.size!==1||!edition.test(id))throw bad();
    const desk=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)).first();
    return reply({study:studyMap(desk,device)[id]??{state:'unknown',read:0,total:0}});
  }
  if(!query.size){
    const desk=await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner)).first();
    return reply(readerDesk(desk,device,Date.now()));
  }
  return receipt(db,owner,'reader',request,query,device);
}
/** 按编号看一句现在写到哪了。带 seen 就在这次请求里等，有新字马上回。 */
export async function receipt(db,owner,model,request,query,device){
  const id=query.get('id'),seen=query.get('seen'),prefix=identities.includes(model)?'agent':'cli';
  if(!['id','id,seen'].includes([...query.keys()].sort().join())||!uuid.test(id)||(seen!==null&&!/^\d{1,5}$/.test(seen)))throw bad();
  if(request.headers.get('X-Buddy-Grant')!==device.tag)throw gone();
  const key=prefix+':'+id;
  // 每次交出内容前都按发问的设备和授权核一遍，等的途中撤权也读不到。
  const read=()=>db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=? AND '+thread+
    " AND json_extract(meta_json,'$.device')=? AND json_extract(meta_json,'$.grant')=? AND "+chatGrantGuard)
    .bind(key,owner,model,device.id,device.grant,...chatGrantArgs(device,owner)).first();
  const writing=row=>[prefix+'-queued',prefix+'-taken'].includes(row.state)&&row.created_at>recent(Date.now());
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
  if(row.role==='mark'&&row.state==='cli-cancelled')return reply({id,found:true,state:'cancelled',why:'stopped'});
  const [message,answer]=visible(row,Date.now()),{partial}=rowMeta(row);
  if(partial&&message.state==='failed')await db.prepare('UPDATE matrix_buddy_chat SET meta_json='+settled+' WHERE id=?').bind(key).run();
  return reply({id,found:true,model:message.model,state:message.state,why:message.why,
    ...(partial&&writing(row)?{partial}:{}),...(rowMeta(row).to?{to:rowMeta(row).to}:{}),...(answer?{answer:answer.text,at:answer.at}:{})});
}
// 主人在书房：shelf 是看着书架，model 是开着书、可能要问。只留一行标记，顺便带回现在能用的模型。
async function readerReady(db,owner,body,device,at){
  const key=Object.keys(body).join();
  if(key==='shelf'?body.shelf!==true:key!=='model'||!models.includes(body.model))throw bad();
  const [,desk]=await buddyBatch(db,[markWarm(db,owner,body.model,device,at),
    db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=?').bind(deskId(owner))]);
  return reply(readerDesk(desk.results[0],device,Date.now()));
}
// 停下自己这台设备问的那一句。还没取走的算撤回，已经在写的算停止。先于入队到达的也记下取消意图，阻止迟到的同编号入队。已经结束的不动。
async function readerStop(db,owner,body,device,at){
  if(Object.keys(body).join()!=='id'||!uuid.test(body.id))throw bad();
  const id='cli:'+body.id,grant=chatGrantArgs(device,owner);
  const [updated,marked]=await buddyBatch(db,[
    db.prepare("UPDATE matrix_buddy_chat SET state=CASE state WHEN 'cli-queued' THEN 'cli-cancelled' ELSE 'cli-failed' END,updated_at=?,"+
      "meta_json=json_set("+settled+",'$.why','stopped') WHERE "+thread+" AND id=? AND state IN ('cli-queued','cli-taken')"+
      " AND json_extract(meta_json,'$.device')=? AND json_extract(meta_json,'$.grant')=? AND "+chatGrantGuard)
      .bind(at,owner,'reader',id,device.id,device.grant,...grant),
    db.prepare(stampSql+" SELECT ?,?,'-',0,'mark','cli-cancelled','',?,?,? WHERE "+chatGrantGuard+" ON CONFLICT(id) DO NOTHING")
      .bind(id,owner,JSON.stringify({model:'reader',device:device.id,grant:device.grant,why:'stopped'}),at,at,...grant)]);
  return reply({cancelled:!!(updated.meta.changes||marked.meta.changes)});
}

// 只对明确的联网或随文陪读请求核对版本。关闭再开启不会放行先前排队的请求。
const policySql="SELECT request_hash,response_json FROM matrix_idempotency WHERE actor=? AND key='deskControls'";
async function controlVersion(db,owner,kind){
  const row=await db.prepare(policySql).bind('reading-prefs:'+owner).first();
  if(!row)return '';
  const value=JSON.parse(row.response_json);
  return legalPreference('deskControls',value)&&value[kind]?row.request_hash:null;
}
const guided=q=>typeof q==='string'&&/^(?:随文陪读。|逐句翻译。摘录里每行是一句原文)/u.test(q.trimStart());
export async function cliChat(db,request,owner,model,action,device,sayInput) {
  const agent=identities.includes(model),prefix=agent?'agent':'cli';
  const reader=model==='reader';
  if(!agent&&!reader&&!models.includes(model))throw bad();
  const now=Date.now(),at=iso(now),args=[owner,model],grant=chatGrantArgs(device,owner);
  const [epochNow,marks]=agent?[agentEpochSql,agentEpochArgs(owner,model)]:[epochSql,markRange(owner,model)];
  if(reader&&request.method==='GET')return readerPage(db,owner,request,device);
  if(request.method==='GET')return page(db,owner,model,new URL(request.url),device,now);
  if(request.headers.get('X-Buddy-Grant')!==device.tag)throw fail(409,'CHAT_GRANT','聊天授权已变化');
  const body=await bodyFor(request);
  if(reader&&action==='desk')return enqueueDesk(db,owner,device,body);
  if(reader&&action==='ready')return readerReady(db,owner,body,device,at);
  if(reader&&action==='cancel')return readerStop(db,owner,body,device,at);
  if(action==='cancel'){
    if(!['id','id,stop'].includes(Object.keys(body).sort().join())||!uuid.test(body.id)||('stop' in body&&body.stop!==true))throw bad();
    // 已经取走只能停止，不能对用户声称没有投递。点停下时还没取走的，直接算撤回。
    const result=await db.prepare("UPDATE matrix_buddy_chat SET state=CASE state WHEN '"+prefix+"-queued' THEN '"+prefix+"-cancelled' ELSE '"+prefix+"-failed' END,updated_at=?,"+
      "meta_json=json_set("+settled+",'$.why','stopped') WHERE "+thread+" AND id=? AND state IN (?,?) AND json_extract(meta_json,'$.doing') IS NULL AND "+chatGrantGuard)
      .bind(at,...args,prefix+':'+body.id,prefix+'-queued',prefix+(body.stop?'-taken':'-queued'),...grant).run();
    if(!result.meta.changes){
      const row=agent&&await db.prepare('SELECT state,meta_json FROM matrix_buddy_chat WHERE id=?').bind(prefix+':'+body.id).first();
      if(row?.state==='agent-taken'&&rowMeta(row).doing)throw fail(409,'CHAT_DOING','这件事已经交出去办了，停不下来，稍等它回话。');
      throw gone();
    }
    return reply({cancelled:true});
  }
  const details={model,device:device.id,grant:device.grant};
  const busy=()=>fail(409,'CHAT_BUSY','本轮仍在回复或对话已变化，请刷新后再试。');
  if(action==='reset'){
    if(Object.keys(body).join()!=='epoch'||!Number.isSafeInteger(body.epoch)||body.epoch<0)throw bad();
    const next=body.epoch+1;
    const [result]=await buddyBatch(db,[db.prepare(stampSql+" SELECT ?,?,'-',?,'mark',?,'',?,?,? WHERE "+chatGrantGuard+
      ' AND '+epochNow+'=? AND NOT '+openSql+' ON CONFLICT(id) DO NOTHING')
      .bind(markId(owner,model,next),owner,next,prefix+'-reset',JSON.stringify({model}),at,at,...grant,...marks,body.epoch,...args,recent(now)),
      ...(agent?[db.prepare(stampSql+" SELECT ?,?,'-',?,'state','agent-state','',?,?,? WHERE changes()=1"+
        ' ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,meta_json=excluded.meta_json,updated_at=excluded.updated_at')
        .bind(agentStateId(owner,model),owner,next,JSON.stringify({ids:[],since:at,whole:true}),at,at)]:[])]);
    if(!result.meta.changes)throw busy();
    return reply({started:true});
  }
  const {model:engine,effort,webQuery,...message}=body;
  const question=reader?body.question:body.text;
  if((reader||model==='agent-shutong')&&webRequest(question)){
    if(!['cli-astra','cli-sol'].includes(engine)||!webQuery||webQuery!==publicWords(question))throw bad();
    if(reader&&(body.webOnce!==true||body.pace==='deep'||body.title||body.quote||body.chapterTitle||'location' in body||'memory' in body))throw bad();
    details.webQuery=webQuery;
  }else if('webQuery' in body||'webOnce' in body)throw bad();
  const control=details.webQuery?'web':reader&&guided(question)?'guide':null;
  if(control){
    const version=await controlVersion(db,owner,control);
    if(version===null)throw fail(409,'DESK_DISABLED',control==='web'?'联网已关闭':'陪读已关闭');
    details.control=version;
    if(control==='guide')details.guide=true;
  }
  if(reader){
    const {pace,location,memory,webOnce,webQuery:confirmed,...fields}=body;
    if(memory!==undefined){
      if(typeof memory!=='string'||!['cli-astra','cli-sol'].includes(engine)||memory.length>800)throw bad();
      details.memory=memory;
    }
    if(Object.keys(fields).sort().join()!=='chapterTitle,id,model,question,quote,title'||!models.includes(engine)||
      ('pace' in body&&!paces.includes(pace)))throw bad();
    details.engine=engine;
    if(pace)details.pace=pace;
  }
  // 书房「本章概括」要带上这一章的正文，只放宽这一处的字数。每小时次数、同时一句、设备授权都照旧。
  const msg=reader?sayInput({id:body.id,text:readingQuestion(body)},READING_LIMITS.text):sayInput(agent?message:body);
  if(msg.kind!=='say')throw bad();
  const id=prefix+':'+msg.id;
  const desks=(await db.prepare('SELECT * FROM matrix_buddy_chat WHERE id IN (?,?)').bind(...agentDesks(owner)).all()).results;
  const desk=desks.find(row=>row.id===deskId(owner));
  if(agent){
    if(!models.includes(engine)||typeof effort!=='string')throw bad();
    if(!agentCapabilities(desks,device,now)[model]?.[engine]?.includes(effort))
      throw fail(409,'CHAT_OFFLINE','这位助手的模型或强度暂时不可用，草稿已保留。');
    Object.assign(details,{engine,effort,instance:agentDesk(desks,device,now).instance});
  }else if(!modelReady(desk,reader?engine:model,device,now))throw fail(409,'CHAT_OFFLINE','这个模型暂时未连接，草稿已保留。');
  const [written,...rest]=await buddyBatch(db,[
    db.prepare(stampSql+" SELECT ?,?,'-',?,'me',?,?,?,?,? WHERE "+chatGrantGuard+
      ' AND '+epochNow+'=? AND NOT '+openSql+
      " AND (SELECT COUNT(*) FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role='me' AND created_at>?)<120 ON CONFLICT(id) DO NOTHING")
      .bind(id,owner,msg.epoch,prefix+'-queued',msg.text,JSON.stringify(details),at,at,...grant,...marks,msg.epoch,...args,recent(now),owner,iso(now-3600000)),
    ...(agent?[noteAgent(db,owner,model,msg.id,msg.epoch,at)]:[]),
    db.prepare('SELECT * FROM matrix_buddy_chat WHERE id=? AND '+thread).bind(id,...args),
    // 刚问过一句，多半还要接着问。顺手续上标记，并清掉一天内已经不在写的那几行里的半截文字：超时的，和写到一半网站退回老版、由老版收尾的。
    ...(reader?[markWarm(db,owner,engine,device,at),
      db.prepare('UPDATE matrix_buddy_chat SET meta_json='+settled+" WHERE user_id=? AND who='-' AND created_at>? AND (state<>'cli-taken' OR created_at<=?) AND json_extract(meta_json,'$.partial') IS NOT NULL")
        .bind(owner,iso(now-86400000),recent(now))]:[])]);
  const row=rest[agent?1:0].results[0];
  if(!written.meta.changes&&(!row||row.text!==msg.text||row.epoch!==msg.epoch||rowMeta(row).grant!==device.grant||
    (reader&&(rowMeta(row).engine!==engine||rowMeta(row).webQuery!==details.webQuery))||(agent&&(rowMeta(row).engine!==engine||rowMeta(row).effort!==effort||rowMeta(row).webQuery!==details.webQuery))))throw busy();
  return reply({message:visible(row,now)[0]});
}

// 复用已校验签名的接单通道。轮询只给出编号，原文只在原子认领成功后返回一次。
// 带 wait 的是新东京程序：在这一次请求里等，有新问题马上回。know 是它上次听到的情形：空的是没人在书房，shelf 是在看书架，其余是开着书选中的模型。
// 和现在的情形对不上也马上回，两次取话之间变的不会漏。没带 know 的，只在开着书时才等。
async function cliPull(db,owner,input,env,stamp) {
  const {agents,instance,study,studyRef,studyAt,desk,...plain}=input,waits='wait' in input,front=agents!==undefined;
  if(desk!==undefined&&desk!==true)throw bad();
  const enabled=desk&&env.READING_ENABLED!=='0';
  // 主人在看鱼搭子时，know 后面多一个 +front。只有会当前台的东京程序才收到，老的照旧。
  const near=front&&input.know?.endsWith('+front'),know=near?input.know.slice(0,-6):input.know;
  if(front){
    if(!waits||know===undefined||typeof instance!=='string'||!uuid.test(instance))throw bad();
    validateAgents(agents);
  }else if('instance' in input)throw bad();
  if(Object.keys(plain).sort().join()!==(waits?know===undefined?'models,op,wait':'know,models,op,wait':'models,op')||!Array.isArray(input.models)||input.models.length>models.length||
    input.models.some(m=>!models.includes(m))||(waits&&(!Number.isInteger(input.wait)||input.wait<1||input.wait>READER_LIVE.desk))||
    (know!==undefined&&!['','shelf',...models].includes(know)))throw bad();
  // 取件时间不代表核验时间。只有带同一份快照编号的本机复核才能续用原表。
  const at=iso(stamp),generation=chatGeneration(env),confirmed=studyRef!==undefined||studyAt!==undefined;
  if((confirmed&&(!front||typeof studyRef!=='string'||!uuid.test(studyRef)||!Number.isSafeInteger(studyAt)||
      studyAt>stamp||stamp-studyAt>=studyLifetime))||(study!==undefined&&(!front||!validStudy(study)))){
    // 拒收时只撤销同一进程的旧表，不让迟到的请求覆盖新进度。
    if(front)await buddyBatch(db,[db.prepare("UPDATE matrix_buddy_chat SET text='' WHERE id=? AND updated_at<? AND json_extract(meta_json,'$.instance')=? AND text<>''")
      .bind(deskId(owner),at,instance)]);
    throw bad();
  }
  const proof=confirmed?{studyRef,studyAt}:study!==undefined?{studyAt:stamp}:{};
  const info=JSON.stringify({models:input.models,generation,...proof,...(enabled?{desk:true}:{}),...(front?{agents,instance}:{})}),from=Date.now();
  const look=()=>db.prepare(`SELECT * FROM (SELECT id,state,meta_json,created_at,updated_at FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND created_at>?
    AND state ${front?"IN ('cli-queued','agent-queued','agent-taken')":"='cli-queued'"} ORDER BY created_at LIMIT 8) UNION ALL SELECT id,state,meta_json,created_at,updated_at FROM matrix_buddy_chat WHERE id=?`+
    (enabled?" UNION ALL SELECT id,state,meta_json,created_at,updated_at FROM matrix_buddy_chat WHERE id=? AND state='desk-pending' AND updated_at>?":""))
    .bind(owner,recent(Date.now()),warmId(owner),...(enabled?['reader-desk:'+owner,iso(Date.now()-90000)]:[]));
  const lost=[],sort=({results})=>{
    const items=[],now=Date.now();
    let warm=null,here=false,pending;
    for(const row of results){
      const m=rowMeta(row),reader=m.model==='reader',model=reader?m.engine:m.model;
      if(row.state==='desk-pending'){pending=m;continue;}
      if(row.state==='cli-warm'){
        if(m.generation!==generation)continue;
        if(now-Math.min(Date.parse(m.at??row.updated_at),Date.parse(row.updated_at))<READER_LIVE.warm)warm={model:m.engine||null};
        here=front&&now-Date.parse(m.front)<READER_LIVE.warm;
      }else if(row.state==='agent-taken'){
        if(m.instance!==instance)lost.push(row.id);
      }else if(row.state==='agent-queued'){
        // 东京刚重启过，发给上一个程序又没被取走的，也由现在这个接。
        if(agents[m.model]?.[m.engine]?.includes(m.effort))items.push({id:row.id.slice(6),model:m.engine,agent:m.model,effort:m.effort});
      }
      else if(input.models.includes(model))items.push({id:row.id.slice(4),model,...(waits&&reader?{reader,...(m.pace?{pace:m.pace}:{})}:{})});
    }
    return {items,warm,pending,...(front?{front:here}:{}),...reset};
  };
  const [saved,first]=await buddyBatch(db,[
    // 只在版本进度变化时捎带字典。保留同一接单进程的上次快照，换进程即清空。
    db.prepare(stampSql+" VALUES(?,?,'-',0,'state','cli-live',?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,meta_json=excluded.meta_json,"+
      "text=CASE WHEN excluded.text<>'' THEN excluded.text WHEN json_extract(meta_json,'$.studyRef')=json_extract(excluded.meta_json,'$.studyRef') AND json_extract(meta_json,'$.instance')=json_extract(excluded.meta_json,'$.instance') AND json_extract(meta_json,'$.generation')=json_extract(excluded.meta_json,'$.generation') THEN text ELSE '' END "+
      "WHERE updated_at<excluded.updated_at AND (updated_at<? OR meta_json<>excluded.meta_json OR (excluded.text<>'' AND text<>excluded.text)) RETURNING text='' AS missing")
      .bind(deskId(owner),owner,study===undefined?'':JSON.stringify(study),info,at,at,iso(stamp-(waits?30000:40000))),look()]);
  // 授权变更或行丢失时，只请求一次重传，不随日常取件重复上送。
  const reset=confirmed&&saved.results?.[0]?.missing?{studyReset:true}:{};
  let found=sort(first);
  // 上一个东京程序写到一半没了：那几句不会再有下文，马上算没答完，主人好接着说。
  if(lost.length)await buddyBatch(db,lost.map(id=>db.prepare("UPDATE matrix_buddy_chat SET state='agent-failed',updated_at=?,meta_json=json_set("+settled+
    ",'$.why','crashed') WHERE id=? AND state='agent-taken' AND json_extract(meta_json,'$.instance')<>?").bind(at,id,instance)));
  async function finish(){
    const {pending,...data}=found;
    const command=pending&&await deliverDesk(db,owner,pending,generation);
    return reply({...(waits?data:{items:data.items}),...(command?{desk:command}:{})});
  }
  if(!waits||found.pending)return finish();
  const at0=(warm,here)=>warm+(here?'+front':''),state=()=>at0(found.warm?found.warm.model||'shelf':'',found.front);
  const now=state(),known=know===undefined?now:at0(know,near);
  const pace=now.endsWith('+front')?(found.warm?.model?READER_LIVE:READER_LIVE.front):!now?(input.wait<=5?{look:2200,hold:5000}:READER_LIVE.idle):now==='shelf'?READER_LIVE.shelf:READER_LIVE,end=from+Math.min(input.wait*1000,pace.hold);
  if(know===undefined&&!found.warm?.model)return reply(found);
  // 主人进了书房、打开了书、换了模型，都早点回，好让东京跟着换。
  while(!found.pending&&!found.items.length&&state()===known&&Date.now()+pace.look<end){
    await sleep(pace.look);
    found=sort(measure(db,'buddy',await look().all()));
  }
  return finish();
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
// 找到东京说的这一句，核对编号、轮次、接单实例和设备授权。授权没了就当场作废。
export async function claimed(db,owner,ref,instance,prefix,states,env) {
  const {id,model,turn}=ref,agent=prefix==='agent',now=Date.now(),key=prefix+':'+id;
  if(agent?(typeof instance!=='string'||!uuid.test(instance)):instance!==undefined)throw bad();
  if(!(agent?identities:models).includes(model)||typeof id!=='string'||!uuid.test(id)||typeof turn!=='string'||!uuid.test(turn))throw bad();
  // 授权和这一句同时读，省一个来回。真正写的那一下还会在同一条语句里再核一次授权。
  const [row,allowed]=await Promise.all([db.prepare("SELECT * FROM matrix_buddy_chat WHERE id=? AND user_id=? AND who='-' AND created_at>?")
    .bind(key,owner,recent(now)).first(),chatDevicesAllowed(storeFor(db),owner,env)]);
  if(!row||!states.includes(row.state))throw gone();
  const m=rowMeta(row),reader=!agent&&m.model==='reader';
  if((reader?m.engine:m.model)!==model)throw gone();
  if(row.state!==prefix+'-queued'&&(m.turn!==turn||agent&&m.instance!==instance))throw gone();
  // 没被取走的只给发问时那个程序，或者它重启后现在报到的这个。
  if(agent&&m.instance!==instance&&!(await db.prepare("SELECT 1 FROM matrix_buddy_chat WHERE id=? AND json_extract(meta_json,'$.instance')=?").bind(deskId(owner),instance).first()))throw gone();
  const device=allowed.get(m.device);
  if(!device||device.grant!==m.grant){
    await db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=json_set("+settled+",'$.why','revoked'),updated_at=? WHERE id=? AND state=?").bind(prefix+'-failed',iso(now),key,row.state).run();
    throw gone();
  }
  return {row,m,reader,key,device:{...device,id:m.device}};
}
async function cliWork(db,owner,input,env,stamp,context) {
  const agent=input.op.startsWith('agent'),prefix=agent?'agent':'cli';
  const {instance,webProtocol,...ref}=input,{model,op,turn}=ref,now=Date.now(),at=iso(now);
  const take=op===prefix+'Take',part=op===prefix+'Part';
  if('webProtocol' in input&&(!take||webProtocol!==1))throw bad();
  const keys=Object.keys(ref).sort().join();
  if(op===prefix+'Finish'?!['answer,id,model,op,turn','id,model,op,turn,why',...(agent?['answer,ask,id,model,op,turn','answer,id,model,ok,op,turn']:[])].includes(keys):
    keys!==(part?'id,model,op,seq,text,turn':'id,model,op,turn'))throw bad();
  if(part&&(!Number.isInteger(input.seq)||input.seq<1||input.seq>99999||!written(input.text)))throw bad();
  if('ask' in input&&!asks.includes(input.ask)||'ok' in input&&typeof input.ok!=='boolean')throw bad();
  const {row,m,reader,key,device}=await claimed(db,owner,ref,instance,prefix,[prefix+(take?'-queued':'-taken')],env);
  if(part&&!reader&&!agent)throw bad();
  const guard=chatGrantArgs(device,owner);
  if(take){
    const own=reader?row.text.slice(row.text.indexOf('\n问题：')+4):row.text;
    const control=(reader||model==='agent-shutong')&&(m.webQuery||webRequest(own))?'web':reader&&(m.guide||guided(own))?'guide':null;
    const revision=m.control??'';
    if(control&&await controlVersion(db,owner,control)!==revision){
      await db.prepare("UPDATE matrix_buddy_chat SET state=?,updated_at=?,meta_json=json_set(meta_json,'$.why','stopped') WHERE id=? AND state=? AND "+chatGrantGuard)
        .bind(prefix+'-failed',at,key,prefix+'-queued',...guard).run();
      throw gone();
    }
    const gate=control?" AND COALESCE((SELECT request_hash FROM matrix_idempotency WHERE actor=? AND key='deskControls'),'')=?":'';
    const claimSql=
      db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=json_set(meta_json,'$.turn',?"+(agent?",'$.instance',?":'')+"),updated_at=? WHERE id=? AND state=? AND "+chatGrantGuard+gate)
        .bind(prefix+'-taken',turn,...(agent?[instance]:[]),at,key,prefix+'-queued',...guard,...(control?['reading-prefs:'+owner,revision]:[]));
    // 老接单方不认识确认，不能把这句当普通聊天。旧记录也不补授权。
    if(control==='web'){
      if(webProtocol!==1||!m.webQuery||m.webQuery!==publicWords(own))throw gone();
      if(!(await claimSql.run()).meta.changes)throw gone();
      return reply({text:own,history:[],webQuery:m.webQuery,...(reader?{webOnce:true}:{engine:m.engine,checksWebBack:true})});
    }
    if(reader){
      const memory=m.memory===undefined?null:await memoryFor(db,owner,model,env,m.memory);
      if(memory?.quiet)throw gone();
      const claimed=await claimSql.run();
      if(!claimed.meta.changes)throw gone();
      return reply({text:row.text,history:[],...(memory?{memory}:{})});
    }
    if(agent){
      // 认领和前面聊过的一次读完：读不出来就没认领，不会认领了却没人答。
      const memory=model==='agent-shutong'&&['cli-astra','cli-sol'].includes(m.engine)?await memoryFor(db,owner,m.engine,env):null;
      const {list,read}=context(db,owner,model,row),[done,...found]=await buddyBatch(db,[claimSql,...list]);
      if(!done.meta.changes)throw gone();
      return reply({epoch:row.epoch,text:row.text,engine:m.engine,effort:m.effort,...(model==='agent-shutong'?{checksWebBack:true}:{}),...(memory?{memory}:{}),...read(found.map(result=>result.results))});
    }
    const [claim,history]=await buddyBatch(db,[claimSql,
      db.prepare("SELECT text,json_extract(meta_json,'$.answer') AS answer FROM matrix_buddy_chat WHERE changes()=1 AND "+thread+
        " AND state=? AND epoch=? AND created_at<? ORDER BY created_at DESC,rowid DESC LIMIT ?").bind(owner,model,prefix+'-done',row.epoch,row.created_at,6)]);
    if(!claim.meta.changes)throw gone();
    return reply({text:row.text,history:history.results.reverse().map(r=>({text:r.text,answer:r.answer.slice(0,2000)}))});
  }
  if(op===prefix+'Check')return reply({active:true});
  if(part){
    // 序号只能往前走，晚到的旧半截不盖掉新的。
    if((m.seq||0)>=input.seq)return reply({active:true,saved:false});
    const saved=await db.prepare("UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.partial',?,'$.seq',?),updated_at=? WHERE id=? AND state='"+prefix+"-taken'"+
      " AND json_extract(meta_json,'$.turn')=? AND COALESCE(json_extract(meta_json,'$.seq'),0)<? AND "+chatGrantGuard)
      .bind(input.text,input.seq,at,key,turn,input.seq,...guard).run();
    if(saved.meta.changes)return reply({active:true,saved:true});
    const after=await db.prepare('SELECT state,meta_json FROM matrix_buddy_chat WHERE id=?').bind(key).first();
    if(after?.state!==prefix+'-taken'||!(rowMeta(after).seq>=input.seq))throw gone();
    return reply({active:true,saved:false});
  }
  // ask：这一句在等主人点头，记下在问什么。ok：东京自己办的那几样办没办成。
  const {answer,why,ask,ok}=input,{partial,seq,doing,...kept}=m;
  if('answer' in input){
    if(!written(answer))throw bad();
  }else if(!['cli-quota','cli-login','cli-unavailable','cli-long','timeout','crashed'].includes(why))throw bad();
  const done=await db.prepare("UPDATE matrix_buddy_chat SET state=?,meta_json=?,updated_at=? WHERE id=? AND state=? AND json_extract(meta_json,'$.turn')=? AND "+chatGrantGuard)
    .bind(prefix+(answer?'-done':'-failed'),JSON.stringify({...kept,answer,why,ask,...(ok===undefined?{}:{ok})}),at,key,prefix+'-taken',turn,...guard).run();
  if(!done.meta.changes)throw gone();
  return reply({saved:true});
}
export const cliDeskOps={deskReport,cliPull,cliTake:cliWork,cliCheck:cliWork,cliPart:cliWork,cliFinish:cliWork,agentPull,agentTake:cliWork,agentCheck:cliWork,agentPart:cliWork,agentFinish:cliWork};
