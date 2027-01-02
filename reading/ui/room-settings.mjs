import {button,el} from './common.mjs';

const names=['阅读设置','书架设置','小书童'];
export function roomSettings({ui,prefs,tab=0,configure,apply,preview,layout,guide,manage,clock,syncState,compact}){
  const {panel,$}=ui,box=el('div',null,'room-options'),nav=el('nav'),page=el('section');
  const current=tab>=0&&tab<names.length?tab:0;
  const select=i=>configure(false,i);
  names.forEach((label,i)=>{
    const b=button(label,()=>select(i));
    b.setAttribute('aria-pressed',String(current===i));
    nav.append(b);
  });
  box.append(nav,page);
  page.append(el('h3',names[current]));
  function line(label,...items){
    const row=el('div',null,'room-line');
    row.append(el('span',label),...items);
    page.append(row);
  }
  function change(key,value){
    prefs[key]=value;
    apply(key);
    select(current);
  }
  function toggle(label,key,fallback=true){
    const on=prefs[key]??fallback,b=button('',()=>change(key,!on),'room-switch');
    b.setAttribute('role','switch');
    b.setAttribute('aria-label',label);
    b.setAttribute('aria-checked',String(on));
    line(label,b);
  }
  function group(label,key,choices){
    const buttons=el('div',null,'room-segments');
    for(const [value,name] of choices){
      const b=button(name,()=>change(key,value));
      b.setAttribute('aria-pressed',String((prefs[key]??choices[0][0])===value));
      buttons.append(b);
    }
    line(label,buttons);
  }
  const jump=(label,action)=>button(label,()=>{$('panel').close();action();},'text-button');
  if(current===0){
    page.append(preview,layout);
    group('翻页方式','pages',[[false,'上下滚动'],[true,'左右翻页']]);
    toggle('阅读进度条','meter');
    toggle('跟随工作台','followDesk');
    if(prefs.followDesk===false)group('界面主题','skin',[['auto','跟随系统'],['light','浅色'],['dark','深色']]);
    group('侧边工具','labels',[[true,'图标和文字'],[false,'仅图标']]);
    toggle('阅读时自动隐藏工具栏','autoHide',compact);
    if(!compact)toggle('沉浸时保留小书童','keepTutor',false);
    const output=el('strong',clock?.status()||'计时不可用');
    output.id='reading-time';
    line('阅读计时',output);
  }else if(current===1){
    group('书架视图','shelfView',[['cover','封面'],['list','列表']]);
    group('排列顺序','order',[['recent','最近阅读'],['title','书名']]);
    toggle('同步阅读进度','progressSync');
    toggle('显示小书童预读进度','prestudy');
    line('跨设备续读',el('small',prefs.progressSync===false?'仅本机':'按最近阅读时间续接'));
    const state=syncState();
    const info=el('details'),summary=el('summary','查看同步详情');
    info.append(summary,el('p',state?.problem?'暂未同步完成':state?.at?'上次同步 '+new Date(state.at).toLocaleString():'暂无同步时间'));
    if(state)info.append(el('small','待同步 '+state.waiting+' 条'));
    page.append(info);
  }else{
    line('陪读设置',guide?jump('打开「伴」 ›',guide):el('small','请先打开文字书'));
    toggle('显示推荐话题','topics');
    line('小书童的书桌',jump('查看书桌 ›',()=>$('shelf-cat').click()));
    line('性格与记忆',jump('查看与管理 ›',manage));
    line('联网搜索',el('small','每次确认'));
  }
  panel('书房设置',box);
}
