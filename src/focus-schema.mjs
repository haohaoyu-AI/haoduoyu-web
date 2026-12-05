// 专注记录、挂件标签设置、待办标签的三张新表（迁移 0032）。
// 生产 D1 不经发布流程执行迁移，所以 Worker 第一次用到这些接口时，用同样的 DDL 补建
// （只有 CREATE ... IF NOT EXISTS，只碰这三张新表，不改旧表、不写数据）。
// drizzle/0032_focus_widget_tags.sql 与这里逐条一致（都带 IF NOT EXISTS），测试会核对；
// 所以先被 Worker 建好后，再按常规流程执行 0032 也不会报错。
export const FOCUS_SCHEMA=Object.freeze([
  'CREATE TABLE `matrix_focus_sessions` (\n'+
  '  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,\n'+
  '  `id` text NOT NULL,\n'+
  "  `status` text NOT NULL CHECK (`status` IN ('running','paused','finished')),\n"+
  '  `label` text CHECK (`label` IS NULL OR length(`label`) BETWEEN 1 AND 32),\n'+
  '  `todo_id` text,\n'+
  '  `todo_text` text CHECK (`todo_text` IS NULL OR length(`todo_text`) BETWEEN 1 AND 500),\n'+
  '  `planned_seconds` integer CHECK (`planned_seconds` IS NULL OR `planned_seconds` BETWEEN 60 AND 86400),\n'+
  "  `segments_json` text NOT NULL CHECK (json_valid(`segments_json`) AND json_type(`segments_json`) = 'array'),\n"+
  '  `started_at` text NOT NULL,\n'+
  '  `ended_at` text,\n'+
  '  `device` text CHECK (`device` IS NULL OR length(`device`) BETWEEN 1 AND 40),\n'+
  '  `version` integer NOT NULL CHECK (`version` >= 1),\n'+
  '  `created_at` text NOT NULL,\n'+
  '  `updated_at` text NOT NULL,\n'+
  '  `deleted_at` text,\n'+
  '  PRIMARY KEY(`user_id`, `id`)\n'+
  ');',
  'CREATE INDEX `matrix_focus_session_start` ON `matrix_focus_sessions` (`user_id`,`started_at`);',
  'CREATE INDEX `matrix_focus_session_todo` ON `matrix_focus_sessions` (`user_id`,`todo_id`);',
  'CREATE TABLE `matrix_widget_settings` (\n'+
  '  `user_id` text PRIMARY KEY NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,\n'+
  "  `tags_json` text NOT NULL CHECK (json_valid(`tags_json`) AND json_type(`tags_json`) = 'array'),\n"+
  '  `version` integer NOT NULL CHECK (`version` >= 1),\n'+
  '  `updated_at` text NOT NULL\n'+
  ');',
  'CREATE TABLE `matrix_todo_tags` (\n'+
  '  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,\n'+
  '  `todo_id` text NOT NULL,\n'+
  '  `tag` text NOT NULL CHECK (length(`tag`) BETWEEN 1 AND 32),\n'+
  '  `updated_at` text NOT NULL,\n'+
  '  PRIMARY KEY(`user_id`, `todo_id`)\n'+
  ');',
]);
export const FOCUS_TABLES=Object.freeze(['matrix_focus_sessions','matrix_widget_settings','matrix_todo_tags']);
export const FOCUS_DDL=Object.freeze(FOCUS_SCHEMA.map(sql=>sql.replace(/^CREATE (TABLE|INDEX) /,'CREATE $1 IF NOT EXISTS ')));
const ensureSql=FOCUS_DDL;
const ready=new WeakMap();
/** 每个 isolate 对每个数据库只核对一次；失败时下次请求再试。 */
export function ensureFocusSchema(db) {
  if(!ready.has(db))ready.set(db,db.batch(ensureSql.map(sql=>db.prepare(sql))).catch(error=>{ready.delete(db);throw error;}));
  return ready.get(db);
}
