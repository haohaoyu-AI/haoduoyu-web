import {skinSetting} from "../core/skin.mjs";
import {renderTodoPreferences} from './todo-preferences.mjs';

import {vibrationSetting} from "../core/touch-feedback.mjs";

export function renderTodoSettings() {
  return `<section class="card panel todo-settings" aria-label="今日待办设置">${skinSetting()}` +
    `${renderTodoPreferences()}${vibrationSetting()}</section>`;
}
