// 设置 → API 管理：我的钥匙、每个功能用哪家、用量与上限，三块各画各的。
import {aiKeyPanel,paintKeys,registerKeySettings} from './ai-key-settings.mjs';
import {aiFeaturePanel,paintFeatures,registerFeatureSettings} from './ai-feature-settings.mjs';
import {loadProviders,providerBox,watchProviders} from './ai-providers-store.mjs';
import {state} from './core/state.mjs';
import {renderAiSettings} from './pages/review-ai.mjs';
import {loadReviewAi, reviewAiClick, reviewAiInput, reviewAiView, saveReviewAiSettings, watchReviewAi} from './review-ai-controller.mjs';

let registered = false, runsOpen = false;
const visible = () => state.page === 'settings' && state.settingsTab === 'ai';
const usageHtml = () => {
  const view = reviewAiView();
  return renderAiSettings(view.status === 'idle' ? {status:'loading'} : view, {
    notices:providerBox().view?.notices, runsOpen, usageOpen:Boolean(document.querySelector('#ai-usage-edit')?.open)});
};
function paint() {
  const node = document.querySelector('#ai-settings');
  if (!visible() || !node) return;
  // Selects and the number field keep their place: only repaint when nothing inside is being edited.
  const active = document.activeElement, focus = node.contains(active) && active.dataset.aiSetting;
  const caret = focus && active.tagName === 'TEXTAREA' ? [active.selectionStart, active.selectionEnd] : null;
  node.outerHTML = usageHtml();
  if (!focus) return;
  const field = document.querySelector(`#ai-settings [data-ai-setting="${focus}"]`);
  field?.focus({preventScroll:true});
  if (caret) field?.setSelectionRange(...caret); // 正在打字时重画，光标留在原处
}
function paintProviders() {
  if (!visible()) return;
  paintKeys(); paintFeatures(); paint();
}
function register() {
  if (registered) return;
  registered = true;
  registerKeySettings(() => void refreshUsage()); registerFeatureSettings();
  watchProviders(paintProviders); watchReviewAi(paint);
  document.addEventListener('change', event => { if (visible() && !event.target.matches?.('textarea') && event.target.closest?.('#ai-settings')
    && reviewAiInput(event.target)) paint(); });
  // 常用词边打边记，不重画整块，点「保存」一次就存上。
  document.addEventListener('input', event => {
    if (!visible() || !event.target.matches?.('#ai-settings textarea,#ai-settings input') || !reviewAiInput(event.target)) return;
    const save = document.querySelector('#ai-settings-form [type=submit]'); if (save) save.disabled = false;
  });
  document.addEventListener('submit', event => { if (event.target.id !== 'ai-settings-form') return; event.preventDefault();
    if (visible()) void saveReviewAiSettings(); });
  document.addEventListener('click', event => {
    const target = event.target.closest?.('#ai-settings [data-ai-action]');
    if (target && visible()) reviewAiClick(target, {account:state.account || 'V字'});
  });
  document.addEventListener('toggle', event => { if (event.target.id === 'ai-runs') runsOpen = event.target.open; }, true);
}
export function aiSettingsPage() {
  register();
  return aiKeyPanel() + aiFeaturePanel() + usageHtml();
}
export async function loadAiSettings() {
  register();
  await Promise.all([loadProviders(), refreshUsage()]);
}
const refreshUsage = () => loadReviewAi(state.account || 'V字', {force:true});
