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
  f.DB.raw.prepare("UPDATE matrix_idempotency SET created_at='2026-01-01T00:00:00.000Z'").run();
  assert.deepEqual((await f.finds({find:{id:randomUUID(),text:'新的'}})).map(x=>x.text),['新的']);
});
