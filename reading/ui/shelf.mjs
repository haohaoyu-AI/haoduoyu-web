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
  if(quoted){text=quoted[1];author=quoted[2];}
  else if(noted){text=noted[1];author=noted[2];}
  else{
    const at=text.search(/\s+[-—–]\s+(?!.*\s[-—–]\s)/u);
    if(at>0){author=text.slice(at).replace(/^\s+[-—–]\s+/u,'');text=text.slice(0,at);}
  }
  return {title:text.replace(/_+/g,' ').trim()||String(name||''),author:author.replace(/^作者[:：]?/u,'').replace(/\s*[（(][\x20-\x7e]*[)）]\s*$/u,'').trim()};
}
// 「[美] 某某 著」「某某、某某译」这些写法拆成一个个人名再比。
const people=author=>String(author||'').normalize('NFKC').replace(/[（(【\[〔][^)）】\]〕]{0,8}[)）】\]〕]/gu,' ')
  .split(/[、,，;；/&]|\s{2,}|\band\b/iu).map(p=>plain(p.replace(/(?:编著|主编|著|译|编|校|注)\s*$/u,''))).filter(Boolean);
export function sameAuthor(a,b){
  const left=people(a),right=people(b);
  return left.some(x=>right.some(y=>x===y||Math.min(x.length,y.length)>=2&&(x.includes(y)||y.includes(x))));
}
// 书里写的书名常带一长串宣传语。前一段和另一个书名一样、后面隔着标点或空格时，算可能是同一本。
function extended(a,b){
  const [short,long]=[a,b].map(t=>String(t||'').normalize('NFKC').trim().toLowerCase()).sort((x,y)=>x.length-y.length);
  return short.length>1&&long.startsWith(short)&&/^[\p{P}\p{S}\s]/u.test(long.slice(short.length));
}
// 开头的 [小组名] 不是书名。「[某组][海岛(完全版)]卷01」和「海岛完全版 - 卷01」比的是同一个样子。
// 剩下的只有卷号，或两边开头的括号里写的不一样时，那就不是组名，「[海岛][01]」和「[山岛][01]」是两本。
const parts=title=>{const text=String(title||'').normalize('NFKC'),[,group,rest]=/^\s*\[([^\]]*)\]\s*(\[.*)$/su.exec(text)||[];
  return group&&/[^\d卷第册部集话vol]/iu.test(plain(rest))?{group:plain(group),rest:plain(rest),all:plain(text)}:{group:'',rest:plain(text),all:plain(text)};};
const sameCore=(a,b)=>{const [x,y]=[parts(a),parts(b)];return x.group&&y.group&&x.group!==y.group?x.all===y.all:x.rest===y.rest;};
// 分卷书：两边都写了第几卷就得一样，是不是完全版也得一样。单行本 01 和完全版 01 是两本。
const number=title=>{
  const text=String(title||'').normalize('NFKC'),found=/(?:卷|vol\.?)\s*(\d+)|第\s*(\d+)\s*[卷册部集话]/iu.exec(text)||/(?:^|[\s_-])(\d{1,3})(?=$|[\s([_-])/u.exec(text);
  return found?String(Number(found[1]||found[2])):'';
};
const complete=title=>/完全版|完整版/u.test(String(title||'').normalize('NFKC'));
const otherVolume=(a,b)=>{const [x,y]=[number(a),number(b)];return !!(x&&y&&x!==y||(x||y)&&complete(a)!==complete(b));};
// 「书名-作者」横线两边没有空格时，光看文件名分不出是作者还是书名的一部分。只有和微信读书的书名、作者都吻合才这样拆。
export function tight(name){
  const found=/^(.+?)[-－—–]([^-－—–]{2,30})$/u.exec(String(name||'').trim());
  return found?{title:found[1].trim(),author:found[2].trim()}:null;
}
const split=(book,read)=>[...new Set([book.file,...(book.titles||[]),book.title])].map(tight)
  .find(cut=>cut&&read.author&&plain(cut.title)===plain(read.title)&&sameAuthor(cut.author,read.author));
// 返回 same（确定）、maybe（要问一下）或空串。作者对不上的一律不算。
// 文件名和书里写的书名可能不同，任何一个对上都行。
export function match(book,read){
  const titles=[...new Set([book.title,...(book.titles||[])])].filter(plain);
  if(!titles.length||!plain(read.title))return '';
  const author=sameAuthor(book.author,read.author);
  if(book.author&&read.author&&!author)return '';
  // 文件名写得最细，分卷和版本以它为准；书里写的常常漏掉。
  const named=book.file||titles.find(number)||titles[0];
  if(otherVolume(named,read.title))return '';
  if(author&&titles.some(t=>sameCore(t,read.title))||split(book,read))return 'same';
  return titles.some(t=>sameCore(t,read.title)||stem(t)&&stem(t)===stem(read.title)||extended(t,read.title))?'maybe':'';
}
// 书里的书名只是在文件名后面加了宣传语时，书架上用短的那个。
// 分卷书的文件名写了第几卷、书里没写时，也用文件名。
const volume=text=>/\d+|[上中下](?:[册卷部]|$)|第[一二三四五六七八九十百]+[册卷部集话話]/u.exec(String(text).normalize('NFKC'))?.[0]||'';
const neat=(inner,file)=>!inner||/^未命名|^unknown$/iu.test(inner)||volume(file)&&!inner.normalize('NFKC').includes(volume(file))?file:extended(inner,file)&&file.length<inner.length?file:inner;

// 书名后面常跟着一长串宣传语，屏幕上只显示前面的书名。第几卷、上下册、完全版这些分得清版本的话留着。
// 只管显示：匹配、编号、笔记里存的书名和按钮上读出来的书名都用原来的。
const praise=/豆瓣|评分|推荐|力荐|口碑|畅销|热销|热卖|必读|获奖|大奖|得主|原著|同名|附赠|赠送|限量|重磅|销量|万册|万读者|榜首|上榜|年度|评价|盛赞|作序|全新|最新|首次|独家|代表作|神作|力作|作者|读者|感动|入选|茅盾文学奖|诺贝尔/u;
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
  if(open.includes(whole[0]))return unwrapped(whole);
  let out='',plainText='',done=false;
  const spare=[];
  // 括号外面的字：冒号后面太长或是宣传语的不要；逗号、空格后面的，是宣传语才不要。
  const flush=()=>{
    let text=plainText;
    plainText='';
    if(done){spare.push(...kept(text));return;}
    const first=out?0:1;
    const colon=/[：:]|——/u.exec(text.slice(first));
    if(colon){
      const at=first+colon.index,tail=text.slice(at+colon[0].length);
      if(tail.trim().length>14||praise.test(tail)){spare.push(...kept(tail));text=text.slice(0,at);done=true;}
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
  const extra=[...new Set(spare)].filter(piece=>!out.includes(piece));
  return (out||whole)+(out&&extra.length?'（'+extra.join('，')+'）':'');
}

// local：本机导入的书。drive：云盘清单。weread：微信读书记录。meta：打开过一次后知道的真实书名作者。
// links：本人确认过的结果，{书编号:微信读书编号或 ''（不是同一本）}。
export function buildShelf({local=[],drive=[],weread=[],meta={},links={}}){
  const files=new Map();
  for(const item of drive){
    const known=meta[item.id],guess=parseName(item.name);
    files.set(item.id,{id:item.id,format:item.format,size:item.size,cloud:true,local:false,
      title:neat(known?.title,guess.title),titles:[guess.title,known?.title].filter(Boolean),author:known?.author||guess.author,
      file:bareName(item.name)});
  }
  for(const item of local){
    const old=files.get(item.id);
    if(old)Object.assign(old,{local:true,author:old.author||item.author||''});
    else{
      const guess=item.name?parseName(item.name):{title:'',author:''};
      files.set(item.id,{id:item.id,format:item.format,cloud:false,local:true,title:guess.title?neat(item.title,guess.title):item.title,
        titles:[guess.title,item.title].filter(Boolean),author:item.author||guess.author,file:bareName(item.name)});
    }
  }
  // 两个文件里写的书名一样（比如同一卷的两个版本），就都用文件名里的书名；那样还一样，或拆书名时丢了「完全版」，就用完整的文件名。
  const shown=new Map(),short=book=>book.titles?.[0]||book.title;
  const dropped=book=>edition.test(book.file||'')&&!edition.test(short(book));
  for(const book of files.values()){
    const key=plain(book.title.replace(brackets,''))||book.title;
    shown.set(key,[...(shown.get(key)||[]),book]);
  }
  for(const same of shown.values())if(same.length>1&&new Set(same.map(b=>b.file||short(b))).size>1){
    const clear=new Set(same.map(short)).size===same.length&&!same.some(dropped);
    for(const book of same)book.title=clear?short(book):book.file||short(book);
  }
  const reads=weread.filter(r=>r?.id&&r.title),byId=new Map(reads.map(r=>[String(r.id),r]));
  const claims=new Map(),guesses=new Map();
  const claim=(book,id)=>claims.set(id,[...(claims.get(id)||[]),book]);
  for(const book of files.values()){
    const chosen=links[book.id];
    if(chosen!==undefined){if(byId.has(chosen))claim(book,chosen);continue;}
    const found=reads.map(r=>[match(book,r),String(r.id)]);
    const same=found.filter(([how])=>how==='same');
    if(same.length===1)claim(book,same[0][1]);
    else{
      const all=found.filter(([how])=>how),exact=all.filter(([,id])=>sameCore(byId.get(id).title,book.file||book.title));
      // 有一字不差的，就只问那一本。
      const maybe=exact.length?exact:all;
      if(maybe.length)guesses.set(book.id,maybe.map(([,id])=>id));
    }
  }
  const shelf=[],used=new Set();
  for(const book of files.values()){
    const id=[...claims].find(([,books])=>books.includes(book))?.[0];
    const chosen=links[book.id]!==undefined;
    // 两个文件都像同一本时不替本人选。
    if(id&&(chosen||claims.get(id).length===1)){
      const read=byId.get(id),cut=split(book,read);
      used.add(id);
      shelf.push({...book,...(cut&&[book.file,book.titles?.[0]].includes(book.title)?{title:cut.title,author:book.author||cut.author}:{}),read});
    }
    else{
      const maybe=id?[id]:guesses.get(book.id)||[];
      shelf.push({...book,maybe:maybe.map(key=>byId.get(key)).filter(Boolean)});
    }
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
