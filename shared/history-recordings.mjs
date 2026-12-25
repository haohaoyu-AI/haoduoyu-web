import {driveId,roots,safePath,validDate} from './drive-archive.mjs';

export const HISTORY_CATEGORY='03-历史录音';
export const HISTORY_ROOT=roots.haoduoyu+'/'+HISTORY_CATEGORY;
export const HISTORY_STATUSES=Object.freeze([
  'normal','decode_anomaly','duration_anomaly','missing_audio','suspected_duplicate',
]);
export const HISTORY_DATE_STATUSES=Object.freeze(['confirmed','pending']);
export const HISTORY_AUDIO_EXT=/\.(mp3|m4a|mp4|webm|ogg|opus|wav|aac|amr|flac)$/i;

const HEX64=/^[0-9a-f]{64}$/;
const HEX32=/^[0-9a-f]{32}$/;
const SOURCE_ID=/^[^\x00-\x1f\x7f]{1,180}$/;
const CONTROL=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export function historyAudioFile(name) {
  return typeof name==='string'&&name.length>=3&&name.length<=255&&!name.includes('/')&&
    name!=='.'&&name!=='..'&&!/[\x00-\x1f\x7f]/.test(name)&&HISTORY_AUDIO_EXT.test(name);
}

// 允许「03-历史录音」或「03-历史录音/子目录...」（最多 3 层子目录，合计不超过 4 段），不含 versions。
export function historyRecordingFolder(relative) {
  if(!safePath(relative))return false;
  const parts=relative.split('/');
  return parts[0]===HISTORY_CATEGORY&&parts.length>=1&&parts.length<=4&&!parts.includes('versions');
}

function failFormat(code,message,index=null) {
  const prefix=index===null?'':`第 ${index+1} 条记录：`;
  const err=new Error(prefix+message);
  err.code=code;
  err.status=400;
  err.index=index;
  return err;
}

function cleanText(value,max,field,index,{allowNull=false,nonEmpty=false}={}) {
  if(value===undefined||value===null) {
    if(allowNull&&!nonEmpty)return null;
    throw failFormat('INVALID_MANIFEST_FIELD',`${field} 不能为空`,index);
  }
  if(typeof value!=='string'||!value.isWellFormed()||CONTROL.test(value))
    throw failFormat('INVALID_MANIFEST_FIELD',`${field} 必须是合法字符串`,index);
  const trimmed=value.trim();
  if(nonEmpty&&!trimmed)throw failFormat('INVALID_MANIFEST_FIELD',`${field} 不能为空白`,index);
  if(!trimmed&&allowNull)return null;
  if([...trimmed].length>max)throw failFormat('INVALID_MANIFEST_FIELD',`${field} 超过 ${max} 字上限`,index);
  return trimmed;
}

// 将清单里的相对路径统一拆成 Drive 父目录路径（含「好多鱼录音/03-历史录音」）与音频文件名。
export function splitHistoryDrivePath(rawRelPath,index=null) {
  if(typeof rawRelPath!=='string'||!safePath(rawRelPath.trim()))
    throw failFormat('INVALID_DRIVE_PATH','drive_rel_path 路径格式不安全或为空',index);
  let rel=rawRelPath.trim();
  if(rel.startsWith(HISTORY_ROOT+'/'))rel=rel.slice(HISTORY_ROOT.length+1);
  else if(rel.startsWith(HISTORY_CATEGORY+'/'))rel=rel.slice(HISTORY_CATEGORY.length+1);
  else if(rel.startsWith(roots.haoduoyu+'/'))
    throw failFormat('INVALID_DRIVE_PATH','drive_rel_path 必须位于 好多鱼录音/03-历史录音 下',index);
  if(!safePath(rel)||rel.includes('\\'))throw failFormat('INVALID_DRIVE_PATH','drive_rel_path 含有非法路径段',index);
  const parts=rel.split('/');
  const fileName=parts.at(-1);
  if(!historyAudioFile(fileName))
    throw failFormat('INVALID_AUDIO_NAME','drive_rel_path 末尾必须是受支持的音频文件名',index);
  const subFolders=parts.slice(0,-1);
  if(subFolders.length>3||subFolders.includes('versions'))
    throw failFormat('INVALID_DRIVE_PATH','drive_rel_path 目录层级过深或包含保留目录',index);
  const folderRelative=subFolders.length?HISTORY_CATEGORY+'/'+subFolders.join('/'):HISTORY_CATEGORY;
  if(!historyRecordingFolder(folderRelative))
    throw failFormat('INVALID_DRIVE_PATH','drive_rel_path 目录不在允许范围内',index);
  return {
    drive_rel_path:rel,
    drive_path:roots.haoduoyu+'/'+folderRelative,
    audio_name:fileName,
  };
}

export function normalizeManifestItem(raw,index=null) {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))
    throw failFormat('INVALID_MANIFEST_ITEM','记录必须是 JSON 对象',index);
  const source_id=cleanText(raw.source_id,180,'source_id',index,{nonEmpty:true});
  if(!SOURCE_ID.test(source_id))
    throw failFormat('INVALID_SOURCE_ID','source_id 格式无效',index);
  const title=cleanText(raw.title,200,'title',index,{nonEmpty:true});
  const status=raw.status;
  if(!HISTORY_STATUSES.includes(status))
    throw failFormat('INVALID_STATUS',`status 必须是 ${HISTORY_STATUSES.join('/')} 之一`,index);

  const date_status=raw.date_status??(raw.recorded_date===null?'pending':'confirmed');
  if(!HISTORY_DATE_STATUSES.includes(date_status))
    throw failFormat('INVALID_DATE_STATUS','date_status 必须是 confirmed 或 pending',index);

  let recorded_date=null;
  if(date_status==='pending') {
    if(raw.recorded_date!==null&&raw.recorded_date!==undefined&&raw.recorded_date!=='')
      throw failFormat('INVALID_DATE','date_status 为 pending 时 recorded_date 必须为 null，不能编造日期',index);
  } else {
    if(!validDate(raw.recorded_date))
      throw failFormat('INVALID_DATE','date_status 为 confirmed 时 recorded_date 必须为合法 YYYY-MM-DD',index);
    recorded_date=raw.recorded_date;
  }

  let duration_ms=null;
  if(raw.duration_ms!==null&&raw.duration_ms!==undefined) {
    if(!Number.isSafeInteger(raw.duration_ms)||raw.duration_ms<0||raw.duration_ms>86_400_000*7)
      throw failFormat('INVALID_DURATION','duration_ms 必须是非负整数毫秒或 null',index);
    duration_ms=raw.duration_ms;
  }

  const missing=status==='missing_audio';
  let sha256=null,md5=null,bytes=null,mime_type=null,drive_rel_path=null,drive_path=HISTORY_ROOT,audio_name=null;
  let drive_file_id=null,drive_folders=undefined;

  if(missing) {
    if(raw.sha256!=null||raw.drive_rel_path!=null||raw.drive_file_id!=null||raw.bytes!=null)
      throw failFormat('INVALID_MISSING_AUDIO','missing_audio 条目不得携带音频校验值、云盘音频路径或文件编号',index);
    if(duration_ms!==null)
      throw failFormat('INVALID_MISSING_AUDIO','missing_audio 条目未取得音频，duration_ms 必须为 null',index);
  } else {
    if(typeof raw.sha256!=='string'||!HEX64.test(raw.sha256.toLowerCase()))
      throw failFormat('INVALID_SHA256','有原件的条目必须提供 64 位十六进制 sha256',index);
    sha256=raw.sha256.toLowerCase();
    if(raw.md5!==null&&raw.md5!==undefined) {
      if(typeof raw.md5!=='string'||!HEX32.test(raw.md5.toLowerCase()))
        throw failFormat('INVALID_MD5','md5 必须是 32 位十六进制字符串或 null',index);
      md5=raw.md5.toLowerCase();
    }
    if(raw.bytes!==null&&raw.bytes!==undefined) {
      if(!Number.isSafeInteger(raw.bytes)||raw.bytes<=0)
        throw failFormat('INVALID_BYTES','bytes 必须是正整数或 null',index);
      bytes=raw.bytes;
    }
    mime_type=cleanText(raw.mime_type??null,80,'mime_type',index,{allowNull:true});
    const split=splitHistoryDrivePath(raw.drive_rel_path,index);
    drive_rel_path=split.drive_rel_path;
    drive_path=split.drive_path;
    audio_name=split.audio_name;
    if(raw.drive_file_id!==null&&raw.drive_file_id!==undefined&&raw.drive_file_id!=='') {
      if(typeof raw.drive_file_id!=='string'||!driveId.test(raw.drive_file_id))
        throw failFormat('INVALID_DRIVE_FILE_ID','drive_file_id 格式无效',index);
      drive_file_id=raw.drive_file_id;
    }
    if(raw.drive_folders!==undefined&&raw.drive_folders!==null) {
      if(!Array.isArray(raw.drive_folders)||raw.drive_folders.length<1||raw.drive_folders.length>4||
        !raw.drive_folders.every(id=>typeof id==='string'&&driveId.test(id)))
        throw failFormat('INVALID_DRIVE_FOLDERS','drive_folders 必须是 1 至 4 个合法 Drive 目录 ID',index);
      drive_folders=raw.drive_folders;
    }
  }

  const raw_date_hint=cleanText(raw.raw_date_hint??null,120,'raw_date_hint',index,{allowNull:true});
  const duplicate_of=cleanText(raw.duplicate_of??null,180,'duplicate_of',index,{allowNull:true});
  const note=cleanText(raw.note??null,300,'note',index,{allowNull:true});

  return {
    source_id,
    title,
    recorded_date,
    date_status,
    duration_ms,
    sha256,
    md5,
    bytes,
    mime_type,
    drive_rel_path,
    drive_path,
    audio_name,
    drive_file_id,
    ...(drive_folders?{drive_folders}:{}),
    status,
    raw_date_hint,
    duplicate_of,
    note,
  };
}

export function parseHistoryManifestText(text) {
  if(typeof text!=='string')throw failFormat('INVALID_MANIFEST','清单内容必须是 UTF-8 文本');
  const clean=text.replace(/^\uFEFF/,'').trim();
  if(!clean)throw failFormat('INVALID_MANIFEST','清单文件为空');
  let rawItems;
  if(clean.startsWith('{')||clean.startsWith('[')) {
    let parsed;
    try {parsed=JSON.parse(clean);}
    catch {
      // 若多行 JSON 对象（JSONL）恰好以 { 开头，尝试逐行解析。
      const lines=clean.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
      if(lines.length>1&&lines.every(line=>line.startsWith('{'))) {
        try {rawItems=lines.map(line=>JSON.parse(line));}
        catch {throw failFormat('INVALID_MANIFEST_JSON','清单 JSON / JSONL 解析失败');}
      } else throw failFormat('INVALID_MANIFEST_JSON','清单 JSON 解析失败');
    }
    if(!rawItems) {
      if(Array.isArray(parsed))rawItems=parsed;
      else if(parsed&&typeof parsed==='object') {
        if(parsed.schema_version!==undefined&&parsed.schema_version!==1)
          throw failFormat('UNSUPPORTED_SCHEMA','仅支持 schema_version = 1');
        if(parsed.source_system!==undefined&&parsed.source_system!=='youdao_note'||parsed.drive_root!==undefined&&parsed.drive_root!==HISTORY_ROOT)
          throw failFormat('INVALID_MANIFEST','来源或归档根目录不符');
        if(parsed.source_id!==undefined)parsed={items:[parsed]};
        if(!Array.isArray(parsed.items))throw failFormat('INVALID_MANIFEST','清单顶层缺少 items 数组');
        if(parsed.total_count!==undefined&&parsed.total_count!==parsed.items.length)
          throw failFormat('COUNT_MISMATCH',`total_count (${parsed.total_count}) 与实际条数 (${parsed.items.length}) 不一致`);
        rawItems=parsed.items;
      }
    }
  } else {
    throw failFormat('INVALID_MANIFEST_JSON','清单必须是合法的 JSON 或 JSONL');
  }
  return normalizeManifestItems(rawItems);
}

export function normalizeManifestItems(rawItems,{allowEmpty=false}={}) {
  if(!Array.isArray(rawItems)||(!allowEmpty&&rawItems.length===0)||rawItems.length>2000)
    throw failFormat('INVALID_MANIFEST_ITEMS','items 必须为非空数组（单次最多 2000 条）');
  const seenSource=new Set();
  return rawItems.map((raw,index)=>{
    const item=normalizeManifestItem(raw,index);
    if(seenSource.has(item.source_id))
      throw failFormat('DUPLICATE_SOURCE_ID',`清单内存在重复的 source_id: ${item.source_id}`,index);
    seenSource.add(item.source_id);
    return item;
  });
}

// 规范化标题用于识别「同一录音转码」或「同一录音分段」。
const EXT_TAIL=/\.(?:mp3|m4a|mp4|webm|ogg|opus|wav|aac|amr|flac)$/i;
const PART_TAIL=/(?:[\s_-]*(?:part|seg|segment|p|分段|片段|部分)[\s_-]*0*\d+|[\s_-]*[（(]\s*(?:上|中|下|0*\d+)\s*[)）]|[\s_-]+0*[1-9]\d?)$/i;

export function titleFeatures(title) {
  const clean=String(title||'').normalize('NFKC').trim().replace(EXT_TAIL,'').replace(/\s+/g,' ').trim().toLowerCase();
  const base=clean.replace(PART_TAIL,'').trim();
  const segmented=Boolean(base)&&base!==clean&&base.length>=2;
  const explicit=segmented&&/(?:part|seg|segment|p|分段|片段|部分|上|中|下)/i.test(clean.slice(base.length));
  return {clean,base:segmented?base:clean,segmented,explicit};
}

// 日期没核实时，只从线索原文里取完整的年月日，供分组和排序用，绝不写回录音日期。去重后保留原文先后。
export function historyClueDates(hint) {
  return [...new Set((String(hint||'').match(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g)||[]).filter(validDate))];
}
// 核实日期归 date；线索只指向一天归 clue；几条线索不是同一天归 conflict；没有完整日期线索归 none。
export function historyDateGroup(date,hint) {
  if(date)return {group:'date',clue_dates:[]};
  const clue_dates=historyClueDates(hint);
  return {group:clue_dates.length>1?'conflict':clue_dates.length?'clue':'none',clue_dates};
}

function sameOrOpenDate(a,b) {
  return !a||!b||a===b;
}

function closeDuration(a,b,toleranceMs=3000) {
  return Number.isSafeInteger(a)&&a>0&&Number.isSafeInteger(b)&&b>0&&Math.abs(a-b)<=toleranceMs;
}

/**
 * 仅在 source_id 与 sha256 均不命中精确重复时调用：
 * 识别同一录音转码（同标题 + 同日/待核 + 时长相近但校验值不同）或分段（同基底标题分段尾缀 + 同日/待核）。
 */
export function detectSuspectedDuplicate(item,candidates) {
  if(item.status==='suspected_duplicate') {
    return {
      reason:'manifest_marked',
      label:'清单标记疑似重复待核',
      target:item.duplicate_of?{target_kind:'manifest_ref',id:item.duplicate_of,title:'',date:item.recorded_date}:null,
    };
  }
  const feat=titleFeatures(item.title);
  if(!feat.clean||feat.clean==='未命名录音')return null;
  for(const cand of candidates) {
    if(cand.source_id&&cand.source_id===item.source_id)continue;
    if(item.sha256&&cand.sha256&&cand.sha256===item.sha256)continue;
    const cFeat=cand._feat||(cand._feat=titleFeatures(cand.title));
    if(!cFeat.clean||cFeat.clean==='未命名录音')continue;
    // 1. 同一录音转码：标题相同、日期一致（或一方待核），时长相差 3 秒以内（或一方缺时长但确切同日同标题）。
    if(feat.clean===cFeat.clean&&sameOrOpenDate(item.recorded_date,cand.date)) {
      const sameExactDate=Boolean(item.recorded_date&&cand.date&&item.recorded_date===cand.date);
      if(closeDuration(item.duration_ms,cand.duration_ms,3000)||
        (sameExactDate&&(item.duration_ms===null||cand.duration_ms===null))) {
        return {
          reason:'transcoded_or_reencoded',
          label:'疑似同录音转码待核',
          target:{target_kind:cand.target_kind,id:cand.id,source_id:cand.source_id||null,title:cand.title,date:cand.date||null},
        };
      }
    }
    // 2. 同一录音分段：至少一方带分段后缀，基底标题相同，且同日（或两边均为待核）。
    const sameSegmentDay=(item.recorded_date&&cand.date&&item.recorded_date===cand.date)||(!item.recorded_date&&!cand.date);
    if((feat.segmented||cFeat.segmented)&&feat.base===cFeat.base&&sameSegmentDay&&
        (feat.explicit||cFeat.explicit||closeDuration(item.duration_ms,cand.duration_ms))) {
      return {
        reason:'split_segment',
        label:'疑似同录音分段待核',
        target:{target_kind:cand.target_kind,id:cand.id,source_id:cand.source_id||null,title:cand.title,date:cand.date||null},
      };
    }
  }
  return null;
}
