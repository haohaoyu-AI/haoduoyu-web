// 小书童在本机记下的几样：答过的问答（再打开同一句还在）、没发出去的话。都按登录的人分开存，不上传。
import {hash,openAnswers,plain,receiptsOf} from './chat.mjs';
import {readingQuestion} from '../question.mjs';

const most=12;
export function createAnswerStore(scope){
  const drafts='hdy-tutor-draft:'+scope+':';
  let writing=Promise.resolve();
  async function use(key,change){
    const db=await openAnswers(scope);
    try{
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction('answers',change?'readwrite':'readonly'),store=tx.objectStore('answers'),req=store.get(key);
        if(change)req.onsuccess=()=>store.put(change(req.result));
        tx.oncomplete=()=>resolve(req.result);
        tx.onabort=()=>reject(tx.error);
      });
    }finally{db.close();}
  }
  // 本机存储偶尔会卡住，等一小会儿就算了，不挡着提问。
  const soon=work=>Promise.race([work.catch(()=>null),new Promise(done=>setTimeout(done,1500,null))]);
  const name=async place=>'talk:'+await hash(place);
  // 同一个地方的问答。place 是「哪本书、哪一章、哪一句」，见 tutor.mjs。
  const talk=place=>scope?soon(name(place).then(key=>use(key))).then(row=>[...row?.items||[],...row?.waiting||[]]):Promise.resolve([]);
  // 写到一半的 part 不存。
  function keep(place,{old:_,part:_part,...item}){
    if(!scope||!place)return;
    writing=writing.then(async()=>{
      const key=await name(place);
      await use(key,old=>{
        // 按问的先后排。第一条是一打开就讲的那句，一直留着；太多时去掉后面最早的。
        const rest=list=>(list||[]).filter(i=>i.id!==item.id),aside=!item.text&&!item.mine;
        // 点出来还没答成的另放一处：不占位置，退回旧版时旧版也看不见。
        const items=[...rest(old?.items),...(aside?[]:[item])].sort((a,b)=>a.born-b.born),waiting=[...rest(old?.waiting),...(aside?[item]:[])].slice(-most);
        if(items.length>most)items.splice(1,items.length-most);
        return {key,items,waiting,updated:Date.now()};
      });
    }).catch(()=>{/* 存不下就只在眼前看，不影响回答 */});
  }
  // 收发那边给每一问的编号：书名、章节、摘录、问法都一样才是同一问。
  const keyOf=async fields=>{
    const text=readingQuestion(Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,plain(value)])));
    return text&&hash(text);
  };
  // 答过的直接拿来用。前面的问法没有，再用后面的旧问法找。
  async function recall(asked){
    if(!scope)return null;
    for(const fields of asked){
      const found=await soon(keyOf(fields).then(key=>key&&use(key)));
      if(found?.text)return {...found,cached:true};
    }
    return null;
  }
  // 这一问已经发出去、还没取回来。接着取不会多问一次。
  const pending=async fields=>{
    try{return !!localStorage.getItem(receiptsOf(scope)+await keyOf(fields));}catch{return false;}
  };
  // 草稿每打一个字就存，不等异步的编号，所以用一个简单的短码认地方。
  const spot=place=>{let n=0;for(let i=0;i<place.length;i++)n=Math.imul(n,31)+place.charCodeAt(i)|0;return drafts+place.length+'.'+(n>>>0).toString(36);};
  const draft={
    read(place){try{const old=JSON.parse(localStorage.getItem(spot(place))||'null');return old?.place===place?old.text:'';}catch{return '';}},
    write(place,text){
      if(!scope)return;
      try{if(text.trim())localStorage.setItem(spot(place),JSON.stringify({place,text,time:Date.now()}));else localStorage.removeItem(spot(place));}
      catch{/* 存不下就只留在眼前 */}
    }
  };
  return {talk,keep,recall,pending,draft};
}
