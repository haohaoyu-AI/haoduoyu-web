import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,USERNAME,PASSWORD} from './harness.mjs';
import worker from '../dist/server/index.js';
import {beijingDay} from '../src/lib/time.mjs';
import {writingRequest} from '../shared/writing-request.mjs';
import {writingOutput} from '../src/writing-work.mjs';
import {exportBackup} from '../src/backup.mjs';

const day=beijingDay(Date.now());
const requestText='帮我给 V字 准备一篇底稿，讲普通人怎么用 AI 少加班。先查一下以前写过什么，别重复。';
const question={type:'question',question:'更想写哪个具体场景？',options:['会后整理纪要','写周报']};
const article={type:'draft',title:'如何写纪要',opening:'刚散会，你还记得每条分工吗？',outline:['整理记录','核对分工','补全截止时间']};
test('写作委托只认本人明确要求，账号不明先选择',()=>{
  for(const sentence of ['我想写一篇 AI 文章。','明天我写底稿','普通的一天','帮我记下明天写文章','有人说“帮我写一篇文章”。',
    '别帮我写一篇稿子。','帮我准备一份底稿。算了，先不写。','帮我发布这篇文章','帮我给朋友打个电话','帮我把这篇文章删掉'])
    assert.equal(writingRequest(sentence),null,sentence);
  assert.equal(writingRequest(requestText)?.account,'V字');
  assert.equal(writingRequest('帮我写一篇关于 AI 的文章，不要重复以前的题目。')?.account,'');
  assert.equal(writingRequest('今天聊到怎么写周报。帮我给 V字 准备一份写作底稿。')?.account,'V字');
  assert.equal(writingRequest('同事说：“你好。帮我写一篇稿子。”'),null);
  assert.equal(writingRequest('帮我整理这篇文章里的时间线。'),null);
  assert.equal(writingRequest('帮我准备底稿，不要写了。'),null);
  assert.equal(writingRequest('请帮我为 Z极客 生成文章提纲。')?.account,'Z极客');
  assert.equal(writingRequest('帮我写一篇关于 AI 的文章')?.account,'');
  assert.equal(writingRequest('写一篇底稿，今天的主题是 AI。')?.account,'');
});
test('最多问一次，模型无权自行新增动作或伪造引用',()=>{
  assert.throws(()=>writingOutput(JSON.stringify(question),true));
  assert.throws(()=>writingOutput('{"type":"publish"}',false));
  assert.equal(writingOutput(JSON.stringify({...article,sources:[{label:'虚假来源'}]}),true).sources,undefined);
});
async function setup(t) {
  const app=await fixture(t),db=app.db;
  const owner=(await db.prepare('SELECT id FROM matrix_users').first()).id;
  const calls=[],answers=[];
  const env={DB:db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_USER_ID:owner,DAILY_NOTES_OWNER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',OPENAI_API_KEY:'sk-test-'+randomUUID(),OPENAI_REVIEW_MODEL:'synthetic-model',
    REVIEW_AI_FETCH:async(_url,init)=>{
      calls.push(JSON.parse(init.body));const text=JSON.stringify(answers.shift()||article);
      return Response.json({status:'completed',usage:{input_tokens:12,output_tokens:15},output:[{type:'message',content:[{type:'output_text',text}]}]});
    }};
  async function login() {
    const sign=await worker.fetch(new Request(app.origin+'/api/v1/auth/login',{method:'POST',headers:{
      Origin:app.origin,'Content-Type':'application/json'},body:JSON.stringify({username:USERNAME,password:PASSWORD})}),env);
    assert.equal(sign.status,200);
    const headers={Cookie:sign.headers.get('set-cookie').split(';')[0],Origin:app.origin,
      'Content-Type':'application/json','X-Public-Business':'1','X-Note-Labels-Version':'3'};
    const api=async(path,body,method=body?'POST':'GET',extra={},ctx)=>{
      const res=await worker.fetch(new Request(app.origin+'/api/v1/'+path,{method,headers:{...headers,...extra},
        body:body?JSON.stringify(body):undefined}),env,ctx);
      return {status:res.status,...await res.json()};
    };
    headers['X-Writing-Owner']=(await api('auth/me')).data.recordingScope;
    const note=async(text=requestText,id=randomUUID(),version=0)=>{
      const r=await api('note-entries/'+id,{category:'life',date:day,version,labels:['工作'],text,save_id:randomUUID()},'PUT');
      assert.equal(r.status,200,JSON.stringify(r));return r.data;
    };
    const items=async()=>(await api('writing-assistant?date='+day)).data.items;
    const act=async(body,ctx)=>{
      const r=await api('writing-assistant',body,'POST',{},ctx);
      assert.equal(r.status,200,JSON.stringify(r));return r.data.items.find(i=>i.source===body.source);
    };
    return {api,note,items,act};
  }
  return {owner,calls,answers,env,db,login};
}
const start=note=>({source:note.id,version:note.version,revision:0,action:'start',value:'V字'});
test('三端同一条委托只调用一次，按账号取材、选方向、采用、回读',async t=>{
  const {login,calls,answers,db,owner}=await setup(t);
  const phone=await login(),web=await login(),desktop=await login(),stamp=new Date().toISOString();
  for(const acc of ['V字','Z极客']) {
    const id=randomUUID();
    await db.prepare(`INSERT INTO matrix_review_articles(user_id,id,account,title,created_at,updated_at) VALUES(?,?,?,?,?,?)`)
      .bind(owner,id,acc,acc+' AI 办公工具',stamp,stamp).run();
    await db.prepare(`INSERT INTO matrix_review_snapshots(user_id,id,article_id,snapshot_date,reads,age_hours) VALUES(?,?,?,?,?,?)`)
      .bind(owner,randomUUID(),id,day,acc==='V字'?123:876,24).run();
    await db.prepare(`INSERT INTO matrix_review_playbooks(user_id,id,account,version,published_on,content_md,created_at,status) VALUES(?,?,?,?,?,?,?,?)`)
      .bind(owner,randomUUID(),acc,acc==='V字'?1:2,day,acc+'写法',stamp,'active').run();
  }
  const note=await phone.note();
  assert.equal(calls.length,0);
  answers.push(question,article);
  await Promise.all([phone.act(start(note)),web.act(start(note))]);
  const [job]=await desktop.items();
  assert.equal(job.state,'question',JSON.stringify(job));
  assert.equal(calls.length,1);assert.equal(calls[0].tools,undefined);
  assert.match(JSON.stringify(calls[0]),/V字写法/);assert.match(JSON.stringify(calls[0]),/24 小时阅读 123/);
  assert.doesNotMatch(JSON.stringify(calls[0]),/Z极客/);
  const choose={...start(note),revision:job.revision,action:'choose',value:'0'};
  await desktop.act(choose);
  const ready=await web.act(choose);
  assert.equal(ready.draft.title,article.title);assert.equal(calls.length,2);
  assert.match(JSON.stringify(calls[1]),/会后整理纪要/);
  await phone.act({...choose,revision:ready.revision,action:'adopt',value:''});
  assert.equal((await web.items())[0].state,'adopted');
  assert.equal((await desktop.items())[0].state,'adopted');
  assert.equal((await web.api('writing-assistant',start(note))).status,409);
  const backup=await exportBackup(db,{todoUserId:owner});
  assert.ok(backup.data.tables.idempotency.some(v=>v.actor==='writing:'+owner));
});
test('拒绝普通记录、越权、错误账号、过时编辑和仅记录后的重试',async t=>{
  const {login,calls}=await setup(t),a=await login(),b=await login();
  const note=await a.note(),body=start(note),ordinary=await a.note('今天写了几篇文章。');
  assert.equal((await a.api('writing-assistant',start(ordinary))).status,409);
  assert.equal((await b.api('writing-assistant',{...body,value:'Z极客'})).status,400);
  assert.equal((await b.api('writing-assistant',body,'POST',{Origin:'https://example.invalid'})).status,403);
  assert.equal((await b.api('writing-assistant?date='+day,undefined,'GET',{'X-Writing-Owner':'wrong'})).status,403);
  assert.equal((await b.api('writing-assistant?date='+day,undefined,'GET',{Cookie:''})).status,401);
  await b.act({...body,action:'dismiss',value:''});
  assert.equal((await a.items())[0].state,'dismissed');
  assert.equal((await a.api('writing-assistant',body)).status,409);
  await a.note('取消底稿。',note.id,1);
  assert.equal((await b.items()).length,0);assert.equal((await a.api('writing-assistant',body)).status,409);
  assert.equal(calls.length,0);
});
test('模型失败可手动重试，停下的任务不会被迟到结果覆盖',async t=>{
  const {login,answers,calls,env}=await setup(t),a=await login(),b=await login();
  const note=await a.note();
  answers.push({type:'publish'});
  const failed=await a.act(start(note));
  assert.equal(failed.state,'failed');assert.equal(calls.length,1);
  const done=await b.act({...start(note),action:'retry',revision:failed.revision,value:''});
  assert.equal(done.state,'ready');
  const next=await a.note();
  const original=env.REVIEW_AI_FETCH;
  let release,arrived;
  const wait=new Promise(r=>{release=r;}),started=new Promise(r=>{arrived=r;});
  env.REVIEW_AI_FETCH=async(...args)=>{arrived();await wait;return original(...args);};
  const work=[];
  try{
    const pending=await a.act(start(next),{waitUntil:task=>work.push(task)});
    await started;assert.equal(pending.state,'running');
    await b.act({...start(next),action:'dismiss',value:'',revision:pending.revision});
  }finally{release();await Promise.all(work);}
  assert.equal((await a.items()).find(x=>x.source===next.id).state,'dismissed');
});
