// 只看读过的部分：从开头到读到过的最远处。人物小卡、「上次读到哪」都从这里取文字，后面的一个字也不带出去。
// 全在本机算，不联网。
const total=lines=>lines.reduce((n,line)=>n+line.length,0);
/** 读过的段落，按章给出。limit：{chapter,offset}；upto：正在看的那段（选中的字一定算读过）。 */
export function readSoFar(chapters,limit,upto=null){
  const out=[],last=Math.max(limit?.chapter??-1,upto?.chapter??-1);
  for(let i=0;i<=Math.min(last,chapters.length-1);i++){
    const lines=chapters[i].paragraphs;
    let count=lines.length;
    // 正在看的那段之前的都算：往前翻过的，说出来也不算剧透。
    if(i>=(limit?.chapter??-1)&&!(i<(upto?.chapter??-1))){
      count=0;
      if(i===limit?.chapter){
        // 位置记的是这一章的几分之几。读到一半的那段不算。
        const room=total(lines)*Math.min(1,Math.max(0,limit.offset||0));
        for(let seen=0;count<lines.length&&seen+lines[count].length<=room+1;count++)seen+=lines[count].length;
      }
      if(i===upto?.chapter)count=Math.max(count,(upto.paragraph??-1)+1);
    }
    if(count)out.push({chapter:i,title:chapters[i].title,lines:lines.slice(0,count)});
  }
  return out;
}
/** 读过的最后一段文字，最多 max 个字，按原文顺序，带章名。 */
export function lastPart(read,max=6000){
  const parts=[];
  let room=max;
  for(let i=read.length-1;i>=0&&room>200;i--){
    const taken=[];
    for(let k=read[i].lines.length-1;k>=0&&room>0;k--){
      const line=read[i].lines[k];
      if(line.length>room&&taken.length)break;
      taken.unshift(line.length>room?line.slice(-room):line);
      room-=line.length+1;
    }
    if(taken.length)parts.unshift('【'+read[i].title+'】\n'+taken.join('\n'));
  }
  return parts.join('\n');
}
// 前后各取一点，尽量从句子开头起。
function around(line,at,size,room){
  const from=Math.max(0,at-Math.floor(room*.4)),begin=from?Math.max(from,line.slice(0,at).search(/[^。！？!?]*$/u)):0;
  const end=Math.min(line.length,Math.max(begin+room,at+size));
  return (begin?'…':'')+line.slice(begin,end)+(end<line.length?'…':'');
}
/** 名字在读过的部分里出现在哪。返回总数和要看的几处：最早的几处、最近的几处。 */
export function mentions(read,name,{first=3,last=5,room=220}={}){
  const word=name.trim(),all=[];
  if(!word)return {count:0,spots:[]};
  const same=/^[\x20-\x7e]+$/.test(word)?new RegExp('(?<![A-Za-z])'+word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![A-Za-z])','iu'):null;
  for(const {chapter,title,lines} of read)for(const [paragraph,line] of lines.entries()){
    const at=same?line.search(same):line.indexOf(word);
    if(at>=0)all.push({chapter,title,paragraph,start:at,text:around(line,at,word.length,room),quote:line.slice(at,at+word.length)});
  }
  const spots=all.length<=first+last?all:[...all.slice(0,first),...all.slice(-last)];
  return {count:all.length,spots};
}
/** 每天从旧划线里挑一条。同一天总是同一条，skip 是「换一条」点了几次。没有 AI。 */
export function pickOld(lines,day,skip=0){
  if(!lines.length)return null;
  let seed=0;
  for(const c of day)seed=(seed*31+c.charCodeAt(0))>>>0;
  // 每点一次往后走一大步，全部看过一遍之前不重复。
  const step=Math.max(1,Math.floor(lines.length*.618)),gcd=(a,b)=>b?gcd(b,a%b):a;
  let jump=step;
  while(gcd(jump,lines.length)!==1)jump++;
  return lines[(seed+skip*jump)%lines.length];
}
