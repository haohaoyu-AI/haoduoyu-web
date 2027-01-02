// 跨来源统一录音索引（长录音 / 日记录音）。
// 合并站内录音、Drive 归档录音与历史录音（仅内部来源，融入原始来源与原录制日期，不增加「历史」用户筛选项）。
// 全部筛选、关键词检索、跨页归档去重与排序分页均下推至 SQL UNION ALL，无 500 条截断、不返回全文、不全量加载。
import {digest,fail} from './security.mjs';
import {storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {recordingVisible,visibleRecordingFolders} from './recording-links.mjs';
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

// 跨页归档去重：在 SQL 侧排除已与当前主人未删除站内录音配对的归档目录。
const NOT_LINKED_SITE=`NOT EXISTS (
  SELECT 1 FROM matrix_idempotency f
  JOIN matrix_recordings sr ON sr.id=json_extract(f.response_json,'$.id')
  WHERE f.actor='recording-archive-folder' AND f.key=a.id AND f.status=200
    AND sr.user_id=? AND sr.deleted_at IS NULL
)`;

function buildUnion({mode,owner,env,rangeStart,rangeEnd,undated,source,q,tags,untagged,labelMap,origins,forFacets}) {
  const parts=[],args=[];
  const qLower=q.toLowerCase();
  const taggedKeys=Object.keys(labelMap);
  const tagMatchedKeys=tags.length?taggedKeys.filter(k=>tags.every(t=>labelMap[k].includes(t))):null;
  const qTagMatchedKeys=q?taggedKeys.filter(k=>labelMap[k].some(t=>t.toLowerCase().includes(qLower))):[];
  const importKeys=Object.keys(origins).filter(k=>origins[k]==='import');
  const importSiteIds=importKeys.filter(k=>!k.startsWith('archive:')&&!k.startsWith('history:'));
  const importArchiveKeys=importKeys.filter(k=>k.startsWith('archive:'));

  const addKeyFilter=(where,wArgs,keyExpr,subset)=>{
    if(subset) {
      if(!subset.length)return false;
      where.push(`${keyExpr} IN (SELECT value FROM json_each(?))`);
      wArgs.push(JSON.stringify(subset));
    }
    if(untagged&&taggedKeys.length) {
      where.push(`${keyExpr} NOT IN (SELECT value FROM json_each(?))`);
      wArgs.push(JSON.stringify(taggedKeys));
    }
    return true;
  };

  // 1. 站内录音（matrix_recordings）
  const includeSite=forFacets?true:(!undated&&source!=='dedao');
  if(includeSite) {
    const where=['r.user_id=?','r.deleted_at IS NULL','r.mode=?'],wArgs=[owner,mode];
    let ok=true;
    if(!forFacets) {
      if(rangeStart&&rangeEnd){where.push('r.business_day>=? AND r.business_day<=?');wArgs.push(rangeStart,rangeEnd);}
      if(source==='import')ok=addKeyFilter(where,wArgs,'r.id',importSiteIds);
      else if(source==='haoduoyu'&&importSiteIds.length){
        where.push('r.id NOT IN (SELECT value FROM json_each(?))');
        wArgs.push(JSON.stringify(importSiteIds));
      }
      if(ok)ok=addKeyFilter(where,wArgs,'r.id',tagMatchedKeys);
      if(ok&&q) {
        const qParts=[
          "instr(lower(ifnull(r.title,'')),lower(?))>0",
          "instr(lower(ifnull(r.organized,'')),lower(?))>0",
          "instr(lower(ifnull(r.transcript,'')),lower(?))>0",
        ];
        wArgs.push(q,q,q);
        const siteQTags=qTagMatchedKeys.filter(k=>!k.startsWith('archive:')&&!k.startsWith('history:'));
        if(siteQTags.length){qParts.push('r.id IN (SELECT value FROM json_each(?))');wArgs.push(JSON.stringify(siteQTags));}
        where.push('('+qParts.join(' OR ')+')');
      }
    }
    if(ok) {
      if(forFacets) {
        parts.push(`SELECT r.id AS id,r.business_day AS date,'haoduoyu' AS raw_source FROM matrix_recordings r WHERE ${where.join(' AND ')}`);
        args.push(...wArgs);
      } else {
        const ctxSql=q
          ?`CASE WHEN instr(lower(ifnull(r.title,'')),lower(?))>0 THEN r.title
              WHEN instr(lower(ifnull(r.organized,'')),lower(?))>0 THEN substr(r.organized,max(1,instr(lower(r.organized),lower(?))-40),140)
              WHEN instr(lower(ifnull(r.transcript,'')),lower(?))>0 THEN substr(r.transcript,max(1,instr(lower(r.transcript),lower(?))-40),140)
              ELSE NULL END`
          :'NULL';
        const ctxArgs=q?[q,q,q,q,q]:[];
        parts.push(`SELECT r.id AS id,'site' AS kind,'haoduoyu' AS raw_source,NULL AS category,
          ifnull(r.title,'') AS title,r.business_day AS date,r.started_at AS started_at,
          ifnull(r.duration_ms,0) AS duration_ms,r.status AS status,ifnull(r.error,'') AS error,
          ifnull(r.audio_store,'none') AS audio_store,ifnull(r.audio_bytes,0) AS audio_bytes,
          ifnull(r.drive_state,'none') AS drive_state,substr(ifnull(r.transcript,''),1,120) AS preview,
          CASE WHEN r.transcript IS NOT NULL AND length(r.transcript)>0 THEN 1 ELSE 0 END AS has_transcript,
          CASE WHEN r.organized IS NOT NULL AND length(r.organized)>0 THEN 1 ELSE 0 END AS has_organized,
          ${ctxSql} AS match_ctx,NULL AS audio_json,NULL AS body,
          CASE WHEN r.business_day IS NULL OR r.business_day='' THEN 1 ELSE 0 END AS sort_undated,
          ifnull(r.business_day,'') AS sort_date,r.id AS sort_id
          FROM matrix_recordings r WHERE ${where.join(' AND ')}`);
        args.push(...ctxArgs,...wArgs);
      }
    }
  }

  // 2. Drive 归档录音（matrix_drive_archive public，跨页去重）
  const includeArchive=forFacets?true:(source!=='import'||importArchiveKeys.length>0);
  if(includeArchive) {
    const access=recordingVisible('a',env);
    const where=[`a.kind='recording'`,`a.visibility='public'`,access.where,NOT_LINKED_SITE];
    const wArgs=[...access.args,owner];
    if(mode==='long'){where.push(`coalesce(a.category,'') NOT IN ('01-语音速记',?)`);wArgs.push(HISTORY_CATEGORY);}
    else where.push(`a.source='dedao' AND a.category='01-语音速记'`);
    let ok=true;
    if(!forFacets) {
      if(source==='dedao'||source==='haoduoyu') {
        where.push('a.source=?');wArgs.push(source);
        if(importArchiveKeys.length){where.push(`('archive:'||a.id) NOT IN (SELECT value FROM json_each(?))`);wArgs.push(JSON.stringify(importArchiveKeys));}
      } else if(source==='import') {
        ok=addKeyFilter(where,wArgs,"('archive:'||a.id)",importArchiveKeys);
      }
      if(undated)where.push('a.date IS NULL');
      else if(rangeStart&&rangeEnd){where.push('a.date>=? AND a.date<=?');wArgs.push(rangeStart,rangeEnd);}
      if(ok)ok=addKeyFilter(where,wArgs,"('archive:'||a.id)",tagMatchedKeys);
      if(ok&&q) {
        const qParts=[
          "instr(lower(ifnull(a.title,'')),lower(?))>0",
          "instr(lower(ifnull(a.organized,'')),lower(?))>0",
          "instr(lower(ifnull(a.transcript,'')),lower(?))>0",
        ];
        wArgs.push(q,q,q);
        const archQTags=qTagMatchedKeys.filter(k=>k.startsWith('archive:'));
        if(archQTags.length){qParts.push(`('archive:'||a.id) IN (SELECT value FROM json_each(?))`);wArgs.push(JSON.stringify(archQTags));}
        where.push('('+qParts.join(' OR ')+')');
      }
    }
    if(ok) {
      if(forFacets) {
        parts.push(`SELECT ('archive:'||a.id) AS id,a.date AS date,a.source AS raw_source FROM matrix_drive_archive a WHERE ${where.join(' AND ')}`);
        args.push(...wArgs);
      } else {
        const ctxSql=q
          ?`CASE WHEN instr(lower(ifnull(a.title,'')),lower(?))>0 THEN a.title
              WHEN instr(lower(ifnull(a.organized,'')),lower(?))>0 THEN substr(a.organized,max(1,instr(lower(a.organized),lower(?))-40),140)
              WHEN instr(lower(ifnull(a.transcript,'')),lower(?))>0 THEN substr(a.transcript,max(1,instr(lower(a.transcript),lower(?))-40),140)
              ELSE NULL END`
          :'NULL';
        const ctxArgs=q?[q,q,q,q,q]:[];
        parts.push(`SELECT ('archive:'||a.id) AS id,'archive' AS kind,a.source AS raw_source,a.category AS category,
          ifnull(a.title,'') AS title,a.date AS date,NULL AS started_at,
          ifnull(a.duration_ms,0) AS duration_ms,'done' AS status,'' AS error,
          'drive' AS audio_store,0 AS audio_bytes,'done' AS drive_state,
          substr(ifnull(a.transcript,''),1,120) AS preview,
          CASE WHEN a.transcript IS NOT NULL AND length(a.transcript)>0 THEN 1 ELSE 0 END AS has_transcript,
          CASE WHEN a.organized IS NOT NULL AND length(a.organized)>0 THEN 1 ELSE 0 END AS has_organized,
          ${ctxSql} AS match_ctx,a.audio_json AS audio_json,NULL AS body,
          CASE WHEN a.date IS NULL OR a.date='' THEN 1 ELSE 0 END AS sort_undated,
          ifnull(a.date,'') AS sort_date,('archive:'||a.id) AS sort_id
          FROM matrix_drive_archive a WHERE ${where.join(' AND ')}`);
        args.push(...ctxArgs,...wArgs);
      }
    }
  }

  // 3. 历史录音（仅 mode=long 且开关与归属全开；仅作内部 kind='history'，用户可见 source 为 haoduoyu）
  const includeHistory=mode==='long'&&historyEnabled(env,owner)&&(forFacets||(source!=='dedao'&&source!=='import'));
  if(includeHistory) {
    const where=[
      `a.kind='recording'`,`a.source='haoduoyu'`,`a.category=?`,
      `a.visibility='hidden'`,`a.id GLOB 'history:*'`,`json_extract(a.body,'$.owner')=?`,
    ];
    const wArgs=[HISTORY_CATEGORY,digest(owner)];
    let ok=true;
    if(!forFacets) {
      if(undated)where.push('a.date IS NULL');
      else if(rangeStart&&rangeEnd){where.push('a.date>=? AND a.date<=?');wArgs.push(rangeStart,rangeEnd);}
      ok=addKeyFilter(where,wArgs,'a.id',tagMatchedKeys);
      if(ok&&q) {
        const qParts=["instr(lower(ifnull(a.title,'')),lower(?))>0"];
        wArgs.push(q);
        const histQTags=qTagMatchedKeys.filter(k=>k.startsWith('history:'));
        if(histQTags.length){qParts.push('a.id IN (SELECT value FROM json_each(?))');wArgs.push(JSON.stringify(histQTags));}
        where.push('('+qParts.join(' OR ')+')');
      }
    }
    if(ok) {
      if(forFacets) {
        parts.push(`SELECT a.id AS id,a.date AS date,'haoduoyu' AS raw_source FROM matrix_drive_archive a WHERE ${where.join(' AND ')}`);
        args.push(...wArgs);
      } else {
        parts.push(`SELECT a.id AS id,'history' AS kind,'haoduoyu' AS raw_source,a.category AS category,
          ifnull(a.title,'') AS title,a.date AS date,NULL AS started_at,
          ifnull(a.duration_ms,0) AS duration_ms,'ready' AS status,'' AS error,
          'drive' AS audio_store,0 AS audio_bytes,'done' AS drive_state,
          '' AS preview,0 AS has_transcript,0 AS has_organized,
          NULL AS match_ctx,a.audio_json AS audio_json,a.body AS body,
          CASE WHEN a.date IS NULL OR a.date='' THEN 1 ELSE 0 END AS sort_undated,
          ifnull(a.date,'') AS sort_date,a.id AS sort_id
          FROM matrix_drive_archive a WHERE ${where.join(' AND ')}`);
        args.push(...wArgs);
      }
    }
  }

  return {sql:parts.join(' UNION ALL '),args};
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

  const union=buildUnion({mode,owner,env,rangeStart,rangeEnd,undated,source,q,tags,untagged,labelMap,origins,forFacets:false});
  let pageRows=[],next=null,total=0;
  if(union.sql) {
    const countRow=await store.get(`SELECT count(*) AS n FROM (${union.sql})`,...union.args);
    total=Number(countRow?.n||0);
    if(total>offset) {
      const rows=await store.all(`SELECT * FROM (${union.sql}) ORDER BY sort_undated ASC, sort_date DESC, sort_id DESC LIMIT ? OFFSET ?`,
        ...union.args,limit+1,offset);
      next=rows.length>limit?offset+limit:null;
      pageRows=rows.slice(0,limit);
    }
  }

  // 仅为当前页的站内录音（<=50条）附带 archive_id
  const sitePageRows=pageRows.filter(r=>r.kind==='site').map(r=>({id:r.id,mode,source:'app',drive_state:r.drive_state}));
  const folders=sitePageRows.length?await visibleRecordingFolders(store,owner,sitePageRows,env).catch(()=>new Map()):new Map();

  const items=pageRows.map(row=>{
    const itemLabels=labelMap[row.id]||[];
    const itemOrigin=origins[row.id]||null;
    if(row.kind==='site') {
      return {
        id:row.id,kind:'site',source:itemOrigin==='import'?'import':'haoduoyu',origin:itemOrigin,
        title:row.title,date:row.date||null,undated:!row.date,
        started_at:row.started_at,duration_ms:row.duration_ms,
        status:row.status,status_label:statusLabelFn?statusLabelFn({...row,mode},0):row.status,
        labels:itemLabels,
        preview:String(row.preview||'').replace(/\s+/g,' ').slice(0,80),
        snippet:q?snippetOf(row.match_ctx):null,
        has_transcript:Boolean(row.has_transcript),has_organized:Boolean(row.has_organized),
        archive_id:folders.get(row.id)||null,
      };
    }
    if(row.kind==='archive') {
      const folderId=row.id.slice('archive:'.length);
      const files=JSON.parse(row.audio_json||'[]');
      const playable=players.has(row.raw_source)?files.filter(f=>f.playId).map(f=>({name:f.name,url:'/api/v1/drive-archive/recordings/'+folderId+'/audio/'+f.playId})):[];
      return {
        id:row.id,kind:'archive',archive_id:folderId,source:itemOrigin==='import'?'import':row.raw_source,origin:itemOrigin,
        category:row.category,title:row.title,date:row.date||null,undated:!row.date,
        duration_ms:row.duration_ms,status:'done',status_label:'已归档',
        labels:itemLabels,
        preview:String(row.preview||'').replace(/\s+/g,' ').slice(0,80),
        snippet:q?snippetOf(row.match_ctx):null,
        has_transcript:Boolean(row.has_transcript),has_organized:Boolean(row.has_organized),
        audio:playable,
      };
    }
    const meta=JSON.parse(row.body||'{}');
    const [file]=JSON.parse(row.audio_json||'[]');
    return {
      id:row.id,kind:'history',source:'haoduoyu',origin:null,
      title:row.title,date:row.date||null,undated:!row.date,
      duration_ms:row.duration_ms,status:meta.status||'ready',status_label:row.date?'已归档':'日期待核',
      labels:itemLabels,preview:'',snippet:null,
      has_transcript:false,has_organized:false,
      review:meta.review||null,raw_date_hint:meta.raw_date_hint||null,
      ...(players.has('haoduoyu')&&file?{play:file.playId,extension:file.name.slice(file.name.lastIndexOf('.'))}:{}),
    };
  });

  let facets=undefined;
  if(wantFacets) {
    const base=buildUnion({mode,owner,env,rangeStart:null,rangeEnd:null,undated:false,source:'all',q:'',tags:[],untagged:false,labelMap,origins,forFacets:true});
    const yearRows=base.sql?await store.all(`SELECT substr(date,1,4) AS y,count(*) AS c FROM (${base.sql}) WHERE date IS NOT NULL AND date<>'' GROUP BY y ORDER BY y DESC`,...base.args):[];
    const monthWhere=year?`WHERE date IS NOT NULL AND substr(date,1,4)=?`:`WHERE date IS NOT NULL AND date<>''`;
    const monthArgs=year?[...base.args,year]:base.args;
    const monthRows=base.sql?await store.all(`SELECT substr(date,1,7) AS m,count(*) AS c FROM (${base.sql}) ${monthWhere} GROUP BY m ORDER BY m DESC`,...monthArgs):[];
    const statRow=base.sql?await store.get(`SELECT count(*) AS total, sum(CASE WHEN date IS NULL OR date='' THEN 1 ELSE 0 END) AS undated FROM (${base.sql})`,...base.args):{total:0,undated:0};
    const importKeys=Object.keys(origins).filter(k=>origins[k]==='import');
    const srcSql=importKeys.length
      ?`SELECT CASE WHEN id IN (SELECT value FROM json_each(?)) THEN 'import' ELSE raw_source END AS s,count(*) AS c FROM (${base.sql}) GROUP BY s`
      :`SELECT raw_source AS s,count(*) AS c FROM (${base.sql}) GROUP BY s`;
    const srcArgs=importKeys.length?[JSON.stringify(importKeys),...base.args]:base.args;
    const srcRows=base.sql?await store.all(srcSql,...srcArgs):[];
    const taggedKeys=Object.keys(labelMap);
    const taggedRow=base.sql&&taggedKeys.length
      ?await store.get(`SELECT count(*) AS c FROM (${base.sql}) WHERE id IN (SELECT value FROM json_each(?))`,...base.args,JSON.stringify(taggedKeys))
      :{c:0};
    const tagMap=new Map();
    if(taggedKeys.length&&base.sql) {
      const present=await store.all(`SELECT id FROM (${base.sql}) WHERE id IN (SELECT value FROM json_each(?))`,...base.args,JSON.stringify(taggedKeys));
      for(const {id} of present)for(const t of labelMap[id]||[])tagMap.set(t,(tagMap.get(t)||0)+1);
    }
    const baseTotal=Number(statRow?.total||0);
    facets={
      years:yearRows.map(r=>({year:r.y,count:Number(r.c)})),
      months:monthRows.map(r=>({month:r.m,count:Number(r.c)})),
      sources:srcRows.map(r=>({source:r.s,count:Number(r.c)})),
      tags:[...tagMap.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([tag,count])=>({tag,count})),
      untagged:Math.max(0,baseTotal-Number(taggedRow?.c||0)),
      undated:Number(statRow?.undated||0),
      total:baseTotal,
    };
  }
  return json({mode,items,next,total,...(facets?{facets}:{})});
}
