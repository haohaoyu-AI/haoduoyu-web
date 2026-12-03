import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chooseSkin, startSkin, skinSetting, applyFloatingSkin} from '../web/core/skin.mjs';

test('skin preference is immediate, local, shared with PiP and restored after storage events', t => {
  const store = new Map(), listeners = new Map(), pip = {documentElement:{dataset:{}}};
  const radios = ['default','night','plain','journal'].map(value=>({value}));
  const selection = () => radios.filter(option=>option.checked).map(option=>option.value);
  const meta = {content:'#eee7e2', dataset:{}};
  const local = {getItem:key=>store.get(key),setItem:(key,value)=>store.set(key,value)};
  const doc = {documentElement:{dataset:{}},querySelectorAll:selector=>selector.startsWith('input')?radios:[meta]};
  for (const [key,value] of Object.entries({
    window:{localStorage:local,documentPictureInPicture:{window:{document:pip}},addEventListener:(name,fn)=>listeners.set(name,fn)},
    document:doc,localStorage:local,getComputedStyle:()=>({getPropertyValue:()=>'#142228'})
  })) {const prior=Object.getOwnPropertyDescriptor(globalThis,key);Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(prior)Object.defineProperty(globalThis,key,prior);else delete globalThis[key];});}
  startSkin();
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
  store.clear();listeners.get('storage')({key:null,storageArea:local});
  assert.deepEqual(selection(),['default']);assert.equal(meta.content,'#eee7e2');
  assert.deepEqual(doc.documentElement.dataset,{});
});

test('skin text, badges, selections and buttons meet normal-text AA against their surfaces', async () => {
  const css=await readFile(new URL('../public/tokens.css',import.meta.url),'utf8');
  function luminance(hex) {
    const linear=hex.match(/../g).map(pair=>parseInt(pair,16)/255).map(s=>s<=.04045?s/12.92:((s+.055)/1.055)**2.4);
    return .2126*linear[0]+.7152*linear[1]+.0722*linear[2];
  }
  for(const name of ['night','plain','journal']){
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
