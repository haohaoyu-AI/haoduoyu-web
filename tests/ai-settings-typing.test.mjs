import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const hook=registerHooks({resolve(specifier,context,next) {
  return specifier==='./core/api.mjs'&&/web\/(ai-key-settings|review-ai-controller)\.mjs$/.test(context.parentURL||'')
    ?{url:'data:text/javascript,'+encodeURIComponent('export const apiNetwork = (...args) => globalThis.__settingsApi(...args);'),shortCircuit:true}:next(specifier,context);
}});
const keys=await import('../web/ai-key-settings.mjs');
const review=await import('../web/review-ai-controller.mjs');
hook.deregister();

test('添加钥匙没成：原因写在表单下面，不写到第一把钥匙旁边；还在测试时点别的会说一声',async()=>{
  const panel={innerHTML:''},line={textContent:''},row={textContent:''},listeners={};
  globalThis.document={addEventListener:(name,run)=>{listeners[name]=run;},
    querySelector:selector=>({'#ai-key-settings':panel,'#ai-key-settings > [role=status]':line})[selector]||null};
  globalThis.FormData=class {constructor(form){this.rows=form.rows;}[Symbol.iterator](){return this.rows[Symbol.iterator]();}};
  let answer=async()=>({keys:[{id:'a',type:'openai',note:'第一把',last4:'aaaa',state:'quota',retry_minutes:12}],defaultProviders:[]});
  const calls=[];globalThis.__settingsApi=(path,options)=>{calls.push(path);return answer(path,options);};
  keys.registerKeySettings(()=>{});await keys.loadKeyList();
  assert.match(panel.innerHTML,/额度不足，约 12 分钟后再试/);
  const submit=()=>listeners.submit({target:{id:'ai-key-form',dataset:{},rows:[['key','abc']]},preventDefault(){}});
  answer=async()=>{throw new Error('请检查类型、备注和钥匙');};
  submit();await new Promise(setImmediate);
  assert.equal(line.textContent,'请检查类型、备注和钥匙');
  let finish;answer=()=>new Promise(resolve=>{finish=resolve;});
  const button={dataset:{keyAction:'test',id:'a'},closest:selector=>selector==='li'?{querySelector:()=>row}:button};
  listeners.click({target:button});assert.equal(row.textContent,'正在测试…');
  const before=calls.length;submit();assert.equal(calls.length,before);assert.match(line.textContent,/正在测试钥匙/);
  finish({keys:[],test:{message:'钥匙无效'}});await new Promise(setImmediate);
  assert.equal(row.textContent,'钥匙无效');assert.doesNotMatch(line.textContent,/正在测试/);
});

test('保存 AI 设置时又打了几个字：留着，还能再存',async()=>{
  const blank={daily_limit:30,features:{}};
  let finish;globalThis.__settingsApi=(path,options)=>options?.method==='PUT'?new Promise(resolve=>{finish=()=>resolve({settings:options.body});})
    :Promise.resolve({account:'V字',settings:blank,usage:{}});
  await review.loadReviewAi('V字',{force:true});
  const type=value=>review.reviewAiInput({dataset:{aiSetting:'vocabulary'},value});
  type('小黑');const first=review.saveReviewAiSettings();type('小黑、观鸟');finish();await first;
  assert.equal(review.reviewAiView().draft.vocabulary,'小黑、观鸟');assert.equal(review.reviewAiView().dirty,true);
  const second=review.saveReviewAiSettings();finish();await second;
  assert.equal(review.reviewAiView().dirty,false);assert.equal(review.reviewAiView().data.settings.vocabulary,'小黑、观鸟');
});
