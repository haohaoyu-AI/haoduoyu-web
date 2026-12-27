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

// 只取实际显示的章名和正文。按文字节点裁切，兼容反选、整段和末端正好落在下一段开头。
export function excerpt(text,range){
  if(!range)return;
  let quote='',paragraph=null,index=-1;
  for(const line of text.querySelectorAll('h1,p')){
    if(line.tagName==='P')index++;
    const node=line.firstChild;
    if(!node||!range.intersectsNode(node))continue;
    const part=node.data.slice(node===range.startContainer?range.startOffset:0,
      node===range.endContainer?range.endOffset:undefined).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g,'');
    if(!part)continue;
    if(!quote&&index>=0)paragraph=index;
    if(quote)quote+='\n';
    quote+=part;
    if(quote.length>1000&&Array.from(quote).length>1000)return {tooLong:true};
  }
  if(quote.trim())return {quote,paragraph};
}
