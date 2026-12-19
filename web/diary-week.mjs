import {openVoiceSummaries} from './voice-summaries.mjs';
import {apiNetwork} from './core/api.mjs';
import {dailyNotesToday} from './core/daily-notes-state.mjs';
import {e} from './core/dom.mjs';
import {runtime} from './core/state.mjs';
import {shiftDate} from './diary-data.mjs';
import {openModal,closeModal} from './ui/modal.mjs';
import {toast} from './ui/toast.mjs';

const button = (action,text) => `<button type="button" class="btn small" data-week="${action}">${e(text)}</button>`;
const dayField = date => `<input class="input" type="date" name="date" required max="${dailyNotesToday()}" value="${e(date)}">`;
function stateText(status) {
  return status === 'stored' ? '已存入云盘' : status === 'pending' ? '待存入云盘' : '待核对，请勿重复提交';
}
function weekDay(row,drive) {
  const states = (row.receipts || []).map(r => (r.correction ? '更正' : '补记') + ' · ' + stateText(r.status));
  const title = row.no_visible_title ? '未见标题' : row.day_title;
  const corrections = drive ? row.diaries.map((item,index) => button(index,'更正第 ' + (index+1) + ' 篇 · ' + (item.title || '无标题'))).join('') : '';
  return `<section class="detail-section" data-day="${row.date}">
    <h3>${row.date} · ${e(title)}</h3>
    <p>${row.no_visible_diary ? (states.length ? '日记列表尚未收录' : '未见日记') : '日记 ' + row.diaries.length + ' 篇'}${row.has_input ? ' · 有打字稿' : ''} ·
    ${row.score == null ? '未见评分' : row.score + ' 分'} · 待办 ${row.todos}</p>
    <p>生活 ${row.life} · 工作 ${row.work} · 录音 ${row.recordings} · 归档录音 ${row.archive_recordings}</p>
    ${states.length ? '<p role="status">' + e(states.join('，')) + '</p>' : ''}
    ${button('open','查看日记 / 改标题')} ${button('summaries','录音总结')} ${row.life || row.work ? button('notes','整理碎碎念') : ''}
    ${drive ? button('add','补记') : ''} ${corrections}</section>`;
}

export function openDiaryWeek(end,openDay) {
  const today = dailyNotesToday(), epoch = runtime.sessionEpoch;
  openModal('查一周', `<form id="week-form" method="post"><label class="form-field">截止日期（北京时间）${dayField(end > today ? today : end)}</label>
    <div class="form-actions"><button class="btn" type="submit">查前七天（含当天）</button></div></form>
    <p class="hint">只统计当前可见记录。录音可能重复，没查到的内容请先核对同步情况。</p>
    <p id="week-info" role="status"></p><div id="week-days"></div>`);
  const form = document.querySelector('#week-form'), info = document.querySelector('#week-info'), box = document.querySelector('#week-days');
  let sequence = 0;
  async function read(event) {
    event?.preventDefault();
    const to = form.elements.date.value, request = ++sequence;
    box.replaceChildren();
    info.textContent = '正在读取…';
    try {
      const {days,drive,delivery} = await apiNetwork('/assistant/week?from=' + shiftDate(to,-6) + '&to=' + to);
      if (epoch !== runtime.sessionEpoch || !form.isConnected || request !== sequence) return;
      info.textContent = delivery ? '补记和更正另存到云盘，保留原文。再次查询可查看保存进度。' :
        drive ? '补记和更正会另存到 Drive，保留原文。' : '未开通 Drive 历史补记与归档更正。';
      box.innerHTML = days.reverse().map(row => weekDay(row,delivery ? row.date < today : drive)).join('');
      box.onclick = event => {
        const target = event.target.closest('[data-week]');
        if (!target) return;
        const row = days.find(item => item.date === target.closest('[data-day]').dataset.day), action = target.dataset.week;
        if (action === 'open') { closeModal(); openDay(row.date); return; }
        if (action === 'summaries') { void openVoiceSummaries(row.date,() => openDiaryWeek(to,openDay)); return; }
        if (action === 'notes') { void weekNotes(row.date); return; }
        if (drive || delivery) editRecord({date:row.date,source:row.diaries[action],delivery,reload:to => openDiaryWeek(to,openDay)});
      };
    } catch (error) { if (sequence === request) info.textContent = error.message; }
  }
  form.onsubmit = read;
  void read();
}

async function weekNotes(date) {
  openModal('整理碎碎念', '<div id="week-notes" role="status">正在读取…</div>');
  const box = document.querySelector('#week-notes');
  try {
    const pages = await Promise.all(['life','work'].map(category => apiNetwork('/note-entries?date=' + date + '&category=' + category)));
    const notes = pages.flatMap(page => page.entries);
    if (!box.isConnected) return;
    box.innerHTML = '<p class="hint">仅列出可单独移动的条目，旧版整日记录请在碎碎念中核对。</p>' +
      notes.map((note,i) => `<p>${note.category === 'life' ? '生活' : '工作'} · ${e(note.text)}</p>${button(i,'改日期或分类')}`).join('');
    box.onclick = event => {
      const index = event.target.closest('[data-week]')?.dataset.week;
      if (index != null) editRecord({date,note:notes[index]});
    };
  } catch (error) { box.textContent = error.message; }
}

function editRecord({date,source,note,delivery,reload}) {
  const epoch = runtime.sessionEpoch, save_id = crypto.randomUUID();
  const content = note ? `<p>${e(note.text)}</p><label class="form-field">分类<select name="category" class="input">
      <option value="life">生活</option><option value="work" ${note.category === 'work' ? 'selected' : ''}>工作</option></select></label>` :
    source ? `<label class="form-field">篇名<input class="input" name="title" required maxlength="40" value="${e(source.title)}"></label>` :
      '<label class="form-field">补记内容<textarea class="input" rows="7" name="text" required></textarea></label>';
  openModal(note ? '移动碎碎念' : source ? '更正归档' : '历史补记', `<form id="week-edit" method="post" autocomplete="off">
    <label class="form-field">日期${dayField(date)}</label>${content}
    <p class="hint">${note ? '保留原文和自定义标签。' : delivery ? '网站暂存，服务器另存到云盘。保留原文，补记在归档同步后可见。' : '另存到 Drive，不改原文。补记在下次归档同步后可见。'}</p>
    <p role="alert"></p><div class="form-actions"><button class="btn primary" type="submit">确认保存</button></div></form>`);
  const form = document.querySelector('#week-edit'), submit = form.querySelector('button');
  if (delivery) form.elements.date.max = shiftDate(dailyNotesToday(),-1);
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || epoch !== runtime.sessionEpoch) return;
    submit.disabled = true;
    const path = note ? '/note-entries/' + note.id + '/move' : delivery ? '/assistant/diary-delivery' : '/assistant/diary-additions';
    const proof = note ? {version:note.version} : source ? {save_id,source_id:source.id,expected_hash:source.expected_hash} : {save_id};
    try {
      const result = await apiNetwork(path,{method:'POST',body:{...Object.fromEntries(new FormData(form)),...proof}});
      if (!form.isConnected || epoch !== runtime.sessionEpoch) return;
      closeModal();
      if (delivery) {
        reload(result.date);
        toast(stateText(result.status));
        return;
      }
      toast(note ? '已移动碎碎念' : source ? '已保存更正，请重新打开日记核对。' : '已保存到 Drive，等待归档同步。');
    } catch (error) {
      form.querySelector('[role=alert]').textContent = error.message;
      submit.disabled = false;
    }
  };
}
