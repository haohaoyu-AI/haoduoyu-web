import {guideTopics,guideAmounts} from '../preferences.mjs';

const keyFor=(topic,scope)=>'guide-'+topic+':'+scope;
// 把话题、动作和程度分开。只接受整句匹配，不从引文或普通问题中截取命令。
const topics=[
  ['sound',/^(?:生僻字|生字|难字|注音|拼音)$/u,/^(?:标(?:一下)?音|标注拼音|注音|标注生僻字)$/u],
  ['translation',/^(?:文言文?|古文|文言翻译|翻译)$/u,/^(?:翻译(?:翻译)?|译|翻译文言文?)$/u],
  ['song',/^宋(?:代|朝)的?官(?:职|名|制)$/u],
  ['plain',/^(?:这种)?简单的?白话(?:文)?$/u],
  ['stories',/^(?:历史)?典故$/u],
  ['history',/^(?:历史)?背景$/u],
  ['people',/^人物关系$/u],
  ['thought',/^(?:思考)?启发$/u,/^给我启发$/u],
  ['explain',/^段落(?:讲解)?$/u,/^(?:讲解|解释段落)$/u],
  ['frequency',/^(?:总体|陪读|讲解)?频率$/u,/^(?:插话|讲|说|拓展)$/u]
];
const identify=(text,index=1)=>topics.find(row=>row[index]?.test(text))?.[0];
const lessOrMore=word=>word==='多'?'增加':'减少';
export function guideFeedback(message){
  if(typeof message!=='string'||message.length>80)return null;
  const text=message.trim().replace(/[。！!]$/u,'').replace(/吧$/u,'');
  const future=/^(?:这本书)?(?:以后|今后|往后)[,，]?(?:请)?/u;
  const body=text.replace(future,'');
  const reset=/^(?:把)?(.+?)(?:恢复|改回)(?:到)?默认(?:设置)?$/u.exec(body);
  if(reset&&identify(reset[1]))return {topic:identify(reset[1]),value:null};
  const quiet=/^(.+?)就?(?:不用|不要|别)(?:解释|讲解)了?$/u.exec(body);
  if(quiet&&identify(quiet[1])==='plain')return {topic:'plain',value:'减少'};
  if(/^(?:最近|这阵子)?(?:讲|说)得?太多了?[,，]?(?:稍微)?(?:收敛|少说|少讲)(?:一些|一点|点)$/u.test(body))
    return {topic:'frequency',value:'减少'};
  const encounter=/^(?:遇到|碰到|看到)?(.+?)(?:我不太懂[,，]?遇到)?(?:就|请|帮我)?(解释|讲解|标一下音|注音|标注拼音)(?:一下|下)?$/u.exec(body);
  if(encounter&&(future.test(text)||/遇到|碰到/u.test(body))){
    const topic=identify(encounter[1]);
    if(topic&&(/标|音/u.test(encounter[2])?topic==='sound':!['frequency','sound'].includes(topic)))
      return {topic,value:'增加'};
  }
  if(!future.test(text)&&!/^我喜欢/u.test(body))return null;
  const amount=/^(?:我喜欢)?(.*?)[,，]?(?:可以)?(多|少)(.+)$/u.exec(body);
  if(!amount)return null;
  const [,subject,direction,tail]=amount;
  const action=tail.replace(/(?:一些|一点|些|点|几句)$/u,'');
  let topic=identify(subject);
  if(subject){
    if(!topic||!(identify(action,2)===topic||/^(?:讲|解释|讲解|拓展|梳理|说)$/u.test(action)))return null;
  }else{
    const target=/^(?:讲|解释|拓展|梳理|说|给我)(?:一点|一些|点|些)?(.+)$/u.exec(action);
    topic=identify(action,2)||(target&&identify(target[1]));
  }
  return topic?{topic,value:lessOrMore(direction)}:null;
}
export function guideBias(prefs,book){
  if(prefs.get('tutor')?.quiet)return '';
  const hints=[];
  for(const [topic,label] of Object.entries(guideTopics)){
    const value=prefs.get(keyFor(topic,book))??prefs.get(keyFor(topic,'all'));
    if(guideAmounts.includes(value)&&value!=='按需')hints.push(label+value);
  }
  return hints.length?'读者偏好（仅调整出现频率，不改变讲解深度，具体项优先）：'+hints.join('、')+'。仍按需选择，简单处可略，不重复。':'';
}
export function guideChoice(prefs,topic,scope){
  const key=keyFor(topic,scope),previous=prefs.get(key),expected=prefs.stamp(key);
  async function write(value,stamp){
    const guard={expected:stamp};
    if(!await prefs.save([[key,value]],undefined,guard))throw new Error('书房已关闭');
    return guard.written;
  }
  return {previous,async apply(value){
    const written=await write(value,expected);
    const confirmed=stamp=>prefs.stamp(key)===stamp&&prefs.synced(key);
    return {confirmed,synced:()=>confirmed(written),undo:()=>write(previous,written)};
  }};
}
