import {bodyFor,digest,fail} from './security.mjs';
import {storeFor,mutate} from './storage.mjs';
import {dailyNotesOwner} from './daily-notes.mjs';
import {noteEditor,limitNoteWrites} from './public-note-access.mjs';
import {NOTE_ENTRY_LIMITS} from './note-entry-validation.mjs';
import {beijingDay} from './lib/time.mjs';
import {snapshotDate} from './business-snapshot.mjs';
import {inputRisks} from '../shared/drive-archive.mjs';
import {queueRecordingVoice} from './diary-voice.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const json=data=>Response.json({data});
const notFound=()=>fail(404,'NOT_FOUND','日记输入接口不存在');
const conflict=()=>fail(409,'VERSION_CONFLICT','内容已经更新，请先复制刚才的文字，再刷新核对');
const currentDay=date=>{
  if(date!==beijingDay(Date.now()))throw fail(409,'DIARY_CLOSED','只可修改北京时间今天的日记，请先保留输入');
};

// 按复盘发布回执的做法，把每天最后一次保存结果保留在持久回执表，随现有 v22 备份恢复。
// 每次覆盖或清空时，用该次保存回执留住前一版。公开读取和归档只查日期键。
const actorKey=owner=>'diary-input:'+owner;
export async function diaryInput(store,owner,date) {
  const row=await store.get('SELECT response_json FROM idempotency WHERE actor=? AND key=?',actorKey(owner),date);
  return row?JSON.parse(row.response_json):null;
}

function validate(input,field) {
  const text=input[field];
  if(Object.keys(input).length!==3||typeof text!=='string'||field==='transcript'&&!text.trim()||text.includes('\0')||!text.isWellFormed()||
    !Number.isSafeInteger(input.version)||input.version<0||input.version>=Number.MAX_SAFE_INTEGER||
    typeof input.save_id!=='string'||!uuid.test(input.save_id))
    throw fail(400,'VALIDATION_ERROR','请填写有效的文字、版本和保存编号');
  if(field==='text'&&Buffer.byteLength(text,'utf8')>NOTE_ENTRY_LIMITS.text)
    throw fail(413,'DIARY_TOO_LARGE','打字日记最多 64 KiB，请先复制保留原稿，再缩短文字');
  const risks=inputRisks(text);
  if(risks.length)throw fail(400,'PRIVATE_TEXT','发现疑似'+risks.join('、')+'。日记会公开，请删去这些内容或用星号全部遮住再保存');
  if(/<!--\s*\/?diary-(?:block|source)\b/i.test(text))
    throw fail(400,'VALIDATION_ERROR','请勿在正文中填写归档标记');
}

// 两个新入口共用保存编号、同源授权和事务中的版本检查。录音详情沿用录音库的展示字段。
export async function handleDiaryInput(db,request,route,env,origin,recordingView) {
  if(env.PUBLIC_BUSINESS_MODE!=='1'||env.RECORDING_LIBRARY!=='1'||env.DIARY_PAGE!=='1'||new URL(request.url).search)
    throw notFound();
  const datePart=/^\/diary-inputs\/(\d{4}-\d\d-\d\d)$/.exec(route)?.[1];
  const id=/^\/recordings\/([^/]+)\/transcript$/.exec(route)?.[1];
  if(!datePart&&(!id||!uuid.test(id)))throw notFound();
  const owner=dailyNotesOwner(env),store=storeFor(db);
  const date=datePart?snapshotDate(datePart):null;
  if(date&&request.method==='GET') {
    if(!await noteEditor(store,request,owner,env,'diary',origin))throw fail(403,'FORBIDDEN','无权读取日记输入');
    // 历史内容只走可撤下的归档目录，避免旧打字稿仍可由公开地址单独取回。
    if(date!==beijingDay(Date.now()))throw notFound();
    const item=await diaryInput(store,owner,date);
    return json({date,text:item?.text??'',version:item?.version??0});
  }
  if(request.method!=='PUT')throw notFound();
  const editor=await noteEditor(store,request,owner,env,'diary',origin,{write:true});
  // 已登录站长的限流单独计算，公开投稿用尽额度也能处理当天的内容。
  limitNoteWrites(editor.kind==='session'?'diary-owner:'+owner:owner,'notes');
  const input=await bodyFor(request),field=id?'transcript':'text';
  validate(input,field);
  if(editor.grant&&!input[field].trim())throw fail(403,'FORBIDDEN','生活助理不能清空日记');
  const key='save:'+input.save_id.toLowerCase(),scope=actorKey(owner);
  const hash=digest(JSON.stringify([field,date??id,input.version,input[field]]));
  return (await mutate(db,async tx=>{
    const actor=await noteEditor(tx,request,owner,env,'diary',origin,{write:true});
    const row=id?await tx.get("SELECT * FROM matrix_recordings WHERE id=? AND user_id=? AND mode='diary' AND deleted_at IS NULL",id,owner):
      await diaryInput(tx,owner,date);
    if(id&&!row)throw notFound();
    const saved=await tx.get('SELECT request_hash FROM idempotency WHERE actor=? AND key=?',scope,key);
    const version=input.version+1,time=new Date().toISOString();
    if(saved) {
      if(saved.request_hash!==hash)throw fail(409,'IDEMPOTENCY_CONFLICT','保存编号已用于不同内容');
      if(row?.version!==version||row[field]!==input[field])throw conflict();
    } else {
      if((row?.version??0)!==input.version)throw conflict();
      currentDay(date??row.business_day);
      if(id) {
        if(row.status!=='done'||row.audio_store==='drive'||row.drive_state==='done')
          throw fail(409,'DIARY_CLOSED','录音尚未完成或已经归档，不能修改转写');
        tx.queue(`UPDATE matrix_recordings SET transcript=?,version=?,updated_at=? WHERE id=? AND user_id=?
          AND version=? AND status='done' AND deleted_at IS NULL`,input.transcript,version,Date.parse(time),id,owner,input.version);
        tx.expectChange();
        queueRecordingVoice(tx,id,input.transcript); // 改了字就按新字重新整理一次
      } else {
        // 到上限后只允许把最后一稿清空一次。空版不占正文名额，原有各版都能找回。
        const finalClear=row?.version===NOTE_ENTRY_LIMITS.per_day&&row.text!==''&&input.text==='';
        if(version>NOTE_ENTRY_LIMITS.per_day&&!finalClear)
          throw fail(409,'DIARY_LIMIT','今天的打字日记已保存 200 版，只能清空现稿。请先复制保留这次的文字');
        const value=JSON.stringify({date,text:input.text,version,updated_at:time});
        tx.queue(`INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)
          ON CONFLICT(actor,key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json,
          created_at=excluded.created_at`,scope,date,digest(value),value,time);
      }
      const receipt={version};
      if(date&&row)receipt.previous={date,text:row.text,version:row.version,updated_at:row.updated_at};
      tx.queue('INSERT INTO idempotency(actor,key,request_hash,response_json,status,created_at) VALUES(?,?,?,?,200,?)',
        scope,key,hash,JSON.stringify(receipt),time);
    }
    let data={date,text:input.text,version};
    if(id) {
      const segments=await tx.all('SELECT * FROM matrix_recording_segments WHERE recording_id=? ORDER BY seq',id);
      data=recordingView(saved?row:{...row,transcript:input.transcript,version,updated_at:Date.parse(time)},segments,true);
    }
    return {actor,replayed:Boolean(saved),response:json(data)};
  })).response;
}
