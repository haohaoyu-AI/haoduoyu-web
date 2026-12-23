import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,USERNAME,PASSWORD} from './harness.mjs';
import worker from '../dist/server/index.js';
import {today,extractCommitments,similarity} from '../src/followup-reading.mjs';
import {shiftDay} from '../src/lib/time.mjs';
import {exportBackup} from '../src/backup.mjs';

const text='明天我把新版说明发给内测组。小李去改截图。以后也许可以做个视频。';
const add=item=>({action:'add',source:item.source,id:item.id,version:item.version,date:item.target});
const day=today(),next=shiftDay(day,1),yesterday=shiftDay(day,-1);
test('本人、日期、他人、取消和模型引用均需核对',()=>{
  assert.deepEqual(extractCommitments(text,day),[{text:'把新版说明发给内测组',quote:text.split('。')[0],date:next}]);
  assert.equal(extractCommitments('明天，我负责交材料，小李去改截图。',day)[0].date,next);
  assert.equal(extractCommitments('明天我发邮件，我会核对清单。',day).length,2);
  for(const row of ['小李明天把说明发给内测组','要不要以后拍个视频？','群里说“明天发给大家”，最后决定先不发',
    '我已经把材料发给内测组了','明天我不用发了','我明天会发吗？','他说明天我把说明发给内测组',
    '我明天让小李改截图。','我明天交材料。后来决定先不交了。','明天我发一份介绍。取消。','明天我大概会改截图'])
    assert.deepEqual(extractCommitments(row,day),[]);
  assert.deepEqual(extractCommitments(text,day,[{quote:'我负责转账',text:'转账',date:next}]),[]);
  assert.equal(extractCommitments(text,day,[{quote:text.split('。')[0],text:'转账',date:day}])[0].date,next);
  assert.ok(similarity('把新版说明发给内测组','给内测群发新版介绍')>.65);
  assert.equal(extractCommitments('我明天交材料。',null)[0].date,null);
  assert.equal(extractCommitments('我明天交材料。','2026-12-31')[0].date,'2027-01-01');
});
async function setup(t) {
  const app=await fixture(t);
  const owner=(await app.db.prepare('SELECT id FROM matrix_users').first()).id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',PUBLIC_BUSINESS_USER_ID:owner,
    DAILY_NOTES_OWNER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  async function device() {
    const signIn=await worker.fetch(new Request(app.origin+'/api/v1/auth/login',{method:'POST',
      headers:{Origin:app.origin,'Content-Type':'application/json'},body:JSON.stringify({username:USERNAME,password:PASSWORD})}),env);
    assert.equal(signIn.status,200,await signIn.text());
    const cookie=signIn.headers.get('set-cookie').split(';')[0];
    const headers={Cookie:cookie,Origin:app.origin,'Content-Type':'application/json','X-Public-Business':'1','X-Note-Labels-Version':'3'};
    const request=async(path,body,method=body?'POST':'GET',extra={},settings=env)=>{
      const r=await worker.fetch(new Request(app.origin+'/api/v1/'+path,{method,headers:{...headers,...extra},
        body:body?JSON.stringify(body):undefined}),settings);
      return {status:r.status,...await r.json()};
    };
    const me=await request('auth/me');
    assert.equal(me.status,200,JSON.stringify(me));
    headers['X-Followup-Owner']=me.data.recordingScope;
    const read=async(...args)=>{
      const response=await request(...args);
      assert.ok([200,201].includes(response.status),JSON.stringify(response));return response.data;
    };
    const follow=body=>read('followups',body);
    const note=(value=text,{id=randomUUID(),version=0,category='work',recorded,labels=['工作']}={})=>
      read('note-entries/'+id,{text:value,date:day,category,labels,version,save_id:randomUUID()},'PUT',recorded?{'X-Note-Recorded-Day':recorded}:{});
    return {read,follow,note,request,enable:()=>follow({action:'set',enabled:true,revision:0})};
  }
  return {app,owner,env,device};
}
test('三次登录共用一条建议，重复确认只创建一次，回读完成及删除',async t=>{
  const {device,app,owner}=await setup(t);
  const a=await device(),b=await device(),c=await device();
  assert.equal((await a.follow()).enabled,false);
  const early=await a.note();
  await b.enable();
  await a.note('我明天来修改文档。',early);
  await a.note(text,{category:'life',labels:['生活']});
  await a.note('他明天发给内测组。');
  assert.equal((await c.follow()).items.length,0);
  const note=await a.note();
  const data=await b.follow(),item=data.items[0];
  assert.equal(data.items.length,1);
  assert.equal(item.source,note.id);assert.equal(item.target,next);
  assert.equal((await c.read('todos?date='+next)).items.length,0);
  const replies=await Promise.all([b.follow(add(item)),c.follow(add(item))]);
  assert.equal(replies[0].items[0].todo,replies[1].items[0].todo);
  assert.equal((await a.follow(add(item))).items[0].state,'linked');
  assert.equal((await c.read('todos?date='+next)).items.length,1);
  const path='todos/'+item.id;
  await c.read(path,{completed:true,version:1},'PATCH');
  assert.equal((await a.follow()).items[0].state,'done');
  await c.read(path,{date:next,version:2},'DELETE');
  assert.equal((await b.follow()).items[0].state,'deleted');
  await a.follow(add(item));
  assert.equal((await c.read('todos?date='+next)).items.length,0);
  const backup=await exportBackup(app.db,{todoUserId:owner});
  assert.ok(backup.data.tables.idempotency.some(r=>r.actor==='followup:'+owner));
});
test('查重、关联未来待办、跨夜补传、忽略、改口和撤权',async t=>{
  const {device,env}=await setup(t);
  const a=await device(),b=await device();
  await a.enable();
  const id=randomUUID();
  await a.read('unscheduled-todos',{id,text:'给内测群发新版介绍'});
  const note=await a.note(text,{recorded:yesterday});
  const item=(await b.follow()).items[0];
  assert.equal(item.date,day);assert.equal(item.match.id,id);
  assert.equal((await b.request('followups',add(item))).status,409);
  await b.follow({...add(item),action:'link',todo:id,todoVersion:1});
  await a.read('unscheduled-todos/'+id+'/complete-today',{version:1,date:day});
  assert.equal((await b.follow()).items[0].state,'done');
  await a.note('明天我来整理资料。');
  const ignored=(await b.follow()).items.find(i=>i.state==='pending');
  await b.follow({...add(ignored),action:'ignore'});
  assert.equal((await a.follow()).items.length,1);
  const source=await a.note('我明天交材料。');
  const changed=(await b.follow()).items.find(i=>i.source===source.id);
  const checked=await a.follow({...add(changed),action:'match',date:day});
  assert.equal(checked.match,null);
  await a.note('不用交了。',source);
  assert.equal((await b.request('followups',add(changed))).status,409);
  assert.equal((await b.request('followups',undefined,'GET',{'X-Followup-Owner':'wrong'})).status,403);
  assert.equal((await b.request('followups',add(item),'POST',{Origin:'https://example.invalid'})).status,403);
  assert.equal((await b.request('followups',undefined,'GET',{}, {...env,DAILY_NOTES_OWNER_ID:randomUUID()})).status,401);
  assert.equal((await b.request('followups',undefined,'GET',{}, {...env,PUBLIC_BUSINESS_USER_ID:randomUUID()})).status,403);
  assert.equal((await b.request('followups',undefined,'GET',{Cookie:''})).status,401);
  await a.follow({action:'set',enabled:false,revision:1});
  assert.equal((await b.follow()).items.length,0);
  assert.equal((await b.request('followups',add(item))).status,409);
  assert.equal((await b.request('followups',{action:'set',enabled:true,revision:1})).status,409);
});
test('逾期只问一次，不自动重建；完成、改期跟随最新待办',async t=>{
  const {device,app}=await setup(t),a=await device(),b=await device();
  await a.enable();await a.note();
  const item=(await b.follow()).items[0];
  await b.follow(add(item));
  await app.db.prepare('UPDATE matrix_todos SET date=? WHERE id=?').bind(yesterday,item.id).run();
  assert.equal((await a.read('todo-carry',{})).carried.length,0);
  assert.equal((await a.follow()).items[0].overdue,true);
  await b.follow({...add(item),action:'ack',todo:item.id,todoVersion:1});
  assert.equal((await a.follow()).items[0].overdue,false);
  const target=randomUUID();
  await a.read('todos',{text:item.text,date:next,id:target});
  await a.read('todos/'+item.id,{date:yesterday,version:1},'DELETE');
  await a.follow({action:'moved',from:item.id,to:target});
  assert.equal((await b.follow()).items[0].link.date,next);
  await a.read('todos/'+target,{completed:true,version:1},'PATCH');
  assert.equal((await b.follow()).items[0].state,'done');
});
test('模型返回的他人任务、虚构对象和错误相对日期不能直接写入',async t=>{
  const {env,device}=await setup(t),phone=await device(),calls=[];
  const output=JSON.stringify({items:[
    {quote:'明天我把新版说明发给内测组',text:'把新版说明发给小王',date:day},
    {quote:'小李去改截图',text:'改截图',date:day},
    {quote:'我来整理合同',text:'整理合同',date:next}
  ]});
  Object.assign(env,{OPENAI_API_KEY:'sk-test-'+randomUUID(),OPENAI_REVIEW_MODEL:'synthetic-model',
    REVIEW_AI_FETCH:async(_url,init)=>{
      calls.push(JSON.parse(init.body));
      return Response.json({status:'completed',usage:{input_tokens:10,output_tokens:10},
        output:[{type:'message',content:[{type:'output_text',text:output}]}]});
    }});
  await phone.enable();await phone.note();
  const {items}=await phone.follow();
  assert.equal(calls.length,1);
  assert.equal(calls[0].tools,undefined);
  assert.equal(items.length,1);assert.equal(items[0].mode,'model');
  assert.equal(items[0].text,'把新版说明发给内测组');
  assert.equal(items[0].date,next);assert.equal(items[0].state,'pending');
  assert.equal((await phone.read('todos?date='+next)).items.length,0);
});
