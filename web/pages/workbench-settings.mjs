import {renderTodoPreferences} from './todo-preferences.mjs';
import {renderWidgetTags} from './widget-tags.mjs';

import {vibrationSetting} from "../core/touch-feedback.mjs";

export function renderTodoSettings() {
  return `<section class="card panel todo-settings" aria-label="今日待办设置">` +
    `${renderTodoPreferences()}${vibrationSetting()}<button type="button" class="btn" data-rl-action="desktop-settings"
    ${typeof window !== 'undefined' && window.__haoduoyuRecordingSettings === true && window.chrome?.webview?.postMessage ? '' : 'hidden'}>
      Windows 录音设置与用量</button></section><section class="card panel widget-tags-card">${renderWidgetTags()}</section>`;
}
