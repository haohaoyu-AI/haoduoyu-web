// Partial counts from query receipts only. No SQL, inputs, rows, URLs, accounts
// or request IDs are retained. Evicted isolates can lose unflushed samples.
// A fixed aggregate per UTC day slot, combined by SQLite across concurrent writers.
const buckets=new WeakMap();
const groups=['review','focus','buddy','reading','queue','accounts','todos','reports','recordings','diary'];
export const sampleId=now=>'data-center:reads:'+Math.floor(now/86400000)%2;
const day=now=>new Date(now).toISOString().slice(0,10);
export function sampleView(row,now) {
  let sample;
  try {sample=JSON.parse(row?.detail_json);} catch {return null;}
  if(sample?.day!==day(now))return null;
  const values=groups.filter(k=>Number.isSafeInteger(sample[k])&&sample[k]>0);
  return values.length?Object.fromEntries(values.map(k=>[k,sample[k]])):null;
}
export function measure(db,group,result,now=Date.now()) {
  const rows=result?.meta?.rows_read;
  if(!groups.includes(group)||!Number.isSafeInteger(rows)||rows<1)return result;
  let bucket=buckets.get(db);
  if(!bucket||bucket.slot!==Math.floor(now/86400000)) {
    bucket={slot:Math.floor(now/86400000),since:now,total:0,values:{}};
    buckets.set(db,bucket);
  }
  bucket.values[group]=(bucket.values[group]||0)+rows;
  bucket.total+=rows;
  return result;
}
export function measureQuery(db,sql,actor,result) {
  const group=sql.includes('matrix_review_')?'review':sql.includes('matrix_focus_sessions')?'focus':
    sql.includes('matrix_ai_reports')?'reports':
    sql.includes('matrix_todos')||sql.includes('matrix_unscheduled_todos')||sql.includes('matrix_todo_')?'todos':
    sql.includes('FROM diary_rows')?'diary':
    sql.includes('idempotency')&&typeof actor==='string'&&actor.startsWith('reading-')?'reading':null;
  return group?measure(db,group,result):result;
}
export async function buddyBatch(db,list) {
  const results=await db.batch(list);
  for(const result of results)measure(db,'buddy',result);
  return results;
}
const previousDay="json_extract(matrix_audit.detail_json,'$.day')";
const incomingDay="json_extract(excluded.detail_json,'$.day')";
const merge=groups.map(k=>`'${k}', (CASE WHEN ${previousDay}=${incomingDay}
  THEN coalesce(json_extract(matrix_audit.detail_json,'$.${k}'),0) ELSE 0 END)
  +coalesce(json_extract(excluded.detail_json,'$.${k}'),0)`).join(',');
const save=`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at)
  VALUES(?,'data-center','data-center.reads',?,?,?)
  ON CONFLICT(id) DO UPDATE SET detail_json=json_object('day',${incomingDay},${merge})
  WHERE ${previousDay}<=${incomingDay}`;
// Best effort after the reply. No new reads of business tables, no revision
// changes, no retry storm and no effect on a successful response if D1 fails.
export function flushReads(db,defer,now=Date.now()) {
  const bucket=buckets.get(db);
  if(!defer||!bucket||bucket.slot!==Math.floor(now/86400000))return;
  if(bucket.total<4000&&now-bucket.since<600000)return;
  buckets.delete(db);
  const id=sampleId(now),payload=JSON.stringify({day:day(now),...bucket.values});
  try {
    defer(Promise.resolve().then(()=>db.prepare(save).bind(id,id,payload,new Date(now).toISOString()).run()).catch(()=>{}));
  } catch {}
}
