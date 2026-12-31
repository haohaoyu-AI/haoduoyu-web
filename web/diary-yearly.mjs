import {apiNetwork} from './core/api.mjs';
import {beginModalRequests} from './core/requests.mjs';
import {runtime,state} from './core/state.mjs';
import {openModal,requestCloseModal} from './ui/modal.mjs';
import {renderVoiceSummary} from './summary-markdown.mjs';
import {markdownSections} from '../shared/diary-voice.mjs';

const yearlyPath = '/assistant/yearly';
const yearlyText = row => renderVoiceSummary(markdownSections(row.markdown));

// 只有点开书签才读所选年。年稿不进日记列表、离线写队列或跨窗口缓存。
export function openYearly(year,signal) {
  const owner = state.me?.recordingScope, epoch = runtime.sessionEpoch;
  if (!owner || !/^[1-9]\d{3}$/.test(year) || signal.aborted || document.querySelector('#yearly')) return;
  openModal(year+' 年度总结','<div id="yearly" class="dj-summary-reader"></div>');
  const box = document.querySelector('#yearly'), context = beginModalRequests();
  const header = box.closest('.modal').querySelector('.modal-head');
  const active = () => box.isConnected && !context.controller.signal.aborted && !signal.aborted && epoch === runtime.sessionEpoch &&
    state.me?.login && !state.me.offlineIdentity && owner === state.me.recordingScope && state.diaryPage;
  async function request(body) {
    if (!active()) return;
    const options = {headers:{'X-Diary-Owner':owner},silent:true,signal};
    const row = body ? await apiNetwork(yearlyPath,{...options,method:'POST',body}) :
      await apiNetwork(yearlyPath+'?year='+year,{...options,context});
    if (!active()) return;
    if (row?.year !== year || !Number.isSafeInteger(row.version) || row.version < 0 ||
        (row.version ? !markdownSections(row.markdown) : row.markdown !== '' || body) ||
        (body && row.markdown !== body.markdown)) throw new Error('未能核实年度总结，请重试。');
    return row;
  }
  function show(row) {
    if (!active() || !row) return;
    box.parentElement.scrollTop = 0;
    box.innerHTML = row.version ? yearlyText(row) :
      '<div class="dj-year-empty"><p>这一年还没有年度总结</p><button class="btn primary" type="button">写年度总结</button></div>';
    // 长文的编辑入口放在固定标题栏，不用先滚到最后。
    if (row.version) header.lastElementChild.insertAdjacentHTML('beforebegin','<button type="button" class="btn small dj-year-edit">编辑</button>');
    const edit = box.querySelector('button') || header.querySelector('.dj-year-edit');
    edit.onclick = () => {
      if (!active()) return;
      edit.remove();
      editYearly(box,row,{active,request,show});
    };
  }
  async function load() {
    box.innerHTML = '<p role="status">正在读取年度总结…</p>';
    try { show(await request()); }
    catch {
      if (!active()) return;
      box.innerHTML = '<p role="alert">暂时没读到年度总结，请检查网络后重试。</p><button class="btn" type="button">重试</button>';
      box.querySelector('button').onclick = load;
    }
  }
  return load();
}

function editYearly(box,row,{active,request,show}) {
  box.innerHTML = `<form>
    <div class="dj-year-compare"></div>
    <label>年度总结正文<textarea class="input" rows="14" aria-describedby="yearly-limit" required></textarea></label>
    <p class="hint" id="yearly-limit">支持 Markdown，最多 6000 字</p>
    <p role="alert"></p>
    <div class="form-actions"><button type="button" class="btn">取消</button><button class="btn primary">保存</button></div>
  </form>`;
  const form = box.querySelector('form'), field = form.querySelector('textarea'), alert = form.querySelector('[role=alert]');
  const save = form.querySelector('.primary'), cancel = form.querySelector('[type=button]'), compare = form.querySelector('.dj-year-compare');
  field.defaultValue = row.markdown;
  const original = field.value;
  box.parentElement.scrollTop = 0;
  field.focus();
  let current = row;
  cancel.onclick = () => field.value === original ? show(current) : requestCloseModal();
  // 遇到冲突先让本人对照新稿，绝不把旧文换个版号自动提交。未保存的文字始终留在原输入框内。
  function conflict() {
    save.disabled = true;
    compare.innerHTML = `<p role="alert">这一年已有新版本。你的修改还在下方，核对后再保存。</p>
      <button type="button" class="btn">查看新版</button>`;
    const reload = compare.querySelector('button');
    box.parentElement.scrollTop = 0;
    reload.onclick = async () => {
      reload.disabled = true;
      try {
        const latest = await request();
        if (!latest || !form.isConnected) return;
        if (latest.version <= current.version) throw new Error();
        current = latest;
        compare.innerHTML = `<details open><summary>网站上的新版</summary>${yearlyText(latest)}</details>
          <label><input type="checkbox" required> 已核对新版，以下方正文为准</label>`;
        save.textContent = '保存核对稿';
        compare.querySelector('input').onchange = event => { save.disabled = !event.target.checked; };
      } catch {
        reload.disabled = false;
        reload.textContent = '未读到新版，重试';
      }
    };
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (save.disabled || !active()) return;
    const markdown = field.value;
    if (!markdownSections(markdown)) {
      alert.textContent = '请填写 1 至 6000 字的正文，去掉不可见控制字符。';
      return;
    }
    if (current === row && markdown === original) return show(row);
    alert.textContent = '';
    save.disabled = field.disabled = cancel.disabled = true;
    const check = compare.querySelector('input');
    if (check) check.disabled = true;
    try {
      show(await request({year:row.year,version:current.version,markdown}));
    } catch (error) {
      if (!active()) return;
      save.disabled = field.disabled = cancel.disabled = false;
      if (check) check.disabled = false;
      if (error.status === 409) conflict();
      else alert.textContent = '未能确认保存。内容还在，请稍后重试。';
    }
  };
}
