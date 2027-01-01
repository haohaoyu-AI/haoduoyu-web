import {webRequest} from '../web-request.mjs';
import {guideQuestion,guideRows,selectedRows} from './reading-guide.mjs';
import {el} from './common.mjs';
import {sentences} from './translation.mjs';

const question='逐句翻译。摘录里每行是一句原文，行首有【编号】。把每句译成易懂的现代汉语，保留语气和细节。只按顺序输出【编号】译文，每行一句，沿用编号，不抄原文、不合并、不加解释。';
function translationPreference({supplement,custom,level}){
  return '翻译深度：'+level+'。不联网，不剧透。'+(supplement&&custom&&!webRequest(custom)?'仅调整译文表达，不改变格式：'+custom:'');
}
export function translations(text,count,final=true){
  const rows=text.trimStart().split(/\r?\n/u),out=[];
  if(!final)rows.pop();
  for(const line of rows){
    if(!line.trim())continue;
    const m=/^【(\d+)】\s*(.+)$/u.exec(line.trim());
    if(!m||+m[1]!==out.length+1||out.length>=count)return null;
    out.push(m[2]);
  }
  return final&&out.length!==count?null:out;
}
const idleTitle='陪读（T）· 长按选模式',busyTitle='正在陪读，点一下或按 T 关闭';
// 只处理屏幕里停下来的句子。切章节、关掉或离开书时，旧的应答不能再动页面。
export function inlineTranslation({chat,text,button,notify,screen,layout,context,settings,enrich,follow,attend}){
  let paused=false,active=false,controller,timer,busy=false,failed=false;
  const bad=new Set();
  function reset(leave=false){
    clearTimeout(timer);
    controller?.abort();
    controller=null;
    busy=failed=false;
    if(leave){paused=false;active=false;bad.clear();}
    attend(active);
    button.setAttribute('aria-pressed',String(active));
    button.removeAttribute('aria-busy');
    button.title=paused?'已暂停 · 长按继续':idleTitle;
    button.toggleAttribute('data-paused',paused);
  }
  function prepare(){
    for(const p of text.querySelectorAll('p')){
      if(!active){p.textContent=p.textContent;continue;}
      const spans=sentences(p.textContent).map(s=>el('span',s,'sentence'));
      p.replaceChildren(...spans);
    }
  }
  function schedule(delay=320){
    if(!active||paused||failed||busy)return;
    clearTimeout(timer);
    timer=setTimeout(request,delay);
  }
  function visible(){
    const area=screen();
    if(!area)return [];
    const {lines,first,top,bottom}=area,batch=[];
    let size=0;
    for(let i=first;i<lines.length&&lines[i].getBoundingClientRect().top<bottom;i++){
      for(const span of lines[i].children){
        if(span.hasAttribute('data-covered')||!span.textContent.trim())continue;
        const rect=span.getBoundingClientRect();
        if(rect.top>=bottom)return batch;
        if(rect.bottom<=top)continue;
        size+=span.textContent.length;
        if(batch.length&&(size>1500||batch.length>=16))return batch;
        batch.push(span);
      }
    }
    return batch;
  }
  async function request(){
    if(!active||paused||busy||failed)return;
    const batch=visible();
    if(!batch.length)return;
    const prefs=settings(),pure=prefs.mode==='自选'&&prefs.chosen.length===1&&prefs.chosen[0]==='逐句翻译';
    let quote=batch.map((span,i)=>{
      const marked='【'+(i+1)+'】'+span.textContent.trim();
      if(pure)return marked;
      return (span.previousElementSibling?'':'段首 ')+marked+(span.nextElementSibling?'':' （段末）');
    }).join('\n');
    // 补上前两段及本段已读的句尾，免得跨屏后只看到转折的后半句。绝不附后文。
    if(!pure){
      const first=batch[0],p=first.parentElement,prev=p.previousElementSibling;
      const lead=[prev?.previousElementSibling,prev].filter(node=>node?.matches('p')).map(node=>node.textContent);
      let prefix='';
      for(let node=first.previousElementSibling;node&&prefix.length<400;node=node.previousElementSibling)prefix=node.textContent+prefix;
      const before=[...lead,prefix].join(' ').trim().slice(-400).replace(/[【】]/gu,'');
      if(before)quote='前文（仅供理解）：'+before+'\n'+quote;
    }
    if(quote.length>4000){failed=true;return notify('这句过长，请选一小段问书童');}
    const mine=controller=new AbortController(),{signal}=mine;
    busy=true;
    button.setAttribute('aria-busy','true');
    button.title=busyTitle;
    const fields={...context(pure),quote,question:pure?question+translationPreference(prefs):guideQuestion(prefs)};
    const cacheKey=JSON.stringify(fields);
    let shown=[];
    function render(rows){
      if(!active||!rows||signal.aborted||controller!==mine||!text.contains(batch[0]))return;
      if(rows.length===shown.length&&rows.every((v,i)=>v===shown[i]))return;
      layout(()=>{
        batch.forEach((span,i)=>{
          span.toggleAttribute('data-covered',i<rows.length);
          for(const old of span.querySelectorAll('.guide-note'))old.remove();
          delete span.dataset.gloss;
          delete span.dataset.kind;
          if(!rows[i])return;
          const items=pure?[{kind:'译',text:rows[i]}]:[rows[i]].flat();
          if(!pure)span.dataset.kind=items[0].kind;
          span.dataset.gloss=pure?rows[i]:items.map(item=>item.kind+' · '+item.text).join('｜');
          // 只在属性里放讲解，保持正文选区和位置不变。
          for(const {kind,text:content} of items){
            const note=el('button',null,'guide-note');
            note.append(el('i'));
            note.dataset.label=kind;
            if(!pure&&prefs.mode==='自选')note.dataset.category=kind;
            note.type='button';
            note.dataset.heading=({译:'逐句翻译',解:'段落讲解',拓:'知识拓展',引:'知识拓展',理:'段落讲解',思:'启发'})[kind]||'逐句翻译';
            note.dataset.note=content;
            note.setAttribute('aria-label','追问 · '+note.dataset.heading+' · '+note.dataset.note);
            note.onclick=event=>{
              event.stopPropagation();
              const p=span.parentElement;
              let start=0;
              for(let node=span.previousElementSibling;node;node=node.previousElementSibling)start+=node.textContent.length;
              const {chapterTitle}=context(pure);
              follow({paragraph:Array.prototype.indexOf.call(text.querySelectorAll('p'),p),start,
                quote:span.textContent,gloss:pure?content:kind+' · '+content,chapterTitle});
            };
            span.append(note);
          }
        });
        shown=rows;
      });
    }
    try{
      const own=!pure&&['cli-astra','cli-sol'].includes(chat.model())&&enrich(fields);
      const answer=await chat.ask(own?.fields||fields,{stop:signal,fresh:bad.has(cacheKey),
        cancelOnAbort:!pure,privateAnswer:!!own,consent:own?.consent,
        grow:part=>{if(pure)render(translations(part,batch.length,false));}});
      if(!active||signal.aborted||controller!==mine)return;
      const parsed=translations(answer.text,batch.length);
      const rows=pure?parsed:prefs.mode==='智能'?guideRows(parsed):
        selectedRows(parsed,prefs.chosen,batch.map(span=>!span.nextElementSibling));
      if(!rows){
        bad.add(cacheKey);
        throw new Error('回答和原句没对齐，请重开陪读');
      }
      bad.delete(cacheKey);
      render(rows);
    }catch(error){
      if(!active||signal.aborted||controller!==mine)return;
      render([]);
      failed=true;
      notify(error.message||'陪读中断，请重开陪读');
    }finally{
      if(controller===mine){
        controller=null;
        if(!signal.aborted){
          button.removeAttribute('aria-busy');
          button.title=idleTitle;
          busy=false;
          if(active)schedule();
        }
      }
    }
  }
  function toggle(){
    paused=false;
    active=!active;
    reset();
    layout(prepare,true);
    if(active){notify('陪读使用小书童的订阅额度 · 长按「伴」可设置');schedule();}
  }
  function refresh(){
    if(!active)return;
    reset();
    layout(prepare,true);
    schedule();
  }
  function pause(){
    paused=!paused;
    reset();
    schedule();
  }
  return {reset,prepare,schedule,toggle,refresh,pause,paused:()=>paused,enabled:()=>active};
}
