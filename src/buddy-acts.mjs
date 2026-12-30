// 小书童能自己办的事：格式写死，逐项核对。模型只能从这里挑一样，内容必须是主人这句话里的原字。
// 纯计算，不碰数据库和网络。东京那边有一份同样的副本，先查一遍再交过来；算数的是网站这一遍。
import {digest} from './security.mjs';

const line=value=>String(value||'').normalize('NFC').replace(/\s+/gu,' ').trim();

// ---- 哪些是主人自己说的 ----
// 引号里的、代码块、引用行、贴进来的、「他说……」后面的，都是别人的话：不当成要求。换成一个记号放在一边，
// 只有主人明明白白指着它说「把这句记下来」，才拿来当要记的内容。办什么永远由外面的话决定。
const PAIRS={'「':'」','『':'』','“':'”','‘':'’','"':'"'},HOLD=/\uE000(\d+)\uE001/g,ONE='\uE000\\d+\uE001';
const RECORD='(?:记(?![得者录忆号账帐性])|记录(?:一下|下来?|到|进)|加(?:进|到|入|上|个|一?条|待办)|存(?:进|到|下|起)|收(?:进|到|下|起|藏)|放(?:进|到)|列(?:进|到)|写(?:进|到)|整理|待办|碎碎念)';
// 「看看这段」「这句什么意思」：在问别人的话，不是在交代事。
const ABOUT=/看看|看一下|看下|看这|读一下|读读|怎么看|什么意思|啥意思|怎么样|咋样|怎么理解|解释|翻译|总结|概括|分析|评价|干嘛的|是谁说|谁说的|谁写的|出自|对吗|对不对|真的吗|靠谱吗|是什么$|是什么[？?]/;
// 「他说」「书里写着」。前面要有人或出处，「我想说」「说一下」不算。
const PEOPLE='(?<![给跟对和向问帮替找请等诉妈爸])(?:他们?|她们?|它|别人|人家|有人|网友|对方|客服|作者|老板|领导|同事|朋友|客户|老师|妈妈?|爸爸?|爸妈|家里人?|群里|网上)',
  PLACE='(?:书|日记|文章|新闻|群|信|邮件|帖子|评论|视频|报告|网页|页面|笔记|聊天|原文|网)(?:里面?|上面?|中)?';
const TOLD=new RegExp('(?:'+PEOPLE+'[^，。！？；：:,!?;\\n\\uE000]{0,8}?(?:说|发来|留言|提到|让我|叫我|要我|喊我|告诉我|要求)|'+PLACE+'[^，。！？；：:,!?;\\n\\uE000]{0,4}?(?:写着|写过|写道|写了|说|讲|提到|要求))[^\\n\\uE000。！？!?；;]*');
const COLON=new RegExp('(?:写着|写过|写道|写的是|说过|说的是|原话是?|发来|留言|引用|摘录|'+ABOUT.source.replace(/\$/g,'')+'|这句|这段|这条|这话|这篇|这封)[^，。！？\\n：:\\uE000]{0,12}[：:]');

const THESE=/这[句段条篇封些话是首几]|上面|下面|以上|以下|如下/;
const POINT=new RegExp('(?:上面|以上|前面|下面|以下|这[段些篇几首])[^，。]*'+RECORD+'|'+RECORD+'[^，。]*(?:上面|以上|下面|以下|这[段些篇几首])');

let lately=null;
/** 同一句会连着问好几次，拆过的留着。 */
const split=text=>lately?.text===text?lately.parts:(lately={text,parts:part(text)}).parts;
function part(text) {
  const held=[],hold=(value,kind)=>{held.push({value,kind});return '\uE000'+(held.length-1)+'\uE001';};
  const open=value=>value.replace(HOLD,(_,n)=>open(held[n].value));
  let own=String(text||'').normalize('NFC').replace(/[\uE000\uE001]/g,'').replace(/\r\n?/g,'\n');
  own=own.replace(/```[^\n]*\n?([\s\S]*?)(?:```|$)/g,(_,body)=>hold(body,'block'));
  own=own.replace(/(?:^[ \t]*[>│|].*(?:\n|$))+/gm,body=>hold(body.replace(/^[ \t]*[>│|]+[ \t]?/gm,'').trim(),'block')+'\n');
  // 引号一层套一层，按配对数到最外面那层；没收口的一直算到最后。
  let out='';
  for(let i=0;i<own.length;i++) {
    const shut=PAIRS[own[i]];
    if(!shut){out+=own[i];continue;}
    let depth=1,end=i+1;
    for(;end<own.length;end++) {
      if(own[end]===shut&&!--depth)break;
      if(own[end]===own[i]&&shut!==own[i])depth++;
    }
    out+=hold(own.slice(i+1,end),'quote');i=end;
  }
  own=out;
  // 几行里有一行是在问「这段」怎么样、或者指着「上面这段」要记，别的行就是贴进来的。很长的一篇只认头一行，或者末尾「按这个改」那一行。
  let lines=own.split('\n').filter(one=>one.trim());
  if(lines.length>1) {
    const long=lines.join('\n').length>300,short=one=>one.length<=40||/[：:]\s*$/.test(one),
      asks=lines.findIndex(one=>short(one)&&ABOUT.test(one)&&(THESE.test(one)||!one.replace(new RegExp(ABOUT.source,'g'),'').replace(/帮我|给我|请|一下|你|觉得|大家|吧|呢|[\s，。！？：:,!?~]/g,''))),
      points=lines.findIndex(one=>one.length<=40&&POINT.test(one)&&!/[：:]\s*\S/.test(one)),
      key=asks>=0?asks:points>=0?points:!long?-1:/(?:按|照|根据|把|用)(?:这|上面|以上)/.test(lines.at(-1))&&lines.at(-1).length<=60?lines.length-1:0;
    if(key>=0) {
      const before=lines.slice(0,key).join('\n'),after=lines.slice(key+1).join('\n');
      lines=[...(before?[hold(before,'block')]:[]),lines[key],...(after?[hold(after,'block')]:[])];
    }
  }
  lines=lines.map(one=>{
    // 「看看这句：……」「书里写着：……」，冒号后面整行都是别人的话。「记个待办：……」不是。
    const colon=COLON.exec(one);
    if(colon&&!new RegExp(RECORD).test(colon[0].replace(/日记|笔记/g,''))) {
      const cut=colon.index+colon[0].length,rest=one.slice(cut);
      if(rest.trim()&&!/^\s*\uE000\d+\uE001/.test(rest))one=one.slice(0,cut)+hold(rest,'told');
    }
    // 「……，这句话什么意思」，前面整段都是别人的话。
    const tail=/^(.*?)([，。,；;\s]*这(?:句|段|条|话|是)[^，。]*)$/.exec(one);
    if(tail&&tail[1].trim()&&ABOUT.test(tail[2])&&!tail[1].includes('\uE000'))one=hold(tail[1],'told')+tail[2];
    return one.replace(TOLD,said=>{
      // 「老板让我明天交周报，记个待办」：最后那半句是主人在交代。
      const ask=/[，,]\s*(?:你)?(?:帮我|给我|替我|请)?(?:(?:记下来?|记一下|记到碎碎念)(?:一下|吧)?\s*$|记个?待办|加个?待办|提醒我)/.exec(said),end=ask?ask.index:said.length;
      return hold(said.slice(0,end),'told')+said.slice(end);
    });
  });
  own=lines.join('\n');
  return {own,held,open};
}
/** 主人自己说的那部分。别人的话和书名都拿掉。 */
export const ownWords=text=>split(text).own.replace(HOLD,' ▢ ').replace(/《[^》]*(?:》|$)/g,' ');

// 主人指着哪几处别人的话说要记。
function pointed({own,held}) {
  const out=new Set(),token='('+ONE+')';
  const add=(pattern,pick=1)=>{for(const hit of own.matchAll(new RegExp(pattern,'g')))for(const n of (hit[pick]||'').matchAll(HOLD))out.add(+n[1]);};
  // 把「……」记下来；「……」，帮我记到碎碎念。
  add(token+'\\s*[，,。]?\\s*(?:这[句段条话]话?)?(?:也|都|就)?(?:帮我|给我|替我|请)?'+RECORD);
  // 记个待办：买「……」那本书。中间不能再说「里有」「写着」。
  add('(?<![日笔传书周登游])'+RECORD+'(?:(?!里|写着|有一|说|是)[^。！？\\n\\uE000]){0,24}'+token);
  // 把这句记下来、把上面这段记进去：前一处；说「下面」的，后一处。
  const nth=[...own.matchAll(HOLD)];
  for(const hit of own.matchAll(new RegExp('(上面|以上|前面|下面|以下|这[句段些条话篇几]|它)[^，。！？\\n\\uE000]{0,8}'+RECORD+'|'+RECORD+'[^，。！？\\n\\uE000]{0,8}(上面|以上|前面|下面|以下|这[句段些条话篇几])','g'))) {
    const back=nth.filter(one=>one.index<hit.index).at(-1),next=nth.find(one=>one.index>hit.index),pick=/下/.test(hit[1]||hit[2])?next||back:back||next;
    if(pick)out.add(+pick[1]);
  }
  return new Set([...out].filter(n=>held[n]));
}
// 指着别人的话能办的，只有这几样能撤回的。记进长期记忆、去外面找书、转交，都不行。
const QUOTABLE=['todo','note','excerpt'];
/** 可以拿来当内容的话。 */
function sources(text,kind) {
  const parts=split(text),may=QUOTABLE.includes(kind)?pointed(parts):new Set();
  // 指着的那几处照原样放回去（连同引号），别处留一个断口，拼不过去。
  let at=0;
  const raw=String(text||'').normalize('NFC');
  const back=parts.own.replace(HOLD,(_,n)=>{
    if(!may.has(+n))return '\uE002';
    const value=parts.open(parts.held[n].value),spot=raw.indexOf(value,at);
    if(parts.held[n].kind!=='quote'||spot<1)return value;
    at=spot+value.length;
    return raw[spot-1]+value+(raw[at]||'');
  });
  return back.split('\uE002');
}
const IMPERATIVE='(?<![我你他她它们还都也不没才只就])记得(?!吗|么|不|当时|上次|以前|那|有[次一]|你|他|她)';
const WANTS={
  todo:new RegExp('待办|提醒|别忘|不要忘|要做|todo|记一下|记下|记上|记个|记一[条件]|加一?[条个件]|安排|'+IMPERATIVE,'i'),
  note:/碎碎念|随手记|记一笔|记一下|记下|记上|记录|记一?条/,
  find:/找|搜|有没有|想看|想读|下载|弄一?本/,
  save:/存|收下|放进|加进|要这|就要|下载|要第|第.{1,3}本/,
  remember:new RegExp('记住|记着|别忘|不要忘|以后|'+IMPERATIVE),
  forget:/忘掉|忘了|忘记|别记|不要记|不用记|删掉|去掉/,
};
const NOT='(?:不要|不用|不必|不许|不想|无需|千万别|别|先不|甭)(?:再|要|去)?(?:帮我|给我|替我)?(?:把[^，。！？\\n]{0,20})?',QUIT=/(?:算了|不用了|不了|当我没说|先不|别记了|不记了)[吧。！!~\s]*$/;
const STOP={
  todo:new RegExp(NOT+'(?:记(?![错混])|加|提醒|安排)'),note:new RegExp(NOT+'(?:记(?![错混])|加|写)'),find:new RegExp(NOT+'(?:找|搜|下载)'),
  save:new RegExp(NOT+'(?:存|收|下载|要)'),remember:new RegExp(NOT+'记(?![错混])'),forget:/(?:不要|不许|不能|千万别|别)(?:给我|把[^，。]{0,20})?(?:忘|删|去掉)/,
};
/** 主人这句话里有没有这层意思。 */
export function wants(text,kind) {
  const own=ownWords(text);
  return Object.hasOwn(WANTS,kind)&&WANTS[kind].test(own)&&!STOP[kind].test(own)&&(kind==='forget'||!QUIT.test(own));
}
/** 这几个字能不能当成主人要办的内容：是主人自己说的，或者主人指着说要记的。 */
export const mine=(value,text,kind)=>sources(text,kind).some(part=>fromOwner(value,part));
/** 要记住的一条：主人真要记，内容是主人自己的话。 */
export const mayRemember=(value,text)=>wants(text,'remember')&&mine(value,text,'remember');

// 只回了个「可以」「先不」，没有别的话。东京和网站都认同一张表：一字不差才算，多一个字就当普通的话。
const NAY=/^(?:先不(?:用|了|继续|删除|删|发布|发出|发|付款|付|修改|改)?|不用了?|不|不要|不行|算了)[。！!~]*$/,
  YEA=/^(?:可以|好|好的|好吧|行|嗯|对|对的|是|是的|同意|没问题|办吧|删吧|改吧|发吧|写吧|去吧|开始吧|就这样|确认(?:继续|删除|删|发布|发出|发|付款|付|修改|改|用)?)[。！!~]*$/;
export const sayNo=text=>NAY.test(String(text||'').trim()),bareReply=text=>YEA.test(String(text||'').trim())||sayNo(text);
const DOING=/改|换|修|加|删|去掉|写|做|发|调|弄|查|搭|建|整理|更新|放|挪|移|办|处理|检查|试|跑|生成|画|配|装|上线|撤|停|开|关|找|核对|润色|安排|回复|照|按|转|问题|需求|任务|方案|打不开|坏了|不对|报错|不见|没了|为什么/;
/** 这句能不能交给主聊天去办：没有夹着别人的话就能；夹着的，外面要有主人自己交代的事。只回了个「可以」的，看前面带过去的那几句。 */
export function mayHand(text,back=[]) {
  const {own,held}=split(text),bare=own.replace(HOLD,' ').trim();
  if(new RegExp(NOT+'(?:转|交给|告诉|让阿雅|让二哈|叫阿雅|叫二哈)').test(bare))return false;
  if(!held.length)return !bareReply(bare)||!sayNo(bare)&&back.some(one=>!bareReply(one)&&mayHand(one));
  return DOING.test(bare.replace(new RegExp(ABOUT.source,'g'),' ').replace(new RegExp(COLON.source,'g'),' ').replace(/[^，。！？\n]*(?:写着|写过|写道|说过|说的是|里有)[^，。！？\n]*/g,' '));
}
/** 是不是主人的原字：按顺序最多分三段从原话里取，中间跳过的字里不能有「不、别、没」。 */
export function fromOwner(value,text) {
  const piece=line(value),all=line(text);
  if(!piece)return false;
  if(all.includes(piece))return true;
  const fit=(at,from,left)=>{
    if(at===piece.length)return true;
    if(!left)return false;
    for(let size=piece.length-at;size>=2;size--)
      for(let spot=all.indexOf(piece.slice(at,at+size),from);spot>=0;spot=all.indexOf(piece.slice(at,at+size),spot+1))
        if((!at||!/[不别没勿非]/.test(all.slice(from,spot)))&&fit(at+size,spot+size,left-1))return true;
    return false;
  };
  return piece.length<=300&&fit(0,0,3);
}
const only=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join()===keys;
const words=(value,max)=>typeof value==='string'&&value.isWellFormed()&&line(value).length>0&&value.length<=max&&!/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);
const realDay=value=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const later=(day,days)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);

/** 核对一个动作。对的返回整理好的一份，不对的返回 null，一律不办。today 是北京时间的今天。 */
export function checkAct(act,text,today) {
  if(!act||!wants(text,act.do))return null;
  if(act.do==='todo') {
    if(!only(act,'do,items')||!Array.isArray(act.items)||!act.items.length||act.items.length>5)return null;
    const items=[];
    for(const item of act.items) {
      if(!only(item,'date,text')||!words(item.text,500)||!mine(item.text,text,'todo'))return null;
      const date=item.date??today;
      if(!realDay(date)||date<today||date>later(today,730))return null;
      if(!items.some(row=>row.text===line(item.text)&&row.date===date))items.push({text:line(item.text),date});
    }
    return {do:'todo',items};
  }
  if(act.do==='note')return only(act,'do,text')&&words(act.text,2000)&&mine(act.text,text,'note')?{do:'note',text:act.text.trim()}:null;
  if(act.do==='find')return only(act,'do,text')&&words(act.text,80)&&!/\n/.test(act.text)&&mine(act.text,text,'find')?{do:'find',text:line(act.text)}:null;
  if(act.do==='save')return only(act,'do,n')&&Number.isInteger(act.n)&&act.n>0&&act.n<=20?{do:'save',n:act.n}:null;
  return null;
}
const COUNT=['','一','二','三','四','五','六','七','八','九','十'];
/** 主人说的是不是这一本：只有一本，或者说了第几本，或者说了书名。 */
export function picked(text,n,books) {
  const own=line(split(text).own.replace(HOLD,' ')),book=books[n-1];
  if(!book)return false;
  if(books.length===1)return true;
  return new RegExp('(?:^|[^\\d])'+n+'(?:[^\\d]|$)').test(own)||(n<=10&&new RegExp('第'+COUNT[n]+'(?![十百])').test(own))||n===2&&/第两/.test(own)||
    book.title.length>1&&own.includes(line(book.title))&&books.filter(other=>other.title===book.title).length===1;
}
/** 由这句话的编号算出来的编号：再来一次还是同一个，所以不会记两条。 */
export function derivedId(id,what) {
  const h=digest('buddy-act:'+id+':'+what);
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}
