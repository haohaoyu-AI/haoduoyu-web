import {diaryView} from './diary-body.mjs';
import {fail,digest} from './security.mjs';
import {diaryHeading} from '../shared/diary-text.mjs';
import {driveBinding} from './muse.mjs';
import {beijingDay} from './lib/time.mjs';
import {validDate} from '../shared/drive-archive.mjs';
import {recordingVisible} from './recording-links.mjs';

export const diaryVersion=row=>digest(JSON.stringify([row.id,row.date,row.title,row.fingerprint]));
export const visibleDiary=env=>"kind='diary' AND visibility='public'"+
  (env.DRIVE_ARCHIVE_INCLUDE_REFLECTIONS==='1'?'':" AND instr(drive_path,'/反思/')=0");

// Seven complete calendar buckets, even when no visible data exists. Counts are
// independent signals, not a claim that every source contains distinct events.
export async function museWeek(db,request,env,grant) {
  const owner=grant.userId;
  if(!owner||env.DRIVE_ARCHIVE_PRIVATE_READ!=='1'||!(env.DRIVE_ARCHIVE_SYNC_TOKEN?.length>=32)||
    env.RECORDING_LIBRARY!=='1')throw fail(403,'FORBIDDEN','无法完整读取日记与录音');
  const query=new URL(request.url).searchParams,from=query.get('from'),to=query.get('to');
  const today=beijingDay(Date.now());
  if(query.size!==2||!validDate(from)||!validDate(to)||to>today||to<from||Date.parse(to)-Date.parse(from)>6*86400000)
    throw fail(400,'INVALID_RANGE','请提供截至北京时间今天、最多七天的日期范围');
  const access=recordingVisible('matrix_drive_archive',env);
  const byOwner=(table,select,where='')=>db.prepare('SELECT '+select+' FROM '+table+
    ' WHERE user_id=? AND date BETWEEN ? AND ? '+where).bind(owner,from,to);
  const legacy=table=>byOwner(table,'date',"AND deleted_at IS NULL AND text<>''");
  const [entries,titles,notes,life,work,todos,scores,recordings,archive,input]=(await db.batch([
    db.prepare(diaryView+'SELECT id,date,title,score,fingerprint,source FROM diary_rows WHERE '+visibleDiary(env)+
      ' AND date BETWEEN ? AND ? ORDER BY date,title LIKE \'补记 %\',id DESC LIMIT 501').bind('diary-input:'+owner,from,to),
    byOwner('matrix_diary_titles','date,title,version'),
    byOwner('matrix_note_entries','date,category,count(*) AS n','AND deleted_at IS NULL GROUP BY date,category'),
    legacy('matrix_daily_notes'),legacy('matrix_daily_work_notes'),
    byOwner('matrix_todos','date,count(*) AS n','AND deleted_at IS NULL GROUP BY date'),
    byOwner('matrix_daily_scores','date,score'),
    db.prepare('SELECT business_day AS date,count(*) AS n FROM matrix_recordings WHERE user_id=? AND deleted_at IS NULL AND business_day BETWEEN ? AND ? GROUP BY business_day').bind(owner,from,to),
    db.prepare("SELECT date,count(*) AS n FROM matrix_drive_archive WHERE kind='recording' AND visibility='public' AND "+
      access.where+' AND date BETWEEN ? AND ? GROUP BY date').bind(...access.args,from,to),
    db.prepare("SELECT 1 AS present FROM matrix_idempotency WHERE actor=? AND key=? AND trim(json_extract(response_json,'$.text'))<>''")
      .bind('diary-input:'+owner,today),
  ])).map(result=>result.results);
  if(entries.length>500)throw fail(413,'RANGE_LIMIT','请缩小日期范围');
  const deliveries=grant.session?(await db.prepare(
    "SELECT key,created_at,json_extract(response_json,'$.status') AS status,json_extract(response_json,'$.correction') AS correction "+
    "FROM matrix_idempotency WHERE actor=? AND (key=? OR (key>=? AND key<?)) LIMIT 501")
    .bind('diary-input:'+owner,'delivery:heartbeat','delivery-day:'+from+':','delivery-day:'+to+';').all()).results:[];
  if(deliveries.length>500)throw fail(413,'RANGE_LIMIT','请缩小日期范围');
  const delivery=deliveries.some(row=>row.key==='delivery:heartbeat'&&Date.parse(row.created_at)>Date.now()-1800000);
  const days=[];
  for(let at=Date.parse(from);at<=Date.parse(to);at+=86400000) {
    const date=new Date(at).toISOString().slice(0,10),same=row=>row.date===date;
    const diaries=entries.filter(same).map(row=>({id:row.id,title:row.title,score:row.score,...(row.source==='assistant'?{source:row.source,verified:false}:{expected_hash:diaryVersion(row)})}));
    const title=titles.find(same),hasInput=date===today&&input.length>0;
    const count=rows=>rows.find(same)?.n??0;
    const heading=title?.title??diaryHeading(diaries[0]?.title);
    const receipts=deliveries.filter(r=>r.key.startsWith('delivery-day:'+date+':')).map(r=>({status:r.status,correction:!!r.correction}));
    days.push({date,diaries,...(grant.session?{receipts}:{}),has_input:hasInput,day_title:heading,title_version:title?.version??0,
      no_visible_diary:!diaries.length&&!hasInput,
      no_visible_title:!heading.trim(),
      life:count(notes.filter(r=>r.category==='life'))+Number(life.some(same)),
      work:count(notes.filter(r=>r.category==='work'))+Number(work.some(same)),
      todos:count(todos),score:scores.find(same)?.score??diaries[0]?.score??null,recordings:count(recordings),archive_recordings:count(archive)});
  }
  return Response.json({data:{timezone:'Asia/Shanghai',...(grant.session?{delivery}:{}),drive:grant.binding!=='-'&&grant.binding===driveBinding(env,owner),days}});
}
