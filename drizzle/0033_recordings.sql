CREATE TABLE IF NOT EXISTS `matrix_recordings` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,
  `mode` text NOT NULL CHECK (`mode` IN ('note','diary','long')),
  `source` text NOT NULL CHECK (`source` IN ('web','app','desktop')),
  `title` text,
  `started_at` integer,
  `duration_ms` integer,
  `business_day` text,
  `day_basis` text CHECK (`day_basis` IS NULL OR `day_basis` IN ('recording','manual')),
  `status` text NOT NULL CHECK (`status` IN ('recording','transcribing','organizing','done','failed')),
  `error` text,
  `attempts` integer DEFAULT 0,
  `transcript` text,
  `organized` text,
  `note_entry_id` text,
  `audio_store` text CHECK (`audio_store` IS NULL OR `audio_store` IN ('r2','buffer','drive','none')),
  `audio_type` text,
  `audio_bytes` integer,
  `drive_state` text CHECK (`drive_state` IS NULL OR `drive_state` IN ('none','pending','done','failed')),
  `drive_path` text,
  `version` integer NOT NULL DEFAULT 0,
  `created_at` integer,
  `updated_at` integer,
  `deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_recordings_user_day` ON `matrix_recordings` (`user_id`,`business_day`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_recordings_user_updated` ON `matrix_recordings` (`user_id`,`updated_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `matrix_recording_segments` (
  `recording_id` text NOT NULL REFERENCES `matrix_recordings`(`id`) ON DELETE cascade,
  `seq` integer NOT NULL,
  `start_ms` integer,
  `duration_ms` integer,
  `audio_key` text,
  `bytes` integer,
  `status` text CHECK (`status` IS NULL OR `status` IN ('recording','transcribing','done','failed')),
  `transcript` text,
  `model` text,
  `attempts` integer DEFAULT 0,
  `error` text,
  `updated_at` integer,
  PRIMARY KEY(`recording_id`, `seq`)
);
