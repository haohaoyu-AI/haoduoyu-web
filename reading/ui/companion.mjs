import {el,button} from './common.mjs';
import {sentenceAt} from './reader-selection.mjs';
import {connectChat,keepVisible} from './companion-chat.mjs';
import {related} from './companion-links.mjs';
import {entryText,publish} from './companion-publish.mjs';
import {draftStore} from './companion-draft.mjs';
import {notes} from './companion-store.mjs';

const citation=s=>'《'+s.title+'》'+(s.author?' · '+s.author:'')+' · '+s.chapterTitle;
const row=(...items)=>{
  const box=el('div',null,'companion-row');
  box.append(...items);
  return box;
};
function field(label,value,placeholder,limit){
  const group=el('label',label);
  const input=el('textarea');
  input.value=value;
  input.placeholder=placeholder;
  input.maxLength=limit;
  input.rows=3;
  group.append(input);
  return {group,input};
}

export function createCompanion({ui,scope,locate,check}){
  const dialog=el('dialog',null,'companion');
  dialog.setAttribute('aria-label','小书童');
  ui.app.append(dialog);
  let draft,warning,sentence,chat,session,source,all,editor,listing,status,tabs,prompt,dirty,busy;
  const drafts=draftStore(scope,()=>{
    warning.textContent='本机草稿存储不可用，可能无法恢复。请先复制文字。';
    warning.scrollIntoView({block:'nearest'});
  });
  const preference='hdy-companion-links-'+scope;
  let suggest=true,refreshTimer;
  try{suggest=localStorage.getItem(preference)!=='off';}catch{/* 本次打开仍可切换 */}
  function close(){
    clearTimeout(refreshTimer);
    chat?.abort();
    chat=null;
    session?.abort();
    draft=warning=sentence=session=source=all=editor=listing=status=tabs=prompt=null;
    dirty=busy=false;
    dialog.close();
    dialog.replaceChildren();
  }
  function back(){
    if(!dialog.open)return false;
    if(prompt)cancelPrompt();
    else if(busy&&dirty)return true;
    else if(busy)close();
    else if(dirty){
      confirmAction('还没有存为笔记，是否放弃这次修改？','放弃修改',()=>{draft.remove();close();});
      if(!warning.textContent)prompt.append(button('保留草稿并关闭',close,'line'));
    }
    else close();
    return true;
  }
  dialog.onkeydown=e=>{
    if(e.key==='Escape'&&!e.isComposing){e.preventDefault();e.stopPropagation();if(!e.repeat)back();}
  };
  dialog.oncancel=event=>{event.preventDefault();event.stopPropagation();back();};
  function cancelPrompt(){
    prompt.remove();
    prompt=null;
    dialog.firstElementChild.inert=false;
  }
  function confirmAction(message,label,action){
    const box=prompt=el('section',null,'companion-confirm');
    const cancel=button('取消',cancelPrompt,'line');
    box.append(el('p',message),row(cancel,button(label,()=>{if(prompt!==box)return;cancelPrompt();action();},'primary')));
    dialog.firstElementChild.inert=true;
    dialog.append(box);
    cancel.focus();
  }
  function tell(message){status.textContent=message;}
  async function run(action){
    if(busy||!session)return;
    const {signal}=session;
    busy=true;
    dialog.firstElementChild.inert=true;
    try{await action(signal);}
    catch(error){
      if(!signal.aborted)tell(error?.name==='Error'?error.message:'本机存储不可用，请先复制文字');
    }finally{
      if(!signal.aborted){
        busy=false;
        dialog.firstElementChild.inert=!!prompt;
      }
    }
  }
  function tab(which){
    const writing=which==='写笔记';
    editor.hidden=!writing;
    listing.hidden=writing;
    for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===which));
    if(!writing){
      const visible=which==='全部笔记'?all:all.filter(n=>n.source.bookId===source.bookId);
      listing.replaceChildren(...visible.map(card));
      for(const saved of drafts.list()){
        if(which!=='全部笔记'&&saved.note.source.bookId!==source.bookId)continue;
        listing.prepend(button('继续草稿 · '+citation(saved.note.source),()=>write(saved.note,saved),'control'));
      }
      if(!listing.childElementCount)listing.append(el('p','这里还没有笔记。在书里选字后点「小书童」，就能留下第一条。','muted'));
    }
    dialog.scrollTop=0;
  }
  function guard(action){
    if(dirty)confirmAction('当前草稿还没保存，放弃后继续吗？','放弃并继续',()=>{draft.remove();action();});
    else action();
  }
  function send(note,verify){
    if(dirty){tab('写笔记');tell('请先保存正在编辑的笔记，再核对或入库');return;}
    run(async signal=>{
      if(!await check(signal)||signal.aborted){
        if(!signal.aborted)tell('无法确认当前登录，未发送');
        return;
      }
      const text=entryText(note,citation(note.source));
      async function transfer(signal){
        if(!verify){
          if(!await check(signal)||signal.aborted){
            if(!signal.aborted)tell('无法确认当前登录，未发送');
            return;
          }
          // 发出前先记下未决状态。即使窗口关闭，重开也只能先核对。
          note=await notes(scope,signal,{note:{...note,delivery:'pending'}});
          if(signal.aborted)return;
          replace(note);
        }
        let result='pending';
        try{result=await publish(note,text,ui.readingCsrf(),signal,verify);}
        catch{/* 超时、断线都保留原编号，等待本人核对 */}
        if(signal.aborted)return;
        if(result!=='pending'){
          note=await notes(scope,signal,{note:{...note,delivery:result}});
          if(signal.aborted)return;
          replace(note);
        }
        tell({
          saved:'已存进生活碎碎念',absent:'暂未查到回执，可勾选后用原编号重试',
          long:'内容太长，未入库。请删减或分成几条保存。',invalid:'内容或日期不符合要求，未入库。请检查笔记和本机时间。',
          denied:'登录或权限已变化，未入库。',limited:'操作太频繁，未入库，请稍后再试。'
        }[result]||'结果还不确定，请稍后核对入库结果');
      }
      function replace(current){
        all=all.map(n=>n.id===current.id?current:n);
        const which=tabs.querySelector('[aria-pressed=true]').textContent;
        if(editor.dataset.id===current.id)reset();
        tab(which);
      }
      if(verify)await transfer(signal);
      else confirmAction('确认将以下内容存进生活碎碎念？\n\n'+text,'确认入库',()=>run(transfer));
    });
  }
  function delivery(note){
    if(note.delivery==='saved')return el('small','已入库 · 本机修改不会同步到碎碎念','muted');
    if(note.delivery==='pending')return button('核对入库结果',()=>send(note,true),'line');
    const agree=el('input');
    agree.type='checkbox';
    const label=el('label');
    label.append(agree,'选入生活碎碎念');
    const review=button('预览入库',()=>{if(agree.checked)send(note,false);},'line');
    review.disabled=true;
    agree.onchange=()=>{review.disabled=!agree.checked;};
    return row(label,review);
  }
  function card(note){
    const item=el('article');
    const jump=button(citation(note.source),()=>guard(()=>{close();void locate(note.source); }),'companion-source');
    jump.title='回到书中';
    item.append(jump);
    if(note.source.simplified)item.append(el('small','简体显示','muted'));
    if(note.source.quote)item.append(el('blockquote',note.source.quote));
    if(note.thought)item.append(el('p','我的感悟 · '+note.thought));
    if(note.question)item.append(el('p','我的问题 · '+note.question));
    if(note.ai)item.append(el('p','AI 整理 · '+note.ai));
    if(note.pendingChat)item.append(el('p','回答待查，点「编辑」自动取回。','muted'));
    const edit=button('编辑',()=>guard(()=>write(note)),'line');
    const remove=button('删除',()=>confirmAction('删除这条本机笔记？删除后无法恢复。','确认删除',()=>run(async signal=>{
      await notes(scope,signal,{note,remove:true});
      if(signal.aborted)return;
      all=all.filter(n=>n.id!==note.id);
      if(editor.dataset.id===note.id){reset();tab('全部笔记');}
      item.remove();
      editor.querySelectorAll('aside details').forEach(node=>node.remove());
      tell('已删除本机笔记');
    })),'line');
    if(note.delivery==='pending')edit.disabled=remove.disabled=true;
    if(dirty&&editor.dataset.id===note.id)remove.disabled=true;
    item.append(row(edit,remove));
    if(note.source.quote||note.thought||note.ai)item.append(delivery(note));
    return item;
  }
  function reset(){
    chat?.abort();
    dirty=false;
    editor.replaceChildren();
    delete editor.dataset.id;
    if(source)write({id:crypto.randomUUID(),revision:0,source,thought:'',ai:'',manual:!source.quote});
    else tabs.firstChild.hidden=true;
  }
  function suggestions(note,quote,thought){
    const box=el('aside');
    const results=el('div');
    const toggle=button('',()=>{
      suggest=!suggest;
      try{localStorage.setItem(preference,suggest?'on':'off');}catch{/* 只在本次生效 */}
      refresh();
    },'control');
    function refresh(){
      if(!box.isConnected)return;
      toggle.textContent=suggest?'关闭关联提示':'开启关联提示';
      results.replaceChildren();
      if(!suggest)return;
      for(const {note:old,matches} of related(all,note.id,quote.value+' '+thought.value)){
        const detail=el('details');
        detail.append(el('summary','也写过「'+matches[0]+'」 · '+old.source.title),
          el('small',citation(old.source),'muted'));
        if(old.source.quote)detail.append(el('blockquote',old.source.quote));
        if(old.thought)detail.append(el('p','我的感悟 · '+old.thought));
        if(old.ai)detail.append(el('p','AI 整理 · '+old.ai));
        results.append(detail);
      }
    }
    box.append(results,toggle);
    editor.append(box);
    refresh();
    return ()=>{
      clearTimeout(refreshTimer);
      if(suggest)refreshTimer=setTimeout(refresh,350);
    };
  }
  function ask(note,quote,persist,restored,selectedSentence){
    const box=el('div',null,'companion-ask');
    box.hidden=true;
    let context=note.context||'',lookupQuestion=note.lookupQuestion||'';
    const question=field('我的问题',note.question||'','例如，这句话是什么意思？',500);

    question.input.rows=2;
    const lookup=button('查字',()=>{
      const {value,selectionStart,selectionEnd}=quote;
      const selected=value.slice(selectionStart,selectionEnd).trim()||value.trim();
      const size=Array.from(selected).length;
      if(!size||size>12){
        tell('请在原文框里选中要查的字词，或直接提问');
        quote.focus();
        return;
      }
      const add='「'+selected+'」'+(size<=4?'怎么读、什么意思、在这句里怎么讲？':'怎么读，在这里是什么意思？');
      const previous=question.input.value;
      const next=previous.endsWith(add)?previous:[previous,add].filter(Boolean).join('\n');
      if(next.length>question.input.maxLength)return tell('请先缩短问题，已有文字保留');
      lookupQuestion=add;
      context='';
      if(size<=4){
        if(selectedSentence&&selectedSentence.includes(selected))context=selectedSentence;
        else if(selectionStart!==selectionEnd)context=sentenceAt(value,selectionStart,selectionEnd);
      }
      note.context=context;
      note.lookupQuestion=add;
      question.input.value=next;
      question.input.dispatchEvent(new Event('input',{bubbles:true}));
      tell('');
      show(false);
    },'line');
    const askButton=button('提问',()=>{tell('');show(true);},'line');
    const actions=row(lookup,askButton);
    actions.classList.add('companion-actions');
    box.append(el('small','使用鱼搭子模型直连的订阅额度，不使用 API','muted'),question.group);
    editor.append(actions,box);
    quote.addEventListener('input',()=>{context=note.context='';});
    const output=el('p',null,'companion-answer');
    editor.append(output);
    function showAnswer(){
      output.hidden=!note.ai;
      output.textContent=note.ai?'AI 整理 · '+note.ai:'';
    }
    showAnswer();
    const show=connectChat({box,source:note.source,quote,note,persist,
      excerpt:()=>context&&question.input.value.includes(lookupQuestion)?context:quote.value,
      question:question.input,lookup,signal:chat.signal,scope,check,
      answer:(model,at,text)=>{
        const time=new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
        note.ai=[note.ai,model+' · '+time+'（北京时间）\n'+text].filter(Boolean).join('\n\n');
        dirty=true;
        showAnswer();
        const stored=persist();
        requestAnimationFrame(()=>{if(output.isConnected&&!editor.hidden)output.scrollIntoView({block:'start'});});
        return stored;
      }});
    if(note.pendingChat||restored&&note.question)queueMicrotask(()=>{if(box.isConnected)show(false);});
    return question.input;
  }
  function write(savedNote,restored){
    draft=drafts.edit(restored);
    chat?.abort();
    chat=new AbortController();
    const note={...savedNote};
    clearTimeout(refreshTimer);
    dirty=!!restored;
    editor.dataset.id=note.id;
    tabs.firstChild.hidden=false;
    tabs.firstChild.textContent='写笔记';
    const quote=field('书中原文',note.source.quote,'可手动摘录，最多 1000 字',2000);
    if(note.source.simplified)quote.input.before(el('small',' · 简体显示','muted'));
    quote.input.readOnly=!note.manual;
    const thought=field('我的感悟',note.thought,'记下自己的想法…',12000);
    if(quote.input.readOnly&&quote.input.value.length<30)quote.input.rows=2;
    editor.replaceChildren(el('small',citation(note.source),'muted'),quote.group);
    const context=restored?.sentence??(note.source===source?sentence:'');
    const snapshot=()=>({...note,source:{...note.source,quote:quote.input.value},thought:thought.input.value,question:question.value});
    // 只选了原文不算写过。改动已存的笔记、手打的摘录都算。
    const written=()=>note.revision>0||!!(thought.input.value.trim()||question.value.trim()||note.ai||note.pendingChat||
      note.manual&&quote.input.value.trim());
    const persist=()=>{
      if(written())return draft.put(snapshot(),context);
      draft.remove();
      return true;
    };
    const question=ask(note,quote.input,persist,restored,context);
    if(restored)tell('已恢复本机草稿');
    const save=button('存为笔记',()=>run(async signal=>{
      if(!quote.input.value.trim()&&!thought.input.value.trim()&&!note.ai&&!question.value.trim())return tell('请先摘录或写点感悟');
      if(Array.from(quote.input.value).length>1000)return tell('摘录最多 1000 字');
      const copy=snapshot();
      const saved=await notes(scope,signal,{note:copy});
      if(signal.aborted)return;
      if(copy.ai!==note.ai){
        Object.assign(note,{revision:saved.revision});
        persist();
        tell('笔记已保存，新回答已留在草稿，请再存一次');
        return;
      }
      draft.remove();
      all=[saved,...all.filter(n=>n.id!==saved.id)];
      reset();
      tab(source?.bookId===saved.source.bookId?'本书笔记':'全部笔记');
      tell(saved.pendingChat?'已保存到本机，点「编辑」查询回答':'已保存到本机');
    }),'primary');
    editor.append(thought.group,save);
    keepVisible(thought.input,save,chat.signal);
    const update=suggestions(note,quote.input,thought.input);
    editor.oninput=event=>{
      if(event.target.localName!=='textarea')return;
      dirty=written();
      persist();
      update();
    };
    tab('写笔记');
  }
  function open(pick,selectedSentence=''){
    close();
    sentence=selectedSentence;
    session=new AbortController();
    source=pick;
    all=[];
    const body=el('div');
    const head=el('header');
    head.append(el('h2','小书童'),button('关闭',back,'control'));
    tabs=row(...['写笔记','本书笔记','全部笔记'].map(name=>button(name,()=>{tell('');tab(name);})));
    tabs.hidden=true;
    tabs.children[1].hidden=!source;
    editor=el('section');
    listing=el('section');
    status=el('p','读取本机笔记…','companion-status');
    status.setAttribute('role','status');
    warning=el('p',null,'companion-status');
    warning.setAttribute('role','alert');
    body.append(head,tabs,status,warning,editor,listing,el('small','本机笔记随网站数据清除。只有勾选并确认的内容会存进碎碎念。','muted'));
    dialog.append(body);
    dialog.showModal();
    run(async signal=>{
      const recent=drafts.list().find(({note})=>!source||(note.source.bookId===source.bookId&&
        (!source.quote||(note.source.chapter===source.chapter&&note.source.paragraph===source.paragraph&&note.source.quote===source.quote))));
      try{all=await notes(scope,signal);}
      catch{if(!signal.aborted)warning.textContent='本机笔记暂时无法读取，请先复制草稿';}
      if(signal.aborted)return;
      tabs.hidden=false;
      tell('');
      if(recent)write(recent.note,recent);
      else{
        reset();
        if(!source)tab('全部笔记');
      }
    });
  }
  return {open,back,close};
}
