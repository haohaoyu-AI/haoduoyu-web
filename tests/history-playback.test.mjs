import test from 'node:test';
import assert from 'node:assert/strict';
import {historyPlayer,HISTORY_PLAYBACK_LIMIT} from '../web/history-recordings.mjs';
import {wholeAudio} from '../web/recording-download.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fakePage(t,load,save=async()=>{}) {
  const urls=[], revocations=[], progress=new Map(), playback={current:null}, audios=[];
  class Element {
    constructor(tag) { this.tag=tag; this.isConnected=true; this.paused=true; this.children=[]; this.currentTime=0; this.readyState=0; this.duration=60; }
    append(...nodes) { this.children.push(...nodes); }
    querySelector() { return this.actions; }
    setAttribute() {}
    getAttribute(name) { return name==='src'?this.src||null:null; }
    removeAttribute(name) { if(name==='src') this.src=''; }
    load(){this.error=null;this.readyState=0;}
    pause(){this.paused=true;this.onpause?.();}
    play(){
      this.paused=false;
      if(this.src.startsWith('/api/')) {
        this.error={code:4}; this.paused=true;
        this.onerror?.();
        return Promise.reject(Object.assign(new Error('native range rejected'),{name:'NotSupportedError'}));
      }
      this.readyState=4;this.onloadedmetadata?.();this.onplay?.();return Promise.resolve();
    }
  }
  t.mock.method(URL,'createObjectURL',()=>{const url='blob:synthetic-'+urls.length;urls.push(url);return url;});
  t.mock.method(URL,'revokeObjectURL',url=>revocations.push(url));
  const old=Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement(tag){return new Element(tag)}}});
  t.after(()=>old?Object.defineProperty(globalThis,'document',old):delete globalThis.document);
  const add=(id)=>{const card=new Element('article');card.actions=new Element('section');
    historyPlayer(card,{play:id,title:'测试原件',extension:'.mp3',date:null},{},()=>card.isConnected,
      {toast(){},wholeAudio:load,saveAudio:save,progress,playback});
    const [play,download]=card.actions.children,[audio,issue]=card.children;audios.push(audio);return {card,play,download,audio,issue};};
  return {add,urls,revocations,progress,playback};
}

test('直接播放失败后只尝试一次分块兼容加载；续听、下载仍是原件地址，切换释放 Blob',async t=>{
  const calls=[],saved=[];const blob=new Blob(['test'],{type:'audio/mpeg'});
  const p=fakePage(t,async(url,expected,notify,options)=>{calls.push({url,options});return blob;},async(b,n)=>saved.push([b,n]));
  const a=p.add('a'), b=p.add('b');
  p.progress.set('a',10);
  a.play.onclick();await tick();
  assert.equal(calls.length,1);assert.equal(calls[0].options.maxBytes,HISTORY_PLAYBACK_LIMIT);
  assert.equal(a.audio.src,'blob:synthetic-0');assert.equal(a.audio.currentTime,10);assert.equal(a.play.textContent,'暂停');
  a.audio.currentTime=12;a.audio.ontimeupdate();a.play.onclick();assert.equal(a.play.textContent,'继续回听');
  a.play.onclick();await tick();assert.equal(calls.length,1);
  await a.download.onclick();assert.equal(calls[1].url,'/api/v1/history-recordings/audio/a');assert.equal(calls[1].options,undefined);
  assert.deepEqual(saved,[[blob,'测试原件.mp3']]);
  b.play.onclick();await tick();assert.deepEqual(p.revocations,['blob:synthetic-0']);assert.equal(a.audio.hidden,true);
  p.playback.current.stop();assert.deepEqual(p.revocations,['blob:synthetic-0','blob:synthetic-1']);
  assert.equal(p.progress.get('a'),12);
});
test('切换或离开时取消正在加载的音频，迟到的结果不得播放',async t=>{
  let resolve;const calls=[];
  const p=fakePage(t,(url,_,notify,{signal})=>{calls.push(signal);return new Promise(r=>{resolve=r;});});
  const a=p.add('a');a.play.onclick();assert.equal(a.play.textContent,'取消加载');
  p.playback.current.stop();assert.equal(calls[0].aborted,true);
  resolve(new Blob(['test'],{type:'audio/mpeg'}));await tick();
  assert.equal(p.urls.length,0);assert.equal(a.audio.hidden,true);
});
test('兼容路径拒绝超出已知内存上限的响应，并在取消后不再读下一块',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(new Uint8Array([1]),{status:206,headers:{'Content-Type':'audio/mpeg','Content-Range':'bytes 0-0/999'}});});
  await assert.rejects(wholeAudio('/mock',undefined,undefined,{maxBytes:100}),/录音过大/);assert.equal(calls,1);
  const controller=new AbortController();controller.abort();
  await assert.rejects(wholeAudio('/mock',undefined,undefined,{signal:controller.signal}),{name:'AbortError'});assert.equal(calls,1);
});
test('兼容路径鉴权失败明确提示，不能自动放行',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('unauthorized',{status:403}));
  await assert.rejects(wholeAudio('/mock',undefined,undefined,{signal:new AbortController().signal,maxBytes:100}),{status:403});
});
