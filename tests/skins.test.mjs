import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chooseSkin, startSkin, skinSetting, applyFloatingSkin} from '../web/core/skin.mjs';

test('skin preference is immediate, local, shared with PiP and restored after storage events', t => {
  const store = new Map(), listeners = new Map(), pip = {documentElement:{dataset:{}}};
  const radios = ['sketch','warm','night','plain','journal'].map(value=>({value}));
  const selection = () => radios.filter(option=>option.checked).map(option=>option.value);
  const meta = {content:'#f7f6f2', dataset:{warmColor:'#eee7e2'}};
  const local = {getItem:key=>store.get(key),setItem:(key,value)=>store.set(key,value)};
  const doc = {documentElement:{dataset:{}},querySelectorAll:selector=>selector.startsWith('input')?radios:[meta]};
  for (const [key,value] of Object.entries({
    window:{localStorage:local,documentPictureInPicture:{window:{document:pip}},addEventListener:(name,fn)=>listeners.set(name,fn)},
    document:doc,localStorage:local,getComputedStyle:()=>({getPropertyValue:()=>'#142228'})
  })) {const prior=Object.getOwnPropertyDescriptor(globalThis,key);Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(prior)Object.defineProperty(globalThis,key,prior);else delete globalThis[key];});}
  startSkin();
  // 没选过皮肤：默认是素描
  assert.equal(doc.documentElement.dataset.skin,'sketch');assert.deepEqual(selection(),['sketch']);
  for (const skin of ['night','plain','journal']) {
    chooseSkin(skin);
    assert.equal(doc.documentElement.dataset.skin,skin);
    assert.equal(pip.documentElement.dataset.skin,skin);
    assert.equal(store.get('haoduoyu.skin'),skin);
    assert.deepEqual(selection(),[skin]);
    assert.equal(meta.content,'#142228');
    assert.ok(skinSetting().includes('value="'+skin+'" checked'));
  }
  const fresh = {documentElement:{dataset:{}}};
  applyFloatingSkin(fresh);assert.equal(fresh.documentElement.dataset.skin,'journal');
  chooseSkin('__proto__');assert.deepEqual(selection(),['journal']);
  local.setItem('haoduoyu.skin','night');startSkin();assert.deepEqual(selection(),['night']);
  // 原来的默认外观改叫「暖橙」：不挂 data-skin，状态栏回到原来的颜色
  chooseSkin('warm');assert.deepEqual(doc.documentElement.dataset,{});assert.equal(meta.content,'#eee7e2');
  assert.equal(store.get('haoduoyu.skin'),'warm');
  // 清空、或者存的是旧的 "default"，都变成素描
  store.clear();listeners.get('storage')({key:null,storageArea:local});
  assert.deepEqual(selection(),['sketch']);assert.equal(doc.documentElement.dataset.skin,'sketch');assert.equal(meta.content,'#142228');
  local.setItem('haoduoyu.skin','default');listeners.get('storage')({key:'haoduoyu.skin',storageArea:local});
  assert.deepEqual(selection(),['sketch']);assert.equal(doc.documentElement.dataset.skin,'sketch');
  assert.match(skinSetting(),/value="sketch"[^>]*checked/);
  assert.ok(skinSetting().indexOf('value="sketch"')<skinSetting().indexOf('value="warm"'),'素描排第一');
});

test('first-paint script: sketch unless a kept skin is stored, warm leaves the page unskinned', async () => {
  const source=await readFile(new URL('../public/skin-init.js',import.meta.url),'utf8');
  for (const [saved,expected] of [[null,'sketch'],['default','sketch'],['nonsense','sketch'],['warm',undefined],['night','night'],['plain','plain'],['journal','journal'],['sketch','sketch']]) {
    const dataset={};
    new Function('localStorage','document',source)({getItem:()=>saved},{documentElement:{dataset}});
    assert.equal(dataset.skin,expected,String(saved));
  }
  const dataset={};
  new Function('localStorage','document',source)({getItem:()=>{throw new Error('blocked');}},{documentElement:{dataset}});
  assert.equal(dataset.skin,'sketch','存储读不了也是素描');
});

test('skin text, badges, selections and buttons meet normal-text AA against their surfaces', async () => {
  const css=await readFile(new URL('../public/tokens.css',import.meta.url),'utf8');
  function luminance(hex) {
    const linear=hex.match(/../g).map(pair=>parseInt(pair,16)/255).map(s=>s<=.04045?s/12.92:((s+.055)/1.055)**2.4);
    return .2126*linear[0]+.7152*linear[1]+.0722*linear[2];
  }
  for(const name of ['sketch','night','plain','journal']){
    const block=css.split(':root[data-skin="'+name+'"] {')[1].split('}')[0];
    const roles=Object.fromEntries([...block.matchAll(/--skin-([a-z-]+):#([a-f0-9]{6});/g)].map(m=>[m[1],luminance(m[2])]));
    const expectAA=(fg,bg)=>{
      const a=roles[fg],b=roles[bg];
      assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,name+' '+fg+' on '+bg);
    };
    for(const fg of ['ink','muted','accent'])for(const bg of ['page','rail','field','card','selected'])expectAA(fg,bg);
    for(const status of ['success','danger','warning','info','purple'])expectAA(status,status+'-bg');
    expectAA('on-accent','accent');
  }
});

test('sketch light surfaces never cover the running timer or the recording button', async () => {
  const css=await readFile(new URL('../public/glass.css',import.meta.url),'utf8');
  const rules=[...css.matchAll(/:root\[data-skin="sketch"\]([^{]+)\{([^}]*)\}/g)]
    .filter(m=>/background:var\(--skin-field\)/.test(m[2])).map(m=>m[1]);
  // 计时中是墨底白字、录音中是实心底白线：素描给的浅底只能落在闲着的状态上，否则字和图标看不见。
  for(const selector of rules){
    if(selector.includes('.focus-chip'))assert.match(selector,/\.focus-chip(:not\([^)]*\.is-running[^)]*\)|\.is-paused)/,selector);
    if(selector.includes('.app-voice-button'))assert.match(selector,/\.app-voice-button:not\(\.is-recording,\.is-tap,\.is-cancel\)/,selector);
  }
  assert.ok(rules.some(s=>s.includes('.app-voice-button')),'素描的话筒按钮闲着时有浅底');
});
