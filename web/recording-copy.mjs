import {e} from './core/dom.mjs';
import {apiNetwork} from './core/api.mjs';
import {state, runtime} from './core/state.mjs';

// 助理稿和原件并排保留。尤其不能用录音的改稿替换已写进日记的段落。
export function recordingCopy(copy, title = '') {
  if (!copy || !Number.isSafeInteger(copy.revision)) return '';
  const notice = copy.source_changed ? '来源已更新，请对照原件核对这份稿子。' :
    copy.summary_outdated ? '转写已更新，总结待核对。' : '';
  const text = copy.transcript;
  const label = copy.operation === 'retranscribe' ? '重新转写' : '转写全文';
  return `<section class="recording-copy">
    <header><strong>助理稿</strong><span>第 ${copy.revision} 版</span></header>
    ${title ? `<h3>${e(title)}</h3>` : ''}
    ${notice ? `<small>${notice}</small>` : ''}
    ${copy.summary ? `<h4>总结</h4><p>${e(copy.summary)}</p>` : ''}
    ${text ? `<details${copy.summary ? '' : ' open'}><summary>${label}</summary><p>${e(text)}</p></details>` : ''}
    ${!text && !copy.summary ? '<small>已找回空白版本，原件保留。</small>' : ''}
  </section>`;
}

// 列表不预取全文，也不把私人稿件放进手机草稿。每次展开重新按当前登录身份读这一条。
export function noteRecordingCopies(node, item, draft) {
  const ids = state.me?.login && !draft && !item.deleted ? item.recordingCopies || [] : [];
  const key = ids.join(',');
  if ((node.dataset.copyKey || '') === key) return;
  node.dataset.copyKey = key;
  node.querySelector('.note-recording-copies')?.remove();
  if (!ids.length) return;
  const box = document.createElement('div');
  box.className = 'note-recording-copies';
  for (const [index, id] of ids.entries()) {
    const toggle = document.createElement('details');
    const label = document.createElement('summary'), panel = document.createElement('div');
    label.textContent = '查看录音助理稿' + (ids.length === 1 ? '' : ' ' + (index + 1));
    toggle.append(label, panel);
    let request;
    toggle.ontoggle = async () => {
      request?.abort();
      panel.replaceChildren();
      if (!toggle.open || !state.me?.login) return;
      const user = state.me.id, epoch = runtime.sessionEpoch, task = request = new AbortController();
      panel.textContent = '正在读取…';
      const current = () => toggle.open && toggle.isConnected && !task.signal.aborted &&
        runtime.sessionEpoch === epoch && state.me?.login && state.me.id === user;
      try {
        const record = await apiNetwork('/recordings/' + encodeURIComponent(id), {cache:'no-store', signal:task.signal});
        if (!current()) return;
        if (record.id !== id || record.note_entry_id !== item.id || record.mode !== 'note' || record.status !== 'done' ||
            record.deleted_at || !record.recording_copy) throw Error();
        panel.innerHTML = recordingCopy(record.recording_copy);
      } catch {
        if (current()) panel.textContent = '暂时读不到，收起后可重试。';
      }
    };
    box.append(toggle);
  }
  node.append(box);
}
