import {el} from './common.mjs';
import {sentences} from './translation.mjs';

const question='逐句翻译。摘录里每行是一句原文，行首有【编号】。把每句译成易懂的现代汉语，保留语气和细节。只按顺序输出【编号】译文，每行一句，沿用编号，不抄原文、不合并、不加解释。';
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
const idleTitle='逐句翻译（T）',busyTitle='正在逐句翻译，点一下或按 T 关闭';
// 只译屏幕里停下来的句子。切章节、关掉或离开书时，旧的应答不能再动页面。
export function inlineTranslation({chat,text,button,notify,screen,layout,context}){
  let active=false,controller,timer,busy=false,failed=false;
  const bad=new Set();
  function reset(leave=false){
    clearTimeout(timer);
    controller?.abort();
    controller=null;
    busy=failed=false;
    if(leave){active=false;bad.clear();}
    button.setAttribute('aria-pressed',String(active));
    button.removeAttribute('aria-busy');
    button.title=idleTitle;
  }
  function prepare(){
    for(const p of text.querySelectorAll('p')){
      if(!active){p.textContent=p.textContent;continue;}
      const spans=sentences(p.textContent).map(s=>el('span',s,'sentence'));
      p.replaceChildren(...spans);
    }
  }
  function schedule(delay=320){
    if(!active||failed||busy)return;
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
        if(span.hasAttribute('data-gloss')||!span.textContent.trim())continue;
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
    if(!active||busy||failed)return;
    const batch=visible();
    if(!batch.length)return;
    const quote=batch.map((span,i)=>'【'+(i+1)+'】'+span.textContent.trim()).join('\n');
    if(quote.length>4000){failed=true;return notify('这句过长，请选一小段问书童');}
    const mine=controller=new AbortController(),{signal}=mine;
    busy=true;
    button.setAttribute('aria-busy','true');
    button.title=busyTitle;
    let shown=0;
    function render(rows){
      if(!active||!rows||signal.aborted||controller!==mine||!text.contains(batch[0]))return;
      if(rows.length===shown&&rows.every((v,i)=>batch[i].dataset.gloss===v))return;
      layout(()=>{
        rows.forEach((s,i)=>batch[i].dataset.gloss=s);
        for(let i=rows.length;i<shown;i++)delete batch[i].dataset.gloss;
        shown=rows.length;
      });
    }
    try{
      const answer=await chat.ask({...context(),quote,question},{stop:signal,fresh:bad.has(quote),
        grow:part=>render(translations(part,batch.length,false))});
      if(!active||signal.aborted||controller!==mine)return;
      const rows=translations(answer.text,batch.length);
      if(!rows){
        bad.add(quote);
        throw new Error('译文和原句没对齐，请重开逐句翻译');
      }
      bad.delete(quote);
      render(rows);
    }catch(error){
      if(!active||signal.aborted||controller!==mine)return;
      render([]);
      failed=true;
      notify(error.message||'翻译中断，请重开逐句翻译');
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
    active=!active;
    reset();
    layout(prepare,true);
    if(active){notify('只翻译当前屏幕，使用小书童的订阅额度');schedule(0);}
  }
  return {reset,prepare,schedule,toggle,enabled:()=>active};
}
