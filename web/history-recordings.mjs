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
    <button type="submit" class="btn">筛选</button>
    <button type="reset" class="btn text">清空</button></form>
    <div class="rl-history-list"></div><span role="status" class="rl-note"></span><button type="button" class="btn" hidden>加载更多</button>`;
}

export function showHistory(root, {api, esc, recClock, wholeAudio, toast}) {
  paintHistoryForm(root);
  const form = root.querySelector('form'), list = root.querySelector('.rl-history-list');
  const info = root.querySelector('[role=status]'), more = root.lastElementChild;
  let month = '', request = 0, next = 0, query;
  const active = () => form.isConnected && root.contains(form);
  function append(row) {
    const period = row.date ? row.date.slice(0,4) + '年' + Number(row.date.slice(5,7)) + '月' : '日期待核';
    if (period !== month) {
      month = period;
      list.insertAdjacentHTML('beforeend', '<div class="rl-month">' + esc(month) + '</div>');
    }
    const card = document.createElement('article');
    card.className = 'rl-item';
    const labels = [row.date || row.raw_date_hint, row.duration_ms ? recClock(row.duration_ms) : '', historyStatusLabel(row.status)];
    if (row.review && row.status !== 'suspected_duplicate') labels.push('疑似重复待核');
    if (!row.play && row.status !== 'missing_audio') labels.push('暂不能回听');
    card.innerHTML = `<div class="rl-title">${esc(row.title)}</div>
      <div class="rl-note">${esc(labels.filter(Boolean).join(' · '))}</div>`;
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
          link.download = row.title + row.extension;
          if (download.isConnected) link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        } catch { if (active()) toast('原声没有下载完，请稍后重试', true); }
        finally { download.disabled = false; download.textContent = '下载原件'; }
      };
      card.append(audio,download);
    }
    list.append(card);
  }
  async function load(reset) {
    const current = ++request;
    if (reset) {
      list.replaceChildren();
      month = '';
      next = 0;
      query = new URLSearchParams([...new FormData(form)].filter(([,value]) => value));
    }
    info.textContent = '正在读取历史录音…';
    more.hidden = true;
    try {
      const page = await api('/history-recordings?' + query + '&offset=' + next, {cache:'no-store'});
      if (!active() || current !== request) return;
      page.items.forEach(append);
      info.textContent = list.children.length ? '' : '没有找到这样的历史录音。';
      next = page.next;
      more.hidden = next == null;
      more.textContent = '加载更多';
    } catch {
      if (!active() || current !== request) return;
      info.textContent = '历史录音暂时没读出来。';
      more.hidden = false;
      more.textContent = '重试';
    }
  }
  more.onclick = () => load(false);
  form.onsubmit = event => { event.preventDefault(); void load(true); };
  const dates = disabled => { form.elements.from.disabled = form.elements.to.disabled = disabled; };
  form.elements.pending.onchange = event => dates(event.target.checked);
  form.onreset = () => { dates(false); queueMicrotask(() => load(true)); };
  void load(true);
}
