// Chromium/WebView 的文档选区可能只指向宿主。优先在书房所在的树内读取。
export function chapterRange(text){
  const root=text.getRootNode();
  const local=root.getSelection?.();
  const selection=local||window.getSelection();
  if(!selection||selection.rangeCount!==1)return;
  let range=selection.getRangeAt(0);
  if(!local&&root.host&&selection.getComposedRanges){
    const [part]=selection.getComposedRanges({shadowRoots:[root]});
    if(!part)return;
    range=document.createRange();
    range.setStart(part.startContainer,part.startOffset);
    range.setEnd(part.endContainer,part.endOffset);
  }
  if(!range.collapsed&&text.contains(range.startContainer)&&text.contains(range.endContainer))return range;
}
export function clearRange(text){
  (text.getRootNode().getSelection?.()||window.getSelection())?.removeAllRanges();
}
export const quoteLimit=1000;
const size=value=>Array.from(value).length;

// 只选了一个词：四个字以内的中文，或一个外文单词。
export function isWord(value){
  const word=value.trim();
  return /^[\p{Script=Han}〇々]{1,4}$/u.test(word)||/^[\p{L}\p{M}'’-]{1,40}$/u.test(word)&&!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{5}/u.test(word);
}
// 选中的字所在的句子。长句围绕选区裁切，不能切断 Unicode 字符。
export function sentenceAt(value,start,end){
  const selected=Array.from(value.slice(start,end));
  if(!selected.length||selected.length>40)return '';
  const before=Array.from(value.slice(0,start).split(/[。！？!?…\n.]/u).at(-1).trimStart());
  const after=Array.from(value.slice(end).match(/^[^。！？!?…\n.]*(?:[。！？!?….]+[”’」』）]*)?/u)[0].trimEnd());
  const space=Math.max(0,100-selected.length);
  const left=Math.min(before.length,Math.max(Math.floor(space/2),space-after.length));
  return before.slice(before.length-left).join('')+selected.join('')+after.slice(0,space-left).join('');
}
const slice=(node,range)=>node.data.slice(node===range.startContainer?range.startOffset:0,
  node===range.endContainer?range.endOffset:undefined).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g,'');

// PDF 的文字按行摆放，换行只是排版。中文直接接上，外文补一个空格。
export function joinLines(value){
  return value.replace(/[ \t]*\n[ \t]*/g,(gap,at,all)=>/[A-Za-z0-9,.;:!?]/.test(all[at-1]||'')&&/[A-Za-z0-9(]/.test(all[at+gap.length]||'')?' ':'')
    .replace(/\s+/g,' ');
}
function pageExcerpt(layer,range){
  const walker=document.createTreeWalker(layer,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
  let quote='',page='',at=-1;
  while(walker.nextNode()){
    const node=walker.currentNode;
    if(node.nodeType===1){
      if(node.localName==='br'){page+='\n';if(quote)quote+='\n';}
      continue;
    }
    if(range.intersectsNode(node)){
      const part=slice(node,range);
      if(part&&at<0)at=page.length+(node===range.startContainer?range.startOffset:0);
      quote+=part;
    }
    page+=node.data;
    if(quote.length>quoteLimit*3)return {tooLong:true};
  }
  const text=joinLines(quote).trim();
  if(!text)return;
  if(size(text)>quoteLimit)return {tooLong:true};
  // 行末的换行不算句子边界，去掉后再找所在句子。
  const before=joinLines(page.slice(0,at)),flat=before+joinLines(page.slice(at));
  return {quote:text,paragraph:null,start:null,sentence:sentenceAt(flat,before.length,before.length+text.length),context:''};
}

// 一行里被选中的部分。章名的号和字、分句的原文都可能在不同节点里，按整行的位置来算。
function cut(line,range){
  const walker=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);
  let value='',part='',from=0;
  while(walker.nextNode()){
    const node=walker.currentNode;
    if(range.intersectsNode(node)){
      const piece=slice(node,range);
      if(piece&&!part)from=value.length+(node===range.startContainer?range.startOffset:0);
      part+=piece;
    }
    value+=node.data;
  }
  return {value,part,from};
}
// 只取实际显示的章名和正文。按文字节点裁切，兼容反选、整段和末端正好落在下一段开头。
export function excerpt(text,range){
  if(!range)return;
  const layer=text.querySelector('.textLayer');
  if(layer)return pageExcerpt(layer,range);
  let quote='',paragraph=null,start=null,index=-1,sentence='',context='';
  for(const line of text.querySelectorAll('h1,p')){
    if(line.tagName==='P')index++;
    if(!line.firstChild||!range.intersectsNode(line))continue;
    const {value,part,from}=cut(line,range);
    if(!part)continue;
    if(!quote&&index>=0){paragraph=index;start=from;}
    if(quote){
      sentence='';
      quote+='\n';
    }else sentence=sentenceAt(value,from,from+part.length);
    if(index>=0)context+=(context?'\n':'')+value;
    quote+=part;
    if(quote.length>quoteLimit&&size(quote)>quoteLimit)return {tooLong:true};
  }
  if(quote.trim())return {quote,paragraph,start,sentence,context};
}

// 逐句翻译时每句一个 span。偏移仍按整段原文计，译文不进入选区、笔记或朗读。
export function textPoint(line,offset,end=false){
  const first=line.firstChild;
  if(first?.nodeType===3)return [first,offset];
  for(const part of line.children){
    const node=part.firstChild;
    if(!node?.length)continue;
    if(offset<node.length||end&&offset===node.length)return [node,offset];
    offset-=node.length;
  }
  return [line,line.childNodes.length];
}
export function paragraphOffset(range){
  const node=range.startContainer,parent=node.parentElement;
  if(parent.localName==='p')return range.startOffset;
  const before=document.createRange();
  before.selectNodeContents(parent.closest('p'));
  before.setEnd(node,range.startOffset);
  return before.toString().length;
}
// 把一条笔记的原文找回到正在显示的这一章。先看记下的位置，对不上再在附近找，仍找不到就不画。
export function locateQuote(text,source){
  const lines=Array.from(text.querySelectorAll('p')).filter(p=>p.firstChild?.nodeType===3||p.firstElementChild?.classList.contains('sentence'));
  const parts=String(source.quote||'').split('\n').filter(Boolean);
  if(!parts.length||!lines.length)return [];
  const fits=(at,from)=>parts.every((part,i)=>{
    const value=lines[at+i]?.textContent;
    return value!==undefined&&(parts.length===1?value.startsWith(part,from):i===0?value.endsWith(part):i===parts.length-1?value.startsWith(part):value===part);
  });
  let at=-1,from=0;
  const near=Number.isInteger(source.paragraph)?source.paragraph:-1;
  const spots=near>=0?[near]:[];
  for(let i=0;i<lines.length;i++)if(i!==near)spots.push(i);
  for(const spot of spots){
    const value=lines[spot]?.textContent;
    if(value===undefined)continue;
    const guess=spot===near&&Number.isInteger(source.start)?source.start:-1;
    const starts=parts.length>1?[value.length-parts[0].length]:guess>=0&&value.startsWith(parts[0],guess)?[guess]:[value.indexOf(parts[0])];
    if(starts[0]>=0&&fits(spot,starts[0])){at=spot;from=starts[0];break;}
  }
  if(at<0)return [];
  return parts.map((part,i)=>{
    const line=lines[at+i],begin=i?0:from,range=document.createRange();
    range.setStart(...textPoint(line,begin));
    range.setEnd(...textPoint(line,begin+part.length,true));
    return range;
  });
}
// 从整本书的正文里找一句划线在哪一章哪一段。去掉空白和标点再比，微信读书和手头版本的排版常有小差别。
const bare=value=>value.replace(/[\p{P}\p{S}\s]/gu,'');
// 一本书要找几百句时，去掉标点的正文只做一遍，留着反复用。
export function quoteFinder(chapters){
  const pages=[],hinted=new Map();
  const titles=chapters.map(chapter=>bare(chapter.title));
  // 一章拼成一长串，每段后面加一个换行。starts 记每段从第几个字开始。
  function page(i){
    if(!pages[i]){
      const starts=[];
      let text='';
      for(const line of chapters[i].paragraphs){starts.push(text.length);text+=bare(line)+'\n';}
      pages[i]={text,starts};
    }
    return pages[i];
  }
  // 章名对得上的几章先找，其余按先后。
  function order(title){
    if(!hinted.has(title))hinted.set(title,new Set(title?titles.flatMap((name,i)=>name.includes(title)?[i]:[]):[]));
    return hinted.get(title);
  }
  const line=(i,at)=>{
    const {starts}=page(i);
    let from=0,to=starts.length-1;
    while(from<to){const mid=from+to+1>>1;if(starts[mid]<=at)from=mid;else to=mid-1;}
    return {chapter:i,paragraph:from};
  };
  return {ready:page,find(quote,hint=''){
    const target=bare(quote).slice(0,60),half=target.slice(0,24),opening=bare(quote.split('\n')[0]);
    if(target.length<4)return null;
    const first=order(bare(hint));
    function scan(look){
      for(const i of first){const at=look(page(i).text);if(at>=0)return line(i,at);}
      for(let i=0;i<chapters.length;i++)if(!first.has(i)){const at=look(page(i).text);if(at>=0)return line(i,at);}
      return null;
    }
    // 整句找不到时放宽：划线跨了两段，或两个版本后半句不一样，前二十四个字对得上也算；第一段很短的，认那一整段的结尾。
    return scan(text=>{
      const whole=text.indexOf(target),end=target.length>24?text.indexOf(half+'\n'):-1;
      return whole<0||end<0?Math.max(whole,end):Math.min(whole,end);
    })||(target.length>24?scan(text=>text.indexOf(half)):null)||(opening.length>=8&&opening.length<target.length?scan(text=>text.indexOf(opening+'\n')):null);
  }};
}
export const findInBook=(chapters,quote,hint='')=>quoteFinder(chapters).find(quote,hint);
