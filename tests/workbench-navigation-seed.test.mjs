import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {beijingDay} from '../src/lib/time.mjs';
import worker from '../dist/server/index.js';
import {seedNavigationExamples} from './workbench-navigation-seed.mjs';

test('the packaged client fixture links two tasks, one book excerpt and a star to a new note',async t=>{
  const app=await fixture(t);
  const session=await app.login();
  const owner=(await app.request('/api/v1/auth/me',{session})).data.id;
  const env={DB:app.db,SITE_ORIGIN:app.origin,DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,
    PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',DIARY_PAGE:'1',RECORDING_LIBRARY:'1'};
  const {day,note}=await seedNavigationExamples(worker,app,env,session,beijingDay(Date.now()));
  async function get(route){
    const result=await worker.fetch(new Request(app.origin+'/api/v1/'+route,{headers:{Cookie:session.cookie,'X-Public-Business':'1'}}),
      {...env,LOGIN_REQUIRED:'1'});
    assert.equal(result.status,200,route);
    return (await result.json()).data;
  }
  assert.deepEqual((await get('ideas/organize?notes='+note)).items,[{id:note,version:1,total:2,done:0,refs:1}]);
  assert.ok((await get('todos?date='+day)).items.some(t=>t.text==='花市挑一束花'));
  assert.equal((await get('ai-reports?offset=0')).items.length,2);
});
