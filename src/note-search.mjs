// 组合查找只读本人碎碎念。条件放正文，四个来源各自按日期索引翻一段，不回传全文。
import {bodyFor,fail,requireOrigin} from './security.mjs';
import {statement} from './storage.mjs';
import {snapshotDate} from './business-snapshot.mjs';
import {noteLabel} from './note-entry-validation.mjs';
import {noteMonthSources} from './note-month.mjs';
import {limitPublicBusiness} from './public-business.mjs';
import {SEARCH_LENGTH,searchTerms} from '../shared/search-terms.mjs';

const PAGE=30,WINDOW=512;
const sourceName=({legacy,category})=>legacy?(category==='work'?'legacyWork':'legacyLife'):category;
const keys=source=>source.legacy?['date']:['date','created_at','id'];
const invalid=()=>{throw fail(400,'VALIDATION_ERROR','碎碎念搜索条件无效');};

function checkedSearch({start='',end='',label='',words='',first=false,before,...other}) {
  if(Object.keys(other).length||typeof words!=='string'||words.length>SEARCH_LENGTH||!words.isWellFormed()||words.includes('\0')||
    typeof first!=='boolean'||typeof start!=='string'||typeof end!=='string'||typeof label!=='string'||
    Boolean(start)!==Boolean(end)||start&&(snapshotDate(start)>snapshotDate(end))||label&&noteLabel(label,true)!==label)invalid();
  const terms=searchTerms(words);
  if(!start&&!label&&(!first||!terms.length))invalid();
  if(before!==undefined&&(!before||typeof before!=='object'||Array.isArray(before)||!Object.keys(before).length||
    Object.entries(before).some(([name,key])=>{
      const source=noteMonthSources.find(s=>sourceName(s)===name);
      return !source||!Array.isArray(key)||key.length!==keys(source).length||
        key.some(v=>typeof v!=='string'||!v||v.length>40)||snapshotDate(key[0])!==key[0]||start&&(key[0]<start||key[0]>end);
    })))invalid();
  return {start,end,label,terms,first,before};
}

// 与 labelsForView(...,3) 同口径：有新版集合时只给生活记录合并旧标签，覆盖表优先于单标签。
function labelFilter(source,label,args) {
  if(!label||source.legacy)return {join:'',condition:''};
  const match=expr=>{
    args.push(label,label+'/');
    return 'EXISTS (SELECT 1 FROM json_each('+expr+') WHERE value=? OR instr(value,?)=1)';
  };
  args.push(source.category==='life'?'生活':'工作');
  const current=match('coalesce(s.labels_json,json_array(?))');
  const old=match('coalesce(o.labels_json,json_array(l.label))');
  const join=[['sets','s'],['overrides','o'],['','l']].map(([suffix,alias])=>
    ' LEFT JOIN matrix_note_entry_label'+(suffix?'_'+suffix:'s')+' '+alias+' ON '+alias+'.user_id=e.user_id AND '+alias+'.entry_id=e.id').join('');
  return {join,condition:' AND ('+current+' OR '+(source.category==='work'?'s.entry_id IS NULL AND ':'')+old+')'};
}

function scan(db,owner,source,{terms,label,first,start,end,before},edge=false) {
  const key=keys(source),from=before?.[sourceName(source)],dir=first?' ASC':' DESC';
  const args=[owner,...(source.legacy?[]:[source.category])];
  let where='user_id=?'+(source.legacy?'':' AND category=?');
  if(from) {
    where+=' AND ('+key.join(',')+')'+(first?'>':'<')+'('+key.map(()=>'?').join(',')+')';
    args.push(...from);
  }
  if(start) {
    where+=' AND date>=? AND date<=?';
    args.push(first&&from?from[0]:start,!first&&from?from[0]:end);
  }
  const range=' FROM '+source.table+' WHERE '+where+' ORDER BY '+key.map(k=>k+dir).join(',');
  if(edge)return statement(db,'SELECT '+key.join(',')+range+' LIMIT 1 OFFSET '+(WINDOW-1),...args);
  const at='instr(lower(e.text),lower(?))';
  const excerpt=terms.length?'substr(e.text,max(1,'+at+'-40),220) AS text,'+at+'>41 AS cut':'substr(e.text,1,220) AS text,0 AS cut';
  const filters=labelFilter(source,label,args);
  const sql='SELECT e.date,e.created_at,'+(source.legacy?'e.date':'e.id')+' AS id,'+excerpt+
    ' FROM (SELECT user_id,date,created_at,text,deleted_at'+(source.legacy?'':',id')+range+' LIMIT '+WINDOW+') e'+filters.join+
    " WHERE e.deleted_at IS NULL AND e.text<>''"+filters.condition+terms.map(()=>' AND '+at+'>0').join('')+
    ' ORDER BY '+key.map(k=>'e.'+k+dir).join(',')+' LIMIT '+(PAGE+1);
  return statement(db,sql,...(terms.length?[terms[0],terms[0]]:[]),...args,...terms);
}

export async function handleNoteSearch(db,request,owner,origin,session) {
  if(request.method!=='POST')throw fail(405,'METHOD_NOT_ALLOWED','请从搜索框查找');
  if(!session||session.userId!==owner)throw fail(403,'FORBIDDEN','请由本人登录后查找');
  requireOrigin(request,origin);
  if(request.headers.get('X-Public-Business')!=='1')throw fail(403,'CSRF','请从工作台查找');
  if(new URL(request.url).search)invalid();
  limitPublicBusiness(origin+':'+owner,false);
  const query=checkedSearch(await bodyFor(request)),items=[],next={},short=[];
  const sources=noteMonthSources.filter(s=>(!query.before||query.before[sourceName(s)])&&
    (!s.legacy||!query.label||query.label===(s.category==='work'?'工作':'生活')));
  if(!sources.length)invalid();
  const found=await db.batch(sources.map(source=>scan(db,owner,source,query)));
  const cursor=(source,row)=>{next[sourceName(source)]=keys(source).map(k=>row[k]);};
  sources.forEach((source,i)=>{
    const rows=found[i].results,page=rows.slice(0,PAGE);
    if(rows.length>PAGE)cursor(source,page.at(-1));else short.push(source);
    for(const row of page)items.push({...row,source:sourceName(source),category:source.category,cut:Boolean(row.cut)});
  });
  // 只读索引上的边界键。即使一条都没命中，也能从最后检查的位置继续。
  if(short.length) {
    const edges=await db.batch(short.map(source=>scan(db,owner,source,query,true)));
    short.forEach((source,i)=>{const row=edges[i].results[0];if(row)cursor(source,row);});
  }
  return Response.json({data:{items,next}},{headers:{'Cache-Control':'private, no-store'}});
}
