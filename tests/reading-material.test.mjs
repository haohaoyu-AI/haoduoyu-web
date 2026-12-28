// 书房「送进素材」：用真的接口走一遍。合成数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './harness.mjs';
import worker from '../dist/server/index.js';
import {toMaterial} from '../reading/ui/material.mjs';
import {entryText} from '../reading/ui/companion-publish.mjs';

test('勾选的摘抄先成一条碎碎念，再只引用本人的话；断在哪一步都能重来，不会重复',async t=>{
  const app=await fixture(t,{bootstrap:true}),owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',DIARY_PAGE:'1',RECORDING_LIBRARY:'1'};
  const {cookie,csrfToken:csrf}=await app.login(),real=globalThis.fetch,sent=[];
  let lose=null;
  globalThis.fetch=async(url,{signal:_,...init}={})=>{
    const path=String(url);
    sent.push(init.method||'GET',path);
    const answer=await worker.fetch(new Request(app.origin+path,{...init,headers:{...init.headers,Origin:app.origin,Cookie:cookie}}),env);
    // 服务端已经做完，回话却丢了。
    if(lose?.test(path)&&(init.method||'GET')!=='GET'){lose=null;throw new TypeError('断线');}
    return answer;
  };
  t.after(()=>{globalThis.fetch=real;});
  const make=more=>({id:randomUUID(),revision:1,thought:'慢一点更好。',ai:'这是书童写的。',source:{quote:'海不会跑。'},...more});
  const carry=async note=>{
    const signal=new AbortController().signal;
    const result=await toMaterial({note,text:entryText(note,'《潮汐笔记》 · 小舟 · 第二章'),csrf,signal,keep:async change=>{Object.assign(note,change);}});
    return result;
  };
  const refs=async id=>(await app.db.prepare("SELECT detail_json FROM matrix_audit WHERE action='note.reference' AND entity_id=?").bind(id).all()).results.map(r=>JSON.parse(r.detail_json));
  const entry=async id=>app.db.prepare('SELECT text,category FROM matrix_note_entries WHERE id=?').bind(id).first();

  const note=make();
  assert.equal(await carry(note),'saved');
  const row=await entry(note.id),[ref,...rest]=await refs(note.id);
  assert.equal(rest.length,0);
  assert.equal(ref.kind,'writing');
  const said=row.text.slice(ref.start,ref.end);
  assert.match(said,/《潮汐笔记》[^]*海不会跑。[^]*慢一点更好。/);
  assert.doesNotMatch(said,/书童写的|AI/);
  assert.match(row.text,/AI 整理\n这是书童写的。/);
  assert.equal(await carry(note),'saved','再送一次');
  assert.equal((await refs(note.id)).length,1);

  // 存碎碎念时断线：记成待核对，下次先查回执，不再投一遍。
  const first=make({ai:''});
  lose=/note-entries/;
  assert.equal(await carry(first),'pending');
  assert.equal(first.delivery,'pending');
  sent.length=0;
  assert.equal(await carry(first),'saved');
  assert.ok(!sent.includes('PUT'));
  assert.equal((await refs(first.id)).length,1);

  // 引用时断线：碎碎念已经在了，重来只补引用，也不会记两次。
  const second=make();
  lose=/ideas/;
  assert.equal(await carry(second),'pending');
  assert.equal(second.delivery,'saved');
  assert.equal(await carry(second),'saved');
  assert.equal((await refs(second.id)).length,1);

  // 送过以后在工作台里改了那条碎碎念，本机又忘了送过：查得到已经引用过，不会再多一条。
  await app.db.prepare("UPDATE matrix_note_entries SET text=?,version=version+1 WHERE id=?").bind(row.text.replace('慢一点更好。','慢一点，稳一点。'),note.id).run();
  assert.equal(await carry(note),'saved');
  assert.equal((await refs(note.id)).length,1,'改过以后也不重复');

  // 本人先在工作台引用过其中一小句：整条照样送得进去，那一小句留着；再送不重复。后面又添了字也不重复。
  const third=make(),organize=async choices=>{
    const {version}=await app.db.prepare('SELECT version FROM matrix_note_entries WHERE id=?').bind(third.id).first();
    const answer=await worker.fetch(new Request(app.origin+'/api/v1/ideas/organize',{method:'POST',body:JSON.stringify({id:third.id,version,request_id:randomUUID(),choices}),
      headers:{Origin:app.origin,Cookie:cookie,'X-CSRF-Token':csrf,'X-Public-Business':'1','Content-Type':'application/json'}}),env);
    assert.equal(answer.status,200);
  };
  const failing=globalThis.fetch;
  globalThis.fetch=(url,init)=>String(url).includes('ideas/')?Promise.reject(new TypeError('断线')):failing(url,init);
  assert.equal(await carry(third),'pending','只存成了碎碎念');
  globalThis.fetch=failing;
  const {text:body}=await entry(third.id),at=body.indexOf('海不会跑。');
  await organize([{kind:'writing',start:at,end:at+5}]);
  assert.equal(await carry(third),'saved');
  const both=await refs(third.id);
  assert.deepEqual(both.map(r=>body.slice(r.start,r.end)),['海不会跑。',body.slice(0,body.indexOf('\n\nAI 整理\n'))]);
  assert.equal(await carry(third),'saved');
  await app.db.prepare("UPDATE matrix_note_entries SET text=?,version=version+1 WHERE id=?").bind(body.replace('\n\nAI 整理','\n工作台里补的一句。\n\nAI 整理'),third.id).run();
  assert.equal(await carry(third),'saved');
  assert.equal((await refs(third.id)).length,2,'不会再多一条');

  // 以前就存进过碎碎念的，直接引用。后来在工作台删掉的，不替本人恢复。
  await app.db.prepare("UPDATE matrix_note_entries SET deleted_at='2026-12-28T00:00:00.000Z' WHERE id=?").bind(second.id).run();
  assert.equal(await carry(second),'gone');
});
