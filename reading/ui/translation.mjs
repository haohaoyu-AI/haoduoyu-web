// 留住每个字和空格，划线、定位和笔记都以原文偏移为准。
export function sentences(text){
  const parts=[];
  let from=0;
  for(const m of text.matchAll(/(?:[。！？!?]+|[.]+(?=[\s”’」』"')]|$))[”’」』"')）]*[ \t]*|\n+/gu)){
    const end=m.index+m[0].length;
    if(text.slice(from,end).trim()){parts.push(text.slice(from,end));from=end;}
  }
  if(from<text.length){
    const tail=text.slice(from);
    if(!tail.trim()&&parts.length)parts[parts.length-1]+=tail;
    else parts.push(tail);
  }
  return parts;
}
const original=/^原文\s*[：:]\s*/u,translation=/^(?:白话|翻译|译文?|今译)\s*[：:]\s*/u;
const normal=text=>text.replace(/[\s\p{P}]/gu,'');
// 旧回答有的把原文也写了。只有与选段逐字对应的句子才认作原文，不靠奇偶行猜。
export function pairLines(blocks,quote,echoOnly=false){
  if(!quote||blocks[0]?.[0]!=='said')return blocks;
  const end=blocks.findIndex(([kind])=>kind!=='said');
  const lines=blocks.slice(0,end<0?blocks.length:end).map(([,s])=>s);
  const source=sentences(quote).map(s=>s.trim()).filter(Boolean);
  const rows=[],rest=blocks.slice(lines.length);
  const echoed=lines.length%2===0&&lines.every((s,i)=>normal(s.replace(i%2?translation:original,'')))&&
    normal(lines.filter((_,n)=>!(n%2)).map(s=>s.replace(original,'')).join(''))===normal(quote);
  if(echoed){
    for(let i=0;i<lines.length;i+=2)rows.push(['original',lines[i].replace(original,'')],['said',lines[i+1].replace(translation,'')]);
  }else if(!echoOnly&&source.length===lines.length&&!lines.some(s=>original.test(s)||!s.replace(translation,'').trim())){
    for(const [i,line] of lines.entries())rows.push(['original',source[i]],['said',line.replace(translation,'')]);
  }else return blocks;
  return rows.concat(rest);
}
