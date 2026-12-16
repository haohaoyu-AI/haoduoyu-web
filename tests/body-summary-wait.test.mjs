import test from 'node:test';
import assert from 'node:assert/strict';

// 身体小结等待中切页再回来：页面换了一张新卡片，请求结束后要画到新卡片上（小鱼消失、按钮能点、出错提示看得到）。
// 只用假网站和一个很小的假页面，数据都是编的。
class Node {
  constructor(tag) { Object.assign(this, {tagName:tag.toUpperCase(), className:'', hidden:false, disabled:false, open:false, children:[], own:'', on:{}}); }
  get textContent() { return this.own + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.own = String(text); this.children = []; }
  get childElementCount() { return this.children.length; }
  append(...nodes) { this.children.push(...nodes.filter(Boolean)); }
  replaceChildren(...nodes) { this.children = nodes.filter(Boolean); }
  setAttribute() {}
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
  all() { return [this, ...this.children.flatMap(child => child.all())]; }
  waiting() { return this.all().filter(node => node.className.split(' ').includes('hdy-wait')); }
  button(text) { return this.all().find(node => node.tagName === 'BUTTON' && node.textContent === text); }
}
const page = () => { const card = new Node('section'); card.hidden = true; return {card, querySelector: sel => sel === '#body-summary' ? card : null}; };
const tick = () => new Promise(resolve => { setTimeout(resolve, 0); });
const week = {week_start:'2026-12-07', week_end:'2026-12-13', complete:true, headline:'合成小结：本周平稳', stats:{bowel:4},
  sections:[], alerts:[], generated_at:'2026-12-14T01:00:00.000Z'};

function site(t) {
  const before = {fetch:globalThis.fetch, document:globalThis.document}, held = [];
  globalThis.document = {createElement: tag => new Node(tag)};
  globalThis.fetch = (url, init = {}) => new Promise((resolve, reject) => { held.push({url:String(url), method:init.method || 'GET', resolve, reject}); });
  t.after(() => { globalThis.fetch = before.fetch; globalThis.document = before.document; });
  const next = async () => { for (let i = 0; i < 50 && !held.length; i++) await tick(); assert.ok(held.length, '应该有一个请求在等'); return held.shift(); };
  return {next};
}
const ok = data => new Response(JSON.stringify({data}), {status:200, headers:{'Content-Type':'application/json'}});
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };

test('身体小结读取中切页再回来，读到后新卡片显示小结，小鱼消失', async t => {
  const {next} = site(t);
  const {paintBodySummary, BODY_SUMMARY_LABEL} = await import('../web/body-summary-controller.mjs?wait-ok');
  const first = page();
  paintBodySummary(first, BODY_SUMMARY_LABEL);
  const read = await next();
  assert.equal(first.card.waiting().length, 1, '先看到等待小鱼');
  const back = page(); // 切去别的页再回来：碎碎念重画，换了一张卡片
  paintBodySummary(back, BODY_SUMMARY_LABEL);
  assert.equal(back.card.waiting().length, 1);
  read.resolve(ok({configured:true, last:week, current:null}));
  await settle();
  assert.deepEqual(back.card.waiting(), [], '读完了，当前页不该还在转');
  assert.match(back.card.textContent, /合成小结：本周平稳/);
  assert.equal(back.card.button('更新到今天').disabled, false);
});

test('身体小结生成中切页再回来，断网后新卡片显示出错提示，小鱼消失、按钮能点', async t => {
  const {next} = site(t);
  const {paintBodySummary, BODY_SUMMARY_LABEL} = await import('../web/body-summary-controller.mjs?wait-offline');
  const first = page();
  paintBodySummary(first, BODY_SUMMARY_LABEL);
  (await next()).resolve(ok({configured:true, last:week, current:null}));
  await settle();
  first.card.button('更新到今天').on.click[0]();
  const make = await next();
  assert.equal(make.method, 'POST');
  assert.equal(first.card.waiting().length, 1, '整理中看到小鱼');
  const back = page();
  paintBodySummary(back, BODY_SUMMARY_LABEL);
  assert.equal(back.card.waiting().length, 1, '回来时还在整理');
  assert.equal(back.card.button('更新到今天').disabled, true);
  make.reject(new TypeError('Failed to fetch'));
  await settle();
  assert.deepEqual(back.card.waiting(), [], '请求结束了，当前页不该还在转');
  assert.ok(back.card.all().some(node => node.className === 'body-summary-error' && node.textContent), '出错提示要在当前页');
  assert.equal(back.card.button('更新到今天').disabled, false);
});
