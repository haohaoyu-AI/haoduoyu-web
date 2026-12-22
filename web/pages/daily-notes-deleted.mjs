import {apiNetwork} from '../core/api.mjs';
import {storage} from '../core/storage.mjs';
import {state} from '../core/state.mjs';
import {getOfflineRuntime} from '../offline/runtime.mjs';
import {openModal} from '../ui/modal.mjs';
import {actionToast} from '../ui/toast.mjs';

// 删掉的碎碎念：删完马上能「撤销」，之后在「最近删除」里也能「恢复」。都走网站原来的恢复接口。
// 名单来自本机已同步的最近 60 天，加上这台设备刚删的；字每次现问网站，不另外存一份。
const DELETED_PAGE = 10, DELETED_KEPT = 30, noteHeaders = {'X-Note-Labels-Version': '3'};
let deletedHooks = null, deletedShown = 0, deletedRows = [];
/** identity()：现在是谁；restored(row)：恢复好了，让页面重读那一天；root()：碎碎念页面根节点，不在就给空。 */
export function configureDeletedNotes(hooks) { deletedHooks = hooks; }

const deletedKey = () => state.me?.id ? 'haoduoyu:notes-deleted:' + state.me.id : '';
function deletedHere() {
  try {
    const rows = JSON.parse(storage.get(deletedKey()) || '[]');
    return Array.isArray(rows) ? rows.filter(row => row?.id && row.date && ['life', 'work'].includes(row.category)) : [];
  } catch { return []; }
}
function rememberDeleted({id, category, date}) {
  const rows = [{id, category, date, deleted_at: new Date().toISOString()}, ...deletedHere().filter(row => row.id !== id)];
  if (deletedKey()) storage.set(deletedKey(), JSON.stringify(rows.slice(0, DELETED_KEPT)));
}
function forgetDeleted(id) {
  if (deletedKey()) storage.set(deletedKey(), JSON.stringify(deletedHere().filter(row => row.id !== id)));
}
async function deletedNoteList() {
  const synced = await Promise.resolve(getOfflineRuntime()?.deletedNotes?.()).catch(() => null) || [];
  const rows = new Map([...deletedHere(), ...synced].map(row => [row.id, row]));
  return [...rows.values()].sort((a, b) => String(b.deleted_at).localeCompare(String(a.deleted_at)));
}
/** 今天那一页最底下的「最近删除」：有删过的才出现。 */
export async function paintDeletedEntry() {
  const identity = deletedHooks?.identity(), rows = identity ? await deletedNoteList() : [];
  if (identity !== deletedHooks?.identity()) return;
  const button = deletedHooks?.root()?.querySelector('[data-notes-action="recent-deleted"]');
  if (button) button.hidden = !rows.length;
}
// 刚删的那一下可能还在本机队列里：先等它上了网站，不然恢复会和它撞上。
async function deletionSettled(id) {
  const offline = getOfflineRuntime();
  if (!offline?.noteQueueBusy) return true;
  for (let i = 0; i < 24; i++) {
    if (!await offline.noteQueueBusy(id)) return true;
    if (i === 0) void offline.sync?.().catch?.(() => {});
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}
/** 恢复一条。先看网站上现在是第几版、是不是还删着，所以点几次、断在半路再点，都只会恢复一次。 */
export async function restoreDeletedNote(row) {
  const identity = deletedHooks.identity(), path = '/note-entries/' + encodeURIComponent(row.id);
  const same = () => { if (identity !== deletedHooks.identity()) throw new Error('身份已变化，请重新打开。'); };
  if (!await deletionSettled(row.id)) throw new Error('删除还没传到网站，联网后再恢复。');
  same();
  const now = await apiNetwork(path, {headers: noteHeaders}); same();
  if (now.deleted) await apiNetwork(path + '/restore', {method: 'POST', headers: noteHeaders,
    body: {version: now.version, save_id: crypto.randomUUID()}});
  same(); forgetDeleted(row.id);
  await deletedHooks.restored(row);
  void paintDeletedEntry();
}
const restoreProblem = error => error?.code === 'NETWORK_UNAVAILABLE' ? '没有网络，联网后再恢复。' : error?.message || '没恢复成，请再点一次。';
/** 刚删完：记下来，并给几秒钟的「撤销」。 */
export function noteWasDeleted({id, category, date}) {
  const row = {id, category, date};
  rememberDeleted(row);
  void paintDeletedEntry();
  actionToast('已删除', '撤销', async () => {
    try { await restoreDeletedNote(row); } catch (error) { return restoreProblem(error); }
  });
}

const deletedDay = value => value ? `${Number(value.slice(5, 7))}月${Number(value.slice(8, 10))}日` : '';
const beijing = value => Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value) + 8 * 3600000).toISOString() : '';
function deletedItem(row, note) {
  const item = document.createElement('li'), text = document.createElement('p'), foot = document.createElement('div');
  const when = document.createElement('small'), message = document.createElement('p'), button = document.createElement('button');
  const removed = beijing(note.deleted_at);
  text.className = 'notes-deleted-text'; text.textContent = note.text || '（空白）';
  when.textContent = deletedDay(note.date) + ' 记的' + (removed ? '，' + deletedDay(removed) + ' ' + removed.slice(11, 16) + ' 删的' : '');
  message.className = 'form-message'; message.setAttribute('role', 'alert');
  button.type = 'button'; button.className = 'btn small'; button.textContent = '恢复';
  button.addEventListener('click', async () => {
    button.disabled = true; button.textContent = '恢复中…'; message.textContent = '';
    try {
      await restoreDeletedNote({id: row.id, category: note.category, date: note.date});
      button.remove(); when.textContent = '已恢复到 ' + deletedDay(note.date);
    } catch (error) { button.disabled = false; button.textContent = '恢复'; message.textContent = restoreProblem(error); }
  });
  foot.className = 'notes-deleted-foot'; foot.append(when, button); item.append(text, foot, message);
  return item;
}
async function showMoreDeleted(host) {
  const list = host.querySelector('ul'), status = host.querySelector('p[role=status]'), more = host.querySelector('[data-more]');
  const batch = deletedRows.slice(deletedShown, deletedShown + DELETED_PAGE), identity = deletedHooks.identity();
  more.hidden = true; status.textContent = ''; status.classList.add('hdy-wait');
  const notes = await Promise.all(batch.map(row => apiNetwork('/note-entries/' + encodeURIComponent(row.id), {headers: noteHeaders})
    .catch(error => error?.status === 404 ? null : {problem: error})));
  if (!host.isConnected || identity !== deletedHooks.identity()) return;
  status.classList.remove('hdy-wait');
  const failed = notes.find(note => note?.problem);
  if (failed) {
    status.textContent = failed.problem.code === 'NETWORK_UNAVAILABLE' ? '没有网络，联网后再看。' : failed.problem.message || '没读到，请再试一次。';
    more.textContent = '再试一次'; more.hidden = false; return;
  }
  deletedShown += batch.length;
  // 别处已经恢复了、或网站上找不到的，不列。
  notes.forEach((note, index) => { if (note?.deleted) list.append(deletedItem(batch[index], note)); });
  more.textContent = '更早的'; more.hidden = deletedShown >= deletedRows.length;
  if (more.hidden && !list.children.length) status.textContent = '最近没有删掉的。';
}
export async function openDeletedNotes() {
  openModal('最近删除', '<div id="notes-deleted" class="notes-deleted"><ul></ul><p role="status" aria-live="polite"></p>' +
    '<button class="btn text" type="button" data-more hidden>更早的</button></div>');
  const host = document.querySelector('#notes-deleted'), identity = deletedHooks.identity();
  host.querySelector('[data-more]').addEventListener('click', () => { void showMoreDeleted(host); });
  const rows = await deletedNoteList();
  if (!host.isConnected || identity !== deletedHooks.identity()) return;
  deletedRows = rows; deletedShown = 0;
  await showMoreDeleted(host);
}
