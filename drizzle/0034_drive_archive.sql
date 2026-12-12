CREATE TABLE IF NOT EXISTS `matrix_drive_archive` (
  `id` text PRIMARY KEY NOT NULL,
  `kind` text NOT NULL CHECK (`kind` IN ('diary','recording')),
  `source` text NOT NULL CHECK (`source` IN ('obsidian','dedao','haoduoyu')),
  `date` text,
  `weekday` text,
  `title` text NOT NULL,
  `score` real,
  `body` text,
  `category` text,
  `duration_ms` integer,
  `transcript` text,
  `organized` text,
  `drive_path` text NOT NULL,
  `audio_json` text NOT NULL,
  `visibility` text NOT NULL DEFAULT 'public' CHECK (`visibility` IN ('public','hidden','withdrawn')),
  `fingerprint` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_drive_archive_calendar` ON `matrix_drive_archive` (`kind`,`date`,`id`);
