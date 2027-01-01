import {validCustomNoteLabel} from './core/note-entries-state.mjs';

function token(editor) {
  const end = editor.selectionStart;
  if (end !== editor.selectionEnd) return null;
  const match = /[#＃]([^\s#＃]*)$/u.exec(editor.value.slice(0, end));
  return match && {start:match.index, end, name:match[1].normalize('NFC')};
}

function fitPanel(editor, panel) {
  const viewport = window.visualViewport;
  const bottom = viewport ? viewport.height + viewport.offsetTop : innerHeight;
  const nav = document.querySelector('.mobile-nav')?.getBoundingClientRect();
  const edge = nav?.height ? Math.min(bottom, nav.top) : bottom;
  const room = edge - panel.getBoundingClientRect().top - 12;
  if (room < 96 && editor.getBoundingClientRect().top > 12) {
    window.scrollBy(0, Math.min(108 - room, editor.getBoundingClientRect().top - 12));
  }
  panel.style.maxHeight = Math.max(96, Math.min(240, room)) + 'px';
}

function renderChoices(editor, field, panel) {
  const query = token(editor), name = query?.name || '';
  const options = [...field.querySelectorAll('[data-note-label]')];
  const key = JSON.stringify([name, options.map(input => [input.value, input.checked])]);
  if (!panel.hidden && panel.dataset.key === key) return false;
  panel.dataset.key = key;
  const children = [];
  function add(value, checked, fresh = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.choice = value;
    if (fresh) button.dataset.create = 'true';
    else button.setAttribute('aria-pressed', String(checked));
    button.textContent = fresh ? '+ 新建「' + value + '」' : (checked ? '✓ ' : '# ') + value;
    children.push(button);
  }
  if (validCustomNoteLabel(name) && !options.some(input => input.value === name)) add(name, false, true);
  for (const input of options) {
    if (input.value.toLowerCase().includes(name.toLowerCase())) add(input.value, input.checked);
  }
  panel.replaceChildren(...(children.length ? children : ['没有匹配的标签，请检查名称（最多 32 字）']));
  panel.scrollTop = 0;
  panel.hidden = false;
  return true;
}

function bindPickerEvents(active, {close, show, choose, fit}) {
  for (const type of ['pointerdown', 'focusin']) document.addEventListener(type, event => {
    if (!event.target.closest('.note-label-picker, [data-note-entry-editor], .note-entry-label-options')) close();
    if (type === 'focusin' && event.target.dataset.noteEntryEditor) show(event.target);
  }, true);
  document.addEventListener('mousedown', event => {
    if (event.target.closest('.note-label-picker')) event.preventDefault();
  });
  document.addEventListener('click', event => {
    if (event.target.dataset.noteEntryEditor) show(event.target);
    const button = event.target.closest('.note-label-picker button');
    if (button) void choose(button);
  });
  for (const type of ['input','compositionend','change']) document.addEventListener(type, event => {
    if (event.isComposing) return;
    if (event.target.dataset.noteEntryEditor && type !== 'change') show(event.target);
    if (active() && event.target.dataset.noteLabel) show(active().editor);
  });
  document.addEventListener('keydown', event => {
    const current = active();
    if (current && event.key === 'Escape' && current.editor.dataset.composing !== 'true' && !event.isComposing && event.keyCode !== 229) {
      event.stopPropagation();
      close();
    }
  }, true);
  document.addEventListener('keyup', event => {
    if (active()?.editor === event.target && /^(Arrow|Home|End)/.test(event.key)) show(event.target);
  });
  window.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('scroll', fit);
}

export function registerLabelPicker(create, change) {
  let current, revision = 0;
  // A late creation may update the catalogue, but never consume text after an edit or blur.
  for (const type of ['input', 'compositionstart', 'blur']) document.addEventListener(type, event => {
    if (current?.editor === event.target) revision++;
  }, true);
  function close() {
    if (!current) return;
    current.panel.hidden = true;
    current = null;
  }
  function fit() {
    if (!current) return;
    const {editor, panel} = current;
    if (!editor.getClientRects().length) return close();
    fitPanel(editor, panel);
  }
  function show(editor) {
    if (editor.dataset.composing === 'true') return;
    const node = editor.closest('.note-entry-editing');
    const field = node.querySelector('.note-entry-labels');
    if (field.disabled || field.hidden) {
      close();
      if (!field.hidden && !editor.readOnly) current = {editor, panel:node.querySelector('.note-label-picker')};
      return;
    }
    const panel = node.querySelector('.note-label-picker');
    if (current?.editor !== editor) {
      close();
      current = {editor, panel};
    }
    if (renderChoices(editor, field, panel)) fit();
  }
  document.addEventListener('note-labels-ready', () => {
    if (current?.editor.isConnected) show(current.editor);
  });
  async function choose(button) {
    if (!current || !current.panel.contains(button)) return;
    const session = current, {editor, panel} = session;
    const value = button.dataset.choice, query = token(editor), original = editor.value;
    if (editor.dataset.composing === 'true') return;
    if (button.dataset.create && query?.name !== value) return show(editor);
    if (button.dataset.create) {
      if (document.activeElement === button) editor.focus({preventScroll:true});
      const started = revision;
      button.disabled = true;
      const error = await create(editor.closest('#daily-notes'), value);
      button.disabled = false;
      if (session !== current || !editor.isConnected || !editor.getClientRects().length ||
          started !== revision || document.activeElement !== editor || editor.value !== original ||
          editor.selectionStart !== query.end || editor.selectionEnd !== query.end || editor.dataset.composing === 'true') return;
      if (error) { button.textContent = error; return; }
    }
    const field = editor.closest('.note-entry-editing').querySelector('.note-entry-labels');
    if (field.disabled) return;
    const selected = [...field.querySelectorAll('input:checked')].map(input => input.value);
    const next = selected.includes(value) ? query ? selected : selected.filter(label => label !== value) : [...selected, value];
    if (!change(editor, next)) return;
    if (query) {
      editor.setRangeText('', query.start, query.end, 'end');
      editor.dispatchEvent(new Event('input', {bubbles:true}));
    }
    const scroll = panel.scrollTop;
    editor.focus({preventScroll:true});
    show(editor);
    if (!query) panel.scrollTop = scroll;
  }
  bindPickerEvents(() => current, {close, show, choose, fit});
}
