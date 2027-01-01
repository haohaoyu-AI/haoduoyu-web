import {shortTitle} from './short-title.mjs';

const FACET_ORDER=['思','理','解','拓','译','音'];
const ASK_FACETS=['译','音','解','拓'];
const FACET_LABELS={译:'看译文',音:'问读音',解:'细讲意思',拓:'听拓展'};
const STOP_WORDS=new Set([
  '这个','那个','他们','她们','我们','你们','自己','什么','怎么','为什么','因为','所以',
  '但是','可是','然而','不过','如果','虽然','没有','不是','可以','已经','还是','就是',
  '这里','那里','这样','那样','一样','一直','一起','一个','一种','一些','时候','地方',
  '现在','以后','以前','后来','原来','其实','只是','于是','然后','并且','或者','而且',
  '觉得','知道','看到','听到','开始','出来','进去','起来','下去','过来','过去','的话'
]);
const TURN_RE=/(?:^|[，。！？；])([^，。！？；]{0,6}(?:但是|然而|不过|反而|其实|只是|倒是|却)[^，。！？；]{2,20})/u;

function cleanText(text){
  return String(text||'').replace(/\s+/gu,' ').trim();
}

function clip(text,max){
  const chars=Array.from(cleanText(text));
  return chars.length>max?chars.slice(0,max).join('')+'…':chars.join('');
}

function splitClauses(text){
  return cleanText(text)
    .split(/[。！？；!?;…\n]+/u)
    .map(s=>s.trim())
    .filter(s=>s.length>1);
}

function extractPhrase(text,max=16){
  const parts=cleanText(text).split(/[，。！？；：、,.;:!?\n]/u).map(s=>s.trim()).filter(s=>s.length>1);
  const picked=parts.find(s=>Array.from(s).length>4)||parts[0]||cleanText(text);
  return clip(picked.replace(/^[「『“‘"']+|[」』”’"']+$/gu,''),max);
}

function parseFacetString(raw){
  const out=[];
  const text=cleanText(raw);
  if(!text)return out;
  const regex=/(?:^|[\s｜|;；])(思|理|解|拓|译|音)[：:]\s*([^｜|\n]+)/gu;
  let match;
  while((match=regex.exec(text))){
    const body=cleanText(match[2]);
    if(body)out.push({kind:match[1],text:body});
  }
  if(!out.length)out.push({kind:'',text});
  return out;
}

function findSharedClue(prev,curr){
  const a=cleanText(prev),b=cleanText(curr);
  if(!a||!b||a===b)return '';
  const grams=new Set();
  for(const run of b.match(/[\p{Script=Han}]{2,}/gu)||[]){
    const chars=Array.from(run);
    for(let len=Math.min(4,chars.length);len>=2;len--){
      for(let i=0;i<=chars.length-len;i++){
        const word=chars.slice(i,i+len).join('');
        if(!STOP_WORDS.has(word))grams.add(word);
      }
    }
  }
  let best='';
  for(const word of grams){
    if(a.includes(word)&&word.length>best.length)best=word;
  }
  return best;
}

function isSameText(a,b){
  const x=cleanText(a),y=cleanText(b);
  if(!x||!y)return false;
  return x===y||x.includes(y)||y.includes(x);
}

/**
 * 归一化 A 组 parallel.annotations() 返回的当前视口已生成译注，兼容多种字段结构。
 * 不发起任何网络请求。
 */
export function normalizeAnnotations(raw,point){
  const items=[];
  const seen=new Set();
  const push=(kind,text)=>{
    const body=cleanText(text);
    if(!body||body==='略')return;
    const k=FACET_ORDER.includes(kind)?kind:'';
    const key=k+'::'+body;
    if(seen.has(key))return;
    seen.add(key);
    items.push({kind:k,text:body});
  };
  if(point?.gloss){
    for(const item of parseFacetString(point.gloss))push(point.kind||item.kind,item.text);
  }
  if(!Array.isArray(raw)||!raw.length)return items;
  const matching=raw.filter(entry=>{
    if(!entry)return false;
    if(typeof entry==='string')return true;
    if(Number.isInteger(point?.paragraph)&&Number.isInteger(entry.paragraph))return entry.paragraph===point.paragraph;
    if(point?.quote&&entry.quote){
      const a=cleanText(point.quote),b=cleanText(entry.quote);
      return a.includes(b.slice(0,12))||b.includes(a.slice(0,12));
    }
    return true;
  });
  const pool=matching.length?matching:raw.slice(0,2);
  for(const entry of pool){
    if(typeof entry==='string'){
      for(const item of parseFacetString(entry))push(item.kind,item.text);
      continue;
    }
    if(Array.isArray(entry.items)){
      for(const sub of entry.items){
        if(typeof sub==='string'){
          for(const item of parseFacetString(sub))push(item.kind,item.text);
        }else if(sub&&typeof sub==='object'){
          push(sub.kind,sub.text||sub.gloss||sub.value||'');
        }
      }
    }
    for(const k of FACET_ORDER){
      if(typeof entry[k]==='string')push(k,entry[k]);
    }
    if(typeof entry.gloss==='string'){
      for(const item of parseFacetString(entry.gloss))push(entry.kind||item.kind,item.text);
    }else if(typeof entry.text==='string'){
      for(const item of parseFacetString(entry.text))push(entry.kind||item.kind,item.text);
    }
  }
  return items;
}

/**
 * 基于当前原文、已生成译注（思/理/解/拓/译/音）与真实上文/已读笔记线索构建开场内容：
 * - 无有价值材料时 insight 为 null，宁可只给具体问题，不写通用套话
 * - 从译音解拓进入时不重复已展示的译注内容
 * - 仅当存在真实同名、转折或已读笔记线索时才显示前后联系
 * - 2-3 个具体可点问题，不剧透
 */
export function buildOpening({point,annotations=[],previousText='',notes=[],guidePick=null,bookTitle=''}={}){
  const quote=cleanText(point?.quote);
  if(!quote)return null;

  const activePick=guidePick||null;
  const pickKind=FACET_ORDER.includes(activePick?.kind)?activePick.kind:'';
  const pickGloss=cleanText(activePick?.gloss);
  const normalized=normalizeAnnotations(annotations,point);
  const byKind=new Map();
  for(const item of normalized){
    if(item.kind&&!byKind.has(item.kind))byKind.set(item.kind,item.text);
  }

  const clauses=splitClauses(quote);
  const questionClause=clauses.find(s=>/[？?]$/u.test(s));
  const keyPhrase=extractPhrase(quote,16);

  // 1. 副标题与标签
  const titlePart=bookTitle?'《'+shortTitle(bookTitle)+'》':'';
  const chapterPart=cleanText(point?.chapterTitle);
  const subtitle=[titlePart,chapterPart].filter(Boolean).join(' · ');
  const modeLabel=pickKind?'追问 · '+pickKind:(pickGloss?'追问':'随读');

  // 2. 标题（具体、不套话）
  let heading='';
  if(pickKind)heading=`追问这里的「${pickKind}」`;
  else if(questionClause&&Array.from(questionClause).length<=26)heading=questionClause;
  else heading=`「${keyPhrase}」`;

  // 3. 感悟：优先复用 思/理/解/拓/译 及已读笔记；从译音解拓进入时不重复 pickGloss；无真实材料则返回 null
  const matchedNote=(Array.isArray(notes)?notes:[]).find(n=>{
    const text=cleanText(n?.thought||n?.quote);
    return text&&findSharedClue(text,quote);
  });
  let insight=null;
  for(const k of ['思','理','解','拓','译']){
    const text=byKind.get(k);
    if(text&&(!pickGloss||!isSameText(text,pickGloss))){
      insight=clip(text,110);
      break;
    }
  }
  if(!insight&&!pickGloss&&normalized[0]?.text&&!isSameText(normalized[0].text,quote)){
    insight=clip(normalized[0].text,110);
  }
  if(!insight&&matchedNote?.thought){
    insight=`你此前记过：「${clip(matchedNote.thought,72)}」`;
  }

  // 4. 前后联系：仅在找到真实同名、转折或已读笔记线索时显示，绝不硬凑
  let connection=null;
  const prevClean=cleanText(previousText);
  if(prevClean&&prevClean!==quote){
    const shared=findSharedClue(prevClean,quote);
    const turn=TURN_RE.exec(quote);
    if(shared){
      const prevHit=splitClauses(prevClean).find(c=>c.includes(shared))||prevClean;
      connection=`前文也提到「${shared}」：${clip(prevHit,38)}`;
    }else if(turn){
      const prevTail=splitClauses(prevClean).at(-1)||prevClean;
      connection=`上文说到「${clip(prevTail,26)}」，这里转折到「${clip(turn[1],26)}」。`;
    }
  }
  if(!connection&&matchedNote){
    const noteText=cleanText(matchedNote.thought||matchedNote.quote);
    const clue=findSharedClue(noteText,quote);
    if(clue)connection=`已读笔记里提过「${clue}」：${clip(noteText,42)}`;
  }

  // 5. 译/音/解/拓分项追问（从某分项进入时不重复该分项）
  const facets=ASK_FACETS
    .filter(k=>byKind.has(k)&&k!==pickKind&&(!pickGloss||!isSameText(byKind.get(k),pickGloss)))
    .map(kind=>({
      kind,
      label:`${kind} · ${FACET_LABELS[kind]}`,
      text:byKind.get(kind),
      prompt:`围绕这一段的「${kind}」（已有译注：${clip(byKind.get(kind),60)}），再结合原文具体讲讲。只谈所引原文，不剧透。`
    }));

  // 6. 2-3 个具体问题，不剧透
  const questions=[];
  const addQuestion=(label,prompt)=>{
    if(questions.length>=3||questions.some(q=>q.label===label))return;
    questions.push({label,prompt});
  };
  if(pickKind){
    addQuestion(`为什么这里这样${pickKind==='音'?'读':'理解'}？`,`结合原文，细讲这一段「${pickKind}」的来由。只谈所引原文，不剧透。`);
  }else if(byKind.has('音')){
    addQuestion('这里为什么这样读？',`结合原文，讲讲这一段里「音」的读法和来历（${clip(byKind.get('音'),50)}）。只谈所引原文，不剧透。`);
  }else if(insight){
    addQuestion('这一层意思从哪看出来？',`结合原文，讲讲「${clip(insight,50)}」这一层意思是从哪些字句看出来的。只谈所引原文，不剧透。`);
  }else{
    addQuestion(`「${keyPhrase}」怎么理解？`,'这段开头怎么理解？只谈所引原文，不剧透。');
  }
  if(connection){
    addQuestion('和前文线索有什么对照？','结合上文提到的线索，这一段和前面有什么对照或变化？只谈已读原文，不剧透。');
  }else if(clauses.length>=2){
    addQuestion('前后两句有什么联系？','这段前后几句之间有什么层次或联系？只谈所引原文，不剧透。');
  }
  addQuestion('换个角度看这一段','换个角度看这一段，还有哪些值得留意的细节？只谈所引原文，不剧透。');

  return {
    subtitle,
    modeLabel,
    quote:clip(quote,90),
    heading,
    insight,
    connection,
    facets,
    questions
  };
}
