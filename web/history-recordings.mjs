import {recordingCopy} from './recording-copy.mjs';
function historyStatusLabel(status) {
  switch(status) {
    case 'decode_anomaly': return '解码异常 · 保留原件';
    case 'duration_anomaly': return '时长异常 · 保留原件';
    case 'missing_audio': return '未取得原声';
    case 'suspected_duplicate': return '疑似重复待核';
    default: return '原声已归档';
  }
}

function paintHistoryForm(root) {
  root.innerHTML = `<form>
    <input class="input" type="search" placeholder="搜历史录音标题" name="q" maxlength="200" aria-label="搜历史录音标题">
    <label>从 <input class="input" type="date" name="from"></label>
    <label>至 <input class="input" type="date" name="to"></label>
    <label><input type="checkbox" name="pending" value="1"> 日期待核</label>
    <label><input type="checkbox" name="conflict" value="1"> 线索冲突</label>
    <button type="submit" class="btn">筛选</button>
    <button type="reset" class="btn text">清空</button></form>
    <div class="rl-history-list"></div><span role="status" class="rl-note"></span><button type="button" class="btn" hidden>加载更多</button>`;
}

// 标题里就写明待核，不让人把线索月份当成录音日期。
function historyPeriod(row) {
  const month = day => day.slice(0,4) + '年' + Number(day.slice(5,7)) + '月';
  if (row.date) return month(row.date);
  if (row.group === 'conflict') return '日期线索冲突 · 待核';
  return row.group === 'clue' ? month(row.clue_dates[0]) + ' · 待核' : '日期待核';
}

const readers = new WeakMap();
export function closeHistory(root, clear = false) {
  readers.get(root)?.(clear);
}

// 使用纯文字节点，长文与总结都不裁切。只让当前打开的卡片持有正文。
function paintReading(panel, content) {
  const copy = recordingCopy(content.recording_copy);
  if (content.result_status === 'copy') {
    panel.innerHTML = copy;
    return;
  }
  panel.innerHTML = copy + `<div class="rl-reading-tabs">
    <button type="button" aria-pressed="true">AI 总结</button>
    <button type="button" aria-pressed="false">转写全文</button></div>
    <div class="rl-reading-text" tabindex="0"></div>`;
  const body = panel.lastElementChild;
  const buttons = panel.querySelectorAll('button');
  const select = index => {
    buttons.forEach((button,i) => button.setAttribute('aria-pressed', String(index === i)));
    body.textContent = index ? content.transcript : content.ai_summary;
    body.scrollTop = 0;
  };
  buttons.forEach((button,i) => { button.onclick = () => select(i); });
  select(0);
}

function historyReader(api,active,close,denied) {
  let selected;
  function collapse() {
    if (selected) {
      selected.controller.abort();
      selected.toggle.setAttribute('aria-expanded','false');
      selected.toggle.lastElementChild.textContent = '查看总结和全文';
      selected.panel.remove();
      selected = null;
    }
  }
  async function read(card, toggle, id) {
    if (!active()) return;
    const same = selected?.toggle === toggle;
    close();
    if (same) return;
    const panel = document.createElement('div'), controller = new AbortController();
    selected = {panel,toggle,controller};
    toggle.setAttribute('aria-expanded','true');
    toggle.lastElementChild.textContent = '收起';
    panel.className = 'rl-reading';
    panel.innerHTML = '<span class="rl-note" role="status">正在读取总结和全文…</span>';
    card.append(panel);
    const current = () => active() && selected?.panel === panel && panel.isConnected;
    try {
      const data = await api('/history-recordings/details/' + encodeURIComponent(id),
        {cache:'no-store', signal:controller.signal});
      if (!current()) return;
      if (data?.result_version !== 1 || data.detail_id !== id || !(data.result_status === 'copy' && data.recording_copy ||
          data.result_status === 'ready' && [data.transcript,data.ai_summary].every(value => typeof value === 'string' && value.trim()))) {
        panel.textContent = '这条录音的文字不完整，请刷新列表或回听原声。';
        return;
      }
      paintReading(panel,data);
    } catch (error) {
      if (!current() || denied(error)) return;
      if (error?.status === 404) {
        panel.textContent = '这条录音的文字暂时不可用，请刷新列表。';
        return;
      }
      panel.innerHTML = '<span class="rl-note" role="status">暂时没读到文字。</span> <button type="button" class="btn text">重试</button>';
      panel.lastElementChild.onclick = () => { close(); void read(card,toggle,id); };
    }
  }
  return {read,collapse};
}

function historyCard(row, {esc,recClock,toast,wholeAudio}, list, active, read) {
  const card = document.createElement('article');
  card.className = 'rl-item';
  const waiting = row.date ? '' : row.group === 'conflict' ? '日期冲突待核' : '日期待核';
  const length = row.duration_ms ? recClock(row.duration_ms) : '';
  const labels = [row.date || row.raw_date_hint, waiting, length, historyStatusLabel(row.status)];
  if (row.review && row.status !== 'suspected_duplicate') labels.push('疑似重复待核');
  if (!row.play && row.status !== 'missing_audio') labels.push('暂不能回听');
  if (row.result_status === 'needs_review') labels.push('待回听');
  if (row.result_status === 'unavailable') labels.push('文字暂不可用');
  const ready = row.result_status === 'ready' && typeof row.detail_id === 'string' && row.detail_id || row.copy_id;
  const heading = ready ? `<button type="button" class="rl-read-toggle" aria-expanded="false">
      <span class="rl-title">${esc(row.title)}</span><span>查看总结和全文</span></button>`
    : `<div class="rl-title">${esc(row.title)}</div>`;
  card.innerHTML = `${heading}
    ${row.original_title && row.original_title !== row.title ? '<div class="rl-note">原题 · ' + esc(row.original_title) + '</div>' : ''}
    <div class="rl-note">${esc(labels.filter(Boolean).join(' · '))}</div>`;
  if (ready) {
    const toggle = card.firstElementChild;
    toggle.onclick = () => void read(card,toggle,ready);
  }
  if (row.play) {
    const audio = document.createElement('audio'), download = document.createElement('button');
    audio.controls = true;
    audio.preload = 'none';
    audio.src = '/api/v1/history-recordings/audio/' + encodeURIComponent(row.play);
    audio.onplay = () => list.querySelectorAll('audio').forEach(other => { if (other !== audio) other.pause(); });
    audio.onerror = () => { if (active()) toast('无法播放，可下载原件后尝试其他播放器', true); };
    download.type = 'button';
    download.className = 'btn';
    download.textContent = '下载原件';
    download.onclick = async () => {
      download.disabled = true;
      download.textContent = '正在下载…';
      try {
        const link = document.createElement('a');
        link.href = await wholeAudio(audio.src);
        link.download = (row.download_title || row.title) + row.extension;
        if (active() && download.isConnected) link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      } catch { if (active()) toast('原声没有下载完，请稍后重试', true); }
      finally { download.disabled = false; download.textContent = '下载原件'; }
    };
    card.append(audio,download);
  }
  list.append(card);
}

export function showHistory(root, options) {
  const {api,esc,allowed = () => true} = options;
  closeHistory(root, true);
  paintHistoryForm(root);
  const form = root.querySelector('form'), list = root.querySelector('.rl-history-list');
  const info = root.querySelector('[role=status]'), more = root.lastElementChild;
  let month = '', request = 0, next = 0, query, listRequest;
  const active = () => form.isConnected && root.contains(form) && allowed();
  function close(clear) {
    reader.collapse();
    if (clear) {
      ++request;
      listRequest?.abort();
      list.querySelectorAll('audio').forEach(audio => { audio.pause(); audio.removeAttribute('src'); });
      root.replaceChildren();
      readers.delete(root);
    }
  }
  readers.set(root,close);
  function denied(error) {
    if (![401,403].includes(error?.status)) return false;
    close(true);
    root.textContent = '已停止读取，请重新登录或确认权限。';
    return true;
  }
  const reader = historyReader(api,active,close,denied);
  function append(row) {
    const period = historyPeriod(row);
    if (period !== month) {
      month = period;
      list.insertAdjacentHTML('beforeend', '<div class="rl-month">' + esc(month) + '</div>');
    }
    historyCard(row,options,list,active,reader.read);
  }
  async function load(reset) {
    listRequest?.abort();
    listRequest = new AbortController();
    const current = ++request;
    if (reset) {
      close();
      list.querySelectorAll('audio').forEach(audio => audio.pause());
      list.replaceChildren();
      month = '';
      next = 0;
      query = new URLSearchParams([...new FormData(form)].filter(([,value]) => value));
    }
    info.textContent = '正在读取历史录音…';
    more.hidden = true;
    try {
      const page = await api('/history-recordings?group=clue&results=1&' + query + '&offset=' + next,
        {cache:'no-store',signal:listRequest.signal});
      if (!active() || current !== request) return;
      page.items.forEach(append);
      info.textContent = list.children.length ? '' : '没有找到这样的历史录音。';
      next = page.next;
      more.hidden = next == null;
      more.textContent = '加载更多';
    } catch (error) {
      if (!active() || current !== request || denied(error)) return;
      close();
      if (error?.status === 404) list.replaceChildren();
      info.textContent = '历史录音暂时没读出来。';
      more.hidden = false;
      more.textContent = '重试';
    }
  }
  more.onclick = () => load(false);
  form.onsubmit = event => { event.preventDefault(); void load(true); };
  // reset 事件先于真正清空，要等清空完再读，不然还是按旧条件查。
  form.onreset = () => setTimeout(() => { if (active()) void load(true); });
  void load(true);
}
