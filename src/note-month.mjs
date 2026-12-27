import {fail} from './security.mjs';
import {consistentRead} from './storage.mjs';
import {snapshotDate} from './business-snapshot.mjs';
import {noteEntryQuery} from './note-entry-validation.mjs';
import {labelsFor,labelsForView} from './note-entries.mjs';

// A month is returned in full or not at all. In particular, never turn an
// exhausted budget into an apparently empty calendar day.
const MAX_ROWS=2000, MAX_BYTES=1048576;
const tooLarge=()=>fail(413,'NOTES_MONTH_LIMIT','该月记录超过完整读取上限，请缩小范围后核对');
const sources=[
  {table:'matrix_daily_notes',category:'life',legacy:true},
  {table:'matrix_daily_work_notes',category:'work',legacy:true},
  {table:'matrix_note_entries',category:'life',legacy:false},
  {table:'matrix_note_entries',category:'work',legacy:false},
];

// Export the actual statements for query-plan regression checks, so tests
// verify the same range predicates that are used in production.
export function noteMonthQueries(source) {
  const clause=alias=>alias+'user_id=?'+(source.legacy?'':' AND '+alias+'category=?')+
    ' AND '+alias+'date>=? AND '+alias+'date<=? AND '+alias+'deleted_at IS NULL'+(source.legacy?" AND text<>''":'');
  const stat='SELECT count(*) AS n,coalesce(sum(length(CAST(text AS BLOB))),0) AS bytes FROM '+
    '(SELECT text FROM '+source.table+' WHERE '+clause('')+' LIMIT ?)';
  const alias=source.legacy?'':'e.';
  const select=source.legacy?'date,text,updated_at':'e.id,e.category,e.date,e.text,e.created_at,e.updated_at,(SELECT label FROM matrix_note_entry_labels l WHERE l.user_id=e.user_id AND l.entry_id=e.id ORDER BY label LIMIT 1) AS label';
  const from=source.legacy?source.table:source.table+' e';
  const rows='SELECT '+select+' FROM '+from+' WHERE '+clause(alias)+' ORDER BY '+alias+'date'+(source.legacy?'':',e.created_at,e.id')+' LIMIT ?';
  return {stat,rows};
}
export const noteMonthSources=Object.freeze(sources.map(source=>Object.freeze({...source})));
const params=(source,owner,start,end,limit)=>[owner,...(source.legacy?[]:[source.category]),start,end,limit];

// 四个来源各从月份边界按索引找一条。没有更早的记录才返回 null。
export function adjacentNoteMonths(owner,start,end) {
  const args=[],fields=[];
  for(const [op,bound,order,name] of [['<',start,'DESC','previous'],['>',end,'ASC','next']]) {
    const candidates=sources.map(({table,legacy,category})=>{
      args.push(owner,...(legacy?[]:[category]),bound);
      return 'SELECT date FROM (SELECT date FROM '+table+' WHERE user_id=?'+(legacy?'':' AND category=?')+
        ' AND date'+op+'? AND deleted_at IS NULL'+(legacy?" AND text<>''":'')+' ORDER BY date '+order+' LIMIT 1)';
    });
    fields.push('(SELECT substr(date,1,7) FROM ('+candidates.join(' UNION ALL ')+') ORDER BY date '+order+' LIMIT 1) AS '+name);
  }
  return ['SELECT '+fields.join(','),...args];
}

export async function handleNoteMonth(db,request,owner,initialRevision,signedIn=false) {
  if(request.method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','月记录只提供读取');
  const header=request.headers.get('X-Note-Labels-Version'),aware=header==='3'?3:header==='2'?2:header==='1'?1:0;
  const query=new URL(request.url).searchParams;
  noteEntryQuery(query,['month']);
  const month=query.get('month');
  if(!month||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month.startsWith('0000'))
    throw fail(400,'VALIDATION_ERROR','月份必须为 YYYY-MM');
  const start=month+'-01',end=month+'-31';
  return consistentRead(db,async store=>{
    if(!await store.get('SELECT id FROM users WHERE id=?',owner))throw fail(503,'NOTES_CONFIG','碎碎念归属尚未核实');
    let count=0,bytes=0;
    const counts=[];
    for(const source of sources) {
      const stats=await store.get(noteMonthQueries(source).stat,...params(source,owner,start,end,MAX_ROWS-count+1));
      count+=stats.n;bytes+=stats.bytes;
      if(count>MAX_ROWS||bytes>MAX_BYTES)tooLarge();
      counts.push(stats.n);
    }
    const days=new Map();
    for(const [index,source] of sources.entries()) {
      const rows=await store.all(noteMonthQueries(source).rows,...params(source,owner,start,end,counts[index]+1));
      if(rows.length!==counts[index])throw fail(503,'NOTES_DATA','月记录读取数量无法核对');
      const labelsByEntry=source.legacy||!aware?new Map():await labelsFor(store,owner,rows,aware);
      for(const row of rows) {
        try {if(snapshotDate(row.date)!==row.date||!row.date.startsWith(month+'-'))throw Error();}catch {throw fail(503,'NOTES_DATA','月记录日期无法核对');}
        const category=source.legacy?source.category:row.category;
        if(!['life','work'].includes(category)||typeof row.text!=='string'||!source.legacy&&row.label!==null&&typeof row.label!=='string')
          throw fail(503,'NOTES_DATA','月记录内容无法核对');
        const item={entity_id:source.legacy?'legacy-'+category+':'+row.date:'note-entry:'+row.id,
          source:source.legacy?'legacy_daily_note':'note_entry',category,...(aware>=2?{labels:source.legacy?(aware===3?[category==='work'?'工作':'生活']:[]):labelsForView(row,labelsByEntry,aware)}:{label:source.legacy||!aware?null:labelsByEntry.get(row.id)?.[0]??null}),
          text:row.text,created_at:source.legacy?null:row.created_at,updated_at:row.updated_at};
        if(!days.has(row.date))days.set(row.date,[]);
        days.get(row.date).push(item);
      }
    }
    const value={format:'haoduoyu-note-month-v1',month,complete:true,labels_version:aware,days:[...days].sort(([a],[b])=>a.localeCompare(b)).map(([date,items])=>({
      date,items:items.sort((a,b)=>String(a.created_at??'').localeCompare(String(b.created_at??''))||a.entity_id.localeCompare(b.entity_id))
    }))};
    if(signedIn&&request.headers.get('X-Note-Neighbors')==='1')
      value.neighbors=await store.get(...adjacentNoteMonths(owner,start,end));
    const serialized=JSON.stringify({data:value});
    if(Buffer.byteLength(serialized)>MAX_BYTES)tooLarge();
    return new Response(serialized,{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  },initialRevision);
}
