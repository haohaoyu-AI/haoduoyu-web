import {bodyFor,equalSecret,fail} from './security.mjs';
import {mutate,storeFor} from './storage.mjs';
import {roots,driveId,audioName,batchSize,validDate,weekday,safePath,recordingFolder} from '../shared/drive-archive.mjs';
import {playArchiveAudio} from './drive-archive-audio.mjs';

const json=data=>Response.json({data});
const validId=id=>typeof id==='string'&&driveId.test(id);
const validHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const optionalText=value=>value===null||typeof value==='string';
function check(condition) {
  if(!condition)throw fail(400,'INVALID_ARCHIVE','请核对归档字段和查询条件');
}
function notFound() {
  throw fail(404,'NOT_FOUND','归档不存在');
}
function validate(item) {
  check(item&&validId(item.id)&&validHash(item.fingerprint)&&(item.previous===null||validHash(item.previous)));
  check(item.date===null||validDate(item.date));
  check(typeof item.title==='string'&&item.title.length<=2000&&safePath(item.drive_path));
  check(typeof item.source==='string'&&Object.hasOwn(roots,item.source)&&item.drive_path.startsWith(roots[item.source]+'/'));
  const relative=item.drive_path.slice(roots[item.source].length+1);
  check(!relative.split('/').includes('日期待核')||item.date===null);
  if(item.source==='obsidian') {
    check(item.kind==='diary'&&/\.md$/i.test(relative)&&typeof item.body==='string');
    check(item.score===null||Number.isFinite(item.score));
    check(item.weekday===null||/^星期[日天一二三四五六]$/.test(item.weekday));
    return;
  }
  check(item.kind==='recording'&&recordingFolder(relative)&&relative.split('/')[0]===item.category);
  check(item.duration_ms===null||Number.isSafeInteger(item.duration_ms)&&item.duration_ms>=0);
  check(optionalText(item.transcript)&&optionalText(item.organized));
  check(Array.isArray(item.audio)&&item.audio.length<=100&&item.audio.every(file=>
    validId(file?.id)&&typeof file.name==='string'&&audioName.test(file.name)));
}

const columns=['kind','source','date','weekday','title','score','body','category','duration_ms','transcript','organized','drive_path','audio_json','fingerprint'];
const upsert=`INSERT INTO matrix_drive_archive(id,${columns.join(',')}) VALUES(?,${columns.map(()=>'?').join(',')})
  ON CONFLICT(id) DO UPDATE SET ${columns.map(name=>name+'=excluded.'+name).join(',')}`;

async function sync(db,request,token,params) {
  if(!equalSecret(request.headers.get('authorization'),'Bearer '+token))
    throw fail(401,'UNAUTHORIZED','归档写入凭证无效');
  if(request.method==='GET') {
    const after=params.get('after')??'';
    check(!after||validId(after));
    const items=await storeFor(db).all('SELECT id,fingerprint FROM matrix_drive_archive WHERE id>? ORDER BY id LIMIT 500',after);
    return json({items,next:items.length===500?items.at(-1).id:null});
  }
  if(request.method!=='POST')notFound();
  const {items}=await bodyFor(request);
  check(Array.isArray(items)&&items.length>0&&items.length<=batchSize);
  items.forEach(validate);
  const ids=items.map(item=>item.id);
  check(new Set(ids).size===items.length);
  const result=await mutate(db,async store=>{
    const rows=await store.all(`SELECT id,fingerprint FROM matrix_drive_archive WHERE id IN (${ids.map(()=>'?').join(',')})`,...ids);
    const current=new Map(rows.map(row=>[row.id,row.fingerprint]));
    let written=0;
    for(const item of items) {
      const before=current.get(item.id)??null;
      if(before===item.fingerprint)continue;
      if(before!==item.previous)throw fail(409,'ARCHIVE_CHANGED','归档已有更新，请重新同步');
      const diary=item.kind==='diary';
      const audio=diary?[]:item.audio.map(({id,name})=>({id,name}));
      store.queue(upsert,item.id,item.kind,item.source,item.date,diary?item.weekday??weekday(item.date):weekday(item.date),
        item.title,diary?item.score:null,diary?item.body:null,diary?null:item.category,diary?null:item.duration_ms,
        diary?null:item.transcript,diary?null:item.organized,item.drive_path,JSON.stringify(audio),item.fingerprint);
      written++;
    }
    return {written,replayed:written===0};
  });
  return json({written:result.written});
}

const summary='id,kind,source,date,weekday,title,score,category,duration_ms';

function playable(id,files) {
  return files.map(({name},i)=>({name,url:'/api/v1/drive-archive/recordings/'+id+'/audio/'+i}));
}

// 只抽取列表开头的可读内容。详情始终保留完整的 Markdown。
function diarySummary(text) {
  const visible=text.replace(/^\uFEFF/,'').replace(/^---[ \t]*\r?\n[\s\S]*?(?:\n---(?:\r?\n|$)|$)/,'')
    .replace(/<!--[\s\S]*?(?:-->|$)/g,'').replace(/^#{1,6}[ \t]+.*$/gm,'')
    .replace(/!?(?:\[([^\]\n]*)\]\([^\n)]*\))/g,'$1').replace(/[*_`]/g,'')
    .replace(/\s+/g,' ').trim();
  const chars=Array.from(visible);
  return chars.length>90?chars.slice(0,90).join('')+'…':visible;
}

function sentence(text,q) {
  if(!text)return null;
  // SQLite lower() 只折叠 ASCII；保持 JS 字符偏移和数据库匹配一致。
  const fold=s=>s.replace(/[A-Z]/g,ch=>ch.toLowerCase());
  const start=fold(text).indexOf(fold(q)),end=start+q.length;
  if(start<0)return text;
  const before=text.slice(0,start).split(/[。！？!?；\r\n]/).at(-1);
  const after=text.slice(end).match(/^[^。！？!?；\r\n]*[。！？!?；]?/)[0];
  return (before+text.slice(start,end)+after).trim();
}

async function diaryMonths(store,year) {
  check(year!==null&&/^\d{4}$/.test(year));
  const rows=await store.all(`SELECT substr(date,1,7) AS month,count(*) AS count FROM matrix_drive_archive
    WHERE kind='diary' AND date BETWEEN ? AND ? GROUP BY substr(date,1,7)`,year+'-01-01',year+'-12-31');
  const counts=new Map(rows.map(row=>[row.month,row.count]));
  const months=Array.from({length:12},(_,i)=>{
    const month=year+'-'+String(i+1).padStart(2,'0');
    return {month,count:counts.get(month)??0};
  });
  return json({year,months,total:rows.reduce((sum,row)=>sum+row.count,0)});
}

async function list(store,kind,params) {
  const filters=['kind=?'],args=[kind];
  const year=params.get('year'),month=params.get('month'),pending=params.get('pending'),q=params.get('q');
  const limit=Number(params.get('limit')??50),offset=Number(params.get('offset')??0);
  check(Number.isInteger(limit)&&limit>=1&&limit<=100&&Number.isSafeInteger(offset)&&offset>=0);
  const date=params.get('date');
  if(date!==null) {
    check(validDate(date)&&year===null&&month===null&&pending===null);
    filters.push('date=?');
    args.push(date);
  } else if(pending!==null) {
    check(pending==='1'&&year===null&&month===null);
    filters.push('date IS NULL');
  } else if(year!==null||month!==null) {
    check(year===null||/^\d{4}$/.test(year));
    check(month===null||/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&(!year||month.startsWith(year+'-')));
    filters.push('date BETWEEN ? AND ?');
    args.push(month?month+'-01':year+'-01-01',month?month+'-31':year+'-12-31');
  }
  for(const key of ['source','category','drive_path']) {
    const value=params.get(key);
    if(value===null)continue;
    check(kind==='recording'&&value&&value.length<=4096);
    if(key==='source')check(['dedao','haoduoyu'].includes(value));
    if(key==='drive_path')check(safePath(value));
    filters.push(key+'=?');
    args.push(value);
  }

  // 在数据库里截取命中处的上下文，避免跨年查找时把整页长录音原稿搬进 Worker。
  let search='',hits='NULL AS match_field,NULL AS context';
  if(q!==null) {
    check(q.trim()&&q.length<=120&&!q.includes('\0'));
    const fields=kind==='diary'?['title','body']:['title','transcript','organized'];
    const pos=field=>'instr(lower('+field+'),search.term)';
    search=' CROSS JOIN (SELECT lower(?) AS term) AS search';
    args.unshift(q);
    filters.push('('+fields.map(field=>pos(field)+'>0').join(' OR ')+')');
    const cases=select=>'CASE '+fields.map(field=>'WHEN '+pos(field)+'>0 THEN '+select(field)).join(' ')+' END';
    hits=cases(field=>"'"+field+"'")+' AS match_field,'+
      cases(field=>'substr('+field+',max(1,'+pos(field)+'-72),length(search.term)+144)')+' AS context';
  }
  const extra=kind==='diary'?'substr(body,1,1280) AS opening':'drive_path,audio_json';
  const rows=await store.all(`SELECT ${summary},${hits},${extra},json_array_length(audio_json) AS audio_count
    FROM matrix_drive_archive${search} WHERE ${filters.join(' AND ')} ORDER BY date DESC,id DESC LIMIT ? OFFSET ?`,
    ...args,limit+1,offset);
  const items=rows.slice(0,limit).map(({context,opening,audio_json,...item})=>({
    ...item,snippet:sentence(context,q),
    ...(kind==='diary'?{summary:diarySummary(opening)}:{audio:playable(item.id,JSON.parse(audio_json))}),
  }));
  return json({items,next:rows.length>limit?offset+limit:null});
}

export async function handleDriveArchive(db,request,route,env) {
  const token=env.DRIVE_ARCHIVE_SYNC_TOKEN;
  if(env.PUBLIC_BUSINESS_MODE!=='1'||typeof token!=='string'||token.length<32)notFound();
  const params=new URL(request.url).searchParams;
  if(route==='/drive-archive/sync')return sync(db,request,token,params);
  const match=/^\/drive-archive\/(diaries|recordings)(?:\/([\w-]+)(?:\/audio\/(\d+))?)?$/.exec(route);
  if(!match||request.method!=='GET')notFound();
  const [,collection,id,part]=match,kind=collection==='diaries'?'diary':'recording';
  const store=storeFor(db);
  if(!id)return list(store,kind,params);
  if(kind==='diary'&&id==='months'&&part===undefined)return diaryMonths(store,params.get('year'));
  check(validId(id));
  const fields=part===undefined?summary+',drive_path,body,transcript,organized,audio_json':'id,drive_path,source,audio_json';
  const row=await store.get(`SELECT ${fields} FROM matrix_drive_archive WHERE kind=? AND id=?`,kind,id);
  if(!row)notFound();
  const {audio_json,...detail}=row,audio=JSON.parse(audio_json);
  if(part!==undefined) {
    if(!audio[Number(part)])notFound();
    return playArchiveAudio(request,env,detail,audio[Number(part)]);
  }
  return json({...detail,audio:playable(row.id,audio)});
}
