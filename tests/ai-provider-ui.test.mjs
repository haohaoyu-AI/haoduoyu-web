import test from 'node:test';
import assert from 'node:assert/strict';
import {costText,renderProviderCards,usd} from '../web/pages/ai-provider-cards.mjs';
import {modelLabel,renderFeatureRows} from '../web/pages/ai-feature-rows.mjs';
import {pickProvider} from '../web/ai-feature-settings.mjs';
import {renderAiSettings} from '../web/pages/review-ai.mjs';

const usage={calls:0,input_tokens:0,output_tokens:0,minutes:0,unpriced_calls:0,estimated_usd:null,models:[]};
const account=(more={})=>({quota_usd:null,reset_day:null,cap_usd:null,calibration:null,period:{start:'2026-12-01',end:'2026-12-31',resets_on:'2027-01-01'},
  remaining_usd:null,remaining_percent:null,low:false,over_cap:false,estimated:true,note:'按公开价目估算，不含在别处用掉的',...more,usage:{...usage,...more.usage}});
const key=(last4,more={})=>({id:'k'+last4,note:'',last4,builtin:false,state:'ok',state_text:'可用',retry_minutes:null,usage:{calls:0,estimated_usd:null},...more});
const card=(provider,keys=[],more={})=>({id:provider,provider,name:{openai:'OpenAI',claude:'Claude',gemini:'Gemini'}[provider]||provider,keys,
  state:keys[0]?.state||'none',state_text:keys[0]?.state_text||'还没有钥匙',exhausted:false,builtin:null,account:account(),
  billing_url:'https://example.test/billing',...more});
const ui=(more={})=>({form:null,tested:{},accounts:{},messages:{},folds:{},...more});
const box=(providers,more={})=>({view:{version:1,providers,features:[],info:[],notices:[],...more},error:'',busy:'',models:{}});
const three=(openai=[],claude=[],gemini=[])=>[card('openai',openai),card('claude',claude),card('gemini',gemini)];

test('打开只见服务、费用和异常。展开修改后可添加或替换钥匙，重画时保留表单',()=>{
  const card1=card('openai',[key('a1b2')],{account:account({usage:{calls:3,estimated_usd:2.5},low:true})});
  const html=renderProviderCards(box([card1]),ui());
  assert.match(html,/data-ai-fold="provider:openai">/);
  const summary=html.split('</summary>')[0];
  assert.match(summary,/OpenAI[\s\S]*可用[\s\S]*约 \$2.50[\s\S]*估算余额偏低/);
  assert.doesNotMatch(summary,/a1b2|校准|上移|删除|测试/);
  assert.match(renderProviderCards(box([card1]),ui({folds:{'provider:openai':true}})),/data-ai-fold="provider:openai" open>/);
});

test('一把钥匙都没有：展开后都能添加，别的服务收着',()=>{
  const html=renderProviderCards(box(three()),ui());
  assert.deepEqual([...html.matchAll(/data-ai-provider="(\w+)"/g)].map(match=>match[1]),['openai','claude','gemini']);
  assert.equal(html.match(/>添加钥匙</g).length,3);
  assert.match(html,/<details class="ai-others" data-ai-fold="others"><summary>/);
  assert.doesNotMatch(html,/\$0|用量|官网看余额/);
});

test('钥匙只给末 4 位；用不了的写明原因和多久再试；真用完了写「已用完」',()=>{
  const quota=key('c1aD',{state:'quota',state_text:'额度用完，约 12 分钟后再试'});
  const html=renderProviderCards(box([card('openai',[key('a1b2',{note:'<b>平时'}),key('77xy')]),card('claude',[quota],{exhausted:true,
    account:account({quota_usd:10,remaining_usd:4,remaining_percent:40})}),card('gemini')]),ui());
  assert.match(html,/•••• a1b2<\/b><span>&lt;b&gt;平时/);
  assert.match(html,/is-bad">已用完<\/span>/);assert.match(html,/额度用完，约 12 分钟后再试/);
  assert.match(html,/估算剩余<\/span><b>已用完<\/b>/,'服务商说用完了，就不照估算写还剩多少');
  assert.equal(html.match(/data-ai-do="up"/g).length,1,'第一把不用上移');
});

test('估算剩余写明是估算；不到 20% 提醒；没有价目的不写成 0 元',()=>{
  const low=account({quota_usd:10,remaining_usd:1.5,remaining_percent:15,low:true,usage:{calls:9,estimated_usd:8.5,unpriced_calls:2,
    models:[{...usage,model:'gpt-new',calls:2,input_tokens:12000,output_tokens:300,unpriced_calls:2}]}});
  const html=renderProviderCards(box([card('openai',[key('a1b2')],{account:low}),card('claude'),card('gemini')]),ui());
  assert.match(html,/估算剩余<\/span><b>\$1\.50（15%）/);assert.match(html,/不到 20% 了/);assert.match(html,/不含在别处用掉的/);
  assert.match(html,/9 次 · 约 \$8\.50 · 另有 2 次未计价/);assert.match(html,/gpt-new<\/b><span>2 次 · 未计价/);
  assert.equal(costText({...usage,calls:3}),'3 次 · 未计价');
  // 剩余旁边说清楚没算上的；全都没价目时不给百分比。
  const left=more=>renderProviderCards(box([card('openai',[key('a1b2')],{account:account({quota_usd:20,remaining_usd:20,...more})})]),ui());
  assert.match(left({remaining_percent:null,remaining_excludes:40}),/<b>\$20<\/b>[\s\S]*没算上 40 次未计价的，实际会更少/);
  assert.doesNotMatch(left({remaining_percent:null,remaining_excludes:40}),/<progress|%/);
  assert.doesNotMatch(left({remaining_percent:100,remaining_excludes:0}),/没算上/);
  const twin=renderProviderCards(box([card('compatible:api.openai.com',[key('zz99')],{provider:'compatible',account:account({id:'openai',cap_usd:3})})]),ui());
  assert.match(twin,/和 OpenAI 是同一个账号，用量和上限看那张卡/);assert.doesNotMatch(twin,/data-ai-do="account"/);
  assert.equal(costText({...usage,calls:3,estimated_usd:0}),'3 次 · 不到 $0.01');
  assert.equal(usd(12),'$12');
});

test('内置钥匙在用时，加 OpenAI 提醒会停用内置的，加 Claude 不提',()=>{
  const builtin=[card('openai',[key(null,{id:null,builtin:true})],{builtin:{configured:true,active:true}}),card('claude'),card('gemini')];
  const adding=provider=>renderProviderCards(box(builtin),ui({form:{kind:'add',provider}}));
  assert.match(adding('openai'),/服务器内置的 OpenAI、Gemini 钥匙会停用/);
  assert.match(adding('gemini'),/服务器内置的 OpenAI、Gemini 钥匙会停用/);
  assert.doesNotMatch(adding('claude'),/会停用/);
  assert.match(adding('openai'),/服务器内置<\/b>/);assert.doesNotMatch(adding('openai'),/data-ai-do="(?:replace|delete)"/);
});

const choice=(provider,reason='')=>({provider,name:{openai:'OpenAI',claude:'Claude',gemini:'Gemini',compatible:'OpenAI 兼容'}[provider],allowed:!reason,reason});
const feature=(id,providers,more={})=>({id,name:id,capability:'text',live:true,fixed:false,custom:true,effort_supported:true,effort:'',
  providers:providers.map(provider=>({provider,name:choice(provider).name,model:'',effective_model:provider+'-default',has_key:true})),
  choices:['openai','claude','gemini','compatible'].map(item=>choice(item)),now:{provider:providers[0],model:'',effort:''},...more});
const rows=(features,providers,more={})=>renderFeatureRows(box(providers,{features,info:[{id:'widget',name:'桌面挂件的短语音',text:'用 Google 语音识别，不用这里的钥匙'}]}),
  {drafts:{},messages:{},dirty:()=>false,...more});

test('每个功能先写现在用谁；首选用不了时说清楚原因和换成了谁；没启用的不列',()=>{
  const cards=[card('openai',[key('a1b2')]),card('claude',[key('c1aD',{state:'quota',state_text:'额度用完，约 12 分钟后再试'})]),card('gemini')];
  const html=rows([feature('todo',['claude','openai'],{now:{provider:'openai',model:'',effort:''}}),feature('diary',['openai'],{live:false}),
    feature('recording',['claude'],{now:null}),feature('body',['openai'],{off:false})],cards);
  assert.match(html,/Claude · claude-default<\/b>[\s\S]*备用：OpenAI · openai-default[\s\S]*Claude 额度用完，现在用 OpenAI/);
  assert.match(html,/现在用不了：Claude 额度用完/);
  const both=[card('openai',[key('a1b2',{state:'invalid',state_text:'钥匙无效'})]),cards[1],cards[2]];
  assert.match(rows([feature('todo',['claude','openai'],{now:null})],both),/现在用不了：Claude 额度用完，OpenAI 钥匙无效</);
  assert.doesNotMatch(html,/data-ai-feature-row="diary"/);
  assert.match(html,/桌面挂件的短语音[\s\S]*用 Google 语音识别/);
  // 一把钥匙都没有时只说一次，不让每一行都报错。
  const bare=rows([feature('todo',[],{now:null}),feature('body',[],{now:null})],three());
  assert.equal(bare.match(/还没有钥匙/g).length,1);assert.doesNotMatch(bare,/data-ai-do="edit-feature"/);
});

test('选单：不能用的写明原因并禁用，没有钥匙的不能选，待办能全部关闭',()=>{
  const cards=[card('openai',[key('a1b2')]),card('claude',[key('c1aD')]),card('gemini')];
  const speech=feature('transcribe',['openai'],{capability:'audio',effort_supported:false,
    choices:[choice('openai'),choice('claude','Claude 不支持语音输入'),choice('gemini'),choice('compatible','这类服务只用来处理文字')]});
  const html=rows([speech],cards,{drafts:{transcribe:{providers:[{provider:'openai',model:''}],effort:'',off:false}}});
  assert.match(html,/<option value="claude" disabled>Claude（Claude 不支持语音输入）/);
  assert.match(html,/<option value="gemini" disabled>Gemini（还没有钥匙）/);
  assert.equal(html.match(/data-ai-pick="provider"/g).length,2,'能用两家，就一个首选一个备用');
  assert.doesNotMatch(html,/data-ai-pick="effort"/);
  const off=rows([feature('todo',['openai'])],cards,{drafts:{todo:{providers:[],effort:'',off:true}}});
  assert.match(off,/checked>全部关闭（待办按原文添加）/);assert.doesNotMatch(off,/data-ai-pick="provider"/);
});

test('换首选时原来的留作备用；备用选「不用」就去掉；价格跟在模型后面',()=>{
  const now=[{provider:'openai',model:'gpt-4o-mini'},{provider:'gemini',model:''}],names=list=>list.map(item=>item.provider);
  assert.deepEqual(pickProvider(now,0,'claude'),[{provider:'claude',model:''},...now]);
  assert.deepEqual(names(pickProvider(now,0,'gemini')),['gemini','openai']);
  assert.deepEqual(names(pickProvider(now,1,'')),['openai']);
  assert.deepEqual(names(pickProvider(now,2,'claude')),['openai','gemini','claude']);
  assert.equal(modelLabel({id:'gpt-4o-transcribe',price:{per_minute:.006}}),'gpt-4o-transcribe（$0.006/分钟）');
  assert.equal(modelLabel({id:'gpt-new',price:null}),'gpt-new（未计价）');
});

test('用量与上限：今天用了几次、常用词、最近运行写明真正用的那家',()=>{
  const data={settings:{daily_limit:30,vocabulary:'小黑'},usage:{used:2,limit:30},transcription:{minutes:12},runs:[
    {id:'1',feature:'todo',provider:'openai',model:'gpt-4o-mini',status:'succeeded',input_tokens:900,output_tokens:60,notice:'Claude 额度已用完，已改用 OpenAI'},
    {id:'2',feature:'recording',provider:null,model:'old',status:'failed',message:'<x>'}]};
  const html=renderAiSettings({status:'ready',data,messages:{}},{notices:[{id:'n',text:'Claude 额度已用完，已改用 OpenAI',at:'2026-12-22T04:00:00Z'}]});
  assert.match(html,/今天用了 <b>2<\/b> \/ 30 次，本月录音转文字约 12 分钟/);
  assert.match(html,/OpenAI · gpt-4o-mini · 输入 900 \/ 输出 60<\/small><p class="">Claude 额度已用完/);
  assert.match(html,/失败[\s\S]*&lt;x&gt;/);assert.match(html,/<details id="ai-runs"[^>]*><summary>最近运行/);
  assert.doesNotMatch(html,/<table|<select/);
});

test('赠额、余额核实、网站估算和 CLI 分列，同平台的直聊连接只显示一次',()=>{
  const api={kind:'api',model:'gpt-test',features:['普通文字'],verified:true,remaining:3.5,checked_at:Date.now(),expires_at:Date.now()+3600000};
  const direct={kind:'cli',verified:false,reported:true,model:'cli-test',features:[]};
  const cards=three();Object.assign(cards[0],{resources:[api,direct,{...direct,model:'cli-next'}],account:account({gift_usd:17})});
  cards[1].resources=[];cards[2].resources=[{...api,kind:'cli',model:'gemini-test',remaining:8}];
  const html=renderProviderCards(box(cards),ui({accounts:{openai:{gift_usd:'17'}}}));
  assert.match(html,/API 赠额[\s\S]*每月参考 \$17[\s\S]*已核实余额 · \$3.50[\s\S]*有效至[\s\S]*适用 · 普通文字/);
  assert.equal(html.match(/直聊已连接 · 自动使用待核实/g)?.length,1);
  assert.doesNotMatch(html,/cli-test|cli-next/);
  assert.match(html,/网站估算/);assert.match(html,/余额和有效期未知/);
  assert.match(html,/CLI 订阅[\s\S]*已核实余额 · 8 单位/);
  assert.match(html,/name="gift_usd"/);assert.match(html,/不能证明到账/);
});

test('没有 API 钥匙时可以在自动模式指定已核实的 CLI 模型，只有直聊报到的不能选',()=>{
  const cards=three(),item=feature('todo',[],{now:null,automatic:{enabled:true}});
  cards[0].resources=[{kind:'cli',model:'gpt-eligible',verified:true,features:['todo']}];
  cards[1].resources=[{kind:'cli',model:'claude-chat',reported:true,verified:false,features:[]}];
  const html=rows([item],cards,{drafts:{todo:{automatic:true,providers:[{provider:'openai',model:''}]}}});
  assert.match(html,/value="gpt-eligible"/);assert.doesNotMatch(html,/claude-chat/);
  assert.match(html,/value="claude" disabled/);assert.doesNotMatch(html,/每百万 token/);
});
