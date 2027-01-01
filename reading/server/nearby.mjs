import {dailyNotesOwner} from '../../src/daily-notes.mjs';
import {diaryOwner} from '../../src/site-login.mjs';
import {beijingDay} from '../../src/lib/time.mjs';
import {bodyEnabled,diaryView} from '../../src/diary-body.mjs';
import {visibleDiary} from '../../src/muse-week.mjs';
import {inputRisks} from '../../shared/drive-archive.mjs';
import {storeFor} from '../../src/storage.mjs';
import {json,missing} from './http.mjs';
import {legalPreference} from '../preferences.mjs';

// 保留日期及来源。日记只看已经可见的正文，绝不读取草稿、录音、待办或别人的文字。
// 摘句在请求里临时生成；不建第二份日记，也不把情绪写成人格判断。
export function snippets(rows,source){
  const out=[],days=new Map();
  for(const row of rows){
    if((days.get(row.date)||0)>=4||typeof row.text!=='string'||inputRisks(row.text).length)continue;
    const body=source==='日记'?row.text.split(/^## (?:网站当天碎碎念汇总|碎碎念)\s*$/mu)[0]:row.text;
    const parts=body.split(/[\r\n]+|(?<=[。！？])/u).map(s=>s.trim()).filter(s=>s.length>=5&&s.length<=180);
    if(!parts.length)continue;
    const chosen=parts.find(s=>/我|感受|希望|喜欢|担心|高兴|烦|工作|家人|写作|阅读/.test(s))||parts[0];
    out.push({date:row.date,source,text:chosen.slice(0,136)});
    days.set(row.date,(days.get(row.date)||0)+1);
    if(out.length>=12)break;
  }
  return out;
}
export async function lifeContext(request,env,owner){
  if(request.method!=='GET')return json({error:'METHOD'},405);
  const db=env.DB,store=storeFor(db);
  if(owner!==dailyNotesOwner(env))return missing();
  const get=()=>store.get("SELECT request_hash AS stamp,response_json AS value FROM idempotency WHERE actor=? AND key='tutor'",'reading-prefs:'+owner);
  const pref=await get(),options=JSON.parse(pref?.value||'null');
  if(!options||!legalPreference('tutor',options)||options.quiet||!options.notes&&!options.diary)return missing();
  const today=beijingDay(Date.now()),from=beijingDay(Date.now()-6*86400000);
  const entries=[],down=[];
  if(options.notes){
    try{
      const rows=await store.all(`SELECT date,substr(text,1,1800) AS text FROM matrix_note_entries
        WHERE user_id=? AND deleted_at IS NULL AND category IN ('life','work') AND date BETWEEN ? AND ?
        ORDER BY date DESC,created_at DESC LIMIT 50`,owner,from,today);
      entries.push(...snippets(rows,'碎碎念'));
    }catch{down.push('碎碎念');}
  }
  if(options.diary){
    try{
      if(!bodyEnabled(env)||owner!==await diaryOwner(db,env))throw Error();
      const rows=await store.all(diaryView+'SELECT date,substr(body,1,2400) AS text FROM diary_rows WHERE '+visibleDiary(env)+
        ' AND date BETWEEN ? AND ? ORDER BY date DESC,id DESC LIMIT 12','diary-input:'+owner,from,today);
      entries.push(...snippets(rows,'日记'));
    }catch{down.push('日记');}
  }
  if((await get())?.stamp!==pref.stamp)return missing();
  return json({stamp:pref.stamp,today,entries,down});
}
