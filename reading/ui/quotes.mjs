// 每日金句：东京程序放在云盘 quotes.json 里的句子，网站每天自己换一句。格式见 README「每日金句」。
// 看过哪些只记在这台设备上。不问 AI，不读写数据库。
const kind='haoduoyu-reading-quotes',key=/^[\w-]{1,80}$/,quoteId=/^[0-9a-f]{16}$/,localId=/^local-[0-9a-f]{64}$/;
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const line=(value,most)=>typeof value==='string'&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)&&value.trim().length<=most?value.trim():'';
const most=5000;
/** 收下 quotes.json。整份认不出时返回 null，坏的一条只跳过那一条。 */
export function readQuotes(value){
  const {kind:name,version,books,quotes}=plain(value);
  if(name!==kind||version!==1||!Array.isArray(quotes))return null;
  const known=new Map(),out=[],taken=new Set();
  for(const [id,row] of Object.entries(plain(books))){
    const {title,author,read,local,cover}=plain(row),name=line(title,200);
    const from=['string','number'].includes(typeof read)&&key.test(read)?String(read):'',file=localId.test(local)?local:'';
    if(key.test(id)&&name&&(from||file))known.set(id,{title:name,author:line(author,200),read:from,local:file,cover:line(cover,220)});
  }
  for(const row of quotes.slice(0,most)){
    const {id,book,text,count,from}=plain(row),words=line(text,240),size=Array.from(words).length;
    if(typeof id!=='string'||!quoteId.test(id)||taken.has(id)||!known.has(book)||size<6||size>120)continue;
    const hot=from==='weread'&&Number.isSafeInteger(count)&&count>0;
    if(!hot&&from!=='tutor')continue;
    taken.add(id);
    out.push({id,book,text:words,count:hot?count:0});
  }
  return {books:known,quotes:out};
}
// 每一轮换一个次序。同一轮里各台设备的次序一样，所以同一天多半是同一句。
function rank(id,round){
  let n=2166136261^round;
  for(const c of id)n=Math.imul(n^c.charCodeAt(0),16777619);
  n^=n>>>15;n=Math.imul(n,2246822507);n^=n>>>13;
  return n>>>0;
}
/**
 * 今天该看哪一句。同一天不变，换一天或点了「换一句」（next）才往后走。全部看过一遍才从头再来。
 * 返回 {quote,state}；state 原样存下，下次带来。
 */
export function deal(quotes,state,day,next=false){
  const old=plain(state),now=quotes.find(q=>q.id===old.id);
  if(!quotes.length)return {quote:null,state:old};
  if(now&&old.day===day&&!next)return {quote:now,state:old};
  let round=Number.isSafeInteger(old.round)?old.round:0,seen=new Set(Array.isArray(old.seen)?old.seen:[]);
  let rest=quotes.filter(q=>!seen.has(q.id));
  if(!rest.length){
    round++;
    seen=new Set();
    // 新一轮的头一句别和刚看的一样。
    rest=quotes.length>1?quotes.filter(q=>q.id!==old.id):quotes;
  }
  const order=rest.map(q=>[rank(q.id,round),q]).sort((a,b)=>a[0]-b[0]||(a[1].id<b[1].id?-1:1)).map(([,q])=>q);
  // 尽量不连着两句出自同一本。
  const quote=now&&order.find(q=>q.book!==now.book)||order[0];
  const alive=new Set(quotes.map(q=>q.id));
  return {quote,state:{day,id:quote.id,round,seen:[...seen].filter(id=>alive.has(id)).concat(quote.id)}};
}
/** 13 万人、1.2 万人、860 人。 */
export function people(count){
  if(count<10000)return count+' 人';
  const wan=count/10000;
  return (wan<10?Math.floor(wan*10)/10:Math.floor(wan))+' 万人';
}
