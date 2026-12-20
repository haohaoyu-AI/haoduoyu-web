CREATE TABLE IF NOT EXISTS `matrix_heart_dialogue` (
  `user_id` text NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,
  `id` text NOT NULL,
  `date` text NOT NULL,
  `title` text NOT NULL,
  `text` text NOT NULL,
  `created_at` text NOT NULL,
  PRIMARY KEY (`user_id`,`id`),
  CONSTRAINT `matrix_heart_dialogue_date` CHECK (`date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(`date`,'+0 days') IS NOT NULL AND date(`date`,'+0 days') = `date`),
  CONSTRAINT `matrix_heart_dialogue_title` CHECK (length(`title`) <= 80),
  CONSTRAINT `matrix_heart_dialogue_text` CHECK (length(`text`) BETWEEN 1 AND 8000)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_heart_dialogue_day` ON `matrix_heart_dialogue` (`user_id`,`date`,`created_at`,`id`);
