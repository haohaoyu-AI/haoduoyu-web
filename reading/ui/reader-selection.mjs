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

// 只带选中的字所在的句子。长句围绕选区裁切，不能切断 Unicode 字符。
export function sentenceAt(value,start,end){
  const selected=Array.from(value.slice(start,end));
  if(!selected.length||selected.length>4)return '';
  const before=Array.from(value.slice(0,start).split(/[。！？!?…\n.]/u).at(-1).trimStart());
  const after=Array.from(value.slice(end).match(/^[^。！？!?…\n.]*(?:[。！？!?….]+[”’」』）]*)?/u)[0].trimEnd());
  const space=100-selected.length;
  const left=Math.min(before.length,Math.max(Math.floor(space/2),space-after.length));
  return before.slice(before.length-left).join('')+selected.join('')+after.slice(0,space-left).join('');
}

// 只取实际显示的章名和正文。按文字节点裁切，兼容反选、整段和末端正好落在下一段开头。
export function excerpt(text,range){
  if(!range)return;
  let quote='',paragraph=null,index=-1,sentence='';
  for(const line of text.querySelectorAll('h1,p')){
    if(line.tagName==='P')index++;
    const node=line.firstChild;
    if(!node||!range.intersectsNode(node))continue;
    const part=node.data.slice(node===range.startContainer?range.startOffset:0,
      node===range.endContainer?range.endOffset:undefined).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g,'');
    if(!part)continue;
    if(!quote&&index>=0)paragraph=index;
    if(quote){
      sentence='';
      quote+='\n';
    }else if(part.length<=8){
      const start=node===range.startContainer?range.startOffset:0;
      sentence=sentenceAt(node.data,start,start+part.length);
    }
    quote+=part;
    if(quote.length>1000&&Array.from(quote).length>1000)return {tooLong:true};
  }
  if(quote.trim())return {quote,paragraph,sentence};
}
