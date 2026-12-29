// 原件用 JS 原始字符串坐标。分句、去掉无用的口头前缀、改日期都只操作候选项。
// 一段可以有多个去向。录音、日记、书稿不会因一次分类被复制或发送。
import {periodChoices,weekStart} from '../../shared/todo-period.mjs';

const dayPattern=/(?:\d{4}[年/-])?\d{1,2}[月/-]\d{1,2}[号日]?|今天|今晚|今早|明天|明晚|明早|大后天|后天|[这本下]?(?:周|星期)[一二三四五六日天]/u;
const intent=/记得|别忘|提醒|待办|安排|打算|计划|需要|准备|要去|还得|得去|务必|抽空|得把|回头|尽快|预约|记一下要/u;
const action=/交|还|领|买|寄|取|缴|付|带|开|跑|去|订|预定|约|发|看|改|报|练|做|读|写|学|联系|收拾|问|处理|打|接|查|找|整理|准备|给|跟进|确认|修|预约|上传|提交|完成|更新|讨论|换|检查|打印|送/u;
const book=/读了|读完|读到|读书|书摘|阅读|读后|书里|书中|这本书|读《|翻开|第[一二三四五六七八九十\d]+[章节回]|作者说|《[^》]+》/u;
const writing=/写作|文章|写一篇|写篇|选题|稿子|专栏|写稿|文案|好标题|可以写|读者|金句|写进|脚本|素材库/u;
const idea=/想法|点子|构想|灵感|能不能|要是|不如|设想|或许可以|如果能|以后可以|想做个|将来可以|想尝试/u;
const diary=/日记|今天我|今天的|今天是|今天很|心情|心里|感到|感受|很开心|高兴|难过|怀念|感慨|难忘|感悟|有些累|傍晚|清晨|散步|我意识到/u;
const endMark=new RegExp([
  /[。！？!?；;\n]+[”’」』】）》"']*/u,
  /[，,、 \t]?(?=(?:另外|对了|再就是|还有(?:一个)?(?:想法|点子|事情)|(?:然后)?(?:今天|今晚|明天|明晚|后天|大后天|下周|下星期|这周|回头|记得|别忘了|提醒我|读到|读完|书摘|写作素材|日记素材|我想写|我想到|想法[：:]|待办[：:]|选题[：:])))/u,
  /[，,、](?=(?:再|还要|顺便|最后|以及)?(?:买|取|缴|还书|寄|去|联系|给|打电话|发邮件|整理|约|改稿|打印|送|准备|安排))/u
].map(r=>r.source).join('|'),'gu');
const trunc=(s,n)=>s.slice(0,n).replace(/[\uD800-\uDBFF]$/u,'');
const dayAfter=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const two=n=>String(n).padStart(2,'0');
export function noteWhen(text,day) {
  const label=text.match(dayPattern)?.[0];
  if(!label)return null;
  if(/^今/.test(label))return day;
  if(/^明/.test(label))return dayAfter(day,1);
  if(label.endsWith('后天'))return dayAfter(day,label.startsWith('大')?3:2);
  const weekday=label.match(/^([本这下]?)(?:星期|周)(.)$/u);
  if(weekday) {
    const monday=weekStart(periodChoices(day).week);
    const shift='一二三四五六日天'.indexOf(weekday[2]);
    const date=dayAfter(monday,Math.min(shift,6));
    return weekday[1]==='下'||(!weekday[1]&&date<day)?dayAfter(date,7):date;
  }
  const [,year,month,date]=label.match(/^(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})/u)||[];
  if(!month||!date)return null;
  const candidate=(year||day.slice(0,4))+'-'+two(month)+'-'+two(date);
  if(!Number.isFinite(Date.parse(candidate))||dayAfter(candidate,0)!==candidate)return null;
  return candidate;
}
function suggestedKind(text) {
  if(/^(?:另外|还有(?:一个)?|有个|我有个|我有一个)?(?:想法|点子|灵感|构想)[：:，, ]/u.test(text))return 'idea';
  if(/^日记素材[：:]/u.test(text))return 'diary';
  if(/^书摘[：:]/u.test(text))return 'book';
  if(/^(?:选题|写作素材)[：:]/u.test(text))return 'writing';
  if(!/已经|已[经完]|不用|不需要|不打算|不想|好了|做完了|买了|去了|写了|寄了|到了|还了|约了|见了|看了|读了|读完了|提交了|处理了/u.test(text)) {
    if(intent.test(text)&&action.test(text)||/^(?:再|还要|顺便)?(?:买|取|寄|打印|缴|还书|打电话|发邮件|联系|预约)/u.test(text))return 'todo';
    if((dayPattern.test(text)||/下周|这周|下个月/u.test(text))&&action.test(text)&&!diary.test(text))return 'todo';
  }
  if(writing.test(text))return 'writing';
  if(book.test(text))return 'book';
  if(idea.test(text))return 'idea';
  if(diary.test(text))return 'diary';
  return '';
}
export function notePart(text,a,b,day,kind) {
  const raw=text.slice(a,b);
  const start=a+raw.length-raw.trimStart().length,end=b-(raw.length-raw.trimEnd().length);
  if(start>=end)return null;
  const quote=text.slice(start,end);
  const compact=quote.replace(/\s+/gu,' ').replace(/^(?:另外|对了|然后|再就是|还有|记得|提醒我|别忘了|待办)[，,：: ]*/u,'')
    .replace(/^(?:今天|明天|今晚|明早|明晚|后天|大后天)(?=[^上中下午早晚\d])/u,'').replace(/[。；，、！？!?,;]+$/u,'').trim();
  const date=noteWhen(quote,day);
  const period=date?null:/下周|下星期/u.test(quote)?periodChoices(day).next_week:/下个?月/u.test(quote)?periodChoices(day).next_month:
    /本周|这周/u.test(quote)?periodChoices(day).week:null;
  return {start,end,quote,kind:kind??suggestedKind(quote),date,period,text:trunc(compact||quote,500)};
}

// 只有提供的短句在原文中唯一出现时，才采纳模型给的定位，不让模型改写原句或给出坐标。
function anchor(text,hint,pieces) {
  if(!hint||typeof hint!=='string')return null;
  const start=text.indexOf(hint);
  if(start<0||text.lastIndexOf(hint)!==start)return null;
  return pieces.find(p=>p.start<=start&&p.end>start);
}
export function splitNote(text,day,uses=[]) {
  const out=[];
  let last=0;
  function emit(at) {
    const part=notePart(text,last,at,day);
    if(part&&/[\p{L}\p{N}\p{So}]/u.test(part.quote)) {
      const prior=out.at(-1);
      if(prior&&part.kind==='todo'&&prior.kind==='todo'&&!part.date&&!part.period&&
        /[，,、]$/u.test(prior.quote))Object.assign(part,{date:prior.date,period:prior.period});
      out.push(part);
    }
    last=at;
  }
  for(const match of text.matchAll(endMark)){
    const at=match.index+match[0].length;
    if(at<=last||at>=text.length)continue;
    // Keep a short introduction such as 记得明天… or 今天读完… together.
    if(!/[。！？!?；;\n]/u.test(match[0])) {
      const lead=text.slice(last,at).trim();
      if(/^(?:我有|还有|另外|有)(?:了)?(?:个|一个)?$/u.test(lead))continue;
      if(!/[，,、]$/u.test(lead)&&(lead.length<4||/^(今天|明天|后天|今晚|今早|明早|明晚|下周[一二三四五六日天]?)(?:上[午班]|下[午班]|中午|早上|晚上)?$/u.test(lead)))continue;
      if(!match[0]&&/^(记得|提醒我|还有)[，,。！？!?\s]|^(记得|提醒我|还有)$/u.test(text.slice(at)))continue;
    }
    emit(at);
  }
  emit(text.length);
  if(!out.length&&text.trim())out.push(notePart(text,0,text.length,day));
  for(const item of uses) {
    if(!Array.isArray(item)||!['book','writing','diary','idea'].includes(item[0]))continue;
    const p=anchor(text,item[1],out);
    if(p&&p.kind!=='todo')Object.assign(p,{kind:item[0],ai:true});
  }
  return out;
}
function score(source,task) {
  const clean=s=>s.replace(/[\p{P}\p{Z}]/gu,'').toLowerCase();
  const q=clean(source),t=clean(task);
  if(!t)return 0;
  if(q.includes(t))return 100+t.length;
  if(t.includes(q))return 60+q.length;
  let count=0;
  for(let i=1;i<t.length;i++)if(q.includes(t.slice(i-1,i+1)))count++;
  return count;
}
export function matchTask(parts,todo) {
  return parts.map(p=>[p,score(p.quote,todo.text)]).filter(([_,n])=>n>0)
    .sort((a,b)=>b[1]-a[1])[0]?.[0]||(parts.length===1?parts[0]:null);
}
export function advisedTask(note,parts,todo,today) {
  // An inferred task may not quote any words. It can still point to the note,
  // but never preselect that whole note for an assistant.
  const origin=matchTask(parts,todo)||notePart(note.text,0,note.text.length,note.date);
  const date=todo.when==='day'&&todo.date?todo.date:todo.when==='none'?today:null;
  return {kind:'todo',text:todo.text,start:origin.start,end:origin.end,date,
    period:todo.period||null,recurrence:todo.recurrence||null,due_date:todo.due_date||null};
}
export function sketchPlan(note,advice,today) {
  const parts=splitNote(note.text,note.date,advice?.uses);
  const items=[...parts];
  const occupied=new Set();
  for(const task of advice?.todos||[]){
    const p=matchTask(parts,task);
    const input=advisedTask(note,parts,task,today);
    const row={...input,ai:true,quote:note.text.slice(input.start,input.end),inferred:task.inferred};
    if(p&&!occupied.has(p)&&p.kind==='todo')Object.assign(p,row);
    else items.push(row);
    occupied.add(p);
  }
  if(advice?.idea&&!items.some(p=>p.kind==='idea')) {
    const p=matchTask(parts,{text:advice.idea});
    if(p)items.push({...p,kind:'idea',ai:true});
  }
  return items.sort((a,b)=>a.start-b.start);
}

// 只从本人选中的范围重建草稿。这里不接收模型输出、编辑后的待办、录音编号、作者或标签。
export function selectedWords(note,pieces) {
  const seen=new Set(),lines=[];
  for(const p of pieces.slice().sort((a,b)=>a.start-b.start)) {
    const {start,end,quote}=p,key=start+'-'+end;
    if(seen.has(key))continue;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=end||
        end>note.text.length||note.text.slice(start,end)!==quote)throw Error('原文已变，请重新勾选。');
    lines.push(quote);seen.add(key);
  }
  if(!lines.length)throw Error('请先勾选要交给助手的原话。');
  return lines.join('\n\n');
}

// A proposed action is separate from the quote. It may change, the source bounds never do.
export function nextIdeaAction(part,advice,tasks=[]) {
  const source=String(part.quote||part.text).trim();
  const subject=Array.from(source.replace(/^(?:(?:还有|我有|有)?(?:一个|个)?)?(?:想法|点子|灵感|构想)\s*[：:，, ]*/u,'')
    .replace(/[。！!？?]+$/u,'').replace(/\s+/gu,' ')).slice(0,36).join('')||'这个想法';
  const used=new Set(tasks.map(t=>String(t.text).trim()));
  const pair=advice?.next;
  if(Array.isArray(pair)&&pair.length===2&&source.includes(pair[0])&&typeof pair[1]==='string'&&pair[1].trim()&&!used.has(pair[1]))
    return {text:pair[1],ai:true,inferred:true};
  const list=[];
  if(/写|投稿|文章|选题|稿件|小说|公众号|脚本/u.test(subject)){
    list.push('给「'+subject+'」列三个小标题','为「'+subject+'」写一段开头');
  }else if(/制作|做个|做一|做盏|搭建|改造|设计|开发|搭个|画一/u.test(subject)){
    list.push('画一张「'+subject+'」的草图','列出「'+subject+'」要用的材料');
  }else if(/读|书单|看书/u.test(subject)){
    list.push('选一段和「'+subject+'」有关的原文','写下读「'+subject+'」时想到的一个问题');
  }else if(/旅行|路线|出游|游玩|周末去/u.test(subject)){
    list.push('查一下「'+subject+'」的路线和往返时间');
  }
  list.push('写下「'+subject+'」最想解决的问题','为「'+subject+'」找一个参考例子');
  return {text:list.find(text=>!used.has(text))||'回顾「'+subject+'」已做的事，选出下一步',ai:false,inferred:false};
}

const norm=text=>String(text||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
// 只预填一件待办。优先使用点过的原句，保留它在原文中的位置，改写待办标题不会改原话。
export function taskDraft(data,options,point,advice,today){
  const {note,tasks}=data;
  const hit=point&&!point.changed&&Number.isSafeInteger(point.start)&&Number.isSafeInteger(point.end)&&
    notePart(note.text,point.start,point.end,note.date,'todo');
  const parts=sketchPlan(note,advice,today);
  const available=parts.filter(p=>p.kind==='todo'&&!tasks.some(t=>{
    if(t.changed)return false;
    if(Number.isSafeInteger(t.start)&&Number.isSafeInteger(t.end))return t.start===p.start&&t.end===p.end;
    return norm(p.text)===norm(t.text)&&(p.date||null)===(t.date||null);
  }));
  // 同一条既有见闻又有安排时，先取要做的事。同类待办仍按原句顺序。
  const recollection=p=>!p.ai&&!intent.test(p.quote)&&!(p.date>note.date)&&
    /(?:了|过了|来过|完毕|结束)[。！？；，、,.!?;]*$/u.test(p.quote);
  const first=available.find(p=>!recollection(p))||available[0];
  const full=notePart(note.text,0,note.text.length,note.date,'todo');
  const match=hit||first||parts.find(p=>p.kind==='idea')||(parts.length===1?parts[0]:full);
  if(!match)throw Error('这条记录没有文字。');
  const suggest=options.mode==='next'||(hit&&!first);
  if(suggest)return {...match,...nextIdeaAction(match,advice,tasks),date:null};
  const pending=match.period||match.recurrence||match.due_date||match.ai&&!match.date;
  return {...match,date:pending?null:match.date&&match.date>=today?match.date:today};
}
// 改写标题时保留原来的出处。只有明确改成另一句原话才重新定位。
export function taskAnchor(note,part,title,point){
  if(point||norm(title)===norm(part.text))return part;
  const same=splitNote(note.text,note.date).filter(p=>norm(p.text)===norm(title)||norm(p.quote)===norm(title));
  return same.length===1?same[0]:part;
}
