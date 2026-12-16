// 少字版 PR 2 独审后的修复（2026-12-16）：
// 1. 手机里搜日记选「旧的在上」真的旧的在上，「查看更多」只往后接；
// 2. 图钉、标签垃圾桶、每条的垃圾桶都带长按小字，长按不改置顶、不进删除；
// 3. 碎碎念时间轴的顺序也记在这台手机上。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {localSearchPage, ordered, siteSearchPage} from '../web/diary-order.mjs';
import {installIconTips} from '../web/ui/icon-tip.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const day = n => `20${String(10 + Math.floor((n - 1) / 12)).padStart(2, '0')}-${String((n - 1) % 12 + 1).padStart(2, '0')}-01`;
// 编号越大越新；手机里的日记本给出来是新的在前。
const diaries = count => Array.from({length: count}, (_, i) => ({id: 'd' + (count - i), date: day(count - i)}));
const ids = page => page.items.map(item => item.id);

test('手机里搜到 3 篇：旧的在上就是 1、2、3，新的在上是 3、2、1', () => {
  assert.deepEqual(ids(localSearchPage({items: diaries(3), complete: true, order: 'asc', limit: 50})), ['d1', 'd2', 'd3']);
  assert.deepEqual(ids(localSearchPage({items: diaries(3), complete: true, order: 'desc', limit: 50})), ['d3', 'd2', 'd1']);
});

test('手机里搜到 65 篇：旧的在上首屏 1–50，「查看更多」接着 51–65，不往已看过的上面插', () => {
  const first = localSearchPage({items: diaries(65), complete: true, order: 'asc', limit: 50});
  assert.deepEqual(ids(first), Array.from({length: 50}, (_, i) => 'd' + (i + 1)));
  assert.equal(first.total, 65);
  assert.equal(first.next, 50);
  const more = localSearchPage({items: diaries(65), complete: true, order: 'asc', limit: 100});
  assert.deepEqual(ids(more).slice(0, 50), ids(first), '已经看过的那 50 篇位置不动');
  assert.deepEqual(ids(more).slice(50), Array.from({length: 15}, (_, i) => 'd' + (51 + i)));
  assert.equal(more.next, null);
  assert.equal(new Set(ids(more)).size, 65, '不重、不漏');
});

test('今天也搜到：先并上、去重再排；旧的在上时今天在最后，新的在上时在最前', () => {
  const hit = {id: 'today', date: '2026-12-16'};
  const asc = localSearchPage({items: diaries(3), complete: true, hit, order: 'asc', limit: 50});
  assert.deepEqual(ids(asc), ['d1', 'd2', 'd3', 'today']);
  assert.equal(asc.total, 4);
  assert.deepEqual(ids(localSearchPage({items: diaries(3), complete: true, hit, order: 'desc', limit: 50})), ['today', 'd3', 'd2', 'd1']);
  const already = [{id: 'saved-today', date: '2026-12-16'}, ...diaries(2)];
  assert.deepEqual(ids(localSearchPage({items: already, complete: true, hit, order: 'asc', limit: 50})), ['d1', 'd2', 'saved-today'], '同一天不重复');
  const full = localSearchPage({items: diaries(60), complete: true, hit, order: 'asc', limit: 50});
  assert.equal(full.items.length, 50, '并上今天后照样一页 50 篇');
  assert.equal(full.items[0].id, 'd1');
});

test('没日期的不管哪种顺序都在最后；断网时照样排，提示「没找全」留着', () => {
  const items = [...diaries(3), {id: 'undated', date: null}];
  assert.deepEqual(ids(localSearchPage({items, complete: true, order: 'asc', limit: 50})), ['d1', 'd2', 'd3', 'undated']);
  const offline = localSearchPage({items, complete: false, partial: 'offline', order: 'asc', limit: 50});
  assert.equal(offline.partial, 'offline');
  assert.deepEqual(ids(offline), ['d1', 'd2', 'd3', 'undated']);
  assert.deepEqual(ordered(items, 'desc'), items);
});

test('网站上搜到的：没翻完不排、不放按钮；翻完了照样排', () => {
  const half = siteSearchPage({items: diaries(65).slice(0, 50), total: 65, next: 50}, null, 'asc');
  assert.equal(half.sortable, false);
  assert.equal(half.items[0].id, 'd65');
  const all = siteSearchPage({items: diaries(65), total: 65, next: null}, null, 'asc');
  assert.equal(all.sortable, true);
  assert.deepEqual(ids(all).slice(0, 3), ['d1', 'd2', 'd3']);
});

test('日记页接的是新的搜索一页，不再先倒一次再倒一次', () => {
  const source = read('web/diary-controller.mjs');
  assert.match(source, /localSearchPage\(/);
  assert.match(source, /siteSearchPage\(/);
  assert.doesNotMatch(source, /function localFound/);
});

function useStorage() {
  const data = new Map();
  globalThis.localStorage = {getItem: key => data.has(key) ? data.get(key) : null, setItem: (key, value) => data.set(key, String(value))};
  return data;
}

test('排序记在这台手机上：日记和碎碎念时间轴各记各的，没记过是新的在上', async () => {
  const data = useStorage();
  const {diaryOrderKey, notesOrderKey, savedOrder, saveOrder} = await import('../web/core/sort-order.mjs');
  assert.equal(savedOrder(notesOrderKey), 'desc');
  assert.equal(saveOrder(notesOrderKey, 'asc'), 'asc');
  assert.equal(savedOrder(notesOrderKey), 'asc');
  assert.equal(savedOrder(diaryOrderKey), 'desc');
  assert.equal(data.get('haoduoyu.notes.order'), 'asc');
  assert.equal(saveOrder(diaryOrderKey, 'garbage'), 'desc');
  const notes = read('web/daily-notes-controller.mjs');
  assert.match(notes, /savedOrder\(notesOrderKey\)/, '时间轴打开时读这台手机上次选的');
  assert.match(notes, /saveOrder\(notesOrderKey,/, '换顺序时记下来');
});

// 长按小字：带 data-tip 的按钮按住半秒只出小字，松手那一下点击被挡住。
function fakePage() {
  const listeners = new Map(), appended = [];
  const doc = {addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type),
    dispatch: event => listeners.get(event.type)?.(event), documentElement: {clientWidth: 390},
    body: {append: node => { appended.push(node); node.remove = () => appended.splice(appended.indexOf(node), 1); }},
    createElement: () => ({style: {}, setAttribute() {}, getBoundingClientRect: () => ({width: 60, height: 30})})};
  return {doc, appended};
}
const fire = (doc, type, target) => {
  const event = {type, target, pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 0, clientY: 0, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() {}};
  doc.dispatch(event);
  return event;
};
function asButton(node) {
  node.isConnected = true;
  node.closest = selector => selector === '[data-tip]' && node.dataset.tip ? node : null;
  node.getBoundingClientRect = () => ({left: 100, top: 200, width: 40, height: 40, bottom: 240});
  return node;
}

test('长按图钉只出「置顶」小字，不改置顶；轻点一下只改一次', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  useStorage();
  globalThis.document = {createElement: () => ({dataset: {}, attrs: {}, setAttribute(name, value) { this.attrs[name] = value; }})};
  const {pinButton, readPins, togglePin} = await import('../web/note-label-pins.mjs');
  const {doc, appended} = fakePage();
  const remove = installIconTips(doc);
  // 页面里点图钉就是 togglePin；点击被挡住就不切。
  const click = pin => { if (!fire(doc, 'click', pin).defaultPrevented) togglePin(pin.dataset.labelName); };
  const pin = asButton(pinButton('生活'));
  assert.equal(pin.dataset.tip, '置顶');
  fire(doc, 'pointerdown', pin);
  t.mock.timers.tick(650);
  assert.equal(appended[0]?.textContent, '置顶');
  fire(doc, 'pointerup', pin);
  click(pin);
  assert.deepEqual(readPins(), ['大便统计'], '长按松手不改置顶');
  t.mock.timers.tick(1000);
  fire(doc, 'pointerdown', pin);
  t.mock.timers.tick(120);
  fire(doc, 'pointerup', pin);
  click(pin);
  assert.deepEqual(readPins(), ['大便统计', '生活'], '轻点照常置顶，只改一次');
  assert.equal(pinButton('生活').dataset.tip, '取消置顶', '置顶后的小字跟着变');
  remove();
  delete globalThis.document;
});

test('标签和每条记录的垃圾桶也带长按小字，长按不会进删除确认', () => {
  assert.match(read('web/daily-notes-controller.mjs'), /button\.title = button\.dataset\.tip = buttonText/);
  assert.match(read('web/pages/daily-notes.mjs'), /data-note-entry-action="delete" aria-label="删除" title="删除" data-tip="删除"/);
});
