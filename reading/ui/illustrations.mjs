import {button,el} from './common.mjs';

const portraits={
  '苏轼':['su-shi.jpg','狩野常信《中国三十六诗仙图卷》','Song_dynasty_poet_Su_Shi.jpg'],
  '王安石':['wang-anshi.jpg','清宫旧藏《历代圣贤名人像》','Wang_Anshi.jpg'],
  '宋神宗':['shenzong.png','宋神宗御容','SongShenzong.png']
};
const canonical=name=>({'苏东坡':'苏轼','蘇軾':'苏轼','蘇東坡':'苏轼','赵顼':'宋神宗','趙頊':'宋神宗'})[name]||name;
const names=['人物','事件','关系','行迹','文白','脉络'];
// 读纯文字约定。未知格式继续当普通回答显示；模型不能提供图片地址、链接或网页片段。
export function illustrated(text){
  const rows=[],lines=[];
  for(const line of text.split('\n')){
    const parts=line.replace(/^\s*[·•-]?\s*/u,'').split(/[|｜]/u).map(x=>x.trim());
    const [type,...values]=parts;
    if(rows.length<8&&names.includes(type)&&values.length===(type==='文白'?2:3)&&values.every(v=>v.length>0&&v.length<=210)&&
      (type!=='人物'||values[0].length<=20)){
      rows.push({type,values});continue;
    }
    lines.push(line);
  }
  const written=rows.map(({values})=>values.join(' · ')).join('\n');
  return {text:lines.join('\n').trim(),rows,plain:[lines.join('\n').trim(),written].filter(Boolean).join('\n\n')};
}
// 生成中的图示留到回答完整时再画，第一句话照常流出。
export const spoken=text=>text.split('\n').filter(line=>!/^\s*[·•-]?\s*(?:人物|事件|关系|行迹|文白|脉络)\s*[|｜]/u.test(line)).join('\n').trimEnd();
export function pictureHint(kind,label){
  if(['word','words','talk','review'].includes(kind))return '';
  // 翻译要逐句写全，图卡最多四行、每栏四十字，会漏句。
  if(/翻译|白话|译文/.test(label))return '';
  const types=kind==='story'||kind==='who'||/是谁|人物|哪位|谁是/.test(label)?'人物｜姓名｜身份｜与本段的关系':
    /关系|亲属|朋友|师承/.test(label)?'关系｜人名｜关系｜另一人名':
    /行踪|地图|去过|路线|辗转|足迹|被贬到/.test(label)?'行迹｜时间｜地名｜事由':
    kind==='chapter'||/脉络|结构|概括/.test(label)?'脉络｜次序｜小标题｜要点':
    /事件|时间线|发生了什么|经过|来龙去脉|哪一年|大事|始末|案是/.test(label)?'事件｜时间｜事件名｜发生了什么':'';
  return types?'\n若资料充分，先用一句话解答，再按此格式另起行给图卡资料（只输出内容，竖线分栏，每行一项，最多四行，每栏四十字以内）：'+types+'。只讲当前读到的内容，不确定的时间写“时间未详”，不编造，不重复叙述。':'';
}
function imageFor(name,ui){
  const key=canonical(name),item=Object.hasOwn(portraits,key)?portraits[key]:null;
  const stamp=el('span',Array.from(name)[0],'person-seal');
  stamp.setAttribute('aria-hidden','true');
  if(!item)return stamp;
  const [file,work,source]=item;
  const portrait=()=>{
    const image=el('img');
    image.src='/reading/'+file;
    image.alt=name+'画像';
    image.decoding='async';
    return image;
  };
  const thumb=button('',()=>{
    const image=portrait(),note=el('p',work+' · ','muted'),a=el('a','维基共享资源 ↗');
    image.className='portrait-full';
    a.href='https://commons.wikimedia.org/wiki/File:'+source;
    a.target='_blank';a.rel='noreferrer noopener';
    note.append(a);
    ui.panel(name+'画像',image,note);
  },'portrait-thumb');
  const image=portrait();
  thumb.setAttribute('aria-label','放大'+name+'画像并查看出处');
  thumb.dataset.art=file;
  image.onerror=()=>thumb.replaceWith(stamp);
  thumb.append(image,el('small','图源 ↗'));
  return thumb;
}
function person([name,identity,detail],ui){
  const box=el('section',null,'person-page'),info=el('div');
  info.append(el('strong',name),el('small',identity),el('p',detail));
  box.append(imageFor(name,ui),info);
  return box;
}
function diagram(rows,ui){
  const group=el('div',null,'book-diagram');
  let trail,type;
  for(const row of rows){
    const [a,b,c]=row.values;
    if(row.type==='人物')group.append(person(row.values,ui));
    else if(row.type==='关系'){
      const relation=el('div',null,'kinship');
      relation.append(el('b',a),el('span',b),el('b',c));
      group.append(relation);
    }else if(row.type==='文白'){
      const pair=el('div',null,'translated');
      pair.append(el('q',a),el('p',b));group.append(pair);
    }else{
      if(type!==row.type){
        trail=el('ol',null,'story-line');
        trail.setAttribute('aria-label',row.type);
        group.append(trail);
      }
      const step=el('li');
      step.append(el('small',a),el('b',b),el('p',c));
      trail.append(step);
    }
    type=row.type;
  }
  return group;
}
export function drawCards(rows,ui){
  const cards=diagram(rows,ui);
  if(rows.length>1||rows.some(r=>r.type==='关系')){
    const what=rows[0].type;
    const title=({事件:'事件时间线',关系:'人物关系',行迹:'行迹路线',文白:'原文与白话',脉络:'章节脉络',人物:'人物卡片'})[what];
    const grow=button(title+' ↗',()=>ui.panel(title,diagram(rows,ui)),'diagram-link');
    cards.prepend(grow);
  }
  return cards;
}
