CREATE TABLE `matrix_private_one_page` (
  `user_id` text PRIMARY KEY NOT NULL REFERENCES `matrix_users`(`id`) ON DELETE cascade,
  `content` text NOT NULL,
  `source_modified_at` text NOT NULL,
  `content_hash` text NOT NULL
);
