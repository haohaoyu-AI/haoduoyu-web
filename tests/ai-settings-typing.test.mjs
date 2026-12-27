import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const hook=registerHooks({resolve(specifier,context,next) {
  return specifier==='./core/api.mjs'&&/web\/(ai-providers-store|review-ai-controller)\.mjs$/.test(context.parentURL||'')
    ?{url:'data:text/javascript,'+encodeURIComponent('export const apiNetwork = (...args) => globalThis.__settingsApi(...args);'),shortCircuit:true}:next(specifier,context);
}});
const keys=await import('../web/ai-key-settings.mjs');
const features=await import('../web/ai-feature-settings.mjs');
const store=await import('../web/ai-providers-store.mjs');
const review=await import('../web/review-ai-controller.mjs');
hook.deregister();

const tick=()=>new Promise(setImmediate);
const account=id=>({id,quota_usd:null,reset_day:null,cap_usd:null,calibration:null,period:{start:'2026-12-01',end:'2026-12-31',resets_on:'2027-01-01'},
  usage:{calls:0,input_tokens:0,output_tokens:0,minutes:0,unpriced_calls:0,estimated_usd:null,models:[]},remaining_usd:null,remaining_percent:null,low:false,
  over_cap:false,note:'按公开价目估算，不含在别处用掉的'});
const key=(id,last4,state='ok',state_text='可用')=>({id,note:'',last4,builtin:false,state,state_text,retry_minutes:null,usage:{calls:0,estimated_usd:null}});
const card=(id,name,list=[])=>({id,provider:id,name,keys:list,state:list[0]?.state||'none',state_text:list[0]?.state_text||'还没有钥匙',exhausted:false,
  builtin:null,account:account(id),billing_url:null});
const choices=['openai','claude','gemini'].map(provider=>({provider,name:provider,allowed:true,reason:''}));
const view=(version=1,more={})=>({version,providers:[card('openai','OpenAI',[key('a','aaaa','quota','额度用完，约 12 分钟后再试')]),card('claude','Claude',[key('c','cccc')]),
  card('gemini','Gemini')],info:[],notices:[],features:[{id:'recording',name:'录音整理',capability:'text',live:true,fixed:false,custom:false,effort_supported:true,
  effort:'',providers:[{provider:'openai',name:'OpenAI',model:'',effective_model:'gpt-4o-mini',has_key:true}],choices,now:null}],...more});
/** 假页面：两块各记自己最后画的内容；按钮和输入框只带用得到的属性。 */
function fakePage() {
  const listeners=[],boxes={'#ai-key-settings':{innerHTML:'',contains:()=>false,querySelector:()=>null},
    '#ai-feature-settings':{innerHTML:'',contains:()=>false,querySelector:()=>null}};
  globalThis.confirm=()=>true;
  globalThis.document={activeElement:null,addEventListener:(name,run)=>listeners.push([name,run]),querySelector:selector=>boxes[selector]||null};
  const fire=(name,box,dataset,more={})=>{
    const target={dataset,...more,closest:selector=>selector.startsWith(box)||!selector.startsWith('#')?target:null};
    for(const [kind,run] of listeners)if(kind===name)run({target,preventDefault(){}});
  };
  const type=(box,form,name,value)=>{
    const field={name,value,dataset:{},closest:()=>({dataset:form})};
    for(const [kind,run] of listeners)if(kind==='input')run({target:field});
  };
  return {boxes,fire,type,keys:()=>boxes['#ai-key-settings'].innerHTML,features:()=>boxes['#ai-feature-settings'].innerHTML};
}
const page=fakePage(),K='#ai-key-settings',F='#ai-feature-settings';
keys.registerKeySettings(()=>{});features.registerFeatureSettings();
store.watchProviders(()=>{keys.paintKeys();features.paintFeatures();});

test('添加钥匙没成：原因写在这张表单里，填的内容留着；钥匙从不进网页源码',async()=>{
  const calls=[];let answer=async()=>view();
  globalThis.__settingsApi=(path,options)=>{calls.push([path,options?.body]);return answer(path,options);};
  await store.loadProviders();
  assert.match(page.keys(),/额度用完，约 12 分钟后再试/);
  page.fire('click',K,{aiDo:'add',provider:'claude',id:''});
  assert.match(page.keys(),/data-provider="claude"[\s\S]*type="password" name="key"[^>]*autocomplete="new-password"/);
  assert.match(page.keys(),/href="https:\/\/platform\.claude\.com\/settings\/keys"/);
  const secret='sk-ant-synthetic-000000000000';
  page.type(K,{aiForm:'key',provider:'claude'},'key',' '+secret+' ');page.type(K,{aiForm:'key',provider:'claude'},'note','备用');
  answer=async()=>{throw new Error('请检查类型、备注和钥匙');};
  page.fire('submit',K,{aiForm:'key',provider:'claude'});await tick();
  assert.match(page.keys(),/value="备用"[\s\S]*role="alert">请检查类型、备注和钥匙/);
  assert.doesNotMatch(page.keys(),new RegExp(secret));
  // 第二次成功：两头空格去掉，表单收起；还没有功能选它时说一声。
  answer=async()=>view(1);
  page.fire('submit',K,{aiForm:'key',provider:'claude'});await tick();
  assert.deepEqual(calls.at(-1),['/ai-providers/keys/add',{provider:'claude',key:secret,note:'备用'}]);
  assert.doesNotMatch(page.keys(),/data-ai-form="key"/);
  assert.match(page.keys(),/选上 Claude 才会用它/);
  // 存好以后再点添加，上一把不会还在里面。
  page.fire('click',K,{aiDo:'add',provider:'claude',id:''});page.fire('submit',K,{aiForm:'key',provider:'claude'});await tick();
  assert.match(page.keys(),/请先粘贴钥匙/);
  page.fire('click',K,{aiDo:'cancel-key',provider:'claude',id:''});
});

test('测试结果写在那把钥匙旁边并留着；一次只办一件',async()=>{
  let finish;const calls=[];
  globalThis.__settingsApi=path=>{calls.push(path);return new Promise(resolve=>{finish=()=>resolve({...view(),test:{id:'c',provider:'claude',state:'ok',message:'正常'}});});};
  page.fire('click',K,{aiDo:'test',provider:'claude',id:'c'});
  assert.match(page.keys(),/正在测试…/);
  page.fire('click',K,{aiDo:'delete',provider:'openai',id:'a'});await tick();
  assert.deepEqual(calls,['/ai-providers/keys/test']);assert.match(page.keys(),/上一步还没做完/);
  finish();await tick();
  assert.match(page.keys(),/测试：能用（看不出余额）/);
  globalThis.__settingsApi=async()=>view();await store.loadProviders();
  assert.match(page.keys(),/测试：能用（看不出余额）/,'安静重读以后还在');
});

test('改功能：没存的选择重画不丢；别处先改过时重读版本号，再点一次就存上',async()=>{
  const sent=[];let version=1;
  globalThis.__settingsApi=async(path,options)=>{
    if(path.includes('/models'))return {provider:'claude',live:true,text:[{id:'claude-opus-5-6',price:{input_per_million:4,output_per_million:20}}],audio:[]};
    if(options?.method!=='PUT')return view(version);
    sent.push(options.body);
    if(options.body.expected_version!==version)throw Object.assign(new Error('设置已在别处改过'),{status:409,code:'VERSION_CONFLICT'});
    return view(version+1);
  };
  await store.loadProviders();
  page.fire('click',F,{aiDo:'edit-feature',id:'recording'});await tick();
  assert.match(page.features(),/type="submit"[^>]* disabled>保存/,'没改过不能存');
  page.fire('change',F,{aiPick:'provider',feature:'recording',index:'0'},{value:'claude'});await tick();
  assert.match(page.features(),/claude-opus-5-6（\$4 \/ \$20）/);
  version=5;await store.loadProviders();
  assert.match(page.features(),/<option value="claude" selected>/);
  version=6;page.fire('submit',F,{feature:'recording'});await tick();await tick();
  assert.match(page.features(),/别处刚改过，已读到最新的/);assert.match(page.features(),/<option value="claude" selected>/);
  page.fire('submit',F,{feature:'recording'});await tick();
  assert.deepEqual(sent.at(-1),{expected_version:6,routes:{recording:{providers:[{provider:'claude',model:''},{provider:'openai',model:''}],effort:''}}});
  assert.match(page.features(),/已保存/);assert.doesNotMatch(page.features(),/data-ai-form="feature"/);
});

test('额度没存的数字重画不丢，只交改过的格子',async()=>{
  const sent=[];
  globalThis.__settingsApi=async(path,options)=>{if(options)sent.push([path,options.body]);return view(2);};
  await store.loadProviders();
  page.fire('click',K,{aiDo:'account',provider:'openai',id:''});
  page.type(K,{aiForm:'account',provider:'openai'},'quota_usd','12.5');
  await store.loadProviders();
  assert.match(page.keys(),/name="quota_usd"[^>]*\s+value="12\.5"/);
  page.fire('submit',K,{aiForm:'calibrate',provider:'openai'});await tick();
  assert.match(page.keys(),/请填官网上看到的余额/);assert.equal(sent.length,0);
  page.fire('submit',K,{aiForm:'account',provider:'openai'});await tick();
  assert.deepEqual(sent,[['/ai-providers/settings',{expected_version:2,accounts:{openai:{quota_usd:12.5}}}]]);
});

test('额度表单开着时别处改了上限：没动过的格子跟上最新的；同一格两边都改过先说清楚，再点一次才存',async()=>{
  const sent=[];let version=1,saved={quota_usd:null,reset_day:null,cap_usd:null};
  const latest=()=>{const page=view(version);Object.assign(page.providers[0].account,saved);return page;};
  globalThis.__settingsApi=async(path,options)=>{
    if(options?.method!=='PUT')return latest();
    if(options.body.expected_version!==version)throw Object.assign(new Error('设置已在别处改过'),{status:409,code:'VERSION_CONFLICT'});
    sent.push(options.body.accounts.openai);version++;saved={...saved,...options.body.accounts.openai};return latest();
  };
  const submit=async()=>{page.fire('submit',K,{aiForm:'account',provider:'openai'});await tick();await tick();};
  const change=(name,value)=>page.type(K,{aiForm:'account',provider:'openai'},name,value);
  await store.loadProviders();page.fire('click',K,{aiDo:'account',provider:'openai',id:''});change('quota_usd','20');
  // 别的设备设了上限；这边测过一次钥匙，手里的版本已经是最新的。
  saved={...saved,cap_usd:7,reset_day:5};version=2;await store.loadProviders();
  await submit();
  assert.deepEqual(sent,[{quota_usd:20}]);assert.deepEqual(saved,{quota_usd:20,reset_day:5,cap_usd:7},'别处设的上限还在');
  page.fire('click',K,{aiDo:'account',provider:'openai',id:''});change('cap_usd','9');
  saved={...saved,cap_usd:3};version=9;
  await submit();assert.equal(sent.length,1);assert.match(page.keys(),/别处刚改过：每月上限改成了 3。要用你填的就再点一次保存/);
  assert.match(page.keys(),/name="cap_usd"[^>]*\s+value="9"/,'填的还在');
  await submit();assert.deepEqual(sent.at(-1),{cap_usd:9});
  page.fire('click',K,{aiDo:'account',provider:'openai',id:''});await submit();
  assert.equal(sent.length,2);assert.match(page.keys(),/没有改动/);
  page.fire('click',K,{aiDo:'account',provider:'openai',id:''});
});

test('改功能时别处先存了别的：就算这边已经读到新版本，也先说清楚再存',async()=>{
  const sent=[];let version=20;
  const latest=picked=>{const page=view(version);if(picked)Object.assign(page.features[0],{custom:true,
    providers:[{provider:'gemini',name:'Gemini',model:'',effective_model:'g',has_key:true}]});return page;};
  let other=false;
  globalThis.__settingsApi=async(path,options)=>{if(options?.method==='PUT'){sent.push(options.body);version++;}
    return path.includes('/models')?{live:true,text:[],audio:[]}:latest(other);};
  await store.loadProviders();
  page.fire('click',F,{aiDo:'edit-feature',id:'recording'});await tick();
  page.fire('change',F,{aiPick:'provider',feature:'recording',index:'0'},{value:'claude'});await tick();
  other=true;version=21;await store.loadProviders();
  page.fire('submit',F,{feature:'recording'});await tick();
  assert.equal(sent.length,0);assert.match(page.features(),/别处刚改过，现在是：Gemini。要用你选的就再点一次保存/);
  assert.match(page.features(),/<option value="claude" selected>/);
  page.fire('submit',F,{feature:'recording'});await tick();assert.equal(sent.length,1);
});

test('保存用量设置时又打了几个字：留着，还能再存；每个功能的选择不跟着交上去',async()=>{
  const blank={daily_limit:30,features:{todo:{model:'gpt-4o-mini',effort:''}}},sent=[];
  let finish;globalThis.__settingsApi=(path,options)=>options?.method==='PUT'?new Promise(resolve=>{
    sent.push(options.body);finish=()=>resolve({settings:{...blank,...options.body}});}):Promise.resolve({account:'V字',settings:blank,usage:{}});
  await review.loadReviewAi('V字',{force:true});
  const type=value=>review.reviewAiInput({dataset:{aiSetting:'vocabulary'},value});
  type('小黑');const first=review.saveReviewAiSettings();type('小黑、观鸟');finish();await first;
  assert.equal(review.reviewAiView().draft.vocabulary,'小黑、观鸟');assert.equal(review.reviewAiView().dirty,true);
  const second=review.saveReviewAiSettings();finish();await second;
  assert.equal(review.reviewAiView().dirty,false);assert.equal(review.reviewAiView().data.settings.vocabulary,'小黑、观鸟');
  assert.deepEqual(sent,[{daily_limit:30,vocabulary:'小黑'},{daily_limit:30,vocabulary:'小黑、观鸟'}]);
});

test('每家赠额参考和功能使用方式独立保存，开启自动不改原有顺序或强度',async()=>{
  const sent=[];let version=30,on=false,gift=null;
  const latest=()=>{
    const data=view(version);
    data.providers[0].resources=[];data.providers[0].account.gift_usd=gift;
    Object.assign(data.features[0],{id:'todo',name:'测试功能',automatic:{enabled:on,reason:'没有已核实的来源'}});
    return data;
  };
  globalThis.__settingsApi=async(path,options)=>{
    if(path.includes('/models'))return {live:true,text:[],audio:[]};
    if(options?.method==='PUT'){
      const body=options.body;sent.push(body);version++;
      if(body.accounts)gift=body.accounts.openai.gift_usd;
      if(body.automatic)on=body.automatic.todo;
    }
    return latest();
  };
  await store.loadProviders();
  page.fire('click',K,{aiDo:'account',provider:'openai'});
  page.type(K,{aiForm:'account',provider:'openai'},'gift_usd','19.75');
  assert.match(page.keys(),/刷新状态/);
  page.fire('click',K,{aiDo:'reload'});await tick();
  assert.match(page.keys(),/name="gift_usd"[^>]*value="19.75"/);
  page.fire('submit',K,{aiForm:'account',provider:'openai'});await tick();
  assert.match(page.keys(),/每月参考 \$19.75/);
  page.fire('click',F,{aiDo:'edit-feature',id:'todo'});await tick();
  page.fire('change',F,{aiPick:'mode',feature:'todo'},{value:'auto'});
  assert.match(page.features(),/自动选用（不额外付费）/);
  page.fire('submit',F,{feature:'todo'});await tick();
  assert.match(page.features(),/自动选用已暂停 · 没有已核实的来源/);
  page.fire('click',F,{aiDo:'edit-feature',id:'todo'});
  page.fire('change',F,{aiPick:'mode',feature:'todo'},{value:'manual'});
  page.fire('submit',F,{feature:'todo'});await tick();
  assert.match(page.features(),/按原顺序 · 可能扣费/);
  assert.deepEqual(sent,[{expected_version:30,accounts:{openai:{gift_usd:19.75}}},{expected_version:31,automatic:{todo:true}},
    {expected_version:32,automatic:{todo:false}}]);
});

test('换登录后旧保存的回包不打断新一轮读取，也不写入新的用量和常用词',async()=>{
  const {runtime}=await import('../web/core/state.mjs');
  let old,latest,words;
  globalThis.__settingsApi=(path,options)=>{
    if(path==='/review/ai/settings')return new Promise(resolve=>{words=resolve;});
    if(path.startsWith('/review/ai?'))return Promise.resolve({account:'A',settings:{daily_limit:23,vocabulary:''},usage:{}});
    return new Promise(resolve=>{if(options?.method==='PUT')old=resolve;else latest=resolve;});
  };
  page.fire('click',K,{aiDo:'account',provider:'openai'});
  page.type(K,{aiForm:'account',provider:'openai'},'gift_usd','12.34');
  page.fire('click',F,{aiDo:'edit-feature',id:'todo'});
  const first=store.sendProviders('old','/settings',{automatic:{todo:true}},'PUT');
  await review.loadReviewAi('A',{force:true});
  review.reviewAiInput({dataset:{aiSetting:'vocabulary'},value:'旧的常用词'});
  const pending=review.saveReviewAiSettings();
  runtime.sessionEpoch++;
  const next=store.loadProviders();
  old(view(41));words({settings:{daily_limit:12,vocabulary:'旧的常用词'}});
  await assert.rejects(first,{stale:true});await pending;
  latest(view(9));await next;
  assert.equal(store.providerBox().view.version,9);
  assert.equal(store.providerBox().loading,false);
  assert.equal(review.reviewAiView().data,undefined);
  assert.doesNotMatch(page.keys(),/12\.34|data-ai-form="account"/);
  assert.doesNotMatch(page.features(),/data-ai-form="feature"/);
});
