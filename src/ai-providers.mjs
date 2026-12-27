// 「API 管理」页的接口：几家服务的钥匙、每个功能用哪家、额度和上限、换了哪家的提醒。
// 旧的 /ai-keys 和 /review/ai/settings 照旧给老客户端用，这里的内容不会出现在那边。
import {bodyFor,fail} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {limitNoteWrites,noteEditor} from './public-note-access.mjs';
import {availableKeys,editProviderKeys,lostId,providerKeys,routedKeys,testKey} from './ai-keys.mjs';
import {closeNotices,listNotices,markNoticesSeen} from './ai-notices.mjs';
import {CLAUDE_MODELS,claudeHeaders,claudeModelsUrl} from './claude-ai.mjs';
import {chooseResource,readResources,resourceOwner,resourceView} from './ai-resources.mjs';
import {AI_FEATURES,AUTO_FEATURES,PROVIDER_NAMES,canServe,checkAccount,cleanAccount,captionHours,cleanRoute,queueProviderSettings,readProviderSettings,
  unavailableReason} from './ai-provider-settings.mjs';
import {accountId,accountOf,accountView,cappedAccounts,modelPrice,pricedModels,serviceOf,speechModels,spentMicros,usageKey,usageSince} from './ai-usage.mjs';
import {effortFor,queueReviewSettings,reviewAiChoice,reviewAiSettings,routedModel} from './review-ai.mjs';
import {realtimeTranscriptionSession} from './speech-realtime.mjs';
import {captionSeconds} from './speech-captions.mjs';

const json=(data,status=200)=>Response.json({data},{status,headers:{'Cache-Control':'no-store'}});
const invalid=message=>{throw fail(400,'VALIDATION_ERROR',message);};
const BILLING={openai:'https://platform.openai.com/settings/organization/billing',claude:'https://platform.claude.com/settings/billing',
  gemini:'https://aistudio.google.com/billing'};
const STATE_WORDS={none:'还没有钥匙',ok:'可用',quota:'额度用完',invalid:'钥匙无效',denied:'钥匙没有权限',busy:'暂时限流',cap:'到了每月上限'};
const NOTE='按公开价目估算，不含在别处用掉的';
// 只作说明，不用这里的钥匙，也不能选。
const INFO=[{id:'widget',name:'桌面挂件的短语音',text:'用 Google 语音识别，不用这里的钥匙'},
  {id:'short_voice',name:'不到一分钟的语音',text:'先用 Google 语音识别，没转成时才用「录音转文字」选的服务'}];
function stateText({state,retry_minutes:minutes}) {
  const words=STATE_WORDS[state]||STATE_WORDS.busy;
  if(state==='quota')return words+(minutes?`，约 ${minutes} 分钟后再试`:'，下次用时会再试');
  return ['busy','denied'].includes(state)&&minutes?`${words}，约 ${minutes} 分钟后再试`:words;
}
/** 一家服务总的状态：有一把能用就算能用。 */
function overall(keys,over) {
  if(!keys.length)return {state:'none',retry_minutes:null};
  if(over)return {state:'cap',retry_minutes:null};
  return keys.find(key=>key.state==='ok')||[...keys].sort((a,b)=>(a.retry_minutes??0)-(b.retry_minutes??0)).find(key=>key.state!=='invalid')||keys[0];
}
function providerView(id,type,keys,context) {
  const account=accountView(accountId(id),context.settings.accounts[accountId(id)],context.rows),{key_usage:used,...view}=account;
  const own=keys.filter(entry=>serviceOf(entry)===id).map(entry=>{
    const key=context.held.view(entry),spent=used.find(item=>item.key===usageKey(entry.id));
    // 内置钥匙不给末 4 位，和旧接口一致。
    return {...key,last4:key.builtin?null:key.last4,state_text:stateText(key),usage:{calls:spent?.calls??0,estimated_usd:spent?.estimated_usd??null}};
  });
  const now=overall(own,account.over_cap),configured=context.held.builtin.some(entry=>entry.type===type);
  return {id,provider:type,name:type==='compatible'?id.slice('compatible:'.length):PROVIDER_NAMES[type],keys:own,state:now.state,
    ...(type==='compatible'?{}:{resources:resourceView(context.resources,type)}),
    state_text:stateText(now),retry_minutes:now.retry_minutes??null,exhausted:own.length>0&&own.every(key=>key.state==='quota'),
    builtin:type==='compatible'?null:{configured,active:configured&&context.held.builtinActive},account:{...view,note:NOTE},billing_url:BILLING[type]||null};
}
async function featureView(db,env,owner,id,context) {
  const spec=AI_FEATURES[id],textual=spec.capability==='text',saved=context.settings.routes[id]||null;
  let order,modelOf,automatic,effort='',off=false,route=saved;
  if(textual) {
    const choice=await reviewAiChoice(db,owner,env,id,{},{settings:context.old,providerSettings:context.settings,keys:context.held});
    off=choice.model==='off';order=choice.order;effort=choice.effort;
    if(AUTO_FEATURES.includes(id)) {
      const bound=context.settings.automatic[id];
      const {row,reason}=bound&&bound!==owner?{reason:'需要本人重新确认'}:chooseResource(context.resources,id,choice,context.held);
      automatic={enabled:Boolean(bound),reason:reason||'',next:row?{kind:row.kind,provider:row.provider,model:row.model,
        effort:effortFor(id,{type:row.provider},effort)}:null};
    }
    // 关掉时，下面仍列出重新打开以后会用的。
    modelOf=off&&saved?entry=>routedModel(saved,id,entry,env):off?entry=>routedModel(null,id,entry,env):choice.modelOf;
    if(off&&saved){order=await routedKeys(db,env,saved,context.held);effort=saved.effort;}
  }else {
    order=await (saved?routedKeys(db,env,saved,context.held):availableKeys(db,env,'openai',context.held));
    order=order.filter(entry=>canServe(spec.capability,entry.type));
    const usual={openai:id==='realtime'?realtimeTranscriptionSession(env).audio.input.transcription.model:env.OPENAI_TRANSCRIBE_MODEL||'gpt-4o-transcribe',
      gemini:env.GEMINI_FLASH_MODEL||'gemini-3.1-flash-lite'};
    modelOf=entry=>route?.providers.find(item=>item.provider===entry.type)?.model||usual[entry.type];
  }
  const types=saved?saved.providers.map(item=>item.provider):[...new Set(order.map(entry=>entry.type))];
  // 实时字幕出的问题单独记，见 ai-keys.mjs。
  const resting=key=>context.held.troubles.get(key)?.until>Date.now();
  const ready=entry=>!resting(entry.id)&&!(id==='realtime'&&resting('realtime:'+entry.id))&&!context.capped.has(accountOf(entry));
  const next=off?null:order.find(entry=>ready(entry)&&!(saved&&resting(lostId(id,entry))))||order.find(ready);
  return {id,name:spec.name,capability:spec.capability,live:spec.live,fixed:Boolean(spec.fixed),custom:Boolean(saved),...(id==='todo'?{off}:{}),
    ...(id==='recording'?{auto_organize:Boolean(context.settings.auto_organize)}:{}),
    ...(id==='realtime'?{cloud_captions:{...context.settings.cloud_captions,used_minutes:Math.ceil(context.captionUsed/60),
      price_per_minute:modelPrice('openai','gpt-live-transcribe').per_minute}}:{}),
    effort_supported:spec.effort,effort,
    providers:types.map(type=>{
      const entry=order.find(item=>item.type===type);
      return {provider:type,name:PROVIDER_NAMES[type],model:saved?.providers.find(item=>item.provider===type)?.model||'',
        effective_model:entry||type!=='compatible'?modelOf(entry||{type}):null,has_key:Boolean(entry)};
    }),
    choices:Object.keys(PROVIDER_NAMES).map(type=>({provider:type,name:PROVIDER_NAMES[type],allowed:!unavailableReason(id,type),
      reason:unavailableReason(id,type)})),
    ...(automatic?{automatic}:{}),now:automatic?.enabled?automatic.next:next?{provider:next.type,model:modelOf(next),effort:effortFor(id,next,effort)}:null};
}
async function view(db,env,owner,actor) {
  const store=storeFor(db),[settings,held]=await Promise.all([readProviderSettings(db),providerKeys(db,env)]);
  // 上一期最早从上个月开始；校准过的从校准那个月读起。
  const days=[beijingDay(Date.now()-31*86400000),...Object.values(settings.accounts).map(value=>value.calibration?.day).filter(Boolean)].sort();
  const [rows,old,notices,captionUsed]=await Promise.all([usageSince(store,days[0].slice(0,7)),reviewAiSettings(db,owner),listNotices(db),
    captionSeconds(store)]);
  const context={settings,held,rows,old,captionUsed,capped:await cappedAccounts(db,settings,Date.now(),rows)};
  context.resources=await readResources(db,owner,env,held,context.capped,actor);
  const entries=held.builtinActive?[...held.builtin,...held.entries]:held.entries;
  const hosts=new Set([...entries.filter(entry=>entry.type==='compatible').map(serviceOf),
    ...Object.keys(settings.accounts).filter(id=>id.startsWith('compatible:'))]);
  const features=[];
  for(const id of Object.keys(AI_FEATURES))features.push(await featureView(db,env,owner,id,context));
  return {version:settings.version,providers:[...['openai','claude','gemini'].map(type=>providerView(type,type,entries,context)),
    ...[...hosts].map(id=>providerView(id,'compatible',entries,context))],features,info:INFO,notices};
}

const TEXT_MODEL=/^(?:gpt-|o\d|chatgpt-)/,NOT_TEXT=/(audio|realtime|tts|transcribe|image|embedding|moderation|search|instruct|codex)/;
const newest=ids=>[...new Set(ids)].sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})).slice(0,80);
/** 只读模型列表，不花钱。读不到时给出认识的几个，live 为 false。 */
async function models(db,env,provider) {
  if(!['openai','claude','gemini'].includes(provider))invalid('服务名无效');
  const held=await providerKeys(db,env),entry=[...(held.builtinActive?held.builtin:[]),...held.entries].find(item=>item.type===provider);
  let text=provider==='claude'?[...CLAUDE_MODELS]:pricedModels(provider),live=false;
  if(entry) {
    const [url,headers]=provider==='claude'?[claudeModelsUrl(100),claudeHeaders(entry.key)]:provider==='openai'?
      ['https://api.openai.com/v1/models',{Authorization:'Bearer '+entry.key}]:
      ['https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',{'x-goog-api-key':entry.key}];
    try {
      const response=await (env.REVIEW_AI_FETCH||fetch)(url,{headers,redirect:'manual',signal:AbortSignal.timeout(10000)});
      if(response.ok) {
        const data=await response.json(),list=Array.isArray(data?.data)?data.data:Array.isArray(data?.models)?data.models:[];
        const ids=list.filter(item=>provider!=='gemini'||item?.supportedGenerationMethods?.includes?.('generateContent'))
          .map(item=>String(item?.id??item?.name??'').replace(/^models\//,'')).filter(id=>/^[A-Za-z0-9][\w.:-]{0,99}$/.test(id)&&
            (provider==='openai'?TEXT_MODEL.test(id)&&!NOT_TEXT.test(id):provider==='claude'?/^claude-/.test(id):
              /^gemini-/.test(id)&&!/(image|tts|audio|live|embedding|robotics|computer-use)/i.test(id)));
        if(ids.length){text=provider==='claude'?ids.slice(0,80):newest(ids);live=true;}
      }else await response.body?.cancel?.().catch(()=>{});
    }catch { /* 用认识的几个。 */ }
  }
  const priced=id=>({id,price:modelPrice(provider,id)});
  const audio=provider==='openai'?speechModels('openai').filter(id=>!/live/.test(id)):provider==='gemini'?text:[];
  return {provider,live,text:text.map(priced),audio:audio.map(priced)};
}

const legacyModel=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
// 旧设置里也写一份最接近的选择：退回旧版本时照样按主人的意思用。Claude 的模型名不写进去，旧代码会把它发给别家。
async function legacyChoice(store,env,feature,route) {
  const item=route.providers.find(entry=>entry.provider!=='claude');
  if(!item)return {model:'',effort:route.effort};
  const entry=item.provider==='compatible'?(await availableKeys(store.db,env)).find(key=>key.type==='compatible'):{type:item.provider};
  const model=entry?routedModel(route,feature,entry,env):'';
  return {model:legacyModel.test(model||'')?model:'',effort:route.effort};
}
async function saveSettings(db,env,owner,input,actor) {
  if(Object.keys(input).some(key=>!['expected_version','routes','accounts','todo_off','auto_organize','cloud_captions',
    'cloud_captions_hours','automatic'].includes(key)))invalid('请求字段无效');
  for(const key of ['routes','accounts','automatic'])if(input[key]!==undefined&&(!input[key]||typeof input[key]!=='object'||Array.isArray(input[key])))invalid('请求字段无效');
  for(const key of ['todo_off','auto_organize','cloud_captions'])if(input[key]!==undefined&&typeof input[key]!=='boolean')invalid('请求字段无效');
  if(input.cloud_captions_hours!==undefined&&captionHours(input.cloud_captions_hours)===null)invalid('每月最多请填 1 到 300 小时');
  await mutate(db,async store=>{
    const settings=await readProviderSettings(db,store),old=await reviewAiSettings(db,owner),features={...old.features};
    if(input.expected_version!==settings.version)throw fail(409,'VERSION_CONFLICT','设置已在别处改过，请刷新后再改');
    if(input.automatic&&!resourceOwner(owner,env,actor))throw fail(403,'FORBIDDEN','请由本人登录后修改自动选用');
    for(const [id,on] of Object.entries(input.automatic||{})) {
      if(!AUTO_FEATURES.includes(id)||typeof on!=='boolean')invalid('自动选用设置无效');
      if(on)settings.automatic[id]=owner;
      else delete settings.automatic[id];
    }
    const wasOff=old.features.todo.model==='off',off=input.todo_off??wasOff;
    for(const [name,value] of Object.entries(input.routes||{})) {
      if(value===null) {
        delete settings.routes[name];
        if(settings.before[name]){features[name]=settings.before[name];delete settings.before[name];}
        continue;
      }
      const route=cleanRoute(name,value);
      if(AI_FEATURES[name].capability==='text') {
        settings.before[name]??=features[name].model==='off'?{...features[name],model:''}:features[name];
        features[name]=await legacyChoice({db},env,name,route);
      }
      settings.routes[name]=route;
    }
    if(off)features.todo={...features.todo,model:'off'};
    else if(features.todo.model==='off')features.todo=settings.routes.todo?await legacyChoice({db},env,'todo',settings.routes.todo):{...features.todo,model:''};
    for(const [given,value] of Object.entries(input.accounts||{})) {
      const id=accountId(checkAccount(given));
      if(value===null)delete settings.accounts[id];
      else settings.accounts[id]={...cleanAccount(value,settings.accounts[id]),calibration:settings.accounts[id]?.calibration??null};
    }
    // 已经开着的再存一次不改时刻；关了再开从新的时刻算起。
    if(input.auto_organize===false)settings.auto_organize=null;
    else if(input.auto_organize)settings.auto_organize??={since:Date.now()};
    if(input.cloud_captions!==undefined)settings.cloud_captions.on=input.cloud_captions;
    if(input.cloud_captions_hours!==undefined)settings.cloud_captions.hours=captionHours(input.cloud_captions_hours);
    settings.version++;
    queueProviderSettings(store,settings);
    if(JSON.stringify(features)!==JSON.stringify(old.features))await queueReviewSettings(store,owner,{...old,features});
    return {actor};
  });
}
async function calibrate(db,input,actor) {
  if(Object.keys(input).some(key=>!['expected_version','account','balance_usd'].includes(key)))invalid('请求字段无效');
  const id=accountId(checkAccount(input.account)),balance=input.balance_usd;
  if(balance!==null&&(typeof balance!=='number'||!Number.isFinite(balance)||balance<0||balance>100000))invalid('余额请填 0 到 100000 美元');
  await mutate(db,async store=>{
    const settings=await readProviderSettings(db,store),now=Date.now(),day=beijingDay(now),rows=await usageSince(store,day.slice(0,7));
    if(input.expected_version!==settings.version)throw fail(409,'VERSION_CONFLICT','设置已在别处改过，请刷新后再改');
    const calibration=balance===null?null:{balance_usd:Math.round(balance*100)/100,at:new Date(now).toISOString(),day,day_micros:spentMicros(rows,id,day),
      day_unpriced:rows.reduce((sum,row)=>row.account===id&&row.day>=day?sum+row.n:sum,0)};
    settings.accounts[id]={quota_usd:null,reset_day:null,cap_usd:null,...settings.accounts[id],calibration};
    settings.version++;
    queueProviderSettings(store,settings);
    return {actor};
  });
}
async function keyAction(db,env,action,input,actor) {
  if(action==='test') {
    limitNoteWrites(dailyNotesOwner(env),'ai-keys-test');
    const held=await providerKeys(db,env);
    const entry=typeof input.id==='string'?held.entries.find(item=>item.id===input.id):
      held.builtinActive?held.builtin.find(item=>item.type===input.provider):null;
    if(!entry)throw fail(409,'KEY_CHANGED','钥匙列表已更新，请刷新');
    const {id,type,state,message}=await testKey(db,env,entry);
    return {test:{id,provider:type,state,message}};
  }
  const type=await editProviderKeys(db,env,action,input,actor);
  if(['add','replace'].includes(action))await closeNotices(db,type);
  return {};
}
export async function handleAiProviders(db,request,route,env,origin) {
  const {method}=request,write=method!=='GET',owner=dailyNotesOwner(env),query=new URL(request.url).searchParams,path=route.slice('/ai-providers'.length);
  // 和 /ai-keys 一样：只有主人能看能改，写要同源。
  const actor=await noteEditor(storeFor(db),request,owner,env,'ai-keys',origin,{write});
  if(!actor)throw fail(401,'UNAUTHORIZED','请先登录');
  if(method==='GET') {
    if([...query.keys()].some(key=>path!=='/models'||key!=='provider'))invalid('查询参数无效');
    if(path==='')return json(await view(db,env,owner,actor));
    if(path==='/notices')return json({notices:await listNotices(db,true)});
    if(path==='/models')return json(await models(db,env,query.get('provider')));
    throw fail(404,'NOT_FOUND','接口不存在');
  }
  const input=await bodyFor(request);
  if(!input||typeof input!=='object'||Array.isArray(input))invalid('请求内容无效');
  if(method==='PUT'&&path==='/settings'){await saveSettings(db,env,owner,input,actor);return json(await view(db,env,owner,actor));}
  if(method==='POST'&&path==='/calibrate'){await calibrate(db,input,actor);return json(await view(db,env,owner,actor));}
  if(method==='POST'&&path==='/notices/seen') {
    if(!Array.isArray(input.ids)||input.ids.length>50||input.ids.some(id=>typeof id!=='string'))invalid('提醒编号无效');
    return json({notices:(await markNoticesSeen(db,input.ids)).filter(item=>!item.seen)});
  }
  const action=/^\/keys\/(add|replace|delete|move|test)$/.exec(path)?.[1];
  if(!action||method!=='POST')throw fail(404,'NOT_FOUND','接口不存在');
  const extra=await keyAction(db,env,action,input,actor);
  return json({...await view(db,env,owner,actor),...extra});
}
