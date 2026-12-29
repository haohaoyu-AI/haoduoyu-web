// Classify the entire change, never a commit message or PR label.
// New areas and shared infrastructure stay full until explicitly mapped.
import {execFileSync} from 'node:child_process';
import {appendFileSync, readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonicalServiceWorkerSource} from './service-worker-build.mjs';

const smoke=/^(ci-scope|unify-ci-budget-projection|cloudflare-auto-release|frontend-build|frontend-actions|static-etags|ui-shell|strict-style|skins|site-unified-style|pwa-touch|sw-update-recovery|auth-identity|mcp-connector|error-structure)$/;
const copyTests={
  reading:/^(reading-material|fish-buddy-chat-page|buddy-home-link)$/,
  todos:/^(daily-todos-ui|todo-.*ui|todo-count|todo-assist-hint|focus|todo-planning-ui|future-quick-dates)$/,
  notes:/^(daily-notes-ui|notes-cards|notes-editor-view|notes-search-web|memos-ui-projection|note-entries-state)$/,
  diary:/^(diary-(book|calendar|editor|list|meta|page|place|revisit)|summary-layout|mobile-calendar-layout)$/,
  review:/^(content-review-ui|mobile-review-|review-list-|review-traffic-card|review-sections-|review-trends)/,
  reports:/^ai-report/,
  recordings:/^(recording-.*ui|app-voice|caption-|cloud-caption|audio-|tap-to-)/
};
const areas={
  reading: {source:/^reading\/(?:ui|formats|tests)\/[\w.-]+\.(?:mjs|css|html)$|^reading\/(?:desk|merge|question|preview)\.mjs$|^web\/reading-room\.mjs$/,
    tests:/^(reading-|fish-buddy-chat|buddy-|notes-cards|site-login-ui)/},
  todos: {source:/^web\/(?:pages\/|core\/|ui\/)?(?:todos?|unscheduled-todos|focus)(?:-[\w-]+)?\.mjs$|^shared\/todo-parse-hint\.mjs$/,
    tests:/^(todo|daily-todo|unscheduled-|future-|desktop-todo|focus|floating-|work-reminder|mcp-life|workbench-snapshot|auto-sync)/},
  notes: {source:/^web\/(?:pages\/|core\/)?(?:notes?|daily-notes|idea|ideas|memo|memos)(?:-[\w-]+)?\.mjs$/,
    tests:/^(note|daily-notes|idea-|memo|public-note|notion-notes|offline-|mcp-|todo-note|oct28-notes|auto-sync)/},
  diary: {source:/^web\/(?:pages\/)?(?:diary|summary-markdown|body-summary-controller)(?:-[\w-]+)?\.mjs$/,
    tests:/^(diary-|body-summary|summary-|mobile-calendar|history-navigation|back-navigation|mcp-|recording-|site-login-|offline-|app-voice)/},
  review: {source:/^web\/(?:pages\/|core\/)?(?:review|content-review)(?:-[\w-]+)?\.mjs$/,
    tests:/^(review|content-review|mobile-review|cockpit-|article-|writer-|less-text-review|mcp-life)/},
  reports: {source:/^web\/(?:pages\/)?ai-reports(?:-controller)?\.mjs$/,
    tests:/^(ai-report|review-weekly|mcp-life|workbench-navigation)/},
  recordings: {source:/^web\/(?:recording-[\w-]+|history-recordings|audio-seek|audio-split|caption-scroll|record-bar|voice-dock|cloud-captions?)\.mjs$/,
    tests:/^(recording|history-|native-|app-voice|voice-|audio-|caption-|cloud-caption|speech-|tap-to-|mcp-|diary-voice|site-login-recording)/}
};
const full={tier:'full',groups:[],count:6,reader:true};
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
const indexShape=s=>s.replaceAll(/(__shell=|<meta name="haoduoyu-shell-version" content=")[a-f0-9]{64}(?=")/g,'$1HASH')
  .replace(/<meta name="haoduoyu-web-build" content="\d+" data-beijing="[\d :\-]+">/,'BUILD');
// A small edit is limited to static Chinese labels in markup or textContent.
// Keep identifiers, attributes, expressions, operators and interpolation intact.
const copyShape=s=>s.replace(/>[\p{Script=Han}，。！？、：；（）「」 ]+(?=<\/)/gu,'>…')
  .replace(/(\.textContent\s*=\s*)(['"])[\p{Script=Han}，。！？、：；（）「」 ]+\2/gu,'$1$2…$2');

export function classify(files,unchanged=()=>false){
  const groups=new Set();
  let quick=true,web=false,reader=false;
  if(!files.length)return full;
  for(const file of files){
    if(/^(?:docs\/.*|README|reading\/(?:server\/)?README)\.md$/.test(file))continue;
    if(file==='public/index.html' && unchanged(file,indexShape))continue;
    if(file==='public/sw.js' && unchanged(file,canonicalServiceWorkerSource))continue;
    if(['.ci/public-assets.json','public/app.js','reading/site-assets.json'].includes(file))continue;
    if(/^public\/[\w-]+\.css$/.test(file)){
      if(file==='public/review.css')groups.add('review');
      if(file==='public/memos.css')groups.add('notes');
      continue;
    }
    if(/^tests\/[\w-]+\.test\.mjs$/.test(file)){
      const name=file.slice(6,-9);
      const matching=Object.keys(areas).filter(key=>areas[key].tests.test(name));
      if(!matching.length||/backup|login|auth|access|permission|migration|security|mcp-|offline-|schema/.test(name))return full;
      for(const key of matching)groups.add(key);
      quick=false;
      continue;
    }
    const key=Object.keys(areas).find(k=>areas[k].source.test(file));
    if(!key || /(?:login|auth|permission|security|backup|schema|migration|credential|session|token|offline|storage|store|sync|password|access|delete|import|export|drive|encrypt|database|cloud\.)/i.test(file))return full;
    groups.add(key);
    web ||= file.startsWith('web/');
    reader ||= file.startsWith('reading/');
    const label=(file.startsWith('web/')||file.startsWith('reading/ui/')) && unchanged(file,copyShape);
    if(!file.endsWith('.css')&&!label)quick=false;
  }
  if(groups.size>2 || (files.includes('public/app.js')&&!web) || (files.includes('reading/site-assets.json')&&!reader))return full;
  return {tier:quick?'quick':'module',groups:[...groups].sort(),count:quick?1:3,reader:groups.has('reading')};
}

export function plan(event,base,head){
  // Keep an independent, serial sweep at night and on manual dispatch.
  if(event==='schedule'||event==='workflow_dispatch')return {...full,tier:'serial',count:1};
  if(!['push','pull_request'].includes(event)||![base,head].every(s=>/^[0-9a-f]{40}$/.test(s)))return full;
  try{
    git('merge-base','--is-ancestor',base,head);
    const changes=git('diff','--no-renames','--name-status','-z',base,head,'--').split('\0');
    changes.pop();
    const files=[],added=new Set();
    for(let i=0;i<changes.length;i+=2){
      if(!['M','A'].includes(changes[i]))return full;
      if(changes[i]==='A')added.add(changes[i+1]);
      files.push(changes[i+1]);
    }
    return classify(files,(file,shape)=>!added.has(file)&&shape(git('show',base+':'+file))===shape(git('show',head+':'+file)));
  }catch{return full;}
}

export function selectTests(all,{tier,groups}){
  if(tier==='full'||tier==='serial')return all;
  if(!['quick','module'].includes(tier))throw Error('Unknown test tier');
  const patterns=groups.map(key=>tier==='quick'?copyTests[key]:areas[key].tests);
  return all.filter(file=>{
    const name=file.slice(6,-9);
    return smoke.test(name)||patterns.some(re=>re.test(name));
  });
}

export function shard(files,index,count){
  if(!Number.isInteger(index)||!Number.isInteger(count)||index<1||index>count||count>files.length)throw Error('Invalid CI group');
  return files.filter((_,i)=>i%count===index-1);
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {GITHUB_EVENT_NAME,BASE_SHA,GITHUB_OUTPUT,GITHUB_STEP_SUMMARY,CI_PLAN}=process.env;
  const all=readdirSync('tests').filter(f=>f.endsWith('.test.mjs')).sort().map(f=>'tests/'+f);
  if(process.argv[2]==='plan'){
    const p=plan(GITHUB_EVENT_NAME,BASE_SHA,git('rev-parse','HEAD').trim());
    const files=selectTests(all,p);
    const parts=Array.from({length:p.count},(_,i)=>i+1);
    const summary='CI: '+p.tier+' · '+(p.groups.join(', ')||'–')+' · '+files.length+'/'+all.length+' test files · '+p.count+' job(s)';
    console.log(summary);
    if(GITHUB_STEP_SUMMARY)appendFileSync(GITHUB_STEP_SUMMARY,summary+'\n');
    if(GITHUB_OUTPUT)appendFileSync(GITHUB_OUTPUT,'plan='+JSON.stringify(p)+'\nparts='+JSON.stringify(parts)+'\n');
  }else if(process.argv[2]==='run'){
    const p=JSON.parse(CI_PLAN);
    const files=shard(selectTests(all,p),Number(process.argv[3]),p.count);
    console.log('Tests in this job:',files.length);
    execFileSync(process.execPath,['--test','--test-concurrency=1','--test-timeout=600000',...files],{stdio:'inherit'});
  }else throw Error('Expected plan or run');
}
