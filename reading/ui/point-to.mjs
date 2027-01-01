import {el,button} from './common.mjs';

export const referring=q=>/(?:这一?|上面这?|这里的?|当前这?|刚才这?|这儿的?)(?:[一两几]?(?:句|段|行|话|里|部分|页|首|个词|个人|件事))|^(?:怎么理解|什[么麼]意思|解释一下|翻译一下|看不懂)[？?！!。]*$/u.test(q);

// 选择时再发送。即使屏幕里有好几段，读者也不需要拖选区。
export function pointTo({body,location,signal,changed,title:book,pinned}){
  if(!location)return;
  const top=el('div',null,'point-to'),current=button('',()=>toggle(),'tutor-quote'),
    choices=el('div',null,'point-options'),title=el('p','你是指哪一段？');
  let preferred,pending,view,remembered=pinned;
  const same=(a,b)=>a?.chapter===b?.chapter&&a?.paragraph===b?.paragraph&&a?.quote===b?.quote;
  const example=p=>p.quote.slice(0,54)+(p.quote.length>54?'…':'')+(p.gloss?' · '+p.gloss:'');
  const update=p=>{
    preferred=p;
    current.replaceChildren(el('small',p.gloss?'追问':book||'正在看'),el('span',book?p.chapterTitle:example(p)));
    current.title='切换要问的段落';
  };
  function hide(){
    choices.hidden=true;
    current.setAttribute('aria-expanded','false');
    pending=null;
  }
  function choose(p){
    const done=pending;
    remembered={...p,explicit:true};
    update(remembered);
    location.light(p);
    hide();
    if(done)done(remembered);else changed(remembered);
  }
  function options(rows,done){
    pending=done;
    choices.replaceChildren(title,...rows.map(p=>button(example(p),()=>choose(p))));
    choices.hidden=false;
    current.setAttribute('aria-expanded','true');
    body.scrollTop=0;
    choices.querySelector('button')?.focus({preventScroll:true});
  }
  function refresh(){
    const items=location.list();
    const changedView=view!==items;
    view=items;
    if(remembered?.gloss){
      top.hidden=false;
      update(remembered);
      hide();
      if(changedView)changed(remembered);
      return [remembered,...items];
    }
    top.hidden=!items.length;
    if(!items.length){preferred=remembered=null;hide();if(changedView)changed(null);return items;}
    if(changedView){
      if(!items.some(p=>same(p,remembered)))remembered=null;
      update(remembered||items[0]);hide();
      changed(preferred);
    }
    return items;
  }
  const toggle=()=>{if(!choices.hidden)hide();else options(refresh());};
  top.append(current,choices);
  body.append(top);
  current.setAttribute('aria-label','切换当前段落');
  hide();
  refresh();
  location.listen(refresh,signal);
  function ask(question,send){
    if(!referring(question))return send();
    const rows=refresh();
    if(!rows.length)return send(null);
    if(preferred.explicit||rows.length===1||preferred.score<0){
      location.light(preferred);
      return send(preferred);
    }
    options(rows,send);
  }
  return {ask,current:()=>preferred,refresh:()=>{location.update();refresh();}};
}
