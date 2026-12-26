import {recordingCopy} from './recording-copy.mjs';
function historyStatusLabel(status) {
  switch(status) {
    case 'decode_anomaly': return '解码异常 · 保留原件';
    case 'duration_anomaly': return '时长异常 · 保留原件';
    case 'missing_audio': return '未取得原声';
    case 'suspected_duplicate': return '疑似重复待核';
    default: return '';
  }
}

export function historyMonthRange(year, month) {
  const prefix = String(year).padStart(4,'0') + '-' + String(month).padStart(2,'0');
  const last = new Date(prefix + '-01T00:00:00Z');
  last.setUTCMonth(month,0);
  return [prefix + '-01', last.toISOString().slice(0,10)];
}

function paintHistoryForm(root) {
  root.innerHTML = `<form>
    <input class="input" type="search" placeholder="搜标题或原题" name="q" maxlength="200" aria-label="搜历史录音标题或原题">
    <button type="submit" class="btn">查询</button>
    <button type="button" class="btn rl-month-choice" aria-expanded="false">全部月份</button>
    <button type="button" class="btn rl-range-choice" aria-expanded="false">更多筛选</button>
    <button type="reset" class="btn text">清空</button>
    <div class="rl-month-menu" hidden></div>
    <div class="rl-range" hidden>
      <label>从 <input class="input" type="date" name="from" max="9999-12-31"></label>
      <label>至 <input class="input" type="date" name="to" max="9999-12-31"></label>
      <label><input type="checkbox" name="pending" value="1"> 日期待核</label>
      <label><input type="checkbox" name="conflict" value="1"> 线索冲突</label>
      <button type="submit" class="btn">应用筛选</button>
    </div>
    <div class="rl-history-conditions rl-note" hidden></div></form>
    <div class="rl-history-list"></div><span role="status" class="rl-note"></span><button type="button" class="btn" hidden>加载更多</button>`;
}

function monthGrid(year, years, selected) {
  const start = year - year % 10;
  const cells = Array.from({length:years ? 10 : 12}, (_,i) => {
    const value = years ? start + i : i + 1;
    const on = years ? value === year : historyMonthRange(year,value)[0] === selected;
    return `<button type="button" data-value="${value}" aria-pressed="${on}" ${value ? '' : 'disabled'}>${value}${years ? '' : '月'}</button>`;
  });
  const title = years ? start + ' – ' + (start + 9) : year + '年';
  return `<div class="rl-month-nav">
    <button type="button" data-step="-1" aria-label="上${years?'十年':'一年'}" ${(years ? !start : year===1)?'disabled':''}>‹</button>
    ${years ? '<strong>' + title + '</strong>' : '<button type="button" data-years aria-label="' + title + '，选择年份">' + title + ' ▾</button>'}
    <button type="button" data-step="1" aria-label="下${years?'十年':'一年'}" ${(years ? start===9990 : year===9999)?'disabled':''}>›</button>
    </div><div class="rl-month-grid">${cells.join('')}</div>
    <button type="button" data-all>全部月份</button>`;
}

function setupHistoryFilters(form, load) {
  const choice = form.querySelector('.rl-month-choice'), more = form.querySelector('.rl-range-choice');
  const menu = form.querySelector('.rl-month-menu'), range = form.querySelector('.rl-range');
  const conditions = form.querySelector('.rl-history-conditions');
  const {from,to,pending,conflict} = form.elements;
  let year, years, selected;
  function show(open) {
    menu.hidden = open !== menu;
    range.hidden = open !== range;
    choice.setAttribute('aria-expanded',String(!menu.hidden));
    more.setAttribute('aria-expanded',String(!range.hidden));
  }
  function draw() {
    menu.innerHTML = monthGrid(year,years,selected);
  }
  choice.onclick = () => {
    if (!menu.hidden) return show();
    year = Number((from.value || to.value).slice(0,4)) || new Date().getFullYear();
    years = false;
    draw();
    show(menu);
    menu.querySelector('[data-years]').focus();
  };
  more.onclick = () => show(range.hidden ? range : null);
  form.onkeydown = event => {
    if (event.key !== 'Escape' || (menu.hidden && range.hidden)) return;
    (menu.hidden ? more : choice).focus();
    show();
  };
  menu.onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    const {step,value,all} = button.dataset;
    if (all != null || (value && !years)) {
      [from.value,to.value] = value ? historyMonthRange(year, Number(value)) : ['',''];
      choice.focus();
      apply();
      return;
    }
    if (step) year = Math.max(1,year + Number(step) * (years ? 10 : 1));
    else if (value) { year = Number(value); years = false; }
    else years = true;
    draw();
    const target = step ? menu.querySelector('[data-step="' + step + '"]:enabled') : null;
    (target || menu.querySelector('[aria-pressed=true], [data-years]')).focus();
  };
  function apply() {
    if (from.value && to.value && from.value > to.value) {
      show(range);
      from.setCustomValidity('开始日期不能晚于结束日期');
      from.reportValidity();
      from.setCustomValidity('');
      return;
    }
    show();
    const y = Number(from.value.slice(0,4)), m = Number(from.value.slice(5,7));
    selected = y && m && historyMonthRange(y,m).join() === [from.value,to.value].join() ? from.value : '';
    choice.textContent = selected ? y + '年' + m + '月' : from.value || to.value ? '自选日期' : '全部月份';
    const interval = !selected && (from.value || to.value) ? (from.value || '不限') + ' 至 ' + (to.value || '不限') : '';
    conditions.textContent = [interval, pending.checked && '日期待核', conflict.checked && '线索冲突'].filter(Boolean).join(' · ');
    conditions.hidden = !conditions.textContent;
    void load(true);
  }
  form.onsubmit = event => { event.preventDefault(); apply(); };
  form.addEventListener('invalid', () => show(range), true);
  // 浏览器完成默认的清空动作后再读表单。
  form.onreset = () => setTimeout(() => { if (form.isConnected) apply(); });
  apply();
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
      selected.toggle.lastElementChild.textContent = selected.label;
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
    selected = {panel,toggle,controller,label:toggle.lastElementChild.textContent};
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

// 只有服务端把原题替换成 AI 建议标题时，末尾才约定是 YYYYMMDD。
// 这个后缀不能充当录音日期，也不拿它分组、筛选或改下载名。
export function historyHeading(row) {
  const suggested = row.result_status === 'ready' && row.original_title && row.download_title === row.original_title
    && row.title !== row.original_title;
  const match = suggested && /^(.+?)(\d{4})(\d{2})(\d{2})$/u.exec(row.title);
  const suffix = match && [match[2],match[3],match[4]].join('-');
  const title = match ? match[1].trim() : row.title;
  const date = row.date || (row.group === 'conflict' ? '日期冲突待核' : '日期待核') +
    (row.clue_dates?.length ? ' · ' + row.clue_dates.join(' / ') : '');
  const source = [
    row.original_title && row.original_title !== title && '原题 · ' + row.original_title,
    !row.date && row.raw_date_hint && '日期线索 · ' + row.raw_date_hint,
    suffix && suffix !== row.date && !row.clue_dates?.includes(suffix) && '建议标题中的日期（待核） · ' + suffix,
  ].filter(Boolean);
  return {title,date,source};
}

function historyPlayer(card, row, list, active, {toast,wholeAudio}) {
  const audio = document.createElement('audio'), play = document.createElement('button'), download = document.createElement('button');
  audio.controls = true;
  audio.hidden = true;
  audio.preload = 'none';
  audio.src = '/api/v1/history-recordings/audio/' + encodeURIComponent(row.play);
  audio.onplay = () => {
    list.querySelectorAll('audio').forEach(other => {
      if (other !== audio) { other.pause(); other.hidden = true; }
    });
    play.textContent = '暂停';
  };
  audio.onpause = () => { play.textContent = '回听'; };
  audio.onerror = () => { if (active()) toast('无法播放，可下载原件后尝试其他播放器', true); };
  play.type = download.type = 'button';
  play.className = 'btn rl-listen';
  play.textContent = '回听';
  play.onclick = () => {
    if (!audio.paused) return audio.pause();
    audio.hidden = false;
    void audio.play().catch(error => {
      if (active() && audio.isConnected && !audio.error && error.name !== 'AbortError') toast('请点播放器重试',true);
    });
  };
  download.className = 'btn text';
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
  card.querySelector('.rl-history-actions').append(play,download);
  card.append(audio);
}

function historyCard(row, options, list, active, read) {
  const {esc,recClock} = options;
  const card = document.createElement('article');
  card.className = 'rl-item';
  const {title,date,source} = historyHeading(row);
  card.setAttribute('aria-label',title);
  const length = row.duration_ms ? '时长 ' + recClock(row.duration_ms) : '时长未知';
  const labels = [historyStatusLabel(row.status)];
  if (row.review && row.status !== 'suspected_duplicate') labels.push('疑似重复待核');
  if (!row.play && row.status !== 'missing_audio') labels.push('暂不能回听');
  if (row.result_status === 'needs_review') labels.push('待回听');
  if (row.result_status === 'unavailable') labels.push('文字暂不可用');
  const ready = row.result_status === 'ready' && typeof row.detail_id === 'string' && row.detail_id;
  const readId = ready || row.copy_id;
  card.innerHTML = `<div class="rl-history-main">
      <div class="rl-title">${esc(title)}</div>
      <div class="rl-history-meta"><span class="${row.date ? '' : 'rl-pending-date'}">${esc(date)}</span>
        <span>${esc(length)}</span>${labels.filter(Boolean).map(label => '<span>' + esc(label) + '</span>').join('')}</div>
      ${source.length ? '<details><summary>' +
        (source[0].startsWith('原题') ? (source.length > 1 ? '原题与日期线索' : '原题') : '日期线索') +
        '</summary>' + source.map(text => '<div>' + esc(text) + '</div>').join('') + '</details>' : ''}
    </div>
    <section class="rl-history-actions">${readId ? `<button type="button" class="rl-read-toggle" aria-expanded="false">
      <span>${ready ? 'AI 总结与全文' : '查看助理稿'}</span></button>` : ''}</section>`;
  if (readId) {
    const toggle = card.querySelector('.rl-read-toggle');
    toggle.onclick = () => void read(card,toggle,readId);
  }
  if (row.play) historyPlayer(card,row,list,active,options);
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
  setupHistoryFilters(form,load);
}
