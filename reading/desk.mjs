// 东京收件程序用的纯计算部分：合并记录、生成 Obsidian 的摘抄。不联网，不碰文件，读写都由调用的脚本做。
import {createHash} from 'node:crypto';
import {foldAll,validEvent} from './merge.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex').slice(0,16);
const plain=text=>String(text??'').replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'');
const line=text=>plain(text).replace(/\s+/g,' ').trim();

/** old：云盘里现有的 records.json（没有就给 null）。读不懂时直接报错，绝不当成空的去覆盖。 */
export function mergeRecords(old,items){
  const file=old===null?{format:1,records:[],files:{},wrote:{}}:JSON.parse(old);
  if(file.format!==1||!Array.isArray(file.records)||!file.files||!file.wrote)throw new Error('云盘里的记录格式不认识，没有动它');
  const table=new Map(file.records.map(r=>[r.id,r]));
  if(table.size!==file.records.length)throw new Error('云盘里的记录有重复编号，没有动它');
  // 销账只销真的合并进去的。不合样子的留在网站上，等人看。
  const good=items.filter(({event})=>validEvent(event)),changed=foldAll(table,good.map(i=>i.event));
  return {was:file,file:{...file,records:[...table.values()]},changed:changed.size,keys:good.map(i=>i.key),bad:items.length-good.length};
}
export const recordsText=file=>JSON.stringify(file);

const quote=text=>plain(text).trim().split('\n').map(l=>'> '+l).join('\n');
const day=at=>new Date(at+8*3600000).toISOString().slice(0,10);
const safe=name=>line(name).replace(/[\\/:*?"<>|#^[\]]/g,' ').replace(/^\.+/,'').replace(/\s+/g,' ').trim().slice(0,80).trim()||'未命名';
function block(note,id,site){
  const {source}=note,parts=['### '+(line(source.chapterTitle)||'摘抄')+' · '+day(note.created)];
  if(source.quote)parts.push(quote(source.quote));
  if(note.thought)parts.push(plain(note.thought).trim());
  if(note.ai)parts.push('**AI 写的**'+(note.question?'（问：'+line(note.question)+'）':'')+'\n\n'+plain(note.ai).trim());
  parts.push('[回到原文]('+site+'/reading/#note='+id+')');
  // 正文里不能出现和标记一样的写法，免得下次认错边界。
  return parts.join('\n\n').replace(/<!--|-->/g,'—');
}
const head=source=>'---\n书名: '+JSON.stringify(line(source.title))+'\n作者: '+JSON.stringify(line(source.author))+
  '\n来源: 好多鱼书房\n---\n\n# '+line(source.title)+'\n';
const open=id=>'<!-- 书房 '+id+' -->',shut=id=>'<!-- 书房完 '+id+' -->';
// 每本书固定一个文件名，记下来以后不再变。同名不同作者的分开放。
function nameFor(source,files,taken){
  const key=line(source.title)+'\n'+line(source.author);
  if(files[key])return files[key];
  let name=safe(source.title);
  if(taken.has(name+'.md'))name=safe(source.title+' - '+(source.author||'另一本'));
  for(let n=2,base=name;taken.has(name+'.md');n++)name=base+' '+n;
  taken.add(files[key]=name+'.md');
  return files[key];
}
// 只动自己写过、而且没人改过的那一段。known 是自己写过的样子：上次写好的，和上次准备写、不知道写成没有的。
// gone：书房里删了，由程序撤下来的。书房里又留下了（另一台正好改过），就写回去。
// off：书房里也删了，但那一段早就被主人自己删掉或改过，以后不再碰。
function place(text,{id,body},{hash:last,next=[]},source){
  const known=[last,...next];
  const from=text?.indexOf(open(id))??-1,to=text?.indexOf(shut(id))??-1;
  const now=from>=0&&to>from?text.slice(from+open(id).length,to).trim():null;
  if(now!==null)return !known.includes(hash(now))?{text,off:true}:{text:body?text.slice(0,from)+open(id)+'\n'+body+'\n'+text.slice(to):
    text.slice(0,from).trimEnd()+'\n\n'+text.slice(to+shut(id).length).trimStart()};
  if(last!==null&&!known.includes('gone'))return {text,off:true};
  return {text:body?(text??head(source)).trimEnd()+'\n\n'+open(id)+'\n'+body+'\n'+shut(id)+'\n':text};
}
/**
 * 每本书一篇。read(文件名) 给出现有内容或 null。主人在 Obsidian 里改过的留着不动，删掉的不再补回来。
 * 返回要写的文件、更新后的 file，和动手前先存的 plan：里面记着准备写成什么样。
 * 写到一半断了，下次凭 plan 认得出是自己写的，不会当成主人改过的。
 */
export async function excerpts(file,read,site){
  const books=new Map(),wrote={...file.wrote},files={...file.files},taken=new Set(Object.values(files));
  const add=(name,source,entry)=>{
    const book=books.get(name)||{source,notes:[]};
    book.source??=source;
    book.notes.push(entry);
    books.set(name,book);
  };
  for(const {id,data} of file.records){
    if(!id.startsWith('n:'))continue;
    const note=id.slice(2);
    if(data?.kind==='excerpt'&&data.source?.title){
      const name=wrote[note]?.file||nameFor(data.source,files,taken);
      wrote[note]??={file:name,hash:null};
      add(name,data.source,{id:note,created:data.created||0,body:block(data,note,site)});
    }else if(wrote[note]?.hash||wrote[note]?.next)add(wrote[note].file,null,{id:note,created:0,body:null});   // 在书房里删掉了，或不再是摘抄
  }
  const out=new Map(),plan={};
  for(const [name,{source,notes}] of books){
    const todo=notes.filter(n=>wrote[n.id].next||(n.body?wrote[n.id].hash!==hash(n.body):!['gone','off'].includes(wrote[n.id].hash))).sort((a,b)=>a.created-b.created);
    if(!todo.length)continue;
    const before=await read(name);
    let text=before;
    for(const entry of todo){
      const {file,hash:last,next}=wrote[entry.id],placed=place(text,entry,wrote[entry.id],source);
      const to=entry.body?hash(entry.body):placed.off?'off':'gone';
      text=placed.text;
      plan[entry.id]={file,hash:last,next:[...new Set([...(next||[]),to])].slice(-20)};
      wrote[entry.id]={file,hash:to};
    }
    if(text!==null&&text!==before)out.set(name,{before,text});
  }
  return {out,plan:{files,wrote:{...file.wrote,...plan}},file:{...file,files,wrote}};
}
