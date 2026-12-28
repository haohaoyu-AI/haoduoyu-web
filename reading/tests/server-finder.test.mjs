import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {handleReading} from '../server/index.mjs';
import {handleFinderDesk} from '../server/finder.mjs';
import {database} from './d1.mjs';
import {ownerId,secret} from './server-drive-fixture.mjs';

const token='t'.repeat(40);
function fixture(){
  const DB=database(),env={DB,DRIVE_ARCHIVE_AUDIO:secret,DRIVE_ARCHIVE_SYNC_TOKEN:token,DAILY_NOTES_OWNER_ID:ownerId};
  const call=(body,{method=body?'PUT':'GET',owner=ownerId,extra=env}={})=>handleReading(new Request('https://fixture.invalid/api/reading/wishes',
    method==='GET'?{}:{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}),extra,{ownerId:owner});
  const desk=(body,headers={},extra=env)=>handleFinderDesk(new Request('https://fixture.invalid/api/reading/finder',{method:'POST',body:JSON.stringify(body),
    headers:{'content-type':'application/json','x-reading-desk':'1',authorization:'Bearer '+token,...headers}}),extra);
  const finds=async(...args)=>{const r=await call(...args);assert.equal(r.status,200);return (await r.json()).finds;};
  const take=async()=>(await (await desk({action:'take'})).json()).jobs;
  const answer=async(job,reply)=>desk({action:'answer',key:job.key,at:job.at,reply});
  return {DB,env,call,desk,finds,take,answer};
}
const book=(ref,more)=>({ref,title:'假书',author:'某人',language:'中文',format:'epub',size:1000,source:'wikisource',edition:'',have:false,...more});

test('没配好、不是主人、密钥不对时都不开放',async()=>{
  const {call,desk,env}=fixture();
  for(const extra of [{...env,DRIVE_ARCHIVE_SYNC_TOKEN:''},{...env,DB:undefined},{...env,DAILY_NOTES_OWNER_ID:'别人'}])assert.equal((await call(undefined,{extra})).status,404);
  assert.equal((await call(undefined,{owner:'someone'})).status,404);
  assert.equal((await call({},{method:'DELETE'})).status,405);
  for(const headers of [{authorization:'Bearer x'},{'x-reading-desk':'0'},{origin:'https://fixture.invalid'},{cookie:'a=b'}])assert.equal((await desk({action:'take'},headers)).status,404);
});
test('搜一次、列出来、点了才存、存好有回执；重送不多一份',async()=>{
  const f=fixture(),id=randomUUID();
  let [one]=await f.finds({find:{id,text:' 假书 '}});
  assert.deepEqual([one.text,one.waiting,one.books],['假书',true,[]]);
  assert.equal((await f.finds({find:{id,text:'假书'}})).length,1);
  const [job]=await f.take();
  assert.deepEqual([job.key,job.text],['f:'+id,'假书']);
  assert.equal((await f.call({save:{id,ref:'w:1'}})).status,400,'还没找到的不能存');
  assert.deepEqual(await (await f.answer(job,{books:[book('w:1'),book('d:x',{source:'drive',format:'other'}),book('g:2',{source:'gutenberg',have:true})],down:['gutenberg']})).json(),{done:true});
  [one]=await f.finds();
  assert.deepEqual([one.waiting,one.down,one.books.map(b=>b.save)],[false,['gutenberg'],[null,null,null]]);
  assert.equal((await f.take()).length,0,'没点就没有要存的');
  assert.equal((await f.call({save:{id,ref:'w:9'}})).status,400);
  assert.equal((await f.call({save:{id,ref:'d:x'}})).status,400,'打不开的格式不存');
  await f.finds({save:{id,ref:'w:1'}});await f.finds({save:{id,ref:'w:1'}});
  const jobs=await f.take();
  assert.equal(jobs.length,1);assert.equal(jobs[0].key,'s:'+id+':w:1');
  // 没成的可以再试；迟到的旧回执不算数。
  await f.answer(jobs[0],{done:'failed',reason:'offline'});
  [one]=await f.finds();assert.deepEqual(one.books[0].save,{done:'failed',reason:'offline'});
  await new Promise(done=>setTimeout(done,5));
  await f.finds({save:{id,ref:'w:1'}});
  assert.deepEqual(await (await f.answer(jobs[0],{done:'saved'})).json(),{done:false});
  await f.answer((await f.take())[0],{done:'saved'});
  await f.finds({save:{id,ref:'w:1'}});
  assert.equal((await f.take()).length,0,'存好的不再存');
  assert.equal((await f.finds({drop:id})).length,0);
  assert.equal(f.DB.raw.prepare('SELECT count(*) AS n FROM matrix_idempotency').get().n,0,'清掉就不留');
});
// 时间往回拨：created_at 是点的时候，got 是找到的时候。
const old=(f,ms,where='')=>f.DB.raw.prepare("UPDATE matrix_idempotency SET created_at=?,response_json=CASE WHEN json_extract(response_json,'$.got') IS NULL THEN response_json ELSE json_set(response_json,'$.got',?) END"+where)
  .run(...Array(2).fill(new Date(Date.now()-ms).toISOString()));
test('一次最多排三本；坏数据不收；旧的自动清掉',async()=>{
  const f=fixture();
  for(const body of [{},{find:{id:'x',text:'a'}},{find:{id:randomUUID(),text:'  '}},{find:{id:randomUUID(),text:'长'.repeat(81)}},{find:{id:randomUUID(),text:'a\nb'}},
    {find:{id:randomUUID(),text:'a',more:1}},{drop:'x'},{find:{id:randomUUID(),text:'a'},drop:randomUUID()}])assert.equal((await f.call(body)).status,400,JSON.stringify(body));
  for(let i=0;i<3;i++)await f.finds({find:{id:randomUUID(),text:'第'+i}});
  assert.equal((await f.call({find:{id:randomUUID(),text:'第四本'}})).status,429);
  const jobs=await f.take();
  for(const reply of [{},{books:[book('x:1')],down:[]},{books:[book('w:1',{title:''})],down:[]},{books:[book('w:1'),book('w:1')],down:[]},{books:[],down:['zlib']},{books:[book('w:1',{url:'https://x'})],down:[]}])
    assert.equal((await f.answer(jobs[0],reply)).status,400,JSON.stringify(reply));
  assert.equal((await f.desk({action:'answer',key:'s:'+randomUUID()+':w:1',at:'x',reply:{done:'failed',reason:'别的'}})).status,400);
  for(const job of jobs)await f.answer(job,{books:[],down:[]});
  old(f,30*86400000);
  assert.deepEqual((await f.finds({find:{id:randomUUID(),text:'新的'}})).map(x=>x.text),['新的']);
});
test('回信断了又点一次：同名还在等的只排一条；有了结果以后可以再找',async()=>{
  const f=fixture(),first=randomUUID();
  await f.finds({find:{id:first,text:'假书'}});
  const again=await f.finds({find:{id:randomUUID(),text:' 假书 '}});
  assert.deepEqual(again.map(x=>x.id),[first],'还是刚才那一条');
  assert.equal((await f.take()).length,1);
  await f.finds({find:{id:randomUUID(),text:'假书 某人'}});
  const jobs=await f.take();
  assert.deepEqual(jobs.map(j=>j.text),['假书','假书 某人'],'写法不同的照样是另一次');
  // 两个页面同一刻点，也只有一条。
  await Promise.all([1,2,3].map(()=>f.finds({find:{id:randomUUID(),text:'同时'}})));
  assert.equal((await f.take()).filter(j=>j.text==='同时').length,1);
  await f.answer(jobs[0],{books:[book('w:1')],down:[]});
  assert.equal((await f.finds({find:{id:randomUUID(),text:'假书'}})).filter(x=>x.text==='假书').length,2,'有了结果以后是新的一次');
});
test('那边好几天没来取：排着的不占名额，也不丢，恢复后照样找',async()=>{
  const f=fixture(),find=text=>({find:{id:randomUUID(),text}}),names=rows=>rows.map(x=>x.text).sort().join();
  for(const text of ['甲','乙','丙'])await f.finds(find(text));
  assert.equal((await f.call(find('丁'))).status,429,'三天以内照旧最多三本');
  old(f,4*86400000);
  assert.equal(names(await f.finds(find('丁'))),names([...'甲乙丙丁'].map(text=>({text}))));
  assert.equal(names(await f.take()),names([...'甲乙丙丁'].map(text=>({text}))),'答应过先留着的，都还在排');
  // 只数这三天的。
  await f.finds(find('戊'));await f.finds(find('己'));
  assert.equal((await f.call(find('庚'))).status,429);
  // 同名的还在排，不多排一条。
  await f.finds(find('甲'));
  assert.equal((await f.take()).filter(j=>j.text==='甲').length,1);
});
test('三天从找到那时算起；过期的清掉，里面还有等着存的先留着',async()=>{
  const f=fixture(),find=text=>f.finds({find:{id:randomUUID(),text}});
  await find('甲');
  old(f,4*86400000);
  await f.answer((await f.take())[0],{books:[book('w:1')],down:[]});
  let rows=await find('乙');
  const one=rows.find(x=>x.text==='甲');
  assert.ok(one,'刚找到的不因为排得久就被清掉');
  assert.ok(Date.now()-Date.parse(one.got)<60000);
  // 点了存、那边又几天没来取：这次找到的过期了，等着存的那本还在排。
  await f.finds({save:{id:one.id,ref:'w:1'}});
  await f.answer((await f.take()).find(j=>j.text==='乙'),{books:[book('w:2')],down:[]});
  old(f,4*86400000);
  rows=await find('丙');
  assert.deepEqual(rows.map(x=>x.text).sort(),['甲','丙'].sort(),'乙没人要存，过期就清');
  assert.deepEqual((await f.take()).map(j=>j.key.slice(0,2)).sort(),['f:','s:']);
  await f.answer((await f.take()).find(j=>j.key.startsWith('s:')),{done:'saved'});
  assert.deepEqual((await find('丁')).map(x=>x.text).sort(),['丙','丁'].sort(),'存好以后就按过期清掉');
});
test('攒到十二次就清最早的，但里面还有等着存的不清，那一本照样能存好',async()=>{
  const f=fixture(),ids=[];
  for(let i=0;i<12;i++){
    ids.push(randomUUID());await f.finds({find:{id:ids[i],text:'第'+i+'本'}});
    await f.answer((await f.take())[0],{books:[book('w:'+i)],down:[]});
    f.DB.raw.prepare('UPDATE matrix_idempotency SET created_at=? WHERE key=?').run(new Date(Date.now()-(20-i)*60000).toISOString(),'f:'+ids[i]);
  }
  await f.finds({save:{id:ids[0],ref:'w:0'}});
  const rows=await f.finds({find:{id:randomUUID(),text:'又一本'}});
  assert.equal(rows.length,12);
  assert.deepEqual([rows.some(x=>x.id===ids[0]),rows.some(x=>x.id===ids[1])],[true,false],'清的是没人要存的里面最早的');
  const job=(await f.take()).find(j=>j.key==='s:'+ids[0]+':w:0');
  assert.deepEqual(await (await f.answer(job,{done:'saved'})).json(),{done:true});
});
test('上次一本也没找到，再找一次就换掉那条；找到过书的留着',async()=>{
  const f=fixture(),find=()=>f.finds({find:{id:randomUUID(),text:'假书'}});
  await find();
  await f.answer((await f.take())[0],{books:[],down:['drive','wikisource','gutenberg']});
  let rows=await find();
  assert.deepEqual(rows.map(x=>x.waiting),[true]);
  await f.answer((await f.take())[0],{books:[book('w:1')],down:['gutenberg']});
  rows=await find();
  assert.deepEqual(rows.map(x=>x.books.length).sort(),[0,1]);
});
test('缺了几篇：回执里能带篇数，照样送到页面；乱写的不收，旧的写法照收',async()=>{
  const f=fixture(),id=randomUUID();
  await f.finds({find:{id,text:'假书'}});
  await f.answer((await f.take())[0],{books:[book('w:1'),book('w:2'),book('w:3')],down:[]});
  for(const ref of ['w:1','w:2','w:3'])await f.finds({save:{id,ref}});
  const jobs=await f.take();
  for(const reply of [{done:'saved',missing:0},{done:'saved',missing:-1},{done:'saved',missing:1.5},{done:'saved',missing:'2'},{done:'saved',missing:10000},{done:'failed',reason:'busy',missing:2},{done:'saved',names:['卷五']}])
    assert.equal((await f.answer(jobs[0],reply)).status,400,JSON.stringify(reply));
  assert.equal((await f.answer(jobs[0],{done:'saved',missing:2})).status,200);
  assert.equal((await f.answer(jobs[1],{done:'have',missing:1})).status,200);
  assert.equal((await f.answer(jobs[2],{done:'saved'})).status,200);
  const [one]=await f.finds();
  assert.deepEqual(one.books.map(b=>b.save),[{done:'saved',missing:2},{done:'have',missing:1},{done:'saved'}]);
});
