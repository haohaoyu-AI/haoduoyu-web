// 书架的归类和阅读位置各自更新。区分手动「在读」和清空手动值（跟随进度）。
export const bookCode=/^(?:local|drive|lib|weread)-[\w-]{1,100}$/;
const token=/^[\w-]{8,64}$/;
const simple=(value,max)=>typeof value==='string'&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value);
const only=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
const flag=v=>typeof v==='boolean';
export const guideTopics=Object.freeze({
  sound:'生僻字注音',translation:'文言翻译',explain:'段落讲解',history:'历史背景',people:'人物关系',
  thought:'思考启发',frequency:'总体频率',song:'宋代官职',plain:'简单白话讲解',stories:'历史典故'
});
export const guideAmounts=['减少','按需','增加'];
export function legalPreference(key,value){
  if(typeof key!=='string'||key.length>125)return false;
  const [area,id,extra]=key.split(':');
  if(extra!==undefined)return false;
  if(area.startsWith('guide-'))return !!id&&(id==='all'||bookCode.test(id))&&
    Object.hasOwn(guideTopics,area.slice(6))&&(value===null||guideAmounts.includes(value));
  if(area==='state'||area==='series'){
    if(typeof id!=='string'||!bookCode.test(id))return false;
    if(value===null)return true;
    return area==='state'?['读完','在读','未读'].includes(value):simple(value,60)&&!!value.trim();
  }
  if(key==='deskControls')return only(value,['web','guide'])&&flag(value.web)&&flag(value.guide);
  if(key==='tutor')return value===null||only(value,['style','learn','notes','diary','quiet','relate','letters','archive'])&&
    ['relate','letters','archive'].every(name=>value[name]===undefined||flag(value[name]))&&
    simple(value.style,400)&&[value.learn,value.notes,value.diary,value.quiet].every(flag);
  if(area==='memory'&&id&&token.test(id))return value===null||only(value,['text','at','book','kind'])&&
    simple(value.text,480)&&!!value.text.trim()&&Number.isSafeInteger(value.at)&&value.at>0&&
    (value.book===''||typeof value.book==='string'&&bookCode.test(value.book))&&['我说的','阅读偏好','读书话题'].includes(value.kind);
  return false;
}
export const validChange=row=>only(row,['key','base','stamp','value'])&&legalPreference(row.key,row.value)&&
  (row.base===''||typeof row.base==='string'&&token.test(row.base))&&typeof row.stamp==='string'&&token.test(row.stamp)&&row.stamp!==row.base;
