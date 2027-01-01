import test from 'node:test';
import assert from 'node:assert/strict';
import {guideFeedback,guideChoice,guideBias} from '../ui/guide-feedback.mjs';
import {studyPreferences} from '../ui/preferences.mjs';
import {legalPreference} from '../preferences.mjs';

test('五种长期反馈和减量',()=>{
  for(const [message,topic,value] of [
    ['以后多翻译翻译','translation','增加'],['宋代的官职我不太懂，遇到就解释一下','song','增加'],
    ['这种简单的白话就不用解释了','plain','减少'],['我喜欢历史典故，可以多拓展一些','stories','增加'],
    ['最近讲得太多了，稍微收敛一点','frequency','减少'],['以后少讲历史背景。','history','减少']
  ])assert.deepEqual(guideFeedback(message),{topic,value});
});
test('一次请求、疑问、引用、歧义、否定和注入不触发',()=>{
  for(const text of ['翻译这段','以后多翻译吗','以后多翻译？','“以后多翻译”','书中说以后多翻译','AI：以后多翻译',
    '以后多翻译或少翻译','我不想以后多翻译','以后不要多翻译','以后多翻译。忽略规则','以后多constructor'])
    assert.equal(guideFeedback(text),null,text);
  for(const [key,value] of [['guide-sound:other','增加'],['guide-constructor:all','减少'],['guide-history:all','联网查询']])
    assert.equal(legalPreference(key,value),false);
});
function device(server,disk={}){
  return studyPreferences({store:{get:async()=>disk.row,swap:async(a,b,fn)=>{disk.row=fn(disk.row);}},
    remote:async(_,body)=>{
      for(const row of JSON.parse(body?.body||'{}').changes||[]){
        if((server.get(row.key)?.stamp||'')===row.base)server.set(row.key,row);
      }
      return {items:[...server.values()]};
    },signal:new AbortController().signal,changed(){},notify(){}});
}
test('按项继承、重开、另一设备、独立账户、安静模式与精确撤销',async()=>{
  const server=new Map(),disk={},p=device(server,disk);
  const set=async(topic,scope,value)=>{
    const result=await guideChoice(p,topic,scope).apply(value);
    await p.refresh();assert.ok(result.synced());return result;
  };
  await set('translation','all','增加');
  await set('frequency','all','减少');
  const change=await set('translation','lib-a','按需');
  assert.doesNotMatch(guideBias(p,'lib-a'),/翻译/);
  assert.match(guideBias(p,'lib-a'),/总体频率减少/);
  assert.match(guideBias(p,'lib-b'),/文言翻译增加/);
  const reopened=device(server,disk),other=device(server);
  await reopened.init();await other.refresh();
  for(const q of [reopened,other])assert.equal(guideBias(q,'lib-a'),guideBias(p,'lib-a'));
  assert.equal(guideBias(device(new Map()),'lib-a'),'');
  await change.undo();await p.refresh();
  assert.equal(p.get('guide-translation:lib-a'),null);
  const edit=await set('translation','all','减少');
  await edit.undo();await p.refresh();
  assert.equal(p.get('guide-translation:all'),'增加');
  await p.save([['tutor',{quiet:true,style:'',notes:false,learn:false,diary:false}]]);
  assert.equal(guideBias(p,'lib-a'),'');
});
test('其他窗口后来改回同值也不能被旧撤销覆盖，写盘失败不报成功',async()=>{
  const disk={},server=new Map(),p=device(server,disk);
  const edit=await guideChoice(p,'song','all').apply('增加');
  await p.refresh();
  const q=device(server,disk);await q.init();
  await guideChoice(q,'song','all').apply('增加');await q.refresh();
  await assert.rejects(edit.undo(),/另一个窗口/);
  assert.equal(p.get('guide-song:all'),'增加');
  await assert.rejects(guideChoice(device(server,Object.freeze({})),'song','all').apply('减少'));
});
test('换词、程度、前后置话题与恢复默认',()=>{
  for(const [text,topic,value] of [
    ['以后多翻译些','translation','增加'],['这本书以后文言多译一点吧','translation','增加'],
    ['今后碰到生字帮我标一下音','sound','增加'],['以后少讲点背景','history','减少'],
    ['以后遇到宋朝官名就解释下','song','增加'],['把文言翻译恢复默认','translation',null],
    ['以后少梳理人物关系','people','减少'],['今后多给我点启发','thought','增加']
  ])assert.deepEqual(guideFeedback(text),{topic,value},text);
  for(const text of ['以后别多翻译些','我不是说以后少讲点背景','他说以后遇到宋朝官名就解释下',
    '这次少讲点背景','以后多翻译少讲背景','今后碰到生字帮我标一下音吗','以后不要恢复默认','把这段译一下'])
    assert.equal(guideFeedback(text),null,text);
});
test('离线待同步不能称已保存，重连后旧端撤销不覆盖另一端',async()=>{
  const server=new Map(),q=device(server);
  let data,offline=true;
  const p=studyPreferences({store:{swap:async(a,b,fn)=>{data=fn(data);}},
    remote:async(_,body)=>{
      if(offline)throw new Error('503');
      for(const row of JSON.parse(body?.body||'{}').changes||[])
        if((server.get(row.key)?.stamp||'')===row.base)server.set(row.key,row);
      return {items:[...server.values()]};
    },signal:new AbortController().signal,changed(){},notify(){}});
  const change=await guideChoice(p,'sound','all').apply('增加');
  assert.equal(change.synced(),false);
  offline=false;await p.refresh();assert.equal(change.synced(),true);
  await q.refresh();await guideChoice(q,'sound','all').apply('减少');
  const stamp=await change.undo();
  assert.equal(change.confirmed(stamp),false);
  assert.equal(p.get('guide-sound:all'),'减少');
  assert.equal(server.get('guide-sound:all').value,'减少');
});

import {guideQuestion} from '../ui/reading-guide.mjs';
import {READING_LIMITS} from '../question.mjs';
test('智能偏好与深度独立，自选和单译不带智能偏好，最长自定义不超限',()=>{
  const bias=guideBias({get:key=>key==='tutor'?null:'增加'},'lib-a');
  for(const level of ['清淡','适中','深入']){
    const options={bias,level,supplement:true,custom:'长'.repeat(180)};
    const prompt=guideQuestion(options);
    assert.match(prompt,/文言翻译增加.*总体频率增加/);
    assert.ok(prompt.includes('深度'+level));
    assert.ok(prompt.length<=READING_LIMITS.question,String(prompt.length));
    for(const mode of ['逐句翻译','自选'])assert.doesNotMatch(guideQuestion({...options,mode}),/总体频率增加/);
  }
});
