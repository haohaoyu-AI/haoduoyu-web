// 本机笔记本：划线、想法、摘抄都是一条独立的记录，各自带出处。以后同步按条合并，不会整本互相覆盖。
import {notes} from './companion-store.mjs';

export const kinds={mark:'划线',thought:'想法',excerpt:'摘抄',bookmark:'书签'};
// 书签存成一条带 spot 的空划线，旧版页面照样打得开，只当普通划线看。在旧版页面上给它写了想法，就算想法，不能藏起来。
export const kindOf=note=>note.spot===true&&!note.thought&&!note.ai&&!note.question?'bookmark':note.kind||(note.thought?'thought':note.ai?'excerpt':'mark');
// 只有新版明确标成「划线」、里面什么都没写的，才能在正文里一键删。旧版笔记没有类别，一律回笔记面板确认后再删。
export const bare=note=>note?.kind==='mark'&&!note.thought&&!note.ai&&!note.question&&!note.pendingChat&&note.delivery!=='pending';
export function createNotebook({scope,signal}){
  const listeners=new Set();
  const changed=()=>{for(const fn of listeners)fn();};
  async function all(){return notes(scope,signal);}
  async function of(ids){return (await all()).filter(note=>ids.includes(note.source.bookId));}
  async function save(note){
    let saved;
    try{
      saved=await notes(scope,signal,{note:{id:crypto.randomUUID(),revision:0,thought:'',ai:'',created:Date.now(),...note}});
    }catch(error){throw new Error(error?.name==='Error'?error.message:'没有存上，本机空间可能不够');}
    changed();
    return saved;
  }
  async function remove(note){
    await notes(scope,signal,{note,remove:true});
    changed();
  }
  return {all,of,save,remove,changed,watch(fn){listeners.add(fn);return ()=>listeners.delete(fn);}};
}
