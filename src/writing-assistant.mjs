import {bodyFor,digest,fail,now,requireOrigin} from './security.mjs';
import {consistentRead,mutate} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {snapshotDate} from './business-snapshot.mjs';
import {noteEntryId} from './note-entry-validation.mjs';
import {writingRequest} from '../shared/writing-request.mjs';
import {prepareWriting,writingSources} from './writing-work.mjs';

const response=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const stale=()=>{throw fail(409,'WRITING_CHANGED','碎碎念或委托已更新，请核对最新内容。');};
const invalid=()=>{throw fail(400,'WRITING_INPUT','请核对账号和委托内容。');};
const deny=()=>{throw fail(403,'WRITING_OWNER','写作委托只对本人登录开放。');};
const scope=id=>'writing:'+id;
const key=(id,hash)=>id+':'+hash;
const readSource=(store,user,id)=>store.get(
  'SELECT id,date,text,version FROM matrix_note_entries WHERE user_id=? AND id=? AND deleted_at IS NULL',user,id);
async function readJob(store,user,source,hash) {
  const row=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',scope(user),key(source,hash));
  return row?JSON.parse(row.response_json):null;
}
// 只有明确选择后才留记录。原文不复制，使用正文摘要区分改稿，换标签保留底稿。
function save(store,user,job) {
  const json=JSON.stringify(job);
  store.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)
    ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json`,
    scope(user),key(job.source,job.hash),digest(json),json,now());
}
const expired=job=>job.state==='running'&&Date.now()-Date.parse(job.started)>120000;
function present(job,version) {
  const {hash,started,last,selected,...shown}=job;
  if(expired(job))Object.assign(shown,{state:'failed',message:'上次准备没有收到结果。请先核对，再决定是否重试。'});
  return {...shown,version};
}
async function list(store,user,date) {
  const rows=await store.all(`SELECT r.response_json,n.text,n.version FROM matrix_note_entries n
    JOIN idempotency r ON r.actor=? AND substr(r.key,1,36)=n.id
    WHERE n.user_id=? AND n.date=? AND n.deleted_at IS NULL`,scope(user),user,date);
  const items=[];
  for(const row of rows) {
    const job=JSON.parse(row.response_json);
    if(job.hash===digest(row.text))items.push(present(job,row.version));
  }
  return {date,items};
}

function nextState(job,body,intent) {
  const {action,value}=body;
  if(action==='dismiss'&&['offer','running','question','failed'].includes(job.state))return {state:'dismissed'};
  if(action==='adopt'&&job.state==='ready')return {...job,state:'adopted'};
  if(action==='reselect'&&job.state==='ready'&&job.options?.length) {
    const {draft,selected,...prior}=job;
    return {...prior,state:'question'};
  }
  if(action==='start'&&job.state==='offer') {
    if(!['V字','Z极客'].includes(value)||intent.account&&value!==intent.account)invalid();
    return {account:value,state:'running'};
  }
  if(action==='choose'&&job.state==='question') {
    if(!['0','1'].includes(value)||!job.options[Number(value)])invalid();
    return {...job,selected:job.options[Number(value)],state:'running'};
  }
  if(action==='retry'&&(job.state==='failed'||expired(job))) {
    const {message,...prior}=job;
    return {...prior,state:'running'};
  }
  stale();
}
async function decide(store,actor,body) {
  const source=noteEntryId(body.source);
  const note=await readSource(store,actor.id,source);
  if(!note||note.version!==body.version)stale();
  const intent=writingRequest(note.text);
  if(!intent)stale();
  const hash=digest(note.text);
  const prior=await readJob(store,actor.id,source,hash)||{revision:0,state:'offer'};
  const last=JSON.stringify([body.action,body.value??'',body.revision]);
  if(body.revision!==prior.revision) {
    if(last===prior.last)return {replayed:true,date:note.date};
    stale();
  }
  const job={...nextState(prior,body,intent),source,hash,revision:prior.revision+1,last,started:now()};
  save(store,actor.id,job);
  return {actor,date:note.date,job:job.state==='running'?job:null};
}
function safeFailure(error) {
  const code=error?.code||'';
  if(code==='WRITING_OFF')return '碎碎念 AI 已关闭。可在设置里开启后再试。';
  if(code==='REVIEW_AI_LIMIT')return '今天的 AI 用量已达上限。';
  if(/NOT_CONFIGURED|INVALID_KEY_FORMAT|KEY_STORAGE/.test(code))return '请先在设置中检查「待办和碎碎念识别」的模型和密钥。';
  if(code==='WRITING_FORMAT')return '模型没有返回完整底稿，请重新准备。';
  return '暂时未能完成，原文已保存。';
}
async function stillCurrent(store,user,job) {
  const current=await readJob(store,user,job.source,job.hash);
  if(!current||current.state!=='running'||current.revision!==job.revision)return null;
  const note=await readSource(store,user,job.source);
  return note&&digest(note.text)===job.hash?note:null;
}
async function finish(db,env,actor,job) {
  let result;
  try {
    const input=await consistentRead(db,async store=>{
      const note=await stillCurrent(store,actor.id,job);
      if(!note)return null;
      return {text:note.text,context:await writingSources(store,actor.id,job.account,note.text)};
    });
    if(!input)return;
    result=await prepareWriting(db,env,actor.id,job,input.text,input.context);
  } catch(error){result={state:'failed',message:safeFailure(error)};}
  await mutate(db,async store=>{
    if(!await stillCurrent(store,actor.id,job))return {replayed:true};
    save(store,actor.id,{...job,...result,revision:job.revision+1});
    return {actor};
  });
}
export async function handleWriting(db,request,env,origin,session,expectedScope) {
  const user=session?.userId;
  if(!user||env.LOGIN_REQUIRED!=='1'||user!==dailyNotesOwner(env)||user!==env.PUBLIC_BUSINESS_USER_ID||
    request.headers.get('X-Writing-Owner')!==expectedScope)deny();
  const read=date=>consistentRead(db,store=>list(store,user,date));
  const query=new URL(request.url).searchParams;
  if(request.method==='GET') {
    if(query.size!==1||!query.has('date'))invalid();
    return response(await read(snapshotDate(query.get('date'))));
  }
  if(request.method!=='POST'||query.size)invalid();
  requireOrigin(request,origin);
  if(request.headers.get('X-Public-Business')!=='1')deny();
  const body=await bodyFor(request);
  if(!Number.isSafeInteger(body.revision)||!Number.isSafeInteger(body.version)||typeof body.action!=='string'||
    typeof (body.value??'')!=='string'||Object.keys(body).some(k=>!['action','source','version','revision','value'].includes(k)))invalid();
  const actor={id:user,kind:'session',actor:'user:'+user,tokenHash:session.hash};
  const result=await mutate(db,store=>decide(store,actor,body));
  if(result.job) {
    const work=finish(db,env,actor,result.job);
    if(env.aiDefer)env.aiDefer(work.catch(()=>{}));else await work;
  }
  return response(await read(result.date));
}
