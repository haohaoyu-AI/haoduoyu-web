import {privateDiary} from './private-diary.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture} from './harness.mjs';
import {roots} from '../shared/drive-archive.mjs';
import {exportBackup} from '../src/backup.mjs';

const origin='https://synthetic.invalid';
const hash=text=>createHash('sha256').update(text).digest('hex');
const item=(id,date,title,body,previous=null)=>({id,kind:'diary',source:'obsidian',date,weekday:null,title,score:5,body,
  drive_path:roots.obsidian+'/2021年5月1日 六 '+id+'.md',audio:[],fingerprint:hash(id+title+body),previous});

async function site(t) {
  const {db}=await fixture(t),token=randomBytes(32).toString('hex');
  const diary=await privateDiary(db);
  const env={...diary.bindings,DB:db,SITE_ORIGIN:origin,DRIVE_ARCHIVE_PRIVATE_READ:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token};
  const send=(path,init)=>worker.fetch(diary.request(origin+'/api/v1/drive-archive/'+path,init),env);
  const get=async path=>(await (await send(path)).json()).data;
  const post=async body=>{
    const response=await send('sync',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',
      'X-Archive-Audio-Version':'2'},body:JSON.stringify(body)});
    assert.equal(response.status,200,await response.clone().text());
    return response.json();
  };
  return {db,env,send,get,post};
}
const ids=rows=>rows.map(row=>row[0]).sort();

test('日记目录：没变只回一句，变了只给那几篇，撤下的列进 removed',async t=>{
  const {db,get,post}=await site(t);
  await post({items:[item('a','2021-05-01','甲','第一篇'),item('b','2021-05-02','乙','第二篇'),item('c',null,'丙','第三篇')]});
  const first=await get('diaries/catalog');
  assert.deepEqual(ids(first.items),['a','b','c']);
  const [id,date,title,score,mark]=first.items.find(row=>row[0]==='a');
  assert.deepEqual([id,date,title,score,mark],['a','2021-05-01','甲',5,hash('a甲第一篇').slice(0,16)]);
  assert.doesNotMatch(JSON.stringify(first),/第一篇/,'目录不带正文');
  const ask=version=>get('diaries/catalog?version='+encodeURIComponent(version));
  assert.deepEqual(await ask(first.version),{version:first.version,unchanged:true});

  await post({items:[item('a','2021-05-01','甲改','第一篇改',hash('a甲第一篇')),item('d','2021-05-04','丁','第四篇')]});
  const second=await ask(first.version);
  assert.deepEqual([ids(second.changed),second.removed],[['a','d'],[]]);
  assert.equal(second.items,undefined);
  await post({action:'withdraw',id:'b'});
  const third=await ask(second.version);
  assert.deepEqual([third.changed,third.removed],[[],['b']]);
  const both=await ask(first.version);
  assert.deepEqual([ids(both.changed),both.removed,both.version],[['a','d'],['b'],third.version],'隔了两次也能一次补齐');
  assert.deepEqual(ids((await ask('unknown.version.')).items),['a','c','d'],'认不出的版本整份给');

  // 同样的内容再同步一次没有写入，版本不动。
  await post({items:[item('d','2021-05-04','丁','第四篇',hash('d丁第四篇'))]});
  assert.equal((await ask(third.version)).unchanged,true);
  // 整批撤下是直接改库，不经过同步口，照样要看得出来。
  await db.prepare("UPDATE matrix_drive_archive SET visibility='hidden'").run();
  const gone=await ask(third.version);
  assert.deepEqual(gone.items,[]);
});

test('按编号取正文：撤下的不给，编号不对、太多、重复都拒绝',async t=>{
  const {get,post,send}=await site(t);
  await post({items:[item('a','2021-05-01','甲','第一篇'),item('b','2021-05-02','乙','第二篇')]});
  await post({action:'withdraw',id:'b'});
  const {items}=await get('diaries/texts?ids=a,b,none');
  assert.deepEqual(items,[{id:'a',mark:hash('a甲第一篇').slice(0,16),body:'第一篇',summary:items[0].summary}]);
  for(const bad of ['','a,a','a,../b',Array.from({length:101},(_,i)=>'x'+i).join()])
    assert.equal((await send('diaries/texts?ids='+bad)).status,400,bad.slice(0,20));
});

test('反思开关一变目录就变，归档读取关掉后两个新接口都不存在',async t=>{
  const {env,get,post,send}=await site(t);
  env.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS='1';
  await post({items:[item('a','2021-05-01','甲','第一篇')]});
  const on=await get('diaries/catalog');
  delete env.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS;
  const off=await get('diaries/catalog?version='+encodeURIComponent(on.version));
  assert.notEqual(off.version,on.version);
  assert.deepEqual(ids(off.items),['a']);
  env.DRIVE_ARCHIVE_PRIVATE_READ='';
  for(const path of ['diaries/catalog','diaries/texts?ids=a']) assert.equal((await send(path)).status,404,path);
});

test('目录问一句只读几行，一百篇以内的正文按编号找，不把整类读一遍',async t=>{
  const {db,env,post,get}=await site(t);
  for(let n=0;n<6;n++)await post({items:Array.from({length:20},(_,i)=>item('n'+(n*20+i),'2021-05-01','甲','正文'+n+i))});
  const {version}=await get('diaries/catalog');
  let rows=0;
  const count=result=>{rows+=result.meta?.rows_read||0;return result;};
  const wrap=statement=>({statement,bind:(...args)=>wrap(statement.bind(...args)),run:()=>statement.run(),raw:(...a)=>statement.raw(...a),
    all:async()=>count(await statement.all()),async first(column){
      const row=count(await statement.all()).results[0]??null;
      return column&&row?row[column]:row;
    }});
  env.DB={prepare:sql=>wrap(db.prepare(sql)),batch:async list=>(await db.batch(list.map(item=>item.statement))).map(count)};
  assert.equal((await get('diaries/catalog?version='+encodeURIComponent(version))).unchanged,true);
  const asked=rows;rows=0;
  assert.ok(asked<15,'没变：读了 '+asked+' 行');
  assert.equal((await get('diaries/texts?ids=n1,n2,n3')).items.length,3);
  assert.ok(rows<20,'三篇正文：读了 '+rows+' 行');
});

test('版本号放在现成的表里，备份格式和表清单不变，备份里也没有日记内容',async t=>{
  const {db,post}=await site(t),{id:todoUserId}=await db.prepare('SELECT id FROM matrix_users LIMIT 1').first();
  const before=await exportBackup(db,{todoUserId});
  for(let i=0;i<8;i++)await post({items:Array.from({length:20},(_,n)=>item('x'+i+'-'+n,'2021-05-01','合成标题','合成正文'))});
  const after=await exportBackup(db,{todoUserId});
  assert.equal(after.data.format,before.data.format);
  assert.deepEqual(Object.keys(after.data.tables),Object.keys(before.data.tables));
  assert.doesNotMatch(JSON.stringify(after.data),/合成标题|合成正文/);
  const row=await db.prepare("SELECT response_json FROM matrix_idempotency WHERE actor='drive-archive-catalog'").first('response_json');
  assert.ok(JSON.parse(row).changes.flatMap(change=>change.ids).length<=90,'只留最近几次，不会越攒越大');
});
