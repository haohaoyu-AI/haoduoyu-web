// 阅读页的样子：纸张、字体、字号、行距。只记本人选过的，没选过的跟着默认走，以后换默认也不用再搬一次。
// 「自动」不记：平时白底黑字，工作台用夜航皮肤时换成夜间。
export const themes=[[undefined,'自动'],['white','白'],['paper','暖白'],['sage','浅绿'],['night','夜间']];
export const fonts=[['system','系统'],['sans','黑体'],['serif','宋体']];
export const lines=[[1.6,'紧凑'],[1.95,'标准'],[2.35,'宽松']];
const sizes=[16,18,20,24,28];
export const usual=(phone,dark=false)=>({theme:dark?'night':'white',font:'sans',size:phone?19:21,line:1.95});
// 上一版的默认。它自己存过一次就会把这三个值写进去，所以碰到这三个值不当成本人选的。
const before={theme:'paper',size:20,line:1.95};
const valid={
  theme:v=>v!==undefined&&themes.some(([k])=>k===v),font:v=>fonts.some(([k])=>k===v),
  size:v=>Number.isFinite(v)&&v>=12&&v<=40,line:v=>Number.isFinite(v)&&v>=1.2&&v<=3
};
const same=(k,a,b)=>k==='theme'||k==='font'?a===b:Math.abs(a-b)<.001;
// 旧版认得的三项。白是新加的，旧版没有，就不写，让它用自己的默认。
const mirror=look=>({theme:look.theme==='white'?undefined:look.theme,size:look.size,line:look.line});

export function readLook(saved){
  const {look:kept,theme,size,line,...rest}=saved||{},old={theme,size,line},look={};
  for(const key of Object.keys(valid))if(valid[key](kept?.[key]))look[key]=kept[key];
  const wrote=mirror(look);
  // 退回旧版期间改过的，也算本人选的。
  for(const key of Object.keys(before)){
    if(!valid[key](old[key]))continue;
    if(wrote[key]===undefined?!same(key,old[key],before[key]):!same(key,old[key],wrote[key]))look[key]=old[key];
  }
  return {rest,look};
}
export function writeLook(rest,look){
  const plain=object=>Object.fromEntries(Object.entries(object).filter(([,v])=>v!==undefined));
  return {...rest,look:plain(look),...plain(mirror(look))};
}
// 选中的就是默认时不记下来。字号两台设备默认不同，从小到大排，默认那个写「默认」。
export function sizeChoices(phone){
  const {size}=usual(phone);
  return [...sizes.map(n=>[n,String(n)]),[undefined,'默认']].sort((a,b)=>(a[0]||size)-(b[0]||size));
}
