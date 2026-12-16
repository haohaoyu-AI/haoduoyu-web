// 少字版 PR 2（2026-12-16）：只放图标的按钮，手机上按住半秒出一行小字；短按照常点，鼠标不管。
import test from 'node:test';
import assert from 'node:assert/strict';
import {installIconTips} from '../web/ui/icon-tip.mjs';

function fakeDocument() {
  const listeners = new Map(), appended = [];
  const doc = {addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type),
    dispatch: event => listeners.get(event.type)?.(event)};
  const button = {dataset: {tip: '刷新'}, disabled: false, isConnected: true,
    closest: selector => selector === '[data-tip]' ? button : null,
    getBoundingClientRect: () => ({left: 100, top: 200, width: 40, height: 40, bottom: 240})};
  doc.body = {append: node => { appended.push(node); node.remove = () => appended.splice(appended.indexOf(node), 1); }};
  doc.documentElement = {clientWidth: 390};
  doc.createElement = () => ({style: {}, setAttribute() {}, getBoundingClientRect: () => ({width: 60, height: 30})});
  return {doc, button, appended};
}
const fire = (doc, type, fields) => {
  const event = {type, pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 0, clientY: 0, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() {}, ...fields};
  doc.dispatch(event);
  return event;
};

test('按住半秒出小字，松手收起，跟着的那一下点击不算', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const {doc, button, appended} = fakeDocument();
  const remove = installIconTips(doc);
  fire(doc, 'pointerdown', {target: button});
  t.mock.timers.tick(499);
  assert.equal(appended.length, 0, '不到半秒不出');
  t.mock.timers.tick(1);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].textContent, '刷新');
  assert.equal(appended[0].style.top, '160px', '出在按钮上方');
  fire(doc, 'pointerup', {target: button});
  assert.equal(appended.length, 0, '松手就收');
  assert.equal(fire(doc, 'click', {target: button}).defaultPrevented, true);
  assert.equal(fire(doc, 'click', {target: button}).defaultPrevented, false, '只挡一下');
  remove();
});

test('短按照常点；手指挪开就不出；鼠标不管', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const {doc, button, appended} = fakeDocument();
  const remove = installIconTips(doc);
  fire(doc, 'pointerdown', {target: button});
  t.mock.timers.tick(200);
  fire(doc, 'pointerup', {target: button});
  assert.equal(fire(doc, 'click', {target: button}).defaultPrevented, false);
  fire(doc, 'pointerdown', {target: button});
  fire(doc, 'pointermove', {target: button, clientX: 30});
  t.mock.timers.tick(600);
  assert.equal(appended.length, 0);
  fire(doc, 'pointerdown', {target: button, pointerType: 'mouse'});
  t.mock.timers.tick(600);
  assert.equal(appended.length, 0);
  remove();
});

test('提示出来后被系统打断（pointercancel），下一次点按钮不被吞', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const {doc, button, appended} = fakeDocument();
  const remove = installIconTips(doc);
  fire(doc, 'pointerdown', {target: button});
  t.mock.timers.tick(500);
  fire(doc, 'pointercancel', {target: button});
  assert.equal(appended.length, 0);
  t.mock.timers.tick(1000);
  assert.equal(fire(doc, 'click', {target: button}).defaultPrevented, false);
  remove();
});
