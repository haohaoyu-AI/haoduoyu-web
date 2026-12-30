// Fixed public model files only; no audio or transcript is sent to the model host.
const REV="c2e03f26442ab2e4b9e14c3919a85eede2f86d84", ASSETS={"tinyasr.wasm":{"path":"web/tinyasr.wasm","size":885977,"sha256":"feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7"},"tinyasr-relaxed.wasm":{"path":"web/tinyasr-relaxed.wasm","size":881201,"sha256":"02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d"},"zh.tzf.gz":{"path":"models/zh.tzf.gz","size":37248441,"sha256":"5c381dab6ed388ac485c957835e3fe0d67edaebf00c98163b0666dabab478eea"},"silero_vad.onnx.gz":{"path":"models/silero_vad.onnx.gz","size":1936861,"sha256":"4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13"},"tinypar.tpar.gz":{"path":"models/tinypar.tpar.gz","size":714848,"sha256":"e8b35212b43fd673de7fd86ced813fe44a2b126132a52b1c394d227e04917f4c"}};
const $ = id => document.getElementById(id);
const MAX_BYTES=64*1024*1024, MAX_SEC=610, MAX_PARTS=24, HOST='https://raw.githubusercontent.com/dkaraush/tinyasr/'+REV+'/';
let worker=null,ready=false,active=false,loading=false,words=[],selection=null,controller=null,modelJob=0;
let waiters=new Map(),referenceName='',transcribedSeconds=0,started=0,completed=false;
function status(text){$('status').textContent=text;}
function buttons(){
 $('load').disabled=active||ready||loading;$('file').disabled=!ready||active||Boolean(selection?.urls?.length);
 $('lang').disabled=!ready||active;$('go').disabled=!ready||active||(!selection?.urls?.length&&!$('file').files.length);
 $('cancel').disabled=!(active||loading);$('download').disabled=!completed||!$('result').value;$('json').disabled=!completed||!words.length;
}
function validAudioPath(value){
 if(typeof value!=='string')return false;
 try{const u=new URL(value,location.origin);
 return u.origin===location.origin&&!u.search&&!u.hash&&(
 /^\/api\/v1\/recordings\/[0-9a-f-]{36}\/segments\/[1-9]\d*\/audio$/i.test(u.pathname)||
 /^\/api\/v1\/drive-archive\/recordings\/[A-Za-z0-9_-]+\/audio\/[A-Za-z0-9_-]+$/.test(u.pathname));}catch{return false;}
}
window.addEventListener('message',event=>{
 if(window.parent===window||event.source!==window.parent||event.origin!==location.origin||selection||active||loading)return;
 const data=event.data;
 if(data?.type!=='hdy-local-asr-source-v1'||!Array.isArray(data.urls)||data.urls.length>MAX_PARTS||new Set(data.urls).size!==data.urls.length||!data.urls.every(validAudioPath))return;
 selection={title:String(data.title||'录音').slice(0,150),urls:[...data.urls]};
 if(selection.urls.length){$('selectedAudio').textContent='已选原声：'+selection.title+'（'+selection.urls.length+'段）；开始后只读取对应的原声，不上传识别。';$('selectedAudio').hidden=false;$('file').hidden=true;$('fileLabel').hidden=true;}
 buttons();
});
const digest=async buf=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buf)),x=>x.toString(16).padStart(2,'0')).join('');
async function assetFetch(name,signal){
 const meta=ASSETS[name];if(!meta)throw Error('未知模型资源');
 const url=HOST+meta.path;
 let cache;try{cache=await caches.open('hdy-tinyasr-model-'+REV);}catch{}
 if(cache){const hit=await cache.match(url);if(hit){const buf=await hit.arrayBuffer();if(buf.byteLength===meta.size&&await digest(buf)===meta.sha256)return buf;await cache.delete(url);}}
 const res=await fetch(url,{method:'GET',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal});
 if(!res.ok)throw Error('模型下载失败，请连接网络重试（不会调用 API）');
 const blob=await res.blob();if(blob.size!==meta.size)throw Error('模型文件大小不符');
 const buf=await blob.arrayBuffer();if(await digest(buf)!==meta.sha256)throw Error('模型校验失败');
 if(cache)try{await cache.put(url,new Response(blob));}catch{}
 return buf;
}
async function gunzip(buf){if(new Uint8Array(buf)[0]!==31)return buf;return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();}
function send(type,payload,transfer=[]){
 return new Promise((resolve,reject)=>{if(!worker)return reject(Error('本地引擎未就绪'));if(waiters.has(type))return reject(Error('已有任务进行中'));waiters.set(type,{resolve,reject});try{worker.postMessage(payload,transfer);}catch(e){waiters.delete(type);reject(e);}});
}
function resetEngine(error){
 for(const w of waiters.values())w.reject(error||new DOMException('已取消','AbortError'));waiters.clear();
 worker?.terminate();worker=null;ready=false;if(!loading&&error)$('modelState').textContent='本地引擎未就绪，请重新准备模型。';
}
function createWorker(){
 worker=new Worker('/tinyasr-engine-worker.js');
 worker.onerror=e=>resetEngine(Error(e.message||'本地引擎运行失败'));
 worker.onmessage=event=>{const m=event.data;
  if(m.type==='error'){resetEngine(Error(m.text?.split('\n')[0]||'识别失败'));return;}
  const waiter=waiters.get(m.type);if(waiter){waiters.delete(m.type);waiter.resolve(m);}
  if(m.type==='events'&&active){for(const item of m.ev||[]){if(item.type==='commit')for(const w of item.words||[]){words.push({...w,start:Number(w.start)+transcribedSeconds,end:Number(w.end)+transcribedSeconds});}}$('result').value=words.map(w=>w.text||'').join('');}
  if(m.type==='progress'&&active){$('progress').value=m.done;status('本机识别当前录音段 '+Math.round(m.done*100)+'%');}
 };
}
$('load').onclick=async()=>{
 if(active||loading||ready)return;
 loading=true;controller=new AbortController();const signal=controller.signal,mine=++modelJob;$('modelState').textContent='准备固定版本模型（首次约40MB）…';buttons();
 try{
  const [base,vad,para,model]=await Promise.all([assetFetch('tinyasr.wasm',signal),assetFetch('silero_vad.onnx.gz',signal).then(gunzip),assetFetch('tinypar.tpar.gz',signal).then(gunzip),assetFetch('zh.tzf.gz',signal).then(gunzip)]);
  if(signal.aborted||mine!==modelJob)return;
  createWorker();await send('ready',{type:'init',wasm:base,vad,para,threads:1},[base,vad,para]);
  await send('loaded',{type:'model',file:'zh.tzf',buf:model},[model]);if(signal.aborted||mine!==modelJob)return;
  ready=true;$('modelState').textContent='模型就绪 · 中文简体/繁体 · 本地运行';status('确认录音后点击开始。');
 }catch(e){if(mine===modelJob){resetEngine(e);$('modelState').textContent='模型未就绪：'+e.message;status('保留原声，可以重新准备模型或自行使用 API 备选。');}}
 finally{if(mine===modelJob){loading=false;buttons();}}
};
$('file').onchange=buttons;
// All audio requests use the existing authenticated same-origin read endpoint, never a public model host.
async function readSource(url,signal){
 if(!validAudioPath(url))throw Error('原声地址不在允许范围');
 let size=0,total=null,type='',parts=[];
 do{
  const response=await fetch(url,{method:'GET',credentials:'same-origin',redirect:'error',cache:'no-store',headers:{Range:'bytes='+size+'-'},signal});
  if(![200,206].includes(response.status))throw Error('原声无法读取，请先回录音库核对');
  type=response.headers.get('Content-Type')||'';
  if(!/^audio\//i.test(type)&&!/^application\/octet-stream/i.test(type))throw Error('原声返回格式异常');
  const length=Number(response.headers.get('Content-Length')||0);if(length>MAX_BYTES-size)throw Error('该段超过64MiB预览上限');
  let expectedPart=length;
  if(response.status===206){const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range')||'');if(!match||Number(match[1])!==size||Number(match[3])>MAX_BYTES||Number(match[2])>=Number(match[3])||total!==null&&total!==Number(match[3]))throw Error('原声分段不完整');total=Number(match[3]);expectedPart=Number(match[2])-Number(match[1])+1;}
  else if(size!==0)throw Error('原声分段响应异常');
  const reader=response.body?.getReader();if(!reader)throw Error('该浏览器不能读取原声');let count=0;
  try{for(;;){const v=await reader.read();if(v.done)break;count+=v.value.byteLength;if(size+count>MAX_BYTES||total!==null&&size+count>total)throw Error('原声超过预览上限或分段错误');parts.push(v.value);}}
  catch(e){await reader.cancel().catch(()=>{});throw e;}
  if(!count||expectedPart&&expectedPart!==count)throw Error('原声不完整');
  size+=count;if(response.status===200)total=size;
 }while(size<total);
 if(size!==total)throw Error('原声不完整');
 return new Blob(parts,{type});
}
async function pcmOf(blob,signal){
 if(blob.size>MAX_BYTES)throw Error('单段超过64MiB，请先分段');
 const ctx=new AudioContext();try{
  const decoded=await ctx.decodeAudioData(await blob.arrayBuffer());
  if(signal.aborted)throw new DOMException('已取消','AbortError');
  if(!decoded.duration||decoded.duration>MAX_SEC)throw Error('该原声段超过10分钟预览上限，请先分段，或手动选 API 备选');
  const off=new OfflineAudioContext(1,Math.ceil(decoded.duration*16000),16000),src=off.createBufferSource();
  src.buffer=decoded;src.connect(off.destination);src.start();
  const rendered=await off.startRendering();if(signal.aborted)throw new DOMException('已取消','AbortError');
  return rendered.getChannelData(0).slice();
 }finally{await ctx.close().catch(()=>{});}
}
$('go').onclick=async()=>{
 if(active||!ready)return;
 const urls=selection?.urls||[],file=$('file').files[0];if(!urls.length&&!file)return;
 active=true;completed=false;words=[];transcribedSeconds=0;referenceName=urls.length?selection.title:file.name;
 controller=new AbortController();const signal=controller.signal,mine=++modelJob;started=performance.now();$('result').value='';$('metrics').textContent='正在准备';$('progress').hidden=false;$('progress').value=0;buttons();
 try{
  for(let i=0;i<Math.max(urls.length,1);i++){
   status('准备第 '+(i+1)+' / '+Math.max(urls.length,1)+' 段原声…');
   const blob=urls.length?await readSource(urls[i],signal):file;const pcm=await pcmOf(blob,signal);
   if(signal.aborted||mine!==modelJob)return;
   const duration=pcm.length/16000;
   await send('filedone',{type:'file',file:'zh.tzf',lang:$('lang').value,x:pcm},[pcm.buffer]);
   transcribedSeconds+=duration;
  }
  if(signal.aborted||mine!==modelJob)return;
  completed=true;$('progress').value=1;const elapsed=(performance.now()-started)/1000;
  $('metrics').textContent=transcribedSeconds.toFixed(1)+'秒音频 / '+elapsed.toFixed(2)+'秒（含原声读取）';
  status(words.length?'转写完成。可校对并下载；网站原稿未修改。':'没有识别到可确认的语音，不自动调用 API。');if(words.length)$('result').scrollIntoView({block:'center'});
 }catch(e){if(mine===modelJob){status('转写未完整完成：'+e.message+'。不保存半成品、不自动调用 API。');completed=false;}}
 finally{if(mine===modelJob){active=false;buttons();}}
};
$('cancel').onclick=()=>{if(!active&&!loading)return;++modelJob;controller?.abort();resetEngine();active=false;loading=false;completed=false;words=[];$('result').value='';$('progress').hidden=true;$('modelState').textContent='已取消。重新准备模型可继续。';status('原声及网站内容未修改。');buttons();};
function download(contents,ext,mime){if(!completed)return;const url=URL.createObjectURL(new Blob([contents],{type:mime})),a=document.createElement('a');a.href=url;a.download=(referenceName.replace(/\.[^.]+$/,'').slice(0,120)||'local-transcript')+'.'+ext;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
$('download').onclick=()=>download($('result').value,'txt','text/plain;charset=utf-8');
$('json').onclick=()=>download(JSON.stringify({language:$('lang').value,duration_seconds:transcribedSeconds,words},null,2),'json','application/json');
window.addEventListener('pagehide',()=>{controller?.abort();resetEngine();});buttons();
