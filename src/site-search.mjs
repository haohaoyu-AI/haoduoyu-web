// 全局搜索（只读）：待办、碎碎念、想法池里的旧内容。日记和录音各有自己的搜索，这里不碰。
// 要找的字放在请求正文里（POST），不进地址，也就不进访问日志和浏览器历史。这个接口什么都不写。
// D1 按读过的行数算钱：每次每张表只翻最近的 WINDOW 条，找到 PAGE 条就停，更早的由页面带着 before 再来要。
import {bodyFor,fail} from './security.mjs';
import {authenticateBusiness as authenticate,requireBusinessUser as requireUser,requireBusinessCsrf as requireCsrf} from './business-access.mjs';
import {statement,storeFor} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {labelsFor,labelsForView} from './note-entries.mjs';
import {IDEA_LABEL} from './idea-pool.mjs';
import {SEARCH_LENGTH,searchSize,searchTerms} from '../shared/search-terms.mjs';

const PAGE=30,WINDOW=2000;
const dated=['date','created_at','id'],undated=['created_at','id'];
const live='user_id=? AND deleted_at IS NULL';
const note=category=>({table:'matrix_note_entries',where:live+` AND category='${category}'`,key:dated,category});
const legacy=(table,category)=>({table,where:live+" AND text<>''",key:['date'],category,legacy:true});
const SOURCES={
  todo:{table:'matrix_todos',where:live,key:dated,todo:true},
  future:{table:'matrix_unscheduled_todos',where:live,key:undated,todo:true},
  template:{table:'matrix_todo_templates',where:live+' AND archived_at IS NULL',key:undated},
  life:note('life'),work:note('work'),
  legacyLife:legacy('matrix_daily_notes','life'),legacyWork:legacy('matrix_daily_work_notes','work'),
};
const invalid=message=>{throw fail(400,'VALIDATION_ERROR',message);};

function inputFor(body) {
  if(Object.keys(body).some(key=>!['q','before'].includes(key))||typeof body.q!=='string'||body.q.length>SEARCH_LENGTH||
    !body.q.isWellFormed()||body.q.includes('\0'))invalid('要找的字无效');
  const terms=searchTerms(body.q);
  if(searchSize(terms)<2)invalid('至少写两个字');
  if(body.before===undefined)return {terms,names:Object.keys(SOURCES),before:{}};
  const {before}=body;
  if(!before||typeof before!=='object'||Array.isArray(before)||!Object.keys(before).length||
    Object.entries(before).some(([name,key])=>!Object.hasOwn(SOURCES,name)||!Array.isArray(key)||key.length!==SOURCES[name].key.length||
      key.some(value=>typeof value!=='string'||!value||value.length>40)))invalid('翻页位置无效');
  return {terms,names:Object.keys(before),before};
}
// 用 instr，不用 LIKE：% 和 _ 就是普通的字，也不受 D1 对 LIKE 长度（50 字节，十几个汉字）的限制。英文不分大小写。
const has=text=>`instr(lower(${text}),lower(?))`;
const order=key=>key.map(name=>name+' DESC').join(',');
function rowsOf(source,owner,from) {
  const {table,where,key}=source;
  return {sql:`FROM ${table} WHERE ${where}`+(from?` AND (${key.join(',')})<(${key.map(()=>'?').join(',')})`:'')+` ORDER BY ${order(key)}`,
    args:[owner,...(from||[])]};
}
function scan(db,source,owner,terms,from) {
  const {key,todo,legacy:old}=source,rows=rowsOf(source,owner,from);
  const columns=[...new Set([...key,'created_at','text',...(todo?['note','completed']:[])])];
  const text=todo?"text||char(10)||coalesce(note,'')":'text';
  // 碎碎念可能很长：只带回第一个词前后那一段。
  const cut=todo||source===SOURCES.template?'':`,substr(text,max(1,${has('text')}-60),400) AS text,${has('text')}>61 AS cut`;
  const shown=cut?columns.filter(name=>name!=='text').join(',')+cut:columns.join(',');
  return statement(db,`SELECT ${shown} FROM (SELECT ${columns.join(',')} ${rows.sql} LIMIT ${WINDOW})
    WHERE ${terms.map(()=>has(text)+'>0').join(' AND ')} ORDER BY ${order(old?['date']:key)} LIMIT ${PAGE+1}`,
    ...(cut?[terms[0],terms[0]]:[]),...rows.args,...terms);
}
// 这一段没找满 PAGE 条：看看这 WINDOW 条后面还有没有更早的。
function lastScanned(db,source,owner,from) {
  const rows=rowsOf(source,owner,from);
  return statement(db,`SELECT ${source.key.join(',')} ${rows.sql} LIMIT 1 OFFSET ${WINDOW-1}`,...rows.args);
}
async function ideaIds(store,owner,rows) {
  // 标签读不通不耽误搜索，那几条就算普通碎碎念。
  const labels=rows.length?await labelsFor(store,owner,rows,3).catch(()=>null):null;
  return new Set(labels?rows.filter(row=>labelsForView(row,labels,3).includes(IDEA_LABEL)).map(row=>row.id):[]);
}
export async function searchRecords(db,owner,{terms,names,before}) {
  const found=await db.batch(names.map(name=>scan(db,SOURCES[name],owner,terms,before[name])));
  const next={},items=[],short=[];
  const keyOf=(name,row)=>SOURCES[name].key.map(column=>row[column]);
  names.forEach((name,index)=>{
    const rows=found[index].results,page=rows.slice(0,PAGE);
    if(rows.length>PAGE)next[name]=keyOf(name,page.at(-1));else short.push(name);
    items.push(...page.map(row=>({source:name,...row,id:SOURCES[name].legacy?row.date:row.id,
      ...(SOURCES[name].category?{category:SOURCES[name].category}:{})})));
  });
  if(short.length) {
    const ends=await db.batch(short.map(name=>lastScanned(db,SOURCES[name],owner,before[name])));
    short.forEach((name,index)=>{const row=ends[index].results[0];if(row)next[name]=keyOf(name,row);});
  }
  const ideas=await ideaIds(storeFor(db),owner,items.filter(row=>['life','work'].includes(row.source)));
  return {items:items.map(({completed,cut,note:remark,...row})=>({...row,...(completed===undefined?{}:{completed:Boolean(completed)}),
    ...(remark?{note:remark}:{}),...(cut?{cut:true}:{}),...(ideas.has(row.id)?{idea:true}:{})})),next};
}

export async function handleSiteSearch(db,request,env,origin) {
  if(request.method!=='POST')throw fail(404,'NOT_FOUND','接口不存在');
  if(new URL(request.url).search)invalid('不接受查询参数');
  // 和读待办、想法池同一道门：网页登录、公开工作台都在前面认过了，这里再核对归属。
  const actor=await authenticate(storeFor(db),request,'read');requireUser(actor);requireCsrf(request,actor,origin);
  if(actor.id!==dailyNotesOwner(env))throw fail(403,'FORBIDDEN','此身份无权搜索');
  return Response.json({data:await searchRecords(db,actor.id,inputFor(await bodyFor(request)))},
    {headers:{'Cache-Control':'private, no-store'}});
}
