import {backgroundBatch,chapterGuide,detachedChapter} from './chapter-guide.mjs';
import {webRequest} from '../web-request.mjs';
import {guideQuestion} from './reading-guide.mjs';
import {numbered,decodeRow,quoteFor,rowKeys,cacheRows} from './inline-results.mjs';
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
// 先处理视口，再补齐本章。切章节、关掉或离开书时，旧的应答不能再动页面。
export function inlineTranslation({chat,text,button,notify,screen,layout,context,settings,enrich,follow,attend,cacheScope,archive,ahead,display}){
  let chapter,nextChapter,replacing;
  let restoring=false,paused=false,active=false,controller,timer,pending=[],attempts=new WeakMap();

  function reset(leave=false){
    clearTimeout(timer);
    controller?.abort();
    controller=null;
    pending=[];
    if(leave){chapter=nextChapter=replacing=null;restoring=paused=false;active=false;}
    attend(active);
    button.setAttribute('aria-pressed',String(active));
    button.removeAttribute('aria-busy');
    button.title=paused?'已暂停 · 长按继续':idleTitle;
    button.toggleAttribute('data-paused',paused);
  }
  function prepare(){
    attempts=new WeakMap();
    for(const p of text.querySelectorAll('p')){
      if(!active){p.textContent=p.textContent;continue;}
      const spans=sentences(p.textContent).map(s=>el('span',s,'sentence'));
      p.replaceChildren(...spans);
    }
    replacing=null;
    chapter=active&&archive&&chapterGuide(text,cacheScope(),archive);
    nextChapter=null;
  }
  function schedule(delay=320){
    if(!active||paused)return;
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
        if(attempts.get(span)>=2||span.hasAttribute('data-covered')||!span.textContent.trim())continue;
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
  function retry(){
    chapter?.retry();nextChapter?.retry();
    attempts=new WeakMap();
    schedule(0);
  }
  async function request(){
    if(!active||paused)return;
    const scope=cacheScope?.();
    if(cacheScope&&!scope){
      reset(true);
      layout(prepare,true);
      return;
    }
    const visibleRows=visible();
    const retries=visibleRows.filter(span=>attempts.has(span));
    let batch=retries.length?retries:visibleRows;
    if(controller){
      if((chapter&&!batch.length)||batch.some(span=>pending.includes(span)))return;
      reset();
    }
    if(!batch.length&&(!chapter||restoring||!screen()))return;
    const prefs=settings(),pure=prefs.mode==='自选'&&prefs.chosen.length===1&&prefs.chosen[0]==='逐句翻译';
    let target=chapter;
    const background=!batch.length;
    if(background){
      const lines=prefs.preload!==false&&ahead();
      if(lines&&!nextChapter)nextChapter=chapterGuide(detachedChapter(lines.map(display)),{...scope,chapter:scope.chapter+1},archive);
      ({target,batch}=backgroundBatch(chapter,lines&&nextChapter||null,attempts));
    }
    if(!batch.length)return;
    pending=batch;
    const next=target&&target===nextChapter;
    const base={...context(pure,next),question:pure?question+translationPreference(prefs):guideQuestion(prefs)};
    const mine=controller=new AbortController(),{signal}=mine;
    button.setAttribute('aria-busy','true');
    button.title=busyTitle;
    const model=chat.model();
    const valid=()=>active&&controller===mine&&!signal.aborted&&(target?.root||text).contains(batch[0])&&
      (!model||chat.model()===model)&&JSON.stringify(scope)===JSON.stringify(cacheScope?.());
    function render(results,saved=false){
      if(!results.length||!valid())return;
      if(next){for(const [span] of results)span.dataset.covered="";return;}
      layout(()=>{
        results.forEach(([span,row])=>{
          span.setAttribute('data-covered','');
          if(row===null)return;
          const simple=pure;
          const items=saved?row:simple?[{kind:'译',text:row}]:[row].flat();
          if(prefs.mode==='混合'){
            // 同批或跨批都只比对紧邻的已显示补充，绝不省略译文。
            const previous=span.previousElementSibling||span.parentElement.previousElementSibling?.lastElementChild;
            const shown=new Set(Array.from(previous?.querySelectorAll('.guide-note')||[],n=>n.dataset.note));
            for(let i=items.length-1;i>=0;i--)if(items[i].kind!=='译'&&shown.has(items[i].text))items.splice(i,1);
            if(!items.length)return;
          }
          if(!simple)span.dataset.kind=items[0].kind;
          span.dataset.gloss=simple?items[0].text:items.map(item=>item.kind+' · '+item.text).join('｜');
          // 只在属性里放讲解，保持正文选区和位置不变。
          for(const {kind,text:content} of items){
            const note=el('button',null,'guide-note');
            note.append(el('i'));
            note.dataset.label=kind;
            if(!simple&&prefs.mode!=='智能')note.dataset.category=kind;
            note.type='button';
            note.dataset.heading=({音:'字音词义',译:'逐句翻译',解:'段落讲解',拓:'知识拓展',引:'知识拓展',理:'段落讲解',思:'启发'})[kind]||'逐句翻译';
            note.dataset.note=content;
            note.setAttribute('aria-label','追问 · '+note.dataset.heading+' · '+note.dataset.note);
            note.onclick=event=>{
              event.stopPropagation();
              const p=span.parentElement;
              let start=0;
              for(let node=span.previousElementSibling;node;node=node.previousElementSibling)start+=node.textContent.length;
              const {chapterTitle}=context(pure);
              follow({paragraph:Array.prototype.indexOf.call(text.querySelectorAll('p'),p),start,
                kind,quote:span.textContent,gloss:simple?content:kind+' · '+content,chapterTitle});
            };
            span.append(note);
          }
        });
      });
    }
    let missing=batch,deadline,delay=background?1100:320,preview=[],lease;
    function clearPreview(){
      for(const span of preview){
        span.querySelector('.guide-note')?.remove();
        delete span.dataset.gloss;
      }
      preview=[];
    }
    function grow(part){
      if(background||!pure||!valid())return;
      const rows=translations(part,batch.length,false);
      if(!rows||rows.some(row=>row==='略'||/【\d+】/u.test(row))){
        if(preview.length)layout(clearPreview);
        return;
      }
      if(rows.length===preview.length)return;
      layout(()=>{
        clearPreview();
        preview=batch.slice(0,rows.length);
        preview.forEach((span,i)=>{
          const note=el('button',null,'guide-note');
          note.disabled=true;
          note.dataset.label='译';
          note.dataset.note=span.dataset.gloss=rows[i];
          span.append(note);
        });
      });
    }
    signal.addEventListener('abort',clearPreview,{once:true});
    function fail(){
      let skipped=false;
      for(const span of missing){
        const n=(attempts.get(span)||0)+1;
        attempts.set(span,n);
        if(n>=2)skipped=true;
      }
      if(skipped)notify('部分陪读暂时跳过，重新开启可重试');
      else delay=700;
    }
    try{
      const personal=!pure&&['cli-astra','cli-sol'].includes(model);
      const fields={...base,quote:quoteFor(batch,pure)};
      // 整章任务只发送书中原文。授权的个人联想留在主动追问中。
      const own=!target&&personal&&enrich(fields);
      if(target){
        lease=await target.reserve(batch,restoring,prefs,target===replacing);
        if(!valid())return;
        if(lease.disabled){reset(true);layout(prepare,true);return;}
        if(lease.hits){
          const hits=batch.flatMap((span,i)=>{
            const row=lease.hits[i];
            return row?[[span,row.length?row:null]]:[];
          });
          render(hits,true);
          delay=hits.length?60:lease.busy?2400:null;
          return;
        }
      }

      const keys=own||target?[]:await rowKeys(scope,model,base,prefs,batch);
      if(!valid())return;
      if(keys.length){
        const cache=cacheRows(),hits=[];
        missing=batch.filter((span,i)=>{
          const row=decodeRow(cache.get(keys[i]),pure,prefs,!span.nextElementSibling);
          if(row===undefined)return true;
          hits.push([span,row]);
          return false;
        });
        render(hits);
        if(hits.length)return; // 讲解撑高正文后重新量视口。
      }
      if(restoring){delay=null;return;}
      if(fields.quote.length>4000){
        attempts.set(batch[0],2);
        notify('这句过长，请选一小段问书童');
        return;
      }
      const timeout=new Promise((_,reject)=>{
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
        deadline=setTimeout(()=>reject(new Error('陪读超时')),45000);
      });
      const answer=await Promise.race([chat.ask(own?.fields||fields,{stop:signal,grow,fresh:true,
        cancelOnAbort:true,privateAnswer:!!own,consent:own?.consent}),timeout]);
      if(!valid())return;
      if(preview.length)layout(clearPreview);
      if(own?.consent&&!own.consent.valid()||model&&answer.model&&answer.model!==model)return fail();
      const values=numbered(answer.text,batch.length),results=[],entries=[];
      missing=batch.filter((span,i)=>{
        const value=values.get(i),row=decodeRow(value,pure,prefs,!span.nextElementSibling);
        if(row===undefined)return true;
        results.push([span,row]);
        if(keys[i])entries.push([keys[i],value]);
        return false;
      });
      if(lease?.finish){
        const rows=batch.map(span=>{
          const row=results.find(([s])=>s===span)?.[1];
          return row===undefined?null:row===null?[]:pure?[{kind:'译',text:row}]:[row].flat();
        });
        const saved=await lease.finish(rows);
        lease=null;
        if(!valid())return;
        if(saved.disabled){reset(true);layout(prepare,true);return;}
        if(!saved.ok){delay=null;return;}
      }
      render(results);
      if(entries.length&&valid())cacheRows(entries);
      if(missing.length)fail();
    }catch(error){
      if(valid()){
        if(error.offline)delay=null;
        else{
          fail();
          if(background)delay=5000;
        }
      }
      mine.abort();
    }finally{
      if(lease?.finish)void Promise.resolve(lease.finish(batch.map(()=>null))).catch(()=>{});
      clearTimeout(deadline);
      clearPreview();
      if(controller===mine){
        controller=null;
        pending=[];
        button.removeAttribute('aria-busy');
        button.title=paused?'已暂停 · 长按继续':idleTitle;
        if(delay!==null)schedule(delay);
      }
    }
  }
  function restore(){
    active=restoring=true;
    paused=false;
  }
  function resumeOnScroll(){
    if(!active||!restoring)return;
    restoring=false;
    schedule();
  }
  function toggle(){
    restoring=false;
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
    restoring=false;
    paused=!paused;
    reset();
    schedule();
  }
  function annotations(){
    const area=screen(),index=cacheScope?.()?.chapter;
    const lines=Array.from(text.querySelectorAll('p'));
    return Array.from(text.querySelectorAll('[data-covered][data-gloss]')).filter(span=>{
      const rect=span.getBoundingClientRect();
      return rect.bottom>(area?.top??0)&&rect.top<(area?.bottom??innerHeight);
    }).map(span=>({chapter:index,paragraph:lines.indexOf(span.parentElement),quote:span.textContent,gloss:span.dataset.gloss,
      items:Array.from(span.querySelectorAll('.guide-note'),note=>({kind:note.dataset.label,text:note.dataset.note}))}));
  }
  async function clear(regenerate){
    const old=chapter;
    if(!old)return;
    restoring=false;
    if(regenerate){
      paused=false;
      refresh();
      replacing=chapter;
      notify('正在重新陪读，失败时保留已保存的译注');
      return;
    }
    paused=true;
    reset();
    try{
      await old.clear();
      if(old!==chapter)return;
      refresh();
      notify('本章已清除，继续后重新生成');
    }catch{if(old===chapter)notify('清除失败，请稍后再试');}
  }
  const progress=()=>chapter&&[chapter.progress(),nextChapter?.progress()];
  function preload(enabled){
    if(!enabled&&pending.length&&nextChapter?.root.contains(pending[0]))reset();
    if(!enabled)nextChapter=null;
    schedule();
  }
  return {preload,annotations,clear,progress,restore,resumeOnScroll,retry,reset,prepare,schedule,toggle,refresh,pause,paused:()=>paused,enabled:()=>active};
}
