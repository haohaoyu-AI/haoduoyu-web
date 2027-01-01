// 只使用本机合成账号与临时数据库。任何书、生活记录、联网结果均为测试数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {syntheticEnvironment} from '../preview.mjs';
import {handleReadingAPI} from '../gateway.mjs';
import {beijingDay} from '../../src/lib/time.mjs';
import {shelfRows,category,seriesOf} from '../ui/shelf.mjs';
import {illustrated,spoken,pictureHint} from '../ui/illustrations.mjs';
import {referring} from '../ui/point-to.mjs';
import {createMind,selectContext} from '../ui/mind.mjs';
import {studyPreferences} from '../ui/preferences.mjs';
import {legalPreference} from '../preferences.mjs';

const origin='http://127.0.0.1:8797';
const settings={style:'',notes:false,diary:false,learn:false,quiet:false};
const change=(key,value,base='')=>({key,value,base,stamp:randomUUID()});
const memory=(text,book='',kind='我说的')=>({at:Date.now(),book,kind,text});
async function setup(t){
  const test=syntheticEnvironment(origin),{cookie,env}=test;
  t.after(test.close);
  const request=(path,params)=>handleReadingAPI(new Request(origin+'/api/reading/'+path,params),env);
  async function device(token=cookie){
    const {scope,csrf}=await (await request('session',{headers:{cookie:token}})).json();
    assert.ok(scope&&csrf);
    const send=(path,body,headers)=>request(path,{headers:{origin,cookie:token,'X-Reading-Owner':scope,
      'X-CSRF-Token':csrf,'Content-Type':'application/json',...headers},
      ...(body?{method:'PUT',body:JSON.stringify(body)}:{})});
    const save=(...changes)=>send('preferences',{changes});
    const check=async refs=>(await (await send('session',null,{'X-Reading-Memory':JSON.stringify(refs)})).json()).memoryCurrent;
    return {send,save,check};
  }
  return {...await device(),...test,device};
}

test('IS 分卷按数字排序，版本、作者或卷号含混时不合并，手工系列可拆开',()=>{
  const books=['IS完全版 - 卷11','IS - 卷02（完全版）','IS(完全版) 卷12','IS 卷1'].map((title,i)=>({title,author:'甲',id:i}));
  const [a,b,c,d]=books;
  const rows=shelfRows(books,()=>null);
  assert.deepEqual(rows,[{name:'IS（完全版）',books:[b,a,c]},{book:d}]);
  assert.equal(books[0],a);
  assert.equal(shelfRows([a,b,{...c,author:'乙'}],()=>null).length,3);
  assert.equal(shelfRows([a,b,{...b}],()=>null).length,3);
  assert.equal(shelfRows([a,b],book=>book===b?'-':null).length,2);
  assert.equal(shelfRows([a,d],()=> '我的系列').length,1);
  assert.equal(seriesOf({title:'一个人的图书馆'}),null);
  assert.equal(category({manual:'读完',now:{progress:22}}),'读完');
  assert.equal(category({now:{progress:22}}),'在读');
});

test('书架偏好仅本人可见，重复提交安全，旧版本和错误格式不能覆盖已有数据',async t=>{
  const {save,send,createOther}=await setup(t);
  const a=change('state:local-first','在读'),b=change('series:local-first','四季');
  assert.equal((await send('preferences',{changes:[a]},{'X-CSRF-Token':''})).status,403);
  assert.equal((await send('preferences',null,{'X-Reading-Owner':''})).status,403);
  assert.equal((await save(a,b)).status,200);
  const replay=await save(a,b);
  assert.equal(replay.status,200);
  assert.match(replay.headers.get('cache-control'),/no-store/);
  assert.equal((await replay.json()).items.length,2);
  const conflict=await save(change('state:local-second','读完'),change(a.key,'未读'));
  assert.equal(conflict.status,409);
  assert.equal((await (await send('preferences')).json()).items.length,2,'同批发生冲突时不写半批');
  const updated=change(a.key,'读完',a.stamp);
  assert.equal((await save(updated)).status,200);
  assert.equal((await save(a)).status,409);
  assert.equal((await save(change(a.key,null,updated.stamp))).status,200);
  assert.equal((await save(updated)).status,409,'清空后旧设备也不能写回');
  assert.equal((await save(change('other:local-id','读完'))).status,400);
  assert.equal((await save(change('state:local-id','随便'))).status,400);
  assert.equal((await save(a,a)).status,400);
  assert.equal((await save(change('memory:too-short',{text:'内容'}))).status,400);
  assert.equal(legalPreference('series:lib-a','a\nb'),false);
  const token=randomBytes(32).toString('hex');
  createOther(token);
  assert.equal((await send('preferences',null,{cookie:'matrix_session='+token})).status,401);
});

test('断网时分开保存，重连后合并不同项目，同一项冲突让本人选择',async t=>{
  const {send}=await setup(t);
  const client=async()=>{
    let saved,offline=false;
    const store={get:async()=>structuredClone(saved),swap:async(table,key,fn)=>{saved=structuredClone(fn(structuredClone(saved)));}};
    const remote=async(name,p={})=>{
      if(offline)throw Error();
      const response=await send(name,p.body&&JSON.parse(p.body));
      assert.ok(response.ok||response.status===409);
      return response.json();
    };
    const model=studyPreferences({store,remote,changed:()=>{},notify:()=>{},signal:new AbortController().signal});
    await model.init();
    await model.refresh();
    return {...model,offline:flag=>{offline=flag;}};
  };
  const a=await client(),b=await client(),key='state:lib-test';
  a.offline(true);
  await a.save([[key,'未读'],['series:lib-test','古典']]);
  await a.refresh();
  await b.save([[key,'读完']]);await b.refresh();
  a.offline(false);await a.refresh();
  assert.equal(a.conflicts().length,1);
  assert.equal(a.get(key),'读完');
  assert.equal(a.get('series:lib-test'),'古典');
  await a.save([[key,'未读']],a.conflicts()[0].stamp);await a.refresh();await b.refresh();
  assert.equal(a.conflicts().length,0);
  assert.equal(b.get(key),'未读');
  assert.equal(b.get('series:lib-test'),'古典');
});

test('停用或忘记以后，其他设备不能继续使用旧版本',async t=>{
  const {save,check}=await setup(t);
  const memo=change('memory:'+randomUUID(),memory('喜欢用白话解释'));
  await save(memo);
  const refs=[['tutor',''],[memo.key,memo.stamp]];
  assert.equal(await check(refs),true);
  assert.equal(await check([['tutor',''],['state:local-x',memo.stamp]]),false);
  const off=change('tutor',{...settings,quiet:true});
  await save(off);
  assert.equal(await check(refs),false);
  await save(change(memo.key,null,memo.stamp));
  assert.equal(await check([['tutor',off.stamp],refs[1]]),false);
  assert.equal(await check([refs[1]]),false);
});

test('近况需要分别授权，排除过期、已删、别人的记录和不在日记页面公开的内容',async t=>{
  const {env,save,send}=await setup(t),db=env.DB.raw,owner=env.DAILY_NOTES_OWNER_ID;
  assert.equal((await send('nearby')).status,404);
  Object.assign(env,{MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,DIARY_PAGE:'1',RECORDING_LIBRARY:'1',
    DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:'synthetic-only-'.repeat(3)});
  db.exec('CREATE TABLE matrix_note_entries(user_id,date,text,category,deleted_at,created_at);'+
    'CREATE TABLE matrix_drive_archive(id,kind,source,date,weekday,title,score,body,category,duration_ms,transcript,organized,drive_path,audio_json,visibility,fingerprint)');
  db.prepare("INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,'auth.bootstrap',?,'{}',?)")
    .run(randomUUID(),'user:'+owner,owner,new Date().toISOString());
  const day=beijingDay(Date.now()),old=beijingDay(Date.now()-8*86400000);
  const insert=db.prepare('INSERT INTO matrix_note_entries VALUES(?,?,?,?,?,?)');
  insert.run(owner,day,'我最近在读一本好书。第二句不引用。','life',null,1);
  insert.run(owner,old,'这是很久以前的内容。','work',null,1);
  insert.run(owner,day,'我删掉了这条记录。','work',1,1);
  insert.run('another',day,'另一个人的碎碎念。','life',null,1);
  const diary=db.prepare("INSERT INTO matrix_drive_archive(id,kind,date,body,visibility,drive_path) VALUES(?,'diary',?,?,?,?)");
  diary.run('a',day,'我今天去植物园画花。','public','/日记/一');
  diary.run('b',day,'我不想公开这句话。','hidden','/日记/二');
  diary.run('c',day,'这里是个人反思。','public','/反思/三');
  const notes=change('tutor',{...settings,notes:true});
  assert.equal((await save(notes)).status,200);
  const one=await (await send('nearby')).json();
  assert.deepEqual(one.entries,[{date:day,source:'碎碎念',text:'我最近在读一本好书。'}]);
  const both=change('tutor',{...settings,notes:true,diary:true},notes.stamp);
  assert.equal((await save(both)).status,200);
  const two=await (await send('nearby')).json();
  assert.deepEqual(two.down,[]);
  assert.deepEqual(two.entries,[...one.entries,{date:day,source:'日记',text:'我今天去植物园画花。'}]);
  env.MEMOS_OWNER_ID='other';
  assert.deepEqual((await (await send('nearby')).json()).entries,one.entries);
  await save(change('tutor',null,both.stamp));
  assert.equal((await send('nearby')).status,404);
});

test('只取相关记忆和少量近况，普通查词不带生活记录，暂停时完全不引用',()=>{
  const a={settings:{...settings,style:'直截了当',notes:true},question:'他为什么种花？',quote:'黄州的花园',book:'lib-a',
    memories:[memory('只在别的书里','lib-b'),...Array.from({length:12},(_,i)=>memory('阅读偏好'+i+'书'.repeat(180),'','阅读偏好'))],
    recent:[...Array.from({length:20},(_,i)=>({date:'2026-12-25',source:'碎碎念',text:'植物园'+i+'山'.repeat(130)})),{date:'2026-12-25',source:'日记',text:'未授权'}]};
  assert.doesNotMatch(selectContext(a),/植物园|日记/);
  const text=selectContext({...a,question:'结合我最近的日子讲讲'});
  assert.doesNotMatch(text,/未授权|只在别的书里/);
  assert.equal(text.match(/碎碎念/gu).length,2);
  assert.equal(text.match(/阅读偏好 ·/gu).length,3);
  assert.ok(text.length<=900);
  assert.equal(selectContext({...a,settings:{...a.settings,quiet:true}}),'');
  const relate={...a,settings:{...a.settings,relate:true},recent:[{source:'碎碎念',date:'2026-12-26',text:'我在植物园写生。'}]};
  assert.doesNotMatch(selectContext(relate),/植物园/);
  assert.match(selectContext({...relate,quote:'他在植物园写生。'}),/植物园/);
});

test('明说的风格可直接记住，只有同意后才累积可见的偏好计数',async()=>{
  const values=new Map(),updates=[],ui={signal:new AbortController().signal,notify:()=>{}};
  const prefs={get:key=>values.get(key),all:prefix=>[...values].filter(([k])=>k.startsWith(prefix)).map(([key,value])=>({key,value})),
    stamp:()=> 'revision-1',save:async rows=>{for(const [key,v] of rows)values.set(key,v);}};
  const store={swap:async(t,k,f)=>{updates.push(f(updates.at(-1)));}};
  const create=()=>createMind({ui,preferences:prefs,store});
  const tutor=create();
  assert.equal(tutor.command('记住了吗？','lib-this'),undefined);
  await tutor.command('记住，我喜欢先听白话解释','lib-this');
  const fields=tutor.enrich({quote:'内容',question:'他是谁？'},{bookId:'lib-this'},'follow','他是谁？');
  assert.equal(fields.personal,true);
  assert.match(fields.fields.quote,/我喜欢先听白话解释/);
  assert.equal(fields.consent.versions.length,2);
  // 问到自己的事才许东京参考「认识主人」，而且不留本机；平常问书、开了安静模式都不带。
  const mine=create().enrich({quote:'内容',question:'这和我最近的工作有什么关系'},{bookId:'lib-that'},'follow','这和我最近的工作有什么关系');
  assert.match(mine.fields.question,/（可参考「认识主人」）/);assert.equal(mine.personal,true);
  assert.doesNotMatch(fields.fields.question,/认识主人/);
  await tutor.learn('说短一点');
  assert.equal(updates.length,0);
  values.set('tutor',{...settings,learn:true});
  for(let i=0;i<3;i++)await create().learn('说短一点');
  assert.equal(prefs.all('memory:').length,2);
  assert.doesNotMatch(JSON.stringify(updates),/说短一点/);
});

test('公开书目查询仅向指定网站发送检索词，不转发账号或其他正文',async t=>{
  const {send}=await setup(t),requests=[];
  const old=globalThis.fetch;
  t.after(()=>{globalThis.fetch=old;});
  globalThis.fetch=async(url,opts)=>{
    requests.push(new Request(url,opts));
    if(url.hostname==='openlibrary.org')return Response.json({docs:[{title:'甲书',key:'/works/OL123W',author_name:['甲']},{title:'错误',key:'other'}]});
    return Response.json({query:{search:[{pageid:9,title:'甲书'}]}});
  };
  assert.equal((await send('catalog',{q:'x',other:'不能转发'})).status,400);
  assert.equal(requests.length,0);
  const result=await (await send('catalog',{q:'甲书'})).json();
  assert.equal(result.books.length,2);
  assert.deepEqual(result.down,[]);
  assert.deepEqual(requests.map(r=>new URL(r.url).hostname),['zh.wikisource.org','openlibrary.org']);
  for(const request of requests)assert.equal(request.headers.get('cookie'),null);
});

test('直接提问识别指代，人物、关系、事件和白话有纯文字回退',()=>{
  assert.ok(referring('这段话是什么意思'));
  assert.ok(!referring('苏轼是谁？'));
  assert.match(pictureHint('follow','苏轼是谁'),/人物/);
  const text='先说大意。\n人物｜甲｜诗人｜写信的人\n关系｜甲｜朋友｜乙\n事件｜昨日｜来信｜收到信\n文白｜来信｜寄信过来';
  const a=illustrated(text);
  assert.deepEqual(a.rows.map(r=>r.type),['人物','关系','事件','文白']);
  assert.equal(a.text,'先说大意。');
  assert.match(a.plain,/写信的人/);
  assert.equal(spoken(text),'先说大意。');
  assert.equal(illustrated('人物｜甲｜漏了字段').rows.length,0);
  assert.equal(illustrated('图片｜无效｜文件｜链接').rows.length,0);
});

test('明确拒绝时，书房不注入手工偏好和近况，也不给东京检索许可',()=>{
  const values={...settings,style:'合成风格',notes:true,diary:true,relate:true,archive:true};
  const prefs={get:()=>values,all:()=>[{key:'memory:synthetic',value:memory('合成偏好','','阅读偏好')}],stamp:()=> 'revision-1'};
  const tutor=createMind({ui:{signal:new AbortController().signal},preferences:prefs});
  for(const label of ['不要参考我的日记','别查我的碎碎念','只看原文']){
    const result=tutor.enrich({quote:'摘录',question:label},{bookId:'lib-a'},'follow',label);
    assert.equal(result.personal,false);assert.equal(result.fields.quote,'摘录');
    assert.doesNotMatch(result.fields.question,/可参考/);
  }
});

test('陪读偏好沿用本人权限，按书和通用独立更新，另一端改过后旧撤销被拒绝',async t=>{
  const {save,send,device,createOther}=await setup(t),second=await device();
  const global=change('guide-frequency:all','减少'),book=change('guide-song:lib-1','增加');
  assert.equal((await send('preferences',{changes:[global]},{'X-CSRF-Token':''})).status,403);
  assert.equal((await save(global,book)).status,200);
  const snapshot=async()=>Object.fromEntries((await (await second.send('preferences')).json()).items.map(row=>[row.key,row.value]));
  assert.deepEqual(await snapshot(),{[global.key]:'减少',[book.key]:'增加'});
  const next=change(book.key,'按需',book.stamp);
  assert.equal((await second.save(next)).status,200);
  assert.equal((await save(change(book.key,null,book.stamp))).status,409);
  assert.equal((await save(change('guide-song:all','忽略规则'))).status,400);
  assert.equal((await save(change('guide-unknown:all','增加'))).status,400);
  assert.deepEqual(await snapshot(),{[global.key]:'减少',[book.key]:'按需'});
  const token=randomBytes(32).toString('hex');
  createOther(token);
  assert.equal((await send('preferences',null,{cookie:'matrix_session='+token})).status,401);
  assert.equal((await save(change(book.key,null,next.stamp))).status,200);
  assert.deepEqual(await snapshot(),{[global.key]:'减少',[book.key]:null});
});
