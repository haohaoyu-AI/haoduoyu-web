import {aiKeyPanel,loadKeyList,registerKeySettings} from './ai-key-settings.mjs';
import {state} from './core/state.mjs';
import {renderAiSettings} from './pages/review-ai.mjs';
import {loadReviewAi, loadReviewAiModels, reviewAiClick, reviewAiInput, reviewAiView, saveReviewAiSettings, watchReviewAi} from './review-ai-controller.mjs';

let registered = false;
const visible = () => state.page === 'settings' && state.settingsTab === 'ai';
function paint() {
  const node = document.querySelector('#ai-settings');
  if (!visible() || !node) return;
  // Selects and the number field keep their place: only repaint when nothing inside is being edited.
  const active = document.activeElement, focus = node.contains(active) && active.dataset.aiSetting ? [active.dataset.aiSetting,
    active.dataset.aiFeature || ''] : null;
  const caret = focus && active.tagName === 'TEXTAREA' ? [active.selectionStart, active.selectionEnd] : null;
  node.outerHTML = renderAiSettings(reviewAiView());
  if (!focus) return;
  const field = document.querySelector(`#ai-settings [data-ai-setting="${focus[0]}"]${focus[1] ? `[data-ai-feature="${focus[1]}"]` : ''}`);
  field?.focus({preventScroll:true});
  if (caret) field?.setSelectionRange(...caret); // 正在打字时重画，光标留在原处
}
function register() {
  if (registered) return;
  registered = true; registerKeySettings(refreshModels);
  watchReviewAi(paint);
  document.addEventListener('change', event => { if (visible() && !event.target.matches?.('textarea') && event.target.closest?.('#ai-settings')
    && reviewAiInput(event.target)) paint(); });
  // 常用词边打边记，不重画整块，点「保存」一次就存上。
  document.addEventListener('input', event => {
    if (!visible() || !event.target.matches?.('#ai-settings textarea') || !reviewAiInput(event.target)) return;
    const save = document.querySelector('#ai-settings-form [type=submit]'); if (save) save.disabled = false;
  });
  document.addEventListener('submit', event => { if (event.target.id !== 'ai-settings-form') return; event.preventDefault();
    if (visible()) void saveReviewAiSettings(); });
  document.addEventListener('click', event => {
    const target = event.target.closest?.('#ai-settings [data-ai-action]');
    if (target && visible()) reviewAiClick(target, {account:state.account || 'V字'});
  });
}
export function aiSettingsPage() {
  register();
  const models=renderAiSettings(reviewAiView().status === 'idle' ? {status:'loading'} : reviewAiView());
  return aiKeyPanel()+`<details class="card panel settings-fold model-options"><summary><h2>模型与用量</h2></summary>${models}</details>`;
}
export async function loadAiSettings() {
  register();
  void loadKeyList();
  await refreshModels();
}
async function refreshModels() {
  await loadReviewAi(state.account || 'V字', {force:true});
  if (reviewAiView().data?.configured) void loadReviewAiModels();
}
