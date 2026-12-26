import {LECTURE_DDL} from './native-lecture.mjs';
// 录音库两张新表（迁移 0033）。
// 生产 D1 不经发布流程执行迁移，所以 Worker 第一次用到这些接口时，用同样的 DDL 补建
// （只有 CREATE ... IF NOT EXISTS，另加 Android 结束标记表，不改旧表、不写数据）。
// drizzle/0033_recordings.sql 与这里逐条一致（都带 IF NOT EXISTS），测试会核对。
export const RECORDING_DDL=Object.freeze([
  'CREATE TABLE IF NOT EXISTS `matrix_recordings` (\n'+
  '  `id` text PRIMARY KEY NOT NULL,\n'+
  '  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,\n'+
  "  `mode` text NOT NULL CHECK (`mode` IN ('note','diary','long')),\n"+
  "  `source` text NOT NULL CHECK (`source` IN ('web','app','desktop')),\n"+
  '  `title` text,\n'+
  '  `started_at` integer,\n'+
  '  `duration_ms` integer,\n'+
  '  `business_day` text,\n'+
  "  `day_basis` text CHECK (`day_basis` IS NULL OR `day_basis` IN ('recording','manual')),\n"+
  "  `status` text NOT NULL CHECK (`status` IN ('recording','transcribing','organizing','done','failed')),\n"+
  '  `error` text,\n'+
  '  `attempts` integer DEFAULT 0,\n'+
  '  `transcript` text,\n'+
  '  `organized` text,\n'+
  '  `note_entry_id` text,\n'+
  "  `audio_store` text CHECK (`audio_store` IS NULL OR `audio_store` IN ('r2','buffer','drive','none')),\n"+
  '  `audio_type` text,\n'+
  '  `audio_bytes` integer,\n'+
  "  `drive_state` text CHECK (`drive_state` IS NULL OR `drive_state` IN ('none','pending','done','failed')),\n"+
  '  `drive_path` text,\n'+
  '  `version` integer NOT NULL DEFAULT 0,\n'+
  '  `created_at` integer,\n'+
  '  `updated_at` integer,\n'+
  '  `deleted_at` integer\n'+
  ');',
  'CREATE INDEX IF NOT EXISTS `matrix_recordings_user_day` ON `matrix_recordings` (`user_id`,`business_day`);',
  'CREATE INDEX IF NOT EXISTS `matrix_recordings_user_updated` ON `matrix_recordings` (`user_id`,`updated_at`);',
  'CREATE TABLE IF NOT EXISTS `matrix_recording_segments` (\n'+
  '  `recording_id` text NOT NULL REFERENCES `matrix_recordings`(`id`) ON DELETE cascade,\n'+
  '  `seq` integer NOT NULL,\n'+
  '  `start_ms` integer,\n'+
  '  `duration_ms` integer,\n'+
  '  `audio_key` text,\n'+
  '  `bytes` integer,\n'+
  "  `status` text CHECK (`status` IS NULL OR `status` IN ('recording','transcribing','done','failed')),\n"+
  '  `transcript` text,\n'+
  '  `model` text,\n'+
  '  `attempts` integer DEFAULT 0,\n'+
  '  `error` text,\n'+
  '  `updated_at` integer,\n'+
  '  PRIMARY KEY(`recording_id`, `seq`)\n'+
  ');',
]);
export const RECORDING_TABLES=Object.freeze(['matrix_recordings','matrix_recording_segments']);
// 老库由网站首次使用录音时建表。只读入口只在报指定表缺失、并查实确实未建时视站内部分为空。
export async function missingSiteRecordings(store,error) {
  return /\bno such table:\s*(?:main\.)?matrix_recordings\b/i.test(String(error?.message))&&
    !await store.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='matrix_recordings'");
}
export async function siteRecordingRows(store,sql,...args) {
  try {return await store.all(sql,...args);}
  catch(error) {
    if(await missingSiteRecordings(store,error))return [];
    throw error;
  }
}
// Transient phone preview, not a transcript, archive or backup-format field.
// Cascade on purge. The authoritative audio and its existing backup stay unchanged.
const CAPTION_DDL=`CREATE TABLE IF NOT EXISTS matrix_lecture_previews (
  recording_id TEXT PRIMARY KEY REFERENCES matrix_recordings(id) ON DELETE CASCADE,
  draft TEXT NOT NULL
)`;
const ready=new WeakMap();
/** 每个 isolate 对每个数据库只核对一次；失败时下次请求再试。 */
export function ensureRecordingSchema(db) {
  if(!ready.has(db))ready.set(db,db.batch([...RECORDING_DDL,LECTURE_DDL,CAPTION_DDL].map(sql=>db.prepare(sql))).catch(error=>{ready.delete(db);throw error;}));
  return ready.get(db);
}
