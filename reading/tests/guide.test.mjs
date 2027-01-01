import test from 'node:test';
import assert from 'node:assert/strict';
import {createMind} from '../ui/mind.mjs';
import {guideQuestion,guideRows,guideSettings,selectedRows} from '../ui/reading-guide.mjs';
import {webRequest} from '../web-request.mjs';
import {READING_LIMITS} from '../question.mjs';

test('默认混合适中，偏好只影响选定模式，不让自定义文字进入其他模式',()=>{
  assert.equal(guideSettings().mode,'混合');
  assert.equal(guideSettings().level,'适中');
  const opts=guideSettings({mode:'错误',level:'错误',custom:'自己的提示'});
  assert.doesNotMatch(guideQuestion(opts),/自己的提示/);
  assert.match(guideQuestion(opts),/传记.*诗词.*外文.*小说.*观点/);
  for(const [mode,re] of [['段落讲解',/自然段/],['知识拓展',/术语/],['自定义',/自己的提示/]]){
    const question=guideQuestion(guideSettings({mode,custom:'自己的提示'}));
    assert.match(question,re);
    assert.equal(webRequest(question),false);
    assert.match(question,/不可剧透.*不联网.*只用已有资料/);
  }
  assert.ok(guideQuestion(guideSettings({mode:'自定义',custom:'长'.repeat(500)})).length<READING_LIMITS.question);
});
test('梳理保留各方来源与疑点，所有陪读模式均不可用后文裁决',()=>{
  for(const mode of ['智能','段落讲解','知识拓展','自定义']){
    const question=guideQuestion(guideSettings({mode,custom:'告诉我谁说的是真的'}));
    assert.match(question,/截至该句.*只在最后一处梳理.*一句点清.*五十字.*叙述事实、角色说法、传闻和推测/);
    assert.match(question,/并列来源，保留疑点，不用预读或后文裁决.*不可剧透/);
  }
});
test('安静句保留位置，无法识别的回答整批拒绝',()=>{
  assert.deepEqual(guideRows(['略','译 船回来了','引：汀（tīng）','理 人物','思 问题']),
    [null,{kind:'译',text:'船回来了'},{kind:'引',text:'汀（tīng）'},{kind:'理',text:'人物'},{kind:'思',text:'问题'}]);
  for(const rows of [null,['略','其它'],['译'],['略过']])assert.equal(guideRows(rows),null);
});
test('自动陪读仅在核准主动联想时引用记忆，撤销后旧任务的授权失效',()=>{
  const flags={quiet:false,relate:false,notes:true};
  let verified=true,revision='a';
  const preferences={verified:()=>verified,get:()=>flags,stamp:()=>revision,
    all:()=>[{key:'memory:sample',value:{text:'曾在渡口学习撑船',kind:'我说的'}}]};
  const ui={signal:new AbortController().signal};
  const mind=createMind({ui,preferences});
  const enrich=()=>mind.guide({question:'随文陪读',quote:'在渡口学习撑船'},'local-book');
  assert.equal(enrich(),null);
  flags.relate=true;
  verified=false;
  assert.equal(enrich(),null);
  verified=true;
  const result=enrich();
  assert.ok(result.personal&&result.consent.valid());
  assert.match(result.fields.quote,/曾在渡口学习撑船/);
  flags.quiet=true;
  revision='b';
  assert.equal(enrich(),null);
  assert.equal(result.consent.valid(),false);
});

test('逐书旧模式迁移、七种自选组合和自定义补充',()=>{
  const kinds=['逐句翻译','段落讲解','知识拓展'];
  for(const mode of kinds)assert.deepEqual(guideSettings({mode}).chosen,[mode]);
  for(let mask=1;mask<8;mask++){
    const chosen=kinds.filter((_,i)=>mask&(1<<i));
    const state=guideSettings({mode:'自选',chosen,custom:'讲清宋代官职',tone:'blue'});
    assert.deepEqual(guideSettings(state),state);
    const q=guideQuestion(state);
    assert.match(q,/讲清宋代官职/);
    assert.doesNotMatch(guideQuestion({...state,custom:'联网搜一下官职'}),/搜一下官职/);
    assert.ok(guideQuestion({...state,custom:'字'.repeat(180)}).length<=READING_LIMITS.question);
  }
});

test('七种自选只接受勾选项，选译不漏句，段中不解，坏格式整批拒收',()=>{
  const kinds=['逐句翻译','段落讲解','知识拓展'];
  for(let mask=1;mask<8;mask++){
    const chosen=kinds.filter((_,i)=>mask&(1<<i));
    const labels=[...'译解拓'].filter((_,i)=>mask&(1<<i));
    const q=guideQuestion({mode:'自选',chosen});
    assert.match(q,/^随文陪读。/);
    assert.equal(webRequest(q),false);
    assert.doesNotMatch(q,/译、引、理、思之一/);
    const row=labels.map(k=>k+' '+k+'的内容').join('｜');
    assert.deepEqual(selectedRows([row],chosen,[true])[0].map(i=>i.kind),labels);
    assert.deepEqual(selectedRows(['略'],chosen,[true]),mask&1?null:[null]);
  }
  for(const row of ['译 甲｜解','译 甲｜译 乙','译 甲｜拓 甲','译 甲｜','译 甲【2】译 乙','解 乙','译 甲｜思 乙']){
    assert.equal(selectedRows(['译 先',row],kinds,[true,true]),null);
  }
  assert.equal(selectedRows(['译 甲｜解 乙'],kinds,[false]),null);
  assert.equal(selectedRows(['译 甲｜拓 乙'],kinds.slice(0,2),[true]),null);
});
test('智能逐处判断，逐书补充偏好不强制整本逐句翻译',()=>{
  const q=guideQuestion({mode:'智能',custom:'以后多翻译些',supplement:true});
  assert.match(q,/生僻字注音.*以后多翻译些/);
  assert.doesNotMatch(q,/每行必须有译/);
  assert.equal(webRequest(q),false);
});

import {guideBias} from '../ui/guide-feedback.mjs';
import {decodeRow} from '../ui/inline-results.mjs';
test('新书默认混合必译，旧书的模式和自定义独立保留',()=>{
  assert.deepEqual(guideSettings({}).chosen,['逐句翻译']);
  for(const mode of ['智能','自选','混合']){
    const old={mode,chosen:['知识拓展'],supplement:true,custom:'保留我的要求'};
    assert.equal(guideSettings(old).mode,mode);
    assert.deepEqual(guideSettings(old).chosen,old.chosen);
    assert.match(guideQuestion(old),/保留我的要求/);
    assert.doesNotMatch(guideQuestion({...old,custom:'联网搜一下官职'}),/搜一下官职/);
  }
});
test('混合七种勾选、最长期望与授权角色都放得下',()=>{
  const prefs={verified:()=>true,get:k=>k==='tutor'?{relate:true,notes:true}:'增加',stamp:()=>1,
    all:()=>[{key:'memory:sample',value:{text:'曾在渡口学习撑船',kind:'我说的'}}]};
  const mind=createMind({ui:{signal:new AbortController().signal},preferences:prefs});
  for(let mask=1;mask<8;mask++){
    const chosen=['逐句翻译','段落讲解','知识拓展'].filter((_,i)=>mask>>i&1);
    const question=guideQuestion({mode:'混合',chosen,bias:guideBias(prefs,'book'),level:'深入',custom:'字'.repeat(180)});
    assert.match(question,/总体频率增加.*深度深入.*字{180}/);
    assert.equal(webRequest(question),false);
    const {fields}=mind.guide({question,quote:'在渡口学习撑船'},'book');
    assert.match(fields.question,/住在书房的小书童.*下方标明的个人资料/);
    assert.ok(fields.question.length<=READING_LIMITS.question);
    assert.equal(question.includes('每行必须有译'),!!(mask&1));
  }
});
test('混合严查类别、必译和段尾，段中多余解不拖累译文',()=>{
  const decode=(text,end=true,chosen=['逐句翻译'])=>decodeRow(text,false,{mode:'混合',chosen},end);
  const line='译 岸边｜音 浦（pǔ）水边｜解 转折｜拓 典故';
  assert.deepEqual(decode(line).map(i=>i.kind),[...'译音解拓']);
  assert.deepEqual(decode(line,false).map(i=>i.kind),[...'译音拓']);
  for(const value of ['略','音 字','译 略','译 一｜音 二｜音 三','译 一｜拓 一','译 一｜引 二','译 一 解 二','音 字｜译 一'])
    assert.equal(decode(value),undefined,value);
  assert.equal(decode('略',true,['知识拓展']),null);
  assert.equal(decode('译 一',true,['知识拓展']),undefined);
});
