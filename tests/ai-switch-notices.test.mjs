import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSwitches,tellSwitch} from '../web/ai-switch-notices.mjs';

test('换了服务只说一次：说过的记成看过；读不到提醒时退回一句，也只说一次',async()=>{
  const shown=[],host={children:[],append(node){shown.push(node.textContent);}};
  globalThis.document={querySelector:()=>host,createElement:()=>({setAttribute(){},remove(){}})};
  const calls=[];let notices=[{id:'1',text:'Claude 额度已用完，已改用 OpenAI'}];
  const request=async(path,options)=>{calls.push([path,options.body?.ids]);return {notices};};
  await tellSwitch(request,'已改用 OpenAI',0);
  assert.deepEqual(shown,['Claude 额度已用完，已改用 OpenAI']);
  assert.deepEqual(calls.at(-1),['/ai-providers/notices/seen',['1']]);
  await tellSwitch(request,'已改用 OpenAI',0);assert.equal(shown.length,1,'还没标成看过也不重复说');
  notices=[];await tellSwitch(request,'已改用 OpenAI',0);assert.equal(shown.length,1);
  const broken=async()=>{throw new Error('断网');};
  await tellSwitch(broken,'已改用 Gemini',0);await tellSwitch(broken,'已改用 Gemini',0);
  assert.deepEqual(shown.slice(1),['已改用 Gemini']);
});

test('打开录音库时问一次，十分钟内不再问；问不成也不抛错',async()=>{
  const real=Date.now,asked=[];let now=real();
  Date.now=()=>now;
  try {
    const request=async path=>{asked.push(path);throw new Error('断网');};
    assert.equal(checkSwitches(request),undefined);await new Promise(done=>setTimeout(done,5));
    checkSwitches(request);await new Promise(done=>setTimeout(done,5));
    assert.deepEqual(asked,['/ai-providers/notices']);
    now+=600000;checkSwitches(request);await new Promise(done=>setTimeout(done,5));assert.equal(asked.length,2);
  }finally{Date.now=real;}
});
