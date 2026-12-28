// 对着整本书的几样：开书导读、上次读到哪、章末聊两句、一页总结。都是点了才做，答过的留在本机不重复问。
import {el} from './common.mjs';
import {gather} from './known.mjs';
import {deep,earlier,prompts} from './prompts.mjs';

const stop=message=>Object.assign(new Error(message),{friendly:true,lost:true});
// 问法、旧问法（认本机答过的）、讲深一点的问法，一起交给小书童。
const wording=name=>({question:prompts[name],was:earlier[name],deep:deep[name]});

export const guideTool=({author,titles=[],opening=async()=>''})=>({label:'开书导读',build:async()=>{
  const names=titles.filter(Boolean).slice(0,60).join('、').slice(0,1500),first=(await opening()).slice(0,1500);
  return {chapterTitle:'',quote:['作者：'+(author||'没有写明'),names&&'目录：'+names,first&&'开头：\n'+first].filter(Boolean).join('\n'),...wording('guide')};
}});
export const recapTool=(part,none='还没有读过的文字可以说')=>({label:'上次读到哪',build:async()=>{
  const quote=await part();
  if(!quote.trim())throw stop(none);
  return {quote,...wording('recap')};
}});
// 先由书童问，再由本人说。回答在「写想法」里写或说，有草稿、不会丢；原话先存好，再谈整理。
export const talkTool=(part,answer)=>({label:'读完聊两句',shape:'asks',build:async()=>{
  const quote=(await part()).slice(-20000);
  if(quote.trim().length<80)throw stop('这一章还没读多少，读完再聊');
  return {quote,question:prompts.talk};
},keep:{label:'说说我的想法',done:text=>answer(text)}});
export const reviewTool=(note,save)=>({label:'整理成读后感',title:'读后感 · AI 整理',shape:'whole',pace:'deep',build:()=>({quote:note.question+'\n读者的回答：\n'+note.thought,question:prompts.review}),
  below:()=>own('你的原话',[{thought:note.thought}]),after:save});
// 本人的原话单独列出。多的收起来，点一下全在。
function own(title,items,more=''){
  const box=el('section',null,'own-words');
  const lines=items.map(item=>{
    const line=el('div');
    if(item.title)line.append(el('small',item.title));
    line.append(el('p',item.thought));
    return line;
  });
  box.append(el('h3',title),...lines.slice(0,2));
  if(lines.length>2){
    const rest=el('details');
    rest.append(el('summary','还有 '+(lines.length-2)+' 条'),...lines.slice(2));
    box.append(rest);
  }
  if(more)box.append(el('small',more));
  return box;
}
export const pageTool=read=>({label:'一页总结',title:'一页总结 · AI 整理',pace:'deep',build:async()=>{
  const {text,used,all}=gather(await read());
  if(!text)throw stop('这本书还没有划线和想法，先划几句再来');
  return {chapterTitle:'',quote:(used<all?'（共 '+all+' 条，这里取了 '+used+' 条）\n':'')+text,question:prompts.page,was:earlier.page};
},below:async()=>{
  const words=(await read()).filter(i=>i.thought);
  return words.length?own('你自己写过的话 · 原话',words.slice(0,12),words.length>12?'共 '+words.length+' 条，其余在「笔记」里':''):null;
}});
