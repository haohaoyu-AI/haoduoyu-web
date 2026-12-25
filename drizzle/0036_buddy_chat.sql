CREATE TABLE IF NOT EXISTS `matrix_buddy_chat` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,
  `who` text NOT NULL CHECK (`who` IN ('aya','erha','-')),
  `epoch` integer NOT NULL,
  `role` text NOT NULL CHECK (`role` IN ('me','buddy','mark','state')),
  `state` text NOT NULL,
  `text` text NOT NULL,
  `meta_json` text NOT NULL CHECK (json_valid(`meta_json`)),
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_buddy_chat_thread` ON `matrix_buddy_chat` (`user_id`,`who`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_buddy_chat_open` ON `matrix_buddy_chat` (`user_id`,`created_at`) WHERE `state` IN ('queued','taken');
