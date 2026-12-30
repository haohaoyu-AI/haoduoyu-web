import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {handleReadingAPI} from '../gateway.mjs';
import {syntheticEnvironment} from '../preview.mjs';

const origin='http://127.0.0.1:8797';
function fixture(t){
  const {env,cookie,close,createOther}=syntheticEnvironment(origin);
  t.after(close);
  async function api(path,{headers={},body,anonymous=false,other={}}={}){
    const response=await handleReadingAPI(new Request(origin+'/api/reading/'+path,{
      headers:{...(anonymous?{}:{cookie}),'content-type':'application/json',origin,...headers},
      ...(body?{method:'PUT',body:JSON.stringify(body)}:{})
    }),{...env,...other});
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    return response;
  }
  return {api,createOther};
}

test('关闭、无会话、非本人、无身份绑定时均不下发书籍或个人书架',async t=>{
  const {api,createOther}=fixture(t);
  assert.equal((await api('session',{other:{READING_ENABLED:'0'}})).status,404);
  assert.equal((await api('session',{other:{LOGIN_REQUIRED:'0'}})).status,404);
  for(const path of ['session','drive','weread','covers','cover/x','state']){
    assert.equal((await api(path,{anonymous:true})).status,401);
    assert.equal((await api(path,{headers:{authorization:'Bearer synthetic'}})).status,403);
  }
  const other=randomBytes(32).toString('hex');
  createOther(other);
  assert.equal((await api('session',{headers:{cookie:'matrix_session='+other}})).status,401);
  assert.equal((await api('state')).status,403);
  const {scope}=await (await api('session')).json();
  const headers={'x-reading-owner':scope};
  assert.deepEqual(await (await api('drive',{headers})).json(),{enabled:false,books:[],problems:[],weread:null,covers:null,quotes:null});
  // 站内经典已撤下，旧接口不再有。
  assert.equal((await api('public/lib-24264',{headers})).status,404);
});
test('同源、已登录、版本相符的进度能跨端读取，其他来源无法写入',async t=>{
  const {api}=fixture(t);
  const {scope,csrf}=await (await api('session')).json();
  const headers={'x-reading-owner':scope,'x-csrf-token':csrf};
  const body={saved:true,chapter:3,offset:.25,progress:5,revision:0};
  for(const deny of [{origin:'http://example.invalid'},{'x-csrf-token':''},{'x-reading-owner':'foreign'}]){
    assert.equal((await api('state/lib-24264',{headers:{...headers,...deny},body})).status,403);
  }
  assert.deepEqual(await (await api('state',{headers})).json(),{items:[]});
  const updated=await api('state/lib-24264',{headers,body});
  assert.equal(updated.status,200);
  const {item}=await updated.json();
  assert.equal(item.revision,1);
  assert.deepEqual(await (await api('state',{headers})).json(),{items:[item]});
  assert.equal((await api('state/lib-24264',{headers,body})).status,409);
});
