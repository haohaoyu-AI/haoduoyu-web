// 把回答排成一眼能看懂的样子：核心回答最醒目，要点紧跟，说明接在下面。
// 模型没按格式写时照常全部显示，不丢字。写的过程中反复调用，只补新写出来的字，不重画，正在选的字不会被冲掉。
import {el} from './common.mjs';
import {pairLines} from './translation.mjs';

// 模型偶尔还是会带上星号和井号，显示前去掉，内容不动。
export const tidy=text=>text.replace(/\r\n?/g,'\n').replace(/^\s{0,3}#{1,6}\s+/gm,'').replace(/\*\*([^*\n]+)\*\*/g,'$1')
  .replace(/^(\s*)[*-]\s+/gm,'$1· ').replace(/`([^`\n]+)`/g,'$1').replace(/\n{3,}/g,'\n\n').trim();
// 还没写完时，最后可能停在半个符号上，先不显示。
export const halfway=text=>unmarked(tidy(text.replace(/[\ud800-\udbff]$/,'')).replace(/(?:^|\n)[ \t]*[#*·•-]+[ \t]*$|[*`]+$/,'').replace(/\*\*(?=[^*\n]*$)/,'').trimEnd());
// 译文前后各有一行记号。没写完的半个记号先不露，不然会当成正文闪一下。
function unmarked(text){
  if(/^译文?$/u.test(text))return '';
  return /^译文\s*[：:]/u.test(text)?text.replace(/\n\s*说明?$/u,'').trimEnd():text;
}

const bullet=/^\s*(?:[·•●▪]|\d{1,2}[.、．)）](?!\d)|[（(]\d{1,2}[)）]|[①-⑩])\s*/u;
const strip=line=>line.replace(bullet,'').trim();
// 第一句话到哪为止。太短的把下一句也带上；引号、括号里的句号不算。
function leadEnd(line){
  for(const found of line.matchAll(/[。！？!?]+/gu)){
    const end=found.index+found[0].length,part=line.slice(0,end);
    if(end<24||/[”’」』）)]/.test(line[end]||''))continue;
    if((part.match(/[“「『（]/gu)||[]).length>(part.match(/[”」』）]/gu)||[]).length)continue;
    return end;
  }
  return line.length;
}
const sounds=line=>line.length<=48&&/[a-z\u00c0-\u02af\u1e00-\u1eff]/i.test(line)&&!/[。；！？]|意思|表示|指的/.test(line);
const lead=line=>{
  const end=leadEnd(line),core=line.slice(0,end).trim(),more=line.slice(end).trim();
  return [[core.length>90?'core long':'core',core],...(more?[['line',more]]:[])];
};
/**
 * 看懂一段回答。blocks 是一眼要看到的，每块写成 [样子, 文字, 词条]；rest 是紧跟在后面的说明。
 * shape：core 一句话加要点，或逐句的译文；word 读音和意思；list 每行一个；asks 都是问题；whole 整段照放。
 */
export function readAnswer(text,shape='core'){
  const lines=text.split('\n'),blocks=[];
  let i=0;
  const skip=()=>{while(i<lines.length&&!lines[i].trim())i++;};
  const rest=(label='展开看看')=>({blocks,rest:lines.slice(i).join('\n').trim(),label});
  skip();
  if(i>=lines.length)return rest();
  if(shape==='whole'){blocks.push(['line',lines.slice(i).join('\n').trim()]);i=lines.length;return rest();}
  if(shape==='asks'){for(;i<lines.length;i++)if(lines[i].trim())blocks.push(['core',strip(lines[i])]);return rest();}
  if(shape==='list'){
    for(;i<lines.length&&blocks.length<4;i++){
      const [,term,words]=/^([^：:]{1,16})[：:]\s*(.*)$/u.exec(strip(lines[i]))||[];
      if(lines[i].trim())blocks.push(term?['item',words,term]:['line',strip(lines[i])]);
    }
    return rest('其余的');
  }
  if(shape==='word'&&sounds(lines[i].trim())){
    blocks.push(['sound',lines[i++].trim()]);
    skip();
    if(i<lines.length)blocks.push(...lead(lines[i++].trim()));
    return rest('平常的意思');
  }
  // 选了文言或外文：译文一句一行，全部露出来，中间空了行也不算完。末尾「说明：」下面的单独排版。
  const said=shape==='core'&&/^\s*译文\s*[：:]\s*(.*)$/u.exec(lines[i]);
  if(said){
    if(said[1])blocks.push(['said',said[1].trim()]);
    // 只认单独占一行的「说明：」，有几行就认最后一行，而且前面要已经有译文。译文里本来就有「说明：」的，宁可多露，不能藏掉一句。
    let note=lines.findLastIndex(line=>/^\s*说明\s*[：:]\s*$/u.test(line));
    if(!said[1]&&!lines.slice(i+1,Math.max(note,0)).some(line=>line.trim()))note=-1;
    for(i++;i<lines.length;i++){
      if(i===note)return i++,rest();
      const words=lines[i].replace(/^\s*[·•●▪]\s*/u,'').trim();
      if(words)blocks.push([/^说明\s*[：:]/u.test(words)?'line':'said',words]);
    }
    return rest();
  }
  if(!bullet.test(lines[i]))blocks.push(...lead(lines[i++].trim()));
  // 要点可以紧跟着，也可以隔着空行。
  for(let count=0;count<5;count++){
    let next=i;
    while(next<lines.length&&!lines[next].trim())next++;
    if(!bullet.test(lines[next]||''))break;
    blocks.push(['point',strip(lines[next])]);
    i=next+1;
  }
  // 没有空一行就接着写的，不算展开，照常露出来。
  for(;i<lines.length&&lines[i].trim();i++)blocks.push(['line',lines[i].trim()]);
  return rest();
}

// 只改不一样的那一截。浏览器会自己保住前面已经选中的字。
function write(node,next){
  const old=node.data,most=Math.min(old.length,next.length);
  let same=0;
  while(same<most&&old[same]===next[same])same++;
  if(same<old.length||same<next.length)node.replaceData(same,old.length-same,next.slice(same));
}
export function createView(shape){
  const node=el('div',null,'answer-text'),rest=el('div',null,'answer-rest'),more=el('p'),lines=[];
  more.append(document.createTextNode(''));
  rest.append(more);
  rest.hidden=true;
  node.append(rest);
  // 只在回答完成后加链接。重新回答时还原文字节点，继续增量更新。
  let linked=false;
  function link(sources,jump){
    for(const line of [...lines,more]){
      const words=line.lastChild;
      if(!words.data?.includes('['))continue;
      const parts=words.data.split(/(\[\d{1,2}\])/);
      const nodes=parts.map((part,i)=>{
        const source=sources.get(part);
        if(!source)return part;
        const tail=source.line.slice(part.length);
        if(parts[i+1]?.startsWith(tail)){
          parts[i+1]=parts[i+1].slice(tail.length);
          part=source.line;
        }
        const a=el('a',part,'answer-citation');
        a.href=source.href;
        a.title='回到原文 · '+source.line;
        a.onclick=event=>{event.preventDefault();jump(source);};
        return a;
      });
      words.replaceWith(...nodes);
      linked=true;
    }
  }
  function paint(text,quote){
    if(linked){
      for(const line of lines.splice(0))line.remove();
      more.replaceChildren(document.createTextNode(''));
      linked=false;
    }
    // 选段已经在上面。只移除可以与原书核对上的整段复述，保留回答中的引用。
    if(quote&&shape==='core'){
      const plain=text.replace(/^(?:选段|原文)\s*[：:]\s*/u,'');
      if(plain.startsWith(quote)&&/^\s*\n/u.test(plain.slice(quote.length)))text=plain.slice(quote.length).trimStart();
    }
    const found=readAnswer(text,shape);
    if(quote&&found.blocks[0]?.[0]==='said')found.blocks=pairLines(found.blocks,quote);
    else if(quote&&shape==='core'){
      // 早期的答复直接交替写原句和白话，没有总标题。逐字核对成功后才拆分。
      const raw=text.split('\n').map(s=>s.trim()).filter(Boolean).map(s=>['said',s]);
      const paired=pairLines(raw,quote,true);
      if(paired!==raw){found.blocks=paired;found.rest='';}
    }
    if(quote)found.blocks=found.blocks.filter(([kind])=>kind!=='original');
    for(const [i,[kind,words,term='']] of found.blocks.entries()){
      if(!lines[i]){
        const line=el('p'),name=el('b');
        name.append(document.createTextNode(''));
        line.append(name,document.createTextNode(''));
        rest.before(lines[i]=line);
      }
      const line=lines[i],style='answer-'+kind;
      if(line.className!==style)line.className=style;
      if(kind==='original'||kind==='said')line.setAttribute('aria-label',kind==='original'?'原文':'译文');
      else line.removeAttribute('aria-label');
      line.firstChild.hidden=!term;
      write(line.firstChild.firstChild,term);
      write(line.lastChild,words);
    }
    for(const line of lines.splice(found.blocks.length))line.remove();
    write(more.firstChild,found.rest);
    rest.hidden=!found.rest;
  }
  return {node,paint,link};
}
