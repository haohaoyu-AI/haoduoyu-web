import {renderTodoPreferences} from './todo-preferences.mjs';

import {vibrationSetting} from "../core/touch-feedback.mjs";

export function renderTodoSettings() {
  return `<section class="card panel todo-settings" aria-label="今日待办设置">` +
    `${renderTodoPreferences()}${vibrationSetting()}</section>`;
}
