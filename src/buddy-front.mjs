// 鱼搭子三位的前台：阿雅、二哈、小书童。前台只管快快说话；要动手的事转进那一位的主聊天，由网站从库里取主人原话去送。
// 三件事都在这里：把前台聊天、主聊天的进展、书房里问过小书童的话排成一条；转交；小书童自己能办的几样。
// 不加表：前台的话和直连同在 who='-' 那些行里（agent:编号），转出去的那句在主聊天那边沿用同一个编号，所以一句话只会转一次。
import {webRequest} from '../reading/web-request.mjs';
import {latestLetter} from './buddy-memory.mjs';
import {chatGrantArgs,chatGrantGuard} from './ayah-devices.mjs';
import {READER_LIVE,agentCapabilities,agentDesks,agentEpochArgs,agentEpochSql,agentStateId,claimed,healAgent,identities,markFront,markRange,noteAgent,receipt,settled,stampSql,ttl,visible,warmId} from './buddy-cli.mjs';
import {bareReply,checkAct,derivedId,mayHand,picked,sayNo} from './buddy-acts.mjs';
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
// 这个对话最近几句，按记着的编号去拿。书房里问过的没有记编号，从新往旧翻，最多翻这么多行。
const kept="(SELECT 'agent:'||j.value AS id FROM matrix_buddy_chat s,json_each(s.meta_json,'$.ids') j WHERE s.id=?)",READER_LOOK=400;
const reading=(what,more='')=>`SELECT ${what} FROM (SELECT * FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND created_at>=? AND created_at<? ORDER BY created_at DESC LIMIT ${READER_LOOK})
  WHERE json_extract(meta_json,'$.model')='reader' AND instr(text,char(10)||'（')>0${more} LIMIT ?`;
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
  const looking=request.headers.get('X-Buddy-Front')==='1'&&(request.headers.get('Sec-Fetch-Site')||'same-origin')==='same-origin';
  // 找书、存书还没回话时页面会说一声，只有这时才去看书房那边。
  const waiting=who===SHUTONG?request.headers.get('X-Buddy-Finds'):null,one=id=>db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE id=?`).bind(id);
  // 先看有没有变：几行就够，没变就只回一句。
  const ids=[...agentDesks(owner),kit.deskId(owner),...HOMES.map(home=>kit.stateId(owner,home)),warmId(owner)];
  const read=await buddyBatch(db,[
    db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(kit.SIGNAL_ROW),
    db.prepare('SELECT MAX(rowid) AS top FROM matrix_buddy_chat'),
    db.prepare(`SELECT id,who,epoch,role,state,'' AS text,meta_json,created_at,updated_at FROM matrix_buddy_chat
      WHERE state IN ('queued','taken') AND user_id=? ORDER BY created_at,rowid LIMIT 40`).bind(owner),
    db.prepare(`SELECT id,state,json_extract(meta_json,'$.model') AS model FROM matrix_buddy_chat
      WHERE user_id=? AND who='-' AND created_at>? AND role='me' ORDER BY created_at DESC LIMIT 40`).bind(owner,recent(now)),
    // 这一位那一行，和有没有还没记上的下一条分隔线。
    db.prepare(`SELECT s.*,EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=?||(s.epoch+1)) AS further FROM matrix_buddy_chat s WHERE s.id=?`)
      .bind(markRange(owner,who)[0],agentStateId(owner,who)),
    ...ids.map(one),
    ...(waiting===null?[]:[db.prepare('SELECT key,status FROM matrix_idempotency WHERE actor=? ORDER BY key LIMIT 60').bind(finds(owner))])]);
  const [signal,top,open,busy,mine]=read,desks={results:read.slice(5,5+ids.length).flatMap(found=>found.results)};
  const wishes=waiting===null?'':await bytes(read.at(-1).results);
  const at=id=>desks.results.find(row=>row.id===id),agents=agentCapabilities(desks.results,device,now);
  const link=kit.reach(at(kit.deskId(owner)),signal.results[0],now,device.generation),home={};
  for(const name of HOMES) {
    const epoch=at(kit.stateId(owner,name))?.epoch||0,destination=info(at(kit.deskId(owner))||{}).home?.[name];
    home[name]={epoch,can:kit.available(link,name,now,epoch),busy:destination?.busy??null,
      route:await kit.routeTag(device.tag,name,destination?.destination)};
  }
  let state=mine.results[0],since=info(state||{}).since||'';
  const lines=[];
  // 半分钟内记过就不再写。
  if(looking) {
    const warm=info(at(warmId(owner))||{});
    if(warm.generation!==device.generation||!(now-Date.parse(warm.front)<30000))lines.push(markFront(db,owner,device,iso(now)));
  }
  // 哪一位有新回信。结果回到原来那个聊天，所以转来的算在转出的那一位头上。
  const news={};
  for(const name of HOMES) {
    let row=info(at(kit.stateId(owner,name))||{}).last;
    if(!row) {
      row=await db.prepare(`SELECT created_at AS at,(SELECT json_extract(m.meta_json,'$.via') FROM matrix_buddy_chat m WHERE m.id=json_extract(r.meta_json,'$.to')) AS via
        FROM (SELECT * FROM matrix_buddy_chat WHERE user_id=? AND who=? ORDER BY created_at DESC LIMIT 12) r WHERE role='buddy' ORDER BY created_at DESC LIMIT 1`).bind(owner,name).first()||{at:''};
      lines.push(kit.keepLast(db,owner,name,row,iso(now),true));
    }
    if(!row.at)continue;
    for(const key of new Set(['agent-'+name,...(isFront(row.via)?[row.via]:[])]))if(!(news[key]>row.at))news[key]=row.at;
  }
  if(lines.length)await buddyBatch(db,lines);
  const activity={};
  for(const key of Object.keys(agents)) {
    const pending=busy.results.find(row=>row.model===key&&['agent-queued','agent-taken'].includes(row.state)),name=HOMES.find(one=>key==='agent-'+one);
    activity[key]=pending?pending.state.slice(6):name&&(home[name].busy||open.results.some(row=>row.who===name))?'home':'idle';
  }
  // 这一位那一行缺了，或者老版开过新对话：从头数一遍补上，只此一次。
  let epoch=state?.epoch||0;
  if(!state||!info(state).whole||state.further) {
    ({epoch,since}=await healAgent(db,owner,who,state));
    state=null;
  }
  const tag=await bytes([owner,who,agents,device.tag,epoch,home,link.paused,news,activity,top.results[0]?.top||0,
    busy.results,open.results.map(row=>[kit.shown(row,now),row.updated_at])]);
  const head={now:iso(now),device:'allowed',grant:device.tag,model:who,tag,...(wishes?{finds:wishes}:{})};
  if(request.headers.get('X-Buddy-Seen')===tag&&(waiting===null||waiting===wishes))return reply({...head,same:true});
  // 新留言插入后 top 已变化。无变化的轮询不再查今天和昨天的留言。
  const letter=await latestLetter(db,owner,now).first();
  if(letter?.at&&!(news[SHUTONG]>letter.at))news[SHUTONG]=letter.at;
  if(state)await missed(db,owner,who,state,now);
  const {more,messages}=await rowsFor(db,owner,who,person,'',since,device,env,kit,now,open.results);
  const ready=Boolean(agents[who]);
  return reply({...head,front:true,agents,agentActivity:activity,mains:home,news,paused:link.paused,desk:{on:{[who]:ready?'all':'off'}},can:{[who]:ready?'':'cli-offline'},
    chats:{[who]:{epoch,more:more||epoch>0,messages}}});
}
/** 退回过老版的话，那段时间说的没有记上编号。只看上次记过以后新来的几行，有漏的就重新数。看得多了把时间往前挪，下次不用再看。 */
async function missed(db,owner,who,state,now) {
  const found=await db.prepare(`SELECT COUNT(*) AS n,SUM(json_extract(meta_json,'$.model')=? AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE 'agent:'||j.value=matrix_buddy_chat.id)) AS more
    FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role='me' AND created_at>?`).bind(who,JSON.stringify(info(state).ids||[]),owner,state.updated_at).first();
  if(found.more)await healAgent(db,owner,who,state);
  else if(found.n>30)await db.prepare('UPDATE matrix_buddy_chat SET updated_at=? WHERE id=? AND meta_json=?').bind(iso(now),state.id,state.meta_json).run();
}
async function rowsFor(db,owner,who,person,before,since,device,env,kit,now,open=[]) {
  const span=(before?' AND created_at<?':'')+(since?' AND created_at>=?':''),spans=[...(before?[before]:[]),...(since?[since]:[])];
  const what=`id,who,epoch,role,state,${readerText},meta_json,created_at,updated_at`,books=!before&&who===SHUTONG;
  const [recent,main,read]=await buddyBatch(db,[
    // 往前翻的时候才从历史里找。眼前这一屏按编号拿。
    before?db.prepare(`SELECT ${what} FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role IN ('me','mark','buddy')${span} AND ${threads(who)} ORDER BY created_at DESC,rowid DESC LIMIT ?`)
      .bind(owner,...spans,who,PAGE+1):
      db.prepare(`SELECT ${what} FROM (SELECT a.* FROM ${kept} k CROSS JOIN matrix_buddy_chat a ON a.id=k.id WHERE a.user_id=?) WHERE created_at>=?`).bind(agentStateId(owner,who),owner,since),
    ...(person?[db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role IN ('me','buddy')${span}
      ORDER BY created_at DESC,rowid DESC LIMIT ?`).bind(owner,person,...spans,HOME_PAGE+1)]:[db.prepare('SELECT 1 WHERE 0')]),
    ...(books?[db.prepare(reading(what)).bind(owner,since,iso(now+86400000),PAGE+1)]:[])]);
  const asked=read?.results||[];
  // 书房那边翻满了也没凑够一屏：再往前可能还有，留着让主人往前翻，中间不缺。
  const end=books&&asked.length<=PAGE?await db.prepare("SELECT created_at FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND created_at>=? ORDER BY created_at DESC LIMIT 1 OFFSET ?").bind(owner,since,READER_LOOK-1).first():null;
  const mine={results:before?recent.results:[...recent.results,...asked].sort((a,b)=>a.created_at<b.created_at?1:a.created_at>b.created_at?-1:0).slice(0,PAGE+1)};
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
  const edges=[mine.results.length>PAGE&&own.at(-1).created_at,homes.length&&main.results.length>HOME_PAGE&&homes.at(-1).created_at,end?.created_at].filter(Boolean);
  const edge=edges.sort().at(-1)||'',list=[...items.values()].filter(item=>item.at>=edge)
    .map((item,i)=>({item,i})).sort((a,b)=>Date.parse(a.item.at)-Date.parse(b.item.at)||(a.item.role==='buddy')-(b.item.role==='buddy')||a.i-b.i).map(({item})=>item);
  return {more:edges.length>0,messages:list};
}

// ---- 东京取话时带上的前文 ----
/** 只给同一位、同一个对话里的。主聊天的回信标明是谁说的，东京当资料看。 */
export function frontContext(db,owner,model,row) {
  const person=HOMES.find(home=>model==='agent-'+home),month=iso(Date.parse(row.created_at)-30*86400000);
  const what=`id,${readerText},created_at,substr(json_extract(meta_json,'$.answer'),1,2400) AS answer,json_extract(meta_json,'$.ask') AS ask,json_extract(meta_json,'$.to') AS "to",state`;
  const earlier=`(SELECT a.* FROM ${kept} k CROSS JOIN matrix_buddy_chat a ON a.id=k.id WHERE a.user_id=? AND a.epoch=? AND a.created_at<? AND a.created_at>?)`,args=[agentStateId(owner,model),owner,row.epoch,row.created_at,month];
  const list=[
    db.prepare(`SELECT ${what} FROM ${earlier} WHERE state IN ('agent-done','agent-failed') ORDER BY created_at DESC LIMIT 24`).bind(...args),
    db.prepare(`SELECT h.id,h.who,h.role,h.state,substr(h.text,1,1200) AS text,h.meta_json,h.created_at FROM (SELECT substr(id,7) AS uid FROM ${earlier}
      WHERE json_extract(meta_json,'$.to') IS NOT NULL ORDER BY created_at DESC LIMIT 4) a
      CROSS JOIN matrix_buddy_chat h ON h.id>=a.uid AND h.id<a.uid||':s' WHERE h.user_id=? AND h.who IN ('aya','erha')`).bind(...args,owner),
    ...(person?[db.prepare(`SELECT id,who,role,state,substr(text,1,1200) AS text,meta_json,created_at FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role IN ('me','buddy')
      ORDER BY created_at DESC,rowid DESC LIMIT 6`).bind(owner,person)]:[]),
    // 开过新对话的，书房里那之前问的也不带。
    ...(model===SHUTONG?[db.prepare(`SELECT response_json FROM matrix_idempotency WHERE actor=? AND key>='f:' AND key<'g' AND status=200 ORDER BY created_at DESC LIMIT 1`).bind(finds(owner)),
      db.prepare(`SELECT * FROM (${reading(what," AND state='cli-done'")}) WHERE created_at>=COALESCE((SELECT created_at FROM matrix_buddy_chat WHERE id=?),'')`)
        .bind(owner,month,row.created_at,24,markRange(owner,model)[0]+row.epoch)]:[]),
  ];
  return {list,read([own,linked,...more]) {
    let size=0;
    const history=[],rows=[...own,...(model===SHUTONG?more[1]:[])].sort((a,b)=>a.created_at<b.created_at?1:a.created_at>b.created_at?-1:0).slice(0,24);
    for(const old of rows.map(typed)) {
      // 回退到不懂联网的接单方时，历史也不能夹带网页或拒绝词。
      if(model===SHUTONG&&(webRequest(old.text)||old.answer?.startsWith('搜到的公开网页摘要'))){
        history.push({at:old.created_at,text:'（联网请求已隔离）',answer:'',isolated:true});
        continue;
      }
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
    try {const found=JSON.parse(model===SHUTONG&&more[0][0]?.response_json||'null');if(found?.books)books={text:found.text,books:found.books.map(({title,author,format})=>({title,author,format}))};} catch { /* 当没有 */ }
    return {history:history.reverse(),home,...(books?{books}:{})};
  }};
}

// ---- 转交 ----
const HAND_WHY={paused:'hand-paused',silent:'hand-silent',off:'hand-off'};
const RESULT="json_extract(meta_json,'$.to')";
// 主聊天问过一句「要不要办」以后，主人的「确认」只算一次。点按钮、打字、没转成再点一次，都先走 openAsk 核对，
// 再在同一次写入里要求「问过以后主人没有再对那边说过话」，所以两台设备、两条路同时来也只有一句进得去。
// 明确没送到的（接单台一直没来取之类）不算说过，可以再点。
const FRESH=30*60000,settledAsk="NOT EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role='me' AND created_at>=? AND state<>'cancelled'"+
  " AND NOT(state='failed' AND json_extract(meta_json,'$.commit') IS NULL AND COALESCE(json_extract(meta_json,'$.why'),'') IN ('stale','offline','unsent','unverified','revoked')))";
/**
 * 这句「可以」「先不」是在回答主聊天的哪一问。回 null：不是在回答。
 * 回 {ask,why}：why 空的可以送；answered 已经回过了；changed 那边换过对话或换过主聊天；late 问了超过半小时，要先问一句主人还要不要。
 */
async function openAsk(db,owner,to,model,{text,at,reply='',late=false,strict=false,destination,epoch}) {
  const ask=reply?await db.prepare(`SELECT id,epoch,meta_json,created_at FROM matrix_buddy_chat WHERE id=? AND user_id=? AND who=? AND role='buddy'`).bind(reply,owner,to).first():
    (await db.prepare(`SELECT id,role,epoch,meta_json,created_at FROM matrix_buddy_chat WHERE user_id=? AND who=? AND role IN ('me','buddy') AND created_at<=? ORDER BY created_at DESC,rowid DESC LIMIT 12`)
      .bind(owner,to,at).all()).results.find(row=>row.role==='buddy'&&info(row).tag==='need');
  if(!ask||info(ask).tag!=='need')return null;
  const [origin,since,between]=await buddyBatch(db,[
    db.prepare('SELECT meta_json FROM matrix_buddy_chat WHERE id=?').bind(info(ask).to),
    db.prepare(`SELECT 1 WHERE ${settledAsk}`).bind(owner,to,ask.created_at),
    // 那一问之后主人又和前台说过别的，这句「可以」是在接前台的话。
    db.prepare(`SELECT 1 FROM ${kept} k CROSS JOIN matrix_buddy_chat a ON a.id=k.id WHERE a.created_at>? AND a.created_at<? AND a.state='agent-done' AND COALESCE(json_extract(a.meta_json,'$.reply'),'')<>? LIMIT 1`)
      .bind(agentStateId(owner,model),ask.created_at,at,ask.id)]);
  const from=info(origin.results[0]||{});
  // 小书童那边只看得到自己转出去的事，别人的问话不算在它头上。
  const answered=!since.results.length;
  if(!reply&&((strict||answered)&&between.results.length||strict&&model===SHUTONG&&from.via!==SHUTONG))return null;
  const why=answered?'answered':ask.epoch!==epoch||(from.destination||'')!==(destination||'')?'changed':!late&&!sayNo(text)&&Date.now()-Date.parse(ask.created_at)>FRESH?'late':'';
  return {ask,why};
}
/**
 * 把主人原话排进主聊天，和这一句的收尾写在同一次写入里：要么两样都成，要么照实记没转成。
 * 文字只从库里主人自己的话拼，前台和模型碰不到。编号沿用这句话的，数据库保证只有一条。
 */
async function hand(db,owner,{key,id,device,to,back=0,from,turn=null,create=null,route=null,late=null},kit) {
  const now=Date.now(),at=iso(now),hour=iso(now-3600000),one=rowId=>db.prepare(`SELECT ${COLUMNS} FROM matrix_buddy_chat WHERE id=?`).bind(rowId);
  const [desk,state,signal,mine]=await buddyBatch(db,[one(kit.deskId(owner)),one(kit.stateId(owner,to)),
    db.prepare('SELECT detail_json FROM matrix_audit WHERE id=?').bind(kit.SIGNAL_ROW),one(key)]);
  const row=mine.results[0],text=create?create.text:row.text,model=create?create.model:info(row).model,epoch=state.results[0]?.epoch||0;
  const destination=kit.meta(desk.results[0]||{}).home?.[to]?.destination;
  // 网页点的：要送去的还得是主人刚才看到的那个主聊天。
  if(route!==null&&route!==await kit.routeTag(device.tag,to,destination))throw fail(409,'CHAT_CHANGED','主聊天已变更，请核对后再点一次');
  const bare=bareReply(text),answering=bare||create?await openAsk(db,owner,to,model,{text,at:create?at:row.created_at,reply:create?.reply||(typeof late==='string'?late:''),late:Boolean(late),strict:Boolean(turn),destination,epoch}):null;
  if(answering?.why)return {sent:false,why:answering.why,ask:answering.ask.id,at:answering.ask.created_at,open:true};
  if(create&&!answering)throw fail(409,'CHAT_CHANGED','没有在等你确认的事');
  let sent=text,said=[];
  if(back) {
    said=(await db.prepare(`SELECT text FROM matrix_buddy_chat WHERE user_id=? AND who='-' AND role='me' AND epoch=? AND created_at<? AND created_at>? AND json_extract(meta_json,'$.model')=?
      AND state IN ('agent-done','agent-failed') ORDER BY created_at DESC,rowid DESC LIMIT ?`).bind(owner,row.epoch,row.created_at,iso(Date.parse(row.created_at)-86400000),model,back).all()).results.reverse();
    // 前面说过的放不下就从最早的省起，这次说的一字不动。
    while(said.length&&!answering) {
      const whole='【主人前面说过】\n'+said.map(line=>line.text).join('\n')+'\n【主人这次说】\n'+text;
      if(whole.length<=kit.CHAT_LIMITS.text){sent=whole;break;}
      said.shift();
    }
  }
  // 东京看到的混合历史可能已截断。自动转交和手动重试都按实际要送出的原话核对。
  if(model===SHUTONG&&(webRequest(text)||(!answering&&said.some(line=>webRequest(line.text)))))
    return {sent:false,why:'refused',open:true};
  // 前台自己听出来要转的，再按主人的原话核一遍：引号里、贴进来的话不算主人要办。主人自己点的不核。
  if(turn&&!answering&&!mayHand(text,said.map(line=>line.text)))return {sent:false,why:'refused',open:true};
  const why=kit.available(kit.reach(desk.results[0],signal.results[0],now,device.generation),to,now,epoch);
  const details=JSON.stringify({device:device.id,grant:device.grant,kind:'say',destination,via:model,own:text.length,...(answering?{reply:answering.ask.id}:{})});
  const once=answering?`AND ${settledAsk}`:'',onceArgs=answering?[owner,to,answering.ask.created_at]:[],still=create?`AND ${agentEpochSql}=?`:'',stillArgs=create?[...agentEpochArgs(owner,model),create.epoch]:[];
  const mineGuard=create?'NOT EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=?)':`EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=? AND state=? AND ${RESULT} IS NULL
    ${turn?"AND json_extract(meta_json,'$.turn')=?":''})`;
  const mineArgs=create?[key]:[key,from,...(turn?[turn]:[])];
  const list=why?[]:[db.prepare(`INSERT INTO matrix_buddy_chat(id,user_id,who,epoch,role,state,text,meta_json,created_at,updated_at)
    SELECT ?,?,?,?,'me','queued',?,?,?,? WHERE COALESCE((SELECT epoch FROM matrix_buddy_chat WHERE id=?),0)=?
    AND ${kit.routeGuard} AND ${chatGrantGuard} AND ${mineGuard}
    AND (SELECT COUNT(*) FROM matrix_buddy_chat INDEXED BY matrix_buddy_chat_open WHERE state IN ('queued','taken') AND user_id=? AND who=? AND updated_at>?)<?
    AND (SELECT COUNT(*) FROM matrix_buddy_chat WHERE user_id=? AND who=? AND created_at>? AND role='me')<? ${once} ${still} ON CONFLICT(id) DO NOTHING`)
    .bind(id,owner,to,epoch,sent,details,at,at,kit.stateId(owner,to),epoch,...kit.routeArgs(owner,to,destination),...chatGrantArgs(device,owner),...mineArgs,
      owner,to,kit.alive(now),kit.CHAT_LIMITS.open,owner,to,hour,kit.CHAT_LIMITS.hourly,...onceArgs,...stillArgs)];
  const arrived=`EXISTS(SELECT 1 FROM matrix_buddy_chat h WHERE h.id=? AND h.user_id=? AND h.who=? AND json_extract(h.meta_json,'$.via')=?)`,arrivedArgs=[id,owner,to,model];
  if(create)list.push(db.prepare(stampSql+` SELECT ?,?,'-',?,'me','agent-done',?,?,?,? WHERE ${arrived} ON CONFLICT(id) DO NOTHING`)
    .bind(key,owner,create.epoch,text,JSON.stringify({model,device:device.id,grant:device.grant,to,reply:create.reply}),at,at,...arrivedArgs),noteAgent(db,owner,model,id,create.epoch,at));
  // 没转成也照实收尾，可以再转。原来就有回答的（主人自己点的转交），没转成时保持原样。
  const close=sure=>db.prepare(`UPDATE matrix_buddy_chat SET state=CASE WHEN ${arrived} THEN 'agent-done' ELSE ? END,updated_at=?,
    meta_json=CASE WHEN ${arrived} THEN json_remove(json_set(${settled},'$.to',?,'$.reply',?),'$.why','$.want') ELSE json_set(${settled},'$.why',?,'$.want',?,'$.back',?) END
    WHERE id=? AND state=? AND ${RESULT} IS NULL ${turn?"AND json_extract(meta_json,'$.turn')=?":''} AND ${chatGrantGuard} ${sure?`AND ${arrived}`:''}`)
    .bind(...arrivedArgs,from==='agent-done'?from:'agent-failed',at,...arrivedArgs,to,answering?.ask.id||null,HAND_WHY[why]||'hand-busy',to,back,key,from,...(turn?[turn]:[]),...chatGrantArgs(device,owner),...(sure?arrivedArgs:[]));
  if(!create)list.push(close(Boolean(answering)));
  list.push(one(key));
  let saved=(await buddyBatch(db,list)).at(-1).results[0],m=saved&&info(saved);
  if(answering&&m?.to!==to) {
    // 差一点点被另一台设备或另一条路先回了：不算没转成，照实说已经回过。
    if(!(await db.prepare(`SELECT 1 WHERE ${settledAsk}`).bind(owner,to,answering.ask.created_at).first()))return {sent:false,why:'answered',ask:answering.ask.id,at:answering.ask.created_at,open:true};
    if(!create){saved=(await buddyBatch(db,[close(false),one(key)])).at(-1).results[0];m=saved&&info(saved);}
  }
  return {sent:m?.to===to,why:m?.to===to?'':m?.why||HAND_WHY[why]||'hand-busy'};
}
/** 东京：这句该交给谁。模型只能给出转给谁、要不要带上前面几句，给不了文字。 */
export async function agentHand(db,owner,input,env,kit) {
  const {instance,late,...ref}=input;
  if(!only(ref,'back,id,model,op,to,turn')||'late' in input&&!NEED.test(late)||!HOMES.includes(ref.to)||!Number.isInteger(ref.back)||ref.back<0||ref.back>3)throw bad();
  // 回执丢了再来一次：已经转成的照样说转成，不转第二遍。
  const {row,m,key,device}=await claimed(db,owner,ref,instance,'agent',['agent-taken','agent-done','agent-failed'],env);
  if(row.state!=='agent-taken') {
    if(m.to===ref.to)return reply({sent:true,replayed:true});
    if(row.state==='agent-failed'&&m.want===ref.to)return reply({sent:false,why:m.why,replayed:true});
    throw fail(409,'CHAT_GONE','这句已经结束了');
  }
  // 过期的确认：上一句确实问过「还要吗」，主人又点了头，才送。
  if(late&&(sayNo(row.text)||!bareReply(row.text)||(await db.prepare(`SELECT json_extract(a.meta_json,'$.ask') AS ask FROM ${kept} k CROSS JOIN matrix_buddy_chat a ON a.id=k.id WHERE a.created_at<? AND a.state='agent-done' ORDER BY a.created_at DESC LIMIT 1`)
    .bind(agentStateId(owner,ref.model),row.created_at).first())?.ask!=='late'))return reply({sent:false,why:'refused',open:true});
  return reply(await hand(db,owner,{key,id:ref.id,device,to:ref.to,back:ref.back,from:'agent-taken',turn:ref.turn,late:late||null},kit));
}
const NEED=/^[0-9a-f]{8}-[0-9a-f-]{27}:r\d{1,2}$/;
const ago=at=>{const n=Math.max(1,Math.round((Date.now()-Date.parse(at))/60000));return n<60?n+' 分钟前':n<1440?Math.round(n/60)+' 小时前':Math.round(n/1440)+' 天前';};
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
  const {late,...plain}=input,route=request.headers.get('X-Buddy-Route')||'';
  if('late' in input&&late!==true)throw bad();
  let result;
  if(only(plain,'id,to')) {
    const row=await read();
    if(!row)throw fail(404,'NOT_FOUND','没有这句话');
    const m=info(row);
    if(m.to)return reply({sent:m.to===input.to,replayed:true});
    if(m.did||!(row.state==='agent-done'||row.state==='agent-failed'))throw fail(409,'CHAT_GONE','这句现在不能转');
    result=await hand(db,owner,{key,id:input.id,device,to:input.to,back:m.back||0,from:row.state,route,late},kit);
  } else {
    const text=typeof input.text==='string'?input.text.trim():'';
    if(!only(plain,'epoch,id,reply,text,to')||!text||text.length>40||!text.isWellFormed()||/[\x00-\x1f\x7f]/.test(text)||!Number.isInteger(input.epoch)||input.epoch<0||!NEED.test(input.reply||''))throw bad();
    const had=await read();
    if(had)return reply({sent:info(had).to===input.to&&had.text===text,replayed:true});
    if((await db.prepare(`SELECT ${agentEpochSql} AS epoch`).bind(...agentEpochArgs(owner,who)).first()).epoch!==input.epoch)throw fail(409,'CHAT_CHANGED','对话已切换，请核对后再点');
    result=await hand(db,owner,{key,id:input.id,device,to:input.to,route,late,create:{text,epoch:input.epoch,model:who,reply:input.reply}},kit);
  }
  if(result.why==='late')throw Object.assign(fail(409,'CHAT_STALE','这是'+ago(result.at)+'问的，没有送出。还要「'+(input.text||'这样')+'」的话，再点一次。'),{why:'late'});
  if(result.why==='answered')throw fail(409,'CHAT_ANSWERED','这件事已经回过了，没有再送一遍。');
  if(result.why==='changed')throw fail(409,'CHAT_CHANGED','问过以后那边换了对话，这个确认不算数了。');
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
  if(good.do==='find'||good.do==='save')return finderAct(good,row,owner,env,finish,async()=>{
    // 先记下「在交了」，这以后点停不算数：不会一边说已停下，一边书房还在找。
    if(!(await db.prepare(`UPDATE matrix_buddy_chat SET meta_json=json_set(meta_json,'$.doing',?) WHERE id=? AND state='agent-taken' AND json_extract(meta_json,'$.turn')=? AND ${chatGrantGuard}`)
      .bind(good.do,key,ref.turn,...chatGrantArgs(device,owner)).run()).meta.changes)throw fail(409,'CHAT_GONE','这句话已结束、已撤回或授权已变化。');
  });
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
async function finderAct(good,row,owner,env,finish,begin) {
  const id=row.id.slice(6);
  const ask=(method,body)=>finderCall(env,owner,method,body);
  const refuse=code=>finish(good.do,false,(good.do==='find'?'没开始找：':'没存：')+(FIND_SAYS[code]||'找书那边没收下，过一会儿再说一遍。'));
  if(good.do==='find') {
    await begin();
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
  await begin();
  const sent=await ask('PUT',{save:{id:last.id,ref:book.ref}});
  return sent.ok?finish('save',true,'去存《'+book.title+'》了，存好写在下面。',{find:last.id}):refuse(sent.code);
}
