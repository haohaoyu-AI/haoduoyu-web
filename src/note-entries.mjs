import {readOwnerRequest,stampOwnerRequest} from './ayah-devices.mjs';
import {linkedNoteCopies} from './recording-editions.mjs';
import {museGrant,diaryActor} from './muse.mjs';
import {bodyFor,digest,stable,fail,requireOrigin} from './security.mjs';
import {storeFor,consistentRead,mutate} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {snapshotDate} from './business-snapshot.mjs';
import {noteEditor,limitNoteWrites} from './public-note-access.mjs';
import {beijingDay} from './lib/time.mjs';
import {NOTE_ENTRY_LIMITS,noteEntryId,noteEntryCategory,noteEntryQuery,noteEntryInput,noteEntryTextInput,noteLabel} from './note-entry-validation.mjs';
import {handleNoteLabels} from './note-labels.mjs';
import {handleNoteSearch} from './note-search.mjs';
import {handleNoteMonth} from './note-month.mjs';
import {handleLabelBackfill} from './label-backfill.mjs';

const json=value=>Response.json({data:value});
const fields='id,category,date,text,version,change_seq,created_at,updated_at,deleted_at';
function entityHash(row) {
  return digest(JSON.stringify(stable(Object.fromEntries(fields.split(',').map(field=>[field,row[field]])))));
}
function view(row,canEdit,labels=[],version=0) {
  const label=labels[0]??null;
  return {...row,...(version>=2?{labels_version:version,labels}:version===1?{labels_version:1,label}:label?{label}:{}),deleted:row.deleted_at!==null,can_edit:canEdit,content_hash:entityHash(row)};
}
const labelVersion=request=>request.headers.get('X-Note-Labels-Version')==='3'?3:request.headers.get('X-Note-Labels-Version')==='2'?2:request.headers.get('X-Note-Labels-Version')==='1'?1:0;
export async function labelsFor(store,owner,rows,version=0) {
  const result=new Map(); result.sets=new Map();
  for(let offset=0;offset<rows.length;offset+=50) {
    const batch=rows.slice(offset,offset+50);
    const labels=await store.all('SELECT entry_id,label FROM matrix_note_entry_labels WHERE user_id=? AND entry_id IN ('+batch.map(()=>'?').join(',')+') ORDER BY label',owner,...batch.map(row=>row.id));
    for(const row of labels) { if(!result.has(row.entry_id))result.set(row.entry_id,[]); result.get(row.entry_id).push(row.label); }
    // Overrides/sets tables arrive in later migrations; protocol 0/1 only needs matrix_note_entry_labels.
    if(version>=2) {
      const overrides=await store.all('SELECT entry_id,labels_json FROM matrix_note_entry_label_overrides WHERE user_id=? AND entry_id IN ('+batch.map(()=>'?').join(',')+')',owner,...batch.map(row=>row.id));
      for(const row of overrides) {
        let values;try { values=JSON.parse(row.labels_json); if(!Array.isArray(values)||values.length>200||new Set(values).size!==values.length||values.some(value=>noteLabel(value)!==value))throw Error(); } catch { throw fail(503,'NOTES_DATA','标签数据无法核对'); }
        result.set(row.entry_id,values.slice().sort());
      }
    }
    if(version===3) {
      const sets=await store.all('SELECT entry_id,labels_json FROM matrix_note_entry_label_sets WHERE user_id=? AND entry_id IN ('+batch.map(()=>'?').join(',')+')',owner,...batch.map(row=>row.id));
      for(const row of sets) {
        let values; try { values=JSON.parse(row.labels_json); if(!Array.isArray(values)||values.length>202||new Set(values).size!==values.length||values.some(value=>noteLabel(value,true)!==value))throw Error(); } catch { throw fail(503,'NOTES_DATA','标签数据无法核对'); }
        result.sets.set(row.entry_id,values);
      }
    }
  }
  return result;
}
export function labelsForView(row,labels,version) {
  const old=labels.get(row.id)??[];
  if(version!==3)return old;
  const saved=labels.sets.get(row.id);
  if(!saved)return [...new Set([row.category==='work'?'工作':'生活',...old])].sort();
  return [...new Set(row.category==='life'?[...saved,...old]:saved)].sort();
}
async function ownerExists(store,owner) {
  if(!await store.get('SELECT id FROM users WHERE id=?',owner))throw fail(503,'NOTES_CONFIG','碎碎念归属尚未核实');
}
async function rowFor(store,owner,id) {
  return store.get('SELECT '+fields+' FROM matrix_note_entries WHERE user_id=? AND id=?',owner,id);
}
async function ensureDaySpace(store,owner,category,date) {
  const count=await store.get('SELECT count(*) AS n FROM matrix_note_entries WHERE user_id=? AND category=? AND date=? AND deleted_at IS NULL',owner,category,date);
  if(count.n>=NOTE_ENTRY_LIMITS.per_day)throw fail(409,'NOTES_LIMIT','该日记录已达 200 条，请保留未保存草稿');
}
async function readEntries(db,request,route,owner,env,origin,initialRevision) {
  const query=new URL(request.url).searchParams;
  const aware=labelVersion(request);
  return consistentRead(db,async store=>{
    await ownerExists(store,owner);
    if(route==='/note-entries/dates') {
      noteEntryQuery(query,['category','before','page_size']);
      const category=noteEntryCategory(query.has('category')?query.get('category'):undefined);
      const before=query.has('before')?snapshotDate(query.get('before')):null,raw=query.get('page_size')||'30';
      if(!/^[1-9]\d*$/.test(raw)||Number(raw)>100)throw fail(400,'VALIDATION_ERROR','日期列表每页最多100项');
      const count=Number(raw),rows=await store.all('SELECT DISTINCT date FROM matrix_note_entries WHERE user_id=? AND category=? AND deleted_at IS NULL'+
        (before?' AND date<?':'')+' ORDER BY date DESC LIMIT ?',owner,category,...(before?[before]:[]),count+1);
      const dates=rows.slice(0,count).map(row=>row.date),has_more=rows.length>count;
      return json({dates,has_more,next_before:has_more?dates.at(-1):null});
    }
    if(route==='/note-entries') {
      noteEntryQuery(query,['category','date']);
      const category=noteEntryCategory(query.has('category')?query.get('category'):undefined);
      const date=query.has('date')?snapshotDate(query.get('date')):beijingDay(Date.now());
      const canEdit=Boolean(await noteEditor(store,request,owner,env,'notes',origin));
      const rows=await store.all('SELECT '+fields+' FROM matrix_note_entries WHERE user_id=? AND category=? AND date=? AND deleted_at IS NULL ORDER BY created_at,id LIMIT ?',
        owner,category,date,NOTE_ENTRY_LIMITS.per_day+1);
      if(rows.length>NOTE_ENTRY_LIMITS.per_day)throw fail(503,'NOTES_LIMIT','该日记录超过完整读取上限，请保留草稿后核对');
      const labels=await labelsFor(store,owner,rows,aware);
      if(env.verifiedLoginUserId===owner&&env.RECORDING_LIBRARY==='1'&&!museGrant(request))
        await linkedNoteCopies(store,owner,rows);
      return json({category,date,...(aware?{labels_version:aware}:{}),entries:rows.map(row=>view(row,canEdit,labelsForView(row,labels,aware),aware)),can_edit:canEdit});
    }
    noteEntryQuery(query,[]);
    const operation=/^\/note-entries\/operations\/([^/]+)$/.exec(route);
    if(operation) {
      const saveId=noteEntryId(operation[1]),actor=await noteEditor(store,request,owner,env,'notes',origin);
      if(!actor)throw fail(request.headers.has('cookie')||request.headers.has('authorization')?403:401,'FORBIDDEN','当前身份无权读取此工作区保存状态');
      const saved=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actor.actor,'note-entry:'+saveId);
      if(!saved)return json({found:false,...(aware?{labels_version:aware}:{})});
      const receipt=JSON.parse(saved.response_json);
      if(!aware)return json({found:true,...receipt});
      const row=await rowFor(store,owner,receipt.id);
      if(!row)throw fail(503,'NOTES_RECEIPT','保存收据对应记录无法核对，请保留草稿');
      const labels=await labelsFor(store,owner,[row],aware);
      const current=labelsForView(row,labels,aware);
      return json({found:true,...receipt,labels_version:aware,...(aware>=2?{labels:current}:{label:current[0]??null})});
    }
    const asked=/^\/note-entries\/([^/]+)\/owner-request$/.exec(route);
    if(asked) {
      if(!await noteEditor(store,request,owner,env,'notes',origin))throw fail(403,'FORBIDDEN','当前身份无权读取');
      return readOwnerRequest(store,owner,noteEntryId(asked[1]));
    }
    const detail=/^\/note-entries\/([^/]+)$/.exec(route);
    if(!detail)throw fail(404,'NOT_FOUND','碎碎念接口不存在');
    const id=noteEntryId(detail[1]),canEdit=Boolean(await noteEditor(store,request,owner,env,'notes',origin)),row=await rowFor(store,owner,id);
    if(!row||(!canEdit||museGrant(request))&&row.deleted_at!==null)throw fail(404,'NOT_FOUND','该条记录不存在');
    const labels=await labelsFor(store,owner,[row],aware);
    return json(view(row,canEdit,labelsForView(row,labels,aware),aware));
  },initialRevision);
}
async function writeEntry(db,request,route,owner,env,origin,session) {
  const method=request.method,match=/^\/note-entries\/([^/]+)(\/restore)?$/.exec(route);
  if(!match||!['PUT','DELETE','POST'].includes(method)||Boolean(match[2])!==(method==='POST'))
    throw fail(404,'NOT_FOUND','碎碎念接口不存在');
  noteEntryQuery(new URL(request.url).searchParams,[]);
  const id=noteEntryId(match[1]),restore=Boolean(match[2]);
  await noteEditor(storeFor(db),request,owner,env,'notes',origin,{write:true});
  limitNoteWrites(owner,'notes');
  const protocol=labelVersion(request),input=noteEntryInput(await bodyFor(request),method,protocol),key='note-entry:'+input.save_id;
  if(museGrant(request)&&!input.text.trim())throw fail(403,'FORBIDDEN','生活助理不能清空记录');
  const hash=digest(JSON.stringify(stable({method,id,restore,...input})));
  return (await mutate(db,async store=>{
    await ownerExists(store,owner);
    const actor=await noteEditor(store,request,owner,env,'notes',origin,{write:true}),row=await rowFor(store,owner,id);
    const stored=row?await labelsFor(store,owner,[row],protocol):null;
    const oldLabels=row?stored.get(id)??[]:[];
    const currentLabels=row?labelsForView(row,stored,protocol):[];
    const labels=method==='PUT'&&Object.hasOwn(input,'labels')?input.labels:row?currentLabels:input.label?[input.label]:[];
    const label=oldLabels[0]??null;
    const saved=await store.get('SELECT request_hash,response_json FROM idempotency WHERE actor=? AND key=?',actor.actor,key);
    if(saved) {
      if(saved.request_hash!==hash)throw fail(409,'IDEMPOTENCY_CONFLICT','保存标识已用于不同内容，请保留草稿');
      const receipt=JSON.parse(saved.response_json);
      if(!row||row.version!==receipt.version||entityHash(row)!==receipt.content_hash)
        throw fail(409,'VERSION_CONFLICT','该条记录已有更新，请先核对保存收据');
      return {replayed:true,response:json(view(row,true,currentLabels,protocol))};
    }
    if((row?.version||0)!==input.version)throw fail(409,'VERSION_CONFLICT','该条记录已在其他位置更新，请保留草稿');
    if(method!=='PUT'&&!row)throw fail(404,'NOT_FOUND','该条记录不存在');
    if(method==='PUT'&&row) {
      if(row.category!==input.category||row.date!==input.date)throw fail(400,'VALIDATION_ERROR','已有记录的分类和日期不可更改');
      if(Object.hasOwn(input,'label')&&input.label!==label)throw fail(400,'VALIDATION_ERROR','已有记录的标签不可更改');
      if(row.deleted_at!==null)throw fail(409,'NOTE_ENTRY_DELETED','请先恢复已删除的记录');
    }
    if(restore&&row.deleted_at===null||method==='DELETE'&&row.deleted_at!==null)
      throw fail(409,'VERSION_CONFLICT','删除状态已变化，请重新读取');
    if(method==='PUT'&&!row&&input.date!==beijingDay(Date.now()))throw fail(400,'NOTES_TODAY_ONLY','只能新增北京时间当天的碎碎念');
    if(method==='PUT'&&!row||restore)await ensureDaySpace(store,owner,row?.category||input.category,row?.date||input.date);
    const changeSeq=(await store.get('SELECT revision FROM matrix_control WHERE id=1')).revision+1;
    if(!Number.isSafeInteger(changeSeq)||changeSeq<1)throw fail(503,'NOTES_REVISION','碎碎念版本需要私下核对，草稿尚未保存');
    const time=new Date().toISOString(),value={id,category:row?.category||input.category,date:row?.date||input.date,
      text:method==='PUT'?input.text:row.text,version:input.version+1,change_seq:changeSeq,created_at:row?.created_at||time,
      updated_at:time,deleted_at:method==='DELETE'?time:null};
    if(row)store.queue('UPDATE matrix_note_entries SET text=?,version=?,change_seq=?,updated_at=?,deleted_at=? WHERE user_id=? AND id=? AND version=?',
      value.text,value.version,changeSeq,time,value.deleted_at,owner,id,input.version);
    else store.queue('INSERT INTO matrix_note_entries(user_id,id,category,date,text,version,change_seq,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      owner,id,value.category,value.date,value.text,value.version,changeSeq,time,time,null);
    store.expectChange();
    if(method==='PUT' && (input.category==='life'||protocol===3) && (!row || Object.hasOwn(input,'labels'))) {
      const missing=[];
      for(const name of labels.filter(name=>!['生活','工作'].includes(name)))if(!await store.get('SELECT name FROM matrix_note_labels WHERE user_id=? AND name=?',owner,name))missing.push(name);
      if(missing.length) {
        const count=await store.get('SELECT count(*) AS n FROM matrix_note_labels WHERE user_id=?',owner);
        if(count.n+missing.length>200)throw fail(409,'NOTES_LIMIT','自建标签已达上限');
        for(const name of missing)store.queue('INSERT INTO matrix_note_labels(user_id,name,created_at) VALUES(?,?,?)',owner,name,time);
      }
      if(input.category==='life'&&!row&&Object.hasOwn(input,'label'))store.queue('INSERT INTO matrix_note_entry_labels(user_id,entry_id,label) VALUES(?,?,?)',owner,id,input.label);
      else if(input.category==='life'&&Object.hasOwn(input,'labels'))store.queue('INSERT INTO matrix_note_entry_label_overrides(user_id,entry_id,labels_json) VALUES(?,?,?) ON CONFLICT(user_id,entry_id) DO UPDATE SET labels_json=excluded.labels_json',owner,id,JSON.stringify(protocol===3?labels.filter(name=>!['生活','工作'].includes(name)):labels));
    }
    if(method==='PUT'&&protocol===3&&Object.hasOwn(input,'labels')) {
      const values=input.category==='life'?labels.filter(name=>['生活','工作'].includes(name)):labels;
      store.queue('INSERT INTO matrix_note_entry_label_sets(user_id,entry_id,labels_json) VALUES(?,?,?) ON CONFLICT(user_id,entry_id) DO UPDATE SET labels_json=excluded.labels_json',owner,id,JSON.stringify(values));
    }
    await stampOwnerRequest(store,{request,session,owner,note:value,created:method==='PUT'&&!row});
    const receipt={id,version:value.version,deleted_at:value.deleted_at,change_seq:changeSeq,content_hash:entityHash(value)};
    store.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)',
      actor.actor,key,hash,JSON.stringify(receipt),time);
    return {actor,response:json(view(value,true,labels,protocol))};
  })).response;
}
// Keep the same entry and text. Legacy labels are valid only on life rows, so
// carry their effective values into the v3 label set in the same transaction.
async function moveNote(db,request,owner,id,session,origin) {
  let grant=museGrant(request);
  if(!grant&&session) {
    requireOrigin(request,origin);
    if(request.headers.get('x-public-business')!=='1')throw fail(403,'CSRF','请从网站页面操作');
    grant={userId:session.userId,session:session.hash};
  }
  if(grant?.userId!==owner||new URL(request.url).search)throw fail(403,'FORBIDDEN','没有整理权限');
  const input=await bodyFor(request);
  if(Object.keys(input).sort().join(',')!=='category,date,version'||!Number.isSafeInteger(input.version)||
    input.version<1||snapshotDate(input.date)>beijingDay(Date.now()))
    throw fail(400,'VALIDATION_ERROR','请核对分类、日期和版本');
  const category=noteEntryCategory(input.category),date=input.date;
  limitNoteWrites(owner,'notes');
  return (await mutate(db,async store=>{
    const row=await rowFor(store,owner,id);
    if(!row||row.deleted_at)throw fail(404,'NOT_FOUND','没有这条碎碎念');
    if(row.version!==input.version)throw fail(409,'VERSION_CONFLICT','请重新读取原条目');
    if(row.category===category&&row.date===date)return {replayed:true,response:json(row)};
    await ensureDaySpace(store,owner,category,date);
    const updated_at=new Date().toISOString(),change_seq=(await store.get('SELECT revision FROM matrix_control WHERE id=1')).revision+1;
    if(category!==row.category) {
      const labels=labelsForView(row,await labelsFor(store,owner,[row],3),3);
      const custom=labels.filter(value=>!['生活','工作'].includes(value)),builtin=category==='life'?'生活':'工作';
      if(category==='work') {
        store.queue('DELETE FROM matrix_note_entry_labels WHERE user_id=? AND entry_id=?',owner,id);
        store.queue('DELETE FROM matrix_note_entry_label_overrides WHERE user_id=? AND entry_id=?',owner,id);
      }else store.queue('INSERT INTO matrix_note_entry_label_overrides(user_id,entry_id,labels_json) VALUES(?,?,?)',
        owner,id,JSON.stringify(custom));
      store.queue(`INSERT INTO matrix_note_entry_label_sets(user_id,entry_id,labels_json) VALUES(?,?,?)
        ON CONFLICT(user_id,entry_id) DO UPDATE SET labels_json=excluded.labels_json`,
        owner,id,JSON.stringify(category==='life'?[builtin]:[builtin,...custom]));
    }
    store.queue(`UPDATE matrix_note_entries SET date=?,category=?,version=version+1,updated_at=?,change_seq=?
      WHERE user_id=? AND id=? AND version=? AND deleted_at IS NULL`,date,category,updated_at,change_seq,owner,id,row.version);
    store.expectChange();
    store.audit(grant.session?'user:'+owner:'key:'+grant.id,'note.move',id,{before:{date:row.date,category:row.category},date,category});
    return {actor:diaryActor(grant),response:json({id,date,category,version:row.version+1})};
  })).response;
}
async function updateNoteText(db,request,owner,id,env,origin) {
  noteEntryQuery(new URL(request.url).searchParams,[]);
  await noteEditor(storeFor(db),request,owner,env,'notes',origin,{write:true});
  limitNoteWrites(owner,'notes');
  const protocol=labelVersion(request),input=noteEntryTextInput(await bodyFor(request));
  return (await mutate(db,async store=>{
    await ownerExists(store,owner);
    const actor=await noteEditor(store,request,owner,env,'notes',origin,{write:true}),row=await rowFor(store,owner,id);
    if(!row||row.deleted_at!==null)throw fail(404,'NOT_FOUND','该条记录不存在');
    const stored=await labelsFor(store,owner,[row],protocol);
    const currentLabels=labelsForView(row,stored,protocol);
    if(row.text===input.text&&(row.version===input.version||row.version===input.version+1))
      return {replayed:true,response:json(view(row,true,currentLabels,protocol))};
    if(row.version!==input.version)throw fail(409,'VERSION_CONFLICT','该条记录已在其他位置更新，请重新读取');
    const changeSeq=(await store.get('SELECT revision FROM matrix_control WHERE id=1')).revision+1;
    if(!Number.isSafeInteger(changeSeq)||changeSeq<1)throw fail(503,'NOTES_REVISION','碎碎念版本需要私下核对，草稿尚未保存');
    const time=new Date().toISOString(),value={...row,text:input.text,version:input.version+1,change_seq:changeSeq,updated_at:time};
    store.queue('UPDATE matrix_note_entries SET text=?,version=?,change_seq=?,updated_at=? WHERE user_id=? AND id=? AND version=? AND deleted_at IS NULL',
      value.text,value.version,changeSeq,time,owner,id,input.version);
    store.expectChange();
    return {actor,response:json(view(value,true,currentLabels,protocol))};
  })).response;
}
export async function handleNoteEntries(db,request,route,env,origin,initialRevision,session) {
  const owner=dailyNotesOwner(env);
  const move=/^\/note-entries\/([^/]+)\/move$/.exec(route);
  if(move&&request.method==='POST'&&(museGrant(request)||session))return moveNote(db,request,owner,noteEntryId(move[1]),session,origin);
  const textPatch=/^\/note-entries\/([^/]+)\/text$/.exec(route);
  if(textPatch&&request.method==='PATCH')return updateNoteText(db,request,owner,noteEntryId(textPatch[1]),env,origin);
  if(route==='/note-entries/labels')return handleNoteLabels(db,request,owner,env,origin,initialRevision);
  if(route==='/note-entries/search')return handleNoteSearch(db,request,owner,origin,session);
  if(route==='/note-entries/month')return handleNoteMonth(db,request,owner,initialRevision,session?.userId===owner);
  if(route==='/note-entries/label-backfill')return handleLabelBackfill(db,request,owner,env,origin);
  if(request.method==='GET')return readEntries(db,request,route,owner,env,origin,initialRevision);
  return writeEntry(db,request,route,owner,env,origin,session);
}
