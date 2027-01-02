// 书房首页与独立书架的纯逻辑与装饰素材（不含硬编码样例书目）。
import {category,seriesOf} from './shelf.mjs';

const seq=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('');
const hills=(y,c,s,h=1)=>`<path d="M0 330${seq(122,j=>'L'+(j*9)+' '+(y+h*(24*Math.sin(s+j/8)+17*Math.cos(j/3.9+s)+7*Math.sin(2*j)+4*Math.sin(j*3.8))))}V330Z" fill="${c}"/>`;
const bird=(x,y,s)=>`<path d="M${x} ${y}q${7*s} 0 ${10*s} ${6*s}q${4*s} -8 ${12*s} -10" stroke="#4b5c54" stroke-width="1.6" fill="none"/>`;

export const heroScenery=`<svg class="scenery" viewBox="0 0 1080 320" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">`+
  `<rect width="1080" height="320" fill="#efeadd"/><circle cx="928" cy="86" r="40" fill="#d68a60"/>`+
  hills(145,'#d6d7c6',3)+hills(181,'#b7c4b6',.4,1.1)+hills(221,'#869f95',2.3,1.26)+
  `<path d="M0 220Q720 206 1080 226V320H0Z" fill="#dce0d3"/>`+
  seq(90,j=>`<path d="M${600+j*91%484} ${225+(j*19)%94}h${5+j*7%62}" stroke="#a3b4ac" stroke-width="1.15" opacity=".6"/>`)+
  `<path d="M1080 147Q1006 182 974 221Q955 237 899 248L1080 253" fill="#5b776d"/>`+
  `<path d="M1080 206Q975 263 943 266L841 276L1080 281" fill="#385b53"/>`+
  seq(22,i=>`<path d="M${991+i*4} ${219-i*1.4}l5 -${19+i%7*5}l6 ${19+i%7*5}Z" fill="#3e5e57"/>`)+
  `<path d="M747 263q40 8 93-3l-14 9h-67Z" fill="#394d44"/>`+
  `<path d="M786 260l2-60 2 60M784 207Q778 235 761 254H784" fill="#927756"/>`+
  `<path d="M792 210L817 254H792" fill="#f8f2de"/>`+
  bird(751,85,1)+bird(722,74,.65)+bird(700,93,.6)+`</svg>`;

export const studioIcons={
  books:'<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3h4v18H3zM10 3h3v18h-3zM15 5l4-1 4 16-4 1zM3 7h4M3 17h4M10 16h3"/></svg>',
  notes:'<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3h14v18H5zM3 7h4M3 12h4M3 17h4M10 8h6M10 12h4"/></svg>',
  cat:'<svg width="34" height="34" viewBox="0 0 48 48" aria-hidden="true"><path d="M6 23Q3 6 9 3L19 10Q24 8 29 10L39 3Q45 5 42 22Q46 37 24 38Q3 37 6 23" fill="#393733"/><path d="M9 14L9 7L15 12M33 12L39 7L39 14" fill="#e8af98"/><path d="M24 13Q28 21 39 21Q42 34 24 35Q7 34 9 21Q19 21 24 13" fill="#fff7e8"/><circle cx="16" cy="23" r="2"/><circle cx="32" cy="23" r="2"/><path d="M21 27q2 3 3 0q2 3 3 0" fill="none" stroke="#5d4433"/><path d="M4 34q14-2 20 3q6-5 20-3v9q-13-2-20 2q-7-4-20-2z" fill="#f9e7c4" stroke="#816751"/><path d="M24 37v8" stroke="#816751"/></svg>',
  settings:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h8m4 0h6M3 12h3m4 0h11M3 18h11m4 0h3M11 4v4m-5 2v4m8 2v4"/></svg>',
  next:'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>',
  right:'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>'
};

/** 书房首页选书：1 本正在读（或最近一本）+ 另最多 5 本最近阅读，绝不把 100+ 本平铺到首页。 */
export function pickHomeBooks(shelf,hasAnchor=()=>false){
  if(!Array.isArray(shelf)||!shelf.length)return {hero:null,recent:[]};
  const hero=shelf.find(b=>b.now?.at&&b.now.progress<100&&(category(b)==='在读'||!b.manual&&hasAnchor(b)))||
    shelf.find(b=>category(b)==='在读')||shelf[0];
  const recent=shelf.filter(b=>b.id!==hero.id).slice(0,5);
  return {hero,recent};
}

export const shelfSortOptions=[
  {id:'recent',label:'最近阅读'},
  {id:'added',label:'最近添加'},
  {id:'progress',label:'阅读进度'},
  {id:'author',label:'按作者'},
  {id:'title',label:'按书名'}
];

/** 独立书架多种排序。 */
export function sortShelfBooks(books,order='recent',addedIndex=new Map()){
  const list=[...books];
  if(order==='added')list.sort((a,b)=>(addedIndex.get(b.id)??0)-(addedIndex.get(a.id)??0)||a.title.localeCompare(b.title,'zh'));
  else if(order==='progress')list.sort((a,b)=>(b.now?.progress||0)-(a.now?.progress||0)||(b.now?.at||0)-(a.now?.at||0)||a.title.localeCompare(b.title,'zh'));
  else if(order==='author')list.sort((a,b)=>(a.author||'').localeCompare(b.author||'','zh')||a.title.localeCompare(b.title,'zh'));
  else if(order==='title')list.sort((a,b)=>a.title.localeCompare(b.title,'zh'));
  else list.sort((a,b)=>(b.now?.at||0)-(a.now?.at||0)||a.title.localeCompare(b.title,'zh'));
  return list;
}

/** 书单视图：保留原有系列整理与来源（云盘、本机、微信读书）。 */
export function buildBooklists(shelf,readSeries=()=>null){
  const lists=[];
  const seriesMap=new Map();
  for(const book of shelf){
    const custom=readSeries(book);
    if(custom&&custom!=='-'){
      if(!seriesMap.has('m:'+custom))seriesMap.set('m:'+custom,{id:'series:'+custom,name:custom,kind:'系列',books:[]});
      seriesMap.get('m:'+custom).books.push(book);
      continue;
    }
    if(custom==='-')continue;
    const auto=seriesOf(book);
    if(auto){
      if(!seriesMap.has('a:'+auto.key))seriesMap.set('a:'+auto.key,{id:'auto:'+auto.key,name:auto.name,kind:'系列',books:[]});
      seriesMap.get('a:'+auto.key).books.push(book);
    }
  }
  for(const row of seriesMap.values())if(row.books.length>=2)lists.push(row);
  const cloud=shelf.filter(b=>b.cloud);
  const local=shelf.filter(b=>b.local&&!b.cloud);
  const weread=shelf.filter(b=>b.read);
  const noted=shelf.filter(b=>(b.read?.marks?.length||0)+(b.read?.thoughts?.length||0)>0);
  if(cloud.length)lists.push({id:'src:cloud',name:'云盘藏书',kind:'来源',books:cloud});
  if(weread.length)lists.push({id:'src:weread',name:'微信读书记录',kind:'来源',books:weread});
  if(local.length)lists.push({id:'src:local',name:'本机导入',kind:'来源',books:local});
  if(noted.length)lists.push({id:'src:noted',name:'有划线与想法',kind:'整理',books:noted});
  return lists;
}
