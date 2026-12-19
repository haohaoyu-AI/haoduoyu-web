// 日记录音总结只从已保存的结果读取。原文、备份中的旧结果和重新归档的匹配方式不变。
import {storeFor} from './storage.mjs';
import {cleanSections,voiceKey,voiceParts} from '../shared/diary-voice.mjs';

const DONE='diary-voice:';
/** 按编号成批读审计表里的行：Map(编号 → 解析好的 detail)。一次最多 90 个编号（D1 一句最多 100 个参数）。 */
async function details(store,prefix,keys) {
  const found=new Map();
  for(let i=0;i<keys.length;i+=90) {
    const part=keys.slice(i,i+90);
    const rows=await store.all(`SELECT id,detail_json FROM audit WHERE id IN (${part.map(()=>'?').join(',')})`,...part.map(key=>prefix+key));
    for(const row of rows) {
      try {found.set(row.id.slice(prefix.length),JSON.parse(row.detail_json)||{});} catch {found.set(row.id.slice(prefix.length),{});}
    }
  }
  return found;
}
/** 存好的整理版：Map(编号 → 小标题和要点)。 */
export async function saved(store,keys) {
  const found=new Map();
  for(const [key,detail] of await details(store,DONE,keys)) {
    const sections=cleanSections(detail.sections);
    if(sections)found.set(key,sections);
  }
  return found;
}
/** Drive 日记那行 organized 字段里的整理版：{编号: 小标题和要点}。没有或读不出来就是 null。 */
export function voiceMap(organized) {
  if(typeof organized!=='string'||!organized)return null;
  try {
    const data=JSON.parse(organized);
    return data?.v===1&&data.voices&&typeof data.voices==='object'&&!Array.isArray(data.voices)&&Object.keys(data.voices).length?data.voices:null;
  } catch {return null;}
}

// ---- 同步写进来、排队 ----
/**
 * 同步要写进来的日记：按新正文里的录音编号，留下原来对得上的整理版，对不上的删掉；缺的再从存好的结果里找，不问 AI。
 * 返回 Map(日记编号 → {organized, missing})；missing 表示还有录音段没有整理版。
 */
export async function keptVoices(store,items,current) {
  const plans=[],wanted=new Set(),result=new Map();
  for(const item of items) {
    if(item.kind!=='diary'||typeof item.body!=='string'||!item.body.includes('🎙'))continue;
    const parts=voiceParts(item.body,item.title),old=voiceMap(current.get(item.id)?.organized)||{};
    if(!parts.length)continue;
    plans.push({id:item.id,parts,old});
    for(const part of parts)if(!Object.hasOwn(old,part.key))wanted.add(part.key);
  }
  const found=plans.length?await saved(store,[...wanted]):new Map();
  for(const {id,parts,old} of plans) {
    const voices={};
    for(const part of parts) {
      const sections=Object.hasOwn(old,part.key)?cleanSections(old[part.key]):found.get(part.key);
      if(sections)voices[part.key]=sections;
    }
    result.set(id,{organized:Object.keys(voices).length?JSON.stringify({v:1,voices}):null,missing:parts.some(part=>!voices[part.key])});
  }
  return result;
}
/** 归档里的旧录音（得到大脑的语音速记）：按原文算编号，找存好的整理版。Map(归档编号 → {key, sections})。只读，不排队、不问 AI。 */
export async function archiveVoiceSummaries(store,rows) {
  const keys=new Map();
  for(const row of rows) {
    const key=voiceKey(row.transcript);
    if(key)keys.set(row.id,key);
  }
  const found=keys.size?await saved(store,[...new Set(keys.values())]):new Map();
  return new Map([...keys].filter(([,key])=>found.has(key)).map(([id,key])=>[id,{key,sections:found.get(key)}]));
}

/** 网站/App 录的日记录音详情里带上整理版（按现在的原文算编号，改过字的对不上就不带）。 */
export async function recordingVoiceSummary(db,row) {
  if(row.mode!=='diary'||row.status!=='done'||row.deleted_at)return null;
  const key=voiceKey(row.transcript);
  if(!key)return null;
  const sections=(await saved(storeFor(db),[key])).get(key);
  return sections?{key,sections}:null;
}
