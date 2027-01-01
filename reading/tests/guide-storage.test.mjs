import test from 'node:test';
import assert from 'node:assert/strict';
import {syntheticEnvironment} from '../preview.mjs';
import {handleReadingAPI} from '../gateway.mjs';

const origin='https://reader.invalid',chapter='a'.repeat(64),keys=['b'.repeat(64),'c'.repeat(64)];
const rows=[[{kind:'译',text:'雨停了。'}],[]];
test('整章陪读绑定会话，跨端互斥，拒绝过期答案、越权和未授权字段',async t=>{
  const {env,cookie,close,createOther}=syntheticEnvironment(origin);
  t.after(close);
  const fetchAPI=(path,init)=>handleReadingAPI(new Request(origin+'/api/reading/'+path,init),env);
  async function device(cookie){
    const {csrf,scope}=await (await fetchAPI('session',{headers:{cookie}})).json();
    return async(action,data={},headers={})=>{
      const response=await fetchAPI('guide',{method:'PUT',headers:{origin,cookie,'content-type':'application/json',
        'x-reading-owner':scope,'x-csrf-token':csrf,...headers},body:JSON.stringify({action,chapter,keys,...data})});
      assert.equal(response.headers.get('cache-control'),'private, no-store');
      return {status:response.status,...await response.json()};
    };
  }
  const a=await device(cookie),b=await device(cookie),other='e'.repeat(64);
  createOther(other);
  const c=await device('matrix_session='+other);
  for(const headers of [{'x-csrf-token':''},{origin:'https://else.invalid'},{'x-reading-owner':'wrong'}])
    assert.equal((await a('claim',{},headers)).status,403);
  const pair=await Promise.all([a('claim'),b('claim')]);
  assert.equal(pair.filter(x=>x.busy).length,1);
  const token=pair.find(x=>x.token).token;
  assert.equal((await a('finish',{token,rows:[[{...rows[0][0],memory:'不准保存'}],[]]})).status,400);
  assert.ok((await a('finish',{token,rows})).ok);
  assert.deepEqual((await b('claim')).hits,rows);
  assert.equal((await c('read')).status,401);
  assert.deepEqual((await a('read',{chapter:'d'.repeat(64)})).hits,[null,null]);
  const replace=await b('replace');
  await b('finish',{token:replace.token,rows:[null,null]});
  assert.deepEqual((await a('read')).hits,rows);
  const pending=await a('replace');
  await b('clear');
  await a('finish',{token:pending.token,rows});
  assert.deepEqual((await b('read')).hits,[null,null]);
  env.DB.raw.prepare("INSERT INTO matrix_idempotency VALUES(?,?,?, ?,200,?)").run('reading-prefs:'+env.DAILY_NOTES_OWNER_ID,'deskControls','v',JSON.stringify({guide:false}),new Date().toISOString());
  assert.equal((await b('claim')).disabled,true);
});
