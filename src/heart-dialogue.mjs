// Independent, append-only diary records. Never source them from, or copy them into, diary originals.
import {bodyFor,fail,now} from './security.mjs';
import {storeFor,mutate} from './storage.mjs';
import {diaryActor} from './muse.mjs';
import {beijingDay} from './lib/time.mjs';
import {validDate} from '../shared/drive-archive.mjs';

const path='matrix_heart_dialogue',fields='id,date,title,text,created_at';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const HEART_DIALOGUE_DAILY_LIMIT=100;
const invalid=(message)=>fail(400,'VALIDATION_ERROR',message);
const reply=(data,status=200)=>Response.json({data},{status,headers:{'Cache-Control':'private, no-store'}});
const day=(date)=>{
  if(!validDate(date)||date>beijingDay(Date.now()))throw invalid('请填写不晚于今天的北京时间日期（YYYY-MM-DD）');
  return date;
};
export function heartDialogueInput(date,title,text,id) {
  if(typeof id!=='string'||!uuid.test(id))throw invalid('save_id 必须是小写 UUID');
  if(typeof title!=='string'||!title.isWellFormed()||title.length>80||/[\x00-\x1F\x7F]/.test(title))throw invalid('标题最多 80 字，不换行');
  if(typeof text!=='string'||!text.isWellFormed()||text.length>8000||!text.trim()||/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text))
    throw invalid('请输入不超过 8000 字的正文');
  return {id,date:day(date),title:title.trim(),text:text.trim()};
}
export async function heartDialogue(db,request,grant) {
  const owner=grant.userId,params=new URL(request.url).searchParams,store=storeFor(db);
  if(request.method==='GET') {
    if(params.size===1&&params.get('index')==='1') {
      if(!grant.session)throw fail(403,'FORBIDDEN','请在日记页面查看日期索引');
      const rows=await store.all('SELECT DISTINCT date FROM '+path+' WHERE user_id=? ORDER BY date DESC',owner);
      return reply({dates:rows.map(row=>row.date)});
    }
    if(params.size!==1)throw invalid('请填写一个日期');
    const date=day(params.get('date'));
    const items=await store.all('SELECT '+fields+' FROM '+path+' WHERE user_id=? AND date=? ORDER BY created_at,id',owner,date);
    return reply({date,items});
  }
  if(params.size)throw invalid('请在正文内填写日期');
  const input=await bodyFor(request);
  if(Object.keys(input).some(field=>!['date','title','text','save_id'].includes(field)))throw invalid('存在不支持的字段');
  const draft=heartDialogueInput(input.date,input.title===undefined?'':input.title,input.text,input.save_id);
  const result=await mutate(db,async store=>{
    const existing=await store.get('SELECT '+fields+' FROM '+path+' WHERE user_id=? AND id=?',owner,draft.id);
    if(existing) {
      if(existing.date!==draft.date||existing.title!==draft.title||existing.text!==draft.text)
        throw fail(409,'SAVE_ID_CONFLICT','这次保存编号已经用过，原记录没有被修改');
      return {entry:existing,replayed:true};
    }
    const count=await store.get('SELECT count(*) AS n FROM '+path+' WHERE user_id=? AND date=?',owner,draft.date);
    if(count.n>=HEART_DIALOGUE_DAILY_LIMIT)throw fail(409,'DAY_LIMIT','这一天的心灵交流已满');
    const entry={...draft,created_at:now()};
    store.queue('INSERT INTO '+path+'(user_id,'+fields+') VALUES(?,?,?,?,?,?)',
      owner,entry.id,entry.date,entry.title,entry.text,entry.created_at);
    return {entry,actor:diaryActor(grant)};
  });
  return reply(result.entry,result.replayed?200:201);
}
