// 一个书架：云盘里的书、本机导入的书、微信读书读过的书，同一本只出现一次。
// 只有书名和作者都对得上才自动合并；拿不准的留给本人点一下确认。

const brackets=/[（(【\[][^（()）【】\[\]]*[)）】\]]/gu;

export function plain(value){
  return String(value||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu,'');
}
// 书名去掉括号里的版本说明，再比一次，只用来提示「可能是同一本」。
export const stem=title=>plain(String(title||'').normalize('NFKC').replace(brackets,'').split(/[:：]|——/u)[0]);

const edition=/版|修订|未删|足本|全本/u;
const bareName=name=>String(name||'').replace(/\.(?:epub|pdf|txt)$/iu,'').trim();
// 文件名里常见的写法：书名 - 作者、书名 (作者) (来源备注)、《书名》作者。
export function parseName(name){
  let text=String(name||'').replace(/\.(?:epub|txt|pdf|mobi|azw3?|kfx|prc|djvu|cb[zr]|docx?|rtf|zip|rar|7z)$/iu,'').normalize('NFC').trim();
  let author='';
  // 末尾连着两个括号时，前一个是作者，后一个是备注。只有一个括号时多半是版本说明，不动它。
  const noted=/^(.+?)\s*[（(\[【]([^（()）【】\[\]]*)[)）\]】]\s*[（(\[【][^（()）【】\[\]]*[)）\]】]$/u.exec(text);
  const quoted=/^《([^》]+)》\s*(?:[-—_]|作者[:：])?\s*(.*)$/u.exec(text);
  // 「海岛 - 卷03」「海岛 01 - 完全版」后面那截是卷号和版本，不是作者，留在书名里。
  const person=part=>!plain(part)||!!look(part).name;
  if(quoted)[text,author]=person(quoted[2])?[quoted[1],quoted[2]]:[quoted[1]+' '+quoted[2],''];
  else if(noted)[text,author]=person(noted[2])?[noted[1],noted[2]]:[noted[1]+'（'+noted[2]+'）',''];
  else{
    const at=text.search(/\s+[-—–]\s+(?!.*\s[-—–]\s)/u),tail=at>0?text.slice(at).replace(/^\s+[-—–]\s+/u,''):'';
    if(at>0&&person(tail)){author=tail;text=text.slice(0,at);}
  }
  return {title:text.replace(/_+/g,' ').trim()||String(name||''),author:author.replace(/^作者[:：]?/u,'').replace(/\s*[（(][\x20-\x7e]*[)）]\s*$/u,'').trim()};
}
// 「[美] 某某 著」「某某、某某译」这些写法拆成一个个人名再比。
const named=new Map();
function people(author){
  const key=String(author||'');
  if(!named.has(key)){
    if(named.size>3000)named.clear();
    named.set(key,key.normalize('NFKC').replace(/[（(【\[〔][^)）】\]〕]{0,8}[)）】\]〕]/gu,' ')
      .split(/[、,，;；/&]|\s{2,}|\band\b/iu).map(p=>plain(p.replace(/(?:编著|主编|著|译|编|校|注)\s*$/u,''))).filter(Boolean));
  }
  return named.get(key);
}
export function sameAuthor(a,b){
  const left=people(a),right=people(b);
  return left.some(x=>right.some(y=>x===y||Math.min(x.length,y.length)>=2&&(x.includes(y)||y.includes(x))));
}
// —— 版本和卷号 ——
// 漫画常有几种版本，卷号一样，内容和封面不同。词表和东京「书房封面」工具认的一样，完整版算完全版，单行本就是普通版。
const kinds=[['完全版',/完全版|完整版/gu],['爱藏版',/[爱愛]藏版/gu],['文库版',/文[库庫]版/gu],['豪华版',/豪[华華]版/gu],['新装版',/新[装裝]版/gu],
  ['典藏版',/典藏版/gu],['珍藏版',/珍藏版/gu],['彩色版',/彩色版|全彩版/gu]];
const single=/[单單]行本|普通版/gu;
// 普通书的版次：第几版、修订版、插图版这些。扫描版、精校版说的是文件，出版社不是版次。
const aside=/出版|版权|排版|扫描|文字|精校|高清|电子|网络|epub|pdf|txt|mobi|azw|kindle/iu;
const known=/(修订|增订|增补|未删节?|足本|全本)(?:版|本)?$|(插图|图文|纪念|注音|双语|校注|注释|评注|精编)(?:版|本)$/u;
const digits='零一二三四五六七八九',han='[一二三四五六七八九十]{1,3}';
function count(text){
  if(/^\d+$/.test(text))return String(Number(text));
  const [,ten,one]=/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(text)||[];
  return ten!==undefined?String((ten?digits.indexOf(ten):1)*10+(one?digits.indexOf(one):0)):digits.includes(text)?String(digits.indexOf(text)):text;
}
const nth=new RegExp('^(\\d+|'+han+')版$|第(\\d+|'+han+')版$','u');
/** 一小截里写的版次：key 拿来比，word 是原来的字。「潮汐笔记修订版」只取后面的「修订版」。 */
function noteOf(piece){
  if(!piece||aside.test(piece))return null;
  const number=nth.exec(piece),said=known.exec(piece);
  if(number)return {key:count(number[1]||number[2])+'版',word:number[0]};
  if(said)return {key:said[1]||said[2],word:said[0]};
  return piece.length<=4&&/(?:版|译本|注本|评本)$/u.test(piece)?{key:piece,word:piece}:null;
}
const volumes=[/(?:卷|vol\.?)\s*(\d+)|第\s*(\d+)\s*[卷册部集话]/iu,/(?:^|[\s[_-])(\d{1,3})(?=$|[\s([\]_-])/u,
  new RegExp('第\\s*('+han+')\\s*[卷册部集话]|卷\\s*('+han+')(?!\\p{Script=Han})','u'),
  /(?:^|[\s([【_-])([上中下])(?=$|[\s)\]】_-])|(?<![上中下])([上中下])[册卷部](?=$|[\s)\]】_:,-])/u];
const seen=new Map();
/** 一个书名里写了什么：第几卷、哪种版本、去掉这些以后的主名。同一个书名只拆一次。 */
function look(title){
  const key=String(title||'');
  let found=seen.get(key);
  if(found)return found;
  const text=key.normalize('NFKC'),[,first,rest]=/^\s*\[([^\]]*)\]\s*(\[.*)$/su.exec(text)||[];
  // 开头的 [小组名] 不是书名。「[某组][海岛(完全版)]卷01」和「海岛完全版 - 卷01」比的是同一个样子。
  // 剩下的只有卷号，或两边开头的括号里写的不一样时，那就不是组名，「[海岛][01]」和「[山岛][01]」是两本。
  const group=first&&/[^\d卷第册部集话vol]/iu.test(plain(rest))?plain(first):'',body=group?rest:text;
  const kind=new Set(),words=[],notes=new Set();
  let left=body.replace(single,' ');
  const alone=left!==body;
  for(const [name,sign] of kinds)left=left.replace(sign,word=>{kind.add(name);words.push(word);return ' ';});
  left=left.replace(/第\s*(\d+|[一二三四五六七八九十]{1,3})\s*版/gu,(_,n)=>'第'+n+'版');
  let volume='',lead=false;
  for(const sign of volumes){
    const hit=sign.exec(left);
    if(!hit)continue;
    volume=count(hit[1]||hit[2]);
    lead=sign===volumes[1]&&!hit.index;
    left=left.slice(0,hit.index)+' '+left.slice(hit.index+hit[0].length);
    break;
  }
  const pieces=left.toLowerCase().split(/[\p{P}\p{S}\s]+/u).map(piece=>{
    const note=noteOf(piece);
    if(!note)return piece;
    notes.add(note.key);
    words.push(note.word);
    return piece.slice(0,-note.word.length);
  }).filter(Boolean);
  found={text,group,rest:plain(body),all:plain(text),low:text.trim().toLowerCase(),stem:stem(key),pieces,name:pieces.join(''),volume,lead,kinds:[...kind],alone,notes:[...notes],words};
  if(seen.size>6000)seen.clear();
  seen.set(key,found);
  return found;
}
const sameCore=(x,y)=>x.group&&y.group&&x.group!==y.group?x.all===y.all:x.rest===y.rest;
// 书里写的书名常带一长串宣传语。前一段和另一个书名一样、后面隔着标点或空格时，算可能是同一本。
function extended(x,y){
  const [short,long]=x.low.length<=y.low.length?[x.low,y.low]:[y.low,x.low];
  return short.length>1&&long.startsWith(short)&&/^[\p{P}\p{S}\s]/u.test(long.slice(short.length));
}
const alike=(a,b)=>a.length===b.length&&a.every(item=>b.includes(item));
// 文件名和书里写的书名一个沾边的字都没有时，不知道该信谁。文件名里没有汉字的看不出来，不算。
const letters=text=>new Set(text.match(/\p{Script=Han}/gu)||[]);
function strange(file,inner){
  const right=letters(inner.name),pieces=file.pieces.map(letters).filter(set=>set.size);
  return !!right.size&&!!pieces.length&&!pieces.some(set=>[...set].filter(c=>right.has(c)).length*2>=Math.min(set.size,right.size));
}
// 主人自己传进微信读书的书，书名常漏写版本。
const imported=id=>/^CB_/.test(String(id));
/** 一本能读的书的几种写法。文件名写得最细，卷号和版本以它为准；书里写的和它不一样就算说不清（clash）。 */
function about(book){
  const names=[...new Set(book.titles?.length?book.titles:[book.title])].filter(plain);
  const file=look(book.file||names.find(n=>look(n).volume)||names[0]),inside=book.inner??(book.file?book.title:''),inner=look(inside);
  const volume=file.volume||inner.volume,kindsOf=file.kinds.length||file.alone?file:inner,notesOf=file.notes.length?file:inner;
  const clash=!!(file.volume&&inner.volume&&file.volume!==inner.volume||
    // 分卷漫画的文件名没写版本就是单行本，书里却写了完全版，也算说不清。
    inner.kinds.length&&(file.kinds.length||file.alone||volume)&&!alike(file.kinds,inner.kinds)||file.kinds.length&&inner.alone||
    file.notes.length&&inner.notes.length&&!alike(file.notes,inner.notes));
  return {file,inner,clash,volume,volumes:[...new Set([file.volume,inner.volume])].filter(Boolean),author:book.author,titles:names.map(look),
    kinds:kindsOf.kinds,alone:kindsOf.alone,notes:notesOf.notes,strange:[file,look(names[0])].every(one=>strange(one,inner)),
    cuts:[...new Set([book.file,...names])].map(tight).filter(Boolean).map(cut=>({...cut,plain:plain(cut.title)}))};
}
const cutOf=(book,read)=>book.cuts.find(cut=>read.author&&cut.plain===look(read.title).all&&sameAuthor(cut.author,read.author));
// 版本对不对得上：same 一样；near 只有一边写了；apart 说不清，只能问；空串是两个版本。
function editions(book,read){
  const {kinds:left,notes}=book,right=read.kinds,shared=left.filter(k=>right.includes(k)).length;
  if(book.clash){
    const {file,inner}=book,fits=side=>!right.length&&!side.kinds.length||side.kinds.some(k=>right.includes(k));
    return !right.length||fits(file)||fits(inner)?'apart':'';
  }
  if(left.length&&right.length?!shared:left.length?read.alone:right.length&&book.alone)return '';
  const [a,b]=[notes,read.notes].map(list=>list.filter(n=>/^\d+版$/.test(n)));
  if(a.length&&b.length&&!alike(a,b))return '';
  if(notes.length&&read.notes.length&&!alike(notes,read.notes))return 'apart';
  return alike(left,right)&&alike(notes,read.notes)?'same':'near';
}
/**
 * 一本书和一条记录比：same 书名、作者、卷号、版本都对得上；near 只差版本有一边没写；maybe 拿不准；对不上返回 null。
 * ask 是 false 的，看过封面才算数，平时不拿来问。rival 是书名作者对得上、只因文件名和书里写的不一样才没算确定的。
 */
function weigh(book,read){
  const other=look(read.title);
  if(!book.titles.length||!other.all)return null;
  const core=book.titles.some(t=>sameCore(t,other)),cut=cutOf(book,read);
  const name=other.name&&book.volume===other.volume&&book.titles.some(t=>t.name===other.name);
  if(!core&&!cut&&!name&&!book.titles.some(t=>t.stem&&t.stem===other.stem||extended(t,other)))return null;
  const author=sameAuthor(book.author,read.author);
  if(book.author&&read.author&&!author)return null;
  if(other.volume&&book.volumes.length&&!book.volumes.includes(other.volume))return null;
  const edition=editions(book,other);
  if(!edition)return null;
  // 只有一边写了第几卷。书名里本来就带着这个数，或文件名开头的序号，不算。
  const said=(n,text)=>/^\d+$/.test(n)&&new RegExp('(?<!\\d)0*'+n+'(?!\\d)','u').test(text);
  const half=book.volume&&!other.volume?!(book.file.lead&&!book.inner.volume||said(book.volume,other.text)):!book.volume&&other.volume?!book.titles.some(t=>said(other.volume,t.text)):false;
  const how=book.clash||edition==='apart'||half||!author&&!cut?'maybe':core||cut?edition==='same'&&!book.strange?'same':'near':name?'near':'maybe';
  // 分卷的书，两个版本常常都在。文件名写了版本、自己传的那条没写，多半是漏写，要问；别的不问。
  const one=!book.clash&&!!(book.volume||other.volume)&&!book.kinds.length!==!other.kinds.length;
  return {how,ask:!one||imported(read.id)&&!!book.kinds.length,rival:!!(core||cut)&&author&&(book.clash||book.strange)};
}
// 「书名-作者」横线两边没有空格时，光看文件名分不出是作者还是书名的一部分。只有和微信读书的书名、作者都吻合才这样拆。
export function tight(name){
  const found=/^(.+?)[-－—–]([^-－—–]{2,30})$/u.exec(String(name||'').trim());
  return found?{title:found[1].trim(),author:found[2].trim()}:null;
}
// 返回 same（确定）、maybe（要问一下）或空串。作者对不上的一律不算。只看名字；自己传的书还要东京看图核对过才自动合，见 buildShelf。
export function match(book,read){
  const found=weigh(about(book),read);
  return found?.how==='same'?'same':found?.ask?'maybe':'';
}
/** 问「是同一本吗」时附的一句提醒，没有要提醒的返回空串。checked 是东京看图核对的结果。 */
export function askNote(book,read,checked){
  const row=checked?.get(book.id)||{},mine=about(book),other=look(read.title);
  if(row.skip===String(read.id))return '封面看着是另一版';
  if(mine.clash)return '文件名和书里写的不一样，看清是不是同一本';
  if(row.read===String(read.id))return '';
  const left=[...mine.kinds,...mine.notes],right=[...other.kinds,...other.notes];
  if(right.length&&!alike(left,right))return left.length?'两边写的版本不一样，看清是不是同一版':'只有微信读书里写了版本，看清是不是同一版';
  return left.length&&!right.length||imported(read.id)&&!right.length&&!other.alone&&mine.volume?'微信读书里可能漏写了版本，看清是不是同一版':'';
}
// 书里的书名只是在文件名后面加了宣传语时，书架上用短的那个。
// 分卷书的文件名写了第几卷、书里没写时，也用文件名。
const volume=text=>/\d+|[上中下](?:[册卷部]|$)|第[一二三四五六七八九十百]+[册卷部集话話]/u.exec(String(text).normalize('NFKC'))?.[0]||'';
const neat=(inner,file)=>!inner||/^未命名|^unknown$/iu.test(inner)||volume(file)&&!inner.normalize('NFKC').includes(volume(file))?file:extended(look(inner),look(file))&&file.length<inner.length?file:inner;
// 文件名写了是哪一版、书里漏写时，在书名后面补上，不然完全版看着和单行本一样。
function marked(title,file){
  const told=look(title),{kinds,notes,words}=look(file);
  if(kinds.every(k=>told.kinds.includes(k))&&(told.notes.length||!notes.length))return title;
  const more=[...new Set(words)].filter(word=>!title.includes(word));
  return more.length?title+'（'+more.join('，')+'）':title;
}

// 书名后面常跟着一长串宣传语，屏幕上只显示前面的书名。第几卷、上下册、完全版这些分得清版本的话留着。
// 只管显示：匹配、编号、笔记里存的书名和按钮上读出来的书名都用原来的。
const praise=/[89]\.\d分|高分推荐|豆瓣|评分|推荐|力荐|口碑|畅销|热销|热卖|必读|获奖|大奖|得主|原著|同名|附赠|赠送|限量|重磅|销量|万册|万读者|榜首|上榜|年度|评价|盛赞|作序|全新|最新|首次|独家|代表作|神作|力作|作者|读者|感动|入选|茅盾文学奖|诺贝尔/u;
const figure='[\\d〇零一二三四五六七八九十百两]+';
const volumeOnly=new RegExp('^(?:(?:套装|全套|全|共)*第?\\s*'+figure+'(?:\\s*[-—–~～至]\\s*'+figure+')?\\s*[卷册部集辑季话編编篇]|(?:卷|vol\\.?)\\s*'+figure+'|(?:套装|全套|共)*[上中下]{1,3}(?:[卷册部篇集编]|$)|全集|合集|选集)$','iu');
const versionOnly=text=>text.length<=10&&!praise.test(text)&&/(?:版|版本|单行本|全本|足本|译本|注本|评本|绘本|未删节?|精装|平装|修订|增订|套装)$/u.test(text);
const kept=text=>text.split(/[，,、。；;：:·・|｜/！!？?\s]+/u).filter(piece=>volumeOnly.test(piece)||versionOnly(piece));
const open='（(【[〔',shut='）)】]〕';
// 「[组名][书名]卷01」：组名不是书名，书名外面的方括号也不画。整串照放的话，手机上两行只露得出前半截，十几卷长得一样。
// 「[书名][01]」「[书名][完全版]卷01」这种，第二个括号里不是书名，不动。
function unwrapped(whole){
  const [,name,tail]=/^\[[^\[\]]+\]\s*\[([^\[\]]+)\]\s*(.*)$/su.exec(whole)||[];
  if(!name||!/[^\d卷第册部集话vol]/iu.test(plain(name))||versionOnly(name)||volumeOnly.test(name))return whole;
  return (name.trim()+' '+tail.replace(/[\[\]]+/gu,' ')).replace(/\s+/gu,' ').trim();
}
export function shortTitle(title){
  const whole=String(title||'').trim();
  if(!whole)return whole;
  if(/^《[^》]+》$/u.test(whole))return whole.slice(1,-1);
  if(open.includes(whole[0]))return unwrapped(whole);
  let out='',plainText='',done=false;
  const spare=[];
  // 括号外面的字：冒号后面仅去掉宣传语；逗号、空格后面的，是宣传语才不要。
  const flush=()=>{
    let text=plainText;
    plainText='';
    if(done){spare.push(...kept(text));return;}
    const first=out?0:1;
    const colon=/[：:]|——/u.exec(text.slice(first));
    if(colon){
      const at=first+colon.index,tail=text.slice(at+colon[0].length);
      if(praise.test(tail)){spare.push(...kept(tail));text=text.slice(0,at);done=true;}
    }
    for(const gap of text.matchAll(/[\s，,。！!|｜]+/gu)){
      const tail=text.slice(gap.index+gap[0].length);
      if(out+text.slice(0,gap.index)&&praise.test(tail)&&!praise.test(text.slice(0,gap.index))){
        // 紧挨着的下一截不是宣传语，就先留着，从真正的那一截断开。
        if(!praise.test(tail.split(/[\s，,。！!|｜]+/u)[0])&&!/[，,。！!]/u.test(gap[0]))continue;
        spare.push(...kept(tail));
        text=text.slice(0,gap.index);
        done=true;
        break;
      }
    }
    out+=text;
  };
  for(let i=0;i<whole.length;i++){
    if(!open.includes(whole[i])){plainText+=whole[i];continue;}
    let depth=1,end=i+1;
    while(end<whole.length&&depth){if(open.includes(whole[end]))depth++;else if(shut.includes(whole[end]))depth--;end++;}
    const inside=whole.slice(i+1,depth?end:end-1).trim();
    flush();
    // 说清版本的短括号原样留下，长的和夸书的只挑出版本。
    if(!done&&inside.length<=16&&!praise.test(inside)&&!depth)out+=whole.slice(i,end);
    else{
      const parts=kept(inside);
      if(!done&&parts.length)out+='（'+parts.join('，')+'）';
      else spare.push(...parts);
    }
    i=end-1;
  }
  flush();
  out=out.replace(/[\s，,。；;：:、·—–-]+$/u,'');
  // 夹在宣传语里的「完全版」这些也留下。
  const told=look(out+' '+spare.join(' ')).kinds;
  spare.push(...look(whole).words.filter(word=>look(word).kinds.some(k=>!told.includes(k))));
  const extra=[...new Set(spare)].filter(piece=>!out.includes(piece));
  return (out||whole)+(out&&extra.length?'（'+extra.join('，')+'）':'');
}

// 比过的结果记着，同一批微信读书记录里，书名、文件名、作者没变的书不重比。核对结果后到时，只按它重新归一次。
const compared=new WeakMap();
function compare(book,weread){
  if(!compared.has(weread))compared.set(weread,{reads:weread.filter(r=>r?.id&&r.title),rows:new Map()});
  const {reads,rows}=compared.get(weread),key=JSON.stringify([book.file,book.titles,book.inner,book.author]);
  if(!rows.has(key)){
    const mine=about(book),whole=look(book.file||book.title);
    // exact 是和文件名一字不差的。
    rows.set(key,reads.flatMap(r=>{const found=weigh(mine,r);return found?[{...found,id:String(r.id),exact:sameCore(look(r.title),whole)}]:[];}));
  }
  return rows.get(key);
}
// local：本机导入的书。drive：云盘清单。weread：微信读书记录。meta：打开过一次后知道的真实书名作者。
// links：本人确认过的结果，{书编号:微信读书编号或 ''（不是同一本）}。
// checked：东京看图核对过的，Map(书编号→{read 是同一版,skip 是另一版})，没有核对结果就是空的。
export function buildShelf({local=[],drive=[],weread=[],meta={},links={},checked=new Map()}){
  const files=new Map();
  for(const item of drive){
    const known=meta[item.id],guess=parseName(item.name);
    files.set(item.id,{id:item.id,format:item.format,size:item.size,cloud:true,local:false,
      title:marked(neat(known?.title,guess.title),item.name),titles:[guess.title,known?.title].filter(Boolean),inner:known?.title||'',author:known?.author||guess.author,
      file:bareName(item.name)});
  }
  for(const item of local){
    const old=files.get(item.id);
    if(old)Object.assign(old,{local:true,author:old.author||item.author||'',inner:old.inner||item.title||''});
    else{
      const guess=item.name?parseName(item.name):{title:'',author:''};
      files.set(item.id,{id:item.id,format:item.format,cloud:false,local:true,title:guess.title?marked(neat(item.title,guess.title),item.name):item.title,
        titles:[guess.title,item.title].filter(Boolean),inner:guess.title&&item.title||'',author:item.author||guess.author,file:bareName(item.name)});
    }
  }
  // 两个文件里写的书名一样（比如同一卷的两个版本），就都用文件名里的书名；那样还一样，或拆书名时丢了「完全版」，就用完整的文件名。
  const shown=new Map(),short=book=>book.titles?.[0]||book.title;
  const dropped=book=>edition.test(book.file||'')&&!edition.test(short(book));
  for(const book of files.values()){
    const key=plain(book.title.replace(brackets,''))||book.title;
    shown.set(key,[...(shown.get(key)||[]),book]);
  }
  // 书名后面已经补了「完全版」、彼此分得清的，不用换。
  const apart=same=>new Set(same.map(b=>b.title)).size===same.length&&same.some(b=>look(b.title).kinds.length);
  for(const same of shown.values())if(same.length>1&&!apart(same)&&new Set(same.map(b=>b.file||short(b))).size>1){
    const clear=new Set(same.map(short)).size===same.length&&!same.some(dropped);
    for(const book of same)book.title=clear?short(book):book.file||short(book);
  }
  const reads=weread.filter(r=>r?.id&&r.title),byId=new Map(reads.map(r=>[String(r.id),r]));
  // claims：每条记录有哪几本书像是它。target：每本书认的那一条。sure 里的才自动合。
  const claims=new Map(),target=new Map(),sure=new Set(),guesses=new Map(),rivals=new Set();
  const claim=(book,id)=>{target.set(book,id);claims.set(id,(claims.get(id)||0)+1);};
  for(const book of files.values()){
    const chosen=links[book.id];
    if(chosen!==undefined){if(byId.has(chosen)){claim(book,chosen);sure.add(book);}continue;}
    const found=compare(book,weread),{read:proved,skip}=checked.get(book.id)||{};
    const same=found.filter(({how})=>how==='same'),seen=found.find(({how,id})=>how!=='maybe'&&id===proved);
    // 看图核对过是同一版的，一边漏写了版次也算。看着是另一版的绝不合。
    const id=seen?seen.id:same.length===1?same[0].id:'';
    // 自己传进微信读书的，书名靠不住，核对过才合；没核对过的也不去挡核对过的那本。
    // 核对的是甲、名字却更像乙：两样说的不一样，只问。
    if(id&&id!==skip&&(id===proved||!imported(id)&&!byId.has(proved))){claim(book,id);sure.add(book);}
    // 文件名和书里写的不一样、内容却可能就是那一条的，也算争同一条，别让另一个文件悄悄占去。
    const torn=same.length||id?[]:found.filter(({rival,id})=>rival&&id!==skip);
    if(torn.length===1)rivals.add(torn[0].id);
    const all=found.filter(({ask,id})=>ask||id===proved),like=!seen&&byId.has(proved)&&same.length===1?same[0].id:'';
    if(like&&like!==skip)rivals.add(like);          // 还没问清，也别让另一个文件悄悄占去
    const exact=all.filter(({exact,id})=>exact&&id!==skip||id===proved||id===like);
    // 有一字不差的，就只问那一本；核对的和更像的不是同一条，两条都问。看着是另一版的排在后面。
    const maybe=(exact.length?exact:all).map(one=>one.id);
    if(maybe.length)guesses.set(book,maybe.sort((a,b)=>(a===skip)-(b===skip)));
  }
  const shelf=[],used=new Set();
  for(const book of files.values()){
    const id=target.get(book),chosen=links[book.id]!==undefined;
    // 两个文件都像同一本时不替本人选。看图核对过的不受名字对不上的影响。
    const only=claims.get(id)===1&&(!rivals.has(id)||checked.get(book.id)?.read===id);
    if(id&&sure.has(book)&&(chosen||only)){
      const read=byId.get(id),cut=cutOf(about(book),read);
      used.add(id);
      shelf.push({...book,...(cut&&[book.file,book.titles?.[0]].includes(book.title)?{title:cut.title,author:book.author||cut.author}:{}),...(chosen?{chosen}:{}),read});
    }
    else shelf.push({...book,maybe:(guesses.get(book)||[]).map(key=>byId.get(key)).filter(Boolean)});
  }
  for(const read of reads)if(!used.has(String(read.id)))
    shelf.push({id:'weread-'+read.id,title:read.title,author:read.author||'',read,bodyless:true});
  for(const book of shelf)if(book.maybe)book.maybe=book.maybe.filter(r=>!used.has(String(r.id)));
  // 去掉宣传语后两本变得一样，就都照原来的显示。只有划线的和能读的本来就分得清，各比各的。
  const brief=new Map(),key=book=>(book.bodyless?'划线 ':'')+shortTitle(book.title);
  for(const book of shelf)brief.set(key(book),(brief.get(key(book))||new Set()).add(book.title));
  for(const book of shelf)book.short=brief.get(key(book)).size>1?book.title:shortTitle(book.title);
  return shelf;
}
const day=text=>/^\d{4}-\d\d-\d\d$/.test(text||'')?Date.parse(text+'T00:00:00+08:00'):0;
// 站内进度和微信读书进度取后动过的那个，不区分来源。
export function progressOf(book,state){
  const read=book.read;
  const away=read?{progress:read.state==='读完'?100:Math.max(0,Math.min(100,Number(read.progress)||0)),at:day(read.last)}:{progress:0,at:0};
  const here={progress:state?.progress||0,at:state?.updatedAt||0};
  const now=here.progress>0&&(here.at>=away.at||!away.progress)?here:away;
  return {...now,at:Math.max(here.at,away.at)};
}
export const notesOf=book=>(book.read?.marks?.length||0)+(book.read?.thoughts?.length||0);

// 这里只计算陈列顺序，绝不合并文件、笔记或进度。没有确切卷号，宁可让读者自己分组。
export function seriesOf(book){
  const variants=[book.title,...(book.titles||[]),book.file].filter(Boolean);
  const variant=variants.map(look).find(v=>v.name&&v.volume&&!v.lead&&v.volume!=='0');
  if(!variant)return null;
  const {volume,group,kinds,notes}=variant;
  let name=group?variant.text.replace(/^\s*\[[^\]]+\]\s*/u,''):variant.text;
  for(const regex of volumes)if(regex.test(name)){name=name.replace(regex,' ');break;}
  for(const [,pattern] of (kinds.length?seriesKinds:[]))name=name.replace(pattern,'');
  name=name.replace(single,'').replace(/[\[\]【】]/gu,'').replace(/\(\s*\)/gu,'').replace(/^[\s.·_-]+|[\s.·_-]+$/gu,'').trim();
  const label=name+(kinds.length?'（'+kinds.join('·')+'）':'');
  if(!name||/^\d+$/.test(name))return null;
  const rank=Number(volume)||({上:1,中:2,下:3}[volume])||999;
  return {name:label,volume,rank,key:JSON.stringify([variant.name,[...kinds].sort(),[...notes].sort(),group])};
}
const seriesKinds=kinds;
export function category(book){
  return book.manual||(book.now.progress===100?'读完':book.now.progress>0?'在读':'未读');
}
export function shelfRows(books,read){
  const auto=new Map(),buckets=new Map(),info=new Map();
  for(const book of books){
    const data=seriesOf(book),choice=read(book);
    info.set(book,{data,choice});
    if(data&&!choice){
      const group=auto.get(data.key)||[];
      group.push(book);
      auto.set(data.key,group);
    }
  }
  const safe=new Set();
  for(const [key,group] of auto){
    const authors=new Set(group.map(b=>plain(b.author)).filter(Boolean));
    if(authors.size<=1&&new Set(group.map(b=>info.get(b).data.volume)).size===group.length)safe.add(key);
  }
  const rows=[];
  for(const book of books){
    const {data,choice}=info.get(book);
    const key=choice?(choice==='-'?'':'manual:'+choice):data&&safe.has(data.key)?'auto:'+data.key:'';
    if(!key){rows.push({book});continue;}
    if(!buckets.has(key)){
      const row={name:choice||data.name,books:[]};
      buckets.set(key,row);
      rows.push(row);
    }
    buckets.get(key).books.push(book);
  }
  return rows.map(row=>{
    if(row.book)return row;
    if(row.books.length===1)return {book:row.books[0]};
    row.books.sort((a,b)=>(info.get(a).data?.rank??Infinity)-(info.get(b).data?.rank??Infinity)||a.title.localeCompare(b.title,'zh',{numeric:true}));
    return row;
  });
}
