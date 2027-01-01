import {guideTopics,guideAmounts} from '../preferences.mjs';
import {guideChoice} from './guide-feedback.mjs';
import {button,el} from './common.mjs';

const scopeName=scope=>scope==='all'?'所有书籍':'仅本书';
const status=()=>{const node=el('p');node.setAttribute('role','status');return node;};

export function feedbackCard(prefs,book,{topic,value}){
  const card=el('section',null,'mind-item'),message=status(),actions=el('div');
  card.append(el('strong',guideTopics[topic]+' · '+(value??'恢复默认')),message,actions);
  function choose(note='请选择生效范围，选择前不会写入。'){
    message.textContent=note;
    actions.replaceChildren();
    for(const scope of book?[book,'all']:['all']){
      const choice=guideChoice(prefs,topic,scope);
      actions.append(button(scopeName(scope),async()=>{
        actions.replaceChildren();
        message.textContent='正在写入…';
        try{
          const change=await choice.apply(value);
          message.textContent=scopeName(scope)+(change.synced()?' · 已保存':' · 未确认同步，请核对偏好');
          actions.append(button('撤销',async()=>{
            actions.replaceChildren();
            try{
              const stamp=await change.undo();
              choose(change.confirmed(stamp)?'已撤销。可重新选择范围。':'撤销未确认同步，请核对偏好。');
            }catch(error){choose(error.message);}
          }),el('small','如需更改范围，请先撤销。'));
        }catch(error){choose('未写入。'+error.message);}
      }));
    }
    actions.append(button('撤销',()=>card.remove()));
  }
  choose();
  return card;
}

export function guideManager(prefs,book,books=[]){
  const box=el('details',null,'mind-item'),scope=el('select'),rows=el('div'),message=status();
  scope.setAttribute('aria-label','陪读偏好范围');
  const titles=new Map(books.map(b=>[b.id,b.short||b.title||b.id]));
  const scopes=new Set(['all',...titles.keys(),...prefs.all('guide-').map(row=>row.key.split(':')[1])]);
  if(book)scopes.add(book);
  for(const id of scopes){
    const option=el('option',id==='all'?'所有书籍':(id===book?'仅本书 · ':'')+(titles.get(id)||id));
    option.value=id;scope.append(option);
  }
  scope.value=book||'all';
  scope.style.maxWidth='100%';
  box.append(el('summary','我的陪读偏好'),el('p','只影响智能陪读。每项单独保存，本书未设置的项目跟随所有书籍。'),scope,message,rows);
  function render(){
    rows.replaceChildren();
    const id=scope.value;
    for(const [topic,label] of Object.entries(guideTopics)){
      const choice=guideChoice(prefs,topic,id),row=el('label'),select=el('select');
      const inherited=guideChoice(prefs,topic,'all').previous||'按需';
      const empty=el('option',id==='all'?'清除（默认按需）':'跟随通用（'+inherited+'）');
      empty.value='';select.append(empty);
      for(const amount of guideAmounts)select.append(el('option',amount));
      select.value=choice.previous||'';
      select.onchange=async()=>{
        for(const input of box.querySelectorAll('select'))input.disabled=true;
        message.textContent='正在写入…';
        try{
          const change=await choice.apply(select.value||null);
          message.textContent=label+(change.synced()?'已保存':'未确认同步，请核对偏好');
        }catch(error){message.textContent='未写入。'+error.message;}
        finally{scope.disabled=false;render();}
      };
      row.style.display='flex';row.style.justifyContent='space-between';
      row.append(el('span',label),select);rows.append(row);
    }
  }
  scope.onchange=render;render();
  return box;
}
