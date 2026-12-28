// 每家账号用了多少：每月、每家、每把钥匙、每个模型一行，按天累加。只写一条语句；记不上不影响正事。
// 金额都是按公开价目估算的，不含在别处用掉的；价目里没有的模型只记用量，不当成 0 元。
import {storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {currentPeriod} from './ai-provider-settings.mjs';

// 每 100 万 token 的美元价：[输入, 输出]，long 是输入超过多少以后整次按另一档算。2026-12-22 核对。
// Claude：platform.claude.com；OpenAI：developers.openai.com/api/docs/pricing、各模型页和 openai.com/api；Gemini：ai.google.dev/gemini-api/docs/pricing。
// 官方页面没查到的（例如 gpt-5.4-mini 的输出价）不写，页面显示「未计价」。
const TEXT_PRICES={
  claude:{'claude-opus-5-6':{rate:[4,20]},'claude-sonnet-5-6':{rate:[2,10]},'claude-fable-5-2':{rate:[8,40]},
    'claude-haiku-5-5':{rate:[0.1,0.5],long:[100000,0.5,2.5]}},
  openai:{'gpt-6.3-astra':{rate:[8,40],long:[272000,16,60]},'gpt-6-astra':{rate:[10,50]},'gpt-6.2-sol':{rate:[2,10]},'gpt-6.1-sol':{rate:[2,10]},
    'gpt-6.1-terra':{rate:[1,5]},'gpt-6-luna':{rate:[0.1,0.5]},'gpt-5.5':{rate:[5,30]},'gpt-5.4':{rate:[2.5,15]},'gpt-4o-mini':{rate:[0.15,0.6]}},
  gemini:{'gemini-3.1-flash-lite':{rate:[0.25,1.5],audio:0.5}},
};
// 转文字每分钟的美元价，来自第三方整理的价目，只作估算。
const MINUTE_PRICES={openai:{'gpt-4o-transcribe':0.006,'gpt-4o-mini-transcribe':0.003,'gpt-live-transcribe':0.017}};
const plainModel=model=>String(model||'').replace(/-\d{4}-\d{2}-\d{2}$/,'');
export function modelPrice(provider,model) {
  const name=plainModel(model),text=TEXT_PRICES[provider],minute=MINUTE_PRICES[provider];
  if(text&&Object.hasOwn(text,name))return {input_per_million:text[name].rate[0],output_per_million:text[name].rate[1]};
  if(minute&&Object.hasOwn(minute,name))return {per_minute:minute[name]};
  return null;
}
export const pricedModels=provider=>Object.keys(TEXT_PRICES[provider]||{});
export const speechModels=provider=>Object.keys(MINUTE_PRICES[provider]||{});
const amount=value=>Number.isFinite(value)&&value>0?value:0;
/** 这一次大约花了多少（百万分之一美元）；价目或用量不知道时返回 null。 */
export function estimatedMicros(provider,{model,input_tokens,output_tokens,audio_tokens,seconds,guess_seconds}) {
  const name=plainModel(model),minute=MINUTE_PRICES[provider],table=TEXT_PRICES[provider],length=amount(seconds)||amount(guess_seconds);
  if(minute&&Object.hasOwn(minute,name))return length?Math.round(length/60*minute[name]*1e6):null;
  const price=table&&Object.hasOwn(table,name)?table[name]:null,input=amount(input_tokens),output=amount(output_tokens),
    audio=Math.min(amount(audio_tokens),input);
  if(!price||!input)return null;
  const [inRate,outRate]=price.long&&input>price.long[0]?price.long.slice(1):price.rate;
  return Math.round((input-audio)*inRate+audio*(price.audio??inRate)+output*outRate);
}
/** 填在「其他服务」里、其实就是 OpenAI 官网的，和 OpenAI 是同一个账号。 */
export const accountId=id=>id==='compatible:api.openai.com'?'openai':id;
/** 同一家的钥匙算一个账号；兼容服务按域名分。 */
export const accountOf=entry=>accountId(serviceOf(entry));
/** 页面上属于哪一张卡。 */
export function serviceOf(entry) {
  if(entry.type!=='compatible')return entry.type;
  try{return 'compatible:'+new URL(entry.baseUrl).hostname;}catch{return 'compatible:unknown';}
}
const PREFIX='ai-usage:';
export const usageKey=id=>String(id).slice(0,16);
/** 记一次用量。永远不抛错。calls 是这回算几次（同一次分几回报时长的，后面几回是 0）。c 次数、i/o 输入输出 token、s 秒、u 估算金额、n 没法计价的次数。 */
export async function recordUsage(db,entry,usage,now=Date.now()) {
  try {
    const today=beijingDay(now),account=accountOf(entry),model=String(usage.model||'').slice(0,128),key=usageKey(entry.id);
    const id=PREFIX+[today.slice(0,7),account,key,model].join(':'),cost=estimatedMicros(entry.type,usage);
    const add={c:usage.calls??1,i:Math.round(amount(usage.input_tokens)),o:Math.round(amount(usage.output_tokens)),s:Math.round(amount(usage.seconds)),u:cost||0,
      n:cost===null?1:0};
    const fields=Object.entries(add).filter(([,value])=>value),day=today.slice(8);
    const path=name=>`$.days."${day}".${name}`;
    await db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      detail_json=json_set(matrix_audit.detail_json,${fields.map(()=>'?,coalesce(json_extract(matrix_audit.detail_json,?),0)+?').join(',')})`)
      .bind(id,'ai-settings','ai-usage.month',id,JSON.stringify({account,key,model,days:{[day]:Object.fromEntries(fields)}}),new Date(now).toISOString(),
        ...fields.flatMap(([name,value])=>[path(name),path(name),value])).run();
  } catch { /* 记不上用量不影响结果。 */ }
}
/** 从某个月起的用量：[{account,key,model,day,c,i,o,s,u,n}]。 */
export async function usageSince(store,month) {
  const rows=await store.all("SELECT id,detail_json FROM audit WHERE id>=? AND id<'ai-usage;'",PREFIX+month);
  return rows.flatMap(row=>{
    try {
      const {account,key,model,days}=JSON.parse(row.detail_json),at=row.id.slice(PREFIX.length,PREFIX.length+7);
      return Object.entries(days).map(([day,value])=>({account,key,model,day:at+'-'+day,
        ...Object.fromEntries('ciosun'.split('').map(name=>[name,amount(value[name])]))}));
    }catch{return [];}
  });
}
export const spentMicros=(rows,account,from)=>rows.reduce((sum,row)=>row.account===account&&row.day>=from?sum+row.u:sum,0);
/** 到了主人上限的账号：Map(账号 → 这一期结束的时间)。没人设上限时一次库都不读。 */
export async function cappedAccounts(db,settings,now=Date.now(),known) {
  const limits=Object.entries(settings.accounts).filter(([,value])=>value.cap_usd!==null),capped=new Map();
  if(!limits.length)return capped;
  const periods=limits.map(([id,value])=>({id,cap:value.cap_usd,...currentPeriod(value.reset_day,now)}));
  const rows=known??await usageSince(storeFor(db),periods.map(item=>item.start).sort()[0].slice(0,7));
  for(const item of periods)if(spentMicros(rows,item.id,item.start)>=item.cap*1e6)capped.set(item.id,Date.parse(item.resets_on+'T00:00:00+08:00'));
  return capped;
}
const dollars=micros=>Math.round(micros/100)/10000;
function totals(rows) {
  const sum=name=>rows.reduce((value,row)=>value+row[name],0),calls=sum('c'),unpriced=sum('n');
  return {calls,input_tokens:sum('i'),output_tokens:sum('o'),minutes:Math.round(sum('s')/6)/10,unpriced_calls:unpriced,
    estimated_usd:calls&&unpriced<calls?dollars(sum('u')):null};
}
/** 页面上一个账号的用量和估算剩余。没填额度也没校准时，剩余是 null，只看用量。 */
export function accountView(id,saved,rows,now=Date.now()) {
  const settings=saved||{quota_usd:null,reset_day:null,cap_usd:null,calibration:null},period=currentPeriod(settings.reset_day,now);
  const mine=rows.filter(row=>row.account===id),current=mine.filter(row=>row.day>=period.start),{calibration,quota_usd:quota}=settings;
  const spent=spentMicros(current,id,period.start),adjusted=calibration&&(quota===null||calibration.day>=period.start);
  const from=adjusted?calibration.day:period.start;
  const unpriced=Math.max(0,mine.reduce((sum,row)=>row.day>=from?sum+row.n:sum,0)-(adjusted?calibration.day_unpriced:0));
  let left=null,total=null;
  if(adjusted){left=calibration.balance_usd*1e6-Math.max(0,spentMicros(mine,id,calibration.day)-calibration.day_micros);
    total=Math.max(quota??0,calibration.balance_usd);}
  else if(quota!==null){left=quota*1e6-spent;total=quota;}
  if(left!==null)left=Math.max(0,left);
  // 用掉的全都没有价目时，百分比说明不了什么。
  const untouched=unpriced>0&&left!==null&&left>0&&left===Math.max(0,(adjusted?calibration.balance_usd:quota)*1e6);
  const percent=left===null||untouched?null:total?Math.round(left/total/1e4):0;
  const group=name=>[...new Set(current.map(row=>row[name]))].map(value=>({[name]:value,...totals(current.filter(row=>row[name]===value))}));
  return {id,gift_usd:settings.gift_usd??null,quota_usd:quota,reset_day:settings.reset_day,cap_usd:settings.cap_usd,
    calibration:calibration?{balance_usd:calibration.balance_usd,at:calibration.at,in_use:Boolean(adjusted)}:null,
    period,usage:{...totals(current),models:group('model')},key_usage:group('key'),
    remaining_usd:left===null?null:dollars(left),remaining_excludes:left===null?0:unpriced,remaining_percent:percent,low:percent!==null&&percent<20,
    over_cap:settings.cap_usd!==null&&spent>=settings.cap_usd*1e6,estimated:true};
}
/** 录音有多长（秒），只用来估价：调用方报了就用，没报时从 WAV 头或固定码率的 MP3 头里算；算不出返回 undefined。bytes 只要开头一段，size 是整个文件的大小。 */
export function audioSeconds(bytes,type,size=bytes?.length) {
  if(!bytes||bytes.length<44)return undefined;
  if(type==='audio/wav'&&bytes[0]===0x52) {
    const rate=bytes[28]+bytes[29]*256+bytes[30]*65536;
    return rate?(size-44)/rate:undefined;
  }
  if(type!=='audio/mpeg')return undefined;
  const at=bytes[0]===0x49&&bytes[1]===0x44&&bytes[2]===0x33?10+(bytes[6]<<21|bytes[7]<<14|bytes[8]<<7|bytes[9]):0;
  if(bytes[at]!==0xff||(bytes[at+1]&0xe6)!==0xe2)return undefined;
  const kbps=((bytes[at+1]&0x18)===0x18?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[bytes[at+2]>>4];
  return kbps?(size-at)/(kbps*125):undefined;
}
