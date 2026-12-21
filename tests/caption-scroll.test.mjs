import test from 'node:test';
import assert from 'node:assert/strict';
import {captionWindow, displacedCaption} from '../web/caption-scroll.mjs';

function fixture(state={}) {
  const view = Object.assign(new EventTarget(), {clientHeight:200,scrollHeight:500});
  let y = 0;
  Object.defineProperty(view,'scrollTop',{get:()=>y,set:value=>{ y=Math.min(value,view.scrollHeight-view.clientHeight); }});
  const button = new EventTarget();
  const controller = captionWindow(view,button,state);
  controller.refresh();
  return {view,button,controller};
}

test('字幕装满后自动跟随，手动上翻保持原位，收起重开还能继续读',()=>{
  const state = {};
  const {view,button,controller} = fixture(state);
  assert.equal(view.scrollTop,300);
  assert.equal(button.hidden,true);
  view.scrollHeight+=60;
  controller.refresh();
  assert.equal(view.scrollTop,360);
  view.scrollTop=351;
  view.dispatchEvent(new Event('scroll'));
  view.scrollHeight+=50;
  controller.refresh();
  assert.equal(view.scrollTop,351);
  assert.equal(button.hidden,false);
  controller.disconnect();
  const reopened = fixture(state);
  reopened.view.scrollHeight=900;
  reopened.controller.refresh();
  assert.equal(reopened.view.scrollTop,351);
  reopened.button.dispatchEvent(new Event('click'));
  assert.equal(reopened.button.hidden,true);
  assert.equal(reopened.view.scrollTop,700);
  reopened.view.scrollHeight+=30;
  reopened.controller.refresh();
  assert.equal(reopened.view.scrollTop,730);
  assert.equal(fixture().button.hidden,true);
});

test('触摸开始到滚动生效之间的新字不抢位置，手动滑到底后恢复跟随',()=>{
  const {view,button,controller}=fixture();
  view.dispatchEvent(new Event('touchstart'));
  view.scrollHeight=700;
  controller.refresh();
  assert.equal(view.scrollTop,300);
  view.scrollTop=100;
  view.dispatchEvent(new Event('touchend'));
  assert.equal(button.hidden,false);
  view.scrollTop=500;
  view.dispatchEvent(new Event('scroll'));
  assert.equal(button.hidden,true);
  view.scrollHeight=800;
  controller.refresh();
  assert.equal(view.scrollTop,600);
});

test('安卓窗口连续截短时保留先前字幕，不把临时字或状态提示拼到原话里',()=>{
  let full='',prior='',before='';
  for(let i=0;i<300;i++){
    full += (i?'\n':'') + '模拟句子，第'+i+'行的文字。';
    const next=full.slice(-1200);
    prior+=displacedCaption(before,next);
    assert.equal(prior+next,full);
    before=next;
  }
  assert.equal(displacedCaption(before+'\n临时字',before+'\n校正后的字'),'');
  assert.equal(displacedCaption(before+'\n已暂停',before),'');
  assert.equal(displacedCaption(before,'新录音'.repeat(500)),'');
});
