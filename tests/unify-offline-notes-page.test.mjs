import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {paintNoteEntries, renderDailyNotes} from '../web/pages/daily-notes.mjs';
import {dailyNotesToday} from '../web/core/daily-notes-state.mjs';

const date = dailyNotesToday();
function node(tag = 'div') {
  const queries = new Map(), classes = new Set();
  const value = {tagName: String(tag).toUpperCase(), dataset: {}, children: [], value: '', textContent: '', innerHTML: '',
    selectionStart: 0, selectionEnd: 0, selectionDirection: 'none', scrollTop: 0, className: '', id: '',
    classList: {toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); }},
    querySelector(selector) { if (!queries.has(selector)) queries.set(selector, node()); return queries.get(selector); },
    querySelectorAll(selector) {
      const out = [];
      const match = el => {
        if (selector.startsWith('.')) return String(el.className || '').split(/\s+/).includes(selector.slice(1));
        if (selector.startsWith('#')) return el.id === selector.slice(1);
        return el.tagName === selector.toUpperCase();
      };
      const walk = el => { for (const child of el.children) { if (match(child)) out.push(child); walk(child); } };
      walk(value); return out;
    },
    removeAttribute(name) { delete this[name]; },
    setAttribute(name, next) { this[name] = next; },
    setSelectionRange(start, end, direction) { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; },
    insertBefore(child, before) {
      if (!child || typeof child !== 'object' || !('children' in child) && child.nodeType === 3) return child;
      child.remove(); const index = before ? this.children.indexOf(before) : -1;
      this.children.splice(index < 0 ? this.children.length : index, 0, child); child.parentNode = this; return child;
    },
    append(...children) { for (const child of children) this.insertBefore(child); },
    prepend(...children) { for (const child of [...children].reverse()) this.insertBefore(child, this.children[0] || null); },
    replaceChildren(...children) { for (const child of [...this.children]) child.remove(); for (const child of children) this.insertBefore(child); },
    remove() {
      if (!this.parentNode) return;
      const list = this.parentNode.children, index = list.indexOf(this); if (index >= 0) list.splice(index, 1); this.parentNode = null;
    },
  };
  Object.defineProperty(value, 'firstElementChild', {get: () => value.children[0] || null});
  Object.defineProperty(value, 'nextElementSibling', {get: () => value.parentNode?.children[value.parentNode.children.indexOf(value) + 1] || null});
  Object.defineProperty(value, 'hidden', {get() { return Boolean(this._hidden); }, set(next) { this._hidden = Boolean(next); }});
  return value;
}
function entryCard(root, id) {
  return [...root.querySelector('#notes-entry-list').children, ...root.querySelector('#notes-unpublished').children]
    .find(child => child.dataset.noteEntry === id);
}
function view(t, items = [], legacyExtra = {}) {
  const previous = globalThis.document, document = {
    createElement: tag => node(tag),
    createTextNode: text => ({nodeType: 3, textContent: String(text), data: String(text)}),
    activeElement: null,
  };
  globalThis.document = document; t.after(() => { globalThis.document = previous; });
  const root = node(); root.dataset.category = 'life';
  const current = {date, category: 'life', loaded: true, loading: false, canEdit: true, ids: items.map(item => item.id), error: ''};
  const legacy = {date, loaded: true, loading: false, canEdit: true, serverText: '旧线上原文', draft: '旧线上原文', version: 3,
    deleted: false, dirty: false, phase: 'saved', error: '', pending: null, updatedAt: null, ...legacyExtra};
  const map = new Map(items.map(item => [item.id, item])), store = {entry: id => map.get(id)};
  return {root, current, legacy, document, paint: options => paintNoteEntries(root, store, current, legacy, options)};
}
function entry(extra = {}) {
  return {id: randomUUID(), category: 'life', date, loaded: true, loading: false, canEdit: true,
    version: 0, localVersion: 2, serverText: '', durableText: '已写入本机的文字', draft: '已写入本机的文字', localQueued: true,
    dirty: false, deleted: false, phase: 'queued', error: '', pending: null, updatedAt: null, ...extra};
}

test('a durable queued entry with no server version remains visible and displays local text without claiming server save', t => {
  const item = entry(), v = view(t, [item]); v.paint();
  const card = entryCard(v.root, item.id);
  assert.ok(card); assert.equal(card.dataset.noteEntry, item.id);
  assert.equal(card.querySelector('.note-entry-reader').textContent, item.durableText);
  assert.equal(card.querySelector('.note-entry-status').textContent, '已存本机，待同步');
  assert.equal(card.querySelector('[data-note-entry-action="edit"]').hidden, false);
  assert.equal(item.serverText, ''); assert.equal(item.version, 0);
});
test('a snapshot-only trusted local document displays its cached text without inventing an API baseline', t => {
  const item = entry({localBacked: true, localQueued: false, localVersion: 4, phase: 'cached',
    durableText: '完整快照中的缓存文字', draft: '完整快照中的缓存文字'}), v = view(t, [item]); v.paint();
  const card = entryCard(v.root, item.id);
  assert.ok(card); assert.equal(card.querySelector('.note-entry-reader').textContent, item.durableText);
  assert.equal(card.querySelector('.note-entry-status').textContent, '本机缓存');
  assert.equal(item.version, 0); assert.equal(item.serverText, ''); assert.equal(item.contentHash, undefined);
});
test('a later unsaved draft is rendered as text while the durable queue and server baseline remain separate', t => {
  const item = entry({draft: '<img src=x onerror=alert(1)>', dirty: true, phase: 'dirty'}), v = view(t, [item]); v.paint();
  const card = entryCard(v.root, item.id), body = card.querySelector('.note-entry-reader');
  assert.equal(body.textContent, item.draft); assert.equal(body.innerHTML, '');
  assert.equal(item.durableText, '已写入本机的文字'); assert.equal(item.serverText, '');
});
test('legacy pending text remains viewable and exportable, including when its original server record was deleted', t => {
  const draft = '尚未确认的旧草稿全文', v = view(t, [], {draft, dirty: true, phase: 'unknown', deleted: true,
    pending: {kind: 'put', text: draft, saveId: randomUUID()}});
  v.paint({active: 'legacy'});
  const editor = v.root.querySelector('#notes-editor');
  assert.equal(editor.readOnly, true); assert.equal(editor.disabled, false); assert.equal(editor.hidden, false); assert.equal(editor.value, draft);
  assert.equal(v.root.querySelector('#notes-legacy-card [data-notes-action="export-legacy"]').hidden, false);
  for (const action of ['save', 'restore', 'delete', 'retry', 'use-server', 'use-draft', 'confirm-delete']) {
    const control = v.root.querySelector('[data-notes-action="' + action + '"]');
    assert.equal(control.hidden, true, action); assert.equal(control.disabled, true, action);
  }
  for (const selector of ['#notes-write-actions', '#notes-resolution', '#notes-delete-confirm'])
    assert.equal(v.root.querySelector(selector).hidden, true, selector);
  assert.equal(v.legacy.draft, draft); assert.ok(v.legacy.pending);
});
test('a confirmed legacy record offers read-only viewing without an unnecessary draft export action', t => {
  const v = view(t); v.paint();
  const card = v.root.querySelector('#notes-legacy-saved');
  assert.equal(card.querySelector('[data-notes-action="edit-legacy"]').textContent, '查看原有记录');
  assert.equal(card.querySelector('[data-notes-action="edit-legacy"]').hidden, false);
  assert.equal(card.querySelector('[data-notes-action="export-legacy"]').hidden, true);
  assert.equal(card.querySelector('.note-entry-status').textContent, '原有记录 · 只读');
  assert.match(renderDailyNotes(), /data-notes-action="export-legacy"/);
});
test('queued state updates reuse the focused editor node and preserve Chinese composition and caret', t => {
  const item = entry(), v = view(t, [item]); v.paint({active: item.id});
  const host = v.root.querySelector('#notes-active-entry'), card = host.firstElementChild, editor = card.querySelector('textarea');
  v.document.activeElement = editor; editor.dataset.composing = 'true'; editor.value = '拼音输入中的文字';
  editor.selectionStart = 3; editor.selectionEnd = 3; item.draft = '后台较早的本机快照';
  v.paint({active: item.id});
  assert.equal(host.firstElementChild, card); assert.equal(card.querySelector('textarea'), editor);
  assert.equal(editor.value, '拼音输入中的文字'); assert.equal(editor.selectionStart, 3); assert.equal(editor.selectionEnd, 3);
});

// ---- 卡片上「编辑」旁边的小垃圾桶（2026-12-24） ----
const binOf = card => ({bin: card.querySelector('.note-entry-bin'), ask: card.querySelector('.note-entry-bin-confirm')});
test('the card bin shows only for saved, editable entries and asks on that card before deleting', t => {
  const saved = entry({version: 3, phase: 'saved', localQueued: false, serverText: '已存上的字'}), other = entry({version: 2, phase: 'saved'});
  const v = view(t, [saved, other]); v.paint();
  let a = binOf(entryCard(v.root, saved.id)), b = binOf(entryCard(v.root, other.id));
  assert.equal(a.bin.hidden, false); assert.equal(a.bin.disabled, false); assert.equal(a.bin['aria-expanded'], 'false'); assert.equal(a.ask.hidden, true);
  // 点了这一张的垃圾桶：只在这一张上问，别的卡片不动。
  v.paint({confirmId: saved.id});
  a = binOf(entryCard(v.root, saved.id)); b = binOf(entryCard(v.root, other.id));
  assert.equal(a.ask.hidden, false); assert.equal(a.bin['aria-expanded'], 'true');
  assert.equal(b.ask.hidden, true); assert.equal(b.bin['aria-expanded'], 'false');
  v.paint();
  assert.equal(binOf(entryCard(v.root, saved.id)).ask.hidden, true);
});
test('the card bin is absent for read-only, deleted, never-saved or unfinished-draft entries and never clickable while saving or in conflict', t => {
  const cases = {
    readonly: entry({version: 3, phase: 'saved', canEdit: false}),
    deleted: entry({version: 3, phase: 'saved', deleted: true}),
    unsaved: entry({version: 0, localVersion: 0, phase: 'dirty', localQueued: false, durableText: '', draft: ''}),
    draft: entry({version: 3, phase: 'dirty', dirty: true, serverText: '旧字', durableText: '旧字', draft: '没写完的新字'}),
  };
  const saving = entry({version: 3, phase: 'saving', pending: {kind: 'put', saveId: randomUUID()}});
  const conflict = entry({version: 3, phase: 'conflict'}), unknown = entry({version: 3, phase: 'unknown'});
  const v = view(t, [...Object.values(cases), saving, conflict, unknown]);
  v.current.canEdit = true; v.paint({confirmId: cases.deleted.id});
  for (const [name, item] of Object.entries(cases)) {
    const card = entryCard(v.root, item.id);
    if (!card) continue;   // 没存过也没内容的那条本来就不画
    const {bin, ask} = binOf(card);
    assert.equal(bin.hidden, true, name); assert.equal(ask.hidden, true, name);
  }
  for (const item of [saving, conflict, unknown]) {
    const {bin} = binOf(entryCard(v.root, item.id));
    assert.ok(bin.hidden || bin.disabled, item.phase);   // 正在存、有冲突、结果待核对：要么不出现，要么点不了
  }
});
test('the card bin keeps the edit button, the ⋯ menu and the existing delete flow', async () => {
  const {readFile} = await import('node:fs/promises');
  const [page, controller, css, mobile] = await Promise.all(['../web/pages/daily-notes.mjs', '../web/daily-notes-controller.mjs', '../public/workbench.css',
    '../public/mobile.css'].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
  // 「编辑」「⋯」原样还在，垃圾桶紧跟在「编辑」后面；图标是线框的 trash，有读屏用的名字。
  const more = page.indexOf('class="btn text note-entry-more" type="button" data-note-more aria-label="更多操作" aria-haspopup="menu" hidden>⋯</button>');
  const edit = page.indexOf('<button class="btn text note-entry-edit" type="button" data-note-entry-action="edit">编辑</button>');
  const bin = page.indexOf('<button class="icon-btn plain note-entry-bin" type="button" data-note-entry-action="delete" aria-label="删除这条碎碎念" title="删除" hidden>');
  assert.ok(more > 0 && edit > more && bin > edit && bin - edit < 400, [more, edit, bin].join());
  assert.ok(page.slice(bin, bin + 260).includes("${icon('trash', 19)}</button>"));
  assert.match(page, /role="group" aria-label="确认删除这条碎碎念" hidden><p>删除这条碎碎念？<\/p>/);
  assert.match(page, /data-note-entry-action="cancel-delete">取消<\/button>' \+\s*'<button class="btn note-entry-bin-ok" type="button" data-note-entry-action="confirm-delete">确认删除/);
  // 确认以后走的还是原来那一条删除：entries.deleteEntry + 「已删除 · 撤销」+ 最近删除；没有新的删除接口。
  assert.match(controller, /else if \(action === 'confirm-delete'\) \{[\s\S]{0,400}entries\.deleteEntry\(id\)[\s\S]{0,300}noteWasDeleted\(/);
  assert.equal([...controller.matchAll(/entries\.deleteEntry\(/g)].length, 1);
  assert.match(controller, /else if \(action === 'delete'\) \{ notesConfirmEntry = id; paintDailyNotesPage\(\); if \(onCard\) focusNoteCard\(id, 'cancel-delete'\); \}/);
  assert.match(controller, /else if \(action === 'cancel-delete'\) \{ notesConfirmEntry = ''; paintDailyNotesPage\(\); if \(onCard\) focusNoteCard\(id, 'delete'\); \}/);
  assert.match(controller, /event\.key !== 'Escape'/);
  assert.match(controller, /popover\(trigger, edit \+ tools \+ remove, menu\)/);
  assert.match(controller, /data-note-menu-delete/);
  assert.match(css, /#notes-entry-list > \.note-entry-saved > \.note-entry-bin \{ display:none;/);
  // 保留旧版卡片的样式兼容。
  assert.match(css, /\.note-entry-saved \.note-entry-bin \{ position:absolute; top:6px; right:6px; width:var\(--size-control\)/);
  assert.match(css, /\.note-entry-saved:has\(> \.note-entry-bin:not\(\[hidden\]\)\) > \.note-entry-edit \{ right:calc\(6px \+ var\(--size-control\)\); \}/);
  assert.match(mobile, /> \.note-entry-saved > \.note-entry-bin \{\s*order:6; top:auto; right:auto; width:44px; min-width:44px; height:36px;/);
});
