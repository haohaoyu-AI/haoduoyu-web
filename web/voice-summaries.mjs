import {apiNetwork} from './core/api.mjs';
import {runtime} from './core/state.mjs';
import {e} from './core/dom.mjs';
import {openModal} from './ui/modal.mjs';

const base = '/assistant/voice-summaries';
const post = body => apiNetwork(base,{method:'POST',body});
const titles = {diary:'日记',archive:'旧录音',recording:'日记录音'};
const actions = {done:'查看总结',available:'领取整理',mine:'继续整理',busy:'整理中'};
const asText = sections => sections.map(s => ['# ' + s.title,...s.points.map(p => '- ' + p)].join('\n')).join('\n\n');
export function parseSummary(value) {
  const text = value.trim();
  if (text.startsWith('[') || text.startsWith('{')) {
    const data = JSON.parse(text);
    return data.sections || data;
  }
  const sections = [];
  for (const line of text.split(/\r?\n/).map(x => x.trim()).filter(Boolean)) {
    if (/^#{1,3}\s+/.test(line)) sections.push({title:line.replace(/^#+\s+/,''),points:[]});
    else if (/^[-*•]\s+/.test(line) && sections.length) sections.at(-1).points.push(line.slice(1).trim());
    else throw new Error('小标题前加 # 和空格，每条要点前加 - 和空格。');
  }
  return sections;
}
function showSavedRecordingSummary(date,sections,back) {
  openModal('录音总结',`<p class="hint">${e(date)} · 已保存</p>
    ${sections.map(s => '<h3>' + e(s.title) + '</h3><ul>' + s.points.map(p => '<li>' + e(p) + '</li>').join('') + '</ul>').join('')}
    <button class="btn" id="summary-back">返回列表</button>`);
  document.querySelector('#summary-back').onclick = back;
}
function editor(task,back) {
  const {date,id,text} = task, epoch = runtime.sessionEpoch;
  openModal('整理录音',`<form id="summary-edit" method="post" autocomplete="off">
    <label class="form-field">${e(date)} · 录音原文<textarea class="input" rows="6" readonly>${e(text)}</textarea></label>
    <label class="form-field">录音总结<textarea name="summary" class="input" required rows="7" placeholder="# 小标题&#10;- 第一条要点&#10;- 第二条要点"></textarea></label>
    <p class="hint">只保存总结，保留原文。领取后 30 分钟内提交。</p><p role="alert"></p>
    <div class="form-actions"><button class="btn" type="button">放回</button><button class="btn primary" type="submit">保存总结</button></div></form>`);
  const form = document.querySelector('#summary-edit');
  async function send(action) {
    if (epoch !== runtime.sessionEpoch || !form.isConnected || form.dataset.busy) return;
    form.dataset.busy = '1';
    const alert = form.querySelector('[role=alert]');
    alert.textContent = '';
    try {
      const sections = action === 'submit' ? parseSummary(form.elements.summary.value) : undefined;
      await post({date,id,action,sections});
      if (!form.isConnected || epoch !== runtime.sessionEpoch) return;
      if (action === 'release') return back();
      const check = await apiNetwork(base + '?date=' + date + '&id=' + id);
      if (asText(check.sections) !== asText(sections)) throw new Error('回读未核实，请刷新核对。');
      if (form.isConnected && epoch === runtime.sessionEpoch) showSavedRecordingSummary(date,check.sections,back);
    } catch (err) {
      alert.textContent = err instanceof SyntaxError ? '请核对总结格式。' : err.message;
    } finally { delete form.dataset.busy; }
  }
  form.onsubmit = event => { event.preventDefault(); void send('submit'); };
  form.querySelector('button[type=button]').onclick = () => {
    if (!form.elements.summary.value.trim() || confirm('放回任务会丢弃这份未保存的总结，确定放回？')) void send('release');
  };
}

export async function openVoiceSummaries(date,week) {
  const epoch = runtime.sessionEpoch;
  openModal('录音总结',`<p class="hint">${e(date)}</p><div id="summary-list">正在读取…</div><p id="summary-error" role="alert"></p>
    <button class="btn small" id="summary-week">返回查一周</button>`);
  const box = document.querySelector('#summary-list'), error = document.querySelector('#summary-error');
  const active = () => box.isConnected && epoch === runtime.sessionEpoch;
  document.querySelector('#summary-week').onclick = week;
  try {
    const {items} = await apiNetwork(base + '?date=' + date);
    if (!active()) return;
    box.innerHTML = items.map(({source,length,status},n) =>
      `<section class="detail-section"><p>${n+1} · ${titles[source]} · ${length} 字</p>
        <button type="button" class="btn small" data-summary="${n}" ${status === 'busy' ? 'disabled' : ''}>${actions[status]}</button></section>`
    ).join('') || '<p>当天没有可整理的日记录音。这里只列出已有转写、符合长度要求的录音。</p>';
    box.onclick = async event => {
      const target = event.target.closest('[data-summary]');
      if (!target || !active() || box.dataset.busy) return;
      const {id,status} = items[Number(target.dataset.summary)], back = () => openVoiceSummaries(date,week);
      box.dataset.busy = '1';
      try {
        if (status === 'done') {
          const task = await apiNetwork(base + '?date=' + date + '&id=' + id);
          if (active()) showSavedRecordingSummary(date,task.sections,back);
        } else {
          const task = await post({date,id,action:'claim'});
          if (active()) editor(task,back);
        }
      } catch (err) { error.textContent = err.message; } finally { delete box.dataset.busy; }
    };
  } catch (err) { if (active()) box.textContent = err.message; }
}
