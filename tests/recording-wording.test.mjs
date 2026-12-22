import test from 'node:test';
import assert from 'node:assert/strict';
import {page} from './recording-page.mjs';

test('长录音的说法和实际一致：登录后只转文字，不说会整理；转好没有整理稿就先看原文',async()=>{
  const app=await page();
  const {run}=app;
  const tab=(status,extra='')=>run(`ui.tab='ai',tabsHtml({id:'a',mode:'long',status:'${status}',transcript:'合成原文',segments:[]${extra}})`);
  assert.equal(run('endLabel()'),'结束并整理');assert.match(tab('recording'),/录完才会整理/);
  assert.match(tab('done'),/这条没有整理稿，文字在「原文」里/);
  run('state.me={...state.me,login:true}');
  assert.equal(run('endLabel()'),'结束');assert.match(tab('recording'),/录完会转成文字/);assert.doesNotMatch(tab('done'),/才会整理/);
  assert.match(tab('done',",organized:{one_line:'一句话'}"),/一句话/);
  run(`ui.tab='ai';displayDetail({id:'a',mode:'long',status:'done',transcript:'合成原文',segments:[],audio_store:'buffer'})`);
  assert.equal(run('ui.tab'),'text');
});
