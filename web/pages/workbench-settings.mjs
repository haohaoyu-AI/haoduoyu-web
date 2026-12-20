import {renderTodoPreferences} from './todo-preferences.mjs';
import {renderWidgetTags} from './widget-tags.mjs';

import {vibrationSetting} from "../core/touch-feedback.mjs";

export function renderTodoSettings() {
  return `<section class="card panel todo-settings" aria-label="今日待办设置">` +
    `${renderTodoPreferences()}${vibrationSetting()}</section><section class="card panel widget-tags-card">${renderWidgetTags()}</section>`;
}
