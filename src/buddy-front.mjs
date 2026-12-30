// 鱼搭子三位的前台：阿雅、二哈、小书童。前台只管快快说话；要动手的事转进那一位的主聊天，由网站从库里取主人原话去送。
// 三件事都在这里：把前台聊天、主聊天的进展、书房里问过小书童的话排成一条；转交；小书童自己能办的几样。
// 不加表：前台的话和直连同在 who='-' 那些行里（agent:编号），转出去的那句在主聊天那边沿用同一个编号，所以一句话只会转一次。
import {chatGrantArgs,chatGrantGuard} from './ayah-devices.mjs';
import {agentCapabilities,agentDesks,claimed,identities,markFront,markRange,receipt,settled,stampSql,ttl,visible} from './buddy-cli.mjs';
import {checkAct,derivedId,picked} from './buddy-acts.mjs';
import {beijingDay} from './lib/time.mjs';
import {NOTE_ENTRY_LIMITS} from './note-entry-validation.mjs';
import {measure,buddyBatch} from './read-meter.mjs';
import {bodyFor,fail} from './security.mjs';
import {mutate} from './storage.mjs';
import {handleFinder} from '../reading/server/finder.mjs';

const HOMES=['aya','erha'],SHUTONG='agent-shutong',NAMES={aya:'阿雅',erha:'二哈'};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const iso=ms=>new Date(ms).toISOString(),recent=now=>iso(now-ttl);
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const bad=()=>fail(400,'VALIDATION_ERROR','前台参数不对');
const only=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join()===keys;
const info=row=>{try {return JSON.parse(row.meta_json)||{};} catch {return {};}};
const COLUMNS='id,who,epoch,role,state,text,meta_json,created_at,updated_at';
const isFront=who=>identities.includes(who);
export {isFront};
const finds=owner=>'reading-find:'+owner;

// ---- 书房里的问答 ----
// 书房把书名、摘录和问题存成一整段。这里只取主人亲手打的那句，按钮生成的概括、释义不算聊天。
const readerText=`CASE WHEN json_extract(meta_json,'$.model')='reader' THEN substr(text,instr(text,char(10)||'问题：')+4,1300) ELSE text END AS text,
  CASE WHEN json_extract(meta_json,'$.model')='reader' THEN substr(text,instr(text,'书名：')+3,120) END AS book`;
const threads=model=>model===SHUTONG?"(json_extract(meta_json,'$.model')=? OR json_extract(meta_json,'$.model')='reader' AND instr(text,char(10)||'（')>0)":"json_extract(meta_json,'$.model')=?";
const typed=row=>row.book==null?row:{...row,text:row.text.split('\n（')[0].trim(),book:row.book.split('\n')[0].trim()};

// ---- 一屏聊天 ----
const bytes=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))).slice(0,16)]
  .map(byte=>byte.toString(16).padStart(2,'0')).join('');
const PAGE=24,HOME_PAGE=40;

/** 主聊天那边的一行，放进前台这一屏。转来的只显示主人这次说的那句，前面带过去的几句不重复。 */
function homeItem(row,kit,now) {
  const m=info(row),item=kit.shown(row,now);
  if(row.role==='me'&&Number.isInteger(m.own)&&m.own>0)item.text=item.text.slice(-m.own);
  return row.role==='me'?{...item,via:row.who,...(isFront(m.via)?{by:m.via}:{})}:{...item,from:row.who};
}
export async function frontPage(db,owner,who,request,device,env,kit) {
  const url=new URL(request.url),query=url.searchParams;
  if(query.has('id'))return receipt(db,owner,who,request,query,device);
  const before=query.get('before'),now=Date.now(),person=HOMES.find(home=>who==='agent-'+home);
  if(url.search&&([...query.keys()].sort().join()!=='before,who'||query.get('who')!==who||!before||before.length>40||!Number.isFinite(Date.parse(before))))throw bad();
  if(before)return reply({who,...await rowsFor(db,owner,who,person,before,'',device,env,kit,now)});
  const range=markRange(owner,who),looking=request.headers.get('X-Buddy-Front')==='1'&&(request.headers.get('Sec-Fetch-Site')||'same-origin')==='same-origin';
  // 先看有没有变：十来行就够，没变就只回一句。
  const last=home=>db.prepare(`SELECT created_at,(SELECT json_extract(m.meta_json,'$.via') FROM matrix_buddy_chat m WHERE m.id=json_extract(r.meta_json,'$.to')) AS via
    FROM (SELECT * FROM matrix_buddy_chat WHERE user_id=? AND who=? ORDER BY created_at DESC LIMIT 12) r WHERE role='buddy' ORDER BY created_at DESC LIMIT 1`).bind(owner,home);
  const [desks,signal,top,open,busy,mark,ayaLast,erhaLast,wishes]=await buddyBatch(db,[
    db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE id IN (?,?,?,?,?)`).bind(...agentDesks(owner),kit.deskId(owner),...HOMES.map(home=>kit.stateId(owner,home))),
    db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(kit.SIGNAL_ROW),
    db.prepare('SELECT MAX(rowid) AS top FROM matrix_buddy_chat'),
    db.prepare(`SELECT id,who,epoch,role,state,'' AS text,meta_json,created_at,updated_at FROM matrix_buddy_chat
      WHERE state IN ('queued','taken') AND user_id=? ORDER BY created_at,rowid LIMIT 40`).bind(owner),
    db.prepare(`SELECT id,state,json_extract(meta_json,'$.model') AS model FROM matrix_buddy_chat
      WHERE user_id=? AND who='-' AND created_at>? AND role='me' ORDER BY created_at DESC LIMIT 40`).bind(owner,recent(now)),
    db.prepare('SELECT epoch,created_at FROM matrix_buddy_chat WHERE id>=? AND id<? ORDER BY epoch DESC LIMIT 1').bind(...range),
    last('aya'),last('erha'),
    ...(who===SHUTONG?[db.prepare('SELECT key,status FROM matrix_idempotency WHERE actor=? ORDER BY key LIMIT 60').bind(finds(owner))]:[]),
    ...(looking?[markFront(db,owner,device,iso(now))]:[])]);
  const at=id=>desks.results.find(row=>row.id===id),agents=agentCapabilities(desks.results,device,now);
  const link=kit.reach(at(kit.deskId(owner)),signal.results[0],now,device.generation),home={};
  for(const name of HOMES) {
    const epoch=at(kit.stateId(owner,name))?.epoch||0,destination=info(at(kit.deskId(owner))||{}).home?.[name];
    home[name]={epoch,can:kit.available(link,name,now,epoch),busy:destination?.busy??null,
      route:await kit.routeTag(device.tag,name,destination?.destination)};
  }
  // 哪一位有新回信。结果回到原来那个聊天，所以转来的算在转出的那一位头上。
  const news={};
  for(const [name,found] of [['aya',ayaLast],['erha',erhaLast]]) {
    const row=found.results[0];
    if(!row)continue;
    for(const key of new Set(['agent-'+name,...(isFront(row.via)?[row.via]:[])]))if(!(news[key]>row.created_at))news[key]=row.created_at;
  }
  const activity={};
  for(const key of Object.keys(agents)) {
    const pending=busy.results.find(row=>row.model===key&&['agent-queued','agent-taken'].includes(row.state)),name=HOMES.find(one=>key==='agent-'+one);
    activity[key]=pending?pending.state.slice(6):name&&(home[name].busy||open.results.some(row=>row.who===name))?'home':'idle';
  }
  const epoch=mark.results[0]?.epoch||0;
  const tag=await bytes([owner,who,agents,device.tag,epoch,home,link.paused,news,activity,top.results[0]?.top||0,
    busy.results,open.results.map(row=>[kit.shown(row,now),row.updated_at]),who===SHUTONG?wishes.results:0]);
  const head={now:iso(now),device:'allowed',grant:device.tag,model:who,tag};
  if(request.headers.get('X-Buddy-Seen')===tag)return reply({...head,same:true});
  const {more,messages}=await rowsFor(db,owner,who,person,'',mark.results[0]?.created_at||'',device,env,kit,now,open.results);
  const ready=Boolean(agents[who]);
  return reply({...head,front:true,agents,agentActivity:activity,mains:home,news,paused:link.paused,desk:{on:{[who]:ready?'all':'off'}},can:{[who]:ready?'':'cli-offline'},
    chats:{[who]:{epoch,more:more||epoch>0,messages}}});
}
async function rowsFor(db,owner,who,person,before,since,device,env,kit,now,open=[]) {
  const span=(before?' AND created_at<?':'')+(since?' AND created_at>=?':''),spans=[...(before?[before]:[]),...(since?[since]:[])];
  const [mine,main]=await buddyBatch(db,[
    db.prepare(`SELECT id,who,epoch,role,state,${readerText},meta_json,created_at,updated_at FROM matrix_buddy_chat
      WHERE user_id=? AND who='-' AND role IN ('me'${before?",'mark'":''})${span} AND ${threads(who)} ORDER BY created_at DESC,rowid DESC LIMIT ?`)
      .bind(owner,...spans,who,PAGE+1),
    ...(person?[db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role IN ('me','buddy')${span}
      ORDER BY created_at DESC,rowid DESC LIMIT ?`).bind(owner,person,...spans,HOME_PAGE+1)]:[])]);
  const own=mine.results.slice(0,PAGE).map(typed),homes=(main?.results||[]).slice(0,HOME_PAGE);
  const gave=own.filter(row=>info(row).to).map(row=>row.id.slice(6));
  // 转出去的按编号找回来，不管它在主聊天里排到多远。
  const linked=gave.length?measure(db,'buddy',await db.prepare(`SELECT ${COLUMNS.split(',').map(name=>'h.'+name).join(',')}
    FROM json_each(?) j CROSS JOIN matrix_buddy_chat h ON h.id>=j.value AND h.id<j.value||':s' WHERE h.user_id=? AND h.who IN ('aya','erha')`)
    .bind(JSON.stringify(gave),owner).all()).results:[];
  const items=new Map(),add=item=>{if(!items.has(item.id))items.set(item.id,item);};
  for(const row of [...linked,...homes])add(homeItem(row,kit,now));
  // 请求停止那几句跟着被停的那句走。
  for(const row of open)if(info(row).kind==='stop'&&items.has(info(row).target))add(homeItem(row,kit,now));
  let shelf=null;
  if(own.some(row=>info(row).find)) {
    try {
      const found=await handleFinder(new Request('https://desk.invalid/finder'),env,owner);
      if(found.ok)shelf=(await found.json()).finds;
    } catch { /* 找书那边读不出来时，聊天照常 */ }
  }
  for(const row of own) {
    const m=info(row),handed=items.get(row.id.slice(6));
    for(const item of visible(row,now)) {
      if(item.role==='mark'){add({...item,id:'mark:'+item.epoch});continue;}
      if(item.role==='me') {
        // 真送进主聊天了，这句的状态就听主聊天的；没送成的照实写没送成。
        if(handed){Object.assign(handed,{text:row.text,at:row.created_at,via:m.to,by:who});continue;}
        Object.assign(item,row.book?{book:row.book}:{},m.to?{to:m.to}:{},m.want?{want:m.want}:{},item.state==='done'&&!m.did&&row.book==null?{hand:true}:{});
      } else if(m.did) {
        if(m.find)item.find=shelf?.find(entry=>entry.id===m.find)||{id:m.find,gone:Boolean(shelf),books:[],down:[]};
      }
      add(item);
    }
  }
  // 两边各只读了最近一截，早于其中一边断开处的先不显示，等往前翻时再接上，免得中间缺一段。
  const edges=[mine.results.length>PAGE&&own.at(-1).created_at,homes.length&&main.results.length>HOME_PAGE&&homes.at(-1).created_at].filter(Boolean);
  const edge=edges.sort().at(-1)||'',list=[...items.values()].filter(item=>item.at>=edge)
    .map((item,i)=>({item,i})).sort((a,b)=>Date.parse(a.item.at)-Date.parse(b.item.at)||(a.item.role==='buddy')-(b.item.role==='buddy')||a.i-b.i).map(({item})=>item);
  return {more:edges.length>0,messages:list};
}

// ---- 东京取话时带上的前文 ----
/** 只给同一位、同一个对话里的。主聊天的回信标明是谁说的，东京当资料看。 */
export function frontContext(db,owner,model,row) {
  const person=HOMES.find(home=>model==='agent-'+home),month=iso(Date.parse(row.created_at)-30*86400000);
  const list=[
    db.prepare(`SELECT id,${readerText},created_at,substr(json_extract(meta_json,'$.answer'),1,2400) AS answer,json_extract(meta_json,'$.ask') AS ask,
      json_extract(meta_json,'$.to') AS "to",state FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role='me' AND created_at<? AND created_at>?
      AND (epoch=? OR json_extract(meta_json,'$.model')='reader') AND state IN ('agent-done','agent-failed','cli-done') AND ${threads(model)}
      ORDER BY created_at DESC,rowid DESC LIMIT 24`).bind(owner,row.created_at,month,row.epoch,model),
    db.prepare(`SELECT h.id,h.who,h.role,h.state,substr(h.text,1,1200) AS text,h.meta_json,h.created_at FROM (SELECT substr(id,7) AS uid FROM matrix_buddy_chat
      WHERE user_id=? AND who='-' AND role='me' AND created_at<? AND created_at>? AND epoch=? AND json_extract(meta_json,'$.model')=?
      AND json_extract(meta_json,'$.to') IS NOT NULL ORDER BY created_at DESC LIMIT 4) a
      CROSS JOIN matrix_buddy_chat h ON h.id>=a.uid AND h.id<a.uid||':s' WHERE h.user_id=? AND h.who IN ('aya','erha')`).bind(owner,row.created_at,month,row.epoch,model,owner),
    ...(person?[db.prepare(`SELECT id,who,role,state,substr(text,1,1200) AS text,meta_json,created_at FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role IN ('me','buddy')
      ORDER BY created_at DESC,rowid DESC LIMIT 6`).bind(owner,person)]:[]),
    ...(model===SHUTONG?[db.prepare(`SELECT response_json FROM matrix_idempotency WHERE actor=? AND key>='f:' AND key<'g' AND status=200 ORDER BY created_at DESC LIMIT 1`).bind(finds(owner))]:[]),
  ];
  return {list,read([rows,linked,...more]) {
    let size=0;
    const history=[];
    for(const old of rows.map(typed)) {
      size+=old.text.length+(old.answer||'').length;
      if(size>24000)break;
      history.push({id:old.id.slice(old.id.indexOf(':')+1),at:old.created_at,text:old.text,answer:old.answer||'',
        ...(old.book?{book:old.book}:{}),...(old.ask?{ask:old.ask}:{}),...(old.to?{to:old.to}:{}),...(old.state==='agent-failed'?{failed:true}:{})});
    }
    const seen=new Map();
    for(const one of [...linked,...(person?more[0]:[])])if(one.role==='me'||one.role==='buddy') {
      const m=info(one);
      seen.set(one.id,{who:one.who,id:one.id,role:one.role,state:one.role==='me'?one.state:'shown',at:one.created_at,text:one.text,...(m.tag?{tag:m.tag}:{}),...(m.to?{to:m.to}:{}),...(m.stage?{stage:m.stage}:{})});
    }
    const home=[...seen.values()].sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:0).slice(-10);
    let books=null;
    try {const found=JSON.parse(more.at(-1)?.[0]?.response_json||'null');if(model===SHUTONG&&found?.books)books={text:found.text,books:found.books.map(({title,author,format})=>({title,author,format}))};} catch { /* 当没有 */ }
    return {history:history.reverse(),home,...(books?{books}:{})};
  }};
}

// ---- 转交 ----
const HAND_WHY={paused:'hand-paused',silent:'hand-silent',off:'hand-off'};
const RESULT="json_extract(meta_json,'$.to')";
/**
 * 把主人原话排进主聊天，和这一句的收尾写在同一次写入里：要么两样都成，要么照实记没转成。
 * 文字只从库里主人自己的话拼，前台和模型碰不到。编号沿用这句话的，数据库保证只有一条。
 */
async function hand(db,owner,{key,id,device,to,back=0,from,turn=null,create=null},kit) {
  const now=Date.now(),at=iso(now),hour=iso(now-3600000),one=rowId=>db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE id=?`).bind(rowId);
  const [desk,state,signal,mine]=await buddyBatch(db,[one(kit.deskId(owner)),one(kit.stateId(owner,to)),
    db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(kit.SIGNAL_ROW),one(key)]);
  const row=mine.results[0],text=create?create.text:row.text,model=create?create.model:info(row).model,epoch=state.results[0]?.epoch||0;
  let sent=text;
  if(back) {
    const said=(await db.prepare(`SELECT text FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role='me' AND epoch=? AND created_at<? AND created_at>? AND json_extract(meta_json,'$.model')=?
      AND state IN ('agent-done','agent-failed') ORDER BY created_at DESC,rowid DESC LIMIT ?`).bind(owner,row.epoch,row.created_at,iso(Date.parse(row.created_at)-86400000),model,back).all()).results.reverse();
    // 前面说过的放不下就从最早的省起，这次说的一字不动。
    while(said.length) {
      const whole='【主人前面说过】\n'+said.map(line=>line.text).join('\n')+'\n【主人这次说】\n'+text;
      if(whole.length<=kit.CHAT_LIMITS.text){sent=whole;break;}
      said.shift();
    }
  }
  const why=kit.available(kit.reach(desk.results[0],signal.results[0],now,device.generation),to,now,epoch);
  const destination=kit.meta(desk.results[0]||{}).home?.[to]?.destination;
  const details=JSON.stringify({device:device.id,grant:device.grant,kind:'say',destination,via:model,own:text.length});
  const mineGuard=create?'NOT EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=?)':`EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=? AND state=? AND ${RESULT} IS NULL
    ${turn?"AND json_extract(meta_json,'$.turn')=?":''})`;
  const mineArgs=create?[key]:[key,from,...(turn?[turn]:[])];
  const list=why?[]:[db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
    SELECT ?,?,?,?,'me','queued',?,?,?,? WHERE COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE id=?),0)=?
    AND ${kit.routeGuard} AND ${chatGrantGuard} AND ${mineGuard}
    AND (SELECT COUNT(*) FROM matrix_buddy_chat INDEXED BY matrix_buddy_chat_open WHERE state IN ('queued','taken') AND user_id=? AND who=? AND updated_at>?)<?
    AND (SELECT COUNT(*) FROM matrix_buddy_chat WHERE user_id=? AND who=? AND created_at>? AND role='me')<? ${create?`AND ${create.guard}`:''} ON CONFLICT(id) DO NOTHING`)
    .bind(id,owner,to,epoch,sent,details,at,at,kit.stateId(owner,to),epoch,...kit.routeArgs(owner,to,destination),...chatGrantArgs(device,owner),...mineArgs,
      owner,to,kit.alive(now),kit.CHAT_LIMITS.open,owner,to,hour,kit.CHAT_LIMITS.hourly,...(create?create.args:[]))];
  const arrived=`EXISTS(SELECT 1 FROM matrix_buddy_chat h WHERE h.id=? AND h.user_id=? AND h.who=? AND json_extract(h.meta_json,'$.via')=?)`,arrivedArgs=[id,owner,to,model];
  if(create)list.push(db.prepare(stampSql+` SELECT ?,?,'-',?,'me','agent-done',?,?,?,? WHERE ${arrived} ON CONFLICT(id) DO NOTHING`)
    .bind(key,owner,create.epoch,text,JSON.stringify({model,device:device.id,grant:device.grant,to,reply:create.reply}),at,at,...arrivedArgs));
  // 没转成也照实收尾，可以再转。原来就有回答的（主人自己点的转交），没转成时保持原样。
  else list.push(db.prepare(`UPDATE matrix_buddy_chat SET state=CASE WHEN ${arrived} THEN 'agent-done' ELSE ? END,updated_at=?,
    meta_json=CASE WHEN ${arrived} THEN json_remove(json_set(${settled},'$.to',?),'$.why','$.want') ELSE json_set(${settled},'$.why',?,'$.want',?,'$.back',?) END
    WHERE id=? AND state=? AND ${RESULT} IS NULL ${turn?"AND json_extract(meta_json,'$.turn')=?":''} AND ${chatGrantGuard}`)
    .bind(...arrivedArgs,from==='agent-done'?from:'agent-failed',at,...arrivedArgs,to,HAND_WHY[why]||'hand-busy',to,back,key,from,...(turn?[turn]:[]),...chatGrantArgs(device,owner)));
  list.push(one(key));
  const saved=(await buddyBatch(db,list)).at(-1).results[0],m=saved&&info(saved);
  return {sent:m?.to===to,why:m?.to===to?'':m?.why||HAND_WHY[why]||'hand-busy'};
}
/** 东京：这句该交给谁。模型只能给出转给谁、要不要带上前面几句，给不了文字。 */
export async function agentHand(db,owner,input,env,kit) {
  const {instance,...ref}=input;
  if(!only(ref,'back,id,model,op,to,turn')||!HOMES.includes(ref.to)||!Number.isInteger(ref.back)||ref.back<0||ref.back>3)throw bad();
  // 回执丢了再来一次：已经转成的照样说转成，不转第二遍。
  const {row,m,key,device}=await claimed(db,owner,ref,instance,'agent',['agent-taken','agent-done','agent-failed'],env);
  if(row.state!=='agent-taken') {
    if(m.to===ref.to)return reply({sent:true,replayed:true});
    if(row.state==='agent-failed'&&m.want===ref.to)return reply({sent:false,why:m.why,replayed:true});
    throw fail(409,'CHAT_GONE','这句已经结束了');
  }
  return reply(await hand(db,owner,{key,id:ref.id,device,to:ref.to,back:ref.back,from:'agent-taken',turn:ref.turn},kit));
}
const HAND_SAYS={'hand-paused':'接单台现在是暂停的','hand-silent':'现在联系不上接单台','hand-off':'那边的主聊天没打开','hand-busy':'那边排队的已经满了，或者对话刚换过'};
/**
 * 网页：主人自己点的。三种：
 *   {id,to}：把已经说过的一句转过去（前台没转成的再转一次，或者前台没听出要办事）。
 *   {find,ref}：小书童找到的书，点「存」。
 *   {id,to,text,epoch,reply}：主聊天在问要不要办，主人点了确认或先不用，直接回给主聊天，不过前台。
 */
export async function frontTell(db,request,owner,who,device,env,kit) {
  const input=await bodyFor(request);
  // 找到的书后面那个「存」：主人自己点的，照书房那个口的规矩存，重复点只存一次。
  if(who===SHUTONG&&only(input,'find,ref')) {
    const sent=await finderCall(env,owner,'PUT',{save:{id:input.find,ref:input.ref}});
    if(!sent.ok)throw fail(409,'CHAT_UNAVAILABLE','没存：'+(FIND_SAYS[sent.code]||'找书那边没收下，过一会儿再试。'));
    return reply({find:sent.finds.find(entry=>entry.id===input.find)||null});
  }
  if(!uuid.test(input.id)||!HOMES.includes(input.to))throw bad();
  const key='agent:'+input.id,read=()=>db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE id=? AND user_id=? AND who='-' AND role='me' AND json_extract(meta_json,'$.model')=?`).bind(key,owner,who).first();
  let result;
  if(only(input,'id,to')) {
    const row=await read();
    if(!row)throw fail(404,'NOT_FOUND','没有这句话');
    const m=info(row);
    if(m.to)return reply({sent:m.to===input.to,replayed:true});
    if(m.did||!(row.state==='agent-done'||row.state==='agent-failed'))throw fail(409,'CHAT_GONE','这句现在不能转');
    result=await hand(db,owner,{key,id:input.id,device,to:input.to,back:m.back||0,from:row.state},kit);
  } else {
    const text=typeof input.text==='string'?input.text.trim():'',need=/^([0-9a-f-]{36}):r\d{1,2}$/.exec(input.reply||'');
    if(!only(input,'epoch,id,reply,text,to')||!text||text.length>40||!text.isWellFormed()||/[\x00-\x1f\x7f]/.test(text)||!Number.isInteger(input.epoch)||input.epoch<0||!need)throw bad();
    const had=await read();
    if(had)return reply({sent:info(had).to===input.to&&had.text===text,replayed:true});
    const ask=await db.prepare(`SELECT created_at,epoch FROM matrix_buddy_chat WHERE id=? AND user_id=? AND who=? AND role='buddy' AND json_extract(meta_json,'$.tag')='need'`).bind(input.reply,owner,input.to).first();
    if(!ask)throw fail(409,'CHAT_CHANGED','没有在等你确认的事');
    // 问过以后主人又回过话，就不再认这个按钮：连点、两台设备同时点，只有第一下算。
    result=await hand(db,owner,{key,id:input.id,device,to:input.to,create:{text,model:who,epoch:input.epoch,reply:input.reply,
      guard:`NOT EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role='me' AND created_at>=? AND state<>'cancelled')`,args:[owner,input.to,ask.created_at]}},kit);
  }
  if(!result.sent)throw fail(409,'CHAT_UNAVAILABLE','没转给'+NAMES[input.to]+'：'+(HAND_SAYS[result.why]||'状态刚变了，请刷新核对')+'。');
  return reply({sent:true});
}

// ---- 小书童自己办的 ----
const dayName=(day,today)=>day===today?'今天':day===new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10)?'明天':Number(day.slice(5,7))+'月'+Number(day.slice(8))+'日';
/** 东京交来一个动作。对照主人这句原话核对，合格才办；记事和这一句的收尾在同一次写入里，办成了才说办成。 */
export async function agentAct(db,owner,input,env) {
  const {instance,act,...ref}=input;
  if(!only(ref,'id,model,op,turn')||ref.model!==SHUTONG)throw bad();
  const {row,m,key,device}=await claimed(db,owner,ref,instance,'agent',['agent-taken','agent-done'],env);
  if(row.state==='agent-done') {
    if(m.did)return reply({ok:m.ok,answer:m.answer,replayed:true});
    throw fail(409,'CHAT_GONE','这句已经结束了');
  }
  const today=beijingDay(Date.now()),good=checkAct(act,row.text,today);
  const end=(did,ok,answer,more={})=>db.prepare(`UPDATE matrix_buddy_chat SET state='agent-done',updated_at=?,meta_json=json_patch(${settled},?)
    WHERE id=? AND state='agent-taken' AND json_extract(meta_json,'$.turn')=? AND ${chatGrantGuard}`)
    .bind(iso(Date.now()),JSON.stringify({did,ok,answer,...more}),key,ref.turn,...chatGrantArgs(device,owner));
  const finish=async(did,ok,answer,more)=>{
    if(!(await end(did,ok,answer,more).run()).meta.changes)throw fail(409,'CHAT_GONE','这句话已结束、已撤回或授权已变化。');
    return reply({ok,answer});
  };
  // 不合格就是没办，也不说办了。东京收到以后可以当普通聊天回答。
  if(!good)return reply({refused:true});
  if(good.do==='find'||good.do==='save')return finderAct(good,row,owner,env,finish);
  const answer=good.do==='note'?'记进今天的碎碎念了。':'记好了：\n'+good.items.map(item=>'· '+item.text+'（'+dayName(item.date,today)+'）').join('\n');
  try {
    await mutate(db,async store=>{
      const time=iso(Date.now());
      if(good.do==='todo')good.items.forEach((item,i)=>store.queue('INSERT INTO matrix_todos(user_id,id,date,text,completed,version,created_at,updated_at,note) VALUES(?,?,?,?,0,1,?,?,?)',
        owner,derivedId(ref.id,'todo'+i),item.date,item.text,time,time,''));
      else {
        const count=await store.get("SELECT count(*) AS n FROM matrix_note_entries WHERE user_id=? AND category='life' AND date=? AND deleted_at IS NULL",owner,today);
        if(count.n>=NOTE_ENTRY_LIMITS.per_day)throw fail(409,'NOTES_LIMIT','今天的碎碎念已经满了');
        store.queue(`INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at)
          VALUES(?,?,'life',?,?,1,(SELECT revision FROM matrix_control WHERE id=1),?,?)`,owner,derivedId(ref.id,'note'),today,good.text,time,time);
      }
      // 收尾和记事同生共死：这句已经停下、撤权或办过了，记事也不写。
      store.pending.push(end(good.do,true,answer));
      store.expectChange();
      return {};
    });
  } catch(error) {
    const after=await db.prepare('SELECT state,meta_json FROM matrix_buddy_chat WHERE id=?').bind(key).first();
    if(after&&info(after).did)return reply({ok:info(after).ok,answer:info(after).answer,replayed:true});
    if(after?.state!=='agent-taken')throw fail(409,'CHAT_GONE','这句话已结束、已撤回或授权已变化。');
    if(error.status!==409)throw error;
    return finish(good.do,false,'没记上：'+error.message+'。');
  }
  return reply({ok:true,answer});
}
const FIND_SAYS={CLOSED:'书房的找书没有打开。',FINDER_BUSY:'前面几本还没找完，等它们找完再说一遍。',NOT_FOUND:'这一本不在刚才找到的里面，或者格式打不开。',REQUEST_FAILED:''};
async function finderCall(env,owner,method,body) {
  const answer=await handleFinder(new Request('https://desk.invalid/finder',{method,...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})}),env,owner);
  let data;try {data=await answer.json();} catch {data={};}
  if(answer.status>=500)throw fail(503,'FINDER_UNAVAILABLE','找书那边暂时连不上');
  return {ok:answer.ok,code:answer.status===404&&!data.finds?'CLOSED':data.error,finds:data.finds||[]};
}
async function finderAct(good,row,owner,env,finish) {
  const id=row.id.slice(6);
  const ask=(method,body)=>finderCall(env,owner,method,body);
  const refuse=code=>finish(good.do,false,(good.do==='find'?'没开始找：':'没存：')+(FIND_SAYS[code]||'找书那边没收下，过一会儿再说一遍。'));
  if(good.do==='find') {
    const sent=await ask('PUT',{find:{id,text:good.text}});
    if(!sent.ok)return refuse(sent.code);
    // 同名的还在找，就接着等那一次，不多排一条。
    const found=sent.finds.find(entry=>entry.id===id)||sent.finds.find(entry=>entry.waiting&&entry.text===good.text.normalize('NFC').trim());
    return found?finish('find',true,'去找「'+good.text+'」了，找到写在下面。',{find:found.id}):refuse('');
  }
  const shelf=await ask('GET');
  if(!shelf.ok)return refuse(shelf.code);
  const last=shelf.finds.find(entry=>!entry.waiting&&entry.books.length),book=last?.books[good.n-1];
  if(!last)return finish('save',false,'没存：现在没有刚找到的书。先告诉我找哪一本。');
  if(!book||!picked(row.text,good.n,last.books))return finish('save',false,'没存：不确定是哪一本。说「存第几本」，或者点那一本后面的「存」。');
  if(book.have||book.save&&!book.save.waiting&&book.save.done!=='failed')return finish('save',true,'《'+book.title+'》已经在书架上了。');
  const sent=await ask('PUT',{save:{id:last.id,ref:book.ref}});
  return sent.ok?finish('save',true,'去存《'+book.title+'》了，存好写在下面。',{find:last.id}):refuse(sent.code);
}
