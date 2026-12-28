// 小书童：选中一句点「问书童」，在旁边（电脑）或下方（手机）打开，不离开正文。
// 打开时只处理这一句；段落、本章、典故、引申、追问都要本人再点一下才生成。
import {el,button,closeIcon} from './common.mjs';
import {nearby} from './known.mjs';

const short='先直接给结果，再用一两句点出难懂的地方。总共不超过 200 字，不用 Markdown 符号。';
export const prompts={
  ask:'请处理摘录里选中的这句：文言文就译成白话，外文就译成中文，现代文就解释它在说什么。'+short,
  word:word=>'「'+word+'」在这里怎么读、什么意思？第一行只写读音（中文用带声调的拼音，外文用音标），第二行写在这句里的意思，第三行写平常的意思。不超过 120 字，不用 Markdown 符号。',
  words:'挑出摘录里生僻、容易读错或有特别含义的字词，每行一个，写成「词：读音，意思」，最多 8 个。没有就直说没有。不用 Markdown 符号。',
  part:'用两三句话说清摘录这一段的大意。不用 Markdown 符号。',
  chapter:'摘录是这一章的正文。先用一句话总括，再按原文顺序列三到五个要点，每点一行。只根据这里给出的文字，不补充后面的情节。不用 Markdown 符号。',
  marks:'摘录只是读者在这一章画的线，不是全文。根据这些划线，说说读者关注了什么、它们讲了什么。不要说成整章的内容，也不要猜没画到的部分。不超过 200 字，不用 Markdown 符号。',
  story:'说明摘录里出现的人物、地名、典故或引用，每条一行：是什么，在这里起什么作用。没有就直说没有，不确定就说不确定，不提后面的情节。不用 Markdown 符号。',
  link:'摘录里先是读者选中的这句，后面是他以前在别的书里划过的句子。用两三句话说说它们有什么相通或不同，点明说的是哪一本。只比较给出的句子，看不出关系就直说。不超过 200 字，不用 Markdown 符号。',
  who:(name,count)=>'摘录是读者已经读过的部分里提到「'+name+'」的几处（一共 '+count+' 段）。说明它是谁或是什么地方、和主要人物是什么关系、到目前为止做过什么。'+
    '只根据摘录，不用你知道的后文，不剧透。摘录里看不出来就直说看不出来。不超过 150 字，不用 Markdown 符号。',
  more:'由选中的这句引申两三点：它能联系到什么道理、作品或现实里的事。每点一行，写明是延伸，不是原文的意思。不用 Markdown 符号。'
};
// 模型偶尔还是会带上星号和井号，显示前去掉，内容不动。
export const tidy=text=>text.replace(/\r\n?/g,'\n').replace(/^\s{0,3}#{1,6}\s+/gm,'').replace(/\*\*([^*\n]+)\*\*/g,'$1')
  .replace(/^(\s*)[*-]\s+/gm,'$1· ').replace(/`([^`\n]+)`/g,'$1').replace(/\n{3,}/g,'\n\n').trim();

const stamp=at=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）';
export function createTutor({ui,chat,notebook,library,jump,around=change=>change()}){
  const box=el('aside',null,'tutor');
  box.setAttribute('role','dialog');
  box.setAttribute('aria-label','小书童');
  box.hidden=true;
  ui.app.append(box);
  let now=null,session=null;

  function close(){
    if(box.hidden)return false;
    session?.abort();
    session=now=null;
    around(()=>{
      box.hidden=true;
      box.replaceChildren();
      delete ui.app.dataset.tutor;
    });
    return true;
  }
  const passage=()=>{
    const {quote,context}=now;
    return context&&context!==quote&&context.length<=2000?'选中的话：'+quote+'\n所在段落：'+context:quote;
  };
  // 一个问题一张卡。失败时留在原处，由本人决定重试或换模型。
  function card(title,build,{question='',open=true,below,keep:instead,after}={}){
    const {signal}=session,here=now;
    const node=el('section',null,'answer'),head=el('h3',title),body=el('p',null,'answer-text'),tools=el('div',null,'answer-tools');
    const state=el('p','…','answer-wait');
    state.setAttribute('role','status');
    node.append(head,state,body,tools);
    if(typeof below==='function')void Promise.resolve(below()).then(extra=>{if(extra&&!signal.aborted)node.append(extra);},()=>{});
    else if(below)node.append(below);
    list.append(node);
    if(!open)node.scrollIntoView({block:'nearest',behavior:'smooth'});
    async function run(fresh=false){
      state.hidden=false;
      state.textContent='…';
      body.textContent='';
      tools.replaceChildren();
      try{
        const fields=await build();
        const answer=await chat.ask({title:here.source.title.slice(0,300),chapterTitle:here.source.chapterTitle.slice(0,300),...fields},
          {stop:signal,fresh,tell:message=>{state.textContent=message;}});
        if(signal.aborted)return;
        state.hidden=true;
        const text=tidy(answer.text);
        body.textContent=text;
        here.answers.push({question:question||title,text});
        let keep=button('存进摘抄',async()=>{
          keep.disabled=true;
          try{
            await notebook.save({source:here.source,thought:'',kind:'excerpt',question:question||title,
              ai:chat.name(answer.model)+' · '+stamp(answer.at)+'\n'+text});
            keep.textContent='已存，标明是 AI 写的';
          }catch(error){keep.disabled=false;ui.notify(error.message);}
        });
        if(instead)keep=button(instead.label,()=>instead.done(text),'go-on');
        // 结果要放回原来那条笔记的，放好再说。
        if(after){
          keep=el('small','正在放进这条笔记…');
          const put=()=>after(chat.name(answer.model)+' · '+stamp(answer.at)+'\n'+text)
            .then(()=>{keep.replaceChildren('已放进这条笔记，标明是 AI 写的');},error=>{
              if(!signal.aborted)keep.replaceChildren(error.message+' ',button('再放一次',()=>void put(),'text-button'));});
          void put();
        }
        tools.append(keep,button('复制',()=>ui.copy(text)),button('重新回答',()=>run(true)));
        const sent=el('details');
        sent.append(el('summary','发送了什么'),el('p',fields.quote.length>600?fields.quote.slice(0,600)+'……（共 '+fields.quote.length+' 字）':fields.quote),el('p',fields.question));
        tools.append(sent);
      }catch(error){
        if(signal.aborted)return;
        state.textContent=error?.friendly?error.message:'网络不稳，没有取到回答，请再试一次';
        if(!error?.lost)tools.append(button('再试一次',()=>run()));
        // 过了四分钟还查不到，由本人决定要不要重新问，页面自己不重发。
        else if(error.forget)tools.append(button('重新问一次',()=>{error.forget();void run();}));
        showModels();
      }
    }
    void run();
    return node;
  }
  // 人物和地名：前面在哪出现过由本机查，能点回原文；是谁、什么关系再请书童说。
  function whoChip(name,{find,jump}){
    const chip=button('这是谁 / 哪里',()=>{
      chip.disabled=true;
      const {count,spots}=find(name),places=el('div',null,'spots');
      if(!count){
        const node=el('section',null,'answer');
        node.append(el('h3',name),el('p','读过的部分里没有找到「'+name+'」。','answer-text'));
        list.append(node);
        return;
      }
      places.append(el('small',count>1?'记下读过的部分里有 '+count+' 段提到'+(count>spots.length?'，列出最早和最近的 '+spots.length+' 处':''):'记下读过的部分里只有这一处'));
      for(const spot of spots){
        const go=button('',()=>jump(spot),'spot');
        go.append(el('b',spot.title),el('span',spot.text));
        places.append(go);
      }
      card(name,()=>({quote:spots.map(s=>'【'+s.title+'】'+s.text).join('\n'),question:prompts.who(name,count)}),{question:name+'是谁',open:false,below:places});
    });
    return chip;
  }
  // 别的书里划过的相近句子：只在本机比对真实的划线。要不要请书童说说关系，再点一下。
  function linkChip(source){
    const chip=button('别处划过的',async()=>{
      chip.disabled=true;
      const {signal}=session,node=el('section',null,'answer'),places=el('div',null,'spots');
      node.append(el('h3','别的书里划过的相近句子'),places);
      list.append(node);
      let found;
      try{found=nearby(await library(source),source.quote);}
      catch{found=null;}
      if(signal.aborted)return;
      if(!found?.length){places.append(el('p',found?'没有找到相近的划线。':'这次没有读出以前的划线，请再试一次','answer-text'));if(!found)chip.disabled=false;return;}
      for(const line of found){
        const go=button('',()=>{if(innerWidth<=760)close();jump(line.source);},'spot');
        go.append(el('b','《'+line.title+'》'+(line.date?' · '+line.date:'')),el('span',line.text));
        if(line.thought)go.append(el('small','我的想法 · '+line.thought));
        places.append(go);
      }
      const ask=button('书童说说有什么关系',()=>{ask.remove();
        card('有什么关系',()=>({quote:'选中的句子：'+source.quote+'\n以前划过的：\n'+found.map(l=>'《'+l.title+'》'+l.text.slice(0,400)).join('\n'),question:prompts.link}),{open:false});},'text-button');
      node.append(ask);
      node.scrollIntoView({block:'nearest',behavior:'smooth'});
    });
    return chip;
  }
  let list,picker;
  function showModels(){
    if(!picker||!now)return;
    const models=chat.models();
    picker.replaceChildren(...models.map(key=>new Option(chat.name(key),key)));
    picker.value=chat.model();
    picker.hidden=models.length<1;
  }
  // kind 为 book 时不对着某一句，是对着整本书已经读过的部分：tools 是能点的几样，start 是一打开就做的那样。
  function open({source,kind='ask',sentence='',context='',chapter,marks,bodyless=false,who,tools=[],start='',background}){
    close();
    session=new AbortController();
    now={source,quote:source.quote,context,answers:[]};
    const head=el('header');
    const grow=button('',()=>{
      const tall=box.toggleAttribute('data-tall');
      grow.setAttribute('aria-label',tall?'收低':'拉高');
    },'tutor-grip');
    grow.setAttribute('aria-label','拉高');
    const shut=button('',()=>close(),'control');
    shut.setAttribute('aria-label','关闭小书童');
    shut.innerHTML=closeIcon;
    head.append(el('h2','小书童'),shut);
    const body=el('div',null,'tutor-body');
    const quote=el('blockquote',source.quote);
    list=el('div',null,'answers');
    list.setAttribute('aria-live','polite');
    const chips=el('div',null,'tutor-chips');
    const once=(label,build)=>{
      const chip=button(label,()=>{chip.disabled=true;card(label,build,{open:false});});
      chips.append(chip);
      return chip;
    };
    const whole=kind==='book';
    if(kind==='word'&&who)chips.append(whoChip(source.quote.trim(),who));
    if(whole)for(const {label,title,build,...more} of tools){
      const chip=button(label,()=>{chip.disabled=true;card(title||label,build,{open:false,question:label,...more});});
      chips.append(chip);
      if(label===start)queueMicrotask(()=>{if(!session?.signal.aborted)chip.click();});
    }
    else if(!bodyless){
      if(context)once('段落大意',()=>({quote:context,question:prompts.part}));
      if(chapter)once(chapter.label,async()=>{
        const text=(await chapter.text()).slice(0,26500);
        if(!text.trim())throw Object.assign(new Error('这里没有可用的文字，没法概括'),{friendly:true,lost:true});
        return {quote:text,question:prompts.chapter};
      });
    }else if(marks?.length)once('本章划线讲什么',()=>({quote:marks.join('\n').slice(0,20000),question:prompts.marks}));
    if(!whole)once('人物典故',()=>({quote:passage(),question:prompts.story}));
    if(!whole)once('引申',()=>({quote:passage(),question:prompts.more}));
    if(!whole&&library)chips.append(linkChip(source));
    const form=el('form',null,'tutor-ask');
    const input=el('textarea');
    input.rows=1;
    input.maxLength=500;
    input.placeholder='接着问…';
    input.setAttribute('aria-label','接着问');
    const send=el('button','问','primary');
    send.type='submit';
    form.append(input,send);
    const submit=()=>{
      const question=input.value.trim();
      if(!question)return;
      input.value='';
      input.style.height='';
      const past=now.answers.slice(-2).map(a=>'问：'+a.question+'\n答：'+a.text.slice(0,1200)).join('\n');
      card(question,async()=>({quote:(whole?(await background?.()||'（还没有读过的正文）'):passage())+(past?'\n前面的问答（回答由 AI 生成）：\n'+past:''),question:question+'\n（回答不超过 300 字，不用 Markdown 符号，不提后面的情节。）'}),{question,open:false});
    };
    form.onsubmit=event=>{event.preventDefault();submit();};
    input.oninput=()=>{input.style.height='auto';input.style.height=Math.min(input.scrollHeight,110)+'px';};
    input.onkeydown=event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();submit();}};
    const foot=el('div',null,'tutor-foot');
    picker=el('select');
    picker.setAttribute('aria-label','用哪个模型回答');
    picker.hidden=true;
    picker.onchange=()=>chat.choose(picker.value);
    foot.append(picker,el('small','走鱼搭子直连的订阅额度'));
    if(!whole)body.append(quote);
    else if(!start&&!bodyless)body.append(el('p','只用你读过的部分回答，后面的不说。','muted'));
    if(bodyless)body.append(el('p','这本书在微信读书里，这里没有正文，只根据你的划线回答。','muted'));
    body.append(list,chips);
    box.replaceChildren(grow,head,body,form,foot);
    box.removeAttribute('data-tall');
    box.hidden=false;
    ui.app.dataset.tutor='open';
    lift();
    const word=source.quote.trim();
    if(whole){chat.load().then(showModels,()=>{});return;}
    if(kind==='word')Array.from(word).length<=12&&!/[，。！？；：、,.;:!?\n]/u.test(word)?
      card('查词',()=>({quote:sentence||(context.length<=1000?context:'')||word,question:prompts.word(word)})):
      card('这段里的字词',()=>({quote:word,question:prompts.words}));
    else card('这句的意思',()=>({quote:passage(),question:prompts.ask}));
    chat.load().then(showModels,()=>{});
  }
  // 有的手机键盘是盖在页面上的，不会让页面变矮。把面板垫高到键盘上方。
  function lift(){
    const seen=window.visualViewport;
    const covered=seen?Math.max(0,Math.round(innerHeight-seen.height-seen.offsetTop)):0;
    box.style.setProperty('--keyboard',covered>60?covered+'px':'0px');
  }
  for(const name of ['resize','scroll'])window.visualViewport?.addEventListener(name,()=>{if(!box.hidden)lift();},{signal:ui.signal,passive:true});
  // 手机上面板从底部升起，正文只剩上半截可见。电脑上在右边，不挡正文。
  function top(){
    if(box.hidden||box.offsetWidth<innerWidth)return Infinity;
    // 面板正在升起时量到的位置偏低，按最终高度算。
    return innerHeight-(parseFloat(box.style.getPropertyValue('--keyboard'))||0)-box.offsetHeight;
  }
  box.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.isComposing){event.preventDefault();event.stopPropagation();close();}
  });
  return {open,close,top,get active(){return !box.hidden;}};
}
