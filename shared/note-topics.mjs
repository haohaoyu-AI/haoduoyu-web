// A small, deterministic fallback. Count distinct notes, never repeated words in one note.
// No model call, raw history or label creation is needed to preview a suggestion.
export const MATERIAL_NAMES=Object.freeze({diary:'日记素材',book:'读书心得',writing:'写作素材',idea:'想法池',todo:'待办'});
const clean=value=>value.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const ignore=new Set(['昨天','今天','明天','晚上','中午','上午','下午','早上','现在','今天晚上','最近','然后','就是','时候','这个','我们','他们','这里','那个','自己','觉得','好像','如果','可以','没有','还是','应该','非常','一个','想要','一些','这样','东西','事情','以后','之前','有点','准备','需要','真的','还有','希望','继续','记录','时间','点钟','一下','工作','生活','想法池','明天上午','想法','每天','周末','计划','因为','已经','出来','一下子','问题','所以','开始','后来','不是','什么','可能','这么','一定','不要','打算','突然','有个','一定要','todo','http','https','www','com']);
const examples=['读书','写作','跑步','游泳','运动','摄影','绘画','钢琴','吉他','备课','学习','上课','英语','旅行','健身','散步','编程','人工智能','机器人','机器学习','大模型','小红书','公众号','家庭','电影','音乐','育儿','选题','剪辑','播客','短视频','园艺','羽毛球','骑行','瑜伽','咖啡','摄影','书法','日语','网球','烘焙'];
const themes=[
 ['读书',/读了|书里|读到|翻开|读书|阅读|书摘|作者写|第[一二三四五六七八九十\d]+[章节回]|《[^》]+》/u],
 ['写作',/写一篇|发文|写稿|改稿|文案|标题|文章|选题|大纲|投稿|脚本|写作|素材/u],
 ['运动',/跑步|运动|散步|骑车|骑行|打球|走了[一二三四五六七八九十\d]+[步公]|游泳|健身|锻炼/u],
 ['学习',/课程|听课|学习|笔记|复习|上课|培训/u],
 ['旅行',/旅行|旅游|景区|机票|旅途|徒步|出游/u],
 ['摄影',/摄影|相机|拍照|镜头|拍摄/u]
];
const canonical=s=>clean(s.split(/[\/／]/u).at(-1));
function terms(text) {
  const all=new Map();
  const take=(value,weight)=>{
    const key=clean(value);
    if(key.length<2||key.length>22||ignore.has(key)||/^[\d_]+$/u.test(key)||!/^[\p{L}\p{N}_-]+$/u.test(key))return;
    if(!all.has(key)||all.get(key).weight<weight)all.set(key,{name:value,key,weight});
  };
  for(const m of text.matchAll(/(?:[#＃]([\p{L}\p{N}_-]{2,22})|《([^》]{2,22})》|[a-zA-Z][a-zA-Z0-9_-]{2,18})/gu))take(m[1]||m[2]||m[0],4);
  for(const word of examples)if(text.includes(word))take(word,3);
  for(const [word,pattern] of themes)if(pattern.test(text))take(word,2);
  // Some Worker runtimes only have the core Intl implementation.
  if(typeof Intl.Segmenter==='function'){
    const parts=new Intl.Segmenter('zh',{granularity:'word'}).segment(text.slice(0,1800));
    for(const {segment,isWordLike} of parts)if(isWordLike&&/^\p{Script=Han}{2,7}$/u.test(segment))take(segment,1);
  }
  return [...all.values()].sort((a,b)=>b.weight-a.weight).slice(0,48);
}
export function recommendTopics(text,labels,current,history) {
  const content=clean(text);
  const labelsInUse=new Set(current.map(clean));
  const matches=labels.filter(l=>l!=='想法池'&&!labelsInUse.has(clean(l))&&canonical(l).length>=2)
    .filter(name=>content.includes(canonical(name))||themes.some(([key,re])=>canonical(name)===key&&re.test(text)))
    .sort((a,b)=>canonical(b).length-canonical(a).length);
  if(matches.length)return matches.slice(0,3).map(name=>({name,fresh:false}));
  const existing=[...labels,...current].map(canonical);
  const other=history.map(clean);
  const tally=terms(text).filter(({key})=>!existing.some(x=>x&&(key.includes(x)||x.includes(key))))
    .map(t=>({...t,count:1+other.filter(o=>o.includes(t.key)).length}))
    .filter(t=>t.count>=3).sort((a,b)=>b.weight-a.weight||b.count-a.count||b.name.length-a.name.length);
  const first=tally[0];
  return first?[{name:first.name,fresh:true,count:first.count}]:[];
}
