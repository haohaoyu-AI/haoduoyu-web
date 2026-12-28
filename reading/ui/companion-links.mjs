// 中文用相邻两字，英文按词。只查用户本机保存的短句，不读取章节。
function keywords(value){
  const words=new Set();
  for(const [part] of value.normalize('NFKC').toLowerCase().matchAll(/[\p{Script=Han}]+|[a-z]{3,}/gu)){
    if(/^[a-z]/.test(part))words.add(part);
    else{
      const chars=Array.from(part);
      for(let i=1;i<chars.length;i++)words.add(chars[i-1]+chars[i]);
    }
    if(words.size>=96)break;
  }
  return words;
}
export function related(notes,id,text){
  const keys=keywords(text);
  if(!keys.size)return [];
  const found=[];
  for(const note of notes){
    if(note.id===id)continue;
    const plain=[note.source.quote,note.thought,note.ai].join('\n').normalize('NFKC').toLowerCase();
    const matches=Array.from(keys).filter(key=>plain.includes(key));
    if(matches.length)found.push({note,matches});
  }
  return found.sort((a,b)=>b.matches.length-a.matches.length).slice(0,3);
}
