// 全局搜索的接口：和读待办、碎碎念同一道门，只读，翻的行数有上限。全部是合成内容。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {csrfFor} from '../src/security.mjs';
import {countingDb} from './counting-d1.mjs';

async function setup(t) {
  const app=await fixture(t),session=await app.login();
  const owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const base={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
  const gated={...base,LOGIN_REQUIRED:'1'},open={...base,PUBLIC_BUSINESS_MODE:'1'};
  const page={Origin:app.origin,'X-Public-Business':'1',Cookie:session.cookie};
  async function call(body,{headers=page,settings=gated,path='/search',method='POST'}={}) {
    const response=await worker.fetch(new Request(app.origin+'/api/v1'+path,{method,headers:{'Content-Type':'application/json',...headers},
      ...(body===undefined?{}:{body:JSON.stringify(body)})}),settings);
    const text=await response.text();let json=null;try{json=JSON.parse(text);}catch{}
    return {status:response.status,headers:response.headers,data:json?.data,error:json?.error,text};
  }
  const insert=(table,row)=>app.db.prepare(`INSERT INTO ${table}(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`)
    .bind(...Object.values(row)).run();
  const stamps=date=>({created_at:date+'T01:00:00.000Z',updated_at:date+'T01:00:00.000Z',deleted_at:null,version:1});
  const add={
    todo:(text,date,extra={})=>insert('matrix_todos',{user_id:owner,id:randomUUID(),date,text,completed:0,...stamps(date),...extra}),
    future:(text,date,extra={})=>insert('matrix_unscheduled_todos',{user_id:owner,id:randomUUID(),text,completed:0,...stamps(date),...extra}),
    template:(text,date,extra={})=>insert('matrix_todo_templates',{user_id:owner,id:randomUUID(),text,...stamps(date),...extra}),
    note:(text,date,extra={})=>insert('matrix_note_entries',{user_id:owner,id:randomUUID(),category:'life',date,text,change_seq:1,...stamps(date),...extra}),
    legacy:(text,date,extra={},table='matrix_daily_notes')=>insert(table,{user_id:owner,date,text,change_seq:1,...stamps(date),...extra}),
  };
  return {...app,owner,session,gated,open,base,page,call,add,insert};
}
const texts=result=>result.data.items.map(row=>row.text);

test('搜得到待办、备注、未来待办、常用、碎碎念和旧的逐日记录；删掉的、归档的、别人的都不出来',async t=>{
  const {call,add,insert}=await setup(t);
  await add.todo('买青团给奶奶','2026-03-02');
  await add.todo('去菜场','2024-03-05',{note:'顺路带青团',completed:1});
  await add.todo('删掉的青团','2026-03-04',{deleted_at:'2026-03-04T02:00:00.000Z'});
  await add.future('学做青团','2026-01-01');
  await add.future('删掉的未来青团','2026-01-01',{deleted_at:'2026-01-02T02:00:00.000Z'});
  await add.template('每周吃青团','2026-01-01');
  await add.template('归档的青团','2026-01-01',{archived_at:'2026-01-02T02:00:00.000Z'});
  await add.note('今天的青团好吃','2025-04-04');
  await add.note('公司发青团','2025-04-05',{category:'work'});
  await add.note('删掉的青团感想','2025-04-06',{deleted_at:'2025-04-06T02:00:00.000Z'});
  await add.legacy('老记录里的青团','2023-04-04');
  await add.legacy('','2023-04-05',{deleted_at:'2023-04-05T02:00:00.000Z'},'matrix_daily_work_notes');
  const stranger=randomUUID();
  await insert('matrix_users',{id:stranger,username:'stranger',password_hash:'x',created_at:'2026-01-01T00:00:00.000Z'});
  await add.todo('别人的青团','2026-03-02',{user_id:stranger});
  await add.note('别人的青团感想','2026-03-02',{user_id:stranger});

  const found=await call({q:'青团'});
  assert.equal(found.status,200,found.text);
  assert.equal(found.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(found.data.items.map(row=>[row.source,row.text]).sort(),[
    ['future','学做青团'],['legacyLife','老记录里的青团'],['life','今天的青团好吃'],['template','每周吃青团'],
    ['todo','买青团给奶奶'],['todo','去菜场'],['work','公司发青团']]);
  assert.deepEqual(found.data.next,{});
  const byNote=found.data.items.find(row=>row.text==='去菜场');
  assert.equal(byNote.note,'顺路带青团');assert.equal(byNote.completed,true);assert.equal(byNote.date,'2024-03-05');
  assert.equal(found.data.items.find(row=>row.source==='legacyLife').id,'2023-04-04');
  assert.equal(found.data.items.find(row=>row.source==='work').category,'work');
  assert.doesNotMatch(found.text,/删掉|归档|别人|user_id/);
});

test('几个词都要有，英文不分大小写，百分号和下划线只是普通的字',async t=>{
  const {call,add}=await setup(t);
  await add.todo('和小王聊 Cloudflare 账单','2026-03-02');
  await add.todo('和小王吃饭','2026-03-03',{note:'顺便问账单'});
  await add.todo('打折 50% off','2026-03-04');await add.todo('打折 50 元','2026-03-05');
  await add.todo('改 a_b 变量','2026-03-06');await add.todo('改 axb 变量','2026-03-07');
  assert.deepEqual(texts(await call({q:'小王 账单'})),['和小王吃饭','和小王聊 Cloudflare 账单'],'备注里有也算');
  assert.deepEqual(texts(await call({q:' cloudFLARE　小王 '})),['和小王聊 Cloudflare 账单']);
  assert.deepEqual(texts(await call({q:'50%'})),['打折 50% off']);
  assert.deepEqual(texts(await call({q:'a_b'})),['改 a_b 变量']);
  assert.deepEqual(texts(await call({q:"' OR 1=1 --"})),[]);
  // D1 的 LIKE 最多 50 字节，长一点的汉字句子照样要能搜。
  const long='这是一句超过十六个汉字的很长很长的话用来搜索试试';
  await add.note(long,'2025-01-01');
  assert.deepEqual(texts(await call({q:long})),[long]);
});

test('长碎碎念只带回命中前后那一段，想法池的标出来',async t=>{
  const {call,add,insert,owner}=await setup(t);
  const id=randomUUID();
  await add.note('头'.repeat(500)+'找我呀'+'尾'.repeat(2000),'2025-01-01',{id});
  await insert('matrix_note_labels',{user_id:owner,name:'想法池',created_at:'2025-01-01T00:00:00.000Z'});
  await insert('matrix_note_entry_label_overrides',{user_id:owner,entry_id:id,labels_json:'["想法池"]'});
  await add.note('普通的找我呀','2025-01-02');
  const {data}=await call({q:'找我'});
  const [idea]=data.items.filter(row=>row.idea);
  assert.equal(idea.id,id);assert.equal(idea.cut,true);assert.ok(idea.text.includes('找我呀'));assert.ok(idea.text.length<=400);
  assert.equal(data.items.length,2);assert.equal(data.items.find(row=>row.id!==id).idea,undefined);
});

test('翻页：一次 30 条，带着 before 接着要，不重不漏；很久以前的要翻过 2000 条才到',async t=>{
  const app=await setup(t),{call,db,owner,gated}=app;
  await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<2299)
    INSERT INTO matrix_todos(user_id,id,date,text,completed,version,created_at,updated_at)
    SELECT ?,lower(hex(randomblob(16))),date('2026-01-01','-'||(i/4)||' days'),CASE WHEN i%50=0 OR i>=2290 THEN '合成目标 '||i ELSE '别的 '||i END,0,1,
      '2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z' FROM n`).bind(owner).run();
  const seen=new Map();let before,pages=0;
  do {
    const {status,data,text}=await call({q:'目标',...(before?{before}:{})});
    assert.equal(status,200,text);
    assert.ok(data.items.length<=30);
    for(const row of data.items){assert.ok(!seen.has(row.id));seen.set(row.id,row.date);}
    before=data.next.todo?{todo:data.next.todo}:null;
    assert.ok(++pages<10);
  } while(before);
  assert.equal(seen.size,56);
  const dates=[...seen.values()];assert.deepEqual(dates,[...dates].sort().reverse(),'新的在前');
  // 找不到的词也不会把整张表翻完。
  const counted=countingDb(db),miss=await call({q:'根本没有'},{settings:{...gated,DB:counted}});
  assert.equal(miss.data.items.length,0);assert.equal(miss.data.next.todo.length,3,'没翻完要说明还有更早的');
  const reads=counted.entries.filter(row=>/matrix_todos/.test(row.sql));
  assert.equal(reads.length,2);for(const row of reads)assert.ok((row.rows_read??0)<=4100,row.rows_read+' '+row.sql);
  assert.ok(counted.entries.every(row=>!row.write),'搜索不写库');
});

test('没登录、别人的登录、老凭证、跨站都不行；字不能放在地址里',async t=>{
  const app=await setup(t),{call,add,session,base,open,page}=app;
  await add.todo('只给主人看的待办','2026-03-02');
  const secret=/只给主人看/;
  const guest={Origin:app.origin,'X-Public-Business':'1'};
  for(const headers of [guest,{...guest,Cookie:'matrix_session='+randomBytes(32).toString('hex')},{...guest,Authorization:'Bearer hdy_'+'a'.repeat(64)}]) {
    const refused=await call({q:'主人'},{headers});
    assert.equal(refused.status,401,refused.text);assert.doesNotMatch(refused.text,secret);
  }
  // 公开模式和登录都关着：认主人自己的登录，还要有页面的 CSRF 标记。
  const closed={...base,PUBLIC_BUSINESS_MODE:'0'};
  assert.equal((await call({q:'主人'},{headers:guest,settings:closed})).status,401);
  assert.equal((await call({q:'主人'},{headers:{Origin:app.origin,Cookie:session.cookie},settings:closed})).status,403);
  const owned=await call({q:'主人'},{headers:{Origin:app.origin,Cookie:session.cookie,'X-CSRF-Token':session.csrfToken},settings:closed});
  assert.equal(owned.status,200,owned.text);assert.match(owned.text,secret);
  const key=(await app.request('/api/v1/api-keys',{method:'POST',session,
    body:{name:'synthetic-key',account_ids:['toutiao-haoduoyu'],permissions:['read','write']}})).data.token;
  assert.equal((await call({q:'主人'},{headers:{Authorization:'Bearer '+key},settings:closed})).status,403);
  assert.equal((await call({q:'主人'},{headers:{Authorization:'Bearer '+key}})).status,403);
  // 跨站发来的、没有页面标记的不收。
  assert.equal((await call({q:'主人'},{headers:{...page,Origin:'https://elsewhere.example'}})).status,403);
  assert.equal((await call({q:'主人'},{headers:{Origin:app.origin,Cookie:session.cookie}})).status,403);
  // 工作台归属和碎碎念归属对不上时不给。
  assert.equal((await call({q:'主人'},{settings:{...open,DAILY_NOTES_OWNER_ID:randomUUID()},headers:guest})).status,403);
  assert.equal((await call(undefined,{method:'GET'})).status,404);
  assert.equal((await call({q:'主人'},{path:'/search?q=x'})).status,400);
  for(const body of [{},{q:''},{q:'主'},{q:' a '},{q:1},{q:'字'.repeat(61)},{q:'主人',extra:1},{q:'主人',before:{}},{q:'主人',before:{users:['a']}},
    {q:'主人',before:{todo:['2026-01-01']}},{q:'主人',before:{todo:['2026-01-01','x'.repeat(41),'x']}},{q:'主人',before:[]}])
    assert.equal((await call(body)).status,400,JSON.stringify(body));
});

test('助理和后台的钥匙、别的用户登录着，也都搜不到',async t=>{
  const app=await setup(t),{call,add,insert,owner,page,open}=app,secret=/只给主人看/;
  await add.todo('只给主人看的待办','2026-03-02');await add.note('只给主人看的碎碎念','2026-03-02');
  const hash=value=>createHash('sha256').update(value).digest('hex'),created_at=new Date().toISOString();
  for(const kind of ['assistant:'+owner+':0:-','archive','xiaoxiaoyu','server']) {
    const token='hdys_'+randomBytes(32).toString('hex');
    await insert('matrix_api_keys',{id:randomUUID(),name:'synthetic-'+kind.slice(0,8),token_hash:hash(token),account_ids_json:'[]',permissions_json:JSON.stringify(['service:'+kind]),created_at});
    for(const settings of [undefined,open]) {
      const refused=await call({q:'主人'},{headers:{Authorization:'Bearer '+token},...(settings?{settings}:{})});
      assert.equal(refused.status,403,kind+refused.text);assert.doesNotMatch(refused.text,secret);
    }
  }
  const stranger=randomUUID(),cookie=randomBytes(32).toString('hex');
  await insert('matrix_users',{id:stranger,username:'stranger',password_hash:'x',created_at});
  await insert('matrix_sessions',{token_hash:hash(cookie),user_id:stranger,expires_at:new Date(Date.now()+3600000).toISOString()});
  const headers={...page,Cookie:'matrix_session='+cookie,'X-CSRF-Token':csrfFor(cookie)};
  for(const settings of [undefined,{...open,PUBLIC_BUSINESS_MODE:'0'},open]) {
    const refused=await call({q:'主人'},{headers,...(settings?{settings}:{})});
    assert.ok([401,403].includes(refused.status)&&!/CSRF/.test(refused.text),refused.status+refused.text);assert.doesNotMatch(refused.text,secret);
  }
});
