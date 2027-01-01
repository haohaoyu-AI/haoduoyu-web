// 两台设备各改各的，也不互相覆盖。浏览器和东京的收件程序用的是同一份合并规则，网站本身只转交，不合并。
// 每次改动是一条 {id,stamp,past,at,data}：past 写明它是在哪些版本上改出来的，data 为 null 表示删掉。
// 改动里提到过现有版本，就是接着改的，直接换新；没提到过，就是两边同时改的，两份都留下。
const keep=80;
const both=(...lists)=>[...new Set(lists.flat())].slice(-keep);
const later=(a,b)=>a.at-b.at||(a.stamp<b.stamp?-1:a.stamp>b.stamp?1:0);
const spot=p=>p.chapter+(p.offset||0);
const said=data=>data&&JSON.stringify([data.source?.quote,data.thought,data.ai,data.question,data.kind,data.delivery||'']);

export const isNote=id=>id.startsWith('n:');
// 真正在屏幕上停留过的段落，写成一行字：「第几章:从哪段-到哪段,…;…」。两台读过的合起来算。
export function readSeen(text){
  const map=new Map();
  for(const part of typeof text==='string'?text.split(';'):[]){
    const [chapter,list='']=part.split(':'),spans=list.split(',').map(s=>/^(\d{1,6})(?:-(\d{1,6}))?$/.exec(s)).filter(Boolean).map(m=>[+m[1],+(m[2]??m[1])]);
    if(/^\d{1,6}$/.test(chapter)&&spans.length)map.set(+chapter,[...(map.get(+chapter)||[]),...spans]);
  }
  return map;
}
export function joinSeen(...texts){
  const all=new Map();
  for(const text of texts)for(const [chapter,spans] of readSeen(text))all.set(chapter,[...(all.get(chapter)||[]),...spans]);
  return [...all].sort((a,b)=>a[0]-b[0]).map(([chapter,spans])=>{
    const out=[];
    for(const [from,to] of spans.filter(([a,b])=>a<=b).sort((a,b)=>a[0]-b[0])){
      const last=out.at(-1);
      if(last&&from<=last[1]+1)last[1]=Math.max(last[1],to);else out.push([from,to]);
    }
    return out.length?chapter+':'+out.map(([a,b])=>a===b?a:a+'-'+b).join():'';
  }).filter(Boolean).join(';');
}
export const apart=(a,b)=>Math.abs(spot(a)-spot(b))>.02;
// 接着改的那台可能还没见过记在旁边的另一处位置（它一直开着书，东京刚合并好）。没见过就替它留着，见过又去掉的才算选过了。
// 见没见过看 past 里有没有那一处的编号。最远读到哪只会往后，不往回。
function carry(record,next){
  const {other,...rest}=next.data,kept=record.data.other,unseen=kept?.stamp&&!next.past.includes(kept.stamp)&&apart(kept,rest)?kept:null;
  const beside=[other,unseen].filter(Boolean).sort((a,b)=>b.at-a.at)[0],reach=furthest(rest.reach,record.data.reach),
    seen=joinSeen(rest.seen,record.data.seen);
  return {...rest,...(reach?{reach}:{}),...(seen?{seen}:{}),...(beside?{other:beside}:{})};
}
export const furthest=(a,b)=>!a?b:!b?a:spot(a)>=spot(b)?a:b;

/** 把一条改动并进现有记录。返回 {record, spare}：spare 是两边同时改过时留下的另一份笔记。 */
export function fold(record,event){
  const next={id:event.id,stamp:event.stamp,past:both(event.past),at:event.at,data:event.data};
  if(!record)return {record:next};
  if(event.stamp===record.stamp||record.past.includes(event.stamp))return {record};
  if(next.past.includes(record.stamp))return {record:{...next,past:both(record.past,next.past),...(isNote(event.id)?{}:{data:carry(record,next)})}};
  // 从这里起，两边谁也不知道对方改过。
  const [older,newer]=later(record,next)<0?[record,next]:[next,record];
  const past=both(older.past,newer.past,older.stamp);
  if(!isNote(event.id)){
    // 进度只能有一个：用后动过的那台的，另一台的位置记在旁边，打开时由本人选。
    const {data}=older,left={...(data.anchor?{anchor:data.anchor}:{}),chapter:data.chapter,offset:data.offset,progress:data.progress,at:older.at,stamp:older.stamp};
    return {record:{...newer,past,data:carry({...older,data:{...data,other:apart(left,newer.data)?left:data.other}},newer)}};
  }
  // 一边删了一边还在改：改过的留下，不替本人决定丢掉。
  if(!older.data||!newer.data)return {record:{...(newer.data?newer:older),past:both(past,newer.stamp)}};
  if(said(older.data)===said(newer.data))return {record:{...newer,past,data:{...older.data,...newer.data}}};
  // 送过素材这件事跟着原来那条走，两边同时改也不能忘，不然会再送一次。多留的那份是新的一条，没有送过。
  const {delivery:_,material,...copy}=older.data,data=material&&!newer.data.material?{...newer.data,material}:newer.data;
  // 编号由那次改动的编号来，谁来合并都得到同一份，不会越并越多。
  return {record:{...newer,past,data},spare:{id:'n:'+older.stamp,stamp:'copy-'+older.stamp,past:[],at:older.at,data:{...copy,twin:event.id.slice(2)}}};
}
// 按时间先后，但一条改动提到过的版本一定排在它前面。设备的钟不准时，也不会因此漏留另一份。
function ordered(events){
  const byStamp=new Map(events.map(e=>[e.id+' '+e.stamp,e])),out=new Set();
  const visit=(event,depth=0)=>{
    if(out.has(event)||depth>events.length)return;
    for(const stamp of event.past){
      const before=byStamp.get(event.id+' '+stamp);
      if(before&&before!==event&&!out.has(before))visit(before,depth+1);
    }
    out.add(event);
  };
  for(const event of [...events].sort(later))visit(event);
  return out;
}
/** 把一批改动按先后并进一张表（Map：编号到记录），返回变过的编号。 */
export function foldAll(table,events){
  const changed=new Set();
  for(const event of ordered(events)){
    const old=table.get(event.id),{record,spare}=fold(old,event);
    if(record!==old){table.set(event.id,record);changed.add(event.id);}
    if(spare&&!table.has(spare.id)){table.set(spare.id,spare);changed.add(spare.id);}
  }
  return changed;
}
const text=(value,max)=>typeof value==='string'&&value.length<=max;
/** 收到的改动是不是这个样子。不合格的一律不收，也不猜。 */
export function validEvent(event){
  return Boolean(event&&typeof event==='object'&&!Array.isArray(event)&&Object.keys(event).sort().join()==='at,data,id,past,stamp'&&
    text(event.id,100)&&/^(?:n:[\w-]{8,80}|p:(?:local|lib|weread|drive)-[\w-]{1,80})$/.test(event.id)&&
    text(event.stamp,60)&&/^[\w-]{8,60}$/.test(event.stamp)&&Number.isSafeInteger(event.at)&&event.at>0&&
    Array.isArray(event.past)&&event.past.length<=keep&&event.past.every(s=>text(s,60)&&/^[\w-]{8,60}$/.test(s))&&
    (event.data===null&&isNote(event.id)||event.data&&typeof event.data==='object'&&!Array.isArray(event.data)));
}
