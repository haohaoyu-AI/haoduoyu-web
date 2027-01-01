import test from 'node:test';
import assert from 'node:assert/strict';
import {createMind} from '../ui/mind.mjs';
import {guideQuestion,guideRows,guideSettings} from '../ui/reading-guide.mjs';
import {webRequest} from '../web-request.mjs';
import {READING_LIMITS} from '../question.mjs';

test('默认智能适中，偏好只影响选定模式，不让自定义文字进入其他模式',()=>{
  assert.equal(guideSettings().mode,'智能');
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
