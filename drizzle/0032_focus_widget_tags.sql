CREATE TABLE IF NOT EXISTS `matrix_focus_sessions` (
  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,
  `id` text NOT NULL,
  `status` text NOT NULL CHECK (`status` IN ('running','paused','finished')),
  `label` text CHECK (`label` IS NULL OR length(`label`) BETWEEN 1 AND 32),
  `todo_id` text,
  `todo_text` text CHECK (`todo_text` IS NULL OR length(`todo_text`) BETWEEN 1 AND 500),
  `planned_seconds` integer CHECK (`planned_seconds` IS NULL OR `planned_seconds` BETWEEN 60 AND 86400),
  `segments_json` text NOT NULL CHECK (json_valid(`segments_json`) AND json_type(`segments_json`) = 'array'),
  `started_at` text NOT NULL,
  `ended_at` text,
  `device` text CHECK (`device` IS NULL OR length(`device`) BETWEEN 1 AND 40),
  `version` integer NOT NULL CHECK (`version` >= 1),
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  `deleted_at` text,
  PRIMARY KEY(`user_id`, `id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_focus_session_start` ON `matrix_focus_sessions` (`user_id`,`started_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_focus_session_todo` ON `matrix_focus_sessions` (`user_id`,`todo_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `matrix_widget_settings` (
  `user_id` text PRIMARY KEY NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,
  `tags_json` text NOT NULL CHECK (json_valid(`tags_json`) AND json_type(`tags_json`) = 'array'),
  `version` integer NOT NULL CHECK (`version` >= 1),
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `matrix_todo_tags` (
  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,
  `todo_id` text NOT NULL,
  `tag` text NOT NULL CHECK (length(`tag`) BETWEEN 1 AND 32),
  `updated_at` text NOT NULL,
  PRIMARY KEY(`user_id`, `todo_id`)
);
