import {$,e} from './core/dom.mjs';
import {diaryDraft} from './diary-drafts.mjs';

const recoveryGuide = 'https://github.com/haohaoyu-AI/haoduoyu-web/blob/493d27a627409bf11f92bf5f3c3d0caf20a97f47/docs/drive-archive-operations.md';
export function diaryEditorBody(editor,field,date) {
  // 公开接口只返回今天的最新版。旧稿由站长在本机取出，页面不接收备份。
  const recovery = field !== 'text' ? '' : `<details class="dj-recovery"><summary>找回旧稿</summary>
    <p>站长可以用本人的业务备份，在自己电脑上按 ${e(date)} 找回旧稿。请勿上传备份。</p>
    <p>核对后，把需要的文字粘贴到上面。点保存后，日记会公开。</p>
    <a href="${recoveryGuide}#从备份取回打字稿" target="_blank" rel="noopener noreferrer">查看找回步骤</a></details>`;
  return `<div class="dj-editor">${editor}<p class="form-message" role="alert"></p>
    <button type="button" class="btn primary">保存</button>
    <div class="dj-conflict" hidden><strong>网站最新版</strong><div class="dj-latest" tabindex="0"></div>
      <button type="button" class="btn" data-keep>保留我的文字</button>
      <button type="button" class="btn" data-use>改用网站版本</button></div>${recovery}</div>`;
}
export const editableVoice = row => row.transcript && row.status === 'done' && row.audio_store !== 'drive' && row.drive_state !== 'done';

// 旧日期只读本机草稿，不连接编辑框的保存、恢复和清空流程。
export function wireDraftReader({root,row,read,close}) {
  const input = $('textarea',root), button = $('button',root), status = $('[role="status"]',root);
  input.value = row.value;
  function valid(event) {
    const latest = root.isConnected && read();
    if (latest?.id === row.id && latest.value === row.value) return true;
    event?.preventDefault();
    input.value = '';
    if (root.isConnected) close();
    return false;
  }
  input.oncopy = input.oncut = input.ondragstart = input.onfocus = valid;
  button.onclick = async () => {
    if (!valid()) return;
    try {
      await navigator.clipboard.writeText(row.value);
      if (valid()) status.textContent = '已复制';
    } catch {
      if (!valid()) return;
      input.select();
      status.textContent = '请选中文字后手动复制。';
    }
  };
}

function saveProblem(err,record) {
  if (err.code === 'PRIVATE_TEXT') {
    // 只显示类型，避免把疑似凭据再写进提示。
    const types = ['密码','证件号码','银行卡号','接口密钥'].filter(type => err.message.includes(type));
    return '没保存。日记会公开，文字里可能有' + (types.join('、') || '私人信息') + '。请删掉或用星号全部遮住后再保存。';
  }
  if (err.code === 'DIARY_LIMIT') return '今天已保存 200 版。' + (record.text ? '还能清空一次现稿。' : '') + '请先复制保留这次的文字。';
  if (err.code === 'DIARY_TOO_LARGE' || err.status === 413) return '文字太长，没保存。请先复制保留原稿，再缩短文字。';
  if (err.code === 'DIARY_CLOSED') return '没保存。' + err.message;
  if ([401,403,404,405].includes(err.status)) return '暂时无法保存，写好的文字请先复制保留。';
  return '未确认保存。' + err.message;
}

function compareLatest({root,field},choose,latest) {
  const error = $('[role="alert"]',root);
  if (!root.isConnected) return;
  if (!Number.isSafeInteger(latest?.version) || typeof latest[field] !== 'string') {
    error.textContent = '文字已在别处更新，暂时读不到新版。请先复制保留输入，再刷新核对。';
    return;
  }
  if (field === 'transcript' && !editableVoice(latest)) {
    error.textContent = '录音还没完成或已经归档，不能再改转写。请复制保留你的文字。';
    return;
  }
  error.textContent = '文字已在别处更新，这次没保存。你的输入还在上面，请先核对再选择。';
  const panel = $('.dj-conflict',root);
  $('.primary',root).hidden = $('.primary',root).disabled = true;
  $('.dj-latest',panel).textContent = latest[field] || '（已清空）';
  panel.hidden = false;
  $('[data-keep]',panel).onclick = () => choose(latest,false);
  $('[data-use]',panel).onclick = () => choose(latest,true);
  error.scrollIntoView({block:'nearest'});
}

export function wireDiaryEditor(options) {
  const {root,field,path,request,onSaved,owner,onFailed} = options;
  let record = options.record, attempt;
  const writing = field === 'text' || field === 'transcript';
  const input = $('.input',root), button = $('.primary',root), error = $('[role="alert"]',root), panel = $('.dj-conflict',root);
  const draft = writing && owner ? diaryDraft(owner,path) : null;
  let row = draft?.load();
  if (row) {
    input.value = row.value;
    error.textContent = '已找回这台设备上的草稿，还没保存到网站。';
  }
  input.focus();
  const clearing = () => field === 'text' && record?.text && !input.value.trim();
  function updateLabel() {
    button.textContent = clearing() ? '清空打字稿' : '保存';
  }
  function remember() {
    if (!draft) {
      if (writing && owner === null) error.textContent = '暂时无法在这台设备上保留草稿，请先复制文字。';
      return;
    }
    row = {id:crypto.randomUUID(),value:input.value,version:record?.version ?? null};
    if (!panel.hidden) row.version = null;
    if (!draft.write(row)) error.textContent = '设备无法保留草稿，刷新或离开网站前请先复制文字。';
  }
  function choose(latest,useLatest) {
    record = latest;
    attempt = null;
    if (useLatest) input.value = latest[field];
    panel.hidden = true;
    button.hidden = button.disabled = false;
    error.textContent = '';
    remember();
    updateLabel();
    input.focus();
  }
  input.oninput = () => { updateLabel(); remember(); };
  updateLabel();
  if (!record) {
    error.textContent = '暂时无法保存，写好的文字请先复制保留。';
    button.disabled = true;
    return;
  }
  if (row && row.version !== record.version) compareLatest(options,choose,record);
  button.onclick = async () => {
    if (button.disabled || !panel.hidden) return;
    const trimmed = input.value.trim();
    if (!trimmed && field !== 'title' && !clearing()) { error.textContent = '请先填写内容'; return; }
    const value = field === 'score' ? Number(trimmed) : writing && trimmed ? input.value : trimmed;
    input.disabled = button.disabled = true;
    error.textContent = '';
    try {
      if (record.can_edit === false) throw new Error('这天不能再修改了');
      if (draft && row?.value !== input.value) remember();
      if (attempt?.[field] !== value) attempt = {[field]:value,version:record.version,save_id:row?.id || crypto.randomUUID()};
      const draftId = row?.id;
      const saved = await request(path,{method:'PUT',body:attempt});
      if (saved?.[field] !== value || (writing && saved.version !== record.version + 1))
        throw new Error('没有收到保存确认，请再试一次');
      draft?.acknowledge(draftId);
      if (writing || root.isConnected) await onSaved(clearing() ? '已清空打字稿' : '已保存',saved);
    } catch (err) {
      if (writing && ['VERSION_CONFLICT','IDEMPOTENCY_CONFLICT'].includes(err.code)) {
        const latest = await request(path.replace(/\/transcript$/, '')).catch(() => null);
        compareLatest(options,choose,latest);
      } else error.textContent = writing ? saveProblem(err,record) : '未确认保存。' + err.message;
      if (writing && !root.isConnected) onFailed?.('日记还没确认保存，重新打开编辑框可核对草稿。');
    } finally {
      input.disabled = false;
      button.hidden = button.disabled = !panel.hidden;
    }
  };
}
