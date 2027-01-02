// 跨来源统一录音索引（长录音 / 日记录音）。
// 合并站内录音、Drive 归档录音与历史录音（仅内部来源，融入原始来源与原录制日期，不增加「历史」用户筛选项）。
// 列表仅返回轻量元数据与命中片段，绝不返回全文，绝不触发全表扫描或迁移复制。
import {digest,fail} from './security.mjs';
import {storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {recordingVisible,visibleRecordingFolders} from './recording-links.mjs';
import {siteRecordingRows} from './recording-schema.mjs';
import {allLabels} from './recording-labels.mjs';
import {audioConfigs} from './drive-archive-audio.mjs';
import {HISTORY_CATEGORY} from '../shared/history-recordings.mjs';
import {validDate} from '../shared/drive-archive.mjs';

const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const invalid=message=>fail(400,'VALIDATION_ERROR',message);
const DAY_MS=86_400_000;
const shiftDay=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*DAY_MS).toISOString().slice(0,10);
const ALLOWED_SOURCES=new Set(['all','haoduoyu','dedao','import']);

function historyEnabled(env,owner) {
  return env.LOGIN_REQUIRED==='1'&&env.RECORDING_LIBRARY==='1'&&env.DIARY_PAGE==='1'&&
    env.DRIVE_ARCHIVE_PRIVATE_READ==='1'&&env.HISTORY_RECORDINGS==='1'&&
    typeof env.DRIVE_ARCHIVE_SYNC_TOKEN==='string'&&env.DRIVE_ARCHIVE_SYNC_TOKEN.length>=32&&
    env.verifiedLoginUserId===owner;
}

function parseTags(params) {
  const raw=[];
  for(const v of params.getAll('tag'))raw.push(v);
  const joined=params.get('tags');
  if(joined)raw.push(...joined.split(','));
  return [...new Set(raw.map(s=>s.trim()).filter(Boolean))];
}

function snippetOf(context) {
  if(!context||typeof context!=='string')return null;
  return context.replace(/\s+/g,' ').trim().slice(0,160)||null;
}

export async function handleRecordingIndex(db,request,env,owner,statusLabelFn) {
  if(request.method!=='GET')throw fail(404,'NOT_FOUND','录音接口不存在');
  const params=new URL(request.url).searchParams;
  const mode=params.get('mode')||'long';
  if(mode!=='long'&&mode!=='diary')throw invalid('录音模式无效');
  const q=(params.get('q')||'').trim();
  if(q.length>120||q.includes('\0'))throw invalid('搜索词无效');
  const source=params.get('source')||'all';
  if(!ALLOWED_SOURCES.has(source))throw invalid('来源筛选无效');
  const year=params.get('year');
  const month=params.get('month');
  const date=params.get('date');
  const undated=params.get('undated')==='1';
  const untagged=params.get('untagged')==='1';
  const wantFacets=params.get('facets')==='1';
  const tags=parseTags(params);
  const limit=Number(params.get('limit')??25);
  const offset=Number(params.get('offset')??0);
  if(!Number.isInteger(limit)||limit<1||limit>50||!Number.isSafeInteger(offset)||offset<0)throw invalid('分页参数无效');
  if(date!==null&&(!validDate(date)||year!==null||month!==null||undated))throw invalid('日期参数无效');
  if(year!==null&&!/^\d{4}$/.test(year))throw invalid('年份无效');
  if(month!==null&&(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||(year&&!month.startsWith(year+'-'))))throw invalid('月份无效');
  if(undated&&(year!==null||month!==null||date!==null))throw invalid('无日期筛选不能与日期同时使用');

  const today=beijingDay(Date.now());
  let rangeStart=null,rangeEnd=null;
  if(date) {rangeStart=date;rangeEnd=date;}
  else if(month) {rangeStart=month+'-01';rangeEnd=month+'-31';}
  else if(year) {rangeStart=year+'-01-01';rangeEnd=year+'-12-31';}
  else if(mode==='diary'&&!undated&&!q) {rangeStart=shiftDay(today,-29);rangeEnd=today;}

  const store=storeFor(db);
  const {items:labelMap,origins}=mode==='long'?await allLabels(store,owner,env):{items:{},origins:{}};
  const players=audioConfigs(env);
  const like='%'+q.replace(/[\\%_]/g,ch=>'\\'+ch)+'%';
  const qLower=q.toLowerCase();

  // 1. 站内录音（matrix_recordings）
  const siteItems=[];
  const linkedFolders=new Set();
  if(!undated&&source!=='dedao') {
    let sql=`SELECT r.id,r.mode,r.source,r.title,r.started_at,r.duration_ms,r.business_day,r.status,r.error,
      r.audio_store,r.audio_bytes,r.drive_state,r.drive_path,r.version,r.updated_at,
      substr(ifnull(r.transcript,''),1,120) AS preview,
      CASE WHEN r.transcript IS NOT NULL AND length(r.transcript)>0 THEN 1 ELSE 0 END AS has_transcript,
      CASE WHEN r.organized IS NOT NULL AND length(r.organized)>0 THEN 1 ELSE 0 END AS has_organized`;
    const args=[owner,mode];
    if(q) {
      sql+=`,CASE WHEN instr(lower(ifnull(r.title,'')),lower(?))>0 THEN r.title
        WHEN instr(lower(ifnull(r.organized,'')),lower(?))>0 THEN substr(r.organized,max(1,instr(lower(r.organized),lower(?))-40),140)
        WHEN instr(lower(ifnull(r.transcript,'')),lower(?))>0 THEN substr(r.transcript,max(1,instr(lower(r.transcript),lower(?))-40),140)
        ELSE NULL END AS match_ctx`;
      args.unshift(q,q,q,q,q);
    }
    sql+=` FROM matrix_recordings r WHERE r.user_id=? AND r.deleted_at IS NULL AND r.mode=?`;
    if(rangeStart&&rangeEnd) {sql+=' AND r.business_day>=? AND r.business_day<=?';args.push(rangeStart,rangeEnd);}
    sql+=' ORDER BY r.business_day DESC, r.started_at DESC LIMIT 500';
    const rows=await siteRecordingRows(store,sql,...args);
    const folders=rows.length?await visibleRecordingFolders(store,owner,rows,env).catch(()=>new Map()):new Map();
    for(const folder of folders.values())linkedFolders.add(folder);
    for(const row of rows) {
      const archiveId=folders.get(row.id)||null;
      const itemOrigin=origins[row.id]||null;
      const itemLabels=labelMap[row.id]||[];
      const itemSource=itemOrigin==='import'?'import':'haoduoyu';
      siteItems.push({
        id:row.id,kind:'site',source:itemSource,origin:itemOrigin,
        title:row.title||'',date:row.business_day||null,undated:!row.business_day,
        started_at:row.started_at,duration_ms:row.duration_ms||0,
        status:row.status,status_label:statusLabelFn?statusLabelFn(row,0):row.status,
        labels:itemLabels,
        preview:String(row.preview||'').replace(/\s+/g,' ').slice(0,80),
        snippet:q?snippetOf(row.match_ctx):null,
        has_transcript:Boolean(row.has_transcript),has_organized:Boolean(row.has_organized),
        archive_id:archiveId,
      });
    }
  }

  // 2. Drive 归档录音（matrix_drive_archive public）
  const archiveItems=[];
  if(source!=='import') {
    const access=recordingVisible('matrix_drive_archive',env);
    const where=[`kind='recording'`,`visibility='public'`,access.where];
    const args=[...access.args];
    if(mode==='long')where.push(`coalesce(category,'') NOT IN ('01-语音速记',?)`),args.push(HISTORY_CATEGORY);
    else where.push(`source='dedao' AND category='01-语音速记'`);
    if(source==='dedao'||source==='haoduoyu'){where.push('source=?');args.push(source);}
    if(undated)where.push('date IS NULL');
    else if(rangeStart&&rangeEnd){where.push('date>=? AND date<=?');args.push(rangeStart,rangeEnd);}
    let selectExtra=`,NULL AS match_ctx`;
    if(q) {
      selectExtra=`,CASE WHEN instr(lower(ifnull(title,'')),lower(?))>0 THEN title
        WHEN instr(lower(ifnull(organized,'')),lower(?))>0 THEN substr(organized,max(1,instr(lower(organized),lower(?))-40),140)
        WHEN instr(lower(ifnull(transcript,'')),lower(?))>0 THEN substr(transcript,max(1,instr(lower(transcript),lower(?))-40),140)
        ELSE NULL END AS match_ctx`;
      args.unshift(q,q,q,q,q);
    }
    const rows=await store.all(`SELECT id,source,category,title,date,duration_ms,drive_path,audio_json,
      substr(ifnull(transcript,''),1,120) AS preview,
      CASE WHEN transcript IS NOT NULL AND length(transcript)>0 THEN 1 ELSE 0 END AS has_transcript,
      CASE WHEN organized IS NOT NULL AND length(organized)>0 THEN 1 ELSE 0 END AS has_organized${selectExtra}
      FROM matrix_drive_archive WHERE ${where.join(' AND ')} ORDER BY date DESC, id DESC LIMIT 500`,...args);
    for(const row of rows) {
      if(linkedFolders.has(row.id))continue; // 已由站内录音代表，去重
      const key='archive:'+row.id;
      const itemOrigin=origins[key]||null;
      const itemLabels=labelMap[key]||[];
      const files=JSON.parse(row.audio_json||'[]');
      const playable=players.has(row.source)?files.filter(f=>f.playId).map(f=>({name:f.name,url:'/api/v1/drive-archive/recordings/'+row.id+'/audio/'+f.playId})):[];
      archiveItems.push({
        id:key,kind:'archive',archive_id:row.id,source:itemOrigin==='import'?'import':row.source,origin:itemOrigin,
        category:row.category,title:row.title||'',date:row.date||null,undated:!row.date,
        duration_ms:row.duration_ms||0,status:'done',status_label:'已归档',
        labels:itemLabels,
        preview:String(row.preview||'').replace(/\s+/g,' ').slice(0,80),
        snippet:q?snippetOf(row.match_ctx):null,
        has_transcript:Boolean(row.has_transcript),has_organized:Boolean(row.has_organized),
        audio:playable,
      });
    }
  }

  // 3. 历史录音（仅 mode=long 且历史开关与归属全开；仅作为内部来源 kind='history'，用户可见 source 为原始来源 haoduoyu）
  const historyItems=[];
  if(mode==='long'&&source!=='dedao'&&source!=='import'&&historyEnabled(env,owner)) {
    const where=[`kind='recording'`,`source='haoduoyu'`,`category=?`,`visibility='hidden'`,`id GLOB 'history:*'`,`json_extract(body,'$.owner')=?`];
    const args=[HISTORY_CATEGORY,digest(owner)];
    if(undated)where.push('date IS NULL');
    else if(rangeStart&&rangeEnd){where.push('date>=? AND date<=?');args.push(rangeStart,rangeEnd);}
    const rows=await store.all(`SELECT id,title,date,duration_ms,body,audio_json FROM matrix_drive_archive
      WHERE ${where.join(' AND ')} ORDER BY date DESC, id DESC LIMIT 500`,...args);
    const canPlay=players.has('haoduoyu');
    for(const row of rows) {
      const meta=JSON.parse(row.body||'{}');
      const [file]=JSON.parse(row.audio_json||'[]');
      const itemLabels=labelMap[row.id]||[];
      historyItems.push({
        id:row.id,kind:'history',source:'haoduoyu',origin:null,
        title:row.title||'',date:row.date||null,undated:!row.date,
        duration_ms:row.duration_ms||0,status:meta.status||'ready',status_label:row.date?'已归档':'日期待核',
        labels:itemLabels,preview:'',snippet:null,
        has_transcript:false,has_organized:false,
        review:meta.review||null,raw_date_hint:meta.raw_date_hint||null,
        ...(canPlay&&file?{play:file.playId,extension:file.name.slice(file.name.lastIndexOf('.'))}:{}),
      });
    }
  }

  const all=[...siteItems,...archiveItems,...historyItems];
  const filtered=all.filter(item=>{
    if(source!=='all'&&item.source!==source)return false;
    if(untagged&&item.labels.length>0)return false;
    if(tags.length&&!tags.every(t=>item.labels.includes(t)))return false;
    if(q) {
      const hitTitle=item.title.toLowerCase().includes(qLower);
      const hitTag=item.labels.some(t=>t.toLowerCase().includes(qLower));
      const hitBody=Boolean(item.snippet);
      if(!hitTitle&&!hitTag&&!hitBody)return false;
    }
    return true;
  });

  filtered.sort((a,b)=>{
    if(a.undated!==b.undated)return a.undated?1:-1;
    const da=a.date||'',db2=b.date||'';
    if(da!==db2)return da<db2?1:-1;
    return a.id<b.id?1:a.id>b.id?-1:0;
  });

  const page=filtered.slice(offset,offset+limit);
  const next=filtered.length>offset+limit?offset+limit:null;

  let facets=undefined;
  if(wantFacets) {
    const yearMap=new Map(),monthMap=new Map(),sourceMap=new Map(),tagMap=new Map();
    let untaggedCount=0,undatedCount=0;
    for(const item of all) {
      if(item.date) {
        const y=item.date.slice(0,4),m=item.date.slice(0,7);
        yearMap.set(y,(yearMap.get(y)||0)+1);
        if(!year||y===year)monthMap.set(m,(monthMap.get(m)||0)+1);
      } else {
        undatedCount++;
      }
      sourceMap.set(item.source,(sourceMap.get(item.source)||0)+1);
      if(!item.labels.length)untaggedCount++;
      for(const t of item.labels)tagMap.set(t,(tagMap.get(t)||0)+1);
    }
    facets={
      years:[...yearMap.entries()].sort((a,b)=>b[0].localeCompare(a[0])).map(([y,count])=>({year:y,count})),
      months:[...monthMap.entries()].sort((a,b)=>b[0].localeCompare(a[0])).map(([m,count])=>({month:m,count})),
      sources:[...sourceMap.entries()].map(([s,count])=>({source:s,count})),
      tags:[...tagMap.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([tag,count])=>({tag,count})),
      untagged:untaggedCount,
      undated:undatedCount,
      total:all.length,
    };
  }
  return json({mode,items:page,next,total:filtered.length,...(facets?{facets}:{})});
}
