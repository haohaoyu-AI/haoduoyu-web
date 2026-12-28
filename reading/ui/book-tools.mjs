// 对着整本书的几样：开书导读、上次读到哪、章末聊两句、一页总结。都是点了才做，答过的留在本机不重复问。
import {el} from './common.mjs';
import {gather} from './known.mjs';

const plain='不用 Markdown 符号。';
export const bookPrompts={
  guide:'读者刚打开这本书。分三小段说：作者是谁；写作的时代和背景；这本书大致讲什么、读的时候可以留意什么。不透露情节转折和结局。目录和开头只用来确认是哪一本，不逐章复述。'+
    '认不准是哪本书，或有不确定的地方，就直说，不编。不超过 300 字，'+plain,
  recap:'摘录是读者已经读过的最后一部分。用两三句话说清上次读到哪、刚发生或刚讲了什么，让人能接着读。只根据摘录，不提后面的内容，不评价。'+plain,
  talk:'摘录是读者刚读完的部分。问读者一到两个问题，帮他说出自己的感受和判断：要扣住摘录里的具体内容，没有标准答案，不考记忆，不提后面的内容。只写问题，每行一个，每个不超过 40 字，'+plain,
  review:'摘录里有书童的问题和读者的回答。把读者的回答整理成一小段读后感：只用读者说过的意思，不添新观点，不替他下结论，去掉口头语和重复，保留他自己的说法。用第一人称，不超过 250 字，'+plain,
  page:'摘录是读者在这本书里的划线和自己写的想法，不是全文。整理成一页：先用一句话说读者最在意什么；再归成三到五点，每点说明是哪些划线或想法支撑的；最后说一两个还可以接着想的问题。'+
    '引用读者的原话时用「」，不改字，不替他添观点，没画到的内容不补。不超过 500 字，'+plain
};
const stop=message=>Object.assign(new Error(message),{friendly:true,lost:true});

export const guideTool=({author,titles=[],opening=async()=>''})=>({label:'开书导读',build:async()=>{
  const names=titles.filter(Boolean).slice(0,60).join('、').slice(0,1500),first=(await opening()).slice(0,1500);
  return {chapterTitle:'',quote:['作者：'+(author||'没有写明'),names&&'目录：'+names,first&&'开头：\n'+first].filter(Boolean).join('\n'),question:bookPrompts.guide};
}});
export const recapTool=(part,none='还没有读过的文字可以说')=>({label:'上次读到哪',build:async()=>{
  const quote=await part();
  if(!quote.trim())throw stop(none);
  return {quote,question:bookPrompts.recap};
}});
// 先由书童问，再由本人说。回答在「写想法」里写或说，有草稿、不会丢；原话先存好，再谈整理。
export const talkTool=(part,answer)=>({label:'读完聊两句',build:async()=>{
  const quote=(await part()).slice(-20000);
  if(quote.trim().length<80)throw stop('这一章还没读多少，读完再聊');
  return {quote,question:bookPrompts.talk};
},keep:{label:'说说我的想法',done:text=>answer(text)}});
export const reviewTool=(note,save)=>({label:'整理成读后感',title:'读后感 · AI 整理',build:()=>({quote:note.question+'\n读者的回答：\n'+note.thought,question:bookPrompts.review}),
  below:()=>own('你的原话',[{thought:note.thought}]),after:save});
function own(title,items,more=''){
  const box=el('section',null,'own-words');
  box.append(el('h3',title));
  for(const item of items){
    if(item.title)box.append(el('small',item.title));
    box.append(el('p',item.thought));
  }
  if(more)box.append(el('small',more));
  return box;
}
export const pageTool=read=>({label:'一页总结',title:'一页总结 · AI 整理',build:async()=>{
  const {text,used,all}=gather(await read());
  if(!text)throw stop('这本书还没有划线和想法，先划几句再来');
  return {chapterTitle:'',quote:(used<all?'（共 '+all+' 条，这里取了 '+used+' 条）\n':'')+text,question:bookPrompts.page};
},below:async()=>{
  const words=(await read()).filter(i=>i.thought);
  return words.length?own('你自己写过的话 · 原话',words.slice(0,12),words.length>12?'共 '+words.length+' 条，其余在「笔记」里':''):null;
}});
