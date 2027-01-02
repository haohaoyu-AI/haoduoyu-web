import {recordingIndex, openRecording, openRecordingTools, recordingLabels, dismissRecordingLabelSuggestion,
  recordingTransfers} from './recording-library.mjs';
import {api, apiNetwork} from './core/api.mjs';
import {state} from './core/state.mjs';
import {todoCountChange} from './core/todo-count.mjs';
import {dailyNotesToday} from './core/daily-notes-state.mjs';
import {dailyNotesTransport, observeFloatingNotes} from './daily-notes-controller.mjs';
import {getOfflineRuntime} from './offline/runtime.mjs';
import {navigate} from './controller.mjs';
import {mergeTodo, todoDay} from './core/todos-state.mjs';
import {paintTodos, observeTodoChanges} from './pages/todos.mjs';
import {beforeRefresh} from './offline/sw-client.mjs';
import {notifyFocusHost, readFocusCurrent, refreshFocus, rememberTodoTag, todoTagOf} from './focus-controller.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function checkedId(id) {
  if (!uuid.test(id)) throw new Error('标识无效');
  return id;
}
function day(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期无效');
  return date;
}
function notes(category) {
  if (!['life', 'work'].includes(category)) throw new Error('分类无效');
  const owner = state.me;
  return dailyNotesTransport(category, owner, () => {
    if (!owner?.publicBusiness || state.me?.id !== owner.id || !state.me.publicBusiness) throw new Error('公开工作区尚未就绪');
  });
}
function installDraftCapture(page) {
  const fields = new Map();
  let previous = '[]';
  function snapshot() {
    for (const [editor, edit] of fields) {
      if (!editor.isConnected || (editor.value ?? editor.textContent) !== edit.text) fields.delete(editor);
    }
    return [...fields.values()];
  }
  function publish() {
    const value = snapshot(), encoded = JSON.stringify(value);
    if (encoded !== previous) page.chrome.webview.postMessage(['app-edit-state', value]);
    previous = encoded;
  }
  new page.MutationObserver(() => { if (fields.size) publish(); }).observe(page.document, {childList: true, subtree: true});
  page.document.addEventListener('input', event => {
    const editor = event.target;
    if (!editor.matches?.('textarea,input[type=text],input:not([type]),[contenteditable=true]') ||
        editor.closest('form:has(input[type=password])')) return;
    const text = editor.value ?? editor.textContent;
    if (text) fields.set(editor, {page: page.document.title, label: editor.getAttribute('aria-label') || editor.placeholder || '输入', text, journaled: false});
    else fields.delete(editor);
    publish();
  }, true);
  return snapshot;
}
/** 桌面端录音选 OpenAI 时，把一段 MP3（base64）交给网站转写和整理；失败时返回 {error, status}，方便桌面端显示原因。 */
async function processRecording({audio}) {
  if (typeof audio !== 'string' || !audio || audio.length > 17 * 1024 * 1024) return {error: '录音片段无效', status: 400};
  const bytes = Uint8Array.from(atob(audio), char => char.charCodeAt(0));
  const headers = {Accept: 'application/json', 'Content-Type': 'audio/mpeg'};
  if (state.me?.csrfToken) headers['X-CSRF-Token'] = state.me.csrfToken;
  if (state.me?.publicBusiness) headers['X-Public-Business'] = '1';
  let response;
  try {
    response = await fetch('/api/v1/recording/process', {method: 'POST', credentials: 'same-origin', headers, body: bytes});
  } catch { return {error: '暂时连不上网站，请检查网络', status: 0}; }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload?.error?.message || '网站没有完成录音整理（HTTP ' + response.status + '）';
    return {error, status: response.status, code: payload?.error?.code || null};
  }
  return payload?.data ?? {error: '网站返回内容无法读取', status: response.status};
}
/** 网站给桌面端的新增桥接：待办标签、备注、挂件标签、专注。 */
function bridgeExtras(workspace, updateTodo) {
  async function tagged(row, tag) {
    if (tag !== undefined) return {...row, tag};
    let known = todoTagOf(row.id);
    // 本页没缓存这条待办的标签时，去网站读一次，不要回一个错的 null。
    if (known === null) known = (await api('/todo-tags?ids=' + checkedId(row.id)).catch(() => null))?.tags?.[row.id] ?? null;
    return {...row, tag: known};
  }
  async function saveTag(id, tag) {
    const saved = await api('/todo-tags/' + checkedId(id), {method: 'PUT', body: {tag: tag || null}});
    rememberTodoTag(id, saved.tag);
    return saved.tag;
  }
  async function focusWrite(path, body) {
    const row = await api('/focus' + path, {method: 'POST', body});
    notifyFocusHost();
    void refreshFocus(true);
    return row;
  }
  const focusId = id => '/sessions/' + checkedId(id);
  return {
    async createTodo({id, date, text, tag, expectedScope}) {
      workspace(expectedScope);
      const row = await updateTodo(api('/todos', {method: 'POST', body: {id: checkedId(id), date: day(date), text}}));
      if (!tag) return {...row, tag: null};
      // 待办已经建好了：标签没存上也照样返回这一行，另附 tag_error，免得桌面端以为没建成又重建。
      try { return {...row, tag: await saveTag(row.id, tag)}; }
      catch (error) { return {...row, tag: null, tag_error: error?.message || '标签没有保存'}; }
    },
    async setTodoNote({id, note, version, expectedScope}) {
      workspace(expectedScope);
      return tagged(await updateTodo(api('/todos/' + checkedId(id) + '/note', {method: 'PATCH', body: {note, version}})));
    },
    async setTodoTag({id, tag}) {
      workspace();
      return {todo_id: id, tag: await saveTag(id, tag)};
    },
    todoTags({ids}) {
      workspace();
      return api('/todo-tags?ids=' + ids.map(checkedId).join(','));
    },
    async widgetTags() {
      workspace();
      const settings = await api('/widget-settings');
      return {tags: settings.tags, available: settings.available, version: settings.version};
    },
    processRecording: input => { workspace(); return processRecording(input); },
    focusCurrent() { workspace(); return readFocusCurrent(); },
    focusSummary({period = 'day', date, label} = {}) {
      workspace();
      const query = new URLSearchParams({period});
      if (date) query.set('date', day(date));
      if (label) query.set('label', label);
      return api('/focus/summary?' + query);
    },
    focusStart({id = crypto.randomUUID(), label, todoId, todoText, plannedMinutes, device = '桌面端'} = {}) {
      workspace();
      const body = {id: checkedId(id), device};
      if (label) body.label = label;
      if (todoId) { body.todo_id = checkedId(todoId); body.todo_text = todoText; }
      if (plannedMinutes) body.planned_minutes = plannedMinutes;
      return focusWrite('/sessions', body);
    },
    focusPause({id, version, device = '桌面端'}) { workspace(); return focusWrite(focusId(id) + '/pause', {version, device}); },
    focusResume({id, version, device = '桌面端'}) { workspace(); return focusWrite(focusId(id) + '/resume', {version, device}); },
    focusFinish({id, version, endAt, device = '桌面端'}) {
      workspace();
      return focusWrite(focusId(id) + '/finish', {version, device, ...(endAt ? {end_at: endAt} : {})});
    },
    focusRecord({id, label, todoId, todoText, startedAt, endedAt, focusedSeconds, device = '桌面端'}) {
      workspace();
      const body = {id: checkedId(id), started_at: startedAt, ended_at: endedAt, focused_seconds: focusedSeconds, device};
      if (label) body.label = label;
      if (todoId) { body.todo_id = checkedId(todoId); body.todo_text = todoText; }
      return focusWrite('/records', body);
    },
  };
}
function installHostEvents(page) {
  const settings = () => {
    const button = page.document?.querySelector?.('[data-rl-action="desktop-settings"]');
    if (button) button.hidden = page.__haoduoyuRecordingSettings !== true;
  };
  settings();
  page.addEventListener?.('haoduoyu-app-ready', settings);
  page.addEventListener?.('focus', settings);
  page.chrome.webview.addEventListener?.('message', event => {
    if (event.data === 'focus-changed') void refreshFocus(true);
    if (event.data === 'recording-settings-ready') settings();
  });
}
export function installDesktopBridge(page) {
  if (page !== page.top || page.location.origin !== 'https://haoduoyu.xyz' || page.haoduoyuDesktop) return;
  if (page.__haoduoyuDesktopVersion !== 1 || typeof page.chrome?.webview?.postMessage !== 'function') {
    const retry = () => {
      if (page.__haoduoyuDesktopVersion !== 1 || typeof page.chrome?.webview?.postMessage !== 'function') return;
      page.removeEventListener?.('haoduoyu-app-ready',retry);
      page.removeEventListener?.('focus',retry);
      installDesktopBridge(page);
    };
    page.addEventListener?.('haoduoyu-app-ready',retry);
    page.addEventListener?.('focus',retry);
    return;
  }
  const snapshot = installDraftCapture(page);
  installHostEvents(page);
  let changedTimer;
  function changed() {
    if (changedTimer) return;
    changedTimer = page.setTimeout(() => {
      changedTimer = 0;
      page.chrome.webview.postMessage('widget-changed');
    }, 250);
  }
  observeTodoChanges(changed);
  observeFloatingNotes(changed);
  function workspace(expected) {
    const runtime = getOfflineRuntime();
    if (!state.me?.publicBusiness || state.me.id !== 'public-business') throw new Error('公开工作区尚未就绪');
    if (expected && (runtime?.state.scope !== expected || runtime?.state.verifiedScope !== expected)) throw new Error('旧工作区归属尚未核实');
  }
  const readTodos = date => { workspace(); return api('/todos?date=' + day(date)); };
  async function updateTodo(promise) {
    const row = await promise;
    mergeTodo(todoDay(row.date), row);
    if (state.page === 'todos' && !page.document.activeElement?.matches('input,textarea,[contenteditable=true]')) paintTodos();
    return row;
  }
  Object.defineProperty(page, 'haoduoyuDesktop', {value: Object.freeze({
    version: 1, snapshot, recordingIndex, openRecording, openRecordingTools, recordingLabels,
    dismissRecordingLabelSuggestion, recordingTransfers,
    async flushDrafts() {
      const resume = await beforeRefresh(page);
      await resume();
    },
    readTodos,
    ...bridgeExtras(workspace, updateTodo),
    setCompleted({id, completed, version, expectedScope}) {
      workspace(expectedScope);
      return updateTodo(api('/todos/' + checkedId(id), {method: 'PATCH', body: {completed, version}}));
    },
    async openTodo({id}) {
      checkedId(id);
      workspace();
      await navigate('todos');
      for (let n = 0; n < 30 && state.page === 'todos'; n++) {
        const row = page.document.querySelector('[data-todo-id="' + id + '"]');
        if (row) { row.focus(); break; }
        await new Promise(resolve => page.setTimeout(resolve, 50));
      }
    },
    async increment({id, date, version}) {
      const row = (await readTodos(date)).items.find(item => item.id === checkedId(id));
      const note = row && todoCountChange(row.note, 'add');
      if (!row || row.version !== version || note == null) throw new Error('待办已变化，请刷新');
      return updateTodo(api('/todos/' + id + '/note', {method: 'PATCH', body: {note, version}}));
    },
    readNotes: ({date, category}) => notes(category).noteRead('/note-entries?category=' + category + '&date=' + day(date)),
    labels: () => apiNetwork('/note-entries/labels', {headers: {'X-Note-Labels-Version': '3', 'X-Note-Labels-Archive': '1'}}),
    createNote({id, date, category, text, labels}) {
      if (day(date) !== dailyNotesToday()) throw new Error('往日碎碎念保留在本机');
      return notes(category).noteWrite('/note-entries/' + checkedId(id),
        {method: 'PUT', body: {date, category, text, labels, version: 0, save_id: id}});
    }
  })});
}
