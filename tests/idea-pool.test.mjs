import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,ORIGIN} from './harness.mjs';
import worker from '../dist/server/index.js';
import {ideaStatus,ideaPriority} from '../src/idea-pool.mjs';
import {beijingDay} from '../src/lib/time.mjs';
const today=beijingDay(Date.now());

async function site(t, {publicMode=false}={}) {
  const app=await fixture(t),session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:ORIGIN,DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,...(publicMode?{PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'}:{})};
  async function call(path,method='GET',body,{labels=false,cookie=true,extraHeaders={},settings=env}={}) {
    const headers={Origin:ORIGIN,...extraHeaders,...(cookie?{Cookie:session.cookie,'X-CSRF-Token':session.csrfToken}:{}),...(labels?{'X-Note-Labels-Version':'3'}:{})};
    if(body!==undefined)headers['Content-Type']='application/json';
    const response=await worker.fetch(new Request(ORIGIN+'/api/v1'+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),settings);
    const text=await response.text();let json;try{json=JSON.parse(text);}catch{}
    return {status:response.status,data:json?.data,text};
  }
  const note=async(text,labels,date=today)=>{
    const id=randomUUID(),saved=await call('/note-entries/'+id,'PUT',{category:'life',date,text,labels,version:0,save_id:randomUUID()},{labels:true});
    assert.ok([200,201].includes(saved.status),saved.text);
    return id;
  };
  for(const name of ['想法池','生活'])await call('/note-entries/labels','POST',{name},{labels:true});
  return {call,note,app,env};
}

test('想法池 lists every labelled 碎碎念 across days with status and priority, newest first', async t => {
  const {call,note}=await site(t);
  const older=await note('想法 ⑧：语音大按钮\n状态：想法池，等 App 落地\n优先级：⭐⭐⭐',['想法池']);
  const newer=await note('桌面挂件\n优先级：⭐⭐',['想法池','生活']);
  await note('中午吃了面',['生活']);
  const listed=await call('/ideas');
  assert.equal(listed.status,200,listed.text);
  assert.deepEqual(listed.data.items.map(item=>item.id),[newer,older]);
  const [a,b]=listed.data.items;
  assert.equal(a.status,'idea');assert.equal(a.label,'想法');assert.equal(a.priority,2);assert.deepEqual(a.todos,[]);
  assert.equal(b.label,'想法池，等 App 落地');assert.equal(b.priority,3);assert.equal(b.date,today);
  assert.equal(listed.data.total,2);assert.equal(listed.data.truncated,false);
  // Owner only: no session, no list.
  assert.equal((await call('/ideas','GET',undefined,{cookie:false})).status,401);
  assert.equal((await call('/ideas?x=1')).status,400);
});

test('转成待办 links a to-do; the idea lands once every linked to-do is done', async t => {
  const {call,note}=await site(t);
  const idea=await note('整理微信聊天记录\n状态：想法池',['想法池']);
  const future=(await call('/unscheduled-todos','POST',{id:randomUUID(),text:'导出微信聊天记录'})).data;
  const linked=await call(`/ideas/${idea}/todos`,'POST',{todo_id:future.id});
  assert.equal(linked.status,201,linked.text);
  assert.equal(linked.data.status,'todo');assert.equal(linked.data.label,'已转待办');
  assert.deepEqual(linked.data.todos.map(todo=>[todo.id,todo.kind,todo.completed]),[[future.id,'future',false]]);
  // Linking again is a replay, not a second link.
  assert.equal((await call(`/ideas/${idea}/todos`,'POST',{todo_id:future.id})).data.todos.length,1);
  const dated=(await call('/todos','POST',{id:randomUUID(),date:'2026-11-23',text:'备份到硬盘'})).data;
  await call(`/ideas/${idea}/todos`,'POST',{todo_id:dated.id});
  const done=(await call(`/todos/${dated.id}`,'PATCH',{completed:true,version:dated.version})).data;
  assert.equal((await call('/ideas')).data.items[0].status,'todo');
  await call(`/unscheduled-todos/${future.id}`,'PATCH',{completed:true,version:future.version});
  const landed=(await call('/ideas')).data.items[0];
  assert.equal(landed.status,'landed');assert.equal(landed.label,'已落地');assert.ok(landed.landed_at>=done.updated_at);
  // The idea itself is untouched: same text, same version.
  const raw=(await call('/note-entries/'+idea,'GET',undefined,{labels:true})).data;
  assert.equal(raw.version,1);assert.match(raw.text,/状态：想法池/);
});

test('linking checks the idea, the to-do and the input', async t => {
  const {call,note}=await site(t);
  const idea=await note('一个想法',['想法池']),plain=await note('不是想法',['生活']);
  const todo=(await call('/unscheduled-todos','POST',{id:randomUUID(),text:'做'})).data;
  assert.equal((await call(`/ideas/${plain}/todos`,'POST',{todo_id:todo.id})).status,404);
  assert.equal((await call(`/ideas/${idea}/todos`,'POST',{todo_id:randomUUID()})).status,404);
  assert.equal((await call(`/ideas/${idea}/todos`,'POST',{todo_id:todo.id,extra:1})).status,400);
  assert.equal((await call(`/ideas/${idea}/todos`,'POST',{})).status,400);
  assert.equal((await call(`/ideas/not-a-uuid/todos`,'POST',{todo_id:todo.id})).status,404);
});

test('desktop idea links require the same workspace and a stable pair; retries disclose only the submitted pair',async t=>{
  const {call,note,app,env}=await site(t,{publicMode:true});
  const idea=await note('Synthetic idea',['想法池']),plain=await note('Synthetic ordinary note',['生活']);
  const todo=randomUUID(),future=randomUUID();
  await call('/todos','POST',{id:todo,date:today,text:'Synthetic task'});
  await call('/unscheduled-todos','POST',{id:future,text:'Synthetic future task'});
  const scopePath='/workbench-snapshot/scope';
  const scope=(await call(scopePath,'GET',undefined,{cookie:false})).data;
  assert.equal(scope.idea_todo_link_guard,'desktop-idea-todo-link-v1');
  const index=(await call('/workbench-snapshot?window=recent&version=2','GET',undefined,{cookie:false})).data.index;
  assert.equal(index.idea_todo_link_guard,scope.idea_todo_link_guard);
  const ordinary='/ideas/'+idea+'/todos',path='/desktop-sync/v1'+ordinary;
  const headers={'X-Public-Business':'1','X-Expected-Workspace-Scope':scope.scope_id,'Idempotency-Key':idea+':'+todo};
  const post=(path,id,extra={},settings=env)=>call(path,'POST',{todo_id:id},{cookie:false,extraHeaders:{...headers,...extra},settings});
  assert.equal((await post(ordinary,todo)).status,401);
  assert.equal((await post(path,todo,{'X-Expected-Workspace-Scope':''})).status,412);
  assert.equal((await post(path,todo,{'Idempotency-Key':''})).status,400);
  assert.equal((await post(path,todo,{Origin:'https://other.invalid'})).status,403);
  assert.equal((await post(path,todo,{'X-Public-Business':'0'})).status,403);
  assert.equal((await post(path,todo,{Authorization:'Bearer synthetic'})).status,403);
  assert.equal((await post('/desktop-sync/v1/ideas/'+plain+'/todos',todo,{'Idempotency-Key':plain+':'+todo})).status,404);
  const other=randomUUID();
  await app.db.prepare('INSERT INTO matrix_users(id,username,password_hash,created_at) SELECT ?,?,password_hash,created_at FROM matrix_users LIMIT 1')
    .bind(other,'synthetic-'+other).run();
  const foreignTodo=randomUUID();
  await app.db.prepare('INSERT INTO matrix_todos(user_id,id,date,text,completed,version,created_at,updated_at) SELECT ?,?,date,text,completed,version,created_at,updated_at FROM matrix_todos WHERE id=?')
    .bind(other,foreignTodo,todo).run();
  assert.equal((await post(path,foreignTodo,{'Idempotency-Key':idea+':'+foreignTodo})).status,404);
  const otherEnv={...env,PUBLIC_BUSINESS_USER_ID:other};
  assert.equal((await post(path,todo,{},otherEnv)).status,412);
  const otherScope=(await call(scopePath,'GET',undefined,{cookie:false,settings:otherEnv})).data;
  assert.equal(otherScope.idea_todo_link_guard,undefined);
  assert.equal((await post(path,todo,{'X-Expected-Workspace-Scope':otherScope.scope_id},otherEnv)).status,403);
  const pair={idea_id:idea,todo_id:todo,linked:true};
  const saved=await post(path,todo);
  assert.equal(saved.status,201,saved.text);assert.deepEqual(saved.data,pair);
  const replay=await post(path,todo);
  assert.equal(replay.status,200);assert.deepEqual(replay.data,pair);
  assert.equal((await post(path,future,{'Idempotency-Key':idea+':'+future})).status,201);
  assert.equal((await app.db.prepare("SELECT COUNT(*) AS n FROM matrix_audit WHERE action='idea.todo' AND entity_id=?").bind(idea).first()).n,2);
  assert.deepEqual((await call('/ideas','GET',undefined,{cookie:false})).data.items[0].todos,[]);
  assert.deepEqual((await call('/ideas')).data.items[0].todos.map(row=>row.id).sort(),[todo,future].sort());
  assert.equal((await call('/ideas/todo-text','POST',{text:'Synthetic'},{cookie:false,extraHeaders:headers})).status,401);
  assert.equal((await post('/desktop-sync/v1/ideas/todo-text',todo)).status,404);
});

test('status and priority come from the idea text unless linked to-dos decide', () => {
  assert.deepEqual(ideaStatus('a\n状态：搁置',[]),{status:'idea',label:'搁置',landed_at:null});
  assert.equal(ideaStatus('a',[{completed:true,deleted:true,updated_at:'x'}]).status,'idea');
  assert.equal(ideaStatus('a',[{completed:true,deleted:false,updated_at:'2026-11-20T00:00:00.000Z'},{completed:false,deleted:true}]).status,'landed');
  assert.deepEqual(ideaStatus('✅ 已落地 11/19\n状态：✅ 已落地（11/19 上线）',[],'2026-11-19T12:54:41.965Z'),
    {status:'landed',label:'已落地',landed_at:'2026-11-19T12:54:41.965Z'});
  assert.equal(ideaStatus('状态：快要已落地了',[]).status,'landed');
  assert.equal(ideaStatus('✅ 第一行不算\n状态：想法池',[]).status,'idea');
  assert.equal(ideaStatus('状态：✅',[{completed:false,deleted:false}]).status,'todo');
  for(const line of ['不做了（11/29 没必要）','放弃','已放弃','❌ 不需要'])assert.deepEqual(ideaStatus('a\n状态：'+line,[{completed:false,deleted:false}]),{status:'dropped',label:'不做了',landed_at:null});
  assert.equal(ideaStatus('a\n状态：先不做了，下周再说',[]).status,'idea');
  assert.deepEqual(ideaPriority('优先级：⭐⭐'),{priority:2,priority_label:'⭐⭐'});
  assert.deepEqual(ideaPriority('无'),{priority:null,priority_label:null});
});

test('the page names an idea by its first real line, skipping a ✅ stamp', async () => {
  const {ideaTitle,todoTextFor}=await import('../web/pages/ideas.mjs');
  assert.equal(ideaTitle('✅ 已落地 11/19\n想法 ①：AI 读碎碎念\n状态：✅'),'想法 ①：AI 读碎碎念');
  assert.equal(ideaTitle('\n桌面挂件\n优先级：⭐⭐'),'桌面挂件');
  assert.equal(ideaTitle('✅ 只有这一行'),'✅ 只有这一行');
  assert.equal(todoTextFor('想法 ⑧：App 语音大按钮'),'App 语音大按钮');
});

test('转成待办 asks for a one-line version only with a valid idea, from the owner', async t => {
  const {call}=await site(t);
  assert.equal((await call('/ideas/todo-text','POST',{})).status,400);
  assert.equal((await call('/ideas/todo-text','POST',{text:'  '})).status,400);
  assert.equal((await call('/ideas/todo-text','POST',{text:'想法',extra:1})).status,400);
  assert.equal((await call('/ideas/todo-text','POST',{text:'想法'},{cookie:false})).status,401);
  // With no AI reachable the page keeps the first line; the call itself must not pretend success.
  const reply=await call('/ideas/todo-text','POST',{text:'想法 ⑨：桌面挂件，一个置顶的小窗口'});
  assert.ok(reply.status!==200||reply.data.needs_model===false||typeof reply.data.todo==='string',reply.text);
});

test('the page has three tabs: open ideas by default, then 已落地 and 不做了', async () => {
  const {renderIdeas}=await import('../web/pages/ideas.mjs');
  const item=(id,status)=>({id,status,label:status==='landed'?'已落地':'想法',text:id,date:'2026-11-20',created_at:'2026-11-20T00:00:00Z',todos:[],category:'life'});
  const items=[item('丁','dropped'),item('甲','landed'),item('乙','idea'),item('丙','todo')];
  const ids=filter=>[...renderIdeas({items,total:4,truncated:false,filter,open:new Set(),loaded:true,error:''}).matchAll(/data-idea="([^"]+)"/g)].map(match=>match[1]);
  assert.deepEqual(ids('open'),['乙','丙']);assert.deepEqual(ids('all'),['乙','丙']);
  assert.deepEqual(ids('landed'),['甲']);assert.deepEqual(ids('dropped'),['丁']);
  const html=renderIdeas({items,total:4,truncated:false,filter:'dropped',open:new Set(),loaded:true,error:''});
  // No stars, emoji marks or status pills on the cards; 不做了 has no 转成待办.
  assert.doesNotMatch(html,/⭐|✅|⊘|idea-status/);
  assert.doesNotMatch(html,/data-action="idea-todo"/);
});

test('the card title drops the 「想法 ⑪：」 number; the ⋯ menu holds the status actions', async () => {
  const {renderIdeas,ideaMenu}=await import('../web/pages/ideas.mjs');
  const item={id:'a',status:'idea',label:'等 App 做好再说',text:'想法 ⑪：配方编号\n正文\n状态：等 App 做好再说\n优先级：⭐⭐',date:'2026-11-25',created_at:'2026-11-25T00:00:00Z',todos:[],category:'life'};
  const html=renderIdeas({items:[item],total:1,truncated:false,filter:'open',open:new Set(),loaded:true,error:''});
  assert.match(html,/<span class="idea-title-text">配方编号<\/span>/);
  assert.match(html,/class="idea-note">等 App 做好再说</);
  assert.match(html,/data-action="idea-todo"/);assert.match(html,/data-action="idea-more"/);
  assert.doesNotMatch(html,/data-action="idea-mark"/);
  assert.match(ideaMenu(item),/data-to="landed"/);assert.match(ideaMenu(item),/data-to="dropped"/);assert.match(ideaMenu(item),/在碎碎念里看/);
});

test('public mode allows reading only tagged ideas, never linked task text or edits', async t=>{
  const {call,note}=await site(t,{publicMode:true});
  const id=await note('一条公开想法',['想法池']);
  await note('不在池里的笔记',['生活']);
  const todo=(await call('/unscheduled-todos','POST',{id:randomUUID(),text:'不由想法池公开的待办'})).data;
  assert.equal((await call('/ideas/'+id+'/todos','POST',{todo_id:todo.id})).status,201);
  const anon={cookie:false}, list=await call('/ideas','GET',undefined,anon);
  assert.equal(list.status,200,list.text);
  assert.equal(list.data.readOnly,true);
  assert.deepEqual(list.data.items.map(item=>item.id),[id]);
  assert.equal(list.data.items[0].status,'todo');
  assert.deepEqual(list.data.items[0].todos,[]);
  assert.equal(list.data.items[0].category,undefined);
  assert.equal(list.data.items[0].version,undefined);
  assert.doesNotMatch(list.text,/不在池里的笔记|不由想法池公开的待办/);
  assert.equal((await call('/ideas/'+id+'/todos','POST',{todo_id:todo.id},anon)).status,401);
  assert.equal((await call('/ideas')).data.items[0].todos[0].id,todo.id);
});

test('one tap rewrites only the idea\'s 状态 line, and 撤回 puts it back to a plain idea', async () => {
  const {markedIdeaText}=await import('../web/pages/ideas.mjs');
  const idea='想法 ⑥：提醒\n比如这样。\n状态：想法池\n优先级：⭐';
  assert.equal(markedIdeaText(idea,'dropped','2026-11-29'),'想法 ⑥：提醒\n比如这样。\n状态：不做了（11/29）\n优先级：⭐');
  assert.equal(markedIdeaText(idea,'landed','2026-12-03'),'想法 ⑥：提醒\n比如这样。\n状态：✅ 已落地（12/3）\n优先级：⭐');
  assert.equal(markedIdeaText('✅ 已落地 11/19\n想法 ①：读\n状态：✅ 已落地（11/19）\n优先级：⭐⭐⭐','idea','2026-11-29'),'想法 ①：读\n状态：想法池\n优先级：⭐⭐⭐');
  // No 状态 line yet: added above 优先级, or at the end.
  assert.equal(markedIdeaText('一个想法\n优先级：⭐','dropped','2026-11-29'),'一个想法\n状态：不做了（11/29）\n优先级：⭐');
  assert.equal(markedIdeaText('随手一句  ','landed','2026-11-29'),'随手一句\n状态：✅ 已落地（11/29）');
  const {ideaStatus}=await import('../src/idea-pool.mjs');
  assert.equal(ideaStatus(markedIdeaText(idea,'dropped','2026-11-29'),[]).status,'dropped');
  assert.equal(ideaStatus(markedIdeaText(idea,'landed','2026-11-29'),[]).status,'landed');
});

test('the open site keeps the ⋯ status menu but not 转成待办', async () => {
  const {renderIdeas,ideaMenu}=await import('../web/pages/ideas.mjs');
  const item=(id,status,extra={})=>({id,status,label:'想法',text:id,date:'2026-11-20',created_at:'2026-11-20T00:00:00Z',todos:[],...extra});
  const html=renderIdeas({items:[item('甲','idea')],total:1,truncated:false,filter:'open',open:new Set(),loaded:true,readOnly:true,error:''});
  assert.doesNotMatch(html,/data-action="idea-todo"/);assert.match(html,/data-action="idea-more"/);
  assert.match(ideaMenu(item('乙','dropped')),/data-to="idea"[^>]*>撤回/);
  assert.doesNotMatch(ideaMenu(item('丙','landed',{has_todos:true})),/data-action="idea-mark"/);
  // One date per card: a landed idea shows only its landing day.
  const landed=renderIdeas({items:[item('丁','landed',{landed_at:'2026-11-29T06:00:00Z'})],total:1,truncated:false,filter:'landed',open:new Set(),loaded:true,error:''});
  assert.equal([...landed.matchAll(/<time /g)].length,1);assert.match(landed,/>11月29日<\/time>/);
});
