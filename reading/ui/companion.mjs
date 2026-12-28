import {canSpeak,speakButton} from './voice.mjs';
import {el,button} from './common.mjs';
import {keepVisible} from './keep-visible.mjs';
import {related} from './companion-links.mjs';
import {entryText,publish} from './companion-publish.mjs';
import {draftStore} from './companion-draft.mjs';
import {kindOf,kinds} from './notebook.mjs';
import {notes} from './companion-store.mjs';
import {material,refusals,toMaterial} from './material.mjs';

const citation=s=>'《'+s.title+'》'+(s.author?' · '+s.author:'')+(s.chapterTitle?' · '+s.chapterTitle:'');
const row=(...items)=>{
  const box=el('div',null,'companion-row');
  box.append(...items);
  return box;
};
const asked=note=>(note.review?'小书童问 · ':'我的问题 · ')+note.question;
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

// 同步到哪一步，只在「全部笔记」最下面说一句。正常时不占地方。
const syncLine=s=>!s?'':s.problem==='full'?'云盘还没取走之前的改动，新的先存在这台设备。':
  s.problem==='offline'?'还没连上，改动先存在这台设备，联网后自动补传。':
  s.problem==='drive'?'云盘暂时读不出来，还没有同步好，这里可能不全。本机的改动都在，恢复后自动补上。':
  s.problem==='long'?'有一条太长，没能同步，只留在这台设备。':
  s.held&&Date.now()-Date.parse(s.held)>3600000?'改动已存在网站，等着写进云盘。':
  s.at?'手机和电脑已同步。':'';
// 笔记面板：写想法、看这本书的笔记、看全部笔记。问书童在 tutor.mjs，不在这里。
export function createCompanion({ui,scope,locate,check,chat,notebook,synced,review}){
  const dialog=el('dialog',null,'companion');
  dialog.setAttribute('aria-label','笔记');
  ui.app.append(dialog);
  let draft,warning,work,session,source,ids,extra,all,editor,listing,status,tabs,prompt,dirty,busy,picking,speaking;
  const drafts=draftStore(scope,()=>{
    if(!warning)return;
    warning.textContent='本机草稿存储不可用，可能无法恢复。请先复制文字。';
    warning.scrollIntoView({block:'nearest'});
  });
  const preference='hdy-companion-links-'+scope;
  let suggest=true,refreshTimer;
  try{suggest=localStorage.getItem(preference)!=='off';}catch{/* 本次打开仍可切换 */}
  function close(){
    clearTimeout(refreshTimer);
    work?.abort();
    session?.abort();
    draft=warning=work=session=source=ids=extra=all=editor=listing=status=tabs=prompt=speaking=null;
    dirty=busy=false;
    picking=null;
    dialog.close();
    dialog.replaceChildren();
  }
  function back(){
    if(!dialog.open)return false;
    const said=!prompt&&unsaid();
    if(prompt)cancelPrompt();
    else if(busy&&dirty)return true;
    else if(said)confirmAction(said+'，现在关掉，这段话就没有了。'+(dirty?'打的字会留作草稿。':''),'仍然关闭',close);
    else if(busy)close();
    else if(dirty){
      confirmAction('还没有保存，是否放弃这次修改？','放弃修改',()=>{draft.remove();close();});
      if(!warning.textContent)prompt.append(button('保留草稿并关闭',close,'line'));
    }
    else close();
    return true;
  }
  const unsaid=()=>speaking?.pending()||'';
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
  const mine=note=>ids?.includes(note.source.bookId);
  function tab(which){
    const writing=which==='写想法';
    editor.hidden=!writing;
    listing.hidden=writing;
    tabs.firstChild.hidden=!writing;
    for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===which));
    if(!writing){
      const whole=which==='全部笔记';
      const shown=all.filter(n=>whole||mine(n)),bar=materials(which,shown);
      listing.replaceChildren(...(bar?[bar]:[]),...shown.map(card));
      if(picking){dialog.scrollTop=0;return;}
      for(const saved of drafts.list()){
        if(!whole&&!mine(saved.note))continue;
        listing.prepend(button('继续草稿 · '+citation(saved.note.source),()=>write(saved.note,saved),'control'));
      }
      const more=!whole&&extra?.();
      if(more)listing.append(more);
      const line=whole&&syncLine(synced?.());
      if(line)listing.append(el('p',line,'muted sync-line'));
      if(!listing.childElementCount)listing.append(el('p','还没有笔记。在书里选中文字，点「划线」或「写想法」就会留在这里。','muted'));
    }
    dialog.scrollTop=0;
  }
  function guard(action){
    const said=unsaid();
    if(said)confirmAction(said+'，现在离开，这段话就没有了。','仍然离开',action);
    else if(dirty)confirmAction('当前草稿还没保存，放弃后继续吗？','放弃并继续',()=>{draft.remove();action();});
    else action();
  }
  function send(note,verify){
    if(dirty){tab('写想法');tell('请先保存正在编辑的笔记，再核对或入库');return;}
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
        tab(tabs.querySelector('[aria-pressed=true]').textContent);
      }
      if(verify)await transfer(signal);
      else confirmAction('确认将以下内容存进生活碎碎念？\n\n'+text,'确认入库',()=>run(transfer));
    });
  }
  function delivery(note){
    if(note.delivery==='saved')return el('small','已入库 · 本机修改不会同步到碎碎念','muted');
    if(note.delivery==='pending')return button('核对入库结果',()=>send(note,true),'line');
    return button('存进碎碎念',()=>send(note,false),'control');
  }
  // 送进素材：本人勾选的才送。走站内已有的两步：先存成一条碎碎念，再引用进「我的素材 · 写作」。AI 写的部分不引用。
  const fit=note=>!!(note.source.quote||note.thought)&&note.material!=='saved';
  function materials(which,shown){
    const bar=el('div',null,'material-bar');
    if(!picking){
      if(!shown.some(fit))return null;
      bar.append(button('选几条送进素材',()=>{picking=new Set();tab(which);},'text-button'));
      return bar;
    }
    const go=button('送进素材',()=>confirmAction('把选中的 '+picking.size+' 条送进工作台「我的素材 · '+material+'」？会带上书名和章节，同时各存成一条生活碎碎念。'+
      (all.some(n=>picking.has(n.id)&&n.ai)?'AI 写的部分也会存进那条碎碎念，标明是 AI 整理的，但不算进素材。':''),'送去',()=>carry(which)),'primary');
    picking.show=()=>{go.textContent=picking.size?'送进素材（'+picking.size+'）':'勾选要送的';go.disabled=!picking.size;};
    picking.show();
    bar.append(go,button('不送了',()=>{picking=null;tab(which);},'line'));
    return bar;
  }
  function tick(note){
    const label=el('label',null,'material-tick'),box=el('input');
    box.type='checkbox';
    box.checked=picking.has(note.id);
    box.onchange=()=>{
      if(box.checked&&picking.size>=10){box.checked=false;return tell('一次最多送 10 条');}
      picking[box.checked?'add':'delete'](note.id);
      picking.show();
    };
    label.append(box,'送这条');
    const why=picking.failed?.get(note.id);
    if(why)label.append(el('small','没送成：'+why,'muted'));
    return label;
  }
  // 一条送不成就说明原因、接着送下一条；登录失效、太频繁、连着两条没有回音才停下。没送成的都还勾着。
  function carry(which){
    const chosen=all.filter(n=>picking.has(n.id)).reverse(),failed=picking.failed=new Map();
    run(async signal=>{
      let done=0,lost=0,why='';
      for(const [i,first] of chosen.entries()){
        tell('正在送第 '+(i+1)+' 条，共 '+chosen.length+' 条…');
        if(!await check(signal)){why='无法确认当前登录';break;}
        let note=first;
        const keep=async change=>{
          try{note=await notes(scope,signal,{note:{...note,...change}});}
          catch(error){
            // 刚好从另一台收到改动。拿最新的那份再记，不然会忘了已经送过。
            const latest=signal.aborted?null:(await notes(scope,signal)).find(n=>n.id===note.id);
            if(!latest)throw error;
            note=await notes(scope,signal,{note:{...latest,...change}});
          }
          all=all.map(n=>n.id===note.id?note:n);
        };
        let result='pending';
        try{
          result=await toMaterial({note,text:entryText(note,citation(note.source)),csrf:ui.readingCsrf(),signal,keep});
          if(!signal.aborted&&result==='saved')await keep({material:'saved'});
        }catch{/* 这一条留着，下次先核对再说 */result='pending';}
        if(signal.aborted)return;
        if(result==='saved'){picking.delete(note.id);done++;lost=0;continue;}
        failed.set(note.id,refusals[result]||refusals.pending);
        lost=result==='pending'?lost+1:0;
        if(result==='denied'||result==='limited'||lost>1){why=failed.get(note.id);break;}
      }
      notebook.changed();
      if(!picking.size)picking=null;
      tab(which);
      const rest=chosen.length-done-failed.size;
      tell([done&&'已送进素材 '+done+' 条。',failed.size&&failed.size+' 条没送成，原因写在那条下面，还勾着，可以再点一次，不会重复。',
        rest&&why+'，还有 '+rest+' 条没送，也还勾着。'].filter(Boolean).join(''));
    });
  }
  function card(note){
    const item=el('article');
    const jump=button(citation(note.source),()=>guard(()=>{close();void locate(note.source); }),'companion-source');
    jump.title='回到书中';
    item.append(el('small',kinds[kindOf(note)]+(note.source.simplified?' · 简体显示':''),'companion-kind'),jump);
    if(note.source.quote)item.append(el('blockquote',note.source.quote));
    if(note.thought)item.append(el('p','我的想法 · '+note.thought));
    if(note.question)item.append(el('p',asked(note)));
    if(note.ai)item.append(el('p','AI 写的 · '+note.ai));
    if(note.material==='saved')item.append(el('small','已送进素材','muted'));
    if(note.twin)item.append(el('p','两台设备同时改过同一条，这是另一份。留哪份由你定。','muted'));
    if(note.pendingChat)item.append(el('p','有一个回答还没取回，点「编辑」自动取回。','muted'));
    const edit=button('编辑',()=>guard(()=>write(note)),'line');
    const remove=button('删除',()=>confirmAction('删除这条笔记？删除后无法恢复。','确认删除',()=>run(async signal=>{
      await notes(scope,signal,{note,remove:true});
      notebook.changed();
      if(signal.aborted)return;
      all=all.filter(n=>n.id!==note.id);
      item.remove();
      tell('已删除');
    })),'line');
    if(note.delivery==='pending')edit.disabled=remove.disabled=true;
    if(picking){if(fit(note))item.append(tick(note));return item;}
    const tools=row(edit,remove);
    if(note.source.quote||note.thought||note.ai)tools.append(delivery(note));
    item.append(tools);
    return item;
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
      const found=related(all,note.id,quote.value+' '+thought.value);
      toggle.hidden=!found.length;
      for(const {note:old,matches} of found){
        const detail=el('details');
        detail.append(el('summary','也写过「'+matches[0]+'」 · '+old.source.title),
          el('small',citation(old.source),'muted'));
        if(old.source.quote)detail.append(el('blockquote',old.source.quote));
        if(old.thought)detail.append(el('p','我的想法 · '+old.thought));
        if(old.ai)detail.append(el('p','AI 写的 · '+old.ai));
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
  function write(savedNote,restored){
    draft=drafts.edit(restored);
    speaking=null;
    work?.abort();
    work=new AbortController();
    const {signal}=work,note={...savedNote};
    clearTimeout(refreshTimer);
    dirty=!!restored;
    editor.dataset.id=note.id;
    const thought=field('我的想法',note.thought,'写下此刻的想法…',12000);
    const quote=field('书中原文',note.source.quote,'可手动摘录，最多 1000 字',2000);
    if(note.source.simplified)quote.input.before(el('small',' · 简体显示','muted'));
    quote.input.readOnly=!note.manual;
    if(quote.input.readOnly&&quote.input.value.length<30)quote.input.rows=2;
    editor.replaceChildren(el('small',citation(note.source),'muted'),...(note.review?[]:[quote.group]));
    const snapshot=()=>({...note,source:{...note.source,quote:quote.input.value},thought:thought.input.value});
    // 只选了原文不算写过。改动已存的笔记、手打的摘录都算。
    const written=()=>note.revision>0||!!(thought.input.value.trim()||note.question&&!note.review||note.ai||note.pendingChat||
      note.manual&&quote.input.value.trim());
    const persist=()=>{
      if(written())return draft.put(snapshot(),'');
      draft.remove();
      return true;
    };
    if(note.question)editor.append(el('p',asked(note),'muted'));
    const answer=el('p',null,'companion-answer');
    const showAnswer=()=>{answer.hidden=!note.ai;answer.textContent=note.ai?'AI 写的 · '+note.ai:'';};
    showAnswer();
    if(restored)tell('已恢复本机草稿');
    const store=then=>run(async signal=>{
      if(!quote.input.value.trim()&&!thought.input.value.trim()&&!note.ai&&(!note.question||note.review))return tell('先写点什么');
      if(Array.from(quote.input.value).length>1000)return tell('摘录最多 1000 字');
      const copy=snapshot();
      if(copy.thought.trim()&&(!copy.kind||copy.kind==='mark'))copy.kind='thought';
      const saved=await notes(scope,signal,{note:copy});
      notebook.changed();
      if(signal.aborted)return;
      draft.remove();
      dirty=false;
      if(then){close();then(saved);return;}
      if(quick){close();ui.notify('已记下');return;}
      all=[saved,...all.filter(n=>n.id!==saved.id)];
      tab(mine(saved)?'本书笔记':'全部笔记');
      tell('已保存');
    });
    // 说的话还没写成字就先不存，免得只存下打的那几个字。实在转不成，由本人决定只存打好的。
    const finish=then=>{
      const said=unsaid();
      if(!said)return store(then);
      if(speaking.working())return tell(said+'，写好了再保存');
      confirmAction(said+'。只保存打好的字吗？这段话就没有了。','只保存打好的字',()=>store(then));
    };
    const save=button('保存',()=>finish(),'primary');
    // 原话先存好，再请书童整理；不点就只留原话。
    const tidyUp=note.review&&!note.ai&&review&&button('保存，再整理成读后感',()=>thought.input.value.trim()||unsaid()?finish(review):tell('先写或说几句'),'line');
    // 嘴上说的原样接在「我的想法」后面，不经 AI 改写。
    if(canSpeak())thought.group.append(speaking=speakButton({signal,check,csrf:()=>ui.readingCsrf(),onText:said=>{
      const input=thought.input;
      input.value=(input.value.trim()?input.value.trimEnd()+'\n':'')+said;
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.scrollTop=input.scrollHeight;
      tell('');
    }}));
    editor.append(thought.group,answer,...(tidyUp?[tidyUp]:[]),save);
    keepVisible(thought.input,save,signal);
    const update=suggestions(note,quote.input,thought.input);
    editor.oninput=event=>{
      if(event.target.localName!=='textarea')return;
      dirty=written();
      persist();
      update();
    };
    tab('写想法');
    // 旧版问到一半的回答，按原编号取回来，不重新提问。
    if(note.pendingChat&&chat){
      tell('正在取回之前的回答…');
      chat.recover(note.pendingChat,{stop:signal,tell:message=>{if(!signal.aborted)tell(message);}}).then(found=>{
        if(signal.aborted)return;
        delete note.pendingChat;
        note.ai=[note.ai,chat.name(found.model)+' · '+new Date(found.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+
          '（北京时间）\n'+found.text].filter(Boolean).join('\n\n');
        dirty=true;
        showAnswer();
        persist();
        tell('回答已取回，点「保存」留下');
      },error=>{if(!signal.aborted)tell(error?.friendly?error.message:'暂时没有取回原来的回答，可稍后再打开');});
    }
    return thought.input;
  }
  let quick=false;
  // write：写这一句的想法，存好就回到书里。list：看这本书的笔记。all：全部笔记。
  function open({view='all',source:pick=null,note=null,books=null,more=null}={}){
    close();
    session=new AbortController();
    source=pick;
    ids=books||(pick?[pick.bookId]:null);
    extra=more;
    quick=view==='write';
    all=[];
    const body=el('div');
    const head=el('header');
    head.append(el('h2',view==='write'?'写想法':'笔记'),button('关闭',back,'control'));
    tabs=row(...['写想法','本书笔记','全部笔记'].map(name=>button(name,()=>guard(()=>{dirty=false;picking=null;tell('');tab(name);}))));
    tabs.hidden=true;
    tabs.children[1].hidden=!ids;
    editor=el('section');
    listing=el('section');
    status=el('p','读取笔记…','companion-status');
    status.setAttribute('role','status');
    warning=el('p',null,'companion-status');
    warning.setAttribute('role','alert');
    body.append(head,tabs,status,warning,editor,listing);
    dialog.append(body);
    dialog.showModal();
    run(async signal=>{
      // 书签在目录里看和取消，不混进笔记。
      try{all=(await notes(scope,signal)).filter(note=>kindOf(note)!=='bookmark');}
      catch{if(!signal.aborted)warning.textContent='本机笔记暂时无法读取，请先复制草稿';}
      if(signal.aborted)return;
      tabs.hidden=quick;
      tell('');
      if(!quick)return tab(ids?'本书笔记':'全部笔记');
      const recent=!note&&drafts.list().find(({note:old})=>old.source.bookId===source.bookId&&old.source.quote===source.quote&&
        old.source.chapter===source.chapter&&old.source.paragraph===source.paragraph);
      const input=recent?write(recent.note,recent):write(note||{id:crypto.randomUUID(),revision:0,source,thought:'',ai:'',kind:'thought',
        created:Date.now(),manual:!source.quote});
      queueMicrotask(()=>{if(!signal.aborted)input.focus();});
    });
  }
  return {open,back,close,get active(){return dialog.open;}};
}
