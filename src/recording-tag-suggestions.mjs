// 小鱼标签建议：按需单条触发，优先已有标签，利用已有文字或总结，确认才生效，忽略可记住。
// 绝不自动批量跑模型，绝不触发付费重转写，绝不动源文件或录音版本。
import {bodyFor,fail} from './security.mjs';
import {storeFor} from './storage.mjs';
import {recordingVisible} from './recording-links.mjs';
import {
  allLabels,cleanLabels,cleanDismissed,isRecordingLabelId,
  LABEL_MAX,LABELS_PER_RECORDING,queueLabelRow,readLabelRow,resolveLabelTarget,
} from './recording-labels.mjs';

const json=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const invalid=message=>fail(400,'VALIDATION_ERROR',message);
const STOPWORDS=new Set([
  '录音','长录音','语音','内容','今天','昨天','明天','我们','你们','他们','自己','一个','这个','那个',
  '什么','怎么','可以','需要','应该','已经','因为','所以','但是','如果','还是','就是','然后','时候',
  '问题','方法','工作','事情','总结','整理','记录','讨论','关于','一下','比较','非常','一些','这样',
  '那样','没有','不是','不会','不能','可能','觉得','认为','知道','看到','听到','开始','结束','进行',
]);

function extractOrganizedText(raw) {
  if(!raw||typeof raw!=='string')return '';
  try {
    const obj=JSON.parse(raw);
    const parts=[];
    if(typeof obj.title==='string')parts.push(obj.title);
    if(typeof obj.one_line==='string')parts.push(obj.one_line);
    if(Array.isArray(obj.points))parts.push(...obj.points.filter(p=>typeof p==='string'));
    if(Array.isArray(obj.outline))parts.push(...obj.outline.map(o=>typeof o==='string'?o:o?.title||'').filter(Boolean));
    if(typeof obj.markdown==='string')parts.push(obj.markdown.slice(0,2000));
    return parts.join('\n').trim();
  } catch {
    return raw.slice(0,2000).trim();
  }
}

async function loadRecordingBasis(store,owner,env,target) {
  if(target.kind==='site') {
    const row=await store.get('SELECT title,transcript,organized FROM matrix_recordings WHERE id=? AND user_id=? AND deleted_at IS NULL',
      target.key,owner);
    if(!row)throw fail(404,'NOT_FOUND','没有这条录音');
    const organized=extractOrganizedText(row.organized);
    const transcript=typeof row.transcript==='string'?row.transcript.slice(0,8000):'';
    const title=typeof row.title==='string'?row.title:'';
    return {title,organized,transcript,basis:organized?'organized':transcript?'transcript':title?'title':'none'};
  }
  if(target.kind==='history') {
    const title=typeof target.row?.title==='string'?target.row.title:'';
    let note='';
    try {note=JSON.parse(target.row.body||'{}').note||'';} catch {}
    return {title,organized:note,transcript:'',basis:note?'organized':title?'title':'none'};
  }
  const access=recordingVisible('matrix_drive_archive',env);
  const row=await store.get(`SELECT title,transcript,organized,category FROM matrix_drive_archive
    WHERE id=? AND kind='recording' AND visibility='public' AND ${access.where}`,target.folder,...access.args);
  if(!row)throw fail(404,'NOT_FOUND','没有这条录音');
  if(row.category==='01-语音速记')throw invalid('只有长录音能贴标签');
  const organized=extractOrganizedText(row.organized);
  const transcript=typeof row.transcript==='string'?row.transcript.slice(0,8000):'';
  const title=typeof row.title==='string'?row.title:'';
  return {title,organized,transcript,basis:organized?'organized':transcript?'transcript':title?'title':'none'};
}

function countOccurrences(haystack,needle) {
  if(!haystack||!needle)return 0;
  let count=0,pos=0;
  while(count<5) {
    const idx=haystack.indexOf(needle,pos);
    if(idx<0)break;
    count++;
    pos=idx+needle.length;
  }
  return count;
}

function extractCandidates(title,organized,transcript,excludeSet) {
  const counts=new Map();
  const addTokens=(text,weight)=>{
    if(!text)return;
    const chunks=text.split(/[\s,，。！？、；：""''（）()【】\[\]《》<>\/\\|·\-—_+*#]+/);
    for(const raw of chunks) {
      const token=raw.trim();
      if(!token)continue;
      const len=[...token].length;
      if(len<2||len>6||len>LABEL_MAX)continue;
      if(/^\d+$/.test(token)||STOPWORDS.has(token)||excludeSet.has(token.toLowerCase()))continue;
      counts.set(token,(counts.get(token)||0)+weight);
    }
  };
  addTokens(title,4);
  addTokens(organized.slice(0,1200),2);
  if(!organized)addTokens(transcript.slice(0,1500),1);
  return [...counts.entries()]
    .filter(([,score])=>score>=4)
    .sort((a,b)=>b[1]-a[1]||a[0].length-b[0].length)
    .slice(0,3)
    .map(([label,score])=>({label,existing:false,reason:'内容高频词',score}));
}

export function buildSuggestions({title,organized,transcript},vocabCounts,applied,dismissed) {
  const excluded=new Set([...applied,...dismissed].map(s=>s.toLowerCase()));
  const titleLower=(title||'').toLowerCase();
  const orgLower=(organized||'').toLowerCase();
  const transLower=(transcript||'').toLowerCase();
  const existingMatches=[];
  for(const [tag,freq] of vocabCounts.entries()) {
    if(excluded.has(tag.toLowerCase()))continue;
    const needle=tag.toLowerCase();
    let score=0,reason='';
    const inTitle=countOccurrences(titleLower,needle);
    const inOrg=countOccurrences(orgLower,needle);
    const inTrans=countOccurrences(transLower,needle);
    if(inTitle>0){score+=10+inTitle;reason='命中标题与已有标签';}
    if(inOrg>0){score+=8+inOrg;reason=reason||'命中总结与已有标签';}
    if(inTrans>0){score+=4+inTrans;reason=reason||'命中转写与已有标签';}
    if(score>0)existingMatches.push({label:tag,existing:true,reason,score:score+Math.min(freq,5)*0.1});
  }
  existingMatches.sort((a,b)=>b.score-a.score);
  const suggestions=existingMatches.slice(0,5);
  if(suggestions.length<3) {
    for(const item of suggestions)excluded.add(item.label.toLowerCase());
    for(const cand of extractCandidates(title,organized,transcript,excluded)) {
      if(suggestions.length>=5)break;
      suggestions.push(cand);
    }
  }
  return suggestions;
}

function parseInputLabels(input) {
  if(typeof input?.label==='string')return cleanLabels([input.label],LABELS_PER_RECORDING);
  if(Array.isArray(input?.labels))return cleanLabels(input.labels,LABELS_PER_RECORDING);
  throw invalid('请提供有效标签');
}

export async function handleLabelSuggestions(db,request,route,env,owner,write) {
  const store=storeFor(db);
  if(route==='/recordings/label-suggestions'&&request.method==='GET') {
    const id=new URL(request.url).searchParams.get('id')||'';
    if(!isRecordingLabelId(id))throw invalid('录音编号无效');
    const target=await resolveLabelTarget(store,owner,id,env);
    const basisData=await loadRecordingBasis(store,owner,env,target);
    const {items}=await allLabels(store,owner,env);
    const vocabCounts=new Map();
    for(const [entryId,tags] of Object.entries(items)) {
      if(entryId.startsWith('archive:')&&items[entryId.slice(8)])continue;
      for(const tag of tags)vocabCounts.set(tag,(vocabCounts.get(tag)||0)+1);
    }
    const row=await readLabelRow(store,owner,target.key);
    const suggestions=buildSuggestions(basisData,vocabCounts,row.labels,row.dismissed);
    return json({id,suggestions,applied:row.labels,dismissed:row.dismissed,basis:basisData.basis});
  }
  if(route==='/recordings/label-suggestions/confirm'&&request.method==='POST') {
    const input=await bodyFor(request);
    if(!input||typeof input!=='object'||!isRecordingLabelId(input.id))throw invalid('请求字段无效');
    const toAdd=parseInputLabels(input);
    let result=null;
    await write(async tx=>{
      const target=await resolveLabelTarget(tx,owner,input.id,env);
      const prior=await readLabelRow(tx,owner,target.key);
      const merged=cleanLabels([...prior.labels,...toAdd],LABELS_PER_RECORDING);
      const dismissed=prior.dismissed.filter(name=>!merged.includes(name));
      queueLabelRow(tx,owner,target.key,{labels:merged,origin:prior.origin,dismissed});
      result={id:input.id,labels:merged,dismissed};
    });
    return json(result);
  }
  if(route==='/recordings/label-suggestions/dismiss'&&request.method==='POST') {
    const input=await bodyFor(request);
    if(!input||typeof input!=='object'||!isRecordingLabelId(input.id))throw invalid('请求字段无效');
    const toDismiss=parseInputLabels(input);
    let result=null;
    await write(async tx=>{
      const target=await resolveLabelTarget(tx,owner,input.id,env);
      const prior=await readLabelRow(tx,owner,target.key);
      const dismissed=cleanDismissed([...prior.dismissed,...toDismiss]).filter(name=>!prior.labels.includes(name));
      queueLabelRow(tx,owner,target.key,{labels:prior.labels,origin:prior.origin,dismissed});
      result={id:input.id,dismissed};
    });
    return json(result);
  }
  throw fail(404,'NOT_FOUND','录音接口不存在');
}
