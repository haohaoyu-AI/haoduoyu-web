import test from 'node:test';
import assert from 'node:assert/strict';
import {organizeLecture,transcribeLecture,FREE_WAIT,LECTURE_SUMMARY_RETRY,LECTURE_TRANSCRIBE_RETRY} from '../src/native-lecture.mjs';
const env=run=>({RECORDING_AI_HARD_FREE:'1',RECORDING_FREE_AI:{run}});
const summary={one_line:'供求、价格与最后的练习',points:['复习供求']};

test('three hours at 200 characters per minute can be organized in one free model call',async()=>{
  const source='[00:00] '+'学'.repeat(180*200)+'\n[2:59:59] 最后的练习';
  for(const value of [{choices:[{message:{content:JSON.stringify(summary)}}]},
    {response:summary},{response:JSON.stringify(summary)}]) {
    let calls=0;
    const result=await organizeLecture(env(async(model,input)=>{
      calls++;
      assert.equal(model,'@cf/zai-org/glm-4.7-flash');
      assert.equal(input.messages.at(-1).content,source);
      assert.equal(input.chat_template_kwargs.enable_thinking,false);
      assert.equal(input.response_format.type,'json_object');
      assert.ok(Buffer.byteLength(JSON.stringify(input))+input.max_completion_tokens<131072);
      return value;
    }),source);
    assert.equal(calls,1);
    assert.equal(JSON.parse(result.text).one_line,summary.one_line);
  }
});

test('a very long line is split without breaking Unicode or dropping the tail',async()=>{
  const source='[00:00] '+'课堂体验🎶'.repeat(18000)+'\n[2:59:56] 结尾作业';
  const calls=[];
  await organizeLecture(env(async(model,input)=>{
    const text=input.messages.at(-1).content;
    assert.ok(Buffer.byteLength(text)<=116000 && text.isWellFormed());
    calls.push(text);
    return {response:{one_line:text.includes('结尾作业')?'结尾作业':'课堂内容'}};
  }),source);
  assert.ok(calls.length>2);
  assert.equal(calls.slice(0,-1).join(''),source);
  assert.match(calls.at(-1),/结尾作业/);
});

test('原生长课中间小结要求简短，任何一批截断都不能当作整理成功',async()=>{
  const source='开头'+'课'.repeat(40000)+'结尾作业';
  const calls=[];
  const result=organizeLecture(env(async(model,input)=>{
    calls.push(input);
    return {choices:[{message:{content:JSON.stringify(summary)},finish_reason:calls.length===2?'length':'stop'}]};
  }),source);
  await assert.rejects(result,{message:LECTURE_SUMMARY_RETRY});
  assert.equal(calls.length,2);
  for(const input of calls) {
    assert.equal(input.max_completion_tokens,1400);
    assert.match(input.messages[0].content,/40字.*4条.*6条.*36字.*原时间.*末尾.*空数组/);
  }
  assert.equal(calls.map(input=>input.messages.at(-1).content).join(''),source);
});

test('only the dedicated free binding is called, and only with a verified cap',async()=>{
  let calls=0;
  const run=async()=>{calls++;throw Error('unexpected invocation');};
  for(const e of [env(run),{}, {RECORDING_AI_HARD_FREE:'1',AI:{run}}]) {
    if(e.RECORDING_FREE_AI)e.RECORDING_AI_HARD_FREE='0';
    await assert.rejects(organizeLecture(e,'课堂内容'),{message:FREE_WAIT});
    await assert.rejects(transcribeLecture(e,Buffer.alloc(128)),{message:FREE_WAIT});
  }
  assert.equal(calls,0);
});

test('quota failures keep originals, while invalid inputs and truncated summaries report a different retry',async()=>{
  for(const error of [{status:429},{code:3036},Error('3036: Account limited')]) {
    const e=env(async()=>{throw error;});
    await assert.rejects(organizeLecture(e,'记录'),{message:FREE_WAIT});
    await assert.rejects(transcribeLecture(e,Buffer.alloc(32)),{message:FREE_WAIT});
  }
  for(const response of [{error:{code:400}},{choices:[{message:{content:'{}'}}]},
    {choices:[{message:{content:JSON.stringify(summary)},finish_reason:'length'}]},
    {response:summary,finish_reason:'length'},{response:'invalid'}]) {
    await assert.rejects(organizeLecture(env(async()=>response),'记录'),{message:LECTURE_SUMMARY_RETRY});
  }
  await assert.rejects(transcribeLecture(env(async()=>{throw Error('bad format');}),Buffer.alloc(128)),
    {message:LECTURE_TRANSCRIBE_RETRY});
});
