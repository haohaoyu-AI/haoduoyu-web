// Local execution preference is device-specific; does not alter the existing server API configuration.
const KEY = 'haoduoyu.recording-transcribe-preference.v1';
export function localTranscriptionFirst(storage) {
  try {return (storage || globalThis.localStorage).getItem(KEY) !== 'api';}
  catch {return true;}
}
export function setLocalTranscriptionFirst(first, storage) {
  try {(storage || globalThis.localStorage).setItem(KEY, first?'local':'api'); return true;}
  catch {return false;}
}
export function localTranscriptionSetting() {
  const first=localTranscriptionFirst();
  return `<fieldset class="ai-pick local-asr-setting"><legend>录音库手动转文字 · 这台设备</legend>
    <label>首选方式<select class="input" data-local-asr-preference aria-label="录音转文字首选方式">
      <option value="local"${first?' selected':''}>TinyASR 本地转写（首选，不扣 API）</option>
      <option value="api"${first?'':' selected'}>原 API 转写优先</option>
    </select></label><p class="ai-tip">首次准备约40MB中文模型；本地失败不会自动调用收费 API。下面的 API 顺序保留为备选，正在进行的实时字幕与后台自动转写目前维持原设置。</p>
    <a class="btn" href="/tinyasr-local.html" target="_blank" rel="noopener noreferrer">本地转写试用与模型准备</a>
    <p class="ai-tip" data-local-asr-feedback role="status"></p></fieldset>`;
}
